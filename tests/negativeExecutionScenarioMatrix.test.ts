import { describe, expect, it } from "vitest";

import type { AgentWalletAdapter } from "../src/agentWallet/agentWalletAdapter.js";
import type {
  AgentWalletPendingRequest,
  AgentWalletQuote,
  DustBalance,
  HexAddress,
  SweepPlan,
  TokenMetadata,
} from "../src/domain/types.js";
import { InMemorySweepJobStore } from "../src/jobs/sweepJobStore.js";
import type { SweepPreview } from "../src/output/sweepPresenter.js";
import type { BalanceScanner } from "../src/scanner/scanner.js";
import { previewHash, previewSettingsHash } from "../src/security/previewIntent.js";
import {
  internalExecutionPlanForResult,
  runSweepPipeline,
  type SweepPipelineSettings,
} from "../src/service/sweepPipeline.js";
import { InMemoryStatusStore } from "../src/status/statusStore.js";

const account = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress;
const token = "0x1789e0043623282d5dcc7f213d703c6d8bafbb04" as HexAddress;
const registryHash = "a".repeat(64);

interface ScenarioContext {
  settings: SweepPipelineSettings;
  plan: SweepPlan;
  reviewedPreview: SweepPreview;
  balances: DustBalance[];
  registry: TokenMetadata[];
  expectedPreviewHash: string;
  tokenRegistryHash: string;
  refreshedMinBuyAmountRaw: string;
}

const scenarios: Array<{
  name: string;
  mutate: (context: ScenarioContext) => void;
  expectedReasonCode?: string;
}> = [
  { name: "destination chain drift", mutate: ({ settings }) => { settings.destinationChainId = 8453; } },
  { name: "source chain drift", mutate: ({ settings }) => { settings.sourceChainIds = [59144, 42161]; } },
  { name: "raw balance decrease", mutate: ({ balances }) => { balances[0]!.balanceRaw -= 1n; } },
  { name: "missing raw balance", mutate: ({ balances }) => { balances[0]!.balanceRaw = undefined as never; } },
  { name: "missing decimals", mutate: ({ balances }) => { balances[0]!.decimals = undefined as never; } },
  { name: "per-token cap drift", mutate: ({ settings }) => { settings.maxDustUsdPerToken = "0.1"; } },
  { name: "per-operation fee cap drift", mutate: ({ plan }) => { plan.policy.maxGasAndFeesUsd = "0.001"; } },
  { name: "maximum slippage drift", mutate: ({ settings }) => { settings.maxSlippagePercent = "10"; } },
  { name: "risk mode drift", mutate: ({ settings }) => { settings.riskMode = "include-unknown"; } },
  { name: "native reserve drift", mutate: ({ settings }) => { settings.nativeGasReserveUsd = "2"; } },
  {
    name: "fresh unsafe token verdict",
    mutate: ({ registry }) => {
      registry[0] = { ...registry[0]!, riskLevel: "spam", executableByDefault: false };
    },
  },
  { name: "preview hash mismatch", mutate: (context) => { context.expectedPreviewHash = "c".repeat(64); } },
  { name: "token registry hash mismatch", mutate: (context) => { context.tokenRegistryHash = "b".repeat(64); } },
  {
    name: "execution provider drift",
    mutate: ({ plan }) => {
      plan.steps[0]!.quote.provider = "relay" as never;
    },
  },
  {
    name: "service fee enabled after Preview",
    mutate: (context) => {
      context.reviewedPreview.guardModePolicy.serviceFee = {
        enabled: true,
        bps: "62.5",
        recipient: account,
        capUsd: "1",
      } as never;
      context.expectedPreviewHash = previewHash(context.reviewedPreview);
    },
  },
  {
    name: "expired quote requires a fresh Preview",
    mutate: (context) => {
      context.plan.steps[0]!.quote.expiresAtUnixSeconds = 999;
      context.refreshedMinBuyAmountRaw = "1";
    },
  },
  {
    name: "selected route drift",
    expectedReasonCode: "execution_plan_preview_mismatch",
    mutate: ({ plan, settings }) => {
      attachValidNativeQuoteSelection(plan);
      settings.quoteStrategy = ["cost"];
      plan.settingsHash = previewSettingsHash(settings);
      plan.steps[0]!.quote.selection!.selectedRouteHash = "d".repeat(64);
    },
  },
  {
    name: "quote strategy drift",
    expectedReasonCode: "execution_plan_preview_mismatch",
    mutate: ({ plan, settings }) => {
      attachValidNativeQuoteSelection(plan);
      settings.quoteStrategy = ["speed"];
      plan.steps[0]!.quote.quoteStrategy = ["speed"];
      plan.steps[0]!.quote.selection!.appliedStrategy = ["speed"];
      plan.policy.quoteStrategy = ["speed"];
      plan.settingsHash = previewSettingsHash(settings);
    },
  },
  {
    name: "gasless fee-token drift",
    expectedReasonCode: "fee_token_binding_invalid",
    mutate: ({ plan, settings }) => {
      attachValidGaslessQuoteSelection(plan);
      settings.quoteStrategy = ["cost"];
      plan.settingsHash = previewSettingsHash(settings);
      plan.steps[0]!.quote.gasEconomics!.feeToken!.assetHash = "f".repeat(64);
    },
  },
  {
    name: "quoted fee drift",
    expectedReasonCode: "execution_plan_preview_mismatch",
    mutate: ({ plan }) => {
      plan.steps[0]!.quote.estimatedFeesUsd = "0.006";
    },
  },
  {
    name: "quoted result drift",
    expectedReasonCode: "execution_plan_preview_mismatch",
    mutate: ({ plan }) => {
      plan.steps[0]!.quote.minBuyAmountRaw -= 1n;
    },
  },
  {
    name: "zero quoted output",
    mutate: ({ plan }) => {
      plan.steps[0]!.quote.minBuyAmountRaw = 0n;
      plan.steps[0]!.quote.valueRaw = 0n;
    },
  },
  {
    name: "raw calldata injection",
    mutate: ({ plan }) => { plan.steps[0]!.quote.data = "0xabcdef"; },
  },
  {
    name: "duplicate quote handle",
    mutate: ({ plan }) => { plan.steps.push(structuredClone(plan.steps[0]!)); },
  },
];

