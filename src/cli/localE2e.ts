import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildDoctorReport } from "./doctor.js";
import { buildCliPreflight } from "./preflight.js";
import { assertExecutionConsent, parseCliOptions } from "../config/cliArgs.js";
import { SUPPORTED_CHAINS } from "../config/chains.js";
import { loadTokenRegistryWithMetadata } from "../config/tokenRegistry.js";
import { SweepDustError } from "../domain/errors.js";
import type { AgentWalletPendingRequest, AgentWalletQuote, DustBalance, HexAddress, NativeBalance } from "../domain/types.js";
import { InMemorySweepJobStore } from "../jobs/sweepJobStore.js";
import { StaticDemoScanner, type BalanceScanner } from "../scanner/scanner.js";
import { runSweepPipeline, type SweepPipelineSettings } from "../service/sweepPipeline.js";
import {
  createPersistentJobStore,
  createPersistentStatusStore,
  readPersistentAuditEvents,
} from "../storage/persistentStores.js";

type LocalE2eStatus = "pass" | "fail";

export interface LocalE2eScenarioResult {
  id: string;
  status: LocalE2eStatus;
  summary: Record<string, unknown>;
}

export interface LocalE2eReport {
  ok: boolean;
  generatedAtUnixSeconds: number;
  scenarios: LocalE2eScenarioResult[];
}

export async function runLocalE2eScenarios(
  env: NodeJS.ProcessEnv = process.env,
  nowUnixSeconds = Math.floor(Date.now() / 1_000),
): Promise<LocalE2eReport> {
  const scenarios = await Promise.all([
    scenario("doctor-report", () => doctorScenario(env)),
    scenario("preflight-quote-ready-execution-blocked", () => preflightScenario(env, nowUnixSeconds)),
    scenario("dry-run-demo-plan", () => dryRunScenario(env, nowUnixSeconds)),
    scenario("matrix-chain-59144-to-59144", () => matrixDryRunScenario(env, nowUnixSeconds, {
      sourceChainIds: [59144],
      destinationChainId: 59144,
      expectedSymbols: ["LINEA"],
    })),
    scenario("matrix-chain-42161-to-1", () => matrixDryRunScenario(env, nowUnixSeconds, {
      sourceChainIds: [42161],
      destinationChainId: 1,
      expectedSymbols: ["ARB"],
    })),
    scenario("matrix-chains-59144-42161-to-42161", () => matrixDryRunScenario(env, nowUnixSeconds, {
      sourceChainIds: [59144, 42161],
      destinationChainId: 42161,
      expectedSymbols: ["LINEA", "ARB"],
    })),
    scenario("matrix-chain-8453-to-8453", () => matrixDryRunScenario(env, nowUnixSeconds, {
      sourceChainIds: [8453],
      destinationChainId: 8453,
      expectedSymbols: ["USDC"],
    })),
    scenario("matrix-optimism-usdc-to-optimism-eth", () => matrixDryRunScenario(env, nowUnixSeconds, {
      sourceChainIds: [10],
      destinationChainId: 10,
      expectedSymbols: ["USDC"],
    })),
    scenario("matrix-polygon-usdc-to-polygon-pol", () => matrixDryRunScenario(env, nowUnixSeconds, {
      sourceChainIds: [137],
      destinationChainId: 137,
      expectedSymbols: ["USDC"],
    })),
    scenario("single-destination-all-supported-destinations", () => singleDestinationAllSupportedDestinationsScenario(env, nowUnixSeconds)),
    scenario("per-chain-native-base-usdc-to-base-eth", () => perChainNativeBaseScenario(env, nowUnixSeconds)),
    scenario("single-destination-base-usdc-to-base-eth", () => singleDestinationSameChainBaseScenario(env, nowUnixSeconds)),
    scenario("per-chain-native-multi-source-no-bridge", () => perChainNativeMultiSourceScenario(env, nowUnixSeconds)),
    scenario("single-destination-source-native-fallback", () => sourceNativeFallbackSingleDestinationScenario(env, nowUnixSeconds)),
    scenario("native-gas-top-up-selected-value-not-capped", () => nativeGasTopUpSelectedValueNotCappedScenario(env, nowUnixSeconds)),
    scenario("native-gas-top-up-cumulative-funding", () => nativeGasTopUpCumulativeFundingScenario(env, nowUnixSeconds)),
    scenario("native-dust-bridge", () => nativeDustBridgeScenario(env, nowUnixSeconds)),
    scenario("sqlite-storage-persistence", () => sqliteStorageScenario(env)),
    scenario("unsupported-chain-rejected", () => unsupportedChainScenario(env)),
    scenario("execute-consent-required", () => executeConsentScenario(env)),
    scenario("execute-demo-account-forbidden", () => executeDemoAccountScenario(env)),
  ]);

  return {
    ok: scenarios.every((item) => item.status === "pass"),
    generatedAtUnixSeconds: nowUnixSeconds,
    scenarios,
  };
}

