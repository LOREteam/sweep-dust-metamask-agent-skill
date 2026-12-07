import type { AgentWalletQuoteStrategy } from "../agentWallet/quoteStrategy.js";

export type HexAddress = `0x${string}`;
export type HexData = `0x${string}`;
export type DecimalString = string;
export type HumanAmountString = DecimalString;
export type UsdAmountString = DecimalString;
export type SweepMode = "single-destination" | "per-chain-native";

export interface ChainConfig {
  chainId: number;
  name: string;
  rpcUrlEnv: string;
  readonlyRpcFallbackUrl?: string;
  readonlyRpcFallbackUrls?: string[];
  nativePriceCoingeckoId?: string;
  nativeTokenSymbol: string;
  nativeTokenSlip44: string;
  aliases: string[];
  agentWalletBalanceDiscoverySafe: boolean;
  agentWalletNativeBalanceDiscoverySafe: boolean;
  executionSafe: true;
}

export interface TokenMetadata {
  chainId: number;
  token: HexAddress;
  symbol: string;
  decimals: number;
  riskLevel?: RiskLevel;
  riskReasons?: string[];
  executableByDefault?: boolean;
  governance?: TokenGovernanceMetadata;
}

export interface TokenGovernanceMetadata {
  reviewedAt: string;
  reviewer: string;
  evidence: string[];
  rollbackTrigger: string;
}

export interface TokenFilter {
  chainId: number;
  token: HexAddress;
}

export interface UserSweepRequest {
  userAccount: HexAddress;
  sweepMode?: SweepMode;
  sourceChainIds: number[];
  nativeGasFundingChainIds?: number[];
  destinationChainId?: number;
  destinationAsset?: HexAddress | "native";
  destinationSymbol?: string;
  minDustUsdPerToken?: UsdAmountString;
  maxDustUsdPerToken: UsdAmountString;
  minNetProfitUsd: UsdAmountString;
  maxTotalSweepUsd: UsdAmountString;
  maxGasAndFeesUsd: UsdAmountString;
  maxTotalFeesUsd?: UsdAmountString;
  allowUneconomicSwaps?: boolean;
  nativeGasReserveUsd?: UsdAmountString;
  policyTtlSeconds?: number;
  expiryUnixSeconds: number;
  bridgingAllowed: boolean;
  riskMode: "safe-only" | "include-unknown";
  quoteStrategy?: AgentWalletQuoteStrategy;
}

type NormalizedUserSweepRequestBase = UserSweepRequest & {
  sourceChainIds: number[];
};

export type SingleDestinationUserSweepRequest = NormalizedUserSweepRequestBase & {
  sweepMode?: "single-destination";
  destinationChainId: number;
  destinationAsset: HexAddress | "native";
  destinationSymbol: string;
};

export type PerChainNativeUserSweepRequest = NormalizedUserSweepRequestBase & {
  sweepMode: "per-chain-native";
  destinationChainId?: never;
  destinationAsset?: never;
  destinationSymbol?: never;
};

export type NormalizedUserSweepRequest =
  | SingleDestinationUserSweepRequest
  | PerChainNativeUserSweepRequest;

export interface TokenPermission {
  chainId: number;
  token: HexAddress;
  symbol: string;
  decimals: number;
  maxAmountRaw: bigint;
  maxUsdValue: UsdAmountString;
}

export interface RouterPermission {
  chainId: number;
  router: HexAddress;
  allowedSelectors: HexData[];
}

export interface BridgePermission {
  sourceChainId: number;
  destinationChainId: number;
  bridge: HexAddress;
  allowedSelectors: HexData[];
}

export interface ExpiryConfig {
  validAfterUnixSeconds: number;
  validUntilUnixSeconds: number;
  maxExecutions: number;
}

interface SweepPolicyBase {
  userAccount: HexAddress;
  recipient: HexAddress;
  sweepMode?: SweepMode;
  sourceChainIds: number[];
  nativeGasFundingChainIds: number[];
  tokenPermissions: TokenPermission[];
  routerPermissions: RouterPermission[];
  bridgePermissions: BridgePermission[];
  maxTotalSweepUsd: UsdAmountString;
  maxGasAndFeesUsd: UsdAmountString;
  maxTotalFeesUsd?: UsdAmountString;
  minNetProfitUsd: UsdAmountString;
  allowUneconomicSwaps?: boolean;
  quoteStrategy?: AgentWalletQuoteStrategy;
  expiry: ExpiryConfig;
}

export type SingleDestinationSweepPolicy = SweepPolicyBase & {
  sweepMode?: "single-destination";
  destinationChainId: number;
  destinationAsset: HexAddress | "native";
  destinationSymbol: string;
};

export type PerChainNativeSweepPolicy = SweepPolicyBase & {
  sweepMode: "per-chain-native";
  destinationChainId?: never;
  destinationAsset?: never;
  destinationSymbol?: never;
};

export type SweepPolicy =
  | SingleDestinationSweepPolicy
  | PerChainNativeSweepPolicy;

