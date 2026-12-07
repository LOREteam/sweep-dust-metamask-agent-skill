import type {
  AgentWalletPendingRequest,
  AgentWalletQuote,
  HexAddress,
  HumanAmountString,
  SweepMode,
} from "../domain/types.js";
import type { AgentWalletQuoteStrategy } from "./quoteStrategy.js";

export interface QuoteSwapInput {
  fromSymbol: string;
  toSymbol: string;
  fromAssetId?: string;
  toAssetId?: string;
  sourceUsdValue?: string;
  amount: HumanAmountString;
  fromChainId: number;
  toChainId: number;
  slippagePercent: HumanAmountString;
  quoteStrategy?: AgentWalletQuoteStrategy;
}

export interface AgentWalletReadOnlyOptions {
  signal?: AbortSignal;
}

export interface AgentWalletExecuteOptions {
  signal?: AbortSignal;
  assertCanExecute?: () => void | Promise<void>;
  /** Latest absolute wall-clock instant at which a queued submission may start. */
  queueDeadlineUnixMilliseconds?: number;
}

export interface AgentWalletExecutionCapabilities {
  cliVersion?: "8.0.0" | "6.0.0" | "6.1.3";
  cliMajor?: number;
  quoteIdExecute: true;
  pollingIdWatch: true;
  quoteIdStatus: true;
  quoteStrategy: true;
  allQuotes: true;
  transferGasToken: true;
  smarterSwapRouting: boolean;
  gaslessSwap: boolean;
  atomicMultiTokenBatch: boolean;
  integratorServiceFee: false;
  approvalManagedByProvider?: boolean;
  allowanceCleanupSupported?: boolean;
}

interface AgentWalletExecuteBindingBase {
  previewIntentHash: string;
  tokenRegistryHash: string;
  executionProvider: "metamask-agent-wallet";
  serviceFee: {
    enabled: false;
    bps: "0";
    recipient: null;
    capUsd: "0";
  };
  userAccount: HexAddress;
  recipient: HexAddress;
  sweepMode: SweepMode;
  policyExpiresAtUnixSeconds: number;
  sourceChainIds: number[];
  nativeGasFundingChainIds: number[];
  tokenPermissions: Array<{
    chainId: number;
    token: HexAddress;
    maxAmountRaw: string;
    maxUsdValue: HumanAmountString;
  }>;
  nativeGasReserveUsd: HumanAmountString;
  maxTotalSweepUsd: HumanAmountString;
  maxDustUsdPerToken: HumanAmountString;
  maxGasAndFeesUsd: HumanAmountString;
  allowUneconomicSwaps: boolean;
  slippagePercent: HumanAmountString;
  maxSlippagePercent: HumanAmountString;
  quoteStrategy: AgentWalletQuoteStrategy;
}

export type AgentWalletExecuteBinding = AgentWalletExecuteBindingBase & (
  | {
    sweepMode: "single-destination";
    destinationChainId: number;
    destinationAsset: HexAddress | "native";
    destinationSymbol: string;
  }
  | {
    sweepMode: "per-chain-native";
  }
);

export interface AgentWalletStatusGateway {
  walletAddress(options?: AgentWalletReadOnlyOptions): Promise<HexAddress>;
  authStatus(options?: AgentWalletReadOnlyOptions): Promise<string>;
  initShow(options?: AgentWalletReadOnlyOptions): Promise<string>;
}

export interface AgentWalletBalanceGateway {
  walletBalance(chainIds: number[], currency?: string, options?: AgentWalletReadOnlyOptions): Promise<string>;
  tokenAssets?(assetIds: string[], options?: AgentWalletReadOnlyOptions): Promise<string>;
}

export interface AgentWalletQuoteGateway {
  quoteSwap(input: QuoteSwapInput, options?: AgentWalletReadOnlyOptions): Promise<AgentWalletQuote>;
}

export interface AgentWalletExecutionGateway {
  walletAddress(options?: AgentWalletReadOnlyOptions): Promise<HexAddress>;
  assertExecutionCapability?(): Promise<void>;
  executionCapabilities?(): Promise<AgentWalletExecutionCapabilities>;
  executeQuote(
    quoteId: string,
    binding: AgentWalletExecuteBinding,
    options?: AgentWalletExecuteOptions,
  ): Promise<AgentWalletPendingRequest>;
  watchRequest(pollingId: string): Promise<AgentWalletPendingRequest>;
  swapStatus(quoteId: string): Promise<string>;
}

export interface AgentWalletSweepGateway
  extends AgentWalletStatusGateway,
    AgentWalletQuoteGateway,
    AgentWalletExecutionGateway {}

export interface AgentWalletLiveGateway
  extends AgentWalletSweepGateway,
    AgentWalletBalanceGateway {}

// Stable skill boundary implemented by the controlled CLI today and a native host later.
export interface AgentWalletHost extends AgentWalletLiveGateway {}