async function sourceNativeFallbackSingleDestinationScenario(
  env: NodeJS.ProcessEnv,
  nowUnixSeconds: number,
): Promise<Record<string, unknown>> {
  const registry = loadTokenRegistryWithMetadata(env["SWEEP_DUST_TOKEN_REGISTRY_PATH"]);
  const result = await runSweepPipeline({
    mode: "quote",
    allowDemoAccount: false,
    includeRaw: false,
    waitForMfa: false,
    settings: {
      ...defaultSettings(),
      sourceChainIds: [137],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
      minNetProfitUsd: "0",
      maxGasAndFeesUsd: "3",
      nativeGasReserveUsd: "0.50",
      nativeMinBridgeUsd: "100",
    },
    nowUnixSeconds,
    scanner: sourceNativeFallbackScanner(),
    agentWallet: sourceNativeFallbackAgentWallet(),
    tokenRegistry: registry.tokens,
    env,
  });

  const swapSteps = result.preview.steps.filter((step) => step.type === "swap");
  const nativeBridgeSteps = result.preview.steps.filter((step) => step.type === "native_bridge");
  const fallbackDiagnostics = result.plan.sourceNativeFallbackDiagnostics;
  const tokenStillSkipped = result.preview.skipped.some((item) => item.symbol === "USDC");
  if (
    result.execute ||
    result.preview.steps.length !== 2 ||
    swapSteps.length !== 1 ||
    nativeBridgeSteps.length !== 1 ||
    swapSteps[0]?.chainId !== 137 ||
    swapSteps[0].buySymbol !== "POL" ||
    nativeBridgeSteps[0]?.sourceChainId !== 137 ||
    nativeBridgeSteps[0].destinationChainId !== 8453 ||
    fallbackDiagnostics?.attemptedGroupCount !== 1 ||
    fallbackDiagnostics.acceptedGroupCount !== 1 ||
    tokenStillSkipped
  ) {
    const stepTypes = result.preview.steps.map((step) => step.type).join(",");
    throw new SweepDustError(`single-destination source-native fallback did not build the expected local-swap plus bridge route: steps=${result.preview.steps.length}, types=${stepTypes}, swaps=${swapSteps.length}, nativeBridges=${nativeBridgeSteps.length}, skipped=${result.preview.skipped.length}, tokenStillSkipped=${tokenStillSkipped}, attempted=${fallbackDiagnostics?.attemptedGroupCount ?? 0}, accepted=${fallbackDiagnostics?.acceptedGroupCount ?? 0}`, "INVARIANT_FAILED", {
      execute: result.execute,
      stepCount: result.preview.steps.length,
      swapStepCount: swapSteps.length,
      nativeBridgeStepCount: nativeBridgeSteps.length,
      skippedCount: result.preview.skipped.length,
      tokenStillSkipped,
      fallbackDiagnostics,
    });
  }

  return {
    mode: result.mode,
    execute: result.execute,
    sweepMode: result.preview.policyScope.sweepMode,
    sourceChainIds: [137],
    destinationChainId: 8453,
    destinationSymbol: "ETH",
    executableStepCount: result.preview.steps.length,
    swapStepCount: swapSteps.length,
    nativeBridgeStepCount: nativeBridgeSteps.length,
    sourceNativeFallbackAttemptedGroupCount: fallbackDiagnostics.attemptedGroupCount,
    sourceNativeFallbackAcceptedGroupCount: fallbackDiagnostics.acceptedGroupCount,
    skippedCount: result.preview.skipped.length,
    tokenStillSkipped: false,
    tokenRegistryBound: true,
  };
}

async function nativeGasTopUpSelectedValueNotCappedScenario(
  env: NodeJS.ProcessEnv,
  nowUnixSeconds: number,
): Promise<Record<string, unknown>> {
  const registry = loadTokenRegistryWithMetadata(env["SWEEP_DUST_TOKEN_REGISTRY_PATH"]);
  const result = await runSweepPipeline({
    mode: "quote",
    allowDemoAccount: false,
    includeRaw: false,
    waitForMfa: false,
    settings: {
      ...defaultSettings(),
      sourceChainIds: [42161],
      destinationChainId: 59144,
      minNetProfitUsd: "0",
      maxTotalSweepUsd: "5",
    },
    nowUnixSeconds,
    scanner: nativeGasTopUpCapScanner(),
    agentWallet: quoteOnlyAgentWallet(),
    tokenRegistry: registry.tokens,
    env: {
      ...env,
      SWEEP_DUST_NATIVE_GAS_RESERVE_USD: "10",
    },
  });

  const gasTopUpStepCount = result.preview.steps.filter((step) => step.type === "gas_top_up").length;
  const dustExecutableStepCount = result.preview.steps.filter((step) => step.type === "bridge" || step.type === "swap").length;
  if (gasTopUpStepCount !== 1 || dustExecutableStepCount !== 1) {
    throw new SweepDustError("Native gas top-up scenario was blocked by the deprecated selected-value compatibility field", "INVARIANT_FAILED", {
      stepCount: result.preview.steps.length,
      gasTopUpStepCount,
      dustExecutableStepCount,
    });
  }

  return {
    mode: result.mode,
    execute: result.execute,
    executableStepCount: result.preview.steps.length,
    gasTopUpStepCount,
    dustExecutableStepCount,
    skippedCount: result.preview.skipped.length,
    deprecatedTotalCapBlocked: false,
    tokenRegistryBound: true,
  };
}

