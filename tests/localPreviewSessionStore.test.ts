import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { LocalPreviewSessionRecord } from "../src/skills/localPreviewSessionStore.js";
import { LocalPreviewSessionStore } from "../src/skills/localPreviewSessionStore.js";
import { previewIntentTokenHash } from "../src/security/previewIntent.js";

const temporaryDirectories: string[] = [];
const runtimeBindingHash = "9".repeat(64);

beforeEach(() => {
  process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL = "1";
});

afterEach(() => {
  delete process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL;
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("local Preview session store", () => {
  it("encrypts quote capabilities, restores bigint fields, and consumes exactly once", () => {
    const directory = temporaryDirectory();
    const store = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const record = previewSessionRecord();

    store.save(record, 100);

    const sessionPath = join(directory, `${previewIntentTokenHash(record.previewIntent.token)}.json`);
    const storedBytes = readFileSync(sessionPath, "utf8");
    expect(storedBytes).not.toContain("quote-capability-that-must-stay-private");
    expect(storedBytes).not.toContain("0x1111111111111111111111111111111111111111");
    expect(store.read(record.previewIntent.token, 101).plan.expectedDestinationAmountRaw).toBe(100n);
    expect(store.consume(record.previewIntent.token, 102).plan.steps[0]?.quote.agentWalletQuoteId).toBe(
      "quote-capability-that-must-stay-private",
    );
    expect(() => store.consume(record.previewIntent.token, 103)).toThrow("already consumed");
  });

  it("stores runtime sessions under the opaque public Preview token", () => {
    const directory = temporaryDirectory();
    const store = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const record = previewSessionRecord();
    record.publicPreviewIntentToken = `preview_${"a".repeat(43)}`;

    store.save(record, 100);

    const publicSessionPath = join(directory, `${previewIntentTokenHash(record.publicPreviewIntentToken)}.json`);
    const internalSessionPath = join(directory, `${previewIntentTokenHash(record.previewIntent.token)}.json`);
    expect(readdirSync(directory)).toEqual([`${previewIntentTokenHash(record.publicPreviewIntentToken)}.json`]);
    expect(readFileSync(publicSessionPath, "utf8")).not.toContain(record.previewIntent.token);
    expect(() => readFileSync(internalSessionPath, "utf8")).toThrow();
    const retained = store.read(record.publicPreviewIntentToken, 101);
    expect(retained.publicPreviewIntentToken).toBe(record.publicPreviewIntentToken);
    expect(retained.previewIntent.token).toBe(record.previewIntent.token);
    expect(() => store.read(record.previewIntent.token, 101)).toThrow("already consumed");
  });

  it("fails closed on tampering and expiry", () => {
    const directory = temporaryDirectory();
    const store = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const record = previewSessionRecord();
    store.save(record, 100);
    const sessionPath = join(directory, `${previewIntentTokenHash(record.previewIntent.token)}.json`);
    const stored = readFileSync(sessionPath, "utf8");
    const envelope = JSON.parse(stored) as { ciphertext: string };
    envelope.ciphertext = `${envelope.ciphertext.startsWith("A") ? "B" : "A"}${envelope.ciphertext.slice(1)}`;
    writeFileSync(sessionPath, JSON.stringify(envelope), "utf8");

    expect(() => store.read(record.previewIntent.token, 101)).toThrow("integrity check failed");

    const secondDirectory = temporaryDirectory();
    const expiringStore = new LocalPreviewSessionStore({
      directory: secondDirectory,
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    expiringStore.save(record, 100);
    expect(() => expiringStore.read(record.previewIntent.token, 200)).toThrow("has expired");
    expect(expiringStore.pruneExpired(200)).toBe(1);
  });

  it("rejects a symlinked Preview session file", () => {
    if (process.platform === "win32") {
      return;
    }
    const sourceDirectory = temporaryDirectory();
    const destinationDirectory = temporaryDirectory();
    const options = {
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    };
    const sourceStore = new LocalPreviewSessionStore({ directory: sourceDirectory, ...options });
    const destinationStore = new LocalPreviewSessionStore({ directory: destinationDirectory, ...options });
    const record = previewSessionRecord();
    sourceStore.save(record, 100);
    const fileName = `${previewIntentTokenHash(record.previewIntent.token)}.json`;
    symlinkSync(join(sourceDirectory, fileName), join(destinationDirectory, fileName), "file");

    expect(() => destinationStore.read(record.previewIntent.token, 101)).toThrow("integrity check failed");
  });

  it("rejects malformed or execution-shaped plans before writing a session", () => {
    const store = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const malformed = previewSessionRecord();
    (malformed.plan.steps[0]!.quote as unknown as Record<string, unknown>)["providerRequest"] = {
      method: "eth_sendTransaction",
    };

    expect(() => store.save(malformed, 100)).toThrow("malformed");
  });

  it("rejects malformed settings and cross-object Preview binding drift", () => {
    const store = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const malformedSettings = previewSessionRecord();
    malformedSettings.settings.maxGasAndFeesUsd = "NaN";
    expect(() => store.save(malformedSettings, 100)).toThrow("malformed");

    const mismatchedDestination = previewSessionRecord();
    mismatchedDestination.previewIntent.token = `${"6".repeat(48)}.${"5".repeat(43)}`;
    mismatchedDestination.settings.destinationChainId = 10;
    expect(() => store.save(mismatchedDestination, 100)).toThrow("malformed");

    const mismatchedRegistry = previewSessionRecord();
    mismatchedRegistry.previewIntent.token = `${"8".repeat(48)}.${"9".repeat(43)}`;
    mismatchedRegistry.tokenRegistryHash = "f".repeat(64);
    expect(() => store.save(mismatchedRegistry, 100)).toThrow("malformed");

    const missingSweepMode = previewSessionRecord();
    missingSweepMode.previewIntent.token = `${"7".repeat(48)}.${"8".repeat(43)}`;
    delete (missingSweepMode.settings as unknown as Record<string, unknown>)["sweepMode"];
    expect(() => store.save(missingSweepMode, 100)).toThrow("malformed");
  });

  it("rejects sessions with an unbounded lifetime or a clock before issuance", () => {
    const store = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const unbounded = previewSessionRecord();
    unbounded.expiresAtUnixSeconds = 3_701;
    unbounded.previewIntent.expiresAtUnixSeconds = 3_701;
    expect(() => store.save(unbounded, 100)).toThrow("malformed");

    expect(() => store.save(previewSessionRecord(), 0)).toThrow("clock is invalid");
  });

  it("invalidates old runtime sessions and permits a fresh Preview after update", () => {
    const directory = temporaryDirectory();
    const oldStore = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const oldRecord = previewSessionRecord();
    oldStore.save(oldRecord, 100);

    const nextRuntimeBindingHash = "7".repeat(64);
    const newStore = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash: nextRuntimeBindingHash,
    });
    expect(() => newStore.read(oldRecord.previewIntent.token, 101)).toThrow("malformed");

    const freshRecord = previewSessionRecord();
    freshRecord.runtimeBindingHash = nextRuntimeBindingHash;
    freshRecord.previewIntent.token = `${"f".repeat(48)}.${"a".repeat(43)}`;
    newStore.save(freshRecord, 101);
    expect(newStore.read(freshRecord.previewIntent.token, 102).runtimeBindingHash).toBe(nextRuntimeBindingHash);
    expect(() => newStore.read(oldRecord.previewIntent.token, 102)).toThrow("already consumed");
  });

  it("does not overwrite an existing Preview session with the same token", () => {
    const directory = temporaryDirectory();
    const store = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const record = previewSessionRecord();
    store.save(record, 100);

    expect(() => store.save(record, 101)).toThrow("already exists");
    expect(store.read(record.previewIntent.token, 102).createdAtUnixSeconds).toBe(100);
  });

  it("atomically binds one consent proof without increasing the active-session count", () => {
    const directory = temporaryDirectory();
    const store = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
      maxSessions: 1,
    });
    const record = previewSessionRecord();
    store.save(record, 100);

    const authorized = store.authorizeConsent(record.previewIntent.token, {
      proofHash: "7".repeat(64),
      issuedAtUnixSeconds: 101,
      expiresAtUnixSeconds: 150,
    }, 101);

    expect(authorized.consentAuthorization).toEqual({
      proofHash: "7".repeat(64),
      issuedAtUnixSeconds: 101,
      expiresAtUnixSeconds: 150,
    });
    const sessionPath = join(directory, `${previewIntentTokenHash(record.previewIntent.token)}.json`);
    expect(readFileSync(sessionPath, "utf8")).not.toContain("7".repeat(64));
    expect(() => store.authorizeConsent(record.previewIntent.token, {
      proofHash: "8".repeat(64),
      issuedAtUnixSeconds: 102,
      expiresAtUnixSeconds: 151,
    }, 102)).toThrow("already issued");
    expect(store.consume(record.previewIntent.token, 103).consentAuthorization?.proofHash).toBe("7".repeat(64));
  });

  it("restores the original Preview when consent authorization is malformed", () => {
    const store = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const record = previewSessionRecord();
    store.save(record, 100);

    expect(() => store.authorizeConsent(record.previewIntent.token, {
      proofHash: "7".repeat(64),
      issuedAtUnixSeconds: 101,
      expiresAtUnixSeconds: 500,
    }, 101)).toThrow("malformed");
    expect(store.read(record.previewIntent.token, 102).consentAuthorization).toBeUndefined();
  });

  it("reserves refinement exclusively and restores the old Preview on rollback", () => {
    const store = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const record = previewSessionRecord();
    store.save(record, 100);

    const reservation = store.reserveForRefinement(record.previewIntent.token, 101);
    expect(reservation.record.previewIntent.token).toBe(record.previewIntent.token);
    expect(() => store.read(record.previewIntent.token, 101)).toThrow("already consumed");
    reservation.rollback();
    expect(store.read(record.previewIntent.token, 102).createdAtUnixSeconds).toBe(100);

    const committed = store.reserveForRefinement(record.previewIntent.token, 103);
    committed.commit();
    expect(() => store.read(record.previewIntent.token, 104)).toThrow("already consumed");
  });

  it("rejects refinement after execution consent was issued and restores the Preview", () => {
    const store = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const record = previewSessionRecord();
    store.save(record, 100);
    store.authorizeConsent(record.previewIntent.token, {
      proofHash: "7".repeat(64),
      issuedAtUnixSeconds: 101,
      expiresAtUnixSeconds: 150,
    }, 101);

    expect(() => store.reserveForRefinement(record.previewIntent.token, 102)).toThrow(
      "cannot be refined after execution consent",
    );
    expect(store.read(record.previewIntent.token, 103).consentAuthorization?.proofHash).toBe("7".repeat(64));
  });

  it("recovers a valid stale refinement reservation after a process crash", () => {
    const directory = temporaryDirectory();
    const store = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const record = previewSessionRecord();
    record.previewIntent.expiresAtUnixSeconds = 3_000;
    record.expiresAtUnixSeconds = 3_000;
    store.save(record, 100);
    store.reserveForRefinement(record.previewIntent.token, 101);
    const reservedName = readdirSync(directory).find((name) => name.endsWith(".refining"));
    expect(reservedName).toBeDefined();
    const reservedPath = join(directory, reservedName!);
    utimesSync(reservedPath, new Date(0), new Date(0));

    expect(store.read(record.previewIntent.token, 2_000).createdAtUnixSeconds).toBe(100);
    expect(readdirSync(directory)).not.toContain(reservedName);
  });

  it("enforces the active-session limit without deleting an accepted session", () => {
    const directory = temporaryDirectory();
    const store = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
      maxSessions: 1,
    });
    const first = previewSessionRecord();
    store.save(first, 100);
    const second = previewSessionRecord();
    second.previewIntent.token = `${"6".repeat(48)}.${"5".repeat(43)}`;

    expect(() => store.save(second, 101)).toThrow("Too many active");
    expect(store.read(first.previewIntent.token, 102).runtimeBindingHash).toBe(runtimeBindingHash);
  });

  it("does not leak Preview tokens when implicit consent selection is ambiguous", () => {
    const store = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const first = previewSessionRecord();
    first.publicPreviewIntentToken = `preview_${"a".repeat(43)}`;
    const second = previewSessionRecord();
    second.previewIntent.token = `${"6".repeat(48)}.${"5".repeat(43)}`;
    second.publicPreviewIntentToken = `preview_${"b".repeat(43)}`;
    store.save(first, 100);
    store.save(second, 101);

    let thrown: unknown;
    try {
      store.singlePendingConsentToken(102);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    const message = String((thrown as Error).message);
    expect(message).toContain("requires exactly one active quote Preview session");
    expect(message).toContain("--preview-intent-token");
    expect(message).not.toContain(first.publicPreviewIntentToken);
    expect(message).not.toContain(second.publicPreviewIntentToken);
    expect(message).not.toContain(first.previewIntent.token);
    expect(message).not.toContain(second.previewIntent.token);
    expect(message).not.toContain(previewIntentTokenHash(first.publicPreviewIntentToken));
    expect(message).not.toContain(previewIntentTokenHash(second.publicPreviewIntentToken));
  });

  it("counts a refinement reservation against the active-session limit", () => {
    const store = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
      maxSessions: 1,
    });
    const first = previewSessionRecord();
    store.save(first, 100);
    const reservation = store.reserveForRefinement(first.previewIntent.token, 101);
    const second = previewSessionRecord();
    second.previewIntent.token = `${"6".repeat(48)}.${"5".repeat(43)}`;

    expect(() => store.save(second, 101)).toThrow("Too many active");
    reservation.rollback();
    expect(store.read(first.previewIntent.token, 102).createdAtUnixSeconds).toBe(100);
  });

  it("removes only stale bounded crash artifacts", () => {
    const directory = temporaryDirectory();
    const store = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const oldPath = join(directory, `${"1".repeat(64)}.json.123.11111111-1111-4111-8111-111111111111.tmp`);
    const recentPath = join(directory, `${"2".repeat(64)}.json.123.22222222-2222-4222-8222-222222222222.consumed`);
    writeFileSync(oldPath, "encrypted-old", "utf8");
    writeFileSync(recentPath, "encrypted-recent", "utf8");
    utimesSync(oldPath, new Date(1_000_000), new Date(1_000_000));
    utimesSync(recentPath, new Date(1_950_000), new Date(1_950_000));

    expect(store.pruneTransientArtifacts(2_000)).toBe(1);
    expect(() => readFileSync(oldPath)).toThrow();
    expect(readFileSync(recentPath, "utf8")).toBe("encrypted-recent");
  });

  it("accepts the bounded 500-token plus 9-native wallet surface and rejects larger selections", () => {
    const store = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const record = previewSessionRecord();
    record.assetSelection = [
      ...Array.from({ length: 500 }, (_, index) => ({
        selectionId: `asset_${String(index).padStart(16, "0")}`,
        kind: "erc20" as const,
        chainId: 1,
        token: `0x${(index + 1).toString(16).padStart(40, "0")}` as `0x${string}`,
      })),
      ...[1, 10, 56, 137, 8453, 42161, 42220, 43114, 59144].map((chainId, index) => ({
        selectionId: `asset_native${String(index).padStart(10, "0")}`,
        kind: "native" as const,
        chainId,
        token: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" as const,
      })),
    ];

    store.save(record, 100);
    expect(store.read(record.previewIntent.token, 101).assetSelection).toHaveLength(509);

    const oversized = previewSessionRecord();
    oversized.previewIntent.token = `${"6".repeat(48)}.${"5".repeat(43)}`;
    oversized.assetSelection = Array.from({ length: 513 }, (_, index) => ({
      selectionId: `asset_${String(index).padStart(16, "0")}`,
      kind: "erc20" as const,
      chainId: 1,
      token: `0x${(index + 1).toString(16).padStart(40, "0")}` as `0x${string}`,
    }));
    expect(() => store.save(oversized, 100)).toThrow("malformed");
  });

  it("rejects plaintext session downgrade when an encryption key is configured", () => {
    const directory = temporaryDirectory();
    const store = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-local-preview-session-encryption-key",
      runtimeBindingHash,
    });
    const record = previewSessionRecord();
    const sessionPath = join(directory, `${previewIntentTokenHash(record.previewIntent.token)}.json`);
    writeFileSync(sessionPath, JSON.stringify({
      ...record,
      plan: {
        ...record.plan,
        expectedDestinationAmountRaw: "100",
        steps: [],
        policy: {
          ...record.plan.policy,
          tokenPermissions: [{
            ...record.plan.policy.tokenPermissions[0]!,
            maxAmountRaw: "1",
          }],
        },
      },
    }), "utf8");

    expect(() => store.read(record.previewIntent.token, 101)).toThrow("integrity check failed");
  });
});

