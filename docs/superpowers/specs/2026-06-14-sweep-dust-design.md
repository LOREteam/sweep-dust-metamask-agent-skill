# Sweep Dust Product Design

## Status

Historical design direction. Current v3 behavior is tracked in
`docs/goal-v3-agent-wallet-v6.md`, `docs/project-status.md`, and
`docs/api-contract.md`.

Current v3 update: ordinary users do not configure or approve a separate
aggregate total cap. The UI reports the selected Preview value as informational
review evidence, while internal legacy `maxTotalSweepUsd` fields remain only for
compatibility, audit binding, and older tests.

## Product Summary

Sweep Dust is a MetaMask wallet feature that lets a user consolidate small ERC-20 balances across selected EVM networks into a chosen destination asset and network. The user starts in MetaMask, selects source networks, thresholds, destination, expiry, and risk preferences, then signs one tightly constrained permission. A MetaMask agent can then scan, quote, simulate, swap, bridge when allowed, and report results asynchronously while staying inside the signed policy.

The product is a wallet-native permissioned intent executor, not a custodial backend bot.

## Strategic Direction: MetaMask-Native Dust Sweep Intent

The product direction is not "our external bot performs swaps for the user." The target is a MetaMask-native Dust Sweep Intent that can be embedded into MetaMask Extension and executed through MetaMask Agent Wallet boundaries.

The reference implementation should therefore model the exact wallet-native mechanics:

- A MetaMask Extension UX entry point: `Sweep dust`.
- User-selected source networks.
- User-selected minimum dust threshold.
- User-selected destination chain and destination token.
- Native gas reserve per source chain.
- Selected Preview value, max fees per operation, and slippage bounds.
- Full action preview before execution.
- One bounded approval rather than per-transaction prompts.
- A policy with TTL, value limits, fee limits, recipient allowlist, allowed chains, allowed tokens, and allowed DEX or bridge route classes.
- Route changes beyond tolerance require a new user approval.
- MetaMask Agent Wallet is the executable provider.
- External provider adapters are removed from the current MVP. Any future external execution requires a separate reviewed MetaMask-native binding design.

The MVP should read as a reference implementation for MetaMask and Consensys teams: local backend and local UI today, but every CLI-specific boundary must remain replaceable by a native MetaMask execution API tomorrow.

## Recommended Architecture

 The first implementation must use MetaMask Agent Wallet as the required execution and wallet-operation layer. The product should still be designed around constrained intent execution, but the practical execution path goes through Agent Wallet capabilities such as authentication, wallet mode, swap and bridge quotes, swap and bridge execution, async pending requests, Guard Mode MFA, policy editing, outflow limits, recipient allowlisting, and request/status polling.

The backend agent must not receive the user's main private key. It interacts with MetaMask Agent Wallet through a narrow adapter that wraps `mm` commands and parses structured output. The backend may request quotes, submit swaps or bridges, and watch pending wallet requests only after the sweep policy, risk checks, quote checks, and profitability checks pass.

MetaMask Smart Accounts and ERC-7715 Advanced Permissions remain the preferred long-term permission-enforcement layer for wallet-native integration. For this product iteration, Agent Wallet is the mandatory execution surface, while Smart Account or delegation support is treated as a hardening path rather than a replacement for Agent Wallet.

The design must keep the execution boundary pluggable. Agent Wallet is the first execution adapter because the product requirement explicitly needs it, but scanner, risk, policy, quote normalization, planning, status, and audit must not depend directly on `mm` CLI details. This keeps a native MetaMask Agent Wallet SDK/API, ERC-4337, session key, or advanced-permissions execution adapter viable later without rewriting the product logic.

## User Flow

1. User opens MetaMask.
2. User clicks Sweep Dust.
3. User selects source networks from the supported EVM allowlist, such as Ethereum, Arbitrum, Optimism, Polygon, Base, or Linea.
4. User explicitly selects the destination asset and network, such as ETH on Ethereum or another supported destination.
5. User configures max dust value per token, minimum net profitability, max gas or fee budget, expiry, bridge allowance, and risk mode. The selected Preview value is shown for review, not configured as a separate aggregate total cap.
6. MetaMask scans selected networks and previews detected balances, USD estimates, risk classification, gas estimates, route estimates, and skip reasons.
7. User reviews a human-readable permission summary.
8. User signs one delegated permission.
9. The agent runs asynchronously inside the MetaMask execution boundary: rescan, risk-check, quote, validate route/policy binding, execute MetaMask Agent Wallet quotes, watch pending requests, and report final results.
10. User can leave the computer and later see completed, partially completed, failed, skipped, expired, or cancelled status.