async function nativeGasTopUpCumulativeFundingScenario(
  env: NodeJS.ProcessEnv,
  nowUnixSeconds: number,
): Promise<Record<string, unknown>> {
  const registry = loadTokenRegistryWithMetadata(env["SWEEP_DUST_TOKEN_REGISTRY_PATH"]);
  const result = await runSweepPipeline({
    mode: "quote",
    allowDemoAccount: false,
    includeRaw: false,
    waitForMfa: false,
    settings: {
      ...defaultSettings(),
      sourceChainIds: [42161, 8453],
      destinationChainId: 59144,
      minNetProfitUsd: "0",
      maxTotalSweepUsd: "20",
      maxGasAndFeesUsd: "3",
      nativeGasReserveUsd: "0.50",
    },
    nowUnixSeconds,
    scanner: nativeGasTopUpCumulativeFundingScanner(),
    agentWallet: cumulativeFundingAgentWallet(),
    tokenRegistry: registry.tokens,
    env,
  });

  const gasTopUpStepCount = result.preview.steps.filter((step) => step.type === "gas_top_up").length;
  const dustExecutableStepCount = result.preview.steps.filter((step) => step.type !== "gas_top_up").length;
  const usedPlannedDestinationFunding = result.preview.steps.some((step) =>
    step.type === "gas_top_up" &&
    step.sourceChainId === 59144 &&
    step.destinationChainId === 8453
  );

  if (
    result.preview.steps.length !== 4 ||
    gasTopUpStepCount !== 2 ||
    dustExecutableStepCount !== 2 ||
    result.preview.skipped.length !== 0 ||
    !usedPlannedDestinationFunding
  ) {
    throw new SweepDustError("Native gas top-up cumulative funding scenario did not use planned destination inflow safely", "INVARIANT_FAILED", {
      stepCount: result.preview.steps.length,
      gasTopUpStepCount,
      dustExecutableStepCount,
      skippedCount: result.preview.skipped.length,
      usedPlannedDestinationFunding,
    });
  }

  return {
    mode: result.mode,
    execute: result.execute,
    executableStepCount: result.preview.steps.length,
    gasTopUpStepCount,
    dustExecutableStepCount,
    skippedCount: result.preview.skipped.length,
    usedPlannedDestinationFunding,
    tokenRegistryBound: true,
  };
}

async function nativeDustBridgeScenario(
  env: NodeJS.ProcessEnv,
  nowUnixSeconds: number,
): Promise<Record<string, unknown>> {
  const registry = loadTokenRegistryWithMetadata(env["SWEEP_DUST_TOKEN_REGISTRY_PATH"]);
  const result = await runSweepPipeline({
    mode: "quote",
    allowDemoAccount: false,
    includeRaw: false,
    waitForMfa: false,
    settings: {
      ...defaultSettings(),
      sourceChainIds: [42161],
      destinationChainId: 59144,
      minNetProfitUsd: "0",
      nativeGasReserveUsd: "0.50",
    },
    nowUnixSeconds,
    scanner: nativeDustBridgeScanner(),
    agentWallet: quoteOnlyAgentWallet(),
    tokenRegistry: registry.tokens,
    env,
  });

  const step = result.preview.steps[0];
  if (
    result.preview.steps.length !== 1 ||
    step?.type !== "native_bridge" ||
    step.sourceChainId !== 42161 ||
    step.destinationChainId !== 59144
  ) {
    throw new SweepDustError("Native dust bridge scenario did not produce the expected native_bridge step", "INVARIANT_FAILED", {
      steps: result.preview.steps,
    });
  }

  return {
    mode: result.mode,
    execute: result.execute,
    executableStepCount: result.preview.steps.length,
    stepType: step.type,
    sourceChainId: step.sourceChainId,
    destinationChainId: step.destinationChainId,
    estimatedUsdValue: step.estimatedUsdValue,
    tokenRegistryBound: true,
  };
}

async function perChainNativeBaseScenario(
  env: NodeJS.ProcessEnv,
  nowUnixSeconds: number,
): Promise<Record<string, unknown>> {
  const registry = loadTokenRegistryWithMetadata(env["SWEEP_DUST_TOKEN_REGISTRY_PATH"]);
  const result = await runSweepPipeline({
    mode: "quote",
    allowDemoAccount: false,
    includeRaw: false,
    waitForMfa: false,
    settings: {
      sweepMode: "per-chain-native",
      sourceChainIds: [8453],
      minDustUsdPerToken: "0",
      maxDustUsdPerToken: "5",
      minNetProfitUsd: "0",
      maxTotalSweepUsd: "20",
      maxGasAndFeesUsd: "3",
      nativeGasReserveUsd: "0.50",
    },
    nowUnixSeconds,
    scanner: perChainNativeBaseScanner(),
    agentWallet: quoteOnlyAgentWallet(),
    tokenRegistry: registry.tokens,
    env,
  });

  const swapSteps = result.preview.steps.filter((step) => step.type === "swap");
  const bridgeStepCount = result.preview.steps.filter((step) =>
    step.type === "bridge" || step.type === "native_bridge" || step.type === "gas_top_up"
  ).length;
  const step = swapSteps[0];

  if (
    result.execute ||
    result.preview.steps.length !== 1 ||
    swapSteps.length !== 1 ||
    bridgeStepCount !== 0 ||
    step?.chainId !== 8453 ||
    step.buySymbol !== "ETH" ||
    result.preview.destination !== undefined ||
    "destinationChainId" in result.preview.policyScope ||
    "destinationSymbol" in result.preview.policyScope
  ) {
    throw new SweepDustError(
      `per-chain-native local E2E did not keep the swap on the source chain: steps=${result.preview.steps.length}, swaps=${swapSteps.length}, bridges=${bridgeStepCount}, chain=${step?.chainId ?? "missing"}, buy=${step?.buySymbol ?? "missing"}`,
      "INVARIANT_FAILED",
      {
      execute: result.execute,
      stepCount: result.preview.steps.length,
      swapStepCount: swapSteps.length,
      bridgeStepCount,
      },
    );
  }

  return {
    mode: result.mode,
    execute: result.execute,
    sweepMode: result.preview.policyScope.sweepMode,
    sourceChainIds: [8453],
    executableStepCount: result.preview.steps.length,
    swapStepCount: swapSteps.length,
    bridgeStepCount,
    chainId: step.chainId,
    buySymbol: step.buySymbol,
    hiddenDestination: false,
    skippedCount: result.preview.skipped.length,
    tokenRegistryBound: true,
  };
}