describe("negative execution scenario matrix", () => {
  for (const [index, scenario] of scenarios.entries()) {
    it(`${scenario.name} blocks before Agent Wallet execute`, async () => {
      const settings = defaultSettings();
      const registry = tokenRegistry();
      const reviewed = await runSweepPipeline({
        mode: "quote",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: true,
        settings,
        nowUnixSeconds: 1_000,
        scanner: scanner([dustBalance()]),
        agentWallet: fakeAgentWallet(),
        tokenRegistry: registry,
      });
      const context: ScenarioContext = {
        settings: structuredClone(settings),
        plan: structuredClone(internalExecutionPlanForResult(reviewed)),
        reviewedPreview: structuredClone(reviewed.preview),
        balances: [dustBalance()],
        registry: structuredClone(registry),
        expectedPreviewHash: previewHash(reviewed.preview),
        tokenRegistryHash: registryHash,
        refreshedMinBuyAmountRaw: "370246402438464",
      };
      scenario.mutate(context);
      let executeQuoteCalls = 0;
      const agentWallet = fakeAgentWallet({
        quoteSwap: async (input) => quoteResponse(input, context.refreshedMinBuyAmountRaw),
        executeQuote: async () => {
          executeQuoteCalls += 1;
          throw new Error("negative scenario reached executeQuote");
        },
      });

      let rejection: unknown;
      try {
        await runSweepPipeline({
          mode: "execute",
          allowDemoAccount: false,
          includeRaw: false,
          waitForMfa: true,
          settings: context.settings,
          nowUnixSeconds: 1_000,
          scanner: scanner(context.balances),
          agentWallet,
          statusStore: new InMemoryStatusStore(),
          jobStore: new InMemorySweepJobStore(() => 1_000),
          tokenRegistry: context.registry,
          tokenRegistryMetadata: signedRegistryMetadata(),
          tokenRegistryHash: context.tokenRegistryHash,
          sweepId: `negative-matrix-${index}`,
          previewIntentHash: `${(index + 1).toString(16).padStart(64, "0")}`,
          expectedPreviewHash: context.expectedPreviewHash,
          reviewedPlan: context.plan,
          reviewedPreview: context.reviewedPreview,
        });
      } catch (error) {
        rejection = error;
      }
      expect(rejection).toBeInstanceOf(Error);
      if (scenario.expectedReasonCode) {
        expect(rejection).toMatchObject({
          details: { reasonCode: scenario.expectedReasonCode },
        });
      }

      expect(executeQuoteCalls).toBe(0);
    });
  }
});

function defaultSettings(): SweepPipelineSettings {
  return {
    sweepMode: "single-destination",
    sourceChainIds: [59144],
    destinationChainId: 59144,
    destinationSymbol: "ETH",
    minDustUsdPerToken: "0",
    maxDustUsdPerToken: "5",
    minNetProfitUsd: "0",
    maxTotalSweepUsd: "20",
    maxGasAndFeesUsd: "3",
    nativeGasReserveUsd: "0.1",
    slippagePercent: "1",
    maxSlippagePercent: "5",
  };
}