## Security Model

The backend is treated as potentially compromised. Security must be enforced by wallet or smart-account permissions, strict policy validation, calldata decoding, transaction simulation, and conservative execution defaults.

The signed policy restricts:

- Allowed chain IDs.
- Allowed token contracts.
- Max amount per token.
- Selected Preview value, reported as review evidence rather than a separate user-entered aggregate cap.
- Max native gas spend.
- Max bridge and service fees.
- Allowed router and bridge contracts.
- Allowed executable route providers.
- Allowed function scopes.
- Exact recipient: only the user's own account or configured smart account.
- Expiry time.
- One-time or limited-use execution.
- Native gas reserve and top-up bounds.
- Maximum tolerated quote or route drift from the reviewed preview.

Selector allowlists are not sufficient. Every generated call must be decoded and validated against the policy and normalized quote before simulation and execution.

## Security Assumptions

- The product uses MetaMask Agent Wallet for authentication, wallet mode, swap and bridge execution, and async request tracking.
- MetaMask Agent Wallet is the only executable route provider in the MVP.
- External routes are not queried or executed in this MVP. A future external integration requires a separate reviewed MetaMask-native validation and policy boundary.
- The current CLI adapter is an implementation detail for the demo backend, not the target product boundary.
- In `server-wallet` mode, signing and transaction commands may return a pending `pollingId`, and Guard Mode may require MFA before execution continues.
- In `byok` mode, operations can return immediately, but mnemonics and passwords must never be passed inline or logged.
- MetaMask Smart Accounts or Advanced Permissions may be added as the stronger wallet-native policy layer, but the first implementation is Agent Wallet-first.
- Agent Wallet server-wallet mode can depend on asynchronous MetaMask infrastructure and MFA delivery. The product must handle timeouts, pending requests, and rejection explicitly instead of assuming unattended execution always completes.
- ERC-4337/session-key execution can reduce reliance on server-wallet MFA flows in a later adapter, but it is not automatically failure-proof; it still depends on bundlers, paymasters, RPCs, token behavior, routers, and policy correctness.
- The agent key does not control the user's main wallet key.
- The backend can be compromised, so signed policy limits must bound possible damage.
- DEX and bridge aggregator calldata is untrusted input.
- Spam, suspicious, no-liquidity, honeypot-like, and unsellable tokens are skipped by default.
- If a source chain lacks native gas, the planner may bridge only the bounded amount required to satisfy the configured reserve before swapping dust.
- Dust is not executed when expected fees exceed value, when route/provider/recipient changes outside tolerance, or when the active token registry hash no longer matches the reviewed preview.
- Cross-chain bridge execution may be delayed or partially complete.
- Gas is paid through a configured paymaster, bundler path, or explicit user gas budget. If net output falls below the user's threshold, execution is aborted.
- Revocation status is checked before every execution step.
- Private keys, seed phrases, session keys, auth tokens, and full secrets are never logged.

## User Consent Model

The user signs a constrained intent, not an opaque transaction bundle.

Example consent summary:

```text
Allowed:
- Sell selected dust tokens on selected supported source networks.
- Use approved MetaMask routing, DEX routers, and bridges.
- Receive only the selected destination asset on the explicitly selected destination network.
- Spend no more than the configured total value.
- Spend no more than the configured gas and fee budget.
- Execute only before the configured expiry.

Forbidden:
- Send tokens to other addresses.
- Sell unlisted tokens.
- Use unlimited approvals.
- Execute after expiry.
- Execute if expected net output is below your threshold.
- Use unsupported routers, bridges, or unknown calldata.
```

## Backend Modules

### agent-wallet-adapter

Wraps MetaMask Agent Wallet CLI or SDK operations behind a typed internal interface.

Responsibilities:

- Run preflight auth checks with `mm auth status`.
- Confirm wallet initialization with `mm init show`.
- Request same-chain and cross-chain quotes with `mm swap quote`.
- Execute approved quotes with `mm swap execute --quote-id`.
- Track swap or bridge progress with `mm swap status`.
- Track server-wallet pending requests with `mm wallet requests list` and `mm wallet requests watch`.
- Surface human-readable request intent when Guard Mode MFA is required.
- Parse `--toon` or structured output into internal status objects.
- Never pass mnemonics, passwords, or secrets inline.