async function singleDestinationSameChainBaseScenario(
  env: NodeJS.ProcessEnv,
  nowUnixSeconds: number,
): Promise<Record<string, unknown>> {
  const registry = loadTokenRegistryWithMetadata(env["SWEEP_DUST_TOKEN_REGISTRY_PATH"]);
  const result = await runSweepPipeline({
    mode: "quote",
    allowDemoAccount: false,
    includeRaw: false,
    waitForMfa: false,
    settings: {
      ...defaultSettings(),
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
      minNetProfitUsd: "0",
      nativeGasReserveUsd: "0.50",
    },
    nowUnixSeconds,
    scanner: perChainNativeBaseScanner(),
    agentWallet: quoteOnlyAgentWallet(),
    tokenRegistry: registry.tokens,
    env,
  });

  const swapSteps = result.preview.steps.filter((step) => step.type === "swap");
  const bridgeStepCount = result.preview.steps.filter((step) =>
    step.type === "bridge" || step.type === "native_bridge" || step.type === "gas_top_up"
  ).length;
  const step = swapSteps[0];
  const fallbackDiagnostics = result.plan.sourceNativeFallbackDiagnostics;

  if (
    result.execute ||
    result.preview.steps.length !== 1 ||
    swapSteps.length !== 1 ||
    bridgeStepCount !== 0 ||
    step?.chainId !== 8453 ||
    step.buySymbol !== "ETH" ||
    result.preview.destination?.chainId !== 8453 ||
    result.preview.destination.symbol !== "ETH" ||
    result.preview.policyScope.destinationChainId !== 8453 ||
    result.preview.policyScope.destinationSymbol !== "ETH" ||
    fallbackDiagnostics !== undefined
  ) {
    throw new SweepDustError(
      `single-destination same-chain E2E did not stay as one local swap: steps=${result.preview.steps.length}, swaps=${swapSteps.length}, bridges=${bridgeStepCount}, chain=${step?.chainId ?? "missing"}, buy=${step?.buySymbol ?? "missing"}`,
      "INVARIANT_FAILED",
      {
        execute: result.execute,
        stepCount: result.preview.steps.length,
        swapStepCount: swapSteps.length,
        bridgeStepCount,
        hasFallbackDiagnostics: fallbackDiagnostics !== undefined,
      },
    );
  }

  return {
    mode: result.mode,
    execute: result.execute,
    sweepMode: result.preview.policyScope.sweepMode,
    sourceChainIds: [8453],
    destinationChainId: 8453,
    destinationSymbol: "ETH",
    executableStepCount: result.preview.steps.length,
    swapStepCount: swapSteps.length,
    bridgeStepCount,
    chainId: step.chainId,
    buySymbol: step.buySymbol,
    sourceNativeFallbackAttemptedGroupCount: 0,
    skippedCount: result.preview.skipped.length,
    tokenRegistryBound: true,
  };
}

async function singleDestinationAllSupportedDestinationsScenario(
  env: NodeJS.ProcessEnv,
  nowUnixSeconds: number,
): Promise<Record<string, unknown>> {
  const destinations = SUPPORTED_CHAINS.filter((chain) => chain.executionSafe);
  const destinationChainIds: number[] = [];
  const destinationSymbols: string[] = [];

  for (const destination of destinations) {
    const summary = await matrixDryRunScenario(env, nowUnixSeconds, {
      sourceChainIds: [59144],
      destinationChainId: destination.chainId,
      expectedSymbols: ["LINEA"],
    });
    if (
      summary["execute"] !== false ||
      summary["destinationChainId"] !== destination.chainId ||
      summary["destinationSymbol"] !== destination.nativeTokenSymbol
    ) {
      throw new SweepDustError("Single-destination supported destination matrix did not bind the explicit destination", "INVARIANT_FAILED", {
        destinationChainId: destination.chainId,
      });
    }
    destinationChainIds.push(destination.chainId);
    destinationSymbols.push(destination.nativeTokenSymbol);
  }

  return {
    mode: "dry-run",
    execute: false,
    sweepMode: "single-destination",
    destinationCount: destinationChainIds.length,
    destinationChainIds,
    destinationSymbols,
    hiddenDestination: false,
  };
}

async function perChainNativeMultiSourceScenario(
  env: NodeJS.ProcessEnv,
  nowUnixSeconds: number,
): Promise<Record<string, unknown>> {
  const registry = loadTokenRegistryWithMetadata(env["SWEEP_DUST_TOKEN_REGISTRY_PATH"]);
  const result = await runSweepPipeline({
    mode: "quote",
    allowDemoAccount: false,
    includeRaw: false,
    waitForMfa: false,
    settings: {
      sweepMode: "per-chain-native",
      sourceChainIds: [8453, 137],
      minDustUsdPerToken: "0",
      maxDustUsdPerToken: "5",
      minNetProfitUsd: "0",
      maxTotalSweepUsd: "20",
      maxGasAndFeesUsd: "3",
      nativeGasReserveUsd: "0.50",
    },
    nowUnixSeconds,
    scanner: perChainNativeMultiSourceScanner(),
    agentWallet: quoteOnlyAgentWallet(),
    tokenRegistry: registry.tokens,
    env,
  });

  const swapSteps = result.preview.steps.filter((step) => step.type === "swap");
  const bridgeStepCount = result.preview.steps.filter((step) =>
    step.type === "bridge" || step.type === "native_bridge" || step.type === "gas_top_up"
  ).length;
  const routePairs = swapSteps
    .map((step) => `${step.chainId}:${step.buySymbol}`)
    .sort();

  if (
    result.execute ||
    result.preview.steps.length !== 2 ||
    swapSteps.length !== 2 ||
    bridgeStepCount !== 0 ||
    JSON.stringify(routePairs) !== JSON.stringify(["137:POL", "8453:ETH"]) ||
    result.preview.destination !== undefined ||
    "destinationChainId" in result.preview.policyScope ||
    "destinationSymbol" in result.preview.policyScope
  ) {
    throw new SweepDustError("per-chain-native multi-source local E2E did not keep every route on its source chain", "INVARIANT_FAILED", {
      execute: result.execute,
      stepCount: result.preview.steps.length,
      swapStepCount: swapSteps.length,
      bridgeStepCount,
      routePairs,
    });
  }

  return {
    mode: result.mode,
    execute: result.execute,
    sweepMode: result.preview.policyScope.sweepMode,
    sourceChainIds: [8453, 137],
    executableStepCount: result.preview.steps.length,
    swapStepCount: swapSteps.length,
    bridgeStepCount,
    routePairs,
    hiddenDestination: false,
    skippedCount: result.preview.skipped.length,
    tokenRegistryBound: true,
  };
}