function previewSessionRecord(): LocalPreviewSessionRecord {
  const token = `${"a".repeat(48)}.${"b".repeat(43)}`;
  return {
    schemaVersion: 2,
    runtimeBindingHash,
    previewIntent: {
      token,
      settingsHash: "c".repeat(64),
      previewHash: "d".repeat(64),
      tokenRegistryHash: "e".repeat(64),
      serverInstanceId: "11111111-1111-4111-8111-111111111111",
      expiresAtUnixSeconds: 200,
    },
    settings: {
      sweepMode: "single-destination",
      sourceChainIds: [1],
      destinationChainId: 8453,
      destinationToken: "native",
      destinationSymbol: "ETH",
      minDustUsdPerToken: "0.05",
      maxDustUsdPerToken: "25",
      minNetProfitUsd: "0",
      maxTotalSweepUsd: "25",
      maxGasAndFeesUsd: "0.1",
      nativeGasReserveUsd: "0.1",
      nativeMinBridgeUsd: "0",
      destinationNativeTargetUsd: "0",
      nativeSweepPercent: "100",
      slippagePercent: "0.5",
      maxSlippagePercent: "5",
    },
    plan: {
      policy: {
        sweepMode: "single-destination",
        userAccount: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        recipient: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        sourceChainIds: [1],
        nativeGasFundingChainIds: [1, 8453],
        destinationChainId: 8453,
        destinationAsset: "native",
        destinationSymbol: "ETH",
        tokenPermissions: [{
          chainId: 1,
          token: "0x1111111111111111111111111111111111111111",
          symbol: "DUST",
          decimals: 18,
          maxAmountRaw: 1n,
          maxUsdValue: "1",
        }],
        routerPermissions: [],
        bridgePermissions: [],
        maxTotalSweepUsd: "25",
        maxGasAndFeesUsd: "0.1",
        minNetProfitUsd: "0",
        expiry: {
          validAfterUnixSeconds: 100,
          validUntilUnixSeconds: 200,
          maxExecutions: 1,
        },
      },
      steps: [{
        type: "swap",
        chainId: 1,
        balance: {
          chainId: 1,
          token: "0x1111111111111111111111111111111111111111",
          symbol: "DUST",
          decimals: 18,
          balanceRaw: 1n,
          humanAmount: "0.000000000000000001",
          usdValue: "1",
          isDust: true,
        },
        quote: {
          provider: "metamask-agent-wallet",
          chainId: 1,
          sellToken: "0x1111111111111111111111111111111111111111",
          sellSymbol: "DUST",
          buyToken: "native",
          buySymbol: "ETH",
          sellAmountRaw: 1n,
          sellAmountHuman: "0.000000000000000001",
          minBuyAmountRaw: 99n,
          estimatedFeesUsd: "0.1",
          valueRaw: 100n,
          estimatedGasRaw: 0n,
          expiresAtUnixSeconds: 190,
          agentWalletQuoteId: "quote-capability-that-must-stay-private",
          raw: "",
        },
      }],
      skipped: [],
      expectedDestinationAmountRaw: 100n,
      expectedNetProfitUsd: "0.9",
    },
    preview: {
      userAccount: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      destination: { chainId: 8453, symbol: "ETH" },
      policyScope: {
        sweepMode: "single-destination",
        sourceChainIds: [1],
        nativeGasFundingChainIds: [1, 8453],
        destinationChainId: 8453,
        destinationToken: "native",
        destinationSymbol: "ETH",
        executableProvider: "metamask-agent-wallet",
        quoteStrategy: [],
        allowedTokens: [{
          chainId: 1,
          token: "0x1111111111111111111111111111111111111111",
          symbol: "DUST",
          maxUsdValue: "1",
        }],
      },
      guardModePolicy: {
        recommendedOutflowLimitUsd: "25.1",
        tokenRecipientAllowlistAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        policyTtlSeconds: 100,
        validUntilUnixSeconds: 200,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Set Guard Mode policy.",
      },
      totals: {
        grossUsd: "1",
        estimatedFeesUsd: "0.1",
        feeBreakdown: {
          reportingMode: "agent_wallet_aggregate_only",
          aggregateRouteFeesUsd: "0.1",
          sweepDustServiceFeeUsd: "0",
          metamaskServiceFeeUsd: null,
          networkAndBridgeFeesUsd: null,
        },
        expectedNetUsd: "0.9",
        expectedCleanupCostUsd: "0",
        expectedDestinationAmountRaw: "99",
        minDestinationAmountRaw: "99",
      },
      steps: [],
      skipped: [],
    },
    tokenRegistryHash: "e".repeat(64),
    consent: { requiredConsent: "EXECUTE_REAL_SWAPS" },
    createdAtUnixSeconds: 100,
    expiresAtUnixSeconds: 200,
  };
}

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "sweep-dust-preview-session-"));
  temporaryDirectories.push(directory);
  return directory;
}
