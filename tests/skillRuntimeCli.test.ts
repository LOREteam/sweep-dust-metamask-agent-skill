import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { configureSkillRuntimeEnvironment } from "../src/skillRuntimeEnvironment.js";

import * as executionAuthorityModule from "../src/agentWallet/executionAuthority.js";
import type { AgentWalletLiveGateway, QuoteSwapInput } from "../src/agentWallet/gateway.js";
import { existingWalletLocalRiskAcknowledgment } from "../src/agentWallet/readiness.js";
import { SUPPORTED_CHAINS } from "../src/config/chains.js";
import { loadTokenRegistryWithMetadata } from "../src/config/tokenRegistry.js";
import { SweepDustError } from "../src/domain/errors.js";
import type { AgentWalletQuote, DustBalance, HexData, NativeBalance, SweepPlan } from "../src/domain/types.js";
import * as sweepJobRecoveryModule from "../src/jobs/sweepJobRecovery.js";
import { InMemorySweepJobStore } from "../src/jobs/sweepJobStore.js";
import { StaticDemoScanner, type BalanceScanner } from "../src/scanner/scanner.js";
import { InMemoryStatusStore } from "../src/status/statusStore.js";
import { runSweepPipeline } from "../src/service/sweepPipeline.js";
import { SqliteSweepJobStore } from "../src/storage/sqliteStores.js";
import { LocalPreviewSessionStore, type LocalPreviewSessionRecord } from "../src/skills/localPreviewSessionStore.js";
import {
  type SkillRuntimePreviewDependencies,
  runSkillRuntimeCommand,
  runSkillRuntimeConsent as runSkillRuntimeConsentWithSharedAuthority,
  runSkillRuntimeExecute as runSkillRuntimeExecuteWithSharedAuthority,
  runSkillRuntimePreflight,
  runSkillRuntimePreview,
  runSkillRuntimeRefine,
  runSkillRuntimeStatus,
} from "../src/skills/skillRuntimeCli.js";

const temporaryDirectories: string[] = [];
const runtimeBindingHash = "8".repeat(64);

const runSkillRuntimeExecute = async (
  argv: string[],
  dependencies: SkillRuntimePreviewDependencies = {},
) => {
  const authority = vi.spyOn(executionAuthorityModule, "agentWalletExecutionAuthority")
    .mockReturnValue({ verified: true });
  try {
    return await runSkillRuntimeExecuteWithSharedAuthority(argv, dependencies);
  } finally {
    authority.mockRestore();
  }
};

const runSkillRuntimeConsent = async (
  argv: string[],
  dependencies: SkillRuntimePreviewDependencies = {},
) => {
  const authority = vi.spyOn(executionAuthorityModule, "agentWalletExecutionAuthority")
    .mockReturnValue({ verified: true });
  try {
    return await runSkillRuntimeConsentWithSharedAuthority(argv, dependencies);
  } finally {
    authority.mockRestore();
  }
};

