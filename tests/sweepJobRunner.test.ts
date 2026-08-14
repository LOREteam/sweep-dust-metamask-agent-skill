import { describe, expect, it } from "vitest";

import type { AgentWalletAdapter } from "../src/agentWallet/agentWalletAdapter.js";
import type {
  AgentWalletPendingRequest,
  AgentWalletQuote,
  DustBalance,
  HexAddress,
  TokenMetadata,
} from "../src/domain/types.js";
import {
  activeSweepJobTaskCount,
  isSweepJobTaskActive,
  submitSweepJob,
  waitForActiveSweepJobTasks,
  type SweepJobRunnerInput,
} from "../src/jobs/sweepJobRunner.js";
import { recoverSweepJobOnce } from "../src/jobs/sweepJobRecovery.js";
import { InMemorySweepJobStore } from "../src/jobs/sweepJobStore.js";
import type { BalanceScanner } from "../src/scanner/scanner.js";
import { previewHash } from "../src/security/previewIntent.js";
import { runSweepPipeline } from "../src/service/sweepPipeline.js";
import { InMemoryStatusStore } from "../src/status/statusStore.js";

const userAccount = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress;
const lineaToken = "0x1789e0043623282d5dcc7f213d703c6d8bafbb04" as HexAddress;
const arbToken = "0x912ce59144191c1204e64559fe8253a0e49e6548" as HexAddress;