async function scenario(
  id: string,
  run: () => Promise<Record<string, unknown>> | Record<string, unknown>,
): Promise<LocalE2eScenarioResult> {
  try {
    return {
      id,
      status: "pass",
      summary: await run(),
    };
  } catch (error) {
    return {
      id,
      status: "fail",
      summary: {
        code: error instanceof SweepDustError ? error.code : "UNEXPECTED_ERROR",
        message: error instanceof Error ? error.message : "Unknown scenario failure",
      },
    };
  }
}

function doctorScenario(env: NodeJS.ProcessEnv): Record<string, unknown> {
  const report = buildDoctorReport(env);
  return {
    ok: report.ok,
    checkCount: report.checks.length,
    blockingChecks: report.checks
      .filter((check) => check.status === "block")
      .map((check) => check.id),
    warningChecks: report.checks
      .filter((check) => check.status === "warn")
      .map((check) => check.id),
  };
}

async function preflightScenario(
  env: NodeJS.ProcessEnv,
  nowUnixSeconds: number,
): Promise<Record<string, unknown>> {
  const registryEnv =
    env["SWEEP_DUST_TOKEN_REGISTRY_PATH"] ||
    env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH"] ||
    env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY"]
      ? env
      : {
        ...env,
        SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH: join(process.cwd(), "config", "token-registry-public.pem"),
      };
  const registry = loadTokenRegistryWithMetadata(
    registryEnv["SWEEP_DUST_TOKEN_REGISTRY_PATH"],
    undefined,
    registryEnv,
  );
  const result = await buildCliPreflight({
    agentWallet: readyAgentWallet(),
    jobStore: new InMemorySweepJobStore(() => nowUnixSeconds),
    env: {
      ...registryEnv,
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "guard-mode",
      SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "",
    },
    nowUnixSeconds,
    tokenRegistry: registry.tokens,
    tokenRegistrySignatureVerified: registry.metadata.signature.verified,
  });

  const executionAuthorityCheck = result.checks.find((check) => check.id === "execution-authority");
  const unexpectedBlockingChecks = result.checks
    .filter((check) => check.status === "block" && check.id !== "execution-authority")
    .map((check) => check.id);
  const quoteProvider = result.quoteProviders.find((provider) => provider.provider === "metamask-agent-wallet");
  const quoteReady = result.checks.some((check) => check.id === "quote-providers" && check.status === "pass")
    && quoteProvider?.configured === true;

  if (
    result.ready
    || executionAuthorityCheck?.status !== "block"
    || unexpectedBlockingChecks.length > 0
    || !quoteReady
    || quoteProvider?.executionMode !== "quote-only"
  ) {
    throw new SweepDustError("Local preflight did not preserve quote-only fail-closed readiness", "INVARIANT_FAILED", {
      unexpectedBlockingChecks,
      executionAuthorityStatus: executionAuthorityCheck?.status,
      executionMode: quoteProvider?.executionMode,
    });
  }

  return {
    ready: result.ready,
    executionAuthorityBlocked: true,
    quoteReady,
    providerExecutionMode: quoteProvider.executionMode,
    checkCount: result.checks.length,
    quoteProviderCount: result.quoteProviders.length,
    storageKind: "sqlite",
    tokenRegistryBound: typeof result.tokenRegistryHash === "string",
  };
}

async function dryRunScenario(
  env: NodeJS.ProcessEnv,
  nowUnixSeconds: number,
): Promise<Record<string, unknown>> {
  const registry = loadTokenRegistryWithMetadata(env["SWEEP_DUST_TOKEN_REGISTRY_PATH"]);
  const result = await runSweepPipeline({
    mode: "dry-run",
    allowDemoAccount: true,
    includeRaw: false,
    waitForMfa: false,
    settings: defaultSettings(),
    nowUnixSeconds,
    scanner: new StaticDemoScanner(),
    tokenRegistry: registry.tokens,
    env,
  });

  if (result.execute) {
    throw new SweepDustError("Local E2E dry-run unexpectedly entered execute mode", "INVARIANT_FAILED");
  }

  return {
    mode: result.mode,
    execute: result.execute,
    balanceCount: result.balances.length,
    executableStepCount: result.preview.steps.length,
    skippedCount: result.preview.skipped.length,
  };
}