### wallet-permission

Creates, explains, signs, validates, and enforces the delegated sweep permission.

Responsibilities:

- Build `SweepPolicy` from user choices.
- Bind policy to user account, chain IDs, token list, destination, routers, bridges, spend limits, and expiry.
- Generate human-readable consent summary.
- Store signed permission context and delegation metadata.
- Validate expiry and revocation before execution.

### scanner

Discovers ERC-20 dust balances across selected networks.

Responsibilities:

- Use viem multicall for ERC-20 balances.
- Fetch token metadata and price data.
- Classify balances by configured dust threshold.
- Skip native gas reserve.
- Return dust candidates for risk analysis.

### risk-engine

Prevents unsafe or uneconomic token interactions.

Responsibilities:

- Classify tokens as safe, unknown, suspicious, spam, or unsellable.
- Detect no-liquidity routes.
- Detect fee-on-transfer, rebasing, paused, blacklist, and honeypot-like behavior where possible.
- Maintain allowlists and blocklists.
- Skip unsafe tokens by default.

### quote-engine

Fetches and normalizes swap and bridge quotes.

Responsibilities:

- Use MetaMask Agent Wallet quote flow as the primary source of executable quotes.
- Support adapters for 0x, 1inch, or other providers only as secondary comparison or fallback paths when explicitly allowed.
- Normalize quote shape.
- Validate sell token, buy token, sell amount, min buy amount, spender, router, chain ID, recipient, fees, and calldata presence.
- Reject quotes that violate policy.

### calldata-validator

Decodes and validates execution calldata.

Responsibilities:

- Decode ERC-20 approvals.
- Decode supported swap functions.
- Decode supported bridge functions.
- Validate function selector, spender, amount, recipient, minOut, deadline, chain ID, router, and bridge destination.
- Reject unsupported, ambiguous, or unknown nested calls where they cannot be proven safe.

### simulator

Simulates the complete execution plan before submission.

Responsibilities:

- Simulate EVM transactions with viem.
- Simulate ERC-4337 UserOperations when account abstraction is used.
- Verify token deltas, native balance deltas, gas usage, final recipient, and minOut.
- Reject reverts, unexpected recipients, unexpected approvals, unexpected transfers, excessive gas, and balance changes outside policy.

### planner

Builds an executable sweep plan.

Responsibilities:

- Combine balances, risks, quotes, gas estimates, and bridge fees.
- Compute net profitability.
- Skip uneconomic routes.
- Decide approve, swap, and bridge sequencing.
- Decide whether batching is safe.
- Produce ordered steps and skip reasons.

### executor

Executes the approved plan under the signed permission.

Responsibilities:

- Load signed permission.
- Verify permission is active and not revoked.
- Revalidate quote and calldata immediately before execution.
- Rerun simulation immediately before execution.
- Submit approved swaps or bridges through MetaMask Agent Wallet.
- Store returned quote IDs, transaction hashes, and server-wallet polling IDs.
- If execution returns `AWAITING_MFA`, expose the pending request intent and wait for approval through Agent Wallet polling.
- Wait for receipts.
- Stop on any policy violation.
- Persist execution results and partial completion state.

### status

Tracks asynchronous execution state.

States:

- `pending_user_signature`
- `permission_active`
- `scanning`
- `quoting`
- `validating`
- `simulating`
- `executing`
- `bridging`
- `completed`
- `partially_completed`
- `failed`
- `expired`
- `cancelled`

### audit

Creates user-readable and support-readable logs.

Responsibilities:

- Log signed policy summary.
- Log scanned tokens.
- Log skipped tokens and reasons.
- Log selected quotes.
- Log validation and simulation results.
- Log submitted transaction hashes or UserOperation hashes.
- Log final received amounts.
- Never log private keys, seed phrases, session keys, auth tokens, or full secrets.

## Data Model Outline

