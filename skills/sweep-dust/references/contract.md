# Sweep Dust Runtime Contract

The Skill invokes the bundled runtime relative to this skill directory. It does not require or call a Sweep Dust HTTP service.

**Current package capability: `quote-only`.** The installed package supports read-only preflight, inventory, Preview, refinement, and safe status inspection. It does not currently authorize or submit swaps.

## Preflight

```bash
node <skill-directory>/scripts/sweep-dust.mjs preflight
```

`--preflight` is an equivalent host-compatibility alias. `--offline` checks only supported Node.js, the packaged runtime self-hash, encrypted local-state configuration, and bundled registry/signature/public-key binding; it does not contact Agent Wallet. The installed Skill pins all three registry trust paths to its own `config/` directory instead of accepting ambient path overrides. Normal preflight also checks the active wallet and read-only inventory/quote capability, and reports separately that execution authority is unavailable. Its public Agent Wallet check exposes only bounded setup state and a safe address fingerprint, never a full address, secrets, balances, quotes, jobs, or swaps.

The current wallet scope is one active wallet. The runtime uses the address
selected in MetaMask Agent Wallet for inventory, quoting, and Preview; it
accepts no wallet identifier input. The optional expected address is
comparison-only. The current package does not request, read, forward, or wait
for a wallet password, unlock secret, Guard Mode approval, or MFA. It never
receives a mnemonic. Local BYOK read-only evidence is not execution authority
or production evidence.

The parser recognizes `preflight`, `inventory`, `preview`, `refine`, `consent`, `execute`, and `status`. The current product flow ends after `refine`: `consent` and `execute` return the bounded execution-authority blocker before local Preview/consent consumption, password or unlock access, Agent Wallet process spawn, or transaction submission. Unknown or legacy developer CLI flags fail closed instead of loading another entrypoint. External quote-comparison adapters are not packaged in this runtime.

Each command also enforces its exact argument shape before opening Preview/job storage or creating an Agent Wallet adapter. The launcher may initialize its user-only runtime key first. Unknown positional values, duplicate flags, raw-output/storage/operator flags, and direct address-based token-selection flags are rejected. Public token selection uses only Preview-specific opaque ids through `refine`.

## Inventory

```bash
node <skill-directory>/scripts/sweep-dust.mjs inventory \
  --sweep-mode <single-destination-or-per-chain-native> \
  --source-chains <ids-or-all-supported> \
  --destination-chain <chain-id> \
  --max-per-token-usd <threshold> \
  --max-slippage <percent> \
  --max-fee-per-operation-usd <usd> \
  --allow-uneconomic-swaps <true-or-false>
```

Inventory is the ordinary first step. It scans balances and read-only metadata, requests no swap or bridge quotes, and cannot execute. It returns chain-grouped assets with opaque `selectionId` values and stores the bounded raw inventory only in the encrypted 10-minute local session.

For `per-chain-native`, omit destination flags; each selected source chain
targets its own native token.

For the ordinary one-request flow, the agent may use a natural Preview intent
instead of constructing route flags during `preview`. Inventory remains useful
when the UI first needs selectable rows before quote planning.

One-phrase `preview --intent ...` commands automatically request a one-Preview read-only safety and liquidity check for unknown ERC-20 dust, so ordinary users do not need to know `riskMode`. Explicit `--risk-mode safe-only` opts out and keeps unknown ERC-20s blocked. Operators may also add `--allow-external-token-risk-lookup` to `inventory`, `preview`, or `refine` when not using natural intent. The adaptive path sends candidate token addresses, but never the wallet address, balances, quote handles, approvals, or transaction data, to bounded DexScreener, GeckoTerminal, and GoPlus endpoints. It enables `include-unknown` only for that command; incomplete GoPlus/security/liquidity evidence becomes warning-tier, while honeypot, cannot-sell, blacklist, paused/frozen, sanctions, owner-control, or unsafe safety-feed/simulation verdicts remain blocked. The flag never enables execution by itself.

External ERC-20 discovery values are inventory hints, not permissions. The runtime independently resolves `decimals` and `balanceOf` through read-only RPC and requires bounded source USD evidence from the exact selected MetaMask Agent Wallet `5.2.0` quote before rebuilding the final policy. Missing source valuation keeps that asset non-quotable.