async function matrixDryRunScenario(
  env: NodeJS.ProcessEnv,
  nowUnixSeconds: number,
  input: {
    sourceChainIds: number[];
    destinationChainId: number;
    expectedSymbols: string[];
  },
): Promise<Record<string, unknown>> {
  const registry = loadTokenRegistryWithMetadata(env["SWEEP_DUST_TOKEN_REGISTRY_PATH"]);
  const settings = {
    ...defaultSettings(),
    sourceChainIds: input.sourceChainIds,
    destinationChainId: input.destinationChainId,
    destinationSymbol: nativeSymbolForChainId(input.destinationChainId),
  };
  const result = await runSweepPipeline({
    mode: "dry-run",
    allowDemoAccount: true,
    includeRaw: false,
    waitForMfa: false,
    settings,
    nowUnixSeconds,
    scanner: new StaticDemoScanner(),
    tokenRegistry: registry.tokens,
    env,
  });
  const symbols = result.balances.map((balance) => balance.symbol).sort();

  if (result.execute) {
    throw new SweepDustError("Network/token matrix dry-run unexpectedly entered execute mode", "INVARIANT_FAILED");
  }
  if (JSON.stringify(symbols) !== JSON.stringify([...input.expectedSymbols].sort())) {
    throw new SweepDustError("Network/token matrix dry-run returned unexpected token symbols", "INVARIANT_FAILED", {
      expectedSymbols: input.expectedSymbols,
      symbols,
    });
  }

  return {
    mode: result.mode,
    execute: result.execute,
    sourceChainIds: input.sourceChainIds,
    destinationChainId: input.destinationChainId,
    destinationSymbol: settings.destinationSymbol,
    tokenSymbols: symbols,
    balanceCount: result.balances.length,
    executableStepCount: result.preview.steps.length,
    skippedCount: result.preview.skipped.length,
    tokenRegistryBound: true,
  };
}

function nativeSymbolForChainId(chainId: number): string {
  return SUPPORTED_CHAINS.find((chain) => chain.chainId === chainId)?.nativeTokenSymbol ?? "ETH";
}

function sqliteStorageScenario(env: NodeJS.ProcessEnv): Record<string, unknown> {
  const dir = mkdtempSync(join(tmpdir(), "sweep-local-e2e-sqlite-"));
  const paths = {
    statePath: join(dir, "state.json"),
    jobLogPath: join(dir, "jobs.jsonl"),
    auditLogPath: join(dir, "audit.jsonl"),
    sqlitePath: join(dir, "state.sqlite"),
  };
  const sqliteEnv: NodeJS.ProcessEnv = {
    ...env,
    SWEEP_DUST_STORAGE_KIND: "sqlite",
    SWEEP_DUST_SQLITE_PATH: paths.sqlitePath,
  };
  const secret = sqliteEnv["SWEEP_DUST_PREVIEW_INTENT_SECRET"] ?? "";
  const jobStore = createPersistentJobStore(paths, sqliteEnv);
  const statusStore = createPersistentStatusStore(paths, sqliteEnv);

  jobStore.create({
    sweepId: "local-e2e-sqlite",
    mode: "quote",
    idempotencyKey: "local-e2e-idempotency",
    previewIntentHash: "a".repeat(64),
    tokenRegistryHash: "b".repeat(64),
    userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
    sourceChainIds: [59144, 42161],
    destinationChainId: 59144,
    destinationSymbol: "ETH",
  });
  jobStore.update("local-e2e-sqlite", {
    status: "running",
    quoteIds: ["quote-local-e2e"],
  });
  statusStore.addEvent("local-e2e-sqlite", "quote", "Quote persisted", {
    providerCount: 2,
  });

  const reloadedJobStore = createPersistentJobStore(paths, sqliteEnv);
  const reloadedJob = reloadedJobStore.get("local-e2e-sqlite");
  const auditEvents = readPersistentAuditEvents(paths, "local-e2e-sqlite", sqliteEnv);

  if (!reloadedJob) {
    throw new SweepDustError("SQLite local E2E did not reload the persisted job", "INVARIANT_FAILED");
  }
  if (reloadedJobStore.findByIdempotencyKey("local-e2e-idempotency")?.sweepId !== reloadedJob.sweepId) {
    throw new SweepDustError("SQLite local E2E idempotency lookup failed", "INVARIANT_FAILED");
  }
  if (auditEvents.length !== 1) {
    throw new SweepDustError("SQLite local E2E did not reload the persisted audit event", "INVARIANT_FAILED", {
      auditEventCount: auditEvents.length,
    });
  }

  const summary = {
    storageKind: "sqlite",
    sqliteFileCreated: existsSync(paths.sqlitePath),
    reloadedJobMode: reloadedJob.mode,
    reloadedJobStatus: reloadedJob.status,
    quoteIds: reloadedJob.quoteIds.length,
    auditEventCount: auditEvents.length,
    leakedSecret: secret.length > 0 && JSON.stringify({ reloadedJob, auditEvents }).includes(secret),
  };

  if (!summary.sqliteFileCreated) {
    throw new SweepDustError("SQLite local E2E did not create the SQLite file", "INVARIANT_FAILED");
  }
  if (summary.leakedSecret) {
    throw new SweepDustError("SQLite local E2E leaked preview intent secret", "INVARIANT_FAILED");
  }

  return summary;
}

function unsupportedChainScenario(env: NodeJS.ProcessEnv): Record<string, unknown> {
  assertThrowsSweepDustError(() => {
    parseCliOptions(["node", "src/index.ts", "--dry-run", "--source-chains", "999999"], env);
  });
  return { rejected: true };
}

function executeConsentScenario(env: NodeJS.ProcessEnv): Record<string, unknown> {
  const options = parseCliOptions([
    "node",
    "src/index.ts",
    "--execute",
    "--sweep-mode",
    "single-destination",
    "--source-chains",
    "59144",
    "--destination-chain",
    "ethereum",
    "--destination-symbol",
    "ETH",
  ], env);
  assertThrowsSweepDustError(() => assertExecutionConsent(options));
  return { rejected: true };
}