```ts
type HexAddress = `0x${string}`;
type HexData = `0x${string}`;

interface ChainConfig {
  chainId: number;
  name: string;
  rpcUrlEnv: string;
  bundlerUrlEnv?: string;
  paymasterUrlEnv?: string;
  nativeTokenSymbol: string;
}

interface AgentWalletRequest {
  kind: "quote" | "execute" | "status" | "pending-request";
  command: string;
  args: Record<string, string>;
  redactedArgs: Record<string, string>;
}

interface AgentWalletPendingRequest {
  pollingId: string;
  status: "PENDING" | "AWAITING_MFA" | "APPROVED" | "REJECTED" | "FAILED" | "COMPLETED";
  intent: string;
}

interface UserSweepRequest {
  userAccount: HexAddress;
  sourceChainIds: number[];
  destinationChainId: number;
  destinationAsset: HexAddress | "native";
  minDustUsdPerToken: string;
  maxDustUsdPerToken: string;
  minNetProfitUsd: string;
  selectedPreviewValueUsd: string;
  maxGasAndFeesUsd: string;
  expiryUnixSeconds: number;
  bridgingAllowed: boolean;
  riskMode: "safe-only" | "include-unknown";
}

interface SpendLimit {
  maxAmountRaw?: bigint;
  maxUsdValue: string;
}

interface TokenPermission {
  chainId: number;
  token: HexAddress;
  symbol: string;
  decimals: number;
  maxAmountRaw: bigint;
  maxUsdValue: string;
}

interface RouterPermission {
  chainId: number;
  router: HexAddress;
  allowedSelectors: HexData[];
}

interface BridgePermission {
  sourceChainId: number;
  destinationChainId: number;
  bridge: HexAddress;
  allowedSelectors: HexData[];
}

interface ExpiryConfig {
  validAfterUnixSeconds: number;
  validUntilUnixSeconds: number;
  maxExecutions: number;
}

interface SweepPolicy {
  userAccount: HexAddress;
  recipient: HexAddress;
  sourceChainIds: number[];
  destinationChainId: number;
  destinationAsset: HexAddress | "native";
  tokenPermissions: TokenPermission[];
  routerPermissions: RouterPermission[];
  bridgePermissions: BridgePermission[];
  selectedPreviewValueUsd: string;
  maxGasAndFeesUsd: string;
  minNetProfitUsd: string;
  expiry: ExpiryConfig;
}

interface SignedSweepPermission {
  policy: SweepPolicy;
  permissionContext: unknown;
  delegationManager: HexAddress;
  signatureOrProof: HexData;
  status: "active" | "revoked" | "expired" | "consumed";
}

interface DustBalance {
  chainId: number;
  token: HexAddress;
  symbol: string;
  decimals: number;
  balanceRaw: bigint;
  usdValue: string;
  isDust: boolean;
}

type RiskLevel = "safe" | "unknown" | "suspicious" | "spam" | "unsellable";

interface TokenRiskAssessment {
  chainId: number;
  token: HexAddress;
  level: RiskLevel;
  reasons: string[];
  executableByDefault: boolean;
}

interface NormalizedQuote {
  provider: "metamask-agent-wallet" | "metamask" | "zero-x" | "one-inch" | "custom";
  chainId: number;
  sellToken: HexAddress;
  buyToken: HexAddress | "native";
  sellAmountRaw: bigint;
  minBuyAmountRaw: bigint;
  spender: HexAddress;
  to: HexAddress;
  data: HexData;
  valueRaw: bigint;
  estimatedGasRaw: bigint;
  estimatedFeesUsd: string;
  expiresAtUnixSeconds: number;
  agentWalletQuoteId?: string;
}

interface ValidatedCall {
  chainId: number;
  target: HexAddress;
  selector: HexData;
  callData: HexData;
  decodedKind: "approval" | "swap" | "bridge";
  policyCompliant: boolean;
  validationErrors: string[];
}

interface BalanceDelta {
  chainId: number;
  token: HexAddress | "native";
  account: HexAddress;
  deltaRaw: bigint;
}

interface SimulationResult {
  success: boolean;
  gasUsedRaw: bigint;
  balanceDeltas: BalanceDelta[];
  violations: string[];
  failureReason?: string;
}

type SweepStep =
  | { type: "approval"; chainId: number; token: HexAddress; spender: HexAddress; amountRaw: bigint }
  | { type: "swap"; chainId: number; quote: NormalizedQuote }
  | { type: "bridge"; sourceChainId: number; destinationChainId: number; quote: NormalizedQuote };

interface SkipReason {
  chainId: number;
  token: HexAddress;
  reason: string;
}

interface SweepPlan {
  policy: SweepPolicy;
  steps: SweepStep[];
  skipped: SkipReason[];
  expectedDestinationAmountRaw: bigint;
  expectedNetProfitUsd: string;
}

interface SweepExecutionResult {
  status: "completed" | "partially_completed" | "failed" | "expired" | "cancelled";
  transactionHashes: HexData[];
  userOperationHashes: HexData[];
  agentWalletQuoteIds: string[];
  pollingIds: string[];
  finalDestinationAmountRaw?: bigint;
  skipped: SkipReason[];
  errors: string[];
}

interface AuditEvent {
  id: string;
  timestampUnixSeconds: number;
  sweepId: string;
  type: string;
  userVisibleMessage: string;
  metadata: Record<string, unknown>;
}
```