export type RawBalanceUnavailableReason =
  | "balance_of_unavailable"
  | "decimals_unavailable"
  | "decimals_and_balance_of_unavailable"
  | "displayed_amount_rounds_to_zero"
  | "metadata_resolver_unavailable"
  | "deferred_until_quote";

export interface DustBalance {
  chainId: number;
  token: HexAddress;
  symbol: string;
  decimals: number;
  balanceRaw: bigint;
  rawBalanceState?: "resolved" | "unavailable";
  rawBalanceUnavailableReason?: RawBalanceUnavailableReason;
  executionEvidenceState?: "verified" | "unverified";
  executionEvidenceUnavailableReason?: "discovery_valuation_unverified";
  humanAmount: HumanAmountString;
  usdValue: UsdAmountString;
  isDust: boolean;
}

export interface NativeBalance {
  chainId: number;
  symbol: string;
  amount: HumanAmountString;
  usdValue: UsdAmountString;
  assetId: string;
  amountRaw?: string;
  nativePriceUsd?: UsdAmountString;
}

export interface BalanceScanCoverage {
  requestedChainIds: number[];
  completedChainIds: number[];
  failedChainIds: number[];
  uncoveredChainIds: number[];
  complete: boolean;
}

export type RiskLevel = "safe" | "unknown" | "suspicious" | "spam" | "unsellable";
export type TokenExecutionEligibility = "AUTO_ELIGIBLE" | "TECHNICALLY_UNAVAILABLE" | "HARD_BLOCKED";

export interface TokenRiskAssessment {
  chainId: number;
  token: HexAddress;
  level: RiskLevel;
  reasons: string[];
  executableByDefault: boolean;
  executionEligibility?: TokenExecutionEligibility;
}

export interface AgentWalletQuote {
  quoteId: string;
  fromSymbol: string;
  toSymbol: string;
  buyDecimals?: number;
  fromAssetId?: string;
  toAssetId?: string;
  fromChainId: number;
  toChainId: number;
  amount: HumanAmountString;
  slippagePercent?: HumanAmountString;
  expectedOutputAmount?: HumanAmountString;
  destAssetAmountRaw?: string;
  minDestAssetAmountRaw?: string;
  sourceUsdValue?: UsdAmountString;
  estimatedFeesUsd?: UsdAmountString;
  providerExpiresAtUnixSeconds?: number;
  quoteStrategy?: AgentWalletQuoteStrategy;
  selection?: AgentWalletQuoteSelection;
  gasEconomics?: AgentWalletGasEconomics;
  raw: string;
}

export interface AgentWalletQuoteSelection {
  mode: "all-quotes";
  candidateCount: number;
  selectedIndex: number;
  candidateSetHash: string;
  selectedRouteHash: string;
  appliedStrategy: AgentWalletQuoteStrategy;
}

export interface AgentWalletGasEconomics {
  paymentMode: "native" | "gas-included" | "gasless-relay";
  gasSponsored: boolean;
  gasIncluded: boolean;
  gasIncluded7702: boolean;
  sourceAssetHash: string;
  totalSourceAmountRaw: string;
  swapSourceAmountRaw: string;
  feeUsdCoverage: "complete" | "network-fee-unpriced";
  serviceFeeUsd: UsdAmountString;
  gaslessRelayFeeUsd: UsdAmountString;
  networkFee?: {
    amount: HumanAmountString;
    symbol: string;
    usd?: UsdAmountString;
  };
  serviceFeeToken?: AgentWalletFeeToken;
  feeToken?: AgentWalletFeeToken;
}

export interface AgentWalletFeeToken {
  chainId: number;
  symbol: string;
  decimals: number;
  amountRaw: string;
  amount: HumanAmountString;
  usd: UsdAmountString;
  assetHash: string;
}

export interface AgentWalletPendingRequest {
  pollingId?: string;
  status:
    | "PENDING"
    | "AWAITING_MFA"
    | "BROADCASTED"
    | "APPROVED"
    | "CONFIRMED"
    | "REJECTED"
    | "FAILED"
    | "EXPIRED"
    | "COMPLETED";
  intent: string;
}

export interface NormalizedQuote {
  provider: "metamask-agent-wallet";
  chainId: number;
  sellToken: HexAddress | "native";
  sellSymbol: string;
  buyToken: HexAddress | "native";
  buySymbol: string;
  buyDecimals?: number;
  sellAmountRaw: bigint;
  sellAmountHuman: HumanAmountString;
  minBuyAmountRaw: bigint;
  sourceUsdValue?: UsdAmountString;
  estimatedFeesUsd: UsdAmountString;
  valueRaw: bigint;
  estimatedGasRaw: bigint;
  expiresAtUnixSeconds: number;
  agentWalletQuoteId: string;
  slippagePercent?: HumanAmountString;
  quoteStrategy?: AgentWalletQuoteStrategy;
  selection?: AgentWalletQuoteSelection;
  gasEconomics?: AgentWalletGasEconomics;
  requiresApproval?: boolean;
  spender?: HexAddress;
  target?: HexAddress;
  data?: HexData;
  selector?: HexData;
  recipient?: HexAddress;
  raw: string;
}

export type SweepStep = SwapStep | BridgeStep | GasTopUpStep | NativeBridgeStep;