`refine` reuses that exact wallet-, chain-, and threshold-bound snapshot, so selecting assets does not repeat the full wallet scan. A wallet or scope change fails closed. A future authority-enabled execution flow must never trust the retained inventory: it must perform a fresh complete balance and risk scan before any Agent Wallet submission.

## Quoted Preview

```bash
node <skill-directory>/scripts/sweep-dust.mjs preview \
  --intent "swap all dust into native tokens on each chain" \
  --max-per-token-usd <threshold> \
  --max-slippage <percent> \
  --max-fee-per-operation-usd <usd> \
  --allow-uneconomic-swaps <true-or-false>
```

```bash
node <skill-directory>/scripts/sweep-dust.mjs preview \
  --intent "collect dust up to $200 from all chains into Linea ETH, fee not above $1 per operation, slippage up to 7%"
```

```bash
node <skill-directory>/scripts/sweep-dust.mjs preview \
  --intent "collect dust from Base into Linea ETH"
```

Machine clients may also submit the normalized route directly:

```bash
node <skill-directory>/scripts/sweep-dust.mjs preview \
  --sweep-mode <single-destination-or-per-chain-native> \
  --source-chains <ids-or-all-supported> \
  --destination-chain <chain-id> \
  --max-per-token-usd <threshold> \
  --max-slippage <percent> \
  --max-fee-per-operation-usd <usd>
```

Ordinary controls are source scope, sweep mode, destination chain only for `single-destination`, token threshold, maximum slippage, and maximum fee per operation. Maximum slippage defaults to `0.5%`; without an explicitly selected higher maximum there is no higher retry. When the user selects a higher maximum, the runtime applies `min(0.5%, maximum)` to the first Agent Wallet quote and retries at most once at that selected maximum. Total cap, gas kept on each chain, provider, and disabled service fee remain deterministic reviewed fields rather than mandatory user inputs; another first-attempt slippage is Advanced/API-only. Cleanup-over-profit is the ordinary default: `--allow-uneconomic-swaps true` admits zero-net dust routes when the user prefers removing as many assets as possible. Set `--allow-uneconomic-swaps false` to opt into profitability-first admission. The setting is bound into Preview and consent either way; quote output, positive gross output, risk, simulation, slippage, per-operation fee cap, native reserve/outflow, and fresh Preview checks still apply.

`--intent` is deterministic and fail-closed. It may expand a clear keep-assets-on-source-chains request into `per-chain-native`, or a clear collection request with one named supported destination chain into `single-destination`. It never treats a token symbol such as `ETH` alone as a destination network, and it never inserts hidden Ethereum, Base, Linea, or ETH defaults. If `--intent` conflicts with explicit route flags, Preview is rejected before runtime setup.
The same phrase may set explicit source scope and ordinary controls: max dust USD per token, max fee USD per operation, and max slippage percent. These become the same reviewed Preview fields as the equivalent machine flags. They do not create an aggregate total cap.

For `per-chain-native`, send `--sweep-mode per-chain-native` and omit
`--destination-chain`.

`preview` remains a direct machine-client shortcut when no interactive selection is needed. The ordinary user flow is `inventory` followed by `refine`.

Required behavior:

- Runs read-only inventory, metadata/risk resolution, and MetaMask Agent Wallet quote-mode planning.
- Keeps Agent Wallet quote submission serialized unless a tested host capability explicitly allows more concurrency.
- Uses a bounded read-only quote budget, default 120 seconds and constrained to 10-300 seconds. Completed quotes remain reviewable in the quoted Preview; candidates not started before the deadline remain visible as blocked and require refinement or a fresh Preview.
- Returns source-network execution groups with ordered sequential fallback and optional batch-ready metadata. Batch-ready never means a batch was submitted.
- Returns compact `skill`, one-screen `summary`, redacted `advanced`, `consent`, `previewIntent`, optional `inventoryParity`, and bounded runtime metadata.
- Returns `assets` grouped by chain. Every displayed ERC-20 or native row has `assetType`, a display-only symbol, amount, USD value, status, a Preview-specific opaque `selectionId`, and a non-address token fingerprint so duplicate symbols remain distinguishable. Executable rows also show the bounded operation route, expected and minimum native output, estimated fee USD, and applied slippage without exposing raw amounts or quote handles. Ordinary quoted Preview stdout is a complete review surface through the shared 512-row cap: `displayedCount` must equal `totalCount`, `hiddenCount` must be zero, and `truncated` must be false. A compact inventory-selection screen may page or sample rows before quoting, but it is not a consent-eligible review surface. The complete selection binding remains encrypted in the local session.
- Advanced returns safe `executionGroups` with source/destination chain ids, step counts, batch readiness, and the current `sequential` execution mode. Ordinary Preview shows only `executionGroupCount`. Batch metadata is planning evidence only and never claims that Agent Wallet submitted a batch. Per-asset `expectedReceive` and `minimumReceive` include `stage: final_destination` for direct routes or `stage: source_chain_before_shared_bridge` for a source-native consolidation leg, so clients cannot present an intermediate native amount as final receipt.
- Executable Agent Wallet steps bind `gasPayment`: payment mode, total/swap source amounts, fee USD coverage, service/relay fees, and either native network-fee amount/symbol or fee-token chain/symbol/amount/USD plus an opaque asset hash. Token and wallet addresses remain private.
- `inventoryParity` is aggregate and `redacted: true`. It may include `blockedDiagnosticCounts`, `blockedDiagnosticDetails`, `blockedReasonGroups`, `blockedReasonExplanations`, `inventoryCoverageExplanation`, and `readOnlyRawBalanceUnavailable`; it never identifies a wallet or token.
- The runtime `summary` includes sweep mode, source chains, destination only for `single-destination`, total dust USD, estimated fees USD, expected net USD, executable/blocked counts, grouped blockers, bounded `recommendedAction`, review limits, slippage, and gas kept on each chain. `skippedByCategory` is a count-only ordinary-user map with a fixed vocabulary: `danger`, `noBalance`, `noGas`, `providerUnavailable`, `noRoute`, `noLiquidity`, `unsupportedToken`, `malformedQuote`, `feeCap`, `notProfitable`, `policy`, `execution`, and `other`. It never includes token rows or raw provider errors. Preview and registry hashes are bound inside the local Preview session and internal signed token; ordinary Skill output does not render them as copyable fields.
- `advanced` is for operator review and is always `redacted: true`. It may include compact `assetPreview`, bounded diagnostic buckets, blocked-reason explanations, and source-native fallback counts. Token addresses, quote ids, polling ids, calldata, and raw diagnostics stay private.
- `consent` is the exact bounded object used to record approval of the displayed Preview. The ordinary UI shows operation count, route or destination, fees, limits, and expiry instead of asking the user to copy hashes, opaque tokens, or this object. It fixes `executionProvider: metamask-agent-wallet`; disabled service fee values remain bound internally through the reviewed Preview policy.
- `previewIntent` returns only expiry and a local-session binding marker in ordinary Skill output. The opaque local session token is retained by the runtime or UI transport and submitted automatically. The internal signed Preview intent privately binds settings, Preview hash, token-registry hash, a private keyed hash of the retained execution plan, and a unique local session instance; these values and the signed payload are not standalone user-facing fields.
- The internal plan and quote handles are encrypted in a user-only local session that expires after 10 minutes and is bound to the exact installed runtime SHA-256. If any retained quote expires first, the current flow returns `fresh_preview` with zero submissions. An expired quote always requires a fresh Preview and, in a future authority-enabled release, fresh explicit consent; prior consent never carries over. An update or rollback also invalidates old sessions.
- Preview does not return the internal plan and does not expose token addresses, wallet addresses, raw reasons, raw balances, quote IDs, polling IDs, transaction hashes, calldata, provider payloads, raw diagnostics, or secrets. Sanitized token symbols are display-only labels and are always paired with chain and opaque selection id.

### Ordinary UI controls

Source scope, destination, token threshold, maximum slippage, and maximum fee per operation.

The current quote-only package has no transaction confirmation step. Preview and registry hashes and opaque Preview tokens stay in the local runtime or UI transport and are never user-entered fields.

### Advanced/Operator details

Derived review limits, gas kept on each chain, optional advanced first-attempt slippage, registry governance, and internal diagnostics remain hidden unless an operator needs them for recovery or review.

Changing token selection or any reviewed field requires a new Preview, token, and hash. A future authority-enabled flow also requires fresh explicit consent.

## Refine

```bash
node <skill-directory>/scripts/sweep-dust.mjs refine \
  --exclude-selection-ids <opaque-id,opaque-id>
```