afterEach(() => {
  vi.useRealTimers();
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("bundled skill runtime CLI", () => {
  it("blocks consent before parsing, session lookup, or authorization when execution authority is unverified", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const pendingLookup = vi.spyOn(sessionStore, "singlePendingConsentToken");
    const sessionRead = vi.spyOn(sessionStore, "read");
    const authorizeConsent = vi.spyOn(sessionStore, "authorizeConsent");

    await expect(runSkillRuntimeConsentWithSharedAuthority([
      "--preview-intent-token", `preview_${"a".repeat(40)}`,
      "--confirm", "EXECUTE_REAL_SWAPS",
    ], {
      env: skillExecuteEnv(),
      sessionStore,
    })).rejects.toMatchObject({
      message: "MetaMask Agent Wallet swap execution is disabled until an independently signed full-package manifest is verified.",
      code: "AGENT_WALLET_NOT_READY",
      details: {
        check: "agent_wallet_execution_authority",
        reasonCode: "agent_wallet_bundle_manifest_unverified",
        recoveryAction: "install_verified_agent_wallet_bundle",
      },
    });

    expect(pendingLookup).not.toHaveBeenCalled();
    expect(sessionRead).not.toHaveBeenCalled();
    expect(authorizeConsent).not.toHaveBeenCalled();
  });

  it("blocks unverified execution authority before job, session, status, recovery, or wallet side effects", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const sessionRead = vi.spyOn(sessionStore, "read");
    const sessionConsume = vi.spyOn(sessionStore, "consume");
    const authorizedSessionLookup = vi.spyOn(sessionStore, "singleAuthorizedExecutionToken");
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const reserveExecution = vi.spyOn(jobStore, "reserveExecution");
    const statusStore = new InMemoryStatusStore();
    const addEvent = vi.spyOn(statusStore, "addEvent");
    const calls = { execute: 0 };
    const agentWallet = mockAgentWallet(calls);
    const authStatus = vi.spyOn(agentWallet, "authStatus");
    const initShow = vi.spyOn(agentWallet, "initShow");
    const walletAddress = vi.spyOn(agentWallet, "walletAddress");
    const quoteSwap = vi.spyOn(agentWallet, "quoteSwap");
    const executeQuote = vi.spyOn(agentWallet, "executeQuote");
    const watchRequest = vi.spyOn(agentWallet, "watchRequest");
    const swapStatus = vi.spyOn(agentWallet, "swapStatus");
    const recoverSweepJobOnce = vi.spyOn(sweepJobRecoveryModule, "recoverSweepJobOnce");
    const runPipeline = vi.fn(async () => {
      throw new Error("pipeline must not run while execution authority is unverified");
    });

    await expect(runSkillRuntimeExecuteWithSharedAuthority([
      "--preview-intent-token", `preview_${"a".repeat(40)}`,
      "--consent-proof", "c".repeat(43),
    ], {
      env: skillExecuteEnv(),
      agentWallet,
      sessionStore,
      jobStore,
      statusStore,
      runPipeline,
    })).rejects.toMatchObject({
      message: "MetaMask Agent Wallet swap execution is disabled until an independently signed full-package manifest is verified.",
      code: "AGENT_WALLET_NOT_READY",
      details: {
        check: "agent_wallet_execution_authority",
        reasonCode: "agent_wallet_bundle_manifest_unverified",
        recoveryAction: "install_verified_agent_wallet_bundle",
      },
    });

    expect(authorizedSessionLookup).not.toHaveBeenCalled();
    expect(sessionRead).not.toHaveBeenCalled();
    expect(sessionConsume).not.toHaveBeenCalled();
    expect(reserveExecution).not.toHaveBeenCalled();
    expect(jobStore.list()).toEqual([]);
    expect(addEvent).not.toHaveBeenCalled();
    expect(recoverSweepJobOnce).not.toHaveBeenCalled();
    expect(runPipeline).not.toHaveBeenCalled();
    expect(authStatus).not.toHaveBeenCalled();
    expect(initShow).not.toHaveBeenCalled();
    expect(walletAddress).not.toHaveBeenCalled();
    expect(quoteSwap).not.toHaveBeenCalled();
    expect(executeQuote).not.toHaveBeenCalled();
    expect(watchRequest).not.toHaveBeenCalled();
    expect(swapStatus).not.toHaveBeenCalled();
    expect(calls).toEqual({ execute: 0 });
    recoverSweepJobOnce.mockRestore();
  });

  it("reports a skill-only preflight without a server or external comparison providers", async () => {
    const env = preflightEnv();
    const result = await runSkillRuntimePreflight([], {
      env,
      agentWallet: mockAgentWallet(),
      tokenRegistry: signedRegistry(),
    });

    expect(result).toMatchObject({
      mode: "preflight",
      execute: false,
      ready: true,
      executeReady: false,
      checks: {
        agentWallet: {
          status: "block",
          activeWallet: true,
          executionCapability: "block",
          reasonCode: "agent_wallet_bundle_manifest_unverified",
          recoveryAction: "install_verified_agent_wallet_bundle",
          capabilitySummary: {
            reviewedCliMajor: null,
            quoteHandlesReady: true,
            statusPollingReady: true,
            sequentialFallback: true,
            experimentalExecutionDisabled: true,
            experimentalCapabilitiesAdvertised: false,
          },
        },
      },
      boundaries: {
        serverRequired: false,
        externalComparisonProviders: false,
        thirdPartyExecution: false,
        executionProvider: "metamask-agent-wallet",
        walletScope: "active-agent-wallet",
        walletIdentifierInput: false,
        serviceFee: {
          enabled: false,
          mechanism: "none",
          activationRequires: "reviewed-provider-capability",
        },
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/quoteId|pollingId|address|calldata/iu);
    const checks = result["checks"] as Record<string, Record<string, unknown>>;
    expect(checks["agentWallet"]).not.toHaveProperty("capabilities");
  });

  it("never reports a server wallet as execute-ready when the Skill caller omits wallet mode", async () => {
    const calls = { execute: 0, address: 0 };
    const agentWallet = mockAgentWallet(calls);
    agentWallet.initShow = async () => "walletMode: server-wallet\ntradingMode: guard\n";

    const result = await runSkillRuntimePreflight([], {
      env: preflightEnv(),
      agentWallet,
      tokenRegistry: signedRegistry(),
    });

    expect(result).toMatchObject({
      ready: true,
      executeReady: false,
      checks: {
        agentWallet: {
          status: "block",
          activeWallet: false,
          executionCapability: "block",
          reasonCode: "existing_byok_wallet_required",
          recoveryAction: "initialize_or_select_byok_wallet",
        },
      },
    });
    expect(calls).toEqual({ execute: 0, address: 0 });
  });

  it("blocks execute preflight when the active BYOK address does not match the expected address", async () => {
    const env = preflightEnv();
    env.SWEEP_DUST_EXPECTED_BYOK_ADDRESS = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    const result = await runSkillRuntimePreflight([], {
      env,
      agentWallet: mockAgentWallet(),
      tokenRegistry: signedRegistry(),
    });

    expect(result).toMatchObject({
      ready: true,
      executeReady: false,
      checks: {
        agentWallet: {
          status: "block",
          activeWallet: false,
          executionCapability: "block",
          reasonCode: "active_byok_address_mismatch",
          recoveryAction: "select_expected_byok_wallet",
        },
      },
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(serialized).not.toContain(env.SWEEP_DUST_EXPECTED_BYOK_ADDRESS);
  });

  it("rechecks real encrypted BYOK status instead of fabricating preflight readiness fields", async () => {
    const calls = { execute: 0, address: 0 };
    const agentWallet = mockAgentWallet(calls);
    let initShowCalls = 0;
    agentWallet.initShow = async () => {
      initShowCalls += 1;
      return initShowCalls === 1
        ? "walletMode: byok\ntradingMode:\nmnemonicEncrypted: true\n"
        : "walletMode: byok\ntradingMode:\nmnemonicEncrypted: false\n";
    };

    const result = await runSkillRuntimePreflight([], {
      env: preflightEnv(),
      agentWallet,
      tokenRegistry: signedRegistry(),
    });

    expect(result).toMatchObject({
      ready: true,
      executeReady: false,
      checks: {
        agentWallet: {
          status: "block",
          activeWallet: false,
          executionCapability: "block",
          reasonCode: "agent_wallet_not_ready",
          recoveryAction: "refresh_agent_wallet_session",
        },
      },
    });
    expect(initShowCalls).toBe(2);
    expect(calls).toEqual({ execute: 0, address: 1 });
  });

  it("keeps advertised experimental Agent Wallet capabilities out of ordinary status details", async () => {
    const env: NodeJS.ProcessEnv = preflightEnv();
    const agentWallet = mockAgentWallet();
    agentWallet.executionCapabilities = async () => ({
      cliMajor: 5,
      quoteIdExecute: true,
      pollingIdWatch: true,
      pollingIdList: true,
      quoteIdStatus: true,
      quoteStrategy: true,
      allQuotes: true,
      transferGasToken: true,
      smarterSwapRouting: true,
      gaslessSwap: true,
      atomicMultiTokenBatch: true,
      integratorServiceFee: false,
    });

    const result = await runSkillRuntimePreflight([], {
      env,
      agentWallet,
      tokenRegistry: signedRegistry(),
    });

    expect(result).toMatchObject({
      executeReady: false,
      checks: {
        agentWallet: {
          status: "block",
          executionCapability: "block",
          reasonCode: "agent_wallet_bundle_manifest_unverified",
          recoveryAction: "install_verified_agent_wallet_bundle",
          capabilitySummary: {
          reviewedCliMajor: 5,
            quoteHandlesReady: true,
            statusPollingReady: true,
            sequentialFallback: true,
            experimentalExecutionDisabled: true,
            experimentalCapabilitiesAdvertised: true,
          },
        },
      },
    });
    const checks = result["checks"] as Record<string, Record<string, unknown>>;
    expect(checks["agentWallet"]).not.toHaveProperty("capabilities");
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("smarterSwapRouting");
    expect(serialized).not.toContain("gaslessSwap");
    expect(serialized).not.toContain("atomicMultiTokenBatch");
    expect(serialized).not.toContain("integratorServiceFee");
  });

  it("blocks preflight before scanning when Node is unsupported", async () => {
    const result = await runSkillRuntimePreflight([], {
      env: preflightEnv(),
      nodeVersion: "22.15.0",
      agentWallet: mockAgentWallet(),
      tokenRegistry: signedRegistry(),
    });

    expect(result).toMatchObject({
      ready: false,
      executeReady: false,
      checks: { runtime: { status: "block", nodeSupported: false, artifactBound: true } },
    });
  });

  it("accepts the minimum supported Node runtime", async () => {
    const result = await runSkillRuntimePreflight([], {
      env: preflightEnv(),
      nodeVersion: "22.18.0",
      agentWallet: mockAgentWallet(),
      tokenRegistry: signedRegistry(),
    });

    expect(result).toMatchObject({
      ready: true,
      checks: { runtime: { status: "pass", nodeSupported: true, artifactBound: true } },
    });
  });

  it("blocks execute preflight when the host cannot attest quote-handle capability", async () => {
    const agentWallet = mockAgentWallet();
    delete agentWallet.assertExecutionCapability;
    const result = await runSkillRuntimePreflight([], {
      env: preflightEnv(),
      agentWallet,
      tokenRegistry: signedRegistry(),
    });

    expect(result).toMatchObject({
      ready: true,
      executeReady: false,
      checks: {
        agentWallet: {
          status: "block",
          executionCapability: "block",
          reasonCode: "execution_capability_unavailable",
        },
      },
    });
  });

  it("reports an incompatible capability without exposing raw CLI diagnostics", async () => {
    const agentWallet = mockAgentWallet();
    agentWallet.assertExecutionCapability = async () => {
      throw new Error("raw-secret-cli-output");
    };
    const result = await runSkillRuntimePreflight([], {
      env: preflightEnv(),
      agentWallet,
      tokenRegistry: signedRegistry(),
    });

    expect(result).toMatchObject({
      ready: true,
      executeReady: false,
      checks: { agentWallet: { reasonCode: "execution_capability_incompatible" } },
    });
    expect(JSON.stringify(result)).not.toContain("raw-secret-cli-output");
  });

  it("returns a bounded action when no active Agent Wallet is selected", async () => {
    const agentWallet = mockAgentWallet();
    agentWallet.walletAddress = async () => {
      throw new Error("raw-wallet-address-diagnostics");
    };

    const result = await runSkillRuntimePreflight([], {
      env: preflightEnv(),
      agentWallet,
      tokenRegistry: signedRegistry(),
    });

    expect(result).toMatchObject({
      ready: true,
      executeReady: false,
      checks: {
        agentWallet: {
          status: "block",
          activeWallet: false,
          reasonCode: "active_agent_wallet_unavailable",
          recoveryAction: "select_or_create_agent_wallet",
        },
      },
    });
    expect(JSON.stringify(result)).not.toContain("raw-wallet-address-diagnostics");
  });

  it("directs an unauthenticated user to Agent Wallet login without env setup", async () => {
    const agentWallet = mockAgentWallet();
    agentWallet.authStatus = async () => "authenticated: false\n";

    const result = await runSkillRuntimePreflight([], {
      env: preflightEnv(),
      agentWallet,
      tokenRegistry: signedRegistry(),
    });

    expect(result).toMatchObject({
      executeReady: false,
      checks: {
        agentWallet: {
          activeWallet: false,
          reasonCode: "agent_wallet_not_authenticated",
          recoveryAction: "login_agent_wallet",
        },
      },
      boundaries: { walletIdentifierInput: false },
    });
    expect(JSON.stringify(result)).not.toContain("SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET");
  });

  it("rejects legacy application CLI flags instead of falling back outside the Skill contract", async () => {
    await expect(runSkillRuntimeCommand(["--dry-run", "--demo-account"])).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Unknown bundled skill runtime command",
      details: {
        supportedCommands: ["preflight", "inventory", "preview", "refine", "consent", "execute", "status"],
      },
    });
  });

  it.each([
    ["raw output", ["--include-raw"]],
    ["execute mode", ["--execute"]],
    ["storage path", ["--state-path", "unreviewed-state.json"]],
    ["comparison provider", ["--compare-providers", "relay"]],
    ["legacy execute consent", ["--yes-i-understand-this-executes-real-swaps"]],
    ["address-based selection", ["--include-tokens", `8453:0x${"1".repeat(40)}`]],
    ["aggregate total cap", ["--max-total-usd", "25"]],
    ["advanced first-attempt slippage", ["--slippage-percent", "1"]],
  ])("rejects the undocumented Preview %s argument before runtime setup", async (_name, previewArguments) => {
    await expect(runSkillRuntimePreview(previewArguments)).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Unknown bundled skill Preview argument",
    });
  });

  it("enables unknown-token read-only admission only with explicit Preview consent", async () => {
    let capturedEnv: NodeJS.ProcessEnv | undefined;
    await expect(runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--native-gas-reserve-usd", "0.5",
      "--allow-external-token-risk-lookup",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-preview-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedEnv = input.env;
        throw new SweepDustError("stop after environment capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after environment capture" });

    expect(capturedEnv).toMatchObject({
      SWEEP_DUST_RISK_MODE: "include-unknown",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT:
        "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ERC20_METADATA_AUTO: "true",
      SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT:
        "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    });
    expect(capturedEnv).toHaveProperty("SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED", "true");
  });

  it.each([
    ["natural intent", ["--intent", "collect dust from all chains into Linea ETH"]],
    ["include-unknown", ["--risk-mode", "include-unknown"]],
  ])("requires explicit external lookup permission for %s without exposing asset ids", async (_label, argv) => {
    let caught: unknown;
    try {
      await runSkillRuntimePreview(argv);
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({
      code: "INVARIANT_FAILED",
      message: "External token risk lookup permission is required",
      details: {
        reasonCode: "external_token_risk_lookup_permission_required",
        recoveryAction: "Grant session permission or rerun with --allow-external-token-risk-lookup",
      },
    });
    expect(JSON.stringify(caught)).not.toContain("asset_");
  });

  it("rejects a conflicting safe-only mode when external token risk lookup is requested", async () => {
    await expect(runSkillRuntimePreview([
      "--allow-external-token-risk-lookup",
      "--risk-mode", "safe-only",
    ])).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "External token risk lookup requires include-unknown risk mode",
    });
  });

  it("rejects duplicate Preview settings through canonical and alias flags", async () => {
    await expect(runSkillRuntimePreview([
      "--max-per-token-usd", "25",
      "--max-dust-usd", "24",
    ])).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Duplicate bundled skill Preview argument",
      details: { field: "--max-dust-usd" },
    });
  });

  it("accepts the shared maximum per-token dust ceiling before pipeline execution", async () => {
    let capturedMaxDustUsdPerToken: string | undefined;
    const agentWallet = mockAgentWallet();
    await expect(runSkillRuntimePreview([
      "--sweep-mode", "per-chain-native",
      "--source-chains", "8453",
      "--max-per-token-usd", "1000",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet,
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedMaxDustUsdPerToken = input.settings.maxDustUsdPerToken;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after settings capture" });

    expect(capturedMaxDustUsdPerToken).toBe("1000");
  });

  it("rejects a per-token dust ceiling override above the shared maximum before pipeline or quote", async () => {
    const calls = { execute: 0, quote: 0, address: 0 };
    let pipelineCalls = 0;
    await expect(runSkillRuntimePreview([
      "--sweep-mode", "per-chain-native",
      "--source-chains", "8453",
      "--max-per-token-usd", "1000.01",
    ], {
      agentWallet: mockAgentWallet(calls),
      runPipeline: async () => {
        pipelineCalls += 1;
        throw new Error("pipeline must not run");
      },
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Decimal CLI argument exceeds safety ceiling",
      details: { flag: "--max-dust-usd", max: "1000" },
    });

    expect(pipelineCalls).toBe(0);
    expect(calls).toEqual({ execute: 0, quote: 0, address: 0 });
  });

  it("rejects explicit destination Preview arguments without sweep mode", async () => {
    await expect(runSkillRuntimePreview([
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-fee-per-operation-usd", "0.1",
    ])).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "--sweep-mode is required for CLI Preview and execute routes",
    });
  });

  it("treats the legacy max-fees flag as the per-operation fee cap alias", async () => {
    let capturedSettings: unknown;
    await expect(runSkillRuntimePreview([
      "--sweep-mode", "per-chain-native",
      "--source-chains", "8453",
      "--max-fees-usd", "0.25",
      "--max-fee-per-operation-usd", "0.20",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedSettings = input.settings;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Duplicate bundled skill Preview argument",
      details: { field: "--max-fee-per-operation-usd" },
    });
    expect(capturedSettings).toBeUndefined();

    await expect(runSkillRuntimePreview([
      "--sweep-mode", "per-chain-native",
      "--source-chains", "8453",
      "--max-fees-usd", "0.25",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedSettings = input.settings;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after settings capture" });

    expect(capturedSettings).toMatchObject({
      sweepMode: "per-chain-native",
      maxGasAndFeesUsd: "0.25",
    });
  });

  it("normalizes a natural per-chain native Preview intent without destination defaults", async () => {
    let capturedSettings: unknown;
    await expect(runSkillRuntimePreview([
      "--intent", "swap all dust into native tokens on each chain",
      "--allow-external-token-risk-lookup",
      "--native-gas-reserve-usd", "0.1",
      "--max-per-token-usd", "100",
      "--max-fee-per-operation-usd", "1",
      "--max-slippage", "10",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedSettings = input.settings;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after settings capture" });

    expect(capturedSettings).toMatchObject({
      sweepMode: "per-chain-native",
      sourceChainIds: SUPPORTED_CHAINS.map((chain) => chain.chainId),
      maxDustUsdPerToken: "100",
      maxGasAndFeesUsd: "1",
      maxSlippagePercent: "10",
    });
    expect(capturedSettings).not.toHaveProperty("destinationChainId");
    expect(capturedSettings).not.toHaveProperty("destinationSymbol");
  });

  it("normalizes the Russian per-chain native Preview intent from the v3 goal", async () => {
    let capturedSettings: unknown;
    await expect(runSkillRuntimePreview([
      "--intent", "свапни всю пыль в нативные монеты каждой сети",
      "--allow-external-token-risk-lookup",
      "--native-gas-reserve-usd", "0.1",
      "--max-per-token-usd", "100",
      "--max-fee-per-operation-usd", "1",
      "--max-slippage", "10",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedSettings = input.settings;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after settings capture" });

    expect(capturedSettings).toMatchObject({
      sweepMode: "per-chain-native",
      sourceChainIds: SUPPORTED_CHAINS.map((chain) => chain.chainId),
      maxDustUsdPerToken: "100",
      maxGasAndFeesUsd: "1",
      maxSlippagePercent: "10",
    });
    expect(capturedSettings).not.toHaveProperty("destinationChainId");
    expect(capturedSettings).not.toHaveProperty("destinationSymbol");
  });

  it("normalizes Russian leave-in-place native dust intent without extra settings", async () => {
    let capturedSettings: unknown;
    await expect(runSkillRuntimePreview([
      "--intent", "оставь активы на месте и свапни пыль в нативки",
      "--allow-external-token-risk-lookup",
      "--native-gas-reserve-usd", "0.1",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedSettings = input.settings;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after settings capture" });

    expect(capturedSettings).toMatchObject({
      sweepMode: "per-chain-native",
      sourceChainIds: SUPPORTED_CHAINS.map((chain) => chain.chainId),
    });
    expect(capturedSettings).not.toHaveProperty("destinationChainId");
    expect(capturedSettings).not.toHaveProperty("destinationSymbol");
  });

  it("normalizes short Russian native-token conversion intent without destination defaults", async () => {
    let capturedSettings: unknown;
    await expect(runSkillRuntimePreview([
      "--intent", "собери пыль со всех сетей в нативки",
      "--allow-external-token-risk-lookup",
      "--native-gas-reserve-usd", "0.1",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedSettings = input.settings;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after settings capture" });

    expect(capturedSettings).toMatchObject({
      sweepMode: "per-chain-native",
      sourceChainIds: SUPPORTED_CHAINS.map((chain) => chain.chainId),
    });
    expect(capturedSettings).not.toHaveProperty("destinationChainId");
    expect(capturedSettings).not.toHaveProperty("destinationSymbol");
  });

  it("normalizes a permitted one-phrase single-destination Preview intent without manual settings", async () => {
    let capturedSettings: unknown;
    let capturedEnv: NodeJS.ProcessEnv | undefined;
    await expect(runSkillRuntimePreview([
      "--intent", "collect dust from all chains into Linea ETH",
      "--allow-external-token-risk-lookup",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedSettings = input.settings;
        capturedEnv = input.env;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after settings capture" });

    expect(capturedSettings).toMatchObject({
      sweepMode: "single-destination",
      sourceChainIds: SUPPORTED_CHAINS.map((chain) => chain.chainId),
      destinationChainId: 59144,
      destinationSymbol: "ETH",
      maxDustUsdPerToken: "100",
      maxGasAndFeesUsd: "1",
      maxSlippagePercent: "5",
    });
    expect(capturedEnv).toMatchObject({
      SWEEP_DUST_RISK_MODE: "include-unknown",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT:
        "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ERC20_METADATA_AUTO: "true",
      SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT:
        "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    });
    expect(capturedEnv).toHaveProperty("SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED", "true");
  });

  it("normalizes the Russian single-destination Preview intent from the v3 goal", async () => {
    let capturedSettings: unknown;
    await expect(runSkillRuntimePreview([
      "--intent", "собери всю пыль со всех сетей в Linea ETH",
      "--allow-external-token-risk-lookup",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedSettings = input.settings;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after settings capture" });

    expect(capturedSettings).toMatchObject({
      sweepMode: "single-destination",
      sourceChainIds: SUPPORTED_CHAINS.map((chain) => chain.chainId),
      destinationChainId: 59144,
      destinationSymbol: "ETH",
      maxDustUsdPerToken: "100",
      maxGasAndFeesUsd: "1",
      maxSlippagePercent: "5",
    });
  });

  it("allows one-phrase Preview to opt out of adaptive unknown-token checks", async () => {
    let capturedSettings: unknown;
    let capturedEnv: NodeJS.ProcessEnv | undefined;
    await expect(runSkillRuntimePreview([
      "--intent", "collect dust from all chains into Linea ETH",
      "--risk-mode", "safe-only",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedSettings = input.settings;
        capturedEnv = input.env;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after settings capture" });

    expect(capturedSettings).toMatchObject({
      sweepMode: "single-destination",
      destinationChainId: 59144,
      riskMode: "safe-only",
    });
    expect(capturedEnv?.SWEEP_DUST_RISK_MODE).toBeUndefined();
    expect(capturedEnv?.SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT).toBeUndefined();
    expect(capturedEnv?.SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT).toBeUndefined();
  });

  it("normalizes a natural single-destination Preview intent only when the chain is explicit", async () => {
    let capturedSettings: unknown;
    await expect(runSkillRuntimePreview([
      "--intent", "collect dust from all chains into Linea ETH",
      "--allow-external-token-risk-lookup",
      "--native-gas-reserve-usd", "0.1",
      "--max-per-token-usd", "100",
      "--max-fee-per-operation-usd", "1",
      "--max-slippage", "10",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedSettings = input.settings;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after settings capture" });

    expect(capturedSettings).toMatchObject({
      sweepMode: "single-destination",
      sourceChainIds: SUPPORTED_CHAINS.map((chain) => chain.chainId),
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
  });

  it("rejects natural Preview intent that names ETH without an explicit destination chain", async () => {
    await expect(runSkillRuntimePreview([
      "--intent", "collect all dust into ETH",
      "--native-gas-reserve-usd", "0.1",
    ])).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Natural Preview intent is ambiguous",
      details: {
        field: "--intent",
        reasonCode: "missing_destination_chain",
      },
    });
  });

  it("rejects natural Preview intent when explicit route flags conflict", async () => {
    await expect(runSkillRuntimePreview([
      "--intent", "collect dust from all chains into Linea ETH",
      "--destination-chain", "8453",
      "--native-gas-reserve-usd", "0.1",
    ])).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Skill intent conflicts with explicit Preview argument",
      details: { field: "--destination-chain" },
    });
  });

  it("does not duplicate route flags when natural Preview intent matches explicit fields", async () => {
    let capturedSettings: unknown;
    await expect(runSkillRuntimePreview([
      "--intent", "collect dust from all chains into Linea ETH",
      "--allow-external-token-risk-lookup",
      "--sweep-mode", "single-destination",
      "--source-chains", "all-supported",
      "--destination-chain", "59144",
      "--destination-symbol", "ETH",
      "--native-gas-reserve-usd", "0.1",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedSettings = input.settings;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after settings capture" });

    expect(capturedSettings).toMatchObject({
      sweepMode: "single-destination",
      sourceChainIds: SUPPORTED_CHAINS.map((chain) => chain.chainId),
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
  });

  it("extracts ordinary dust, fee, and slippage settings from a natural Preview intent", async () => {
    let capturedSettings: unknown;
    await expect(runSkillRuntimePreview([
      "--intent", "collect dust up to $200 from all chains into Linea ETH, fee not above $1 per operation, slippage up to 7%",
      "--allow-external-token-risk-lookup",
      "--native-gas-reserve-usd", "0.1",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedSettings = input.settings;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after settings capture" });

    expect(capturedSettings).toMatchObject({
      sweepMode: "single-destination",
      destinationChainId: 59144,
      maxDustUsdPerToken: "200",
      maxGasAndFeesUsd: "1",
      maxSlippagePercent: "7",
    });
  });

  it("extracts an explicit source chain from a natural single-destination Preview intent", async () => {
    let capturedSettings: unknown;
    await expect(runSkillRuntimePreview([
      "--intent", "collect dust from Base into Linea ETH, fee not above $1 per operation",
      "--allow-external-token-risk-lookup",
      "--native-gas-reserve-usd", "0.1",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedSettings = input.settings;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after settings capture" });

    expect(capturedSettings).toMatchObject({
      sweepMode: "single-destination",
      sourceChainIds: [8453],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
      maxGasAndFeesUsd: "1",
    });
    expect(capturedSettings).not.toMatchObject({ maxDustUsdPerToken: "1" });
  });

  it("extracts an explicit source chain from a Russian natural Preview intent", async () => {
    let capturedSettings: unknown;
    await expect(runSkillRuntimePreview([
      "--intent", "собери пыль из Бейс в Линея ETH, комиссия не выше $1 за операцию",
      "--allow-external-token-risk-lookup",
      "--native-gas-reserve-usd", "0.1",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedSettings = input.settings;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after settings capture" });

    expect(capturedSettings).toMatchObject({
      sweepMode: "single-destination",
      sourceChainIds: [8453],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
      maxGasAndFeesUsd: "1",
    });
  });

  it("extracts ordinary settings from a Russian natural Preview intent", async () => {
    let capturedSettings: unknown;
    await expect(runSkillRuntimePreview([
      "--intent", "собери пыль до $200 со всех сетей в Линея ETH, комиссия не выше $1 за операцию, слиппейдж до 7%",
      "--allow-external-token-risk-lookup",
      "--native-gas-reserve-usd", "0.1",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      runPipeline: async (input) => {
        capturedSettings = input.settings;
        throw new SweepDustError("stop after settings capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after settings capture" });

    expect(capturedSettings).toMatchObject({
      sweepMode: "single-destination",
      destinationChainId: 59144,
      maxDustUsdPerToken: "200",
      maxGasAndFeesUsd: "1",
      maxSlippagePercent: "7",
    });
  });

  it("rejects natural Preview settings when explicit value flags conflict", async () => {
    await expect(runSkillRuntimePreview([
      "--intent", "collect dust up to $200 from all chains into Linea ETH",
      "--max-per-token-usd", "100",
      "--native-gas-reserve-usd", "0.1",
    ])).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Skill intent conflicts with explicit Preview argument",
      details: { field: "--max-dust-usd" },
    });
  });

  it("rejects natural source scope when explicit source chains conflict", async () => {
    await expect(runSkillRuntimePreview([
      "--intent", "collect dust from Base into Linea ETH",
      "--source-chains", "1",
      "--native-gas-reserve-usd", "0.1",
    ])).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Skill intent conflicts with explicit Preview argument",
      details: { field: "--source-chains" },
    });
  });

  it("rejects extra status arguments before opening persistent storage", async () => {
    await expect(runSkillRuntimeCommand([
      "status",
      "--sweep-id", "bounded-status-id",
      "unexpected-positional-value",
    ])).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Unknown bundled skill status argument",
    });
  });

  it("rejects positional execute arguments before reading a Preview session", async () => {
    await expect(runSkillRuntimeCommand([
      "execute",
      "--preview-intent-token", "p".repeat(32),
      "--consent-proof", "c".repeat(43),
      "--idempotency-key", "bounded-execute-key",
      "unexpected-positional-value",
    ])).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Unknown bundled skill execute argument",
    });
  });

  it("rejects duplicate execute boolean flags", async () => {
    await expect(runSkillRuntimeCommand([
      "execute",
      "--preview-intent-token", "p".repeat(32),
      "--consent-proof", "c".repeat(43),
      "--idempotency-key", "bounded-execute-key",
      "--wait-for-mfa",
      "--wait-for-mfa",
    ])).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Duplicate bundled skill execute argument",
      details: { field: "--wait-for-mfa" },
    });
  });

  it("rejects conflicting standalone MFA wait flags", async () => {
    await expect(runSkillRuntimeCommand([
      "execute",
      "--preview-intent-token", "p".repeat(32),
      "--consent-proof", "c".repeat(43),
      "--wait-for-mfa",
      "--no-wait-for-mfa",
    ])).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Conflicting bundled skill execute arguments",
      details: { field: "waitForMfa" },
    });
  });

  it("does not echo an unknown refine argument in public error details", async () => {
    const untrustedArgument = "--credential-shaped-private-input";
    let caught: unknown;
    try {
      await runSkillRuntimeRefine([untrustedArgument, "sensitive-value"]);
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Unknown bundled skill refine argument",
      details: { argumentIndex: 0 },
    });
    expect(JSON.stringify(caught)).not.toContain(untrustedArgument);
    expect(JSON.stringify(caught)).not.toContain("sensitive-value");
  });

  it("builds a direct Preview and retains quote handles only in encrypted local state", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const directory = temporaryDirectory();
    const sessionStore = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const progress: Array<Record<string, unknown>> = [];
    const calls = { execute: 0, address: 0 };
    let previewRuntimeEnv: NodeJS.ProcessEnv | undefined;

    const response = await runSkillRuntimePreview([
      "--sweep-mode",
      "single-destination",
      "--source-chains",
      "8453",
      "--destination-chain",
      "8453",
      "--destination-symbol",
      "ETH",
      "--min-dust-usd",
      "0.05",
      "--max-per-token-usd",
      "25",
      "--max-fee-per-operation-usd",
      "0.1",
      "--max-slippage",
      "5",
      "--min-net-usd",
      "0",
      "--progress-jsonl",
    ], {
      env,
      nowUnixSeconds: 1_000,
      agentWallet: mockAgentWallet(calls),
      scanner: new StaticDemoScanner(),
      tokenRegistry: loadTokenRegistryWithMetadata(join(process.cwd(), "config", "token-registry.json")),
      sessionStore,
      onProgress: (event) => progress.push(event as unknown as Record<string, unknown>),
      runPipeline: async (input) => {
        previewRuntimeEnv = input.env;
        return runSweepPipeline(input);
      },
    });

    const serialized = JSON.stringify(response);
    expect(serialized).not.toContain("private-runtime-quote-handle");
    expect(serialized).not.toContain("quoteId");
    expect(serialized).not.toContain("previewHash");
    expect(serialized).not.toContain("tokenRegistryHash");
    expect(serialized).not.toContain("0xee6168555e90c11d3db3033cfe31b8ed76b88354");
    expect(serialized).not.toMatch(/\.env|SWEEP_DUST_/u);
    expect(response["runtime"]).toEqual(expect.objectContaining({
      kind: "skill-bundled",
      transport: "direct",
      serverRequired: false,
      selectedPreviewValueUsd: {
        mode: "derived-preview",
        valueUsd: "1.25",
      },
      nativeGasReserveUsd: {
        mode: "auto",
        maxOperationsOnOneSourceChain: 1,
        feeCapPerOperationUsd: "0.1",
        safetyBufferPercent: "0",
        floorUsd: "0.10",
        valueUsd: "0.1",
      },
    }));
    const summary = response["summary"] as {
      caps: { selectedPreviewValueUsd: string };
      executionGroupCount: number;
      batchReadyGroupCount?: number;
    };
    expect(summary.caps.selectedPreviewValueUsd).toBe("1.25");
    expect(summary.executionGroupCount).toBe(1);
    expect(summary).not.toHaveProperty("batchCandidateGroupCount");
    expect(summary).not.toHaveProperty("currentExecutionMode");
    expect(summary.batchReadyGroupCount).toBeUndefined();

    const previewIntent = response["previewIntent"] as { token?: string; expiresAtUnixSeconds: number };
    expect(previewIntent).toMatchObject({
      expiresAtUnixSeconds: 1_300,
      binding: "local-encrypted-preview-session",
    });
    expect(previewIntent).not.toHaveProperty("token");
    expect(serialized).not.toMatch(/preview_[A-Za-z0-9_-]{43}/u);
    const retainedPreviewToken = sessionStore.singlePendingConsentToken(1_001);
    expect(retainedPreviewToken).toMatch(/^preview_[A-Za-z0-9_-]{43}$/u);
    const retained = sessionStore.read(retainedPreviewToken, 1_001);
    expect(retained.publicPreviewIntentToken).toBe(retainedPreviewToken);
    expect(retained.previewIntent.token).not.toBe(retainedPreviewToken);
    expect(retained.previewIntent.token).toContain(".");
    expect(serialized).not.toContain(retained.previewIntent.token);
    const assets = response["assets"] as {
      totalCount: number;
      defaultSelectedCount: number;
      groups: Array<{ chainId: number; assets: Array<{
        selectionId: string;
        symbol: string;
        tokenFingerprint: string;
        selected: boolean;
        status: string;
        route?: { operation: string; sourceChainId: number; destinationChainId: number; provider: string };
        expectedReceive?: { symbol: string; amount: string };
        minimumReceive?: { symbol: string; amount: string };
        estimatedFeeUsd?: string;
      }> }>;
    };
    expect(assets.totalCount).toBeGreaterThan(0);
    const executableAsset = assets.groups.flatMap((group) => group.assets)
      .find((asset) => asset.status === "executable");
    expect(executableAsset).toMatchObject({
      selectionId: expect.stringMatching(/^asset_[A-Za-z0-9_-]{24}$/u),
      tokenFingerprint: expect.stringMatching(/^[0-9a-f]{16}$/u),
      selected: true,
      route: {
        operation: "swap",
        sourceChainId: 8453,
        destinationChainId: 8453,
        provider: "metamask-agent-wallet",
      },
      expectedReceive: { symbol: "ETH", amount: "0.0005" },
      minimumReceive: { symbol: "ETH", amount: "0.0004975" },
      estimatedFeeUsd: "0.01",
    });
    const blockedAsset = assets.groups.flatMap((group) => group.assets)
      .find((asset) => asset.status === "blocked");
    expect(blockedAsset).toEqual(expect.objectContaining({ selected: false }));
    expect(assets.defaultSelectedCount).toBe(1);
    expect(response).not.toHaveProperty("executionGroups");
    expect((response["advanced"] as Record<string, unknown>)["executionGroups"]).toEqual([
      expect.objectContaining({
        sourceChainId: 8453,
        destinationChainId: 8453,
        currentExecutionMode: "sequential",
      }),
    ]);
    expect(retained.assetSelection?.map((asset) => asset.selectionId)).toContain(executableAsset?.selectionId);
    expect(retained.autoMaxTotalSweepUsd).toBe(true);
    expect(retained.autoNativeGasReserveUsd).toBe(true);
    expect(retained.settings.nativeGasReserveUsd).toBe("0.1");
    expect(serialized).not.toContain(retained.assetSelection?.[0]?.token);
    expect(retained.plan.steps[0]?.quote.agentWalletQuoteId).toBe("private-runtime-quote-handle");
    expect(retained.consent).toEqual(response["consent"]);
    expect(retained.expiresAtUnixSeconds).toBe(1_300);
    expect(progress[0]).toEqual(expect.objectContaining({ stage: "inventory", completedSourceChainCount: 0 }));
    expect(progress.at(-1)).toEqual(expect.objectContaining({ stage: "complete" }));
    expect(JSON.stringify(progress)).not.toMatch(/quote|address|token|calldata/iu);
    expect(calls.address).toBe(1);
    expect(calls.execute).toBe(0);
    expect(previewRuntimeEnv).toMatchObject({
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
      MM_HOME: join(process.cwd(), ".mm-home-byok"),
    });
    expect(previewRuntimeEnv).not.toHaveProperty("MM_PASSWORD");
    expect(previewRuntimeEnv).not.toHaveProperty("SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT");
    expect(env).not.toHaveProperty("SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE");
    expect(env).not.toHaveProperty("MM_HOME");

    const executableSelectionId = executableAsset?.selectionId;
    expect(executableSelectionId).toBeDefined();
    const refined = await runSkillRuntimeRefine([
      "--include-selection-ids", executableSelectionId!,
    ], {
      env,
      nowUnixSeconds: 1_002,
      agentWallet: mockAgentWallet(calls),
      scanner: new StaticDemoScanner(),
      tokenRegistry: loadTokenRegistryWithMetadata(join(process.cwd(), "config", "token-registry.json")),
      sessionStore,
    });
    expect(refined).toMatchObject({
      refinement: { selectionMode: "include", changedAssetCount: 1, oldPreviewInvalidated: true },
      runtime: { previewMode: "quote" },
    });
    expect(JSON.stringify(refined)).not.toContain(retainedPreviewToken);
  });

  it("keeps all 65 retained assets by default and excludes only one visible asset", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
      SWEEP_DUST_IGNORE_TOKENS: "8453:0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    };
    const balances: DustBalance[] = Array.from({ length: 65 }, (_, index) => ({
      chainId: 8453,
      token: `0x${(index + 1).toString(16).padStart(40, "0")}` as `0x${string}`,
      symbol: index < 2 ? "DUST" : `DUST${index + 1}`,
      decimals: 18,
      balanceRaw: 1_000_000_000_000_000_000n,
      humanAmount: "1",
      usdValue: "0.01",
      isDust: true,
    }));
    const scanner: BalanceScanner = {
      scan: async () => balances,
      scanNativeBalances: async () => [],
    };
    const baseRegistry = signedRegistry();
    const executableTemplate = baseRegistry.tokens.find((token) =>
      token.chainId === 8453 && token.executableByDefault
    );
    expect(executableTemplate).toBeDefined();
    const tokenRegistry = {
      ...baseRegistry,
      tokens: balances.map((balance) => ({
        ...executableTemplate!,
        token: balance.token,
        symbol: balance.symbol,
      })),
    };
    const calls = { execute: 0, quote: 0 };
    const baseAgentWallet = mockAgentWallet(calls);
    let quoteSequence = 0;
    const agentWallet: AgentWalletLiveGateway = {
      ...baseAgentWallet,
      quoteSwap: async (input) => ({
        ...await baseAgentWallet.quoteSwap(input),
        quoteId: `private-runtime-quote-handle-${++quoteSequence}`,
      }),
    };
    const runPipeline = async (input: Parameters<typeof runSweepPipeline>[0]) => {
      const result = await runSweepPipeline(input);
      if (input.mode === "dry-run") {
        return result;
      }
      const steps: SweepPlan["steps"] = result.balances.map((balance, index) => ({
        type: "swap" as const,
        chainId: balance.chainId,
        fromSymbol: balance.symbol,
        toSymbol: "ETH",
        amountHuman: balance.humanAmount,
        balance,
        quote: {
          provider: "metamask-agent-wallet" as const,
          chainId: balance.chainId,
          sellToken: balance.token,
          sellSymbol: balance.symbol,
          buyToken: "native",
          buySymbol: "ETH",
          sellAmountRaw: balance.balanceRaw,
          sellAmountHuman: balance.humanAmount,
          slippagePercent: "5",
          valueRaw: 500_000_000_000_000n,
          minBuyAmountRaw: 497_500_000_000_000n,
          estimatedFeesUsd: "0.01",
          estimatedGasRaw: 21_000n,
          expiresAtUnixSeconds: 1_300,
          agentWalletQuoteId: `private-runtime-quote-handle-${index + 1}`,
          raw: "",
        },
      }));
      return {
        ...result,
        plan: { ...result.plan, steps, skipped: [], expectedNetProfitUsd: "0" },
      };
    };
    const dependencies = {
      env,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
      runPipeline,
    };

    const response = await runSkillRuntimeCommand(["inventory",
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--min-dust-usd", "0",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--min-net-usd", "0",
      "--native-gas-reserve-usd", "0",
      "--allow-uneconomic-swaps", "true",
    ], dependencies);

    const assets = response["assets"] as {
      totalCount: number;
      displayedCount: number;
      hiddenCount: number;
      truncated: boolean;
      groups: Array<{ assets: unknown[] }>;
    };
    expect(assets.totalCount).toBe(65);
    expect(assets.displayedCount).toBe(65);
    expect(assets.hiddenCount).toBe(0);
    expect(assets.truncated).toBe(false);
    const publicAssets = assets.groups.flatMap((group) => group.assets) as Array<{
      selectionId?: string;
      symbol?: string;
      tokenFingerprint?: string;
      selected?: boolean;
    }>;
    expect(publicAssets).toHaveLength(65);
    expect(publicAssets.every((asset) => asset.selected === true)).toBe(true);
    expect((response["assets"] as { defaultSelectedCount: number }).defaultSelectedCount).toBe(65);
    const publicSelectionIds = publicAssets.map((asset) => asset.selectionId);
    expect(new Set(publicSelectionIds).size).toBe(65);
    expect(publicSelectionIds).toEqual(
      expect.arrayContaining([expect.stringMatching(/^asset_[A-Za-z0-9_-]{24}$/u)]),
    );
    const duplicateSymbolAssets = publicAssets.filter((asset) => asset.symbol === "DUST");
    expect(duplicateSymbolAssets).toHaveLength(2);
    expect(new Set(duplicateSymbolAssets.map((asset) => asset.tokenFingerprint)).size).toBe(2);
    expect(publicAssets.every((asset) => /^[0-9a-f]{16}$/u.test(asset.tokenFingerprint ?? ""))).toBe(true);
    const serialized = JSON.stringify(response);
    expect(serialized.length).toBeLessThan(128_000);
    expect(serialized).not.toContain("0x0000000000000000000000000000000000000001");
    expect(serialized).not.toContain("0x0000000000000000000000000000000000000041");
    expect(serialized).not.toContain("0x0000000000000000000000000000000000000040");
    expect(serialized).toContain("tokenFingerprint");
    expect(serialized).not.toContain("tokenAddress");
    for (const container of [response["summary"], response["consent"]]) {
      expect(container).not.toHaveProperty("assets");
      expect(container).not.toHaveProperty("assetPreview");
      expect(container).not.toHaveProperty("groups");
      expect(container).not.toHaveProperty("displayedCount");
      expect(container).not.toHaveProperty("hiddenCount");
      expect(container).not.toHaveProperty("truncated");
      expect(JSON.stringify(container)).not.toContain("asset_");
    }
    const previewIntentToken = sessionStore.singleRefinementToken(1_001);
    expect(sessionStore.read(previewIntentToken, 1_001).assetSelection).toHaveLength(65);

    const keepAll = await runSkillRuntimeRefine([
      "--preview-intent-token", previewIntentToken,
    ], { ...dependencies, nowUnixSeconds: 1_001 });
    const keepAllPublicAssets = (keepAll["assets"] as {
      groups: Array<{ assets: Array<{ status: string; reasonCode?: string }> }>;
    }).groups.flatMap((group) => group.assets);
    expect([...new Set(keepAllPublicAssets.map((asset) => `${asset.status}:${asset.reasonCode ?? "none"}`))])
      .toEqual(["executable:none"]);
    expect(keepAll).toMatchObject({
      refinement: { selectionMode: "exclude", changedAssetCount: 0 },
      assets: { totalCount: 65, defaultSelectedCount: 65 },
    });
    expect(calls.quote).toBe(65);

    const excludedSelectionId = (keepAll["assets"] as {
      groups: Array<{ assets: Array<{ selectionId: string }> }>;
    }).groups[0]!.assets[0]!.selectionId;
    const excludeOne = await runSkillRuntimeRefine([
      "--exclude-selection-ids", excludedSelectionId,
    ], { ...dependencies, nowUnixSeconds: 1_002 });
    expect(excludeOne).toMatchObject({
      refinement: { selectionMode: "exclude", changedAssetCount: 1 },
      assets: { totalCount: 64, defaultSelectedCount: 64 },
    });
    expect(calls.quote).toBe(129);
    expect(JSON.stringify(excludeOne)).not.toContain("0x0000000000000000000000000000000000000041");
  });

  it("shows source-native consolidation and its shared destination in the public Preview", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const balances: DustBalance[] = [
      {
        chainId: 1,
        token: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
        symbol: "USDC",
        decimals: 6,
        balanceRaw: 1_000_000n,
        humanAmount: "1",
        usdValue: "1",
        isDust: true,
      },
      {
        chainId: 1,
        token: "0xdac17f958d2ee523a2206206994597c13d831ec7",
        symbol: "USDT",
        decimals: 6,
        balanceRaw: 2_000_000n,
        humanAmount: "2",
        usdValue: "2",
        isDust: true,
      },
    ];
    const nativeBalances: NativeBalance[] = [{
      chainId: 1,
      symbol: "ETH",
      amount: "0.01",
      amountRaw: "10000000000000000",
      usdValue: "20",
      assetId: "eip155:1/slip44:60",
    }];
    const scanner: BalanceScanner = {
      scan: async () => balances,
      scanNativeBalances: async () => nativeBalances,
    };
    const agentWallet = mockAgentWallet();
    let quoteSequence = 0;
    agentWallet.quoteSwap = async (input: QuoteSwapInput): Promise<AgentWalletQuote> => {
      quoteSequence += 1;
      const localSwap = input.fromChainId === input.toChainId;
      const nativeBridge = input.fromSymbol === "ETH" && !localSwap;
      const outputRaw = nativeBridge ? "3000" : input.fromSymbol === "USDT" ? "2000" : "1000";
      const estimatedFeesUsd = localSwap || nativeBridge ? "0.01" : "0.10";
      return {
        quoteId: `private-consolidation-${quoteSequence}`,
        fromSymbol: input.fromSymbol,
        toSymbol: input.toSymbol,
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
        amount: input.amount,
        slippagePercent: input.slippagePercent,
        destAssetAmountRaw: outputRaw,
        minDestAssetAmountRaw: outputRaw,
        estimatedFeesUsd,
        raw: `destAssetAmount: ${outputRaw}\nminDestAssetAmount: ${outputRaw}\nusd: "${estimatedFeesUsd}"\n`,
      };
    };
    const loadedRegistry = loadTokenRegistryWithMetadata(join(process.cwd(), "config", "token-registry.json"));
    const testRegistry = {
      ...loadedRegistry,
      tokens: loadedRegistry.tokens.map((token) => token.chainId === 1 && ["USDC", "USDT"].includes(token.symbol)
        ? {
          ...token,
          riskLevel: "safe" as const,
          riskReasons: ["Governed Skill UX fixture"],
          executableByDefault: true,
        }
        : token),
    };

    const response = await runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", "1",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--min-dust-usd", "0.05",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.5",
      "--max-slippage", "5",
      "--native-gas-reserve-usd", "0.1",
      "--min-net-usd", "0",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner,
      tokenRegistry: testRegistry,
      sessionStore,
    });

    const assets = response["assets"] as {
      groups: Array<{ assets: Array<{
        assetType: string;
        route?: {
          operation: string;
          strategy: string;
          sourceChainId: number;
          destinationChainId: number;
          finalDestinationChainId?: number;
        };
        expectedReceive?: { stage: string };
        minimumReceive?: { stage: string };
      }> }>;
    };
    const tokenRows = assets.groups.flatMap((group) => group.assets)
      .filter((asset) => asset.assetType === "erc20");
    expect(tokenRows).toHaveLength(2);
    expect(tokenRows).toEqual([
      expect.objectContaining({
        status: "executable",
        route: expect.objectContaining({
          operation: "swap",
          strategy: "source_native_consolidation",
          sourceChainId: 1,
          destinationChainId: 1,
          finalDestinationChainId: 8453,
        }),
        expectedReceive: expect.objectContaining({ stage: "source_chain_before_shared_bridge" }),
        minimumReceive: expect.objectContaining({ stage: "source_chain_before_shared_bridge" }),
      }),
      expect.objectContaining({
        status: "executable",
        route: expect.objectContaining({
          operation: "swap",
          strategy: "source_native_consolidation",
          sourceChainId: 1,
          destinationChainId: 1,
          finalDestinationChainId: 8453,
        }),
        expectedReceive: expect.objectContaining({ stage: "source_chain_before_shared_bridge" }),
        minimumReceive: expect.objectContaining({ stage: "source_chain_before_shared_bridge" }),
      }),
    ]);
    expect(response).not.toHaveProperty("executionGroups");
    expect((response["advanced"] as Record<string, unknown>)["executionGroups"]).toEqual([
      expect.objectContaining({
        sourceChainId: 1,
        destinationChainId: 8453,
        stepCount: 3,
        batchCandidateStepCount: 2,
        batchStatus: "ready_when_supported",
        currentExecutionMode: "sequential",
      }),
    ]);
    expect(JSON.stringify(response)).not.toContain("private-consolidation-");
  });

  it("uses inventory before quotes and requires refinement before execute", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const calls = { execute: 0, quote: 0 };
    const baseScanner = new StaticDemoScanner();
    let inventoryScanCalls = 0;
    const scanner: BalanceScanner = {
      scan: (...args) => baseScanner.scan(...args),
      scanNativeBalances: (...args) => baseScanner.scanNativeBalances(...args),
      scanInventory: async (account, chainIds, nativeChainIds, maxDustUsdPerToken) => {
        inventoryScanCalls += 1;
        return {
          balances: await baseScanner.scan(account, chainIds, maxDustUsdPerToken),
          nativeBalances: await baseScanner.scanNativeBalances(account, nativeChainIds),
        };
      },
    };
    const dependencies = {
      env,
      nowUnixSeconds: 1_000,
      agentWallet: mockAgentWallet(calls),
      scanner,
      tokenRegistry: signedRegistry(),
      sessionStore,
      jobStore: new InMemorySweepJobStore(() => 1_000),
      statusStore: new InMemoryStatusStore(),
    };
    const response = await runSkillRuntimeCommand([
      "inventory",
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--min-net-usd", "0",
    ], dependencies);

    expect(response).toMatchObject({
      inventory: {
        executionAllowed: false,
        quoteMode: "not_requested",
      },
      runtime: { previewMode: "inventory" },
    });
    expect(calls.quote).toBe(0);
    const previewIntentToken = pendingPreviewToken(sessionStore, 1_001, "inventory");
    const inventorySession = sessionStore.read(previewIntentToken, 1_001);
    expect(inventorySession.previewMode).toBe("inventory");
    expect(inventorySession.plan.steps).toHaveLength(0);
    expect(inventorySession.inventorySnapshot?.balances.length).toBeGreaterThan(0);
    expect(inventoryScanCalls).toBe(1);

    await expect(runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", "c".repeat(43),
    ], dependencies)).rejects.toMatchObject({ code: "PREVIEW_INTENT_INVALID" });
    expect(sessionStore.read(previewIntentToken, 1_001).previewMode).toBe("inventory");

    const selectedId = (response["assets"] as {
      groups: Array<{ assets: Array<{ selectionId: string }> }>;
    }).groups[0]!.assets[0]!.selectionId;
    const refined = await runSkillRuntimeCommand([
      "refine",
      "--include-selection-ids", selectedId,
    ], dependencies);

    expect(refined).toMatchObject({
      refinement: { selectionMode: "include", changedAssetCount: 1 },
      runtime: { previewMode: "quote" },
    });
    expect(refined["refinement"]).not.toHaveProperty("previousPreviewHash");
    expect(JSON.stringify(refined)).not.toContain(previewIntentToken);
    await expect(runSkillRuntimeConsent([
      "--preview-intent-token", previewIntentToken,
      "--confirm", "EXECUTE_REAL_SWAPS",
    ], {
      env,
      nowUnixSeconds: 1_002,
      tokenRegistry: signedRegistry(),
      sessionStore,
    })).rejects.toMatchObject({ code: "PREVIEW_INTENT_REPLAYED" });
    expect(calls.quote).toBeGreaterThan(0);
    expect(inventoryScanCalls).toBe(1);
  });

  it("rejects inventory refinement after the active wallet changes without requesting a quote", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const calls = { execute: 0, quote: 0 };
    let activeAccount = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as `0x${string}`;
    const agentWallet = mockAgentWallet(calls);
    agentWallet.walletAddress = async () => activeAccount;
    const dependencies = {
      env,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner: new StaticDemoScanner(),
      tokenRegistry: signedRegistry(),
      sessionStore,
    };
    const inventory = await runSkillRuntimeCommand(["inventory",
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--min-net-usd", "0",
    ], dependencies);
    const previewIntentToken = pendingPreviewToken(sessionStore, 1_001, "inventory");
    const selectedId = (inventory["assets"] as {
      groups: Array<{ assets: Array<{ selectionId: string }> }>;
    }).groups[0]!.assets[0]!.selectionId;

    activeAccount = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    await expect(runSkillRuntimeRefine([
      "--preview-intent-token", previewIntentToken,
      "--include-selection-ids", selectedId,
    ], dependencies)).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: { check: "inventory_snapshot_scope" },
    });

    expect(calls.quote).toBe(0);
    expect(sessionStore.read(previewIntentToken, 1_001).previewMode).toBe("inventory");
  });

  it("requires an explicit Preview handle for refinement when local sessions are ambiguous", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const calls = { execute: 0, quote: 0 };
    const dependencies = {
      env,
      nowUnixSeconds: 1_000,
      agentWallet: mockAgentWallet(calls),
      scanner: new StaticDemoScanner(),
      tokenRegistry: signedRegistry(),
      sessionStore,
    };
    const first = await runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--min-net-usd", "0",
    ], dependencies);
    await runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--min-net-usd", "0",
    ], {
      ...dependencies,
      nowUnixSeconds: 1_001,
    });
    const selectedId = (first["assets"] as {
      groups: Array<{ assets: Array<{ selectionId: string }> }>;
    }).groups[0]!.assets[0]!.selectionId;

    await expect(runSkillRuntimeRefine([
      "--include-selection-ids", selectedId,
    ], {
      ...dependencies,
      nowUnixSeconds: 1_002,
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: { matchingSessionCount: 2 },
    });
  });

  it("honors cancellation before automatic inventory derivation", async () => {
    const controller = new AbortController();
    controller.abort();
    let scanCalls = 0;

    await expect(runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--min-net-usd", "0",
    ], {
      abortSignal: controller.signal,
      scanner: {
        scan: async () => {
          scanCalls += 1;
          return [];
        },
      },
    })).rejects.toMatchObject({ details: { stage: "preview_cancelled" } });
    expect(scanCalls).toBe(0);
  });

  it("uses one request-scoped combined inventory read before Preview planning", async () => {
    const baseScanner = new StaticDemoScanner();
    const calls = { combined: 0, token: 0, native: 0 };
    const scanner: BalanceScanner = {
      scan: async (...args) => {
        calls.token += 1;
        return baseScanner.scan(...args);
      },
      scanNativeBalances: async (...args) => {
        calls.native += 1;
        return baseScanner.scanNativeBalances(...args);
      },
      scanInventory: async (account, chainIds, nativeChainIds, maxDustUsdPerToken) => {
        calls.combined += 1;
        return {
          balances: await baseScanner.scan(account, chainIds, maxDustUsdPerToken),
          nativeBalances: await baseScanner.scanNativeBalances(account, nativeChainIds),
        };
      },
    };

    await runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--min-net-usd", "0",
    ], {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      nowUnixSeconds: 1_000,
      agentWallet: mockAgentWallet(),
      scanner,
      tokenRegistry: signedRegistry(),
      sessionStore: new LocalPreviewSessionStore({
        directory: temporaryDirectory(),
        encryptionKey: "test-skill-runtime-preview-encryption-key",
        runtimeBindingHash,
      }),
    });

    expect(calls).toEqual({ combined: 1, token: 0, native: 0 });
  });

  it("rejects an unsafe Preview quote budget before inventory or quote calls", async () => {
    await expect(runSkillRuntimePreview([], {
      env: { SWEEP_DUST_PREVIEW_QUOTE_BUDGET_MS: "9999" },
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { field: "SWEEP_DUST_PREVIEW_QUOTE_BUDGET_MS" },
    });
  });

  it("requires a separately issued one-time Preview consent proof even with the local BYOK risk acknowledgment", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const tokenRegistry = signedRegistry();
    const calls = { execute: 0 };
    const agentWallet = mockAgentWallet(calls);
    const scanner = new StaticDemoScanner();
    const preview = await runSkillRuntimePreview(executePreviewArgs(), {
      env,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
    });
    const previewIntentToken = pendingPreviewToken(sessionStore);

    await expect(runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", "c".repeat(43),
    ], {
      env,
      nowUnixSeconds: 1_001,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
      jobStore: new InMemorySweepJobStore(() => 1_001),
      statusStore: new InMemoryStatusStore(),
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: { check: "consent_proof_missing" },
    });
    expect(calls.execute).toBe(0);
  });

  it("rejects a server wallet before consuming the retained Preview or executing a quote", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env = skillExecuteEnv({
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    });
    const tokenRegistry = signedRegistry();
    const calls = { execute: 0 };
    const agentWallet = mockAgentWallet(calls);
    const scanner = new StaticDemoScanner();
    await runSkillRuntimePreview(executePreviewArgs(), {
      env,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
    });
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const consentProof = await authorizePreview(
      previewIntentToken,
      { env, tokenRegistry, sessionStore },
      1_001,
    );
    const consume = vi.spyOn(sessionStore, "consume");
    agentWallet.initShow = async () => "walletMode: server-wallet\ntradingMode: guard\n";

    await expect(runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", consentProof,
    ], {
      env,
      nowUnixSeconds: 1_001,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
      jobStore: new InMemorySweepJobStore(() => 1_001),
      statusStore: new InMemoryStatusStore(),
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: {
        walletMode: "server-wallet",
        executionBoundary: "existing-wallet-local-bounded",
      },
    });
    expect(calls.execute).toBe(0);
    expect(consume).not.toHaveBeenCalled();
  });

  it("rejects an expected BYOK address mismatch before consuming the retained Preview or entering the pipeline", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const previewEnv = skillExecuteEnv({
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    });
    const executeEnv = {
      ...previewEnv,
      SWEEP_DUST_EXPECTED_BYOK_ADDRESS: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    };
    const tokenRegistry = signedRegistry();
    const calls = { execute: 0 };
    const agentWallet = mockAgentWallet(calls);
    const scanner = new StaticDemoScanner();
    await runSkillRuntimePreview(executePreviewArgs(), {
      env: previewEnv,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
    });
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const consentProof = await authorizePreview(
      previewIntentToken,
      { env: previewEnv, tokenRegistry, sessionStore },
      1_001,
    );
    const consume = vi.spyOn(sessionStore, "consume");
    const runPipeline = vi.fn(async () => {
      throw new Error("pipeline must not run");
    });

    await expect(runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", consentProof,
    ], {
      env: executeEnv,
      nowUnixSeconds: 1_001,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
      jobStore: new InMemorySweepJobStore(() => 1_001),
      statusStore: new InMemoryStatusStore(),
      runPipeline,
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { check: "activeByokAddress" },
    });
    expect(runPipeline).not.toHaveBeenCalled();
    expect(calls.execute).toBe(0);
    expect(consume).not.toHaveBeenCalled();
  });

  it("uses the only local Preview session for consent and execute without exposing a Preview token argument", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env = skillExecuteEnv({
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    });
    const tokenRegistry = signedRegistry();
    const calls = { execute: 0 };
    const agentWallet = mockAgentWallet(calls);
    const scanner = new StaticDemoScanner();
    const jobStore = new InMemorySweepJobStore(() => 1_002);
    const statusStore = new InMemoryStatusStore();
    let competingLeaseBlocked = false;
    await runSkillRuntimePreview(executePreviewArgs(), {
      env,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
    });

    const consent = await runSkillRuntimeConsent([
      "--confirm", "EXECUTE_REAL_SWAPS",
    ], {
      env,
      nowUnixSeconds: 1_001,
      tokenRegistry,
      sessionStore,
    });
    const consentProof = consent["consentProof"] as string;
    const execution = await runSkillRuntimeExecute([
      "--consent-proof", consentProof,
      "--idempotency-key", "implicit-session-runtime-test",
    ], {
      env,
      nowUnixSeconds: 1_002,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
      jobStore,
      statusStore,
      runPipeline: async (input) => {
        const activeJob = jobStore.findActive();
        expect(activeJob).toBeDefined();
        competingLeaseBlocked = jobStore.acquireExecutionLease?.({
          sweepId: activeJob!.sweepId,
          ownerToken: "z".repeat(43),
          nowUnixSeconds: 1_003,
          ttlSeconds: 30,
        }) === false;
        return runSweepPipeline(input);
      },
    });

    expect(consentProof).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(consent).not.toHaveProperty("previewIntent");
    const publicConsentJson = JSON.stringify(consent);
    expect(publicConsentJson).not.toContain("preview_");
    expect(publicConsentJson).not.toContain("previewHash");
    expect(publicConsentJson).not.toContain("tokenRegistryHash");
    expect(publicConsentJson).not.toContain("SWEEP_DUST_");
    expect(publicConsentJson).not.toContain("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(execution["result"]).toEqual(expect.objectContaining({ status: "completed" }));
    const publicExecutionJson = JSON.stringify(execution);
    expect(publicExecutionJson).not.toContain(consentProof);
    expect(publicExecutionJson).not.toContain("preview_");
    expect(publicExecutionJson).not.toContain("previewHash");
    expect(publicExecutionJson).not.toContain("tokenRegistryHash");
    expect(publicExecutionJson).not.toContain("SWEEP_DUST_");
    expect(publicExecutionJson).not.toContain("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(calls.execute).toBe(1);
    expect(competingLeaseBlocked).toBe(true);
  });

  it("does not choose a Preview session implicitly when multiple active sessions match", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = skillExecuteEnv({
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    });
    const tokenRegistry = signedRegistry();
    const calls = { execute: 0 };
    const agentWallet = mockAgentWallet(calls);
    const scanner = new StaticDemoScanner();
    const dependencies = { env, agentWallet, scanner, tokenRegistry, sessionStore };
    await runSkillRuntimePreview(executePreviewArgs(), {
      ...dependencies,
      nowUnixSeconds: 1_000,
    });
    await runSkillRuntimePreview(executePreviewArgs(), {
      ...dependencies,
      nowUnixSeconds: 1_001,
    });

    await expect(runSkillRuntimeConsent([
      "--confirm", "EXECUTE_REAL_SWAPS",
    ], {
      env,
      nowUnixSeconds: 1_002,
      tokenRegistry,
      sessionStore,
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: { matchingSessionCount: 2 },
    });
    expect(calls.execute).toBe(0);
  });

  it("binds consent proof to one Preview and rejects reissue or cross-Preview use", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const tokenRegistry = signedRegistry();
    const calls = { execute: 0 };
    const agentWallet = mockAgentWallet(calls);
    const scanner = new StaticDemoScanner();
    const dependencies = { env, agentWallet, scanner, tokenRegistry, sessionStore };
    await runSkillRuntimePreview(executePreviewArgs(), {
      ...dependencies,
      nowUnixSeconds: 1_000,
    });
    const firstToken = pendingPreviewToken(sessionStore);
    const firstProof = await authorizePreview(firstToken, { env, tokenRegistry, sessionStore }, 1_001);
    await runSkillRuntimePreview(executePreviewArgs(), {
      ...dependencies,
      nowUnixSeconds: 1_000,
    });
    const secondToken = pendingPreviewToken(sessionStore);
    const secondProof = await authorizePreview(secondToken, { env, tokenRegistry, sessionStore }, 1_001);

    await expect(authorizePreview(firstToken, { env, tokenRegistry, sessionStore }, 1_002))
      .rejects.toMatchObject({ code: "PREVIEW_INTENT_REPLAYED" });
    await expect(runSkillRuntimeExecute([
      "--preview-intent-token", secondToken,
      "--consent-proof", firstProof,
    ], {
      ...dependencies,
      nowUnixSeconds: 1_002,
      jobStore: new InMemorySweepJobStore(() => 1_002),
      statusStore: new InMemoryStatusStore(),
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: { check: "consent_proof_invalid" },
    });
    expect(secondProof).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(firstProof).not.toBe(secondProof);
    expect(calls.execute).toBe(0);
  });

  it("expires consent proof before the longer Preview session", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const tokenRegistry = signedRegistry();
    const calls = { execute: 0 };
    const agentWallet = mockAgentWallet(calls);
    const scanner = new StaticDemoScanner();
    const preview = await runSkillRuntimePreview(executePreviewArgs(), {
      env,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
    });
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const consentProof = await authorizePreview(
      previewIntentToken,
      { env, tokenRegistry, sessionStore },
      1_000,
    );

    await expect(runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", consentProof,
    ], {
      env,
      nowUnixSeconds: 1_300,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
      jobStore: new InMemorySweepJobStore(() => 1_300),
      statusStore: new InMemoryStatusStore(),
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_EXPIRED",
      details: { check: "consent_proof_expired" },
    });
    expect(calls.execute).toBe(0);
  });

  it("executes an exact retained Preview once and returns the existing job on idempotent retry", async () => {
    const directory = temporaryDirectory();
    const sessionStore = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env = skillExecuteEnv({
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    });
    const tokenRegistry = signedRegistry();
    const calls = { execute: 0 };
    const agentWallet = mockAgentWallet(calls);
    const scanner = new StaticDemoScanner();
    const jobStore = new InMemorySweepJobStore(() => 1_001);
    const statusStore = new InMemoryStatusStore();
    const preview = await runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--min-net-usd", "0",
    ], {
      env,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
    });
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const consentProof = await authorizePreview(
      previewIntentToken,
      { env, tokenRegistry, sessionStore },
      1_001,
    );
    const executeArgs = [
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", consentProof,
      "--idempotency-key", "runtime-test-0001",
    ];

    const execution = await runSkillRuntimeExecute(executeArgs, {
      env,
      nowUnixSeconds: 1_001,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
      jobStore,
      statusStore,
    });
    const duplicate = await runSkillRuntimeExecute(executeArgs, {
      env,
      nowUnixSeconds: 1_002,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
      jobStore,
      statusStore,
    });

    expect(execution["result"]).toEqual(expect.objectContaining({ status: "completed" }));
    expect(execution["job"]).toEqual(expect.objectContaining({
      status: "completed",
      chainExecutionTotalCount: 1,
      chainExecutionCompletedCount: 1,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 0,
    }));
    expect(execution["completion"]).toEqual(expect.objectContaining({ pendingIsSuccess: false }));
    expect(duplicate["duplicate"]).toBe(true);
    expect(calls.execute).toBe(1);
    expect(JSON.stringify(execution)).not.toContain("private-runtime-quote-handle");
    const duplicateJson = JSON.stringify(duplicate);
    expect(duplicateJson).not.toContain("runtime-test-0001");
    expect(duplicateJson).not.toContain(previewIntentToken);
    expect(duplicateJson).not.toContain(consentProof);
    expect(duplicateJson).not.toContain("private-runtime-quote-handle");
    expect(duplicateJson).not.toContain("previewIntentHash");
    expect(duplicateJson).not.toContain("tokenRegistryHash");
  });

  it("executes a two-step retained Preview after one consent and one session consume", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env = skillExecuteEnv({
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    });
    const tokenRegistry = signedRegistry();
    const calls = { execute: 0, quote: 0 };
    const agentWallet = mockAgentWallet(calls);
    const baseQuoteSwap = agentWallet.quoteSwap.bind(agentWallet);
    agentWallet.quoteSwap = async (input) => ({
      ...await baseQuoteSwap(input),
      quoteId: `private-runtime-quote-${input.fromChainId}`,
    });
    const scanner = new StaticDemoScanner();
    await runSkillRuntimePreview([
      "--sweep-mode", "per-chain-native",
      "--source-chains", "8453,10",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--native-gas-reserve-usd", "0.1",
      "--min-net-usd", "0",
    ], {
      env,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
    });
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const authorizeConsent = vi.spyOn(sessionStore, "authorizeConsent");
    const consentProof = await authorizePreview(
      previewIntentToken,
      { env, tokenRegistry, sessionStore },
      1_001,
    );
    const consume = vi.spyOn(sessionStore, "consume");

    const execution = await runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", consentProof,
    ], {
      env,
      nowUnixSeconds: 1_001,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
      jobStore: new InMemorySweepJobStore(() => 1_001),
      statusStore: new InMemoryStatusStore(),
    });

    expect(execution["result"]).toEqual(expect.objectContaining({ status: "completed" }));
    expect(calls.quote).toBe(2);
    expect(calls.execute).toBe(2);
    expect(authorizeConsent).toHaveBeenCalledTimes(1);
    expect(consume).toHaveBeenCalledTimes(1);
  });

  it("requires a fresh Preview when the signed registry drifts after a terminal first step", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env = skillExecuteEnv({
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    });
    const tokenRegistry = signedRegistry();
    const calls = { execute: 0, quote: 0 };
    const agentWallet = mockAgentWallet(calls);
    const baseQuoteSwap = agentWallet.quoteSwap.bind(agentWallet);
    agentWallet.quoteSwap = async (input) => ({
      ...await baseQuoteSwap(input),
      quoteId: `private-runtime-quote-${input.fromChainId}`,
    });
    const scanner = new StaticDemoScanner();
    await runSkillRuntimePreview([
      "--sweep-mode", "per-chain-native",
      "--source-chains", "8453,10",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--native-gas-reserve-usd", "0.1",
      "--min-net-usd", "0",
    ], {
      env,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
    });
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const consentProof = await authorizePreview(
      previewIntentToken,
      { env, tokenRegistry, sessionStore },
      1_001,
    );
    let reloadCalls = 0;
    const driftedRegistry = {
      ...tokenRegistry,
      metadata: {
        ...tokenRegistry.metadata,
        sha256: "f".repeat(64),
      },
    };

    const execution = await runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", consentProof,
    ], {
      env,
      nowUnixSeconds: 1_001,
      agentWallet,
      scanner,
      tokenRegistry,
      reloadTokenRegistry: () => {
        reloadCalls += 1;
        return reloadCalls === 1 ? tokenRegistry : driftedRegistry;
      },
      sessionStore,
      jobStore: new InMemorySweepJobStore(() => 1_001),
      statusStore: new InMemoryStatusStore(),
    });

    expect(execution["result"]).toMatchObject({
      status: "partially_completed",
      executionStateUncertain: false,
      executionGroupTotalCount: 2,
      executionGroupCompletedCount: 1,
      executionGroupFailedCount: 1,
      executionGroupRemainingCount: 0,
      outcomeSummary: {
        completedAssetCount: 1,
        failedAssetCount: 1,
      },
    });
    expect(calls.execute).toBe(1);
    expect(reloadCalls).toBe(2);
    expect(JSON.stringify(execution)).not.toContain("private-runtime-quote-10");
  });

  it("waits for Guard Mode completion by default in standalone execute", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env = skillExecuteEnv({
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    });
    const agentWallet = mockAgentWallet();
    let watchCalls = 0;
    agentWallet.executeQuote = async () => ({
      pollingId: "private-polling-handle",
      status: "AWAITING_MFA",
      intent: "Controlled runtime swap",
    });
    agentWallet.watchRequest = async (pollingId) => {
      watchCalls += 1;
      return { pollingId, status: "COMPLETED", intent: "Controlled runtime swap" };
    };
    agentWallet.swapStatus = async () => "status: COMPLETED\n";
    const preview = await runSkillRuntimePreview(executePreviewArgs(), {
      env,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner: new StaticDemoScanner(),
      tokenRegistry: signedRegistry(),
      sessionStore,
    });
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const tokenRegistry = signedRegistry();
    const consentProof = await authorizePreview(
      previewIntentToken,
      { env, tokenRegistry, sessionStore },
      1_001,
    );

    const execution = await runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", consentProof,
    ], {
      env,
      nowUnixSeconds: 1_001,
      agentWallet,
      scanner: new StaticDemoScanner(),
      tokenRegistry,
      sessionStore,
      jobStore: new InMemorySweepJobStore(() => 1_001),
      statusStore: new InMemoryStatusStore(),
    });

    expect(watchCalls).toBe(1);
    expect(execution).toMatchObject({
      result: { status: "completed" },
      job: { status: "completed" },
    });
    const serialized = JSON.stringify(execution);
    expect(serialized).not.toContain("private-polling-handle");
    expect(serialized).not.toContain(previewIntentToken);
    expect(serialized).not.toContain(consentProof);
    expect(serialized).not.toContain("previewHash");
    expect(serialized).not.toContain("tokenRegistryHash");
  });

  it("returns an awaiting-MFA job without waiting when standalone execute opts out", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env = skillExecuteEnv({
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    });
    const agentWallet = mockAgentWallet();
    let watchCalls = 0;
    agentWallet.executeQuote = async () => ({
      pollingId: "private-polling-handle",
      status: "AWAITING_MFA",
      intent: "Controlled runtime swap",
    });
    agentWallet.watchRequest = async () => {
      watchCalls += 1;
      throw new Error("non-blocking execute must not wait for MFA");
    };
    const tokenRegistry = signedRegistry();
    await runSkillRuntimePreview(executePreviewArgs(), {
      env,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner: new StaticDemoScanner(),
      tokenRegistry,
      sessionStore,
    });
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const consentProof = await authorizePreview(
      previewIntentToken,
      { env, tokenRegistry, sessionStore },
      1_001,
    );

    const execution = await runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", consentProof,
      "--no-wait-for-mfa",
    ], {
      env,
      nowUnixSeconds: 1_001,
      agentWallet,
      scanner: new StaticDemoScanner(),
      tokenRegistry,
      sessionStore,
      jobStore: new InMemorySweepJobStore(() => 1_001),
      statusStore: new InMemoryStatusStore(),
    });

    expect(watchCalls).toBe(0);
    expect(execution).toMatchObject({
      result: { status: "partially_completed" },
      job: { status: "awaiting_mfa" },
      completion: { pendingIsSuccess: false },
    });
    const serialized = JSON.stringify(execution);
    expect(serialized).not.toContain("private-polling-handle");
    expect(serialized).not.toContain(previewIntentToken);
    expect(serialized).not.toContain(consentProof);
  });

  it("requires a fresh Preview and consent after quote expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const tokenRegistry = signedRegistry();
    const calls = { execute: 0, quote: 0 };
    const agentWallet = mockAgentWallet(calls);
    const scanner = new StaticDemoScanner();
    const preview = await runSkillRuntimePreview(executePreviewArgs(), {
      env,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
    });
    const previewIntent = preview["previewIntent"] as { expiresAtUnixSeconds: number };
    const previewIntentToken = pendingPreviewToken(sessionStore);
    expect(previewIntent.expiresAtUnixSeconds).toBe(1_300);
    expect(calls.quote).toBe(1);
    const consentProof = await authorizePreview(
      previewIntentToken,
      { env, tokenRegistry, sessionStore },
      1_001,
    );
    const executeArgs = [
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", consentProof,
    ];

    vi.setSystemTime(1_301_000);
    await expect(runSkillRuntimeExecute(executeArgs, {
      env,
      nowUnixSeconds: 1_301,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
      jobStore: new InMemorySweepJobStore(() => 1_301),
      statusStore: new InMemoryStatusStore(),
    })).rejects.toMatchObject({ code: "PREVIEW_INTENT_EXPIRED" });

    expect(calls.quote).toBe(1);
    expect(calls.execute).toBe(0);
  });

  it("does not request a replacement quote after the quote-backed Preview expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const tokenRegistry = signedRegistry();
    const calls = { execute: 0, quote: 0 };
    const agentWallet = mockAgentWallet(calls);
    const originalQuoteSwap = agentWallet.quoteSwap.bind(agentWallet);
    agentWallet.quoteSwap = async (input) => {
      const quote = await originalQuoteSwap(input);
      return calls.quote === 1 ? quote : {
        ...quote,
        minDestAssetAmountRaw: "1",
        raw: "destAssetAmount: 500000000000000\nminDestAssetAmount: 1\nusd: \"0.01\"\n",
      };
    };
    const scanner = new StaticDemoScanner();
    const preview = await runSkillRuntimePreview(executePreviewArgs(), {
      env,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
    });
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const consentProof = await authorizePreview(
      previewIntentToken,
      { env, tokenRegistry, sessionStore },
      1_001,
    );

    vi.setSystemTime(1_301_000);
    await expect(runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", consentProof,
    ], {
      env,
      nowUnixSeconds: 1_301,
      agentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
      jobStore: new InMemorySweepJobStore(() => 1_301),
      statusStore: new InMemoryStatusStore(),
    })).rejects.toMatchObject({ code: "PREVIEW_INTENT_EXPIRED" });
    expect(calls.quote).toBe(1);
    expect(calls.execute).toBe(0);
  });

  it("rejects consent after the bounded five-minute quote-backed Preview session expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const tokenRegistry = signedRegistry();
    const calls = { execute: 0, quote: 0 };
    const agentWallet = mockAgentWallet(calls);
    const preview = await runSkillRuntimePreview(executePreviewArgs(), {
      env,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner: new StaticDemoScanner(),
      tokenRegistry,
      sessionStore,
    });
    const previewIntentToken = pendingPreviewToken(sessionStore);

    vi.setSystemTime(1_300_000);
    await expect(runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", "c".repeat(43),
    ], {
      env,
      nowUnixSeconds: 1_300,
      agentWallet,
      scanner: new StaticDemoScanner(),
      tokenRegistry,
      sessionStore,
      jobStore: new InMemorySweepJobStore(() => 1_300),
      statusStore: new InMemoryStatusStore(),
    })).rejects.toMatchObject({ code: "PREVIEW_INTENT_EXPIRED" });
    expect(calls.quote).toBe(1);
    expect(calls.execute).toBe(0);
  });

  it("blocks a second SQLite-backed Skill execution before its Agent Wallet execute call", async () => {
    const directory = temporaryDirectory();
    const sessionStore = new LocalPreviewSessionStore({
      directory: join(directory, "sessions"),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env = skillExecuteEnv({
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    });
    const tokenRegistry = signedRegistry();
    const scanner = new StaticDemoScanner();
    const firstCalls = { execute: 0 };
    const secondCalls = { execute: 0 };
    let signalFirstExecute!: () => void;
    let releaseFirstExecute!: () => void;
    const firstExecuteStarted = new Promise<void>((resolve) => {
      signalFirstExecute = resolve;
    });
    const firstExecuteRelease = new Promise<void>((resolve) => {
      releaseFirstExecute = resolve;
    });
    const firstAgentWallet: AgentWalletLiveGateway = {
      ...mockAgentWallet(firstCalls),
      executeQuote: async () => {
        firstCalls.execute += 1;
        signalFirstExecute();
        await firstExecuteRelease;
        return { status: "COMPLETED", intent: "Controlled runtime swap" };
      },
    };
    const secondAgentWallet = mockAgentWallet(secondCalls);
    await runSkillRuntimePreview(executePreviewArgs(), {
      env,
      nowUnixSeconds: 1_000,
      agentWallet: firstAgentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
    });
    const firstToken = pendingPreviewToken(sessionStore);
    const firstConsentProof = await authorizePreview(
      firstToken,
      { env, tokenRegistry, sessionStore },
      1_001,
    );
    await runSkillRuntimePreview(executePreviewArgs(), {
      env,
      nowUnixSeconds: 1_000,
      agentWallet: secondAgentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
    });
    const secondToken = pendingPreviewToken(sessionStore);
    const sqlitePath = join(directory, "state", "state.sqlite");
    const firstJobStore = new SqliteSweepJobStore(sqlitePath, () => 1_001);
    const secondJobStore = new SqliteSweepJobStore(sqlitePath, () => 1_001);
    const secondConsentProof = await authorizePreview(
      secondToken,
      { env, tokenRegistry, sessionStore },
      1_001,
    );
    const firstExecution = runSkillRuntimeExecute([
      "--preview-intent-token", firstToken,
      "--consent-proof", firstConsentProof,
      "--idempotency-key", "parallel-runtime-test-1",
    ], {
      env,
      nowUnixSeconds: 1_001,
      agentWallet: firstAgentWallet,
      scanner,
      tokenRegistry,
      sessionStore,
      jobStore: firstJobStore,
      statusStore: new InMemoryStatusStore(),
    });

    try {
      await firstExecuteStarted;
      await expect(runSkillRuntimeExecute([
        "--preview-intent-token", secondToken,
        "--consent-proof", secondConsentProof,
        "--idempotency-key", "parallel-runtime-test-2",
      ], {
        env,
        nowUnixSeconds: 1_001,
        agentWallet: secondAgentWallet,
        scanner,
        tokenRegistry,
        sessionStore,
        jobStore: secondJobStore,
        statusStore: new InMemoryStatusStore(),
      })).rejects.toMatchObject({ code: "ACTIVE_JOB_EXISTS" });
      expect(secondCalls.execute).toBe(0);
    } finally {
      releaseFirstExecute();
      await firstExecution;
      firstJobStore.close();
      secondJobStore.close();
    }
    expect(firstCalls.execute).toBe(1);
  });

  it("marks a reserved job failed when the Preview session cannot be consumed", async () => {
    const directory = temporaryDirectory();
    const sessionStore = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env = skillExecuteEnv({
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    });
    const calls = { execute: 0 };
    const dependencies = {
      env,
      agentWallet: mockAgentWallet(calls),
      scanner: new StaticDemoScanner(),
      tokenRegistry: signedRegistry(),
      sessionStore,
      jobStore: new InMemorySweepJobStore(() => 1_001),
      statusStore: new InMemoryStatusStore(),
    };
    const preview = await runSkillRuntimePreview(executePreviewArgs(), {
      ...dependencies,
      nowUnixSeconds: 1_000,
    });
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const consentProof = await authorizePreview(
      previewIntentToken,
      {
        env: dependencies.env,
        tokenRegistry: dependencies.tokenRegistry,
        sessionStore,
      },
      1_001,
    );
    sessionStore.consume = () => {
      throw new SweepDustError("Local Preview session is unavailable", "PREVIEW_INTENT_REPLAYED");
    };

    await expect(runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", consentProof,
      "--idempotency-key", "consume-race-test",
    ], { ...dependencies, nowUnixSeconds: 1_001 })).rejects.toMatchObject({ code: "PREVIEW_INTENT_REPLAYED" });
    expect(calls.execute).toBe(0);
    expect(dependencies.jobStore.findActive()).toBeUndefined();
    expect(dependencies.jobStore.list()).toEqual([
      expect.objectContaining({ status: "failed", errors: ["execution_preflight_failed"] }),
    ]);
  });

  it("keeps a reserved job active when a submitted quote checkpoint has an unknown outcome", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env = skillExecuteEnv({
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    });
    const calls = { execute: 0 };
    const jobStore = new InMemorySweepJobStore(() => 1_001);
    const dependencies = {
      env,
      agentWallet: mockAgentWallet(calls),
      scanner: new StaticDemoScanner(),
      tokenRegistry: signedRegistry(),
      sessionStore,
      jobStore,
      statusStore: new InMemoryStatusStore(),
    };
    const preview = await runSkillRuntimePreview(executePreviewArgs(), {
      ...dependencies,
      nowUnixSeconds: 1_000,
    });
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const consentProof = await authorizePreview(
      previewIntentToken,
      {
        env: dependencies.env,
        tokenRegistry: dependencies.tokenRegistry,
        sessionStore,
      },
      1_001,
    );

    await expect(runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", consentProof,
    ], {
      ...dependencies,
      nowUnixSeconds: 1_001,
      runPipeline: async (input) => {
        input.jobStore?.update(input.sweepId ?? "missing", {
          status: "running",
          quoteIds: ["private-submitted-quote"],
        });
        throw new Error("crash after external submission");
      },
    })).rejects.toThrow("crash after external submission");

    expect(calls.execute).toBe(0);
    expect(jobStore.findActive()).toMatchObject({
      status: "running",
      quoteIds: ["private-submitted-quote"],
      errors: ["execution_preflight_failed", "submission_state_unknown"],
    });
  });

  it("blocks before Agent Wallet execute when the current raw balance drops", async () => {
    const directory = temporaryDirectory();
    const sessionStore = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env = skillExecuteEnv({
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    });
    const calls = { execute: 0 };
    const baseScanner = new StaticDemoScanner();
    let scanCount = 0;
    const scanner: BalanceScanner = {
      scan: async (account, chainIds, maxDustUsdPerToken) => {
        scanCount += 1;
        const balances = await baseScanner.scan(account, chainIds, maxDustUsdPerToken);
        return scanCount === 1
          ? balances
          : balances.map((balance) => balance.chainId === 8453 ? { ...balance, balanceRaw: 0n } : balance);
      },
      scanNativeBalances: (account, chainIds) => baseScanner.scanNativeBalances(account, chainIds),
    };
    const dependencies = {
      env,
      agentWallet: mockAgentWallet(calls),
      scanner,
      tokenRegistry: signedRegistry(),
      sessionStore,
      jobStore: new InMemorySweepJobStore(() => 1_001),
      statusStore: new InMemoryStatusStore(),
    };
    const preview = await runSkillRuntimePreview(executePreviewArgs(), {
      ...dependencies,
      nowUnixSeconds: 1_000,
    });
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const consentProof = await authorizePreview(
      previewIntentToken,
      {
        env: dependencies.env,
        tokenRegistry: dependencies.tokenRegistry,
        sessionStore,
      },
      1_001,
    );

    await expect(runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", consentProof,
      "--idempotency-key", "fresh-balance-test",
    ], { ...dependencies, nowUnixSeconds: 1_001 })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: { check: "fresh_token_balance" },
    });
    expect(calls.execute).toBe(0);
  });

  it("blocks before Agent Wallet execute when fresh safety evidence downgrades a token", async () => {
    const directory = temporaryDirectory();
    const feedPath = join(directory, "safety-feed.json");
    writeFileSync(feedPath, "[]\n", "utf8");
    const sessionStore = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env = skillExecuteEnv({
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
      SWEEP_DUST_TOKEN_SAFETY_FEED_PATH: feedPath,
    });
    const calls = { execute: 0 };
    const dependencies = {
      env,
      agentWallet: mockAgentWallet(calls),
      scanner: new StaticDemoScanner(),
      tokenRegistry: signedRegistry(),
      sessionStore,
      jobStore: new InMemorySweepJobStore(() => 1_001),
      statusStore: new InMemoryStatusStore(),
    };
    const preview = await runSkillRuntimePreview(executePreviewArgs(), {
      ...dependencies,
      nowUnixSeconds: 1_000,
    });
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const consentProof = await authorizePreview(
      previewIntentToken,
      {
        env: dependencies.env,
        tokenRegistry: dependencies.tokenRegistry,
        sessionStore,
      },
      1_001,
    );
    writeFileSync(feedPath, JSON.stringify([{
      chainId: 8453,
      token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      level: "unsellable",
      reasons: ["Fresh safety evidence reports cannot-sell execution risk"],
    }]), "utf8");

    await expect(runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", consentProof,
      "--idempotency-key", "fresh-risk-test",
    ], { ...dependencies, nowUnixSeconds: 1_001 })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: { check: "fresh_token_risk" },
    });
    expect(calls.execute).toBe(0);
  });

  it("refines by opaque selection id, invalidates the old Preview, and does not requote an excluded asset", async () => {
    const directory = temporaryDirectory();
    const sessionStore = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const calls = { execute: 0, quote: 0 };
    const dependencies = {
      env,
      nowUnixSeconds: 1_000,
      agentWallet: mockAgentWallet(calls),
      scanner: new StaticDemoScanner(),
      tokenRegistry: loadTokenRegistryWithMetadata(join(process.cwd(), "config", "token-registry.json")),
      sessionStore,
    };
    const preview = await runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--min-net-usd", "0",
    ], dependencies);
    const oldIntentToken = pendingPreviewToken(sessionStore);
    const oldAssets = preview["assets"] as {
      groups: Array<{ assets: Array<{ selectionId: string }> }>;
    };
    const oldSession = sessionStore.read(oldIntentToken, 1_001);
    const selectionId = oldAssets.groups[0]!.assets[0]!.selectionId;
    expect(calls.quote).toBe(1);

    const refined = await runSkillRuntimeRefine([
      "--preview-intent-token", oldIntentToken,
      "--exclude-selection-ids", selectionId,
    ], { ...dependencies, nowUnixSeconds: 1_001 });

    const refinedAssets = refined["assets"] as {
      totalCount: number;
      groups: Array<{ assets: Array<{ selectionId: string; assetType: string }> }>;
    };
    const refinedSummary = refined["summary"] as { caps: { selectedPreviewValueUsd: string } };
    const refinedIntentToken = pendingPreviewToken(sessionStore, 1_002);
    const refinedSession = sessionStore.read(refinedIntentToken, 1_002);
    expect(refinedIntentToken).not.toBe(oldIntentToken);
    expect(refinedAssets.groups.flatMap((group) => group.assets)).not.toContainEqual(
      expect.objectContaining({ selectionId }),
    );
    expect(refinedAssets.groups.flatMap((group) => group.assets)).toContainEqual(
      expect.objectContaining({ assetType: "native" }),
    );
    expect(refinedSummary.caps.selectedPreviewValueUsd).toBe("0");
    expect(calls.quote).toBe(1);
    expect(refinedSession.settings.ignoreTokens).toContainEqual({
      chainId: oldSession.assetSelection![0]!.chainId,
      token: oldSession.assetSelection![0]!.token,
    });
    expect(refinedSession.autoMaxTotalSweepUsd).toBe(true);
    expect(refinedSession.autoNativeGasReserveUsd).toBe(true);
    expect(JSON.stringify(refined)).not.toContain(oldSession.assetSelection![0]!.token);
    expect(() => sessionStore.read(oldIntentToken, 1_002)).toThrow(/unavailable or already consumed/u);
    await expect(runSkillRuntimeConsent([
      "--preview-intent-token", oldIntentToken,
      "--confirm", "EXECUTE_REAL_SWAPS",
    ], { ...dependencies, nowUnixSeconds: 1_002 })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_REPLAYED",
    });
  });

  it("rejects token selection refinement after consent was issued", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env = skillExecuteEnv({
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    });
    const calls = { execute: 0, quote: 0 };
    const dependencies = {
      env,
      nowUnixSeconds: 1_000,
      agentWallet: mockAgentWallet(calls),
      scanner: new StaticDemoScanner(),
      tokenRegistry: loadTokenRegistryWithMetadata(join(process.cwd(), "config", "token-registry.json")),
      sessionStore,
    };
    const preview = await runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--min-net-usd", "0",
    ], dependencies);
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const assets = preview["assets"] as {
      groups: Array<{ assets: Array<{ selectionId: string }> }>;
    };
    const selectionId = assets.groups[0]!.assets[0]!.selectionId;

    await runSkillRuntimeConsent([
      "--preview-intent-token", previewIntentToken,
      "--confirm", "EXECUTE_REAL_SWAPS",
    ], { ...dependencies, nowUnixSeconds: 1_001 });

    await expect(runSkillRuntimeRefine([
      "--preview-intent-token", previewIntentToken,
      "--exclude-selection-ids", selectionId,
    ], { ...dependencies, nowUnixSeconds: 1_002 })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_REPLAYED",
    });
    expect(calls.execute).toBe(0);
  });

  it("inherits adaptive unknown-token lookup when refining a reviewed Preview", async () => {
    const directory = temporaryDirectory();
    const sessionStore = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const dependencies = {
      env,
      nowUnixSeconds: 1_000,
      agentWallet: mockAgentWallet({ execute: 0, quote: 0 }),
      scanner: new StaticDemoScanner(),
      tokenRegistry: loadTokenRegistryWithMetadata(join(process.cwd(), "config", "token-registry.json")),
      sessionStore,
    };
    const preview = await runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--min-net-usd", "0",
      "--allow-external-token-risk-lookup",
    ], dependencies);
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const assets = preview["assets"] as {
      groups: Array<{ assets: Array<{ selectionId: string }> }>;
    };
    const selectionId = assets.groups[0]!.assets[0]!.selectionId;
    let capturedEnv: NodeJS.ProcessEnv | undefined;

    await expect(runSkillRuntimeRefine([
      "--preview-intent-token", previewIntentToken,
      "--include-selection-ids", selectionId,
    ], {
      ...dependencies,
      nowUnixSeconds: 1_001,
      runPipeline: async (input) => {
        capturedEnv = input.env;
        throw new SweepDustError("stop after inherited environment capture", "INVARIANT_FAILED");
      },
    })).rejects.toMatchObject({ message: "stop after inherited environment capture" });

    expect(capturedEnv).toMatchObject({
      SWEEP_DUST_RISK_MODE: "include-unknown",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT:
        "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ERC20_METADATA_AUTO: "true",
      SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT:
        "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    });
    expect(capturedEnv).toHaveProperty("SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED", "true");
  });

  it("keeps the old Preview usable when refinement fails before creating a replacement", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const dependencies = {
      env,
      nowUnixSeconds: 1_000,
      agentWallet: mockAgentWallet({ execute: 0, quote: 0 }),
      scanner: new StaticDemoScanner(),
      tokenRegistry: loadTokenRegistryWithMetadata(join(process.cwd(), "config", "token-registry.json")),
      sessionStore,
    };
    const preview = await runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--min-net-usd", "0",
    ], dependencies);
    const oldIntentToken = pendingPreviewToken(sessionStore);
    const oldAssets = preview["assets"] as {
      groups: Array<{ assets: Array<{ selectionId: string }> }>;
    };

    await expect(runSkillRuntimeRefine([
      "--preview-intent-token", oldIntentToken,
      "--exclude-selection-ids", oldAssets.groups[0]!.assets[0]!.selectionId,
    ], {
      ...dependencies,
      nowUnixSeconds: 1_001,
      scanner: { scan: async () => { throw new Error("transient scan failure"); } },
    })).rejects.toThrow("transient scan failure");

    const retained = sessionStore.read(oldIntentToken, 1_002);
    expect(retained.publicPreviewIntentToken).toBe(oldIntentToken);
    expect(retained.previewIntent.token).not.toBe(oldIntentToken);
  });

  it("lists native dust as a selectable asset and does not quote it after exclusion", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const calls = { execute: 0, quote: 0 };
    const scanner: BalanceScanner = {
      scan: async () => [],
      scanNativeBalances: async () => [{
        chainId: 59144,
        symbol: "ETH",
        amount: "0.0005",
        usdValue: "1",
        assetId: "eip155:59144/slip44:60",
      }],
    };
    const dependencies = {
      env: { SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret" },
      nowUnixSeconds: 1_000,
      agentWallet: mockAgentWallet(calls),
      scanner,
      tokenRegistry: signedRegistry(),
      sessionStore,
    };
    const preview = await runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", "59144",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--native-gas-reserve-usd", "0.1",
      "--min-net-usd", "0",
    ], dependencies);
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const assets = preview["assets"] as {
      totalCount: number;
      groups: Array<{ chainId: number; assets: Array<{
        selectionId: string;
        assetType: string;
        status: string;
      }> }>;
    };
    const nativeAsset = assets.groups
      .find((group) => group.chainId === 59144)
      ?.assets.find((asset) => asset.assetType === "native");
    expect(nativeAsset).toEqual(expect.objectContaining({
      selectionId: expect.stringMatching(/^asset_[A-Za-z0-9_-]{24}$/u),
      status: "executable",
    }));
    const quotesBeforeRefine = calls.quote;
    expect(quotesBeforeRefine).toBeGreaterThan(0);

    const refined = await runSkillRuntimeRefine([
      "--preview-intent-token", previewIntentToken,
      "--exclude-selection-ids", nativeAsset!.selectionId,
    ], { ...dependencies, nowUnixSeconds: 1_001 });
    const refinedAssets = refined["assets"] as {
      groups: Array<{ chainId: number; assets: Array<{ assetType: string }> }>;
    };
    expect(refinedAssets.groups.find((group) => group.chainId === 59144)?.assets ?? []).not.toContainEqual(
      expect.objectContaining({ assetType: "native" }),
    );
    expect(calls.quote).toBe(quotesBeforeRefine);
  });

  it.each([
    ["destination drift", (record: LocalPreviewSessionRecord) => {
      record.plan.policy.destinationChainId = 1;
    }],
    ["destination asset drift", (record: LocalPreviewSessionRecord) => {
      record.plan.policy.destinationAsset = "0x1111111111111111111111111111111111111111";
    }],
    ["source-chain drift", (record: LocalPreviewSessionRecord) => {
      record.plan.policy.sourceChainIds = [1, ...record.plan.policy.sourceChainIds];
    }],
    ["recipient drift", (record: LocalPreviewSessionRecord) => {
      record.plan.policy.recipient = "0x1111111111111111111111111111111111111111";
    }],
    ["token permission removal", (record: LocalPreviewSessionRecord) => {
      record.plan.policy.tokenPermissions = [];
    }],
    ["raw amount overshoot", (record: LocalPreviewSessionRecord) => {
      const step = record.plan.steps[0]!;
      if (step.type === "swap" || step.type === "bridge") {
        step.quote.sellAmountRaw = step.balance.balanceRaw + 1n;
      }
    }],
    ["coordinated raw amount drift", (record: LocalPreviewSessionRecord) => {
      const step = record.plan.steps[0]!;
      if (step.type === "swap" || step.type === "bridge") {
        step.balance.balanceRaw += 1n;
        step.quote.sellAmountRaw += 1n;
        record.plan.policy.tokenPermissions[0]!.maxAmountRaw += 1n;
      }
    }],
    ["per-token cap overshoot", (record: LocalPreviewSessionRecord) => {
      record.plan.policy.tokenPermissions[0]!.maxUsdValue = "0.01";
    }],
    ["selected preview value drift", (record: LocalPreviewSessionRecord) => {
      record.plan.policy.maxTotalSweepUsd = "0.01";
    }],
    ["decimals drift", (record: LocalPreviewSessionRecord) => {
      const step = record.plan.steps[0]!;
      if (step.type === "swap" || step.type === "bridge") {
        step.balance.decimals += 1;
      }
    }],
    ["raw balance becomes unavailable", (record: LocalPreviewSessionRecord) => {
      const step = record.plan.steps[0]!;
      if (step.type === "swap" || step.type === "bridge") {
        step.balance.rawBalanceState = "unavailable";
      }
    }],
    ["execution evidence becomes unverified", (record: LocalPreviewSessionRecord) => {
      const step = record.plan.steps[0]!;
      if (step.type === "swap" || step.type === "bridge") {
        step.balance.executionEvidenceState = "unverified";
      }
    }],
    ["fee cap overshoot", (record: LocalPreviewSessionRecord) => {
      record.plan.steps[0]!.quote.estimatedFeesUsd = "99";
    }],
    ["slippage drift", (record: LocalPreviewSessionRecord) => {
      record.plan.steps[0]!.quote.slippagePercent = "99";
    }],
    ["native reserve drift", (record: LocalPreviewSessionRecord) => {
      record.settings.nativeGasReserveUsd = "99";
    }],
    ["execution provider drift", (record: LocalPreviewSessionRecord) => {
      record.consent["executionProvider"] = "external";
    }],
    ["service fee enabled", (record: LocalPreviewSessionRecord) => {
      record.consent["serviceFee"] = { enabled: true, bps: "100", recipient: null, capUsd: "1" };
    }],
    ["preview hash drift", (record: LocalPreviewSessionRecord) => {
      record.preview.totals.expectedNetUsd = "999";
    }],
    ["registry hash drift", (record: LocalPreviewSessionRecord) => {
      record.tokenRegistryHash = "f".repeat(64);
    }],
    ["quote expiry", (record: LocalPreviewSessionRecord) => {
      record.plan.steps[0]!.quote.expiresAtUnixSeconds = 1_000;
    }],
    ["policy expiry extension", (record: LocalPreviewSessionRecord) => {
      record.plan.policy.expiry.validUntilUnixSeconds += 3_600;
    }],
    ["quote handle substitution", (record: LocalPreviewSessionRecord) => {
      record.plan.steps[0]!.quote.agentWalletQuoteId = "quote-substituted";
    }],
    ["raw calldata injection", (record: LocalPreviewSessionRecord) => {
      record.plan.steps[0]!.quote.data = "0x1234";
    }],
    ["provider request injection", (record: LocalPreviewSessionRecord) => {
      (record.plan.steps[0]!.quote as unknown as Record<string, unknown>)["providerRequest"] = {
        method: "eth_sendTransaction",
      };
    }],
    ["duplicate quote handle", (record: LocalPreviewSessionRecord) => {
      const step = record.plan.steps[0]!;
      record.plan.steps.push({ ...step, quote: { ...step.quote } });
    }],
    ["duplicate asset with a distinct quote handle", (record: LocalPreviewSessionRecord) => {
      const step = record.plan.steps[0]!;
      record.plan.steps.push({
        ...step,
        quote: { ...step.quote, agentWalletQuoteId: "quote-distinct-duplicate-asset" },
      });
    }],
  ] as const)("blocks %s before Agent Wallet execute", async (_name, mutate) => {
    const directory = temporaryDirectory();
    const sessionStore = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const tokenRegistry = signedRegistry();
    const calls = { execute: 0 };
    const agentWallet = mockAgentWallet(calls);
    const scanner = new StaticDemoScanner();
    const preview = await runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-symbol", "ETH",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.1",
      "--max-slippage", "5",
      "--native-gas-reserve-usd", "0.1",
      "--min-net-usd", "0",
    ], { env, nowUnixSeconds: 1_000, agentWallet, scanner, tokenRegistry, sessionStore });
    const previewIntentToken = pendingPreviewToken(sessionStore);
    const consentProof = await authorizePreview(
      previewIntentToken,
      { env, tokenRegistry, sessionStore },
      1_001,
    );
    const record = sessionStore.consume(previewIntentToken, 1_001);
    mutate(record);
    let rejectedOnSave = false;
    try {
      sessionStore.save(record, 1_001);
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      rejectedOnSave = true;
    }

    if (!rejectedOnSave) {
      await expect(runSkillRuntimeExecute([
        "--preview-intent-token", previewIntentToken,
        "--consent-proof", consentProof,
        "--idempotency-key", `negative-${_name.replace(/[^a-z]+/giu, "-")}`,
      ], {
        env,
        nowUnixSeconds: 1_001,
        agentWallet,
        scanner,
        tokenRegistry,
        sessionStore,
        jobStore: new InMemorySweepJobStore(() => 1_001),
        statusStore: new InMemoryStatusStore(),
      })).rejects.toBeInstanceOf(Error);
    }
    expect(calls.execute).toBe(0);
  });

  it("blocks a retained Preview after the installed runtime changes", async () => {
    const directory = temporaryDirectory();
    const oldStore = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const tokenRegistry = signedRegistry();
    const calls = { execute: 0 };
    const agentWallet = mockAgentWallet(calls);
    const preview = await runSkillRuntimePreview(executePreviewArgs(), {
      env,
      nowUnixSeconds: 1_000,
      agentWallet,
      scanner: new StaticDemoScanner(),
      tokenRegistry,
      sessionStore: oldStore,
    });
    const previewIntentToken = pendingPreviewToken(oldStore);
    const consentProof = await authorizePreview(
      previewIntentToken,
      { env, tokenRegistry, sessionStore: oldStore },
      1_001,
    );
    const updatedStore = new LocalPreviewSessionStore({
      directory,
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash: "6".repeat(64),
    });

    await expect(runSkillRuntimeExecute([
      "--preview-intent-token", previewIntentToken,
      "--consent-proof", consentProof,
      "--idempotency-key", "runtime-version-change",
    ], {
      env,
      nowUnixSeconds: 1_001,
      agentWallet,
      scanner: new StaticDemoScanner(),
      tokenRegistry,
      sessionStore: updatedStore,
      jobStore: new InMemorySweepJobStore(() => 1_001),
      statusStore: new InMemoryStatusStore(),
    })).rejects.toMatchObject({ code: "PREVIEW_INTENT_INVALID" });
    expect(calls.execute).toBe(0);
  });

  it("rejects a malformed consent proof before Agent Wallet execute", async () => {
    const calls = { execute: 0 };
    await expect(runSkillRuntimeExecute([
      "--preview-intent-token", `${"a".repeat(48)}.${"b".repeat(43)}`,
      "--consent-proof", "NOT_APPROVED",
      "--idempotency-key", "runtime-test-0002",
    ], {
      env: {},
      agentWallet: mockAgentWallet(calls),
      jobStore: new InMemorySweepJobStore(),
      statusStore: new InMemoryStatusStore(),
    })).rejects.toMatchObject({ code: "INVARIANT_FAILED" });
    expect(calls.execute).toBe(0);
  });

  it("recovers an active standalone job through status without exposing persisted handles", async () => {
    const calls = { execute: 0 };
    let watchCalls = 0;
    let statusCalls = 0;
    const agentWallet = mockAgentWallet(calls);
    agentWallet.watchRequest = async (pollingId) => {
      watchCalls += 1;
      expect(pollingId).toBe("private-polling-handle");
      return { pollingId, status: "COMPLETED", intent: "Recovered controlled swap" };
    };
    agentWallet.swapStatus = async (quoteId) => {
      statusCalls += 1;
      expect(quoteId).toBe("private-quote-handle");
      return "status: COMPLETED\ntransactionHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n";
    };
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "status-recovery",
      mode: "execute",
      userAccount: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    jobStore.update("status-recovery", {
      status: "awaiting_mfa",
      quoteIds: ["private-quote-handle"],
      pollingIds: ["private-polling-handle"],
      executionAttempts: [{
        quoteId: "private-quote-handle",
        pollingId: "private-polling-handle",
        executionGroupChainId: 8453,
        executionGroupStepCount: 1,
        stepType: "swap",
        phase: "submitted",
        postExecutionSourceBalanceCheck: {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          beforeBalanceRaw: "1000",
          sellAmountRaw: "900",
        },
      }],
    });

    const result = await runSkillRuntimeStatus(["--sweep-id", "status-recovery"], {
      nowUnixSeconds: 1_001,
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet,
      scanner: Object.assign(new StaticDemoScanner(), {
        tokenBalanceRaw: async () => 100n,
      }),
    });

    expect(result).toMatchObject({
      recoveryAttempted: true,
      job: {
        status: "completed",
        completionEvidence: "transaction_hash_observed",
        independentFinalityVerified: false,
        quoteIdCount: 1,
        pollingIdCount: 1,
        transactionHashCount: 1,
      },
    });
    expect(calls.execute).toBe(0);
    expect(watchCalls).toBe(1);
    expect(statusCalls).toBe(1);
    expect(JSON.stringify(result)).not.toMatch(/private-(?:quote|polling)-handle|0x[a-f0-9]{64}/iu);
  });

  it("keeps status recovery active after a transient Agent Wallet failure", async () => {
    const agentWallet = mockAgentWallet();
    agentWallet.watchRequest = async () => {
      throw new Error("private recovery diagnostic must not escape");
    };
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "status-retryable",
      mode: "execute",
      userAccount: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    jobStore.update("status-retryable", {
      status: "running",
      quoteIds: ["private-quote-handle"],
      pollingIds: ["private-polling-handle"],
    });

    const result = await runSkillRuntimeStatus(["--sweep-id", "status-retryable"], {
      nowUnixSeconds: 1_001,
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet,
    });

    expect(result).toMatchObject({
      recoveryAttempted: true,
      job: { status: "running", errorCount: 1 },
    });
    expect(JSON.stringify(result)).not.toContain("private recovery diagnostic");
  });

  it("reads a terminal standalone job without contacting Agent Wallet", async () => {
    let walletCalls = 0;
    const agentWallet = mockAgentWallet();
    agentWallet.watchRequest = async () => {
      walletCalls += 1;
      throw new Error("terminal status must not poll");
    };
    agentWallet.swapStatus = async () => {
      walletCalls += 1;
      throw new Error("terminal status must not poll");
    };
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "status-terminal",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    jobStore.update("status-terminal", { status: "completed" });

    const result = await runSkillRuntimeStatus(["--sweep-id", "status-terminal"], {
      nowUnixSeconds: 1_001,
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet,
    });

    expect(result).toMatchObject({ recoveryAttempted: false, job: { status: "completed" } });
    expect(walletCalls).toBe(0);
  });

  it("includes sanitized per-chain asset outcome summary in terminal standalone status", async () => {
    const agentWallet = mockAgentWallet();
    agentWallet.watchRequest = async () => {
      throw new Error("terminal status must not poll");
    };
    agentWallet.swapStatus = async () => {
      throw new Error("terminal status must not poll");
    };
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "status-terminal-outcomes",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144, 8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    jobStore.update("status-terminal-outcomes", {
      status: "completed",
      quoteIds: ["private-quote-handle"],
      pollingIds: ["private-polling-handle"],
      transactionHashes: [("0x" + "a".repeat(64)) as HexData],
      assetOutcomes: [
        {
          status: "completed",
          chainId: 59144,
          symbol: "LINEA",
          stepType: "swap",
          targetChainId: 59144,
          targetSymbol: "ETH",
          estimatedUsdValue: "0.62",
          estimatedFeesUsd: "0.01",
        },
        {
          status: "failed",
          chainId: 8453,
          symbol: "USDC",
          stepType: "swap",
          targetChainId: 8453,
          targetSymbol: "ETH",
          estimatedUsdValue: "0.50",
          estimatedFeesUsd: "0.02",
          reasonCode: "agent_wallet_execution_failed",
          reason: "private quote id must not escape",
        },
        {
          status: "skipped",
          chainId: 8453,
          symbol: "SCAM",
          reasonCode: "risk_not_executable",
          reason: "Unsafe risk verdict",
        },
      ],
    });

    const result = await runSkillRuntimeStatus(["--sweep-id", "status-terminal-outcomes"], {
      nowUnixSeconds: 1_001,
      jobStore,
      statusStore: new InMemoryStatusStore(),
      agentWallet,
    });

    expect(result).toMatchObject({
      recoveryAttempted: false,
      job: {
        status: "completed",
        outcomeSummary: {
          assetOutcomeCount: 3,
          completedAssetCount: 1,
          failedAssetCount: 1,
          skippedAssetCount: 1,
          receivedAssets: [
            {
              chainId: 59144,
              symbol: "ETH",
              completedOperationCount: 1,
              estimatedSourceUsd: "0.62",
              amountEvidence: "agent_wallet_terminal",
            },
          ],
          estimatedFeeUsdByChain: [
            { chainId: 8453, estimatedFeesUsd: "0.02" },
            { chainId: 59144, estimatedFeesUsd: "0.01" },
          ],
          outcomeCountsByChain: [
            expect.objectContaining({ chainId: 8453, failedAssetCount: 1, skippedAssetCount: 1 }),
            expect.objectContaining({ chainId: 59144, completedAssetCount: 1 }),
          ],
        },
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/private-(?:quote|polling)-handle|0x[a-f0-9]{64}/iu);
    expect(JSON.stringify(result)).not.toContain("private quote id must not escape");
  });

  it("formats ERC-20 destination receive amounts with buyDecimals and fails closed when buyDecimals is missing", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const tokenRegistry = signedRegistry();
    const baseUsdcAddress = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as const;
    const arbToken = {
      chainId: 8453,
      token: "0x1111111111111111111111111111111111111111" as const,
      symbol: "ARB",
      decimals: 18,
      balanceRaw: 5_000_000_000_000_000_000n,
      humanAmount: "5",
      usdValue: "12",
      isDust: true,
    };
    const scanner: BalanceScanner = {
      scan: async () => [arbToken],
      scanNativeBalances: async () => [{
        chainId: 8453,
        symbol: "ETH",
        amount: "0.02",
        usdValue: "40",
        assetId: "eip155:8453/slip44:60",
      }],
    };
    const buildErc20Result = (buyDecimals: number | undefined) => async (
      input: Parameters<typeof runSweepPipeline>[0],
    ) => {
      const base = await runSweepPipeline({
        ...input,
        settings: {
          ...input.settings,
          destinationToken: "native",
          destinationSymbol: "ETH",
        },
      });
      const step: SweepPlan["steps"][number] = {
        type: "swap",
        chainId: 8453,
        balance: arbToken,
        quote: {
          provider: "metamask-agent-wallet",
          chainId: 8453,
          sellToken: arbToken.token,
          sellSymbol: "ARB",
          buyToken: baseUsdcAddress,
          buySymbol: "USDC",
          ...(buyDecimals !== undefined ? { buyDecimals } : {}),
          sellAmountRaw: arbToken.balanceRaw,
          sellAmountHuman: "5",
          slippagePercent: "0.5",
          valueRaw: 10_000_000n,
          minBuyAmountRaw: 9_950_000n,
          estimatedFeesUsd: "0.05",
          estimatedGasRaw: 21_000n,
          expiresAtUnixSeconds: 1_300,
          agentWalletQuoteId: "private-erc20-quote-handle",
          raw: "",
        },
      };
      return {
        ...base,
        balances: [arbToken],
        plan: {
          ...base.plan,
          policy: {
            ...base.plan.policy,
            sweepMode: "single-destination" as const,
            destinationChainId: 8453,
            destinationAsset: baseUsdcAddress,
            destinationSymbol: "USDC",
          },
          steps: [step],
          skipped: [],
          expectedGrossUsd: "12",
          expectedEstimatedFeesUsd: "0.05",
          expectedNetProfitUsd: "11.95",
        },
        preview: {
          ...base.preview,
          destination: {
            chainId: 8453,
            symbol: "USDC",
          },
          policyScope: {
            ...base.preview.policyScope,
            destinationChainId: 8453,
            destinationToken: baseUsdcAddress,
            destinationSymbol: "USDC",
          },
          steps: [{
            admission: "AUTO_ELIGIBLE" as const,
            type: "swap" as const,
            chainId: 8453,
            sellSymbol: "ARB",
            sellAmountHuman: "5",
            estimatedUsdValue: "12",
            buySymbol: "USDC",
            ...(buyDecimals !== undefined ? { buyDecimals } : {}),
            expectedBuyAmountRaw: "10000000",
            minBuyAmountRaw: "9950000",
            estimatedFeesUsd: "0.05",
            requiresApproval: true,
            quoteId: "private-erc20-quote-handle",
            provider: "metamask-agent-wallet" as const,
          }],
          skipped: [],
        },
      };
    };

    const preview = await runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-token", baseUsdcAddress,
      "--destination-symbol", "USDC",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.5",
      "--max-slippage", "5",
      "--native-gas-reserve-usd", "0.1",
      "--min-net-usd", "0",
    ], {
      env,
      nowUnixSeconds: 1_000,
      agentWallet: mockAgentWallet(),
      scanner,
      tokenRegistry,
      sessionStore,
      runPipeline: buildErc20Result(6),
    });
    const assets = preview["assets"] as {
      groups: Array<{ assets: Array<{ symbol: string; expectedReceive?: { amount: string }; minimumReceive?: { amount: string } }> }>;
    };
    const arbRow = assets.groups[0]?.assets.find((item) => item.symbol === "ARB");
    expect(arbRow?.expectedReceive?.amount).toBe("10");
    expect(arbRow?.minimumReceive?.amount).toBe("9.95");

    await expect(runSkillRuntimePreview([
      "--sweep-mode", "single-destination",
      "--source-chains", "8453",
      "--destination-chain", "8453",
      "--destination-token", baseUsdcAddress,
      "--destination-symbol", "USDC",
      "--max-per-token-usd", "25",
      "--max-fee-per-operation-usd", "0.5",
      "--max-slippage", "5",
      "--native-gas-reserve-usd", "0.1",
      "--min-net-usd", "0",
    ], {
      env,
      nowUnixSeconds: 1_000,
      agentWallet: mockAgentWallet(),
      scanner,
      tokenRegistry,
      sessionStore,
      runPipeline: buildErc20Result(undefined),
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { field: "buyDecimals" },
    });
  });

  it("supports refine --max-total-fees-usd and --progress-jsonl, rejects interleaved boolean flags and dead preview flags", async () => {
    const sessionStore = new LocalPreviewSessionStore({
      directory: temporaryDirectory(),
      encryptionKey: "test-skill-runtime-preview-encryption-key",
      runtimeBindingHash,
    });
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-skill-runtime-preview-intent-secret",
    };
    const tokenRegistry = signedRegistry();
    await expect(runSkillRuntimePreview([
      ...executePreviewArgs(),
      "--max-executable-quote-delta-bps", "50",
    ], {
      env,
      nowUnixSeconds: 1_000,
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      tokenRegistry,
      sessionStore,
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Unknown bundled skill Preview argument",
    });

    await runSkillRuntimePreview(executePreviewArgs(), {
      env,
      nowUnixSeconds: 1_000,
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      tokenRegistry,
      sessionStore,
    });
    const token = pendingPreviewToken(sessionStore, 1_001);

    await expect(runSkillRuntimeRefine([
      "--preview-intent-token",
      "--allow-external-token-risk-lookup",
      token,
    ], {
      env,
      nowUnixSeconds: 1_001,
      tokenRegistry,
      sessionStore,
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Unknown bundled skill refine argument",
    });

    const refined = await runSkillRuntimeRefine([
      "--preview-intent-token", token,
      "--max-total-fees-usd", "5",
      "--progress-jsonl",
    ], {
      env,
      nowUnixSeconds: 1_002,
      agentWallet: mockAgentWallet(),
      scanner: new StaticDemoScanner(),
      tokenRegistry,
      sessionStore,
    });
    expect(refined).toMatchObject({
      summary: {
        caps: {
          maxTotalFeesUsd: "5",
        },
      },
      consent: {
        maxTotalFeesUsd: "5",
      },
    });
  });

  it("never reports executeReady: true in non-auto mode when BYOK unlock is missing, and auto-detects Guard and Encrypted BYOK in auto mode", async () => {
    const nonAutoEnv = preflightEnv();
    delete nonAutoEnv["MM_PASSWORD"];
    const nonAutoResult = await runSkillRuntimePreflight([], {
      env: {
        ...nonAutoEnv,
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
      },
      agentWallet: mockAgentWallet(),
      tokenRegistry: signedRegistry(),
    });
    expect(nonAutoResult).toMatchObject({
      executeReady: false,
      checks: {
        agentWallet: {
          status: "block",
        },
      },
    });

    const guardWallet = mockAgentWallet();
    guardWallet.initShow = async () => "walletMode: server-wallet\ntradingMode: guard\n";
    const autoBaseEnv: NodeJS.ProcessEnv = {
      ...preflightEnv(),
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "auto",
    };
    delete autoBaseEnv["MM_PASSWORD"];
    delete autoBaseEnv["SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT"];

    const autoGuardAuthority = vi.spyOn(executionAuthorityModule, "agentWalletExecutionAuthority")
      .mockReturnValue({ verified: true });
    try {
      const guardPreflight = await runSkillRuntimePreflight([], {
        env: autoBaseEnv,
        agentWallet: guardWallet,
        tokenRegistry: signedRegistry(),
      });
      expect(guardPreflight).toMatchObject({
        ready: true,
        executeReady: true,
        checks: {
          agentWallet: {
            status: "pass",
            walletMode: "server-wallet",
            passwordRequiredForExecute: false,
          },
        },
      });

      const byokPreflight = await runSkillRuntimePreflight([], {
        env: autoBaseEnv,
        agentWallet: mockAgentWallet(),
        tokenRegistry: signedRegistry(),
      });
      expect(byokPreflight).toMatchObject({
        ready: true,
        executeReady: true,
        checks: {
          agentWallet: {
            status: "pass",
            walletMode: "byok",
            passwordRequiredForExecute: true,
          },
        },
      });

      const unencryptedByokWallet = mockAgentWallet();
      unencryptedByokWallet.initShow = async () => "walletMode: byok\ntradingMode: guard\nmnemonicEncrypted: false\n";
      const unencryptedPreflight = await runSkillRuntimePreflight([], {
        env: autoBaseEnv,
        agentWallet: unencryptedByokWallet,
        tokenRegistry: signedRegistry(),
      });
      expect(unencryptedPreflight).toMatchObject({
        executeReady: false,
        checks: {
          agentWallet: {
            status: "block",
            walletMode: "byok",
            passwordRequiredForExecute: true,
          },
        },
      });

      const beastWallet = mockAgentWallet();
      beastWallet.initShow = async () => "walletMode: server-wallet\ntradingMode: beast\n";
      const beastPreflight = await runSkillRuntimePreflight([], {
        env: autoBaseEnv,
        agentWallet: beastWallet,
        tokenRegistry: signedRegistry(),
      });
      expect(beastPreflight).toMatchObject({
        executeReady: false,
        checks: {
          agentWallet: {
            status: "block",
            reasonCode: "agent_wallet_guard_mode_required",
          },
        },
      });
    } finally {
      autoGuardAuthority.mockRestore();
    }
  });

  it("runs cold-start Guard Mode and Encrypted BYOK flows end-to-end without storing MM_PASSWORD or burning consent on non-TTY fail-closed", async () => {
    const createColdStartEnv = () => {
      const root = temporaryDirectory();
      const stateRoot = join(root, "state");
      const runtimePath = join(root, "skill", "runtime", "sweep-dust-runtime.mjs");
      mkdirSync(join(root, "skill", "runtime"), { recursive: true });
      writeFileSync(runtimePath, "export {};\n", "utf8");
      const env: NodeJS.ProcessEnv = { SWEEP_DUST_HOME: stateRoot };
      configureSkillRuntimeEnvironment({
        runtimeUrl: pathToFileURL(runtimePath).href,
        env,
        platform: "linux",
        homeDirectory: join(root, "home"),
      });
      return { stateRoot, env };
    };

    const guardColdStart = createColdStartEnv();
    const guardWallet = mockAgentWallet();
    guardWallet.initShow = async () => "walletMode: server-wallet\ntradingMode: guard\n";
    const tokenRegistry = signedRegistry();

    const authoritySpy = vi.spyOn(executionAuthorityModule, "agentWalletExecutionAuthority")
      .mockReturnValue({ verified: true });
    try {
      const guardPreflight = await runSkillRuntimePreflight([], {
        env: guardColdStart.env,
        agentWallet: guardWallet,
        tokenRegistry,
      });
      expect(guardPreflight).toMatchObject({
        ready: true,
        executeReady: true,
        checks: {
          agentWallet: {
            walletMode: "server-wallet",
            passwordRequiredForExecute: false,
          },
        },
      });

      await runSkillRuntimePreview(executePreviewArgs(), {
        env: guardColdStart.env,
        nowUnixSeconds: 1_000,
        agentWallet: guardWallet,
        scanner: new StaticDemoScanner(),
        tokenRegistry,
      });
      const guardConsent = await runSkillRuntimeConsentWithSharedAuthority([
        "--confirm", "EXECUTE_REAL_SWAPS",
      ], {
        env: guardColdStart.env,
        nowUnixSeconds: 1_001,
        tokenRegistry,
      });
      const guardExecute = await runSkillRuntimeExecuteWithSharedAuthority([
        "--consent-proof", guardConsent["consentProof"] as string,
      ], {
        env: guardColdStart.env,
        nowUnixSeconds: 1_002,
        agentWallet: guardWallet,
        scanner: new StaticDemoScanner(),
        tokenRegistry,
      });
      expect(guardExecute).toMatchObject({
        job: { status: "completed" },
      });
      const guardSweepId = (guardExecute["job"] as { sweepId: string }).sweepId;
      const guardStatus = await runSkillRuntimeStatus(["--sweep-id", guardSweepId], {
        env: guardColdStart.env,
        nowUnixSeconds: 1_003,
        agentWallet: guardWallet,
        scanner: new StaticDemoScanner(),
        tokenRegistry,
      });
      expect(guardStatus).toMatchObject({
        job: { sweepId: guardSweepId, status: "completed" },
      });

      const byokColdStart = createColdStartEnv();
      const byokWallet = mockAgentWallet();
      await runSkillRuntimePreview(executePreviewArgs(), {
        env: byokColdStart.env,
        nowUnixSeconds: 1_000,
        agentWallet: byokWallet,
        scanner: new StaticDemoScanner(),
        tokenRegistry,
      });
      const byokConsent = await runSkillRuntimeConsentWithSharedAuthority([
        "--confirm", "EXECUTE_REAL_SWAPS",
      ], {
        env: byokColdStart.env,
        nowUnixSeconds: 1_001,
        tokenRegistry,
      });
      const consentProof = byokConsent["consentProof"] as string;
      const sessionStore = new LocalPreviewSessionStore({
        directory: byokColdStart.env["SWEEP_DUST_PREVIEW_SESSION_DIR"]!,
        encryptionKey: byokColdStart.env["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]!,
        runtimeBindingHash: byokColdStart.env["SWEEP_DUST_RUNTIME_BINDING_SHA256"]!,
      });
      const consumeSpy = vi.spyOn(sessionStore, "consume");

      await expect(runSkillRuntimeExecuteWithSharedAuthority([
        "--consent-proof", consentProof,
      ], {
        env: byokColdStart.env,
        nowUnixSeconds: 1_002,
        agentWallet: byokWallet,
        scanner: new StaticDemoScanner(),
        tokenRegistry,
        sessionStore,
        promptByokPassword: async () => undefined,
      })).rejects.toMatchObject({
        code: "AGENT_WALLET_NOT_READY",
        message: "Encrypted BYOK execution requires local runtime unlock. Run this execute command directly in your terminal to unlock locally.",
      });
      expect(consumeSpy).not.toHaveBeenCalled();

      const byokExecute = await runSkillRuntimeExecuteWithSharedAuthority([
        "--consent-proof", consentProof,
      ], {
        env: byokColdStart.env,
        nowUnixSeconds: 1_003,
        agentWallet: byokWallet,
        scanner: new StaticDemoScanner(),
        tokenRegistry,
        sessionStore,
        promptByokPassword: async () => "tty-only-byok-unlock",
      });
      expect(byokExecute).toMatchObject({
        job: { status: "completed" },
      });
      expect(readFileSync(join(byokColdStart.stateRoot, "runtime.env"), "utf8")).not.toContain("MM_PASSWORD");
      expect(readFileSync(join(byokColdStart.stateRoot, "runtime.env"), "utf8")).not.toContain("tty-only-byok-unlock");
    } finally {
      authoritySpy.mockRestore();
    }
  });

  it("falls back to on-disk mnemonic.json encryption status in non-auto BYOK preflight when mm init show omits mnemonicEncrypted", async () => {
    const mmHome = temporaryDirectory();
    const metamaskDir = join(mmHome, ".metamask");
    mkdirSync(metamaskDir, { recursive: true });
    writeFileSync(join(metamaskDir, "mnemonic.json"), JSON.stringify({ data: { encrypted: true } }), "utf8");

    const baseEnv: NodeJS.ProcessEnv = {
      ...preflightEnv(),
      SWEEP_DUST_RUNTIME_KIND: "skill-bundled",
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
      MM_HOME: mmHome,
    };
    const byokWalletWithoutField: AgentWalletLiveGateway = {
      ...mockAgentWallet(),
      initShow: async () => "walletMode: byok\ntradingMode: unknown\n",
      executionCapabilities: async () => ({
        cliVersion: "8.0.0",
        cliMajor: 8,
        quoteIdExecute: true,
        pollingIdWatch: true,
        quoteIdStatus: true,
        quoteStrategy: true,
        allQuotes: true,
        transferGasToken: true,
        smarterSwapRouting: true,
        gaslessSwap: true,
        atomicMultiTokenBatch: false,
        integratorServiceFee: false,
      }),
    };
    const tokenRegistry = signedRegistry();
    const authoritySpy = vi.spyOn(executionAuthorityModule, "agentWalletExecutionAuthority")
      .mockReturnValue({ verified: true });
    try {
      const encryptedReport = await runSkillRuntimePreflight([], {
        env: baseEnv,
        tokenRegistry,
        agentWallet: byokWalletWithoutField,
      });
      expect(encryptedReport).toMatchObject({
        ready: true,
        executeReady: true,
        checks: {
          agentWallet: {
            status: "pass",
            activeWallet: true,
            walletMode: "byok",
          },
        },
      });

      writeFileSync(join(metamaskDir, "mnemonic.json"), JSON.stringify({ data: { encrypted: false } }), "utf8");
      const unencryptedReport = await runSkillRuntimePreflight([], {
        env: baseEnv,
        tokenRegistry,
        agentWallet: byokWalletWithoutField,
      });
      expect(unencryptedReport).toMatchObject({
        ready: true,
        executeReady: false,
        checks: {
          agentWallet: {
            status: "block",
            activeWallet: false,
            reasonCode: "agent_wallet_not_ready",
          },
        },
      });
    } finally {
      authoritySpy.mockRestore();
    }
  });

  it("blocks preflight localState when existing state.sqlite requires schema migration or has an encryption key mismatch", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const { SqliteSweepJobStore } = await import("../src/storage/sqliteStores.js");
    const stateRoot = join(temporaryDirectory(), "state");
    mkdirSync(stateRoot, { recursive: true });
    const sqlitePath = join(stateRoot, "state.sqlite");
    const previewDir = join(stateRoot, "previews");

    // 1. Legacy schema user_version = 0 with recognized table
    const legacyDb = new DatabaseSync(sqlitePath);
    legacyDb.exec("create table sweep_jobs (sweep_id text primary key)");
    legacyDb.close();

    const baseEnv: NodeJS.ProcessEnv = {
      SWEEP_DUST_RUNTIME_KIND: "skill-bundled",
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "auto",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "current-key-0123456789abcdef0123456789abcdef",
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "preview-secret-0123456789abcdef0123456789abcdef",
      SWEEP_DUST_PREVIEW_SESSION_DIR: previewDir,
      SWEEP_DUST_SQLITE_PATH: sqlitePath,
      SWEEP_DUST_RUNTIME_BINDING_SHA256: runtimeBindingHash,
    };
    const tokenRegistry = signedRegistry();
    const authoritySpy = vi.spyOn(executionAuthorityModule, "agentWalletExecutionAuthority")
      .mockReturnValue({ verified: true });
    try {
      const legacyReport = await runSkillRuntimePreflight([], {
        env: baseEnv,
        tokenRegistry,
        agentWallet: mockAgentWallet(),
      });
      expect(legacyReport).toMatchObject({
        ready: true,
        executeReady: false,
        checks: {
          localState: {
            status: "block",
            encrypted: true,
            reasonCode: "sqlite_schema_migration_required",
            recoveryAction: "run_storage_schema_migration",
          },
        },
      });

      // 2. Current v2 DB encrypted with a different key
      const mismatchRoot = join(temporaryDirectory(), "mismatch-state");
      mkdirSync(mismatchRoot, { recursive: true });
      const mismatchSqlitePath = join(mismatchRoot, "state.sqlite");
      const oldStore = new SqliteSweepJobStore(mismatchSqlitePath, undefined, {
        encryptionKey: "old-lost-key-0123456789abcdef0123456789abcdef",
      });
      oldStore.create({
        sweepId: "sweep-old-1",
        mode: "execute",
        userAccount: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        sourceChainIds: [59144],
        destinationChainId: 59144,
        destinationSymbol: "LINEA",
      });
      oldStore.close();

      const mismatchReport = await runSkillRuntimePreflight([], {
        env: {
          ...baseEnv,
          SWEEP_DUST_SQLITE_PATH: mismatchSqlitePath,
          SWEEP_DUST_PREVIEW_SESSION_DIR: join(mismatchRoot, "previews"),
        },
        tokenRegistry,
        agentWallet: mockAgentWallet(),
      });
      expect(mismatchReport).toMatchObject({
        ready: true,
        executeReady: false,
        checks: {
          localState: {
            status: "block",
            encrypted: true,
            reasonCode: "sqlite_encryption_key_mismatch",
            recoveryAction: "archive_or_restore_local_sqlite_state",
          },
        },
      });
    } finally {
      authoritySpy.mockRestore();
    }
  });

  it("completes full Russian BYOK 8.0.0 flow (preflight -> preview -> consent -> execute -> status) with real SQLite and AgentWalletAdapter", async () => {
    const { AgentWalletAdapter } = await import("../src/agentWallet/agentWalletAdapter.js");
    const { assertOwnedDedicatedStateRoot } = await import("../src/storage/privateLocalPath.js");
    const root = temporaryDirectory();
    const mmHome = join(root, "mm-home");
    const stateRoot = join(root, "state");
    mkdirSync(join(mmHome, ".metamask"), { recursive: true });
    mkdirSync(stateRoot, { recursive: true });
    assertOwnedDedicatedStateRoot(stateRoot);
    const encryptedVault = JSON.stringify({
      data: "ciphertext-base64",
      iv: "iv-base64",
      salt: "salt-base64",
      keyMetadata: { algorithm: "PBKDF2", params: { iterations: 600000 } },
    });
    writeFileSync(
      join(mmHome, ".metamask", "mnemonic.json"),
      JSON.stringify({ schemaVersion: 1, data: { encrypted: encryptedVault } }),
      "utf8",
    );

    const activeAddress = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const lineaUsdc = "0x176211869ca2b568f2a7d4ee941e073a821ee1ff";
    const lineaToken = "0x1789e0043623282d5dcc7f213d703c6d8bafbb04";
    const quoteId = "quote-byok-linea-usdc-1";
    let executed = false;
    let statusCalls = 0;

    const fakeRunner = {
      async run(_command: string, args: string[]) {
        const cmd = args.join(" ");
        if (cmd === "--version") {
          return { stdout: "@metamask/agent-wallet/8.0.0 win32-x64 node-v24.5.0\n", stderr: "", exitCode: 0 };
        }
        if (args.includes("--help")) {
          const id = args.slice(0, args.indexOf("--help")).join(" ");
          const usageById: Record<string, { usage: string; flags: string[] }> = {
            "swap execute": { usage: "mm swap execute --quote-id <id>", flags: ["--quote-id", "--wallet-timeout", "--toon"] },
            "wallet requests watch": { usage: "mm wallet requests watch <polling-id>", flags: ["--wallet-timeout", "--toon"] },
            "swap status": { usage: "mm swap status --quote-id <id>", flags: ["--quote-id", "--toon"] },
            "swap quote": {
              usage: "mm swap quote --from <t> --to <t> --amount <a> --from-chain-id <c> [--to-chain-id <c>] [--strategy <s>] [--all-quotes]",
              flags: ["--from", "--to", "--amount", "--from-chain-id", "--to-chain-id", "--slippage", "--strategy", "--all-quotes", "--json", "--toon"],
            },
            "transfer": { usage: "mm transfer --token <t> --to <a> --amount <a> --chain-id <c>", flags: ["--token", "--to", "--amount", "--chain-id", "--wallet-timeout", "--toon"] },
          };
          const spec = usageById[id] ?? { usage: `mm ${id}`, flags: [] };
          return {
            stdout: JSON.stringify({
              ok: true,
              data: {
                command: {
                  id,
                  usage: spec.usage,
                  flags: spec.flags.map((long) => ({ long })),
                },
                globalFlags: [{ long: "--toon" }, { long: "--json" }],
              },
            }),
            stderr: "",
            exitCode: 0,
          };
        }
        if (args[0] === "auth" && args[1] === "status") {
          return { stdout: "ok: true\ndata:\n  authenticated: true\n", stderr: "", exitCode: 0 };
        }
        if (args[0] === "init" && args[1] === "show") {
          return { stdout: "ok: true\ndata:\n  walletMode: byok\n  tradingMode: null\n", stderr: "", exitCode: 0 };
        }
        if (args[0] === "wallet" && args[1] === "address") {
          return { stdout: `ok: true\ndata:\n  address: ${activeAddress}\n`, stderr: "", exitCode: 0 };
        }
        if (args[0] === "swap" && args[1] === "quote") {
          const candidate = {
            quoteId,
            srcChainId: 59144,
            destChainId: 59144,
            srcAssetAmount: "252203",
            destAssetAmount: "149236377359417671680",
            minDestAssetAmount: "148490195472620597896",
            srcAsset: { address: lineaUsdc, chainId: 59144, symbol: "USDC", decimals: 6, assetId: `eip155:59144/erc20:${lineaUsdc}` },
            destAsset: { address: lineaToken, chainId: 59144, symbol: "LINEA", decimals: 18, assetId: `eip155:59144/erc20:${lineaToken}` },
            feeData: { metabridge: { amount: "0", asset: { address: lineaUsdc, chainId: 59144, symbol: "USDC", decimals: 6 }, usd: "0" } },
            networkFee: { amount: "0.00002", symbol: "ETH" },
            priceData: { totalFromAmountUsd: "0.252203", totalToAmountUsd: "0.253" },
            slippage: 0.5,
            gasIncluded: false,
            gasIncluded7702: false,
            gasSponsored: false,
          };
          return {
            stdout: JSON.stringify({
              ok: true,
              data: { quoteId, quote: candidate, allQuotes: [candidate], strategy: ["cost", "speed"] },
            }),
            stderr: "",
            exitCode: 0,
          };
        }
        if (args[0] === "swap" && args[1] === "execute") {
          executed = true;
          return {
            stdout: `ok: true\ndata:\n  quoteId: ${quoteId}\n  status: submitted\n  transactions:\n    - kind: trade\n      txHash: 0x1111111111111111111111111111111111111111111111111111111111111111\n      chainId: 59144\n  route: sequential\n`,
            stderr: "",
            exitCode: 0,
          };
        }
        if (args[0] === "swap" && args[1] === "status") {
          statusCalls += 1;
          // 1st status check inside executeQuote returns SUBMITTED (in-flight), 2nd in status command returns COMPLETE
          const state = statusCalls === 1 ? "SUBMITTED" : "COMPLETE";
          return {
            stdout: `ok: true\ndata:\n  quoteId: ${quoteId}\n  status: ${state}\n  transactions:\n    - kind: trade\n      status: ${state === "COMPLETE" ? "confirmed" : "submitted"}\n      txHash: 0x1111111111111111111111111111111111111111111111111111111111111111\n`,
            stderr: "",
            exitCode: 0,
          };
        }
        return { stdout: "ok: true\n", stderr: "", exitCode: 0 };
      },
    };

    const adapter = new AgentWalletAdapter(fakeRunner, { allowControlledExecution: true });
    const env: NodeJS.ProcessEnv = {
      MM_HOME: mmHome,
      SWEEP_DUST_RUNTIME_KIND: "skill-bundled",
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "auto",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "e2e-local-state-key-0123456789abcdef0123456789abcdef",
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "e2e-preview-secret-0123456789abcdef0123456789abcdef",
      SWEEP_DUST_PREVIEW_SESSION_DIR: join(stateRoot, "previews"),
      SWEEP_DUST_SQLITE_PATH: join(stateRoot, "state.sqlite"),
      SWEEP_DUST_STATE_PATH: join(stateRoot, "state.json"),
      SWEEP_DUST_JOB_LOG_PATH: join(stateRoot, "jobs.jsonl"),
      SWEEP_DUST_AUDIT_LOG_PATH: join(stateRoot, "audit.jsonl"),
      SWEEP_DUST_RUNTIME_BINDING_SHA256: runtimeBindingHash,
      SWEEP_DUST_STORAGE_KIND: "sqlite",
    };
    const tokenRegistry = signedRegistry();
    const scanner = {
      async scan() {
        return executed ? [] : [{
          chainId: 59144,
          token: lineaUsdc as `0x${string}`,
          symbol: "USDC",
          decimals: 6,
          balanceRaw: 252_203n,
          rawBalanceState: "resolved" as const,
          executionEvidenceState: "verified" as const,
          humanAmount: "0.252203",
          usdValue: "0.252203",
          isDust: true,
        }];
      },
      async scanInventory() {
        return {
          balances: await this.scan(),
          nativeBalances: [{
            chainId: 59144,
            symbol: "ETH",
            amount: "0.000127",
            usdValue: "0.19",
            assetId: "eip155:59144/slip44:60",
            nativePriceUsd: "1500",
          }],
        };
      },
      async scanNativeBalances() {
        return [{
          chainId: 59144,
          symbol: "ETH",
          amount: "0.000127",
          usdValue: "0.19",
          assetId: "eip155:59144/slip44:60",
          nativePriceUsd: "1500",
        }];
      },
      async tokenBalanceRaw(input: { token: string }) {
        if (input.token.toLowerCase() === lineaUsdc) {
          return executed ? 0n : 252_203n;
        }
        return executed ? 149_236_377_359_417_671_680n : 0n;
      },
    };
    const authoritySpy = vi.spyOn(executionAuthorityModule, "agentWalletExecutionAuthority")
      .mockReturnValue({ verified: true });
    try {
      const preflight = await runSkillRuntimePreflight([], { env, tokenRegistry, agentWallet: adapter });
      expect(preflight).toMatchObject({
        ready: true,
        executeReady: true,
        checks: {
          localState: { status: "pass", encrypted: true },
          agentWallet: { status: "pass", walletMode: "byok", passwordRequiredForExecute: true },
        },
      });

      const preview = await runSkillRuntimePreview([
        "--intent", "Свапни все активы во всех сетях в актив линея в сети линея",
        "--allow-external-token-risk-lookup",
      ], {
        env,
        tokenRegistry,
        agentWallet: adapter,
        scanner,
        nowUnixSeconds: 1_700_000_000,
        nowMilliseconds: () => 1_700_000_000_000,
      });
      expect(preview["summary"]).toMatchObject({
        sweepMode: "single-destination",
        destinationChainId: 59144,
        destinationToken: "LINEA",
        executableStepCount: 1,
        quotePlanReady: true,
        submissionReady: true,
        maxSlippagePercent: "5",
      });

      const consent = await runSkillRuntimeConsent(["--confirm", "EXECUTE_REAL_SWAPS"], {
        env,
        tokenRegistry,
        nowUnixSeconds: 1_700_000_005,
      });
      const proof = consent["consentProof"] as string;
      expect(proof).toMatch(/^[A-Za-z0-9_-]{43,128}$/u);

      const execution = await runSkillRuntimeExecute(["--consent-proof", proof], {
        env,
        tokenRegistry,
        agentWallet: adapter,
        scanner,
        nowUnixSeconds: 1_700_000_010,
        promptByokPassword: async () => "my-local-byok-passphrase",
      });
      const job = execution["job"] as { sweepId: string; status: string };
      expect(job.status).toBe("running");

      const status = await runSkillRuntimeStatus(["--sweep-id", job.sweepId], {
        env,
        tokenRegistry,
        agentWallet: adapter,
        scanner,
        nowUnixSeconds: 1_700_000_020,
      });
      expect(status["job"]).toMatchObject({
        sweepId: job.sweepId,
        status: "completed",
      });
    } finally {
      authoritySpy.mockRestore();
    }
  });
});