export interface SwapStep {
  type: "swap";
  chainId: number;
  balance: DustBalance;
  quote: NormalizedQuote;
  routeRole?: "source_native_consolidation";
}

export interface BridgeStep {
  type: "bridge";
  sourceChainId: number;
  destinationChainId: number;
  balance: DustBalance;
  quote: NormalizedQuote;
}

export interface GasTopUpStep {
  type: "gas_top_up";
  sourceChainId: number;
  destinationChainId: number;
  fromSymbol: string;
  toSymbol: string;
  amountHuman: HumanAmountString;
  estimatedUsdValue: UsdAmountString;
  targetReserveUsd?: UsdAmountString;
  postExecutionReserveUsd?: UsdAmountString;
  dependentFeesUsd?: UsdAmountString;
  currentNativeUsdValue?: UsdAmountString;
  reserveShortfallUsd?: UsdAmountString;
  safetyBufferBps?: number;
  quote: NormalizedQuote;
}
export interface NativeBridgeStep {
  type: "native_bridge";
  sourceChainId: number;
  destinationChainId: number;
  fromSymbol: string;
  toSymbol: string;
  amountHuman: HumanAmountString;
  estimatedUsdValue: UsdAmountString;
  quote: NormalizedQuote;
  routeRole?: "source_native_consolidation";
}

export type AdmissionVerdict = "AUTO_ELIGIBLE" | "TECHNICALLY_UNAVAILABLE" | "HARD_BLOCKED";

export type SkipReasonCode = "risk" | "no_quote" | "not_profitable" | "policy" | "execution" | "unsupported";

export interface SkipReason {
  chainId: number;
  token: HexAddress;
  symbol: string;
  code: SkipReasonCode;
  reason: string;
  diagnosticCode?: string;
  diagnosticDetails?: Record<string, string>;
  admission?: AdmissionVerdict;
}

export interface SweepPlan {
  settingsHash?: string;
  policy: SweepPolicy;
  steps: SweepStep[];
  skipped: SkipReason[];
  expectedDestinationAmountRaw: bigint;
  expectedNetProfitUsd: UsdAmountString;
  localGasSufficiencyChainIds?: number[];
  sourceNativeFallbackDiagnostics?: SourceNativeFallbackDiagnostics;
}

export type SourceNativeFallbackRejectionCode =
  | "deadline"
  | "unsupported_chain"
  | "local_quote_failed"
  | "local_quote_route_mismatch"
  | "local_quote_output_invalid"
  | "local_quote_fee_invalid"
  | "local_quote_gas_economics_invalid"
  | "local_quote_economics_binding_invalid"
  | "local_quote_network_fee_unpriced"
  | "local_quote_parse_failed"
  | "local_fee_cap"
  | "local_zero_output"
  | "no_local_swaps"
  | "bridge_quote_failed"
  | "bridge_quote_route_mismatch"
  | "bridge_quote_output_invalid"
  | "bridge_quote_fee_invalid"
  | "bridge_quote_gas_economics_invalid"
  | "bridge_quote_economics_binding_invalid"
  | "bridge_quote_network_fee_unpriced"
  | "bridge_quote_parse_failed"
  | "bridge_fee_cap"
  | "bridge_zero_output"
  | "non_positive_net"
  | "min_net_not_met";

export interface SourceNativeFallbackDiagnostics {
  attemptedGroupCount: number;
  acceptedGroupCount: number;
  rejectionCodeCounts: Partial<Record<SourceNativeFallbackRejectionCode, number>>;
}

export interface SweepExecutionResult {
  status: "completed" | "partially_completed" | "failed" | "expired" | "cancelled";
  transactionHashes: HexData[];
  userOperationHashes: HexData[];
  agentWalletQuoteIds: string[];
  completedAgentWalletQuoteIds?: string[];
  pollingIds: string[];
  finalDestinationAmountRaw?: bigint;
  assetOutcomes?: SweepAssetExecutionOutcome[];
  skipped: SkipReason[];
  errors: string[];
  executionStateUncertain?: boolean;
  executionGroupTotalCount?: number;
  executionGroupCompletedCount?: number;
  executionGroupFailedCount?: number;
  executionGroupRemainingCount?: number;
}

export type SweepAssetExecutionOutcomeStatus = "completed" | "submitted" | "failed" | "skipped";

export interface SweepAssetExecutionOutcome {
  status: SweepAssetExecutionOutcomeStatus;
  chainId: number;
  symbol: string;
  stepType?: SweepStep["type"];
  targetChainId?: number;
  targetSymbol?: string;
  estimatedUsdValue?: UsdAmountString;
  estimatedFeesUsd?: UsdAmountString;
  reasonCode?: SkipReasonCode | string;
  reason?: string;
}

export type AuditEventType =
  | "policy"
  | "scan"
  | "risk"
  | "quote"
  | "plan"
  | "executing"
  | "awaiting_mfa"
  | "completed"
  | "cancelled"
  | "failed";

export interface AuditEvent {
  id: string;
  timestampUnixSeconds: number;
  sweepId: string;
  type: AuditEventType;
  userVisibleMessage: string;
  metadata: Record<string, unknown>;
}