describe("submitSweepJob", () => {
  it("rejects new execute jobs before queueing when no reviewed preview hash is provided", () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    let scheduled = 0;

    expect(() =>
      submitSweepJob({
        ...input(jobStore),
        expectedPreviewHash: undefined as never,
        schedule: () => {
          scheduled += 1;
        },
      }),
    ).toThrow("reviewed preview hash");

    expect(scheduled).toBe(0);
    expect(jobStore.list()).toHaveLength(0);
  });

  it("rejects execute jobs before queueing when the reviewed plan or Preview is not retained", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const reviewedInput = await inputWithReviewedHash(jobStore);
    const { reviewedPlan: _reviewedPlan, ...inputWithoutReviewedPlan } = reviewedInput;
    let scheduled = 0;

    expect(() => submitSweepJob({
      ...inputWithoutReviewedPlan,
      schedule: () => {
        scheduled += 1;
      },
    })).toThrow("retained reviewed plan and Preview");

    expect(scheduled).toBe(0);
    expect(jobStore.list()).toHaveLength(0);
  });

  it("creates a queued job immediately and then runs the sweep task", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const pending: Promise<unknown>[] = [];

    const job = submitSweepJob({
      ...(await inputWithReviewedHash(jobStore)),
      idempotencyKey: "button-click-1",
      schedule: (task) => {
        pending.push(task());
      },
    });

    expect(job).toMatchObject({
      sweepId: "sweep-1",
      status: "queued",
      idempotencyKey: "button-click-1",
      tokenRegistryHash: "c".repeat(64),
      userAccount: "pending",
    });

    await Promise.all(pending);

    expect(jobStore.get("sweep-1")).toMatchObject({
      status: "completed",
      userAccount,
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
    });
  });

  it("owns the durable lease before a queued task starts", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    let queuedTask: (() => Promise<void>) | undefined;
    let walletCalls = 0;

    submitSweepJob({
      ...(await inputWithReviewedHash(jobStore)),
      schedule: (task) => {
        queuedTask = task;
      },
    });

    expect(isSweepJobTaskActive("sweep-1")).toBe(false);
    await expect(recoverSweepJobOnce({
      sweepId: "sweep-1",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => "0x1111111111111111111111111111111111111111",
        watchRequest: async () => {
          walletCalls += 1;
          throw new Error("wallet must not be called");
        },
        swapStatus: async () => {
          walletCalls += 1;
          throw new Error("wallet must not be called");
        },
      },
    })).rejects.toMatchObject({
      code: "RECOVERY_NOT_POSSIBLE",
      details: { stage: "execution_lease_active" },
    });
    expect(walletCalls).toBe(0);

    expect(queuedTask).toBeTypeOf("function");
    await queuedTask?.();
    expect(jobStore.get("sweep-1")?.status).toBe("completed");
  });

  it("does not call the wallet executor when the leased job becomes terminal before start", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    let queuedTask: (() => Promise<void>) | undefined;
    let executeQuoteCalls = 0;
    const reviewedInput = await inputWithReviewedHash(jobStore);

    submitSweepJob({
      ...reviewedInput,
      agentWallet: fakeAgentWallet({
        executeQuote: async () => {
          executeQuoteCalls += 1;
          throw new Error("executeQuote must not be called");
        },
      }),
      schedule: (task) => {
        queuedTask = task;
      },
    });
    jobStore.update("sweep-1", { status: "cancelled" });

    expect(queuedTask).toBeTypeOf("function");
    await expect(queuedTask?.()).resolves.toBeUndefined();
    expect(executeQuoteCalls).toBe(0);
    expect(jobStore.get("sweep-1")?.status).toBe("cancelled");
  });

  it("deduplicates repeat submit before scheduling another execution task", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const pending: Promise<unknown>[] = [];
    let scheduled = 0;
    const reviewedInput = {
      ...(await inputWithReviewedHash(jobStore)),
      idempotencyKey: "button-click-1",
      schedule: (task: () => Promise<void>) => {
        scheduled += 1;
        pending.push(task());
      },
    };

    const first = submitSweepJob(reviewedInput);
    const duplicate = submitSweepJob({
      ...reviewedInput,
      sweepId: "sweep-duplicate-click",
    });

    expect(duplicate).toEqual(first);
    expect(duplicate.sweepId).toBe("sweep-1");
    expect(scheduled).toBe(1);
    expect(jobStore.list()).toHaveLength(1);

    await Promise.all(pending);

    expect(jobStore.get("sweep-1")).toMatchObject({
      status: "completed",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
    });
  });

  it("records terminal execute results without polling ids as completed jobs", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const pending: Promise<unknown>[] = [];
    const agentWallet = fakeAgentWallet({
      executeQuote: async (): Promise<AgentWalletPendingRequest> => ({
        status: "COMPLETED",
        intent: "Immediate local swap result",
      }),
      swapStatus: async () =>
        "status: COMPLETED\ntransactionHash: 0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n",
    });
    const reviewedInput = await inputWithReviewedHash(jobStore);

    submitSweepJob({
      ...reviewedInput,
      agentWallet,
      schedule: (task) => pending.push(task()),
    });

    await Promise.all(pending);

    expect(jobStore.get("sweep-1")).toMatchObject({
      status: "completed",
      quoteIds: ["quote-1"],
      pollingIds: [],
      transactionHashes: ["0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
      errors: [],
    });
  });

  it("does not execute when cancellation wins the pre-submit checkpoint race", async () => {
    class CancelBeforeSubmitStore extends InMemorySweepJobStore {
      override update(
        sweepId: string,
        patch: Parameters<InMemorySweepJobStore["update"]>[1],
      ): ReturnType<InMemorySweepJobStore["update"]> {
        const beforeSubmit = patch.executionAttempts?.some(
          (attempt) => attempt.phase === "before_submit",
        );
        if (beforeSubmit && this.get(sweepId)?.status !== "cancelled") {
          super.update(sweepId, {
            status: "cancelled",
            errors: ["cancelled_after_stale_no_submission_evidence"],
          });
        }
        return super.update(sweepId, patch);
      }
    }

    const jobStore = new CancelBeforeSubmitStore(() => 1_000);
    const pending: Promise<unknown>[] = [];
    let executeCalls = 0;
    const reviewedInput = await inputWithReviewedHash(jobStore);

    submitSweepJob({
      ...reviewedInput,
      agentWallet: fakeAgentWallet({
        executeQuote: async (): Promise<AgentWalletPendingRequest> => {
          executeCalls += 1;
          throw new Error("cancelled job must not execute");
        },
      }),
      schedule: (task) => pending.push(task()),
    });

    await Promise.all(pending);

    expect(executeCalls).toBe(0);
    expect(jobStore.get("sweep-1")).toMatchObject({
      status: "cancelled",
      quoteIds: [],
      executionAttempts: [],
    });
  });

  it("tracks scheduled background work until its durable task finishes", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    let scheduled: (() => Promise<void>) | undefined;

    submitSweepJob({
      ...(await inputWithReviewedHash(jobStore)),
      schedule: (task) => {
        scheduled = task;
      },
    });

    expect(activeSweepJobTaskCount()).toBe(0);
    const running = scheduled!();
    expect(activeSweepJobTaskCount()).toBe(1);
    expect(isSweepJobTaskActive("sweep-1")).toBe(true);
    await expect(recoverSweepJobOnce({
      sweepId: "sweep-1",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet: {
        walletAddress: async () => "0x1111111111111111111111111111111111111111",
        watchRequest: async () => { throw new Error("recovery must not poll an active execute task"); },
        swapStatus: async () => { throw new Error("recovery must not inspect an active execute task"); },
      },
    })).rejects.toMatchObject({
      code: "RECOVERY_NOT_POSSIBLE",
      details: { stage: "execution_task_active" },
    });
    await waitForActiveSweepJobTasks();
    await running;
    expect(activeSweepJobTaskCount()).toBe(0);
    expect(isSweepJobTaskActive("sweep-1")).toBe(false);
  });

  it("terminalizes a reserved job and closes status storage when scheduling fails before start", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    let closeCount = 0;
    const statusStore = Object.assign(new InMemoryStatusStore(), {
      close: () => {
        closeCount += 1;
      },
    });
    const reviewedInput = await inputWithReviewedHash(jobStore);

    expect(() => submitSweepJob({
      ...reviewedInput,
      statusStore,
      schedule: () => {
        throw new Error("scheduler unavailable");
      },
    })).toThrow("scheduler unavailable");

    expect(jobStore.get("sweep-1")).toMatchObject({
      status: "failed",
      errors: ["sweep_job_schedule_failed"],
    });
    expect(closeCount).toBe(1);
  });


  it("executes a retained reviewed plan without requesting a replacement quote", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const pending: Promise<unknown>[] = [];
    let quoteCalls = 0;
    const agentWallet = fakeAgentWallet({
      quoteSwap: async (): Promise<AgentWalletQuote> => {
        quoteCalls += 1;
        return {
          quoteId: "quote-1",
          fromSymbol: "LINEA",
          toSymbol: "ETH",
          fromChainId: 59144,
          toChainId: 59144,
          amount: "250",
          raw: 'quoteId: quote-1\nquote:\n  destAssetAmount: "372106937124085"\n  minDestAssetAmount: "370246402438464"\n  feeData:\n    metabridge:\n      usd: "0.005510701965815235"\n  requiresApproval: true\n',
        };
      },
    });
    const base = input(jobStore);
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings: base.settings,
      nowUnixSeconds: base.nowUnixSeconds,
      scanner: base.scanner,
      agentWallet,
      tokenRegistry: base.tokenRegistry,
      tokenRegistryHash: base.tokenRegistryHash!,
      tokenRegistryMetadata: base.tokenRegistryMetadata!,
    });
    quoteCalls = 0;

    submitSweepJob({
      ...base,
      agentWallet,
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: reviewed.plan,
      reviewedPreview: reviewed.preview,
      schedule: (task) => {
        pending.push(task());
      },
    });

    await Promise.all(pending);

    expect(quoteCalls).toBe(0);
    expect(jobStore.get("sweep-1")).toMatchObject({ status: "completed" });
  });

  it("executes a retained per-chain-native Preview without destination binding fields", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const pending: Promise<unknown>[] = [];
    const bindings: unknown[] = [];
    const agentWallet = fakeAgentWallet({
      executeQuote: async (_quoteId, binding): Promise<AgentWalletPendingRequest> => {
        bindings.push(binding);
        return {
          pollingId: "poll-1",
          status: "COMPLETED",
          intent: "Execute reviewed per-chain native route",
        };
      },
    });
    const base = input(jobStore);
    const {
      destinationChainId: _destinationChainId,
      destinationSymbol: _destinationSymbol,
      ...settingsWithoutDestination
    } = base.settings;
    const settings = {
      ...settingsWithoutDestination,
      sweepMode: "per-chain-native" as const,
    };
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: base.nowUnixSeconds,
      scanner: base.scanner,
      agentWallet,
      tokenRegistry: base.tokenRegistry,
      tokenRegistryHash: base.tokenRegistryHash!,
      tokenRegistryMetadata: base.tokenRegistryMetadata!,
    });

    const job = submitSweepJob({
      ...base,
      settings,
      agentWallet,
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: reviewed.plan,
      reviewedPreview: reviewed.preview,
      schedule: (task) => {
        pending.push(task());
      },
    });

    expect(job).toMatchObject({
      status: "queued",
    });
    expect(job).not.toHaveProperty("destinationChainId");
    expect(job).not.toHaveProperty("destinationSymbol");

    await Promise.all(pending);

    expect(jobStore.get("sweep-1")).toMatchObject({ status: "completed" });
    expect(bindings).toHaveLength(1);
    expect(bindings[0]).toMatchObject({ sweepMode: "per-chain-native" });
    expect(JSON.stringify(bindings[0])).not.toContain("destinationChainId");
    expect(JSON.stringify(bindings[0])).not.toContain("destinationSymbol");
  });

  it("executes a retained multi-source Preview by source-network group and records terminal partial failure", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const pending: Promise<unknown>[] = [];
    const balances = [lineaBalance(), arbBalance()];
    const tokenRegistry = [tokenRegistryEntry(), arbTokenRegistryEntry()];
    const settings = {
      ...input(jobStore).settings,
      sourceChainIds: [59144, 42161],
    };
    let quoteCalls = 0;
    const executeCalls: string[] = [];
    const agentWallet = fakeAgentWallet({
      quoteSwap: async (quoteInput): Promise<AgentWalletQuote> => {
        quoteCalls += 1;
        return {
          quoteId: `quote-${quoteInput.fromChainId}`,
          fromSymbol: quoteInput.fromSymbol,
          toSymbol: quoteInput.toSymbol,
          fromChainId: quoteInput.fromChainId,
          toChainId: quoteInput.toChainId,
          amount: quoteInput.amount,
          raw: `quoteId: quote-${quoteInput.fromChainId}
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.005510701965815235"
  requiresApproval: true
`,
        };
      },
      executeQuote: async (quoteId): Promise<AgentWalletPendingRequest> => {
        executeCalls.push(quoteId);
        return {
          pollingId: `poll-${quoteId}`,
          status: quoteId === "quote-59144" ? "FAILED" : "COMPLETED",
          intent: "Execute reviewed source-network route",
        };
      },
      swapStatus: async () =>
        "status: COMPLETED\ntransactionHash: 0x" + "2".repeat(64) + "\n",
    });
    const base = input(jobStore);
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: base.nowUnixSeconds,
      scanner: scanner(balances),
      agentWallet,
      tokenRegistry,
      tokenRegistryHash: base.tokenRegistryHash!,
      tokenRegistryMetadata: {
        sourcePath: "in-memory",
        sha256: "c".repeat(64),
        tokenCount: 2,
        signature: { verified: true },
      },
    });
    quoteCalls = 0;
    submitSweepJob({
      ...base,
      settings,
      scanner: scanner(balances),
      postExecutionNativeBalanceReader: {
        scanNativeBalances: async (_account, chainIds) => chainIds.map((chainId) => ({
          chainId,
          symbol: "ETH",
          amount: "0",
          amountRaw: chainId === 59144 && executeCalls.length >= 2 ? "101" : "100",
          usdValue: "0",
          assetId: `eip155:${chainId}/slip44:60`,
        })),
      },
      agentWallet,
      tokenRegistry,
      tokenRegistryMetadata: {
        sourcePath: "in-memory",
        sha256: "c".repeat(64),
        tokenCount: 2,
        signature: { verified: true },
      },
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: reviewed.plan,
      reviewedPreview: reviewed.preview,
      schedule: (task) => pending.push(task()),
    });

    await Promise.all(pending);

    expect(quoteCalls).toBe(0);
    expect(executeCalls).toEqual(["quote-59144", "quote-42161"]);
    expect(jobStore.get("sweep-1")).toMatchObject({
      status: "failed",
      chainExecutionTotalCount: 2,
      chainExecutionCompletedCount: 1,
      chainExecutionFailedCount: 1,
      chainExecutionRemainingCount: 0,
      creditedRecoveryQuoteIds: ["quote-42161"],
      transactionHashes: [("0x" + "2".repeat(64)) as `0x${string}`],
      errors: ["agent_wallet_execution_failed"],
    });
  });
  it("requires a fresh Preview instead of refreshing an expired retained quote", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const pending: Promise<unknown>[] = [];
    let quoteCalls = 0;
    const agentWallet = fakeAgentWallet({
      quoteSwap: async (): Promise<AgentWalletQuote> => {
        quoteCalls += 1;
return {
          quoteId: "quote-refreshed",
          fromSymbol: "LINEA",
          toSymbol: "ETH",
          fromChainId: 59144,
          toChainId: 59144,
          amount: "250",
          raw: 'quoteId: quote-refreshed\nquote:\n  destAssetAmount: "372106937124085"\n  minDestAssetAmount: "370246402438464"\n  feeData:\n    metabridge:\n      usd: "0.005510701965815235"\n  requiresApproval: true\n',
        };
      },
    });
    const base = input(jobStore);
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings: base.settings,
      nowUnixSeconds: base.nowUnixSeconds,
      scanner: base.scanner,
      agentWallet,
      tokenRegistry: base.tokenRegistry,
      tokenRegistryHash: base.tokenRegistryHash!,
      tokenRegistryMetadata: base.tokenRegistryMetadata!,
    });
    quoteCalls = 0;
    const expiredPlan = {
      ...reviewed.plan,
      steps: reviewed.plan.steps.map((step) => ({
        ...step,
        quote: { ...step.quote, expiresAtUnixSeconds: 0 },
      })),
    };

    submitSweepJob({
      ...base,
      agentWallet,
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: expiredPlan,
      reviewedPreview: reviewed.preview,
      schedule: (task) => pending.push(task()),
    });
    await Promise.all(pending);

    expect(quoteCalls).toBe(0);
    expect(jobStore.get("sweep-1")).toMatchObject({
      status: "failed",
      errors: ["quote_expired_requires_fresh_preview"],
    });
  });

  it("does not request a replacement quote after expiry", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const pending: Promise<unknown>[] = [];
    const executeCalls: string[] = [];
    const agentWallet = fakeAgentWallet({
      quoteSwap: async (): Promise<AgentWalletQuote> => ({
        quoteId: "quote-worse-refresh",
        fromSymbol: "LINEA",
        toSymbol: "ETH",
        fromChainId: 59144,
        toChainId: 59144,
        amount: "250",
        raw: 'quoteId: quote-worse-refresh\nquote:\n  destAssetAmount: "372106937124085"\n  minDestAssetAmount: "1"\n  feeData:\n    metabridge:\n      usd: "0.005510701965815235"\n',
      }),
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        executeCalls.push("executeQuote");
        throw new Error("worse refresh must not execute");
      },
    });
    const base = input(jobStore);
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings: base.settings,
      nowUnixSeconds: base.nowUnixSeconds,
      scanner: base.scanner,
      agentWallet: fakeAgentWallet(),
      tokenRegistry: base.tokenRegistry,
      tokenRegistryHash: base.tokenRegistryHash!,
      tokenRegistryMetadata: base.tokenRegistryMetadata!,
    });
    const expiredPlan = {
      ...reviewed.plan,
      steps: reviewed.plan.steps.map((step) => ({
        ...step,
        quote: { ...step.quote, expiresAtUnixSeconds: 0 },
      })),
    };

    submitSweepJob({
      ...base,
      agentWallet,
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: expiredPlan,
      reviewedPreview: reviewed.preview,
      schedule: (task) => pending.push(task()),
    });
    await Promise.all(pending);

    expect(executeCalls).toEqual([]);
    expect(jobStore.get("sweep-1")).toMatchObject({
      status: "failed",
      errors: ["quote_expired_requires_fresh_preview"],
    });
  });

  it("stops multi-source execution when the first submitted chain has an uncertain result", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const pending: Promise<unknown>[] = [];
    const settings = {
      ...input(jobStore).settings,
      sourceChainIds: [59144, 42161],
    };
    const balances = [lineaBalance(), arbBalance()];
    const tokenRegistry = [tokenRegistryEntry(), arbTokenRegistryEntry()];
    let activeScanChainIds: number[] = [];
    const submitScanner: BalanceScanner = {
      scan: async (_account, chainIds) => {
        activeScanChainIds = [...chainIds];
        return balances.filter((balance) => chainIds.includes(balance.chainId));
      },
      tokenBalanceRaw: async ({ chainId, token }) => balances.some((balance) =>
        balance.chainId === chainId && balance.token.toLowerCase() === token.toLowerCase()
      ) ? 0n : undefined,
    };
    const scanCalls: number[][] = [];
    const executeCalls: string[] = [];
    const statusCalls: string[] = [];
    const scanner: BalanceScanner = {
      scan: async (_account, chainIds) => {
        scanCalls.push([...chainIds]);
        return balances.filter((balance) => chainIds.includes(balance.chainId));
      },
    };
    const agentWallet = fakeAgentWallet({
      quoteSwap: async (quoteInput): Promise<AgentWalletQuote> => ({
        quoteId: `quote-${quoteInput.fromChainId}`,
        fromSymbol: quoteInput.fromSymbol,
        toSymbol: quoteInput.toSymbol,
        fromChainId: quoteInput.fromChainId,
        toChainId: quoteInput.toChainId,
        amount: quoteInput.amount,
        raw: `quoteId: quote-${quoteInput.fromChainId}
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.005510701965815235"
  requiresApproval: true
`,
      }),
      executeQuote: async (quoteId): Promise<AgentWalletPendingRequest> => {
        executeCalls.push(quoteId);
        if (quoteId === "quote-59144") {
          throw new Error("first chain failed with noisy internals");
        }
        return {
          pollingId: "poll-42161",
          status: "COMPLETED",
          intent: "Swap ARB to ETH",
        };
      },
      swapStatus: async (quoteId) => {
        statusCalls.push(quoteId);
        return "status: COMPLETED\ntransactionHash: 0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n";
      },
    });
    const reviewedAgentWallet = fakeAgentWallet({
      quoteSwap: async (quoteInput): Promise<AgentWalletQuote> => ({
        quoteId: `quote-${quoteInput.fromChainId}`,
        fromSymbol: quoteInput.fromSymbol,
        toSymbol: quoteInput.toSymbol,
        fromChainId: quoteInput.fromChainId,
        toChainId: quoteInput.toChainId,
        amount: quoteInput.amount,
        raw: `quoteId: quote-${quoteInput.fromChainId}
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.005510701965815235"
  requiresApproval: true
`,
      }),
    });    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet,
      tokenRegistryHash: "c".repeat(64),
      tokenRegistryMetadata: {
        sourcePath: "in-memory",
        sha256: "c".repeat(64),
        tokenCount: 2,
        signature: { verified: true },
      },
      tokenRegistry,
    });
    scanCalls.length = 0;
    executeCalls.length = 0;
    statusCalls.length = 0;

    submitSweepJob({
      ...input(jobStore),
      settings,
      scanner,
      agentWallet,
      tokenRegistry,
      tokenRegistryMetadata: {
        sourcePath: "in-memory",
        sha256: "c".repeat(64),
        tokenCount: 2,
        signature: { verified: true },
      },
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: reviewed.plan,
      reviewedPreview: reviewed.preview,
      schedule: (task) => {
        pending.push(task());
      },
    });

    await Promise.all(pending);

    expect(scanCalls[0]).toEqual([59144, 42161]);
    expect(executeCalls).toEqual(["quote-59144"]);
    expect(statusCalls).toEqual([]);
    expect(jobStore.get("sweep-1")).toMatchObject({
      status: "running",
      sourceChainIds: [59144, 42161],
      chainExecutionTotalCount: 2,
      chainExecutionCompletedCount: 0,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 2,
      quoteIds: ["quote-59144"],
      pollingIds: [],
      transactionHashes: [],
      errors: ["agent_wallet_execution_failed", "submission_state_unknown"],
    });
  });

  it.each(["AWAITING_MFA", "PENDING", "BROADCASTED"] as const)(
    "stops multi-source execution when the first submitted chain remains %s",
    async (status) => {
      const jobStore = new InMemorySweepJobStore(() => 1_000);
      const pending: Promise<unknown>[] = [];
      const settings = {
        ...input(jobStore).settings,
        sourceChainIds: [59144, 42161],
      };
      const balances = [lineaBalance(), arbBalance()];
      const tokenRegistry = [tokenRegistryEntry(), arbTokenRegistryEntry()];
      const scanCalls: number[][] = [];
      const executeCalls: string[] = [];
      const watchCalls: string[] = [];
      const scanner: BalanceScanner = {
        scan: async (_account, chainIds) => {
          scanCalls.push([...chainIds]);
          return balances.filter((balance) => chainIds.includes(balance.chainId));
        },
      };
      const agentWallet = fakeAgentWallet({
        quoteSwap: async (quoteInput): Promise<AgentWalletQuote> => ({
          quoteId: `quote-${quoteInput.fromChainId}`,
          fromSymbol: quoteInput.fromSymbol,
          toSymbol: quoteInput.toSymbol,
          fromChainId: quoteInput.fromChainId,
          toChainId: quoteInput.toChainId,
          amount: quoteInput.amount,
          raw: `quoteId: quote-${quoteInput.fromChainId}
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.005510701965815235"
  requiresApproval: true
`,
        }),
        executeQuote: async (quoteId): Promise<AgentWalletPendingRequest> => {
          executeCalls.push(quoteId);
          return {
            pollingId: `poll-${quoteId}`,
            status,
            intent: `Swap ${quoteId}`,
          };
        },
        watchRequest: async (pollingId): Promise<AgentWalletPendingRequest> => {
          watchCalls.push(pollingId);
          return {
            pollingId,
            status,
            intent: `Still ${status}`,
          };
        },
      });
      const reviewed = await runSweepPipeline({
        mode: "quote",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: true,
        settings,
        nowUnixSeconds: 1_000,
        scanner,
        agentWallet,
        tokenRegistryHash: "c".repeat(64),
        tokenRegistryMetadata: {
          sourcePath: "in-memory",
          sha256: "c".repeat(64),
          tokenCount: 2,
          signature: { verified: true },
        },
        tokenRegistry,
      });
      scanCalls.length = 0;
      executeCalls.length = 0;
      watchCalls.length = 0;

      submitSweepJob({
        ...input(jobStore),
        settings,
        scanner,
        agentWallet,
        tokenRegistry,
        tokenRegistryMetadata: {
          sourcePath: "in-memory",
          sha256: "c".repeat(64),
          tokenCount: 2,
          signature: { verified: true },
        },
        expectedPreviewHash: previewHash(reviewed.preview),
        reviewedPlan: reviewed.plan,
        reviewedPreview: reviewed.preview,
        schedule: (task) => {
          pending.push(task());
        },
      });

      await Promise.all(pending);

      expect(scanCalls[0]).toEqual([59144, 42161]);
      expect(executeCalls).toEqual(["quote-59144"]);
      expect(watchCalls).toEqual([`poll-quote-59144`]);
      expect(jobStore.get("sweep-1")).toMatchObject({
        status: status === "AWAITING_MFA" ? "awaiting_mfa" : "running",
        sourceChainIds: [59144, 42161],
        chainExecutionTotalCount: 2,
        chainExecutionCompletedCount: 0,
        chainExecutionFailedCount: 0,
        chainExecutionRemainingCount: 2,
        quoteIds: ["quote-59144"],
        pollingIds: ["poll-quote-59144"],
        transactionHashes: [],
        errors: [],
      });
    },
  );

  it("executes the retained multi-source plan without requesting drifted replacement quotes", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const pending: Promise<unknown>[] = [];
    const settings = {
      ...input(jobStore).settings,
      sourceChainIds: [59144, 42161],
    };
    const balances = [lineaBalance(), arbBalance()];
    const tokenRegistry = [tokenRegistryEntry(), arbTokenRegistryEntry()];
    let activeScanChainIds: number[] = [];
    const quoteCallsByChain = new Map<number, number>();
    const executeCalls: string[] = [];
    const submitScanner: BalanceScanner = {
      scan: async (_account, chainIds) => {
        activeScanChainIds = [...chainIds];
        return balances.filter((balance) => chainIds.includes(balance.chainId));
      },
      tokenBalanceRaw: async ({ chainId, token }) => balances.some((balance) =>
        balance.chainId === chainId && balance.token.toLowerCase() === token.toLowerCase()
      ) ? 0n : undefined,
    };
    const agentWallet = fakeAgentWallet({
      quoteSwap: async (quoteInput): Promise<AgentWalletQuote> => {
        const count = (quoteCallsByChain.get(quoteInput.fromChainId) ?? 0) + 1;
        quoteCallsByChain.set(quoteInput.fromChainId, count);
        const driftedLineaAmount = quoteInput.fromChainId === 59144 && quoteInput.toChainId === 59144 && activeScanChainIds.length === 1 && activeScanChainIds[0] === 59144;
        return {
          quoteId: `quote-${quoteInput.fromChainId}`,
          fromSymbol: quoteInput.fromSymbol,
          toSymbol: quoteInput.toSymbol,
          fromChainId: quoteInput.fromChainId,
          toChainId: quoteInput.toChainId,
          amount: quoteInput.amount,
          raw: `quoteId: quote-${quoteInput.fromChainId}
quote:
  destAssetAmount: "${driftedLineaAmount ? "472106937124085" : "372106937124085"}"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.005510701965815235"
  requiresApproval: true
`,
        };
      },
      executeQuote: async (quoteId): Promise<AgentWalletPendingRequest> => {
        executeCalls.push(quoteId);
        return {
          pollingId: `poll-${quoteId}`,
          status: "COMPLETED",
          intent: `Swap ${quoteId}`,
        };
      },
      swapStatus: async () => "status: COMPLETED\ntransactionHash: 0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n",
    });
    const reviewedAgentWallet = fakeAgentWallet({
      quoteSwap: async (quoteInput): Promise<AgentWalletQuote> => ({
        quoteId: `quote-${quoteInput.fromChainId}`,
        fromSymbol: quoteInput.fromSymbol,
        toSymbol: quoteInput.toSymbol,
        fromChainId: quoteInput.fromChainId,
        toChainId: quoteInput.toChainId,
        amount: quoteInput.amount,
        raw: `quoteId: quote-${quoteInput.fromChainId}
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.005510701965815235"
  requiresApproval: true
`,
      }),
    });    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner(balances),
      agentWallet: reviewedAgentWallet,
      tokenRegistryHash: "c".repeat(64),
      tokenRegistryMetadata: {
        sourcePath: "in-memory",
        sha256: "c".repeat(64),
        tokenCount: 2,
        signature: { verified: true },
      },
      tokenRegistry,
    });

    submitSweepJob({
      ...input(jobStore),
      settings,
      scanner: submitScanner,
      postExecutionNativeBalanceReader: {
        scanNativeBalances: async (_account, chainIds) => chainIds.map((chainId) => ({
          chainId,
          symbol: "ETH",
          amount: "0",
          amountRaw: chainId === 59144 && executeCalls.length > 0 ? "370246402438564" : "100",
          usdValue: "0",
          assetId: `eip155:${chainId}/slip44:60`,
        })),
      },
      agentWallet,
      tokenRegistry,
      tokenRegistryMetadata: {
        sourcePath: "in-memory",
        sha256: "c".repeat(64),
        tokenCount: 2,
        signature: { verified: true },
      },
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: reviewed.plan,
      reviewedPreview: reviewed.preview,
      schedule: (task) => {
        pending.push(task());
      },
    });

    await Promise.all(pending);

    expect(quoteCallsByChain.size).toBe(0);
    expect(executeCalls).toEqual(["quote-59144", "quote-42161"]);
    expect(jobStore.get("sweep-1")).toMatchObject({
      status: "failed",
      chainExecutionCompletedCount: 2,
      chainExecutionFailedCount: 0,
      errors: ["post_execution_destination_balance_not_increased"],
    });
  });
  it("returns the existing job for a repeated idempotency key without scheduling another task", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    let scheduled = 0;
    const reviewedInput = await inputWithReviewedHash(jobStore);

    const first = submitSweepJob({
      ...reviewedInput,
      idempotencyKey: "button-click-1",
      schedule: () => {
        scheduled += 1;
      },
    });
    const second = submitSweepJob({
      ...reviewedInput,
      sweepId: "sweep-2",
      idempotencyKey: "button-click-1",
      schedule: () => {
        scheduled += 1;
      },
    });

    expect(second).toEqual(first);
    expect(scheduled).toBe(1);
    expect(jobStore.list()).toHaveLength(1);
  });

  it("deduplicates repeat submit after a durable pre-submit checkpoint without a second execute", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const pending: Promise<unknown>[] = [];
    const executedQuoteIds: string[] = [];
    let scheduled = 0;
    let releaseExecute: (() => void) | undefined;
    let signalExecuteStarted: (() => void) | undefined;
    const executeBlocked = new Promise<void>((resolve) => {
      releaseExecute = resolve;
    });
    const executeStarted = new Promise<void>((resolve) => {
      signalExecuteStarted = resolve;
    });

    const first = submitSweepJob({
      ...await inputWithReviewedHash(jobStore),
      idempotencyKey: "button-click-inflight",
      agentWallet: fakeAgentWallet({
        executeQuote: async (quoteId): Promise<AgentWalletPendingRequest> => {
          executedQuoteIds.push(quoteId);
          signalExecuteStarted?.();
          await executeBlocked;
          return {
            pollingId: "poll-1",
            status: "COMPLETED",
            intent: "Swap LINEA to ETH",
          };
        },
      }),
      schedule: (task) => {
        scheduled += 1;
        pending.push(task());
      },
    });

    await executeStarted;
    expect(jobStore.get("sweep-1")).toMatchObject({
      status: "running",
      executionAttempts: [
        {
          quoteId: "quote-1",
          phase: "before_submit",
        },
      ],
    });
    expect(executedQuoteIds).toEqual(["quote-1"]);

    const duplicate = submitSweepJob({
      ...await inputWithReviewedHash(jobStore),
      sweepId: "sweep-repeat-inflight",
      idempotencyKey: "button-click-inflight",
      schedule: () => {
        scheduled += 1;
      },
    });

    expect(duplicate).toMatchObject({
      sweepId: first.sweepId,
      status: "running",
      idempotencyKey: "button-click-inflight",
    });
    expect(scheduled).toBe(1);
    expect(jobStore.list()).toHaveLength(1);
    expect(executedQuoteIds).toEqual(["quote-1"]);

    releaseExecute?.();
    await Promise.all(pending);

    expect(jobStore.get("sweep-1")).toMatchObject({
      status: "completed",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
    });
    expect(executedQuoteIds).toEqual(["quote-1"]);
  });

  it("returns a terminal existing job on repeat-submit without executing another quote", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const pending: Promise<unknown>[] = [];
    const executedQuoteIds: string[] = [];
    let scheduled = 0;

    const first = submitSweepJob({
      ...await inputWithReviewedHash(jobStore),
      idempotencyKey: "button-click-terminal",
      agentWallet: fakeAgentWallet({
        executeQuote: async (quoteId): Promise<AgentWalletPendingRequest> => {
          executedQuoteIds.push(quoteId);
          return {
            pollingId: "poll-1",
            status: "COMPLETED",
            intent: "Swap LINEA to ETH",
          };
        },
      }),
      schedule: (task) => {
        scheduled += 1;
        pending.push(task());
      },
    });

    await Promise.all(pending);

    const second = submitSweepJob({
      ...await inputWithReviewedHash(jobStore),
      sweepId: "sweep-repeat",
      idempotencyKey: "button-click-terminal",
      schedule: () => {
        scheduled += 1;
      },
    });

    expect(first.sweepId).toBe("sweep-1");
    expect(second).toMatchObject({
      sweepId: "sweep-1",
      status: "completed",
      idempotencyKey: "button-click-terminal",
    });
    expect(executedQuoteIds).toEqual(["quote-1"]);
    expect(scheduled).toBe(1);
    expect(jobStore.list()).toHaveLength(1);
  });

  it("returns the awaiting MFA job on repeat-submit without scheduling another execution", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const pending: Promise<unknown>[] = [];
    const executedQuoteIds: string[] = [];
    let scheduled = 0;

    const first = submitSweepJob({
      ...await inputWithReviewedHash(jobStore),
      idempotencyKey: "button-click-awaiting-mfa",
      agentWallet: fakeAgentWallet({
        executeQuote: async (quoteId): Promise<AgentWalletPendingRequest> => {
          executedQuoteIds.push(quoteId);
          return {
            pollingId: "poll-1",
            status: "AWAITING_MFA",
            intent: "Swap LINEA to ETH",
          };
        },
        watchRequest: async (): Promise<AgentWalletPendingRequest> => ({
          pollingId: "poll-1",
          status: "AWAITING_MFA",
          intent: "Waiting for Guard Mode approval",
        }),
      }),
      schedule: (task) => {
        scheduled += 1;
        pending.push(task());
      },
    });

    await Promise.all(pending);

    const second = submitSweepJob({
      ...await inputWithReviewedHash(jobStore),
      sweepId: "sweep-repeat-awaiting-mfa",
      idempotencyKey: "button-click-awaiting-mfa",
      schedule: () => {
        scheduled += 1;
      },
    });

    expect(first.sweepId).toBe("sweep-1");
    expect(second).toMatchObject({
      sweepId: "sweep-1",
      status: "awaiting_mfa",
      idempotencyKey: "button-click-awaiting-mfa",
    });
    expect(executedQuoteIds).toEqual(["quote-1"]);
    expect(scheduled).toBe(1);
    expect(jobStore.list()).toHaveLength(1);
  });

  it("marks the job failed when the background task throws", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const pending: Promise<unknown>[] = [];

    submitSweepJob({
      ...await inputWithReviewedHash(jobStore),
      scanner: {
        scan: async () => {
          throw new Error("scanner failed with noisy internals");
        },
      },
      schedule: (task) => {
        pending.push(task());
      },
    });

    await Promise.all(pending);

    expect(jobStore.get("sweep-1")).toMatchObject({
      status: "failed",
      errors: ["agent_wallet_quote_failed"],
    });
  });

  it("keeps the terminal job result when optional status-store cleanup fails", async () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const pending: Promise<unknown>[] = [];
    const statusStore = Object.assign(new InMemoryStatusStore(), {
      close: () => {
        throw new Error("close failed");
      },
    });

    submitSweepJob({
      ...await inputWithReviewedHash(jobStore),
      statusStore,
      scanner: {
        scan: async () => {
          throw new Error("scanner failed");
        },
      },
      schedule: (task) => pending.push(task()),
    });

    await expect(Promise.all(pending)).resolves.toBeDefined();
    expect(jobStore.get("sweep-1")).toMatchObject({ status: "failed" });
  });

});