## Execution Safety Checklist

Before submitting any transaction or UserOperation, the executor must assert:

- Policy is signed.
- Policy is active.
- Policy is not expired.
- Policy has not been revoked.
- Chain ID is allowed.
- Token is allowed.
- Amount is within token limit.
- Total value is within policy max.
- Spender is allowed.
- Router or bridge is allowed.
- Function selector is allowed.
- Calldata decoded successfully.
- Decoded calldata matches normalized quote.
- Decoded recipient is the user account.
- minOut satisfies user threshold.
- Gas estimate is within max gas budget.
- Bridge fee is within max fee budget.
- Simulation succeeds.
- Simulated balance deltas match expectations.
- No unexpected token leaves the wallet.
- No output goes to an unauthorized address.
- Final expected net output is positive.

## Example: Multiple Source Networks To Selected Destination ETH

User selects:

- Source networks: selected supported chains, for example Linea and Arbitrum.
- Max dust value per token: under $5.
- Destination asset: ETH.
- Destination network: explicit user-selected supported chain, for example Ethereum.
- Minimum net profitability: at least $1 after gas and fees.
- Expiry: 2 hours.
- Bridging: allowed.
- Risk mode: safe tokens only.

The scanner finds 12 token balances. The risk engine skips 7 because they are spam, suspicious, no-liquidity, or unsellable. The quote engine quotes 5. The planner skips 2 because gas and bridge fees exceed expected output. The remaining 3 are simulated.

Execution plan:

1. On the first selected source chain, exact-approve token A and swap token A to the route output asset.
2. On the second selected source chain, exact-approve token B, swap token B to the route output asset, and bridge to the selected destination if needed.
3. Token C is skipped because simulation shows fee-on-transfer behavior that breaks expected minOut.

Final status is completed if all submitted steps settle and the selected destination output meets the user's net threshold. If the bridge is pending after source-chain execution, status becomes bridging or partially completed with clear audit events.

## Edge Cases And Mitigations

- Quote expires: requote and revalidate before execution.
- Token balance changes: rescan and reduce amount or skip.
- Gas spikes: abort if max gas or net profitability threshold fails.
- Bridge delay: mark bridging and continue status polling.
- Bridge failure: mark partially completed or failed depending on source-chain outcome.
- Bundler rejection: retry only after full revalidation.
- Agent Wallet pending MFA: surface the pending request intent, wait for approval, and abort on rejection or expiry.
- Agent Wallet quote or execute timeout: inspect pending requests and quote status before retrying to avoid duplicate execution.
- Approval succeeds but swap fails: report partial state and avoid repeating approval unless needed.
- Unknown calldata: reject.
- Unsupported selector: reject.
- Suspicious token: skip by default.
- Backend restart: resume from persisted state, then revalidate every pending step.
- Duplicate job: enforce idempotency by sweep ID and signed permission nonce.
- User revokes permission: stop immediately.

## Out Of Scope For MVP

- Full frontend polish.
- Supporting all EVM chains.
- NFT dust.
- Selling unknown or spam tokens by default.
- Tax reporting.
- Guaranteed bridge completion time.
- Production-grade token risk intelligence beyond conservative adapters.
- Custom MetaMask internal APIs unless granted by the MetaMask team.
- Replacing Agent Wallet execution with a separate third-party account abstraction provider.

## Implementation Approval Questions

The implementation plan should proceed only after these decisions remain approved:

1. MVP must use MetaMask Agent Wallet as the execution layer.
2. Safe-only mode is default.
3. Unknown tokens are skipped unless explicitly included later in advanced mode.
4. Destination recipient is always the user's own account.
5. Cross-chain bridging is included, with partial completion status.
6. MetaMask Agent Wallet quotes and execution are primary; 0x and 1inch are comparison or fallback adapters only if explicitly allowed.
7. No unlimited approvals under any condition.