function scanner(balances: DustBalance[]): BalanceScanner {
  return { scan: async () => balances };
}

function dustBalance(): DustBalance {
  return {
    chainId: 59144,
    token,
    symbol: "LINEA",
    decimals: 18,
    balanceRaw: 250_000_000_000_000_000_000n,
    humanAmount: "250",
    usdValue: "0.626065",
    isDust: true,
  };
}

function tokenRegistry(): TokenMetadata[] {
  return [{
    chainId: 59144,
    token,
    symbol: "LINEA",
    decimals: 18,
    riskLevel: "safe",
    riskReasons: ["Curated test token"],
    executableByDefault: true,
    governance: {
      reviewedAt: "2026-07-22",
      reviewer: "negative-matrix",
      evidence: ["Deterministic fixture"],
      rollbackTrigger: "Disable fixture if assumptions change",
    },
  }];
}

function signedRegistryMetadata() {
  return {
    sourcePath: "in-memory",
    sha256: registryHash,
    tokenCount: 1,
    signature: { verified: true },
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
    walletAddress: async () => account,
    authStatus: async () => "authenticated: true\n",
    initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
    quoteSwap: async (input) => quoteResponse(input, "370246402438464"),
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

function quoteResponse(
  input: Parameters<AgentWalletAdapter["quoteSwap"]>[0],
  minBuyAmountRaw: string,
): AgentWalletQuote {
  return {
    quoteId: "quote-1",
    fromSymbol: input.fromSymbol,
    toSymbol: input.toSymbol,
    fromChainId: input.fromChainId,
    toChainId: input.toChainId,
    amount: input.amount,
    slippagePercent: input.slippagePercent,
    raw: `quoteId: quote-1
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "${minBuyAmountRaw}"
  feeData:
    metabridge:
      usd: "0.005510701965815235"
`,
  };
}

function attachValidNativeQuoteSelection(plan: SweepPlan): void {
  const quote = plan.steps[0]!.quote;
  plan.policy.quoteStrategy = ["cost"];
  quote.quoteStrategy = ["cost"];
  quote.selection = {
    mode: "all-quotes",
    candidateCount: 2,
    selectedIndex: 0,
    candidateSetHash: "b".repeat(64),
    selectedRouteHash: "c".repeat(64),
    appliedStrategy: ["cost"],
  };
  quote.gasEconomics = {
    paymentMode: "native",
    gasSponsored: false,
    gasIncluded: false,
    gasIncluded7702: false,
    sourceAssetHash: "d".repeat(64),
    totalSourceAmountRaw: quote.sellAmountRaw.toString(),
    swapSourceAmountRaw: quote.sellAmountRaw.toString(),
    feeUsdCoverage: "network-fee-unpriced",
    serviceFeeUsd: quote.estimatedFeesUsd,
    gaslessRelayFeeUsd: "0",
    networkFee: {
      amount: "0.000001",
      symbol: "ETH",
    },
  };
}

function attachValidGaslessQuoteSelection(plan: SweepPlan): void {
  const quote = plan.steps[0]!.quote;
  const feeAmountRaw = 1_000_000_000_000_000_000n;
  plan.policy.quoteStrategy = ["cost"];
  quote.estimatedFeesUsd = "0.01";
  quote.quoteStrategy = ["cost"];
  quote.selection = {
    mode: "all-quotes",
    candidateCount: 2,
    selectedIndex: 0,
    candidateSetHash: "b".repeat(64),
    selectedRouteHash: "c".repeat(64),
    appliedStrategy: ["cost"],
  };
  quote.gasEconomics = {
    paymentMode: "gasless-relay",
    gasSponsored: false,
    gasIncluded: true,
    gasIncluded7702: true,
    sourceAssetHash: "e".repeat(64),
    totalSourceAmountRaw: quote.sellAmountRaw.toString(),
    swapSourceAmountRaw: (quote.sellAmountRaw - feeAmountRaw).toString(),
    feeUsdCoverage: "complete",
    serviceFeeUsd: "0",
    gaslessRelayFeeUsd: "0.01",
    feeToken: {
      chainId: quote.chainId,
      symbol: quote.sellSymbol,
      decimals: 18,
      amountRaw: feeAmountRaw.toString(),
      amount: "1",
      usd: "0.01",
      assetHash: "e".repeat(64),
    },
  };
}