function input(jobStore: InMemorySweepJobStore): SweepJobRunnerInput {
  return {
    sweepId: "sweep-1",
    settings: {
      sweepMode: "single-destination",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
      minDustUsdPerToken: "0",
      maxDustUsdPerToken: "5",
      minNetProfitUsd: "0",
      maxTotalSweepUsd: "20",
      maxGasAndFeesUsd: "3",
    },
    includeRaw: false,
    waitForMfa: true,
    nowUnixSeconds: 1_000,
    scanner: scanner([lineaBalance()]),
    agentWallet: fakeAgentWallet(),
    statusStore: new InMemoryStatusStore(),
    jobStore,
    previewIntentHash: "d".repeat(64),
    tokenRegistryHash: "c".repeat(64),
    tokenRegistryMetadata: {
      sourcePath: "in-memory",
      sha256: "c".repeat(64),
      tokenCount: 1,
      signature: { verified: true },
    },
    tokenRegistry: [tokenRegistryEntry()],
  };
}

async function inputWithReviewedHash(jobStore: InMemorySweepJobStore): Promise<SweepJobRunnerInput> {
  const base = input(jobStore);
  const reviewed = await runSweepPipeline({
    mode: "quote",
    allowDemoAccount: false,
    includeRaw: false,
    waitForMfa: true,
    settings: base.settings,
    nowUnixSeconds: base.nowUnixSeconds,
    scanner: base.scanner,
    agentWallet: base.agentWallet,
    tokenRegistryHash: base.tokenRegistryHash!,
    tokenRegistryMetadata: base.tokenRegistryMetadata!,
    tokenRegistry: base.tokenRegistry,
  });
  return {
    ...base,
    expectedPreviewHash: previewHash(reviewed.preview),
    reviewedPlan: reviewed.plan,
    reviewedPreview: reviewed.preview,
  };
}

