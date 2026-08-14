import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  formatLiveExecuteMatrixFatalError,
  liveExecuteScenarioIds,
  runLiveExecuteMatrix,
} from "../src/cli/liveExecuteMatrix.js";
import type {
  AgentWalletPendingRequest,
  AgentWalletQuote,
  HexAddress,
  TokenMetadata,
} from "../src/domain/types.js";
import { InMemorySweepJobStore } from "../src/jobs/sweepJobStore.js";
import { StaticDemoScanner } from "../src/scanner/scanner.js";
import { InMemoryStatusStore } from "../src/status/statusStore.js";
import { SweepDustError } from "../src/domain/errors.js";
import { SUPPORTED_CHAINS } from "../src/config/chains.js";
import {
  parseSupportedChainId,
  parseSupportedSourceChainSelection,
  SUPPORTED_CHAIN_IDS,
} from "../src/config/supportedChains.js";
import { previewHash } from "../src/security/previewIntent.js";
import { runSweepPipeline, type SweepPipelineSettings } from "../src/service/sweepPipeline.js";
import type { BalanceScanner } from "../src/scanner/scanner.js";

const expectedWallet = "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a" as HexAddress;
const registryHash = "c".repeat(64);
const liveExecuteStorageDir = mkdtempSync(join(tmpdir(), "sweep-live-execute-matrix-"));
const liveExecuteEnv = {
  SWEEP_DUST_LIVE_EXECUTE_CONSENT: "EXECUTE_REAL_SWAPS",
  SWEEP_DUST_STORAGE_KIND: "sqlite",
  SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
  SWEEP_DUST_STATE_PATH: join(liveExecuteStorageDir, "state.json"),
  SWEEP_DUST_JOB_LOG_PATH: join(liveExecuteStorageDir, "jobs.jsonl"),
  SWEEP_DUST_AUDIT_LOG_PATH: join(liveExecuteStorageDir, "audit.jsonl"),
  SWEEP_DUST_SQLITE_PATH: join(liveExecuteStorageDir, "state.sqlite"),
  SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET: expectedWallet,
  SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: "0".repeat(64),
  SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: registryHash,
  SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
  SWEEP_DUST_SWEEP_MODE: "single-destination",
  SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "base",
  SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "base",
  SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL: "ETH",
  SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "5",
  SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "1",
};
type LiveExecuteTestEnv = typeof liveExecuteEnv & NodeJS.ProcessEnv;