function executePreviewArgs(): string[] {
  return [
    "--sweep-mode", "single-destination",
    "--source-chains", "8453",
    "--destination-chain", "8453",
    "--destination-symbol", "ETH",
    "--max-per-token-usd", "25",
    "--max-fee-per-operation-usd", "0.1",
    "--max-slippage", "5",
    "--native-gas-reserve-usd", "0.1",
    "--min-net-usd", "0",
  ];
}

function pendingPreviewToken(
  sessionStore: LocalPreviewSessionStore,
  nowUnixSeconds = 1_001,
  mode: "quote" | "inventory" = "quote",
): string {
  const token = mode === "inventory"
    ? sessionStore.singleInventoryToken(nowUnixSeconds)
    : sessionStore.singlePendingConsentToken(nowUnixSeconds);
  expect(token).toMatch(/^preview_[A-Za-z0-9_-]{43}$/u);
  return token;
}

async function authorizePreview(
  previewIntentToken: string,
  dependencies: {
    env: NodeJS.ProcessEnv;
    tokenRegistry: ReturnType<typeof signedRegistry>;
    sessionStore: LocalPreviewSessionStore;
  },
  nowUnixSeconds: number,
): Promise<string> {
  const result = await runSkillRuntimeConsent([
    "--preview-intent-token", previewIntentToken,
    "--confirm", "EXECUTE_REAL_SWAPS",
  ], {
    ...dependencies,
    nowUnixSeconds,
  });
  const authorization = result["authorization"] as Record<string, unknown>;
  expect(authorization).not.toHaveProperty("previewHash");
  expect(authorization).not.toHaveProperty("tokenRegistryHash");
  return result["consentProof"] as string;
}