function arbTokenRegistryEntry(): TokenMetadata {
  return {
    ...tokenRegistryEntry(),
    chainId: 42161,
    token: arbToken,
    symbol: "ARB",
  };
}

function tokenRegistryEntry(): TokenMetadata {
  return {
    chainId: 59144,
    token: lineaToken,
    symbol: "LINEA",
    decimals: 18,
    riskLevel: "safe",
    riskReasons: ["Curated test token"],
    executableByDefault: true,
    governance: {
      reviewedAt: "2026-06-19",
      reviewer: "unit-test",
      evidence: ["Test fixture registry metadata"],
      rollbackTrigger: "Disable fixture token when test safety assumptions change",
    },
  };
}

function scanner(balances: DustBalance[]): BalanceScanner {
  return {
    scan: async () => balances,
    tokenBalanceRaw: async ({ chainId, token }) => balances.some((balance) =>
      balance.chainId === chainId && balance.token.toLowerCase() === token.toLowerCase()
    ) ? 0n : undefined,
  };
}

function fakeAgentWallet(
  overrides: Partial<Pick<
    AgentWalletAdapter,
    "walletAddress" | "quoteSwap" | "authStatus" | "initShow" | "executeQuote" | "watchRequest" | "swapStatus"
  >> = {},
): Pick<
  AgentWalletAdapter,
  "walletAddress" | "quoteSwap" | "authStatus" | "initShow" | "executeQuote" | "watchRequest" | "swapStatus"