describe("runLiveExecuteMatrix", () => {
  it("only allows the explicit custom live execute route", () => {
    expect(liveExecuteScenarioIds).toEqual(["live-execute-custom-route"]);
  });

  it("rejects legacy built-in live execute scenario ids", async () => {
    await expect(runLiveExecuteMatrix({
      env: {
        ...liveExecuteEnv,
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-chain-59144-to-59144",
      },
      agentWallet: fakeLiveExecuteAgentWallet(),
      scanner: new StaticDemoScanner(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(),
      tokenRegistry,
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: {
        env: "SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID",
        supportedScenarioIds: ["live-execute-custom-route"],
      },
    });
  });
  it("rejects live execute without explicit real swap consent", async () => {
    await expect(runLiveExecuteMatrix({
      env: {
        ...liveExecuteEnv,
        SWEEP_DUST_LIVE_EXECUTE_CONSENT: "",
      },
      agentWallet: fakeLiveExecuteAgentWallet(),
      scanner: new StaticDemoScanner(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(),
      tokenRegistry,
    })).rejects.toThrow("SWEEP_DUST_LIVE_EXECUTE_CONSENT=EXECUTE_REAL_SWAPS");
  });

  it("rejects live execute without explicit sweep mode before quoting", async () => {
    const wallet = fakeLiveExecuteAgentWallet();

    await expect(runLiveExecuteMatrix({
      env: {
        ...liveExecuteEnv,
        SWEEP_DUST_SWEEP_MODE: undefined as never,
      },
      agentWallet: wallet,
      scanner: new StaticDemoScanner(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(),
      tokenRegistry,
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { env: "SWEEP_DUST_SWEEP_MODE" },
    });
    expect(wallet.quoteCalls).toHaveLength(0);
    expect(wallet.executeCalls).toHaveLength(0);
  });

  it("rejects when the configured wallet does not match Agent Wallet", async () => {
    const wallet = fakeLiveExecuteAgentWallet("0x0000000000000000000000000000000000000002");

    await expect(runLiveExecuteMatrix({
      env: liveExecuteEnv,
      agentWallet: wallet,
      scanner: new StaticDemoScanner(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(),
      tokenRegistry,
    })).rejects.toThrow("expected wallet does not match");
  });

  it("blocks an active Agent Wallet mismatch before quoting", async () => {
    const wallet = fakeLiveExecuteAgentWallet("0x0000000000000000000000000000000000000002");

    await expect(runLiveExecuteMatrix({
      env: liveExecuteEnv,
      agentWallet: wallet,
      scanner: new StaticDemoScanner(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    })).rejects.toThrow("expected wallet does not match Agent Wallet address");

    expect(wallet.walletAddressCalls).toBe(1);
    expect(wallet.quoteCalls).toHaveLength(0);
    expect(wallet.executeCalls).toHaveLength(0);
  });

  it("does not execute when the reviewed token registry signature is not verified", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const scanner = verifiedCanaryScanner(wallet, new StaticDemoScanner(), 8453);
    const env = await liveExecuteEnvWithExpectedBindings({ scanner });

    await expect(runLiveExecuteMatrix({
      env,
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: {
        ...signedRegistryMetadata(registryHash),
        signature: { verified: false },
      },
    })).rejects.toThrow("verified signed token registry");

    expect(wallet.executeCalls).toHaveLength(0);
  });

  it("rejects live execute per-token cap above the hard safety maximum", async () => {
    await expect(runLiveExecuteMatrix({
      env: {
        ...liveExecuteEnv,
        SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "100.01",
      },
      agentWallet: fakeLiveExecuteAgentWallet(),
      scanner: new StaticDemoScanner(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(),
      tokenRegistry,
    })).rejects.toThrow("cap is above the maximum allowed value");
  });

  it("rejects live execute native gas reserve above the hard safety maximum", async () => {
    await expect(runLiveExecuteMatrix({
      env: {
        ...liveExecuteEnv,
        SWEEP_DUST_LIVE_EXECUTE_NATIVE_GAS_RESERVE_USD: "25.01",
      },
      agentWallet: fakeLiveExecuteAgentWallet(),
      scanner: new StaticDemoScanner(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(),
      tokenRegistry,
    })).rejects.toThrow("cap is above the maximum allowed value");
  });

  it("rejects invalid live execute minimum net profit values before execution", async () => {
    const wallet = fakeLiveExecuteAgentWallet();

    await expect(runLiveExecuteMatrix({
      env: {
        ...liveExecuteEnv,
        SWEEP_DUST_LIVE_EXECUTE_MIN_NET_USD: "not-a-number",
      },
      agentWallet: wallet,
      scanner: new StaticDemoScanner(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(),
      tokenRegistry,
    })).rejects.toThrow("non-negative decimal env value");
    expect(wallet.executeCalls).toHaveLength(0);
  });

  it("rejects plaintext storage artifacts before reading wallet address or quoting", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-live-execute-storage-"));
    const wallet = fakeLiveExecuteAgentWallet();
    writeFileSync(join(dir, "jobs.jsonl"), JSON.stringify({ sweepId: "legacy-job-secret" }) + "\n", "utf8");

    await expect(runLiveExecuteMatrix({
      env: {
        ...liveExecuteEnv,
        SWEEP_DUST_STATE_PATH: join(dir, "state.json"),
        SWEEP_DUST_JOB_LOG_PATH: join(dir, "jobs.jsonl"),
        SWEEP_DUST_AUDIT_LOG_PATH: join(dir, "audit.jsonl"),
        SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
      },
      agentWallet: wallet,
      scanner: new StaticDemoScanner(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(),
      tokenRegistry,
    })).rejects.toThrow("Real execution requires hardened local storage");

    expect(wallet.walletAddressCalls).toBe(0);
    expect(wallet.quoteCalls).toHaveLength(0);
    expect(wallet.executeCalls).toHaveLength(0);
  });

  it("rejects missing storage encryption before reading wallet address or quoting", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-live-execute-missing-storage-key-"));
    const wallet = fakeLiveExecuteAgentWallet();
    const { SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: _key, ...envWithoutEncryptionKey } = liveExecuteEnv;

    await expect(runLiveExecuteMatrix({
      env: {
        ...envWithoutEncryptionKey,
        SWEEP_DUST_STATE_PATH: join(dir, "state.json"),
        SWEEP_DUST_JOB_LOG_PATH: join(dir, "jobs.jsonl"),
        SWEEP_DUST_AUDIT_LOG_PATH: join(dir, "audit.jsonl"),
        SWEEP_DUST_SQLITE_PATH: join(dir, "state.sqlite"),
      },
      agentWallet: wallet,
      scanner: new StaticDemoScanner(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    })).rejects.toThrow("Real execution requires hardened local storage");

    expect(wallet.walletAddressCalls).toBe(0);
    expect(wallet.quoteCalls).toHaveLength(0);
    expect(wallet.executeCalls).toHaveLength(0);
  });

  it("rejects excessively long live execute decimal env values before execution", async () => {
    const wallet = fakeLiveExecuteAgentWallet();

    await expect(runLiveExecuteMatrix({
      env: {
        ...liveExecuteEnv,
        SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "0.000000000000000000000000000000001",
      },
      agentWallet: wallet,
      scanner: new StaticDemoScanner(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(),
      tokenRegistry,
    })).rejects.toThrow("non-negative decimal env value");
    expect(wallet.executeCalls).toHaveLength(0);
  });

  it("executes a selected scenario and returns only redacted execution counts", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const scanner = verifiedCanaryScanner(wallet, new StaticDemoScanner(), 8453);
    const report = await runLiveExecuteMatrix({
      env: await liveExecuteEnvWithExpectedBindings({ scanner }),
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(report).toEqual({
      ok: true,
      generatedAtUnixSeconds: 1_000,
      scenarioId: "live-execute-custom-route",
      summary: expect.objectContaining({
        mode: "execute",
        execute: true,
        executionStatus: "completed",
        sourceChainIds: [8453],
        destinationChainId: 8453,
        destinationSymbol: "ETH",
        tokenSymbols: ["USDC"],
        balanceCount: 1,
        executableStepCount: 1,
        dustExecutableStepCount: 1,
        gasTopUpStepCount: 0,
        nativeBridgeStepCount: 0,
        transactionHashCount: 1,
        quoteIdCount: 1,
        pollingIdCount: 1,
        errorCount: 0,
        errorCodeCounts: {},
        previewBindingVerified: true,
        tokenRegistryBindingVerified: true,
      }),
    });
    expect(report.summary).not.toHaveProperty("previewHash");
    expect(report.summary).not.toHaveProperty("tokenRegistryHash");
    expect(report.summary).not.toHaveProperty("previewHashesByChain");
    expect(report.summary).toMatchObject({
      mfaCompleted: true,
      repeatSubmitDuplicatePreventionVerified: true,
    });
    expect(JSON.stringify(report)).not.toContain("0x19e7");
    expect(wallet.quoteCalls).toHaveLength(1);
    expect(wallet.executeCalls).toEqual(["quote-secret-1"]);
    expect(JSON.stringify(report)).not.toContain("quote-secret");
    expect(JSON.stringify(report)).not.toContain("poll-secret");
    expect(JSON.stringify(report)).not.toContain("0xaaaaaaaa");
    expect(JSON.stringify(report)).not.toContain(expectedWallet);
  });

  it("holds the execution lease before the controlled wallet submission", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const scanner = verifiedCanaryScanner(wallet, new StaticDemoScanner(), 8453);
    const executeQuote = wallet.executeQuote.bind(wallet);
    let competingLeaseBlocked = false;
    wallet.executeQuote = async (quoteId: string) => {
      const activeJob = jobStore.findActive();
      expect(activeJob).toBeDefined();
      competingLeaseBlocked = jobStore.acquireExecutionLease?.({
        sweepId: activeJob!.sweepId,
        ownerToken: "z".repeat(43),
        nowUnixSeconds: 1_001,
        ttlSeconds: 30,
      }) === false;
      return executeQuote(quoteId);
    };

    await runLiveExecuteMatrix({
      env: await liveExecuteEnvWithExpectedBindings({ scanner }),
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore,
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(competingLeaseBlocked).toBe(true);
  });

  it("persists canary submission checkpoints and never re-submits a reserved Preview", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const scanner = verifiedCanaryScanner(wallet, new StaticDemoScanner(), 8453);
    const env = await liveExecuteEnvWithExpectedBindings({ scanner });
    const input = {
      env,
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore,
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    };

    await runLiveExecuteMatrix(input);

    expect(jobStore.findByPreviewIntentHash(env.SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH)).toMatchObject({
      status: "completed",
      chainExecutionTotalCount: 1,
      chainExecutionCompletedCount: 1,
      chainExecutionRemainingCount: 0,
      executionAttempts: [{
        quoteId: "quote-secret-1",
        pollingId: "poll-secret-1",
        phase: "submitted",
        quoteExpiresAtUnixSeconds: expect.any(Number),
        executionGroupChainId: 8453,
        executionGroupStepCount: 1,
      }],
    });
    await expect(runLiveExecuteMatrix({
      ...input,
      scanner: new StaticDemoScanner(),
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_REPLAYED",
    });
    expect(wallet.executeCalls).toEqual(["quote-secret-1"]);
  });

  it("reports a redacted destination native balance increase after a completed canary", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const staticScanner = new StaticDemoScanner();
    const scanner = {
      scan: async (account: HexAddress, chainIds: number[], maxDustUsdPerToken: string) => wallet.executeCalls.length > 0
        ? []
        : staticScanner.scan(account, chainIds, maxDustUsdPerToken),
      scanNativeBalances: async () => [{
        chainId: 8453,
        symbol: "ETH",
        amount: wallet.executeCalls.length > 0 ? "2" : "1",
        usdValue: wallet.executeCalls.length > 0 ? "4000" : "2000",
        assetId: "eip155:8453/slip44:60",
      }],
    };
    const report = await runLiveExecuteMatrix({
      env: await liveExecuteEnvWithExpectedBindings({ scanner }),
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(report.summary.destinationNativeBalanceVerification).toBe("increased");
    expect(report.summary.postExecutionPreviewVerification).toBe("no_prior_dust_steps");
    expect(report.summary).toMatchObject({
      previewBindingVerified: true,
      tokenRegistryBindingVerified: true,
    });
    expect(report.summary).not.toHaveProperty("previewHash");
    expect(report.summary).not.toHaveProperty("tokenRegistryHash");
    expect(report.summary).not.toHaveProperty("previewHashesByChain");
    expect(JSON.stringify(report)).not.toContain('"amount"');
    expect(JSON.stringify(report)).not.toContain('"usdValue"');
  });

  it("verifies a per-chain-native canary without requiring destination balance evidence", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const scanner = canaryEvidenceScanner(wallet, new StaticDemoScanner(), 8453);
    const report = await runLiveExecuteMatrix({
      env: await liveExecuteEnvWithExpectedBindings({
        overrides: {
          SWEEP_DUST_SWEEP_MODE: "per-chain-native",
          SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: undefined as never,
        },
        scanner,
      }),
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(report).toMatchObject({
      ok: true,
      summary: {
        sweepMode: "per-chain-native",
        executionStatus: "completed",
        destinationNativeBalanceVerification: "not_applicable",
        postExecutionPreviewVerification: "no_prior_dust_steps",
        canaryVerification: "verified",
      },
    });
    expect(JSON.stringify(report.summary)).not.toContain("destinationChainId");
    expect(JSON.stringify(report.summary)).not.toContain("destinationSymbol");
  });

  it("does not verify a terminal canary when Guard Mode MFA was not observed", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    wallet.executeQuote = async function executeQuote(quoteId: string) {
      this.executeCalls.push(quoteId);
      return {
        pollingId: `poll-secret-${this.executeCalls.length}`,
        status: "COMPLETED",
        intent: "Completed without an MFA checkpoint",
      };
    };
    const scanner = canaryEvidenceScanner(wallet, new StaticDemoScanner(), 8453);
    const report = await runLiveExecuteMatrix({
      env: await liveExecuteEnvWithExpectedBindings({ scanner }),
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(report).toMatchObject({
      ok: false,
      summary: {
        executionStatus: "completed",
        mfaCompleted: false,
        repeatSubmitDuplicatePreventionVerified: true,
        canaryVerification: "mfa_not_observed",
      },
    });
  });

  it("does not report success when terminal execution completes without a destination balance increase", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const scanner = canaryEvidenceScanner(wallet, new StaticDemoScanner(), 8453, {
      destinationBalance: "unchanged",
    });
    const report = await runLiveExecuteMatrix({
      env: await liveExecuteEnvWithExpectedBindings({ scanner }),
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(report).toMatchObject({
      ok: false,
      summary: {
        executionStatus: "completed",
        destinationNativeBalanceVerification: "unchanged_or_decreased",
        postExecutionPreviewVerification: "no_prior_dust_steps",
        canaryVerification: "destination_balance_not_increased",
      },
    });
  });

  it("does not report success when the destination balance cannot be verified", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const scanner = canaryEvidenceScanner(wallet, new StaticDemoScanner(), 8453, {
      destinationBalance: "unavailable",
    });
    const report = await runLiveExecuteMatrix({
      env: await liveExecuteEnvWithExpectedBindings({ scanner }),
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(report).toMatchObject({
      ok: false,
      summary: {
        executionStatus: "completed",
        destinationNativeBalanceVerification: "unavailable",
        postExecutionPreviewVerification: "no_prior_dust_steps",
        canaryVerification: "destination_balance_unavailable",
      },
    });
  });

  it("does not report success when executed dust remains in the post-execution Preview", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const scanner = canaryEvidenceScanner(wallet, new StaticDemoScanner(), 8453, {
      postExecutionInventory: "unchanged",
    });
    const report = await runLiveExecuteMatrix({
      env: await liveExecuteEnvWithExpectedBindings({ scanner }),
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(report).toMatchObject({
      ok: false,
      summary: {
        executionStatus: "completed",
        destinationNativeBalanceVerification: "increased",
        postExecutionPreviewVerification: "repeated_dust_steps",
        canaryVerification: "executed_dust_still_planned",
      },
    });
  });

  it("does not verify a live canary when Agent Wallet is still awaiting MFA", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    wallet.executeQuote = async function executeQuote(quoteId: string) {
      this.executeCalls.push(quoteId);
      return {
        pollingId: "poll-secret-awaiting-mfa",
        status: "AWAITING_MFA",
        intent: "Approve guarded dust swap with quoteId quote-secret",
      };
    };
    wallet.watchRequest = async function watchRequest(pollingId: string) {
      return {
        pollingId,
        status: "AWAITING_MFA",
        intent: "Still awaiting MFA for quoteId quote-secret",
      };
    };
    wallet.swapStatus = async function swapStatus() {
      return "status: PENDING\nquoteId: quote-secret\npollingId: poll-secret-awaiting-mfa\n";
    };

    const report = await runLiveExecuteMatrix({
      env: await liveExecuteEnvWithExpectedBindings(),
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner: new StaticDemoScanner(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(report).toMatchObject({
      ok: false,
      summary: {
        executionStatus: "partially_completed",
        destinationNativeBalanceVerification: "not_completed",
        postExecutionPreviewVerification: "not_completed",
        canaryVerification: "not_completed",
      },
    });
    expect(JSON.stringify(report.summary)).not.toContain("poll-secret");
    expect(JSON.stringify(report.summary)).not.toContain("quote-secret");
  });

  it("returns bounded execution error code counts without raw failure text", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    wallet.executeQuote = async function executeQuote(quoteId: string) {
      this.executeCalls.push(quoteId);
      throw new Error("provider failed with private key hunter2 and quoteId quote-secret-1");
    };

    const report = await runLiveExecuteMatrix({
      env: await liveExecuteEnvWithExpectedBindings(),
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner: new StaticDemoScanner(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(report).toMatchObject({
      ok: false,
      summary: {
        executionStatus: "failed",
        errorCount: 1,
        errorCodeCounts: {
          agent_wallet_execution_failed: 1,
        },
        errorActionCounts: {
          inspect_agent_wallet_execute_surface: 1,
        },
      },
    });
    expect(JSON.stringify(report)).not.toContain("hunter2");
    expect(JSON.stringify(report)).not.toContain("quote-secret");
    expect(JSON.stringify(report)).not.toContain("private key");
  });

  it("reports a structured user cancellation with an actionable bounded category", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    wallet.executeQuote = async function executeQuote(quoteId: string) {
      this.executeCalls.push(quoteId);
      throw new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
        response: {
          ok: false,
          error: {
            code: "ABORTED",
            message: "wallet request cancelled",
          },
        },
      });
    };

    const report = await runLiveExecuteMatrix({
      env: await liveExecuteEnvWithExpectedBindings(),
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner: new StaticDemoScanner(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(report).toMatchObject({
      ok: false,
      summary: {
        executionStatus: "failed",
        errorCodeCounts: {
          agent_wallet_user_cancelled: 1,
        },
        errorActionCounts: {
          operator_cancelled_wallet_request: 1,
        },
      },
    });
    expect(JSON.stringify(report)).not.toContain("wallet request cancelled");
  });

  it("returns a bounded execute-handle error when MFA polling id is missing", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    wallet.executeQuote = async function executeQuote(quoteId: string) {
      this.executeCalls.push(quoteId);
      return {
        pollingId: "",
        status: "AWAITING_MFA",
        intent: "Approve guarded dust swap",
      };
    };

    const report = await runLiveExecuteMatrix({
      env: await liveExecuteEnvWithExpectedBindings(),
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner: new StaticDemoScanner(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(report).toMatchObject({
      ok: false,
      summary: {
        executionStatus: "failed",
        errorCount: 1,
        errorCodeCounts: {
          agent_wallet_execute_handle_missing: 1,
        },
        errorActionCounts: {
          inspect_agent_wallet_execute_surface: 1,
        },
      },
    });
    expect(JSON.stringify(report)).not.toContain("quote-secret");
    expect(JSON.stringify(report)).not.toContain("Approve guarded dust swap");
  });
  it("executes a custom controlled route across any supported source and destination chains", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const scanner = verifiedCanaryScanner(wallet, new StaticDemoScanner(), 8453);
    const report = await runLiveExecuteMatrix({
      env: await liveExecuteEnvWithExpectedBindings({
        overrides: {
          SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
          SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "base",
          SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "base",
        },
        scanner,
      }),
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(report).toMatchObject({
      ok: true,
      scenarioId: "live-execute-custom-route",
      summary: expect.objectContaining({
        sourceChainIds: [8453],
        destinationChainId: 8453,
        destinationSymbol: "ETH",
        tokenSymbols: ["USDC"],
        executableStepCount: 1,
        dustExecutableStepCount: 1,
      }),
    });
    expect(wallet.executeCalls).toHaveLength(1);
  });

  it("blocks the second canary step when the signed registry drifts after terminal success", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const scanner = verifiedCanaryScanner(wallet, new StaticDemoScanner(), 1);
    const env = await liveExecuteEnvWithExpectedBindings({
      overrides: {
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
        SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "base",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "ethereum",
      },
      scanner,
    });
    const reviewedRegistry = {
      tokens: tokenRegistry,
      metadata: signedRegistryMetadata(registryHash),
    };
    const driftedRegistry = {
      tokens: tokenRegistry,
      metadata: signedRegistryMetadata("f".repeat(64)),
    };
    let reloadCalls = 0;

    const report = await runLiveExecuteMatrix({
      env,
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: reviewedRegistry.metadata,
      reloadTokenRegistry: () => {
        reloadCalls += 1;
        return reloadCalls === 1 ? reviewedRegistry : driftedRegistry;
      },
    });

    expect(report).toMatchObject({
      ok: false,
      summary: {
        executionStatus: "partially_completed",
        transactionHashCount: 1,
        quoteIdCount: 1,
        canaryVerification: "not_completed",
      },
    });
    expect(wallet.executeCalls).toHaveLength(1);
    expect(reloadCalls).toBe(2);
  });

  it("blocks canary execution when the token balance falls below the reviewed amount before submit", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const staticScanner = new StaticDemoScanner();
    let scanCalls = 0;
    const driftingScanner: BalanceScanner = {
      async scan(...args) {
        scanCalls += 1;
        const balances = await staticScanner.scan(...args);
        if (scanCalls < 3) return balances;
        return balances.map((balance) => ({
          ...balance,
          balanceRaw: 0n,
          humanAmount: "0",
          usdValue: "0",
          isDust: false,
        }));
      },
      scanNativeBalances: (...args) => staticScanner.scanNativeBalances(...args),
    };
    const scanner = verifiedCanaryScanner(wallet, driftingScanner, 8453);
    const env = await liveExecuteEnvWithExpectedBindings({ scanner });

    const report = await runLiveExecuteMatrix({
      env,
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(report).toMatchObject({
      ok: false,
      summary: {
        executionStatus: "failed",
        transactionHashCount: 0,
        quoteIdCount: 0,
        canaryVerification: "not_completed",
      },
    });
    expect(scanCalls).toBeGreaterThanOrEqual(3);
    expect(wallet.executeCalls).toHaveLength(0);
  });

  it.each(SUPPORTED_CHAINS.map((chain) => [chain.name, chain] as const))(
    "accepts %s as an explicit custom live execute destination",
    async (_destinationName, destinationChain) => {
      const wallet = fakeLiveExecuteAgentWallet();
      const scanner = verifiedCanaryScanner(
        wallet,
        new StaticDemoScanner(),
        destinationChain.chainId,
      );
      const report = await runLiveExecuteMatrix({
        env: await liveExecuteEnvWithExpectedBindings({
          overrides: {
            SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
            SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "base",
            SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: String(destinationChain.chainId),
            SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL: destinationChain.nativeTokenSymbol,
          },
          scanner,
        }),
        nowUnixSeconds: 1_000,
        agentWallet: wallet,
        scanner,
        statusStore: new InMemoryStatusStore(),
        jobStore: new InMemorySweepJobStore(() => 1_000),
        tokenRegistry,
      tokenRegistryHash: registryHash,
        tokenRegistryMetadata: signedRegistryMetadata(registryHash),
      });

      expect(report).toMatchObject({
        ok: true,
        scenarioId: "live-execute-custom-route",
        summary: expect.objectContaining({
          sourceChainIds: [8453],
          destinationChainId: destinationChain.chainId,
          destinationSymbol: destinationChain.nativeTokenSymbol,
          executableStepCount: destinationChain.chainId === 8453 ? 1 : 2,
          dustExecutableStepCount: 1,
          nativeBridgeStepCount: destinationChain.chainId === 8453 ? 0 : 1,
        }),
      });
      expect(wallet.executeCalls).toHaveLength(destinationChain.chainId === 8453 ? 1 : 2);
    },
  );

  it("honors a live execute minimum dust USD threshold", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const staticScanner = new StaticDemoScanner();
    const thresholdScanner: BalanceScanner = {
      async scan(account: HexAddress, chainIds: number[], maxDustUsdPerToken: string) {
        const balances = await staticScanner.scan(account, chainIds, maxDustUsdPerToken);
        return balances.map((balance) => balance.symbol === "LINEA"
          ? { ...balance, usdValue: "0.10" }
          : balance);
      },
    };
    const scanner = verifiedCanaryScanner(wallet, thresholdScanner, 8453);

    const report = await runLiveExecuteMatrix({
      env: await liveExecuteEnvWithExpectedBindings({
        overrides: {
          SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
          SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "59144,42161",
          SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "8453",
          SWEEP_DUST_LIVE_EXECUTE_MIN_DUST_USD: "0.2",
        },
        scanner,
      }),
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(report).toMatchObject({
      ok: false,
      scenarioId: "live-execute-custom-route",
      summary: expect.objectContaining({
        executionStatus: "completed",
        destinationNativeBalanceVerification: "increased",
        postExecutionPreviewVerification: "unavailable",
        canaryVerification: "post_execution_preview_unavailable",
        sourceChainIds: [59144, 42161],
        destinationChainId: 8453,
        destinationSymbol: "ETH",
        tokenSymbols: ["ARB", "LINEA"],
        executableStepCount: 3,
        dustExecutableStepCount: 1,
        nativeBridgeStepCount: 2,
      }),
    });
    const quotedFromSymbols = wallet.quoteCalls.map((request) =>
      (request as { fromSymbol: string }).fromSymbol,
    );
    expect(quotedFromSymbols).toContain("ARB");
    expect(quotedFromSymbols).not.toContain("LINEA");
  });
  it("executes custom multi-source routes one chain at a time", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const staticScanner = new StaticDemoScanner();
    const seenChainSelections: number[][] = [];
    const recordingScanner: BalanceScanner = {
      async scan(account: HexAddress, chainIds: number[], maxDustUsdPerToken: string) {
        seenChainSelections.push(chainIds);
        return staticScanner.scan(account, chainIds, maxDustUsdPerToken);
      },
    };
    const scanner = verifiedCanaryScanner(wallet, recordingScanner, 8453);

    const env = await liveExecuteEnvWithExpectedBindings({
      overrides: {
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
        SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "59144,42161",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "8453",
      },
      scanner,
    });
    seenChainSelections.length = 0;

    const report = await runLiveExecuteMatrix({
      env,
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(seenChainSelections).toEqual([
      [59144],
      [42161],
      [59144],
      [42161],
      [59144],
      [42161],
    ]);
    expect(report).toMatchObject({
      ok: true,
      scenarioId: "live-execute-custom-route",
      summary: expect.objectContaining({
        mode: "execute",
        execute: true,
        executionStatus: "completed",
        sourceChainIds: [59144, 42161],
        destinationChainId: 8453,
        destinationSymbol: "ETH",
        tokenSymbols: ["ARB", "LINEA"],
        balanceCount: 2,
        executableStepCount: 4,
        dustExecutableStepCount: 2,
        nativeBridgeStepCount: 2,
        successfulChainCount: 2,
        failedChainCount: 0,
        chainExecutionCount: 2,
        previewBindingVerified: true,
        previewBindingChainCount: 2,
        tokenRegistryBindingVerified: true,
      }),
    });
    expect(wallet.executeCalls).toHaveLength(4);
    expect(report.summary).not.toHaveProperty("previewHash");
    expect(report.summary).not.toHaveProperty("tokenRegistryHash");
    expect(report.summary).not.toHaveProperty("previewHashesByChain");
    expect(JSON.stringify(report)).not.toContain("quote-secret");
    expect(JSON.stringify(report)).not.toContain("poll-secret");
  });

  it("rejects a reviewed operation count cap before submitting live execute", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const scanner = verifiedCanaryScanner(wallet, new StaticDemoScanner(), 8453);
    const env = await liveExecuteEnvWithExpectedBindings({
      overrides: {
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
        SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "59144,42161",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_EXECUTE_MAX_OPERATION_COUNT: "1",
      },
      scanner,
    });

    await expect(runLiveExecuteMatrix({
      env,
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: {
        env: "SWEEP_DUST_LIVE_EXECUTE_MAX_OPERATION_COUNT",
        executableStepCount: 2,
        maxOperationCount: 1,
      },
    });
    expect(wallet.executeCalls).toHaveLength(0);
  });

  it("ignores the legacy aggregate total cap env during execution planning", async () => {
    const wallet = fakeLiveExecuteAgentWallet();
    const scanner = verifiedCanaryScanner(wallet, new StaticDemoScanner(), 8453);
    const env = await liveExecuteEnvWithExpectedBindings({
      overrides: {
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
        SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "59144,42161",
        SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN: "8453",
      },
      scanner,
    });

    const report = await runLiveExecuteMatrix({
      env,
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    });

    expect(report.ok).toBe(true);
    expect(wallet.executeCalls.length).toBeGreaterThan(0);
  });

  it("rejects an empty executable live scenario before submitting a quote execution", async () => {
    const wallet = fakeLiveExecuteAgentWallet();

    await expect(runLiveExecuteMatrix({
      env: liveExecuteEnv,
      nowUnixSeconds: 1_000,
      agentWallet: wallet,
      scanner: {
        scan: async () => [],
      },
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: signedRegistryMetadata(registryHash),
    })).rejects.toMatchObject({
      code: "NO_EXECUTABLE_STEPS",
      details: {
        scenarioId: "live-execute-custom-route",
        balanceCount: 0,
        executableStepCount: 0,
        dustExecutableStepCount: 0,
        gasTopUpStepCount: 0,
        nativeBridgeStepCount: 0,
        skippedCount: 0,
        skippedCodeCounts: {},
        skippedDiagnosticCounts: {},
        skippedSymbolCodeCounts: {},
        skippedSymbolDiagnosticCounts: {},
        skippedChainDiagnosticCounts: {},
      },
    });

    expect(wallet.quoteCalls).toHaveLength(0);
    expect(wallet.executeCalls).toHaveLength(0);
  });

  it("redacts fatal live execute errors before CLI output", () => {
    const output = formatLiveExecuteMatrixFatalError(
      new Error("stdout quoteId: quote-secret private key hunter2"),
    );

    expect(output).toEqual({
      ok: false,
      code: "LIVE_EXECUTE_MATRIX_FAILED",
      message: "Live execute matrix scenario failed",
    });
    expect(JSON.stringify(output)).not.toContain("quote-secret");
    expect(JSON.stringify(output)).not.toContain("hunter2");
    expect(JSON.stringify(output)).not.toContain("private key");
  });


  it("reports a bounded preview binding mismatch without exposing hashes", () => {
    const output = formatLiveExecuteMatrixFatalError(new SweepDustError(
      "Live execute reviewed preview hash does not match expected preview hash: expected deadbeef, actual cafebabe",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH", check: "previewHash" },
    ));

    expect(output).toEqual({
      ok: false,
      code: "LIVE_EXECUTE_MATRIX_FAILED",
      message: "Live execute preview binding no longer matches. Run a fresh Preview before retrying.",
      details: {
        category: "preview_hash_mismatch",
        action: "retry_readonly_preview",
      },
    });
    expect(JSON.stringify(output)).not.toContain("deadbeef");
    expect(JSON.stringify(output)).not.toContain("cafebabe");
  });

  it("reports a bounded expected-wallet mismatch without exposing addresses", () => {
    const output = formatLiveExecuteMatrixFatalError(new SweepDustError(
      "Live execute expected wallet does not match Agent Wallet address",
      "INVARIANT_FAILED",
      {
        expectedWalletAddress: "0x1111111111111111111111111111111111111111",
        walletAddress: "0x2222222222222222222222222222222222222222",
      },
    ));

    expect(output).toEqual({
      ok: false,
      code: "LIVE_EXECUTE_MATRIX_FAILED",
      message: "Live execute expected wallet does not match Agent Wallet address",
      details: {
        category: "expected_wallet_mismatch",
        action: "select_expected_agent_wallet_or_create_fresh_preview_session",
      },
    });
    expect(JSON.stringify(output)).not.toContain("0x1111111111111111111111111111111111111111");
    expect(JSON.stringify(output)).not.toContain("0x2222222222222222222222222222222222222222");
  });

  it("reports a bounded operation-count cap failure without internal bindings", () => {
    const output = formatLiveExecuteMatrixFatalError(new SweepDustError(
      "Live execute E2E Preview exceeds reviewed operation count cap",
      "INVARIANT_FAILED",
      {
        env: "SWEEP_DUST_LIVE_EXECUTE_MAX_OPERATION_COUNT",
        executableStepCount: 3,
        maxOperationCount: 1,
        previewHash: "a".repeat(64),
        walletAddress: "0x2222222222222222222222222222222222222222",
      },
    ));

    expect(output).toEqual({
      ok: false,
      code: "LIVE_EXECUTE_MATRIX_FAILED",
      message: "Live execute E2E Preview exceeds reviewed operation count cap",
      details: {
        category: "operation_count_cap_exceeded",
        action: "refine_preview_to_reviewed_operation_count",
        executableStepCount: 3,
        maxOperationCount: 1,
      },
    });
    const serialized = JSON.stringify(output);
    expect(serialized).not.toContain("SWEEP_DUST_LIVE_EXECUTE_MAX_OPERATION_COUNT");
    expect(serialized).not.toContain("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(serialized).not.toContain("0x2222222222222222222222222222222222222222");
  });

  it("keeps safe no-executable scenario counts in fatal live execute output", () => {

    const output = formatLiveExecuteMatrixFatalError(new SweepDustError(
      "No executable sweep steps are available for the configured live execute scenario",
      "NO_EXECUTABLE_STEPS",
      {
        scenarioId: "live-execute-custom-route",
        sweepMode: "single-destination",
        sourceChainIds: [59144, 42161],
        destinationChainId: 42161,
        destinationSymbol: "ETH",
        balanceCount: 0,
        executableStepCount: 0,
        dustExecutableStepCount: 0,
        gasTopUpStepCount: 0,
        nativeBridgeStepCount: 0,
        skippedCount: 3,
        skippedCodeCounts: { no_quote: 1, unsupported: 2 },
        skippedDiagnosticCounts: {
          balance_raw_unavailable: 2,
          no_quote_liquidity_unavailable: 1,
        },
        rawBalanceUnavailableReasonCounts: {
          decimalsAndBalanceOfUnavailable: 2,
        },
        skippedSymbolCodeCounts: {},
        skippedSymbolDiagnosticCounts: {},
        skippedChainDiagnosticCounts: {},
        quoteId: "quote-secret",
      },
    ));

    expect(output).toMatchObject({
      ok: false,
      code: "LIVE_EXECUTE_MATRIX_FAILED",
      message: "No executable sweep steps are available for the configured live execute scenario",
      details: {
        scenarioId: "live-execute-custom-route",
        sweepMode: "single-destination",
        sourceChainIds: [59144, 42161],
        destinationChainId: 42161,
        destinationSymbol: "ETH",
        balanceCount: 0,
        executableStepCount: 0,
        dustExecutableStepCount: 0,
        gasTopUpStepCount: 0,
        nativeBridgeStepCount: 0,
        skippedCount: 3,
        skippedCodeCounts: { no_quote: 1, unsupported: 2 },
        skippedDiagnosticCounts: {
          balance_raw_unavailable: 2,
          no_quote_liquidity_unavailable: 1,
        },
        rawBalanceUnavailableReasonCounts: {
          decimalsAndBalanceOfUnavailable: 2,
        },
        rawBalanceUnavailableNextActions: {
          configure_readonly_balanceof_or_discovery: 2,
          configure_readonly_token_metadata_or_discovery: 2,
        },
        quoteUnavailableNextActions: {
          choose_different_destination_or_leave_dust: 1,
        },
        skippedSymbolCodeCounts: {},
        skippedSymbolDiagnosticCounts: {},
        skippedChainDiagnosticCounts: {},
      },
    });
    expect(JSON.stringify(output)).not.toContain("quote-secret");
  });

  it("does not infer a live execute sweep mode in fatal details", () => {
    const output = formatLiveExecuteMatrixFatalError(new SweepDustError(
      "No executable sweep steps are available for the configured live execute scenario",
      "NO_EXECUTABLE_STEPS",
      {
        scenarioId: "live-execute-custom-route",
        sweepMode: "unknown-mode",
        sourceChainIds: [59144],
        destinationChainId: 59144,
        destinationSymbol: "ETH",
        balanceCount: 0,
        executableStepCount: 0,
        dustExecutableStepCount: 0,
        gasTopUpStepCount: 0,
        nativeBridgeStepCount: 0,
        skippedCount: 1,
        skippedCodeCounts: { no_quote: 1 },
        skippedDiagnosticCounts: { no_quote_unavailable: 1 },
        skippedSymbolCodeCounts: {},
        skippedSymbolDiagnosticCounts: {},
        skippedChainDiagnosticCounts: {},
      },
    ));

    expect(output).toEqual({
      ok: false,
      code: "LIVE_EXECUTE_MATRIX_FAILED",
      message: "No executable sweep steps are available for the configured live execute scenario",
    });
  });

  it("keeps per-chain-native no-executable output destination-free", () => {
    const output = formatLiveExecuteMatrixFatalError(new SweepDustError(
      "No executable sweep steps are available for the configured live execute scenario",
      "NO_EXECUTABLE_STEPS",
      {
        scenarioId: "live-execute-custom-route",
        sweepMode: "per-chain-native",
        sourceChainIds: [8453],
        balanceCount: 1,
        executableStepCount: 0,
        dustExecutableStepCount: 0,
        gasTopUpStepCount: 0,
        nativeBridgeStepCount: 0,
        skippedCount: 1,
        skippedCodeCounts: { no_quote: 1 },
        skippedDiagnosticCounts: {
          no_quote_route_unsupported: 1,
        },
        skippedSymbolCodeCounts: {},
        skippedSymbolDiagnosticCounts: {},
        skippedChainDiagnosticCounts: {},
      },
    ));

    expect(output).toMatchObject({
      ok: false,
      code: "LIVE_EXECUTE_MATRIX_FAILED",
      details: {
        scenarioId: "live-execute-custom-route",
        sweepMode: "per-chain-native",
        sourceChainIds: [8453],
        quoteUnavailableNextActions: {
          retry_source_native_quote_or_leave_dust: 1,
        },
      },
    });
    expect(output.details).not.toHaveProperty("destinationChainId");
    expect(output.details).not.toHaveProperty("destinationSymbol");
    expect(JSON.stringify(output)).not.toContain("choose_different_destination_or_leave_dust");
    expect(JSON.stringify(output)).not.toContain("choose_supported_destination_or_leave_dust");
  });
  it("redacts transaction hashes from fatal live execute errors", () => {
    const output = formatLiveExecuteMatrixFatalError(
      new Error("transactionHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
    );

    expect(output).toEqual({
      ok: false,
      code: "LIVE_EXECUTE_MATRIX_FAILED",
      message: "Live execute matrix scenario failed",
    });
    expect(JSON.stringify(output)).not.toContain("0xaaaaaaaa");
  });

  it("redacts credential-shaped provider keys from fatal live execute errors", () => {
    const output = formatLiveExecuteMatrixFatalError(
      new Error(
        `provider failed with ${["s", "k", "_live_", "1234567890abcdef"].join("")}`,
      ),
    );

    expect(output).toEqual({
      ok: false,
      code: "LIVE_EXECUTE_MATRIX_FAILED",
      message: "Live execute matrix scenario failed",
    });
    expect(JSON.stringify(output)).not.toContain("sk_live");
  });

  it("keeps README truthful about the current quote-only canary boundary", () => {
    const readme = readFileSync("README.md", "utf8");

    expect(readme).toContain("Real swap canaries are unavailable in the current quote-only build");
    expect(readme).toContain("independently signed complete Agent Wallet authority bundle");
    expect(readme).not.toContain("SWEEP_DUST_LIVE_EXECUTE_CONSENT=");
    expect(readme).not.toContain("live-execute-chain-59144-to-59144");
    expect(readme).not.toContain("live-execute-chains-59144-42161-to-42161");
  });
});

const tokenGovernance = {
  reviewedAt: "2026-06-19",
  reviewer: "unit-test",
  evidence: ["Test fixture registry metadata"],
  rollbackTrigger: "Disable fixture token when test safety assumptions change",
};

const tokenRegistry: TokenMetadata[] = [
  {
    chainId: 59144,
    token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
    symbol: "LINEA",
    decimals: 18,
    riskLevel: "safe",
    riskReasons: ["Curated test LINEA"],
    executableByDefault: true,
    governance: tokenGovernance,
  },
  {
    chainId: 42161,
    token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
    symbol: "ARB",
    decimals: 18,
    riskLevel: "safe",
    riskReasons: ["Curated test ARB"],
    executableByDefault: true,
    governance: tokenGovernance,
  },
  {
    chainId: 8453,
    token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    symbol: "USDC",
    decimals: 6,
    riskLevel: "safe",
    riskReasons: ["Curated test USDC"],
    executableByDefault: true,
    governance: tokenGovernance,
  },
  {
    chainId: 10,
    token: "0x0b2c639c533813f4aa9d7837caf62653d097ff85",
    symbol: "USDC",
    decimals: 6,
    riskLevel: "safe",
    riskReasons: ["Curated test USDC"],
    executableByDefault: true,
    governance: tokenGovernance,
  },
  {
    chainId: 137,
    token: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
    symbol: "USDC",
    decimals: 6,
    riskLevel: "safe",
    riskReasons: ["Curated test USDC"],
    executableByDefault: true,
    governance: tokenGovernance,
  },
];

function signedRegistryMetadata(sha256: string) {
  return {
    sourcePath: "in-memory",
    sha256,
    tokenCount: tokenRegistry.length,
    signature: { verified: true },
  };
}

function verifiedCanaryScanner(
  wallet: ReturnType<typeof fakeLiveExecuteAgentWallet>,
  scanner: BalanceScanner,
  destinationChainId: number,
): BalanceScanner {
  return canaryEvidenceScanner(wallet, scanner, destinationChainId);
}

function canaryEvidenceScanner(
  wallet: ReturnType<typeof fakeLiveExecuteAgentWallet>,
  scanner: BalanceScanner,
  destinationChainId: number,
  options: {
    destinationBalance?: "increased" | "unchanged" | "unavailable";
    postExecutionInventory?: "cleared" | "unchanged" | "unavailable";
  } = {},
): BalanceScanner {
  let executionCompleted = false;
  const executedSourceChainIds = new Set<number>();
  const executeQuote = wallet.executeQuote.bind(wallet);
  wallet.executeQuote = async (quoteId: string) => {
    const result = await executeQuote(quoteId);
    executionCompleted = true;
    const quoteIndex = /^quote-secret-(\d+)$/u.exec(quoteId)?.[1];
    const request = quoteIndex
      ? wallet.quoteCalls[Number(quoteIndex) - 1] as { fromChainId?: unknown } | undefined
      : undefined;
    if (typeof request?.fromChainId === "number" && Number.isSafeInteger(request.fromChainId)) {
      executedSourceChainIds.add(request.fromChainId);
    }
    return result;
  };
  return {
    async scan(...args: Parameters<BalanceScanner["scan"]>) {
      const balances = await scanner.scan(...args);
      if (!executionCompleted) return balances;
      if (options.postExecutionInventory === "unavailable") {
        throw new Error("post-execution inventory unavailable");
      }
      if (options.postExecutionInventory === "unchanged") return balances;
      return balances.map((balance) => ({
        ...(executedSourceChainIds.has(balance.chainId)
          ? {
            ...balance,
            humanAmount: "0",
            balanceRaw: 0n,
            usdValue: "0",
          }
          : balance),
      }));
    },
    async scanNativeBalances(_account, chainIds) {
      if (options.destinationBalance === "unavailable" && executionCompleted) {
        throw new Error("destination balance unavailable");
      }
      return chainIds.map((chainId) => {
        const chain = SUPPORTED_CHAINS.find((candidate) => candidate.chainId === chainId);
        const increased = options.destinationBalance !== "unchanged"
          && executionCompleted
          && chainId === destinationChainId;
        return {
          chainId,
          symbol: chain?.nativeTokenSymbol ?? "ETH",
          amount: increased ? "2" : "1",
          amountRaw: increased ? "2000000000000000000" : "1000000000000000000",
          usdValue: increased ? "2" : "1",
          assetId: `eip155:${chainId}/slip44:60`,
        };
      });
    },
  };
}

async function liveExecuteEnvWithExpectedBindings(options: {
  overrides?: Partial<LiveExecuteTestEnv>;
  scanner?: BalanceScanner;
  registryHash?: string;
} = {}): Promise<LiveExecuteTestEnv> {
  const env: NodeJS.ProcessEnv = {
    ...liveExecuteEnv,
    ...(options.overrides ?? {}),
  };
  const effectiveRegistryHash = options.registryHash ?? registryHash;
  return {
    ...env,
    SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: await expectedLiveExecutePreviewHash(
      env as LiveExecuteTestEnv,
      options.scanner ?? new StaticDemoScanner(),
      effectiveRegistryHash,
    ),
    SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: effectiveRegistryHash,
  } as LiveExecuteTestEnv;
}

async function expectedLiveExecutePreviewHash(
  env: LiveExecuteTestEnv,
  scanner: BalanceScanner,
  registryHash: string,
): Promise<string> {
  const sourceChainIds = parseSupportedSourceChainSelection(
    env.SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS.split(",").map((part) => part.trim()),
    SUPPORTED_CHAIN_IDS,
    "SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS",
  );
  const sweepMode = env.SWEEP_DUST_SWEEP_MODE === "per-chain-native"
    ? "per-chain-native"
    : "single-destination";
  const destinationChainId = sweepMode === "single-destination"
    ? parseSupportedChainId(
      env.SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN,
      "SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN",
    )
    : undefined;
  const metadata = signedRegistryMetadata(registryHash);
  if (sourceChainIds.length === 1) {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings: testScenarioSettings(env, sourceChainIds, destinationChainId),
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet: fakeLiveExecuteAgentWallet(),
      tokenRegistry,
      tokenRegistryMetadata: metadata,
      tokenRegistryHash: metadata.sha256,
      env,
    });
    return previewHash(result.preview);
  }

  const hashesByChain = new Map<number, string>();
  const agentWallet = fakeLiveExecuteAgentWallet();
  for (const chainId of sourceChainIds) {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings: testScenarioSettings(env, [chainId], destinationChainId),
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet,
      tokenRegistry,
      tokenRegistryMetadata: metadata,
      tokenRegistryHash: metadata.sha256,
      env,
    });
    hashesByChain.set(chainId, previewHash(result.preview));
  }
  return createHash("sha256")
    .update(JSON.stringify([...hashesByChain.entries()].sort(([left], [right]) => left - right)))
    .digest("hex");
}

function testScenarioSettings(
  env: LiveExecuteTestEnv,
  sourceChainIds: number[],
  destinationChainId: number | undefined,
): SweepPipelineSettings {
  const riskMode = env.SWEEP_DUST_RISK_MODE === "safe-only" ? "safe-only" as const : "include-unknown" as const;
  const common = {
    sourceChainIds,
    nativeGasFundingChainIds: SUPPORTED_CHAINS.map((chain) => chain.chainId),
    minDustUsdPerToken: env.SWEEP_DUST_LIVE_EXECUTE_MIN_DUST_USD ?? "0",
    maxDustUsdPerToken: env.SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD,
    minNetProfitUsd: env.SWEEP_DUST_LIVE_EXECUTE_MIN_NET_USD ?? "0",
    maxTotalSweepUsd: "10000",
    maxGasAndFeesUsd: env.SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD,
    ...(env.SWEEP_DUST_LIVE_EXECUTE_NATIVE_GAS_RESERVE_USD
      ? { nativeGasReserveUsd: env.SWEEP_DUST_LIVE_EXECUTE_NATIVE_GAS_RESERVE_USD }
      : {}),
    riskMode,
  };
  if (env.SWEEP_DUST_SWEEP_MODE === "per-chain-native") {
    return {
      ...common,
      sweepMode: "per-chain-native",
    };
  }
  if (destinationChainId === undefined) {
    throw new Error("single-destination test scenario requires destinationChainId");
  }
  return {
    ...common,
    sweepMode: "single-destination",
    destinationChainId,
    destinationSymbol: SUPPORTED_CHAINS.find((chain) => chain.chainId === destinationChainId)?.nativeTokenSymbol ?? "ETH",
  };
}
function fakeLiveExecuteAgentWallet(walletAddress: HexAddress = expectedWallet) {
  return {
    walletAddressCalls: 0,
    quoteCalls: [] as unknown[],
    executeCalls: [] as string[],
    async walletAddress(): Promise<HexAddress> {
      this.walletAddressCalls += 1;
      return walletAddress;
    },
    async walletBalance(): Promise<string> {
      return "";
    },
    async quoteSwap(input: unknown): Promise<AgentWalletQuote> {
      this.quoteCalls.push(input);
      const request = input as {
        fromSymbol: string;
        toSymbol: string;
        fromChainId: number;
        toChainId: number;
        amount: string;
      };
      return {
        quoteId: `quote-secret-${this.quoteCalls.length}`,
        fromSymbol: request.fromSymbol,
        toSymbol: request.toSymbol,
        fromChainId: request.fromChainId,
        toChainId: request.toChainId,
        amount: request.amount,
        expectedOutputAmount: "0.001",
        estimatedFeesUsd: "0.01",
        raw: "destAssetAmount: 1000\nminDestAssetAmount: 995\nusd: \"0.01\"\nrequiresApproval: false\n",
      };
    },
    async authStatus(): Promise<string> {
      return "authenticated: true\n";
    },
    async initShow(): Promise<string> {
      return "walletMode: server-wallet\ntradingMode: guard\n";
    },
    async executeQuote(quoteId: string): Promise<AgentWalletPendingRequest> {
      this.executeCalls.push(quoteId);
      return {
        pollingId: `poll-secret-${this.executeCalls.length}`,
        status: "AWAITING_MFA",
        intent: "Approve guarded dust swap",
      };
    },
    async watchRequest(pollingId: string): Promise<AgentWalletPendingRequest> {
      return {
        pollingId,
        status: "COMPLETED",
        intent: "Watched guarded dust swap",
      };
    },
    async swapStatus(): Promise<string> {
      return "status: COMPLETED\ntxHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n";
    },
  };
}