function executeDemoAccountScenario(env: NodeJS.ProcessEnv): Record<string, unknown> {
  assertThrowsSweepDustError(() => {
    parseCliOptions([
      "node",
      "src/index.ts",
      "--execute",
      "--demo-account",
      "--sweep-mode",
      "single-destination",
      "--source-chains",
      "59144",
      "--destination-chain",
      "ethereum",
      "--destination-symbol",
      "ETH",
    ], env);
  });
  return { rejected: true };
}

function assertThrowsSweepDustError(run: () => unknown): void {
  try {
    run();
  } catch (error) {
    if (error instanceof SweepDustError) {
      return;
    }
    throw error;
  }
  throw new SweepDustError("Expected local E2E scenario to reject unsafe input", "INVARIANT_FAILED");
}

function readyAgentWallet() {
  return {
    walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
    authStatus: async () => "authenticated: true\n",
    initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
    executionCapabilities: async () => ({
      cliMajor: 5 as const,
      quoteIdExecute: true as const,
      pollingIdWatch: true as const,
      quoteIdStatus: true as const,
      quoteStrategy: true as const,
      allQuotes: true as const,
      transferGasToken: true as const,
      smarterSwapRouting: false as const,
      gaslessSwap: false as const,
      atomicMultiTokenBatch: false as const,
      integratorServiceFee: false as const,
    }),
  };
}

function quoteOnlyAgentWallet() {
  return {
    walletAddress: async () => "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress,
    authStatus: async () => "authenticated: true\n",
    initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
    quoteSwap: async (input: {
      fromSymbol: string;
      toSymbol: string;
      fromChainId: number;
      toChainId: number;
      amount: string;
    }): Promise<AgentWalletQuote> => {
      if (input.fromSymbol === "ETH" && input.toSymbol === "ETH") {
        return {
          quoteId: input.fromChainId === 42161 ? "local-e2e-native-dust" : "local-e2e-gas-top-up",
          fromSymbol: "ETH",
          toSymbol: "ETH",
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "5000000000000000"
  minDestAssetAmount: "4900000000000000"
  feeData:
    metabridge:
      usd: "0.02"
`,
        };
      }

      return {
        quoteId: "local-e2e-dust",
        fromSymbol: input.fromSymbol,
        toSymbol: input.toSymbol,
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
        amount: input.amount,
        raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
      };
    },
    executeQuote: async (): Promise<AgentWalletPendingRequest> => {
      throw new SweepDustError("Local E2E quote-only wallet must not execute quotes", "INVARIANT_FAILED");
    },
    watchRequest: async (): Promise<AgentWalletPendingRequest> => {
      throw new SweepDustError("Local E2E quote-only wallet must not watch requests", "INVARIANT_FAILED");
    },
    swapStatus: async (): Promise<string> => {
      throw new SweepDustError("Local E2E quote-only wallet must not read swap status", "INVARIANT_FAILED");
    },
  };
}

function sourceNativeFallbackAgentWallet() {
  return {
    ...quoteOnlyAgentWallet(),
    quoteSwap: async (input: {
      fromSymbol: string;
      toSymbol: string;
      fromChainId: number;
      toChainId: number;
      amount: string;
    }): Promise<AgentWalletQuote> => {
      if (input.fromChainId !== input.toChainId && input.fromSymbol !== "POL") {
        throw new Error("NO_QUOTES: No direct cross-chain dust quote returned");
      }
      if (input.fromSymbol === "POL" && input.toSymbol === "ETH") {
        return {
          quoteId: "local-e2e-source-native-bridge",
          fromSymbol: "POL",
          toSymbol: "ETH",
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "3000000000000000"
  minDestAssetAmount: "2900000000000000"
  feeData:
    metabridge:
      usd: "0.02"
`,
        };
      }
      return {
        quoteId: "local-e2e-source-native-local-swap",
        fromSymbol: input.fromSymbol,
        toSymbol: input.toSymbol,
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
        amount: input.amount,
        raw: `quote:
  destAssetAmount: "5000000000000000000"
  minDestAssetAmount: "4900000000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
      };
    },
  };
}

function cumulativeFundingAgentWallet() {
  return {
    ...quoteOnlyAgentWallet(),
    quoteSwap: async (input: {
      fromSymbol: string;
      toSymbol: string;
      fromChainId: number;
      toChainId: number;
      amount: string;
    }): Promise<AgentWalletQuote> => {
      if (input.fromSymbol === "ETH" && input.toSymbol === "ETH") {
        return {
          quoteId: `local-e2e-gas-top-up-${input.toChainId}`,
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "250000000000000"
  minDestAssetAmount: "240000000000000"
  feeData:
    metabridge:
      usd: "0.02"
`,
        };
      }

      return {
        quoteId: `local-e2e-dust-${input.fromChainId}`,
        fromSymbol: input.fromSymbol,
        toSymbol: input.toSymbol,
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
        amount: input.amount,
        raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
      };
    },
  };
}

function nativeGasTopUpCapScanner(): BalanceScanner {
  const arbBalance: DustBalance = {
    chainId: 42161,
    token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
    symbol: "ARB",
    decimals: 18,
    balanceRaw: 4_000_000_000_000_000_000n,
    humanAmount: "4",
    usdValue: "4",
    isDust: true,
  };
  const nativeBalances: NativeBalance[] = [
    {
      chainId: 42161,
      symbol: "ETH",
      amount: "0",
      usdValue: "0",
      assetId: "eip155:42161/slip44:60",
    },
    {
      chainId: 59144,
      symbol: "ETH",
      amount: "0.1",
      usdValue: "200",
      assetId: "eip155:59144/slip44:60",
    },
  ];

  return {
    scan: async (_account, chainIds) =>
      chainIds.includes(arbBalance.chainId) ? [arbBalance] : [],
    scanNativeBalances: async (_account, chainIds) =>
      nativeBalances.filter((balance) => chainIds.includes(balance.chainId)),
  };
}