> {
  return {
    walletAddress: async () => userAccount,
    authStatus: async () => "authenticated: true\n",
    initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
    quoteSwap: async (): Promise<AgentWalletQuote> => ({
      quoteId: "quote-1",
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      fromChainId: 59144,
      toChainId: 59144,
      amount: "250",
      raw: `quoteId: quote-1
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.005510701965815235"
  requiresApproval: true
`,
    }),
    executeQuote: async (): Promise<AgentWalletPendingRequest> => ({
      pollingId: "poll-1",
      status: "COMPLETED",
      intent: "Swap LINEA to ETH",
    }),
    watchRequest: async (): Promise<AgentWalletPendingRequest> => ({
      pollingId: "poll-1",
      status: "COMPLETED",
      intent: "Swap LINEA to ETH",
    }),
    swapStatus: async () => "status: COMPLETED\n",
    ...overrides,
  };
}

function arbBalance(): DustBalance {
  return {
    ...lineaBalance(),
    chainId: 42161,
    token: arbToken,
    symbol: "ARB",
  };
}

function lineaBalance(): DustBalance {
  return {
    chainId: 59144,
    token: lineaToken,
    symbol: "LINEA",
    decimals: 18,
    balanceRaw: 250_000_000_000_000_000_000n,
    humanAmount: "250",
    usdValue: "0.626065",
    isDust: true,
  };
}