function mockAgentWallet(
  calls: { execute: number; quote?: number; address?: number } = { execute: 0 },
): AgentWalletLiveGateway {
  return {
    assertExecutionCapability: async () => undefined,
    walletAddress: async () => {
      calls.address = (calls.address ?? 0) + 1;
      return "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    },
    authStatus: async () => "status: AUTHENTICATED\n",
    initShow: async () => "walletMode: byok\ntradingMode:\nmnemonicEncrypted: true\n",
    walletBalance: async () => "",
    quoteSwap: async (input: QuoteSwapInput): Promise<AgentWalletQuote> => {
      calls.quote = (calls.quote ?? 0) + 1;
      return {
      quoteId: "private-runtime-quote-handle",
      fromSymbol: input.fromSymbol,
      toSymbol: input.toSymbol,
      fromChainId: input.fromChainId,
      toChainId: input.toChainId,
      amount: input.amount,
      slippagePercent: input.slippagePercent,
      expectedOutputAmount: "0.0005",
      destAssetAmountRaw: "500000000000000",
      minDestAssetAmountRaw: "497500000000000",
      estimatedFeesUsd: "0.01",
      raw: "destAssetAmount: 500000000000000\nminDestAssetAmount: 497500000000000\nusd: \"0.01\"\n",
      };
    },
    executeQuote: async () => {
      calls.execute += 1;
      return { status: "COMPLETED", intent: "Controlled runtime swap" };
    },
    watchRequest: async () => {
      throw new Error("watch must not run during Preview");
    },
    swapStatus: async () => "status: COMPLETED\n",
  };
}

function preflightEnv(): NodeJS.ProcessEnv {
  return skillExecuteEnv({
    SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "test-local-state-key",
    SWEEP_DUST_PREVIEW_INTENT_SECRET: "test-preview-secret",
    SWEEP_DUST_PREVIEW_SESSION_DIR: "configured-preview-state",
    SWEEP_DUST_SQLITE_PATH: "configured-state.sqlite",
    SWEEP_DUST_RUNTIME_BINDING_SHA256: runtimeBindingHash,
  });
}

function skillExecuteEnv(env: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...env,
    MM_PASSWORD: "test-only-encrypted-byok-runtime-password",
    SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: existingWalletLocalRiskAcknowledgment,
  };
}

function signedRegistry() {
  const loaded = loadTokenRegistryWithMetadata(join(process.cwd(), "config", "token-registry.json"));
  return {
    ...loaded,
    metadata: {
      ...loaded.metadata,
      signature: {
        verified: true,
        alg: "ed25519" as const,
        registrySha256: loaded.metadata.sha256,
      },
    },
  };
}

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "sweep-dust-runtime-preview-"));
  temporaryDirectories.push(directory);
  return directory;
}