function nativeGasTopUpCumulativeFundingScanner(): BalanceScanner {
  const balances: DustBalance[] = [
    {
      chainId: 42161,
      token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
      symbol: "ARB",
      decimals: 18,
      balanceRaw: 4_000_000_000_000_000_000n,
      humanAmount: "4",
      usdValue: "4",
      isDust: true,
    },
    {
      chainId: 8453,
      token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      symbol: "USDC",
      decimals: 6,
      balanceRaw: 4_000_000n,
      humanAmount: "4",
      usdValue: "4",
      isDust: true,
    },
  ];
  const nativeBalances: NativeBalance[] = [
    {
      chainId: 42161,
      symbol: "ETH",
      amount: "0",
      usdValue: "0",
      assetId: "eip155:42161/slip44:60",
    },
    {
      chainId: 8453,
      symbol: "ETH",
      amount: "0",
      usdValue: "0",
      assetId: "eip155:8453/slip44:60",
    },
    {
      chainId: 59144,
      symbol: "ETH",
      amount: "0.00075",
      usdValue: "1.50",
      assetId: "eip155:59144/slip44:60",
    },
  ];

  return {
    scan: async (_account, chainIds) =>
      balances.filter((balance) => chainIds.includes(balance.chainId)),
    scanNativeBalances: async (_account, chainIds) =>
      nativeBalances.filter((balance) => chainIds.includes(balance.chainId)),
  };
}

function nativeDustBridgeScanner(): BalanceScanner {
  const nativeBalances: NativeBalance[] = [
    {
      chainId: 42161,
      symbol: "ETH",
      amount: "0.01",
      usdValue: "2",
      assetId: "eip155:42161/slip44:60",
    },
    {
      chainId: 59144,
      symbol: "ETH",
      amount: "0.02",
      usdValue: "40",
      assetId: "eip155:59144/slip44:60",
    },
  ];

  return {
    scan: async () => [],
    scanNativeBalances: async (_account, chainIds) =>
      nativeBalances.filter((balance) => chainIds.includes(balance.chainId)),
  };
}

function sourceNativeFallbackScanner(): BalanceScanner {
  const balances: DustBalance[] = [
    {
      chainId: 137,
      token: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
      symbol: "USDC",
      decimals: 6,
      balanceRaw: 3_000_000n,
      humanAmount: "3",
      usdValue: "3",
      isDust: true,
    },
  ];
  const nativeBalances: NativeBalance[] = [
    {
      chainId: 137,
      symbol: "POL",
      amount: "4",
      usdValue: "1.20",
      assetId: "eip155:137/slip44:966",
    },
    {
      chainId: 8453,
      symbol: "ETH",
      amount: "0.01",
      usdValue: "20",
      assetId: "eip155:8453/slip44:60",
    },
  ];

  return {
    scan: async (_account, chainIds) =>
      balances.filter((balance) => chainIds.includes(balance.chainId)),
    scanNativeBalances: async (_account, chainIds) =>
      nativeBalances.filter((balance) => chainIds.includes(balance.chainId)),
  };
}

function perChainNativeBaseScanner(): BalanceScanner {
  const balances: DustBalance[] = [
    {
      chainId: 8453,
      token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      symbol: "USDC",
      decimals: 6,
      balanceRaw: 4_000_000n,
      humanAmount: "4",
      usdValue: "4",
      isDust: true,
    },
  ];
  const nativeBalances: NativeBalance[] = [
    {
      chainId: 8453,
      symbol: "ETH",
      amount: "0.01",
      usdValue: "20",
      assetId: "eip155:8453/slip44:60",
    },
  ];

  return {
    scan: async (_account, chainIds) =>
      balances.filter((balance) => chainIds.includes(balance.chainId)),
    scanNativeBalances: async (_account, chainIds) =>
      nativeBalances.filter((balance) => chainIds.includes(balance.chainId)),
  };
}

function perChainNativeMultiSourceScanner(): BalanceScanner {
  const balances: DustBalance[] = [
    {
      chainId: 8453,
      token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      symbol: "USDC",
      decimals: 6,
      balanceRaw: 4_000_000n,
      humanAmount: "4",
      usdValue: "4",
      isDust: true,
    },
    {
      chainId: 137,
      token: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
      symbol: "USDC",
      decimals: 6,
      balanceRaw: 3_000_000n,
      humanAmount: "3",
      usdValue: "3",
      isDust: true,
    },
  ];
  const nativeBalances: NativeBalance[] = [
    {
      chainId: 8453,
      symbol: "ETH",
      amount: "0.01",
      usdValue: "20",
      assetId: "eip155:8453/slip44:60",
    },
    {
      chainId: 137,
      symbol: "POL",
      amount: "4",
      usdValue: "1.20",
      assetId: "eip155:137/slip44:966",
    },
  ];

  return {
    scan: async (_account, chainIds) =>
      balances.filter((balance) => chainIds.includes(balance.chainId)),
    scanNativeBalances: async (_account, chainIds) =>
      nativeBalances.filter((balance) => chainIds.includes(balance.chainId)),
  };
}

function defaultSettings(): SweepPipelineSettings {
  return {
    sweepMode: "single-destination",
    sourceChainIds: [59144, 42161],
    destinationChainId: 1,
    destinationSymbol: "ETH",
    minDustUsdPerToken: "0",
    maxDustUsdPerToken: "5",
    minNetProfitUsd: "1",
    maxTotalSweepUsd: "20",
    maxGasAndFeesUsd: "3",
  };
}
