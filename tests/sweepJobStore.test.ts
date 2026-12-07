import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  AtomicFileSweepJobStore,
  FileSweepJobStore,
  InMemorySweepJobStore,
  jobStatusFromExecutionResult,
  markSweepJobFailedOrUncertain,
  mergeSweepJobExecutionAttempt,
  readSweepJobs,
  sweepJobSubmissionStateUnknown,
} from "../src/jobs/sweepJobStore.js";
import { SweepDustError } from "../src/domain/errors.js";
import type { SweepExecutionResult } from "../src/domain/types.js";
import { publicExecutionFailureCategoryFromErrors } from "../src/jobs/publicExecutionFailureCategory.js";

beforeEach(() => {
  process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL = "1";
});

afterEach(() => {
  delete process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL;
});

describe("SweepJobStore bounded listing", () => {
  it("reserves per-chain-native execution jobs without hidden destination binding", () => {
    const store = new InMemorySweepJobStore(() => 100);
    const input = {
      sweepId: "sweep-native",
      mode: "execute" as const,
      idempotencyKey: "native-idempotency",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "pending",
      sourceChainIds: [59144, 8453],
    };

    const first = store.reserveExecution(input);
    const duplicate = store.reserveExecution({ ...input, sweepId: "sweep-native-duplicate" });

    expect(first.duplicate).toBe(false);
    expect(duplicate.duplicate).toBe(true);
    expect(first.job).not.toHaveProperty("destinationChainId");
    expect(first.job).not.toHaveProperty("destinationSymbol");
    expect(duplicate.job).not.toHaveProperty("destinationChainId");
    expect(duplicate.job).not.toHaveProperty("destinationSymbol");
    expect(() => store.reserveExecution({
      ...input,
      sweepId: "sweep-native-conflict",
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    })).toThrow("Idempotency key was already used for a different Preview");
  });

  it("deduplicates exact repeat submit after terminal success without creating a new job", () => {
    const store = new InMemorySweepJobStore(() => 100);
    const input = {
      sweepId: "sweep-terminal",
      mode: "execute" as const,
      idempotencyKey: "terminal-repeat",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    };

    const first = store.reserveExecution(input);
    store.update(first.job.sweepId, {
      status: "completed",
      transactionHashes: ["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
    });

    const duplicate = store.reserveExecution({ ...input, sweepId: "sweep-terminal-duplicate" });

    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.job).toMatchObject({
      sweepId: "sweep-terminal",
      status: "completed",
      idempotencyKey: "terminal-repeat",
    });
    expect(store.list().map((job) => job.sweepId)).toEqual(["sweep-terminal"]);
    expect(() => store.reserveExecution({
      ...input,
      sweepId: "sweep-terminal-replay",
      idempotencyKey: "terminal-repeat-different",
    })).toThrow("Preview was already submitted with another idempotency key");
  });

  it("deduplicates repeat submit for the same wallet case-insensitively and rejects another wallet", () => {
    const store = new InMemorySweepJobStore(() => 100);
    const input = {
      sweepId: "sweep-wallet-case",
      mode: "execute" as const,
      idempotencyKey: "wallet-repeat",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "0xEE6168555E90C11D3DB3033CFE31B8ED76B88354",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    };

    const first = store.reserveExecution(input);
    const duplicate = store.reserveExecution({
      ...input,
      sweepId: "sweep-wallet-case-duplicate",
      userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
    });

    expect(first.duplicate).toBe(false);
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.job.sweepId).toBe("sweep-wallet-case");
    expect(store.list().map((job) => job.sweepId)).toEqual(["sweep-wallet-case"]);
    expect(() => store.reserveExecution({
      ...input,
      sweepId: "sweep-wallet-conflict",
      userAccount: "0x0000000000000000000000000000000000000002",
    })).toThrow("Idempotency key was already used for a different Preview");
  });

  it("persists a monotonic crash checkpoint phase and immutable quote expiry", () => {
    const sourceBalanceCheck = {
      chainId: 8453,
      token: "0x0000000000000000000000000000000000000001" as const,
      beforeBalanceRaw: "1000",
      sellAmountRaw: "900",
    };
    const beforeSubmit = mergeSweepJobExecutionAttempt([], {
      quoteId: "quote-1",
      phase: "before_submit",
      stepType: "swap",
      quoteExpiresAtUnixSeconds: 2_000,
      executionGroupChainId: 8453,
      executionGroupStepCount: 1,
      postExecutionSourceBalanceCheck: sourceBalanceCheck,
    });
    const submitted = mergeSweepJobExecutionAttempt(beforeSubmit, {
      quoteId: "quote-1",
      pollingId: "poll-1",
      phase: "submitted",
      stepType: "swap",
      quoteExpiresAtUnixSeconds: 2_000,
      executionGroupChainId: 8453,
      executionGroupStepCount: 1,
      postExecutionSourceBalanceCheck: sourceBalanceCheck,
    });

    expect(submitted).toEqual([{
      quoteId: "quote-1",
      pollingId: "poll-1",
      phase: "submitted",
      stepType: "swap",
      quoteExpiresAtUnixSeconds: 2_000,
      executionGroupChainId: 8453,
      executionGroupStepCount: 1,
      postExecutionSourceBalanceCheck: sourceBalanceCheck,
    }]);
    expect(() => mergeSweepJobExecutionAttempt(submitted, {
      quoteId: "quote-1",
      phase: "before_submit",
      stepType: "swap",
      quoteExpiresAtUnixSeconds: 2_000,
      executionGroupChainId: 8453,
      executionGroupStepCount: 1,
      postExecutionSourceBalanceCheck: sourceBalanceCheck,
    })).toThrow(/checkpoint binding changed/);
    expect(() => mergeSweepJobExecutionAttempt(submitted, {
      quoteId: "quote-1",
      phase: "submitted",
      stepType: "swap",
      quoteExpiresAtUnixSeconds: 2_001,
      executionGroupChainId: 8453,
      executionGroupStepCount: 1,
      postExecutionSourceBalanceCheck: sourceBalanceCheck,
    })).toThrow(/checkpoint binding changed/);
    expect(() => mergeSweepJobExecutionAttempt(submitted, {
      quoteId: "quote-1",
      phase: "submitted",
      stepType: "swap",
      quoteExpiresAtUnixSeconds: 2_000,
      executionGroupChainId: 8453,
      executionGroupStepCount: 1,
      postExecutionSourceBalanceCheck: {
        ...sourceBalanceCheck,
        sellAmountRaw: "899",
      },
    })).toThrow(/checkpoint binding changed/);
  });

  it("keeps a destination native baseline append-only across checkpoint phases", () => {
    const destinationBalanceCheck = {
      chainId: 59144,
      beforeBalanceRaw: "100",
    };
    const beforeSubmit = mergeSweepJobExecutionAttempt([], {
      quoteId: "quote-bridge",
      phase: "before_submit",
      stepType: "native_bridge",
      quoteExpiresAtUnixSeconds: 2_000,
      executionGroupChainId: 42161,
      executionGroupStepCount: 1,
      postExecutionDestinationBalanceCheck: destinationBalanceCheck,
    });
    const submitted = mergeSweepJobExecutionAttempt(beforeSubmit, {
      quoteId: "quote-bridge",
      pollingId: "poll-bridge",
      phase: "submitted",
      stepType: "native_bridge",
      quoteExpiresAtUnixSeconds: 2_000,
      executionGroupChainId: 42161,
      executionGroupStepCount: 1,
      postExecutionDestinationBalanceCheck: destinationBalanceCheck,
    });

    expect(submitted[0]).toMatchObject({
      phase: "submitted",
      postExecutionDestinationBalanceCheck: destinationBalanceCheck,
    });
    expect(() => mergeSweepJobExecutionAttempt(submitted, {
      quoteId: "quote-bridge",
      pollingId: "poll-bridge",
      phase: "submitted",
      stepType: "native_bridge",
      quoteExpiresAtUnixSeconds: 2_000,
      executionGroupChainId: 42161,
      executionGroupStepCount: 1,
      postExecutionDestinationBalanceCheck: {
        ...destinationBalanceCheck,
        beforeBalanceRaw: "99",
      },
    })).toThrow(/checkpoint binding changed/);
    expect(() => mergeSweepJobExecutionAttempt(submitted, {
      quoteId: "quote-bridge",
      pollingId: "poll-bridge",
      phase: "submitted",
      stepType: "native_bridge",
      quoteExpiresAtUnixSeconds: 2_000,
      executionGroupChainId: 42161,
      executionGroupStepCount: 1,
    })).toThrow(/checkpoint binding changed/);
  });

  it("returns only the requested newest jobs and rejects unsafe limits", () => {
    let now = 100;
    const store = new InMemorySweepJobStore(() => now++);
    for (const sweepId of ["sweep-1", "sweep-2", "sweep-3"]) {
      store.create({
        sweepId,
        mode: "quote",
        userAccount: "pending",
        sourceChainIds: [8453],
        destinationChainId: 8453,
        destinationSymbol: "ETH",
      });
    }

    expect(store.list(2).map((job) => job.sweepId)).toEqual(["sweep-3", "sweep-2"]);
    expect(() => store.list(0)).toThrow("job list limit is invalid");
    expect(() => store.list(1_001)).toThrow("job list limit is invalid");
  });
});