Use `--include-selection-ids` instead when the client submits the complete retained selection. Exactly one selection mode is allowed. When multiple active Preview sessions exist, a machine client may add `--preview-intent-token <opaque-token>` from its retained transport state; ordinary users should not type that token. Selection ids are Preview-specific opaque values; token symbols are display labels and must never be used as identifiers.

When exactly one active local Preview session exists, `refine` resolves it from encrypted local state and the client does not need to pass `--preview-intent-token`. If more than one matching session exists, refinement fails closed until the client supplies the retained transport handle; the runtime never guesses.

When the preceding inventory or Preview used the adaptive unknown-token check, `refine` inherits that mode from the reviewed Preview session and creates fresh evidence for the fresh quoted Preview. Operators may still pass `--allow-external-token-risk-lookup` explicitly, but ordinary selection does not require repeating it.

Refinement verifies and atomically consumes the old encrypted inventory or quoted Preview session, maps opaque ids to chain-qualified ERC-20 or native assets locally, and creates a fresh quoted Preview. Token-selection rows are short-lived selectable Preview rows and carry `admission: "AUTO_ELIGIBLE"` because only executable token steps receive checkbox ids. For an inventory session, excluded assets are removed before risk and quote planning and the encrypted retained snapshot is reused without another full scan. Excluding native dust also prevents its bridge quote. Unknown, duplicate, expired, stale, wallet-mismatched, or scope-mismatched selection ids fail closed. Public output includes grouped asset rows with chain id, `assetType`, symbol, human amount, USD value, selected state, executable/blocked state, and a bounded reason code, but no token address or internal native sentinel.

## Consent And Execute (Current Package)

The current package is quote-only. `consent` and `execute` are retained as
fail-closed compatibility entrypoints, but both return the same bounded
execution-authority blocker before local Preview/consent consumption, password
or unlock access, Agent Wallet process spawn, or transaction submission. The
public blocker identifies `agent_wallet_execution_authority` and gives a
bounded recovery action; it exposes no wallet, quote, token, or secret value.

Do not ask the user for consent, a password, an MFA action, or any wallet secret
for this package. Do not present a quoted Preview as submission-ready.

### Future Authority-Enabled Flow

This is a future contract, not a current capability. A release may enable it
only after independently verified Agent Wallet execution authority is installed
and reverified at the final pre-spawn boundary. The user must then review a
fresh quoted Preview and give separate, fresh, exact consent for that Preview.
Any expired quote, changed selection or setting, changed registry/runtime, or
lost/expired proof requires another fresh Preview and another fresh explicit
consent. Prior consent never carries over, and an expired quote is never
refreshed or replaced under old consent.

That future flow remains sequential and non-atomic. Pending, broadcasting,
queued, and approval-waiting states remain incomplete until terminal status and
post-balance evidence prove completion.

## Status

```bash
node <skill-directory>/scripts/sweep-dust.mjs status --sweep-id <id>
```

Status returns only safe job state and aggregate completed/failed/remaining counts. Recovery watches saved Agent Wallet handles, verifies every applicable immutable source-token and destination-native balance binding, and only then records completion; it never submits the quote again. It never returns quote IDs, polling IDs, transaction hashes, token addresses, raw balances, raw errors, or wallet data.

## Future Authority-Bound Consent Fields

If a future package gains verified execution authority, its fresh consent must bind:

- action: `SWEEP_DUST`
- execution boundary/provider: `metamask-agent-wallet`
- service fee: `enabled:false`, `bps:"0"`, `recipient:null`, `capUsd:"0"`
- sweep mode: `single-destination` or `per-chain-native`
- source chain ids
- destination chain id and symbol for `single-destination`; omitted for
  `per-chain-native`
- selected dust value; this is an informational Preview total, not a
  user-entered aggregate cap
- max dust USD per token
- max gas and fees USD per operation
- applied and maximum slippage, equal in the ordinary flow
- ordered Agent Wallet quote strategy; an empty list means provider default
- bounded Agent Wallet `5.2.0` quote-selection evidence: candidate count,
  applied strategy, candidate-set hash, selected-route hash, and selected index
  zero; raw candidate quote handles remain private
- selected gas-payment mode, source-amount split, fee-token identity hash,
  fee-token amount/USD, native network-fee amount/symbol, and fee USD coverage
- native gas reserve
- adaptive mode
- required consent: `EXECUTE_REAL_SWAPS`

If any displayed consent field or internal Preview binding changes, consent is stale. Create a fresh Preview and obtain fresh explicit consent before any future execution.