describe("FileSweepJobStore", () => {
  it("creates, updates, reads, and persists sweep job snapshots", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-jobs-")), "jobs.jsonl");
    const store = new FileSweepJobStore(filePath, () => 100);

    const created = store.create({
      sweepId: "sweep-1",
      mode: "quote",
      idempotencyKey: "button-click-1",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      sourceChainIds: [59144, 42161],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    created.userAccount = "mutated";

    expect(store.get("sweep-1")).toMatchObject({
      sweepId: "sweep-1",
      status: "queued",
      idempotencyKey: "button-click-1",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      createdAtUnixSeconds: 100,
      updatedAtUnixSeconds: 100,
      userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
    });

    store.update("sweep-1", {
      status: "awaiting_mfa",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      transactionHashes: ["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
      assetOutcomes: [
        {
          status: "completed",
          chainId: 59144,
          symbol: "DUST",
          stepType: "swap",
          targetChainId: 59144,
          targetSymbol: "ETH",
          estimatedUsdValue: "1",
          estimatedFeesUsd: "0.01",
        },
      ],
      chainExecutionTotalCount: 2,
      chainExecutionCompletedCount: 1,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 1,
    });

    expect(store.get("sweep-1")).toMatchObject({
      status: "awaiting_mfa",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      transactionHashes: ["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
      assetOutcomes: [
        expect.objectContaining({
          status: "completed",
          chainId: 59144,
          symbol: "DUST",
          targetSymbol: "ETH",
        }),
      ],
      chainExecutionTotalCount: 2,
      chainExecutionCompletedCount: 1,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 1,
    });

    const reloaded = new FileSweepJobStore(filePath, () => 200);
    expect(reloaded.get("sweep-1")).toMatchObject({
      status: "awaiting_mfa",
      idempotencyKey: "button-click-1",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      transactionHashes: ["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
      assetOutcomes: [
        expect.objectContaining({
          status: "completed",
          chainId: 59144,
          symbol: "DUST",
          targetSymbol: "ETH",
        }),
      ],
      chainExecutionTotalCount: 2,
      chainExecutionCompletedCount: 1,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 1,
    });
    expect(reloaded.findByIdempotencyKey("button-click-1")).toMatchObject({
      sweepId: "sweep-1",
      status: "awaiting_mfa",
    });
    expect(reloaded.findByPreviewIntentHash("a".repeat(64))).toMatchObject({
      sweepId: "sweep-1",
      status: "awaiting_mfa",
    });
  });

  it("rejects duplicate sweep ids instead of overwriting an existing job", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-jobs-")), "jobs.jsonl");
    const store = new FileSweepJobStore(filePath, () => 100);

    store.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });

    expect(() =>
      store.create({
        sweepId: "sweep-1",
        mode: "execute",
        userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        sourceChainIds: [42161],
        destinationChainId: 42161,
        destinationSymbol: "ETH",
      }),
    ).toThrow(/already exists/);
    expect(store.get("sweep-1")).toMatchObject({
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
    });
  });

  it("fails closed on a persisted job with a malformed preview intent hash", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-jobs-")), "jobs.jsonl");
    writeFileSync(
      filePath,
      [
        JSON.stringify(
          jobSnapshot({
            sweepId: "sweep-1",
            previewIntentHash: "b".repeat(64),
          }),
        ),
        JSON.stringify(
          jobSnapshot({
            sweepId: "sweep-2",
            previewIntentHash: "../raw-preview-token",
          }),
        ),
      ].join("\n"),
      "utf8",
    );

    expect(() => new FileSweepJobStore(filePath)).toThrow("restore a reviewed backup");
  });

  it("loads safe legacy provider fields without exposing them", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-jobs-")), "jobs.jsonl");
    const legacySnapshot = { ...jobSnapshot(), compareProviders: ["relay"] };
    writeFileSync(filePath, `${JSON.stringify(legacySnapshot)}\n`, "utf8");

    const reloaded = new FileSweepJobStore(filePath);

    expect(reloaded.get("sweep-1")).toMatchObject({ sweepId: "sweep-1" });
    expect(reloaded.get("sweep-1")).not.toHaveProperty("compareProviders");
  });

  it("fails closed on malformed persisted compare providers", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-jobs-")), "jobs.jsonl");
    writeFileSync(
      filePath,
      [
        JSON.stringify({ ...jobSnapshot({ sweepId: "sweep-1" }), compareProviders: ["relay"] }),
        JSON.stringify(
          { ...jobSnapshot({ sweepId: "sweep-2" }), compareProviders: ["relay", "unknown-provider"] },
        ),
      ].join("\n"),
      "utf8",
    );

    expect(() => new FileSweepJobStore(filePath)).toThrow("restore a reviewed backup");
  });

  it("lists jobs newest first", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-jobs-")), "jobs.jsonl");
    const store = new FileSweepJobStore(filePath, (() => {
      let now = 100;
      return () => now++;
    })());

    store.create({
      sweepId: "sweep-1",
      mode: "quote",
      userAccount: "0x1111111111111111111111111111111111111111",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    store.create({
      sweepId: "sweep-2",
      mode: "execute",
      userAccount: "0x2222222222222222222222222222222222222222",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });

    expect(store.list().map((job) => job.sweepId)).toEqual(["sweep-2", "sweep-1"]);
  });

  it("refreshes file-backed reads before checking idempotency, preview intent, active jobs, and lists", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-jobs-")), "jobs.jsonl");
    const staleReader = new FileSweepJobStore(filePath, () => 100);
    const writer = new FileSweepJobStore(filePath, () => 200);

    writer.create({
      sweepId: "sweep-from-other-process",
      mode: "execute",
      idempotencyKey: "button-click-1",
      previewIntentHash: "c".repeat(64),
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    writer.update("sweep-from-other-process", { status: "running" });

    expect(staleReader.get("sweep-from-other-process")).toMatchObject({
      sweepId: "sweep-from-other-process",
      status: "running",
    });
    expect(staleReader.findByIdempotencyKey("button-click-1")).toMatchObject({
      sweepId: "sweep-from-other-process",
      status: "running",
    });
    expect(staleReader.findByPreviewIntentHash("c".repeat(64))).toMatchObject({
      sweepId: "sweep-from-other-process",
      status: "running",
    });
    expect(staleReader.findActive()).toMatchObject({
      sweepId: "sweep-from-other-process",
      status: "running",
    });
    expect(staleReader.list().map((job) => job.sweepId)).toEqual(["sweep-from-other-process"]);
  });

  it("finds the active job and ignores terminal jobs", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-jobs-")), "jobs.jsonl");
    const store = new FileSweepJobStore(filePath, (() => {
      let now = 100;
      return () => now++;
    })());

    store.create({
      sweepId: "completed-sweep",
      mode: "execute",
      userAccount: "0x1111111111111111111111111111111111111111",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    store.update("completed-sweep", { status: "completed" });
    store.create({
      sweepId: "running-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    store.update("running-sweep", { status: "running" });

    expect(store.findActive()).toMatchObject({
      sweepId: "running-sweep",
      status: "running",
    });
  });

  it("does not allow late background updates to overwrite a cancelled job", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-jobs-")), "jobs.jsonl");
    const store = new FileSweepJobStore(filePath, () => 100);
    store.create({
      sweepId: "cancelled-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    store.update("cancelled-sweep", { status: "cancelled" });

    const updated = store.update("cancelled-sweep", {
      status: "failed",
      errors: ["late_background_failure"],
    });

    expect(updated).toMatchObject({
      sweepId: "cancelled-sweep",
      status: "cancelled",
      errors: [],
    });
    expect(store.get("cancelled-sweep")).toMatchObject({
      status: "cancelled",
      errors: [],
    });
  });

  it("fails closed on malformed persisted JSONL lines", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-jobs-")), "jobs.jsonl");
    writeFileSync(
      filePath,
      [
        JSON.stringify(jobSnapshot({ sweepId: "sweep-1", status: "running" })),
        "{not valid json",
        JSON.stringify(jobSnapshot({ sweepId: "sweep-2", status: "queued" })),
      ].join("\n"),
      "utf8",
    );

    expect(() => new FileSweepJobStore(filePath)).toThrow("restore a reviewed backup");
  });

  it("fails closed when a later snapshot for the same sweep has unsafe ids", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-jobs-")), "jobs.jsonl");
    writeFileSync(
      filePath,
      [
        JSON.stringify(
          jobSnapshot({
            sweepId: "sweep-1",
            status: "awaiting_mfa",
            quoteIds: ["quote-1"],
            pollingIds: ["poll-1"],
          }),
        ),
        JSON.stringify(
          jobSnapshot({
            sweepId: "sweep-1",
            status: "running",
            quoteIds: ["quote 2"],
            pollingIds: ["--help"],
          }),
        ),
      ].join("\n"),
      "utf8",
    );

    expect(() => new FileSweepJobStore(filePath)).toThrow("restore a reviewed backup");
  });

  it("rejects unsafe wallet ids and transaction hashes before persisting updates", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-jobs-")), "jobs.jsonl");
    const store = new FileSweepJobStore(filePath, () => 100);
    store.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });

    expect(() =>
      store.update("sweep-1", {
        quoteIds: ["quote-1"],
        pollingIds: ["--help"],
      }),
    ).toThrow(SweepDustError);
    expect(() =>
      store.update("sweep-1", {
        quoteIds: ["quote;1"],
        pollingIds: ["poll-1"],
      }),
    ).toThrow(SweepDustError);
    expect(() =>
      store.update("sweep-1", {
        quoteIds: ["quote-1"],
        pollingIds: ["poll/1"],
      }),
    ).toThrow(SweepDustError);
    expect(() =>
      store.update("sweep-1", {
        transactionHashes: ["0xnot-a-transaction-hash"],
      }),
    ).toThrow(SweepDustError);
    expect(readFileSync(filePath, "utf8")).not.toContain("--help");
    expect(readFileSync(filePath, "utf8")).not.toContain("quote;1");
    expect(readFileSync(filePath, "utf8")).not.toContain("poll/1");
    expect(readFileSync(filePath, "utf8")).not.toContain("0xnot-a-transaction-hash");
  });

  it("keeps reserved execution bindings immutable", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-jobs-binding-")), "jobs.jsonl");
    const store = new FileSweepJobStore(filePath, () => 100);
    const executionAuthorityProvenance = {
      source: "installed-signed-bundle" as const,
      packageName: "@metamask/agent-wallet",
      packageVersion: "5.2.0",
      platform: "win32",
      architecture: "x64",
      nodeRuntime: "24.0.0",
      keyId: "release-reviewer-2026",
      validFromUnixSeconds: 1,
      validUntilUnixSeconds: 2_000_000_000,
      sequence: 7,
      fileCount: 20,
      totalByteLength: 1_000,
      manifestSha256: "c".repeat(64),
      publicKeyFingerprintSha256: "d".repeat(64),
    };
    store.reserveExecution({
      sweepId: "sweep-bound",
      mode: "execute",
      idempotencyKey: "attempt-bound",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      executionAuthorityProvenance,
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });

    for (const [field, patch] of [
      ["mode", { mode: "quote" as const }],
      ["idempotencyKey", { idempotencyKey: "attempt-changed" }],
      ["previewIntentHash", { previewIntentHash: "c".repeat(64) }],
      ["tokenRegistryHash", { tokenRegistryHash: "d".repeat(64) }],
      ["executionAuthorityProvenance", {
        executionAuthorityProvenance: { ...executionAuthorityProvenance, sequence: 8 },
      }],
      ["sourceChainIds", { sourceChainIds: [8453] }],
      ["destinationChainId", { destinationChainId: 8453 }],
      ["destinationSymbol", { destinationSymbol: "POL" }],
    ] as const) {
      expect(() => store.update("sweep-bound", patch as never)).toThrow(expect.objectContaining({
        code: "INVARIANT_FAILED",
        details: { field },
      }));
    }
    const boundAccount = "0x1111111111111111111111111111111111111111";
    expect(store.update("sweep-bound", { userAccount: boundAccount })).toMatchObject({
      userAccount: boundAccount,
    });
    expect(() => store.reserveExecution({
      sweepId: "unused-duplicate-id",
      mode: "execute",
      idempotencyKey: "attempt-bound",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "f".repeat(64),
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    })).toThrow(expect.objectContaining({ code: "IDEMPOTENCY_KEY_CONFLICT" }));
    expect(() => store.update("sweep-bound", {
      userAccount: "0x2222222222222222222222222222222222222222",
    })).toThrow(expect.objectContaining({
      code: "INVARIANT_FAILED",
      details: { field: "userAccount" },
    }));
    expect(store.get("sweep-bound")).toMatchObject({
      mode: "execute",
      idempotencyKey: "attempt-bound",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      executionAuthorityProvenance,
      userAccount: boundAccount,
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
  });

  it("keeps persisted recovery evidence append-only and cross-field consistent", () => {
    const store = new InMemorySweepJobStore(() => 100);
    store.reserveExecution({
      sweepId: "sweep-evidence",
      mode: "execute",
      idempotencyKey: "attempt-evidence",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    store.update("sweep-evidence", {
      status: "running",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      executionAttempts: [{
        quoteId: "quote-1",
        pollingId: "poll-1",
        executionGroupChainId: 59144,
        executionGroupStepCount: 1,
      }],
    });

    expect(() => store.update("sweep-evidence", { quoteIds: [] })).toThrow(expect.objectContaining({
      code: "INVARIANT_FAILED",
      details: { field: "quoteIds" },
    }));
    expect(() => store.update("sweep-evidence", {
      executionAttempts: [{
        quoteId: "quote-1",
        pollingId: "poll-1",
        executionGroupChainId: 59144,
        executionGroupStepCount: 2,
      }],
    })).toThrow(expect.objectContaining({
      code: "INVARIANT_FAILED",
      details: { field: "executionAttempts" },
    }));
    expect(() => store.update("sweep-evidence", {
      chainExecutionCompletedCount: 1,
      chainExecutionRemainingCount: 1,
    })).toThrow(expect.objectContaining({
      code: "INVARIANT_FAILED",
      details: { field: "jobState" },
    }));
  });

  it("does not reopen terminal jobs when a stale recovery update arrives", () => {
    const store = new InMemorySweepJobStore(() => 100);
    for (const status of ["completed", "failed", "cancelled"] as const) {
      const sweepId = `terminal-${status}`;
      store.create({
        sweepId,
        mode: "execute",
        userAccount: "pending",
        sourceChainIds: [59144],
        destinationChainId: 8453,
        destinationSymbol: "ETH",
      });
      store.update(sweepId, { status });

      expect(store.update(sweepId, { status: "running", errors: ["late_recovery"] })).toMatchObject({
        status,
        errors: [],
      });
      expect(store.update(sweepId, { errors: ["late_recovery"], quoteIds: ["late-quote"] })).toMatchObject({
        status,
        errors: [],
        quoteIds: [],
      });
    }
  });

  it("keeps updated timestamps monotonic when the wall clock moves backwards", () => {
    let now = 200;
    const store = new InMemorySweepJobStore(() => now);
    store.create({
      sweepId: "clock-safe",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });

    now = 100;
    expect(store.update("clock-safe", { status: "running" })).toMatchObject({
      createdAtUnixSeconds: 200,
      updatedAtUnixSeconds: 200,
    });
  });
});

describe("AtomicFileSweepJobStore", () => {
  it("fails closed when an atomic snapshot contains an invalid job", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-state-corrupt-job-")), "state.json");
    writeFileSync(filePath, JSON.stringify({ version: 1, jobs: [{ sweepId: "missing-fields" }], audit: [] }), "utf8");

    expect(() => new AtomicFileSweepJobStore(filePath)).toThrow("restore a reviewed backup");
  });

  it("persists latest job state as an atomic JSON snapshot", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-state-")), "state.json");
    const store = new AtomicFileSweepJobStore(filePath, () => 100);

    store.create({
      sweepId: "sweep-1",
      mode: "execute",
      idempotencyKey: "button-click-1",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    store.update("sweep-1", {
      status: "awaiting_mfa",
      pollingIds: ["poll-1"],
      quoteIds: ["quote-1"],
    });

    expect(JSON.parse(readFileSync(filePath, "utf8"))).toMatchObject({
      version: 1,
      jobs: [
        {
          sweepId: "sweep-1",
          status: "awaiting_mfa",
          pollingIds: ["poll-1"],
          quoteIds: ["quote-1"],
        },
      ],
      audit: [],
    });

    const reloaded = new AtomicFileSweepJobStore(filePath, () => 200);
    expect(reloaded.findByIdempotencyKey("button-click-1")).toMatchObject({
      sweepId: "sweep-1",
      status: "awaiting_mfa",
    });
  });
});

describe("markSweepJobFailedOrUncertain", () => {
  it("keeps submission evidence active but terminalizes pre-submit failures", () => {
    const store = new InMemorySweepJobStore(() => 100);
    const create = (sweepId: string) => store.create({
      sweepId,
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });

    create("pre-submit");
    expect(markSweepJobFailedOrUncertain(store, "pre-submit", "execution_preflight_failed")).toMatchObject({
      status: "failed",
      errors: ["execution_preflight_failed"],
    });

    create("submitted");
    store.update("submitted", { status: "running", quoteIds: ["quote-1"] });
    const uncertain = markSweepJobFailedOrUncertain(store, "submitted", "sweep_job_failed");
    expect(uncertain).toMatchObject({
      status: "running",
      quoteIds: ["quote-1"],
      errors: ["sweep_job_failed", sweepJobSubmissionStateUnknown],
    });
    expect(store.findActive()).toMatchObject({ sweepId: "submitted", status: "running" });
    expect(publicExecutionFailureCategoryFromErrors(uncertain?.errors ?? [])).toBe(
      sweepJobSubmissionStateUnknown,
    );

    create("mfa");
    store.update("mfa", { status: "awaiting_mfa", pollingIds: ["poll-1"] });
    expect(markSweepJobFailedOrUncertain(store, "mfa", "sweep_job_failed")).toMatchObject({
      status: "awaiting_mfa",
      pollingIds: ["poll-1"],
    });
  });

  it("persists canonical unknown submission state as active and never creates a retry reservation", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-jobs-")), "jobs.json");
    const input = {
      sweepId: "submission-unknown",
      mode: "execute" as const,
      idempotencyKey: "submission-unknown-key",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "0x1111111111111111111111111111111111111111",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    };
    const store = new AtomicFileSweepJobStore(filePath, () => 100);
    store.reserveExecution(input);
    store.update(input.sweepId, { status: "running", quoteIds: ["quote-1"] });
    markSweepJobFailedOrUncertain(store, input.sweepId, "sweep_job_failed");

    const reloaded = new AtomicFileSweepJobStore(filePath, () => 200);
    const active = reloaded.findActive();
    expect(active).toMatchObject({
      sweepId: input.sweepId,
      status: "running",
      errors: ["sweep_job_failed", sweepJobSubmissionStateUnknown],
    });
    expect(publicExecutionFailureCategoryFromErrors(active?.errors ?? [])).toBe(
      sweepJobSubmissionStateUnknown,
    );
    expect(reloaded.reserveExecution(input)).toMatchObject({
      duplicate: true,
      job: { sweepId: input.sweepId, status: "running" },
    });
    expect(() => reloaded.reserveExecution({
      ...input,
      sweepId: "submission-unknown-retry",
      idempotencyKey: "submission-unknown-retry-key",
    })).toThrow(expect.objectContaining({ code: "PREVIEW_INTENT_REPLAYED" }));
  });

  it("maps legacy persisted unknown-submission markers to the canonical public category", () => {
    expect(publicExecutionFailureCategoryFromErrors([
      "sweep_job_failed",
      "agent_wallet_execution_state_uncertain",
    ])).toBe(sweepJobSubmissionStateUnknown);
  });
});

describe("jobStatusFromExecutionResult", () => {
  it("maps executor statuses to user-facing job statuses", () => {
    expect(jobStatusFromExecutionResult(result("completed"))).toBe("completed");
    expect(jobStatusFromExecutionResult(result("partially_completed"))).toBe("running");
    expect(jobStatusFromExecutionResult(result("partially_completed"), "running")).toBe("running");
    expect(jobStatusFromExecutionResult(result("partially_completed"), "awaiting_mfa")).toBe("awaiting_mfa");
    expect(jobStatusFromExecutionResult(result("partially_completed", ["native_gas_top_up_not_ready"]))).toBe("failed");
    expect(jobStatusFromExecutionResult(result("failed"))).toBe("failed");
    expect(jobStatusFromExecutionResult(result("expired"))).toBe("failed");
    expect(jobStatusFromExecutionResult(result("cancelled"))).toBe("cancelled");
  });

  it("rejects plaintext JSONL job lines when an encryption key is configured", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-jobs-plaintext-downgrade-"));
    const filePath = join(dir, "jobs.jsonl");
    writeFileSync(filePath, `${JSON.stringify(jobSnapshot())}\n`, "utf8");

    expect(() => readSweepJobs(filePath, { encryptionKey: "test-local-state-encryption-key" }))
      .toThrow("JSONL payload could not be decrypted");
    expect(() => new FileSweepJobStore(filePath, () => 100, { encryptionKey: "test-local-state-encryption-key" }))
      .toThrow("JSONL payload could not be decrypted");
  });

  it("accepts verified-installed-cli execution authority provenance without a public key fingerprint", () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sweep-jobs-cli-provenance-")), "jobs.jsonl");
    const store = new FileSweepJobStore(filePath, () => 100);
    const provenance = {
      source: "verified-installed-cli" as const,
      packageName: "@metamask/agent-wallet",
      packageVersion: "8.0.0",
      platform: "win32",
      architecture: "x64",
      nodeRuntime: "24.0.0",
      keyId: "verified-installed-cli-8.0.0",
      validFromUnixSeconds: 1,
      validUntilUnixSeconds: 2_000_000_000,
      sequence: 1,
      fileCount: 2,
      totalByteLength: 200,
      manifestSha256: "c".repeat(64),
    };
    store.reserveExecution({
      sweepId: "sweep-cli-provenance",
      mode: "execute",
      idempotencyKey: "attempt-cli-provenance",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      executionAuthorityProvenance: provenance,
      userAccount: "pending",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });

    expect(new FileSweepJobStore(filePath).get("sweep-cli-provenance")?.executionAuthorityProvenance).toEqual(provenance);
  });
});

function result(status: SweepExecutionResult["status"], errors: string[] = []): SweepExecutionResult {
  return {
    status,
    transactionHashes: [],
    userOperationHashes: [],
    agentWalletQuoteIds: [],
    pollingIds: [],
    skipped: [],
    errors,
  };
}

function jobSnapshot(
  overrides: Partial<ReturnType<FileSweepJobStore["create"]>> = {},
): ReturnType<FileSweepJobStore["create"]> {
  return {
    sweepId: "sweep-1",
    mode: "execute",
    status: "queued",
    userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
    sourceChainIds: [59144],
    destinationChainId: 59144,
    destinationSymbol: "ETH",
    transactionHashes: [],
    quoteIds: [],
    pollingIds: [],
    errors: [],
    createdAtUnixSeconds: 100,
    updatedAtUnixSeconds: 100,
    ...overrides,
  };
}
