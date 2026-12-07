# Sweep Dust Runtime Contract

The Skill invokes the bundled runtime relative to this skill directory. It does not require or call a Sweep Dust HTTP service.

**Execution posture (`guard-mode-consent-bound`):** The installed package supports **Guard Mode (`server-wallet` + `guard`)** and **Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`)** with fresh exact consent (`preflight`, `--preflight`, `inventory`, `preview`, `refine`, `consent`, `execute`, and `status` — 8 public commands). Unencrypted BYOK and `beast` mode remain strictly blocked.

## Preflight

```bash
node <skill-directory>/scripts/sweep-dust.mjs preflight
```

`--preflight` is an equivalent host-compatibility alias. `--offline` checks Node.js `>=22.18`, the packaged runtime SHA-256 self-hash, encrypted local-state bootstrap, and Ed25519 registry verification (`token-registry.json`, `.sig.json`, and `token-registry-public.pem` pinned to its compiled SHA-256 fingerprint) without contacting Agent Wallet.

### Zero-Config State Root & Legacy Adoption

On first run, if `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY` is not set, the runtime automatically creates a 32-byte hex key inside an owned, non-symlink `<state-root>/runtime.env` (`0600` + hardened ACL), preserves existing entries, and never loads `process.cwd()/.env` or reads `MM_PASSWORD` from disk. Pre-marker Sweep Dust state directories containing only reviewed legacy store artifacts (`state.sqlite*`, `state.json`, `audit.jsonl`, `jobs.jsonl`, `runtime.key`, regular `previews/` dir — excluding unmarked `runtime.env` and foreign files/symlinks) are safely adopted.

Normal preflight auto-detects Guard Mode (`server-wallet` + `guard`) or Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`), reporting `walletMode`, `passwordRequiredForExecute`, `executeReady`, and a safe address fingerprint without exposing full addresses, secrets, balances, or quotes.

The parser recognizes `preflight`, `--preflight`, `inventory`, `preview`, `refine`, `consent`, `execute`, and `status`. Unknown or legacy developer CLI flags, duplicate flags, positional arguments, and direct address-based token-selection flags fail closed before Preview/job storage or wallet setup. External quote-comparison adapters are not packaged.

## Inventory

Cross-shell single-line command:

```bash
node <skill-directory>/scripts/sweep-dust.mjs inventory --sweep-mode <single-destination-or-per-chain-native> --source-chains <ids-or-all-supported> --destination-chain <chain-id> --destination-symbol <symbol> --max-per-token-usd <threshold> --max-slippage <percent> --max-fee-per-operation-usd <usd> --allow-uneconomic-swaps <true-or-false>
```

For `per-chain-native`, omit destination flags; each selected source chain targets its own native token. For `single-destination`, pass `--destination-chain <chain-id>` plus `--destination-symbol <native-symbol>` (or `--destination-token <symbol-or-address>` for a curated ERC-20 target).

Inventory scans balances and read-only metadata (concurrency `4`), requests no swap or bridge quotes, and stores the bounded snapshot in the encrypted 10-minute local session.

One-phrase `preview --intent ...` requests require `--allow-external-token-risk-lookup` (or session permission) when enabling unknown-token safety/liquidity checks, or explicit `--risk-mode safe-only` to opt out and keep unknown ERC-20s blocked. Machine calls may also add `--allow-external-token-risk-lookup` to `inventory`, `preview`, or `refine`. External ERC-20 discovery values are inventory hints only; the runtime independently resolves `decimals` and `balanceOf` through read-only RPC and requires bounded source USD evidence from the selected MetaMask Agent Wallet `8.0.0` quote.

`refine` reuses that exact wallet-, chain-, and threshold-bound snapshot without repeating the full scan. Before any submission, `execute` always performs fresh balance, risk, registry, and active-wallet revalidation.

## Quoted Preview

Cross-shell single-line examples:

```bash
node <skill-directory>/scripts/sweep-dust.mjs preview --intent "swap all dust into native tokens on each chain" --allow-external-token-risk-lookup --max-per-token-usd 100 --max-slippage 0.5 --max-fee-per-operation-usd 1 --allow-uneconomic-swaps false
node <skill-directory>/scripts/sweep-dust.mjs preview --intent "collect dust up to $200 from all chains into Linea ETH, fee not above $1 per operation, slippage up to 7%" --allow-external-token-risk-lookup
node <skill-directory>/scripts/sweep-dust.mjs preview --intent "collect dust from Base into Base USDC" --allow-external-token-risk-lookup
node <skill-directory>/scripts/sweep-dust.mjs preview --sweep-mode single-destination --source-chains all-supported --destination-chain 8453 --destination-token USDC --max-per-token-usd 100 --max-slippage 0.5 --max-fee-per-operation-usd 1 --max-total-fees-usd 10
```

Ordinary controls are source scope, sweep mode, destination chain/token only for `single-destination`, per-token threshold (default `100` USD, cap `1000` USD), maximum slippage (starts at `0.5%`, auto-ladders up to `5%` by default when omitted, cap `10%`), maximum fee per operation, and `--max-total-fees-usd` (default `10` USD, cap `100` USD). **Profitability-first is the default:** `--allow-uneconomic-swaps` defaults to `false` (strictly positive net USD required). Pass `--allow-uneconomic-swaps true` only when opting into zero-net cleanup within fee/slippage caps.

`--intent` is deterministic and fail-closed across 12+ languages (up to 500 chars: EN, RU, ZH-CN/ZH-TW, ES, FR, DE, PT, IT, UK, TR, PL, JA, KO). It never treats a token symbol such as `ETH` alone as a destination network and never inserts hidden defaults. Ambiguous intents fail closed with bounded clarification metadata (such as `ambiguous_any_destination`) preserving already-extracted flags so the agent can ask one targeted question. Conflicts with explicit flags fail closed before runtime setup.

Required behavior:

- Runs read-only inventory, metadata/risk resolution, and MetaMask Agent Wallet quote-mode planning with bounded concurrency `4` (4-stage `skill.flow`: `["inventory_scan", "preview", "bounded_consent", "chain_by_chain_execution"]`).
- Uses a bounded read-only quote budget (default 120 seconds, constrained to 10-300 seconds).
- Returns compact `skill`, one-screen `summary`, redacted `advanced`, `consent`, `previewIntent`, optional `inventoryParity`, and bounded runtime metadata.
- Returns `assets` grouped by chain. Every displayed ERC-20 or native row has `assetType`, display-only symbol, amount, USD value, status, opaque Preview-specific `selectionId`, and non-address token fingerprint. Executable rows show route, `expectedReceive` and `minimumReceive` (ERC-20 destination amounts formatted with `buyDecimals`), estimated fee USD, and applied slippage. Quoted `preview` and `refine` stdout is a complete review surface through the shared 512-row cap (`displayedCount === totalCount`, `hiddenCount === 0`, `truncated === false`); pre-quote `inventory` selection displays up to 50 rows (<32 KB).
- `advanced` (`redacted: true`) includes safe `executionGroups`, `assetPreview`, bounded diagnostic buckets, and source-native fallback counts.
- `inventoryParity` (`redacted: true`) includes `blockedDiagnosticCounts`, `blockedDiagnosticDetails`, `blockedReasonGroups`, `blockedReasonExplanations`, `inventoryCoverageExplanation`, and `readOnlyRawBalanceUnavailable`.
- `summary` includes `skippedByCategory` (`danger`, `noBalance`, `noGas`, `providerUnavailable`, `noRoute`, `noLiquidity`, `unsupportedToken`, `malformedQuote`, `feeCap`, `notProfitable`, `policy`, `execution`, `other`), `quotePlanReady`, `executionAuthorityVerified`, and `submissionReady`. `previewHash`, `tokenRegistryHash`, and `previewIntentToken` remain internal session bindings.
- Encrypted local sessions bind the installed runtime SHA-256 and expire after 10 minutes (or earliest quote expiry). An expired quote always requires a fresh Preview and fresh exact consent; Prior consent never carries over.

## Refine

```bash
node <skill-directory>/scripts/sweep-dust.mjs refine --exclude-selection-ids <opaque-id,opaque-id>
```

Supports `--exclude-selection-ids` or `--include-selection-ids` (never both), optional `--preview-intent-token` when multiple active sessions exist, `--max-total-fees-usd`, `--allow-external-token-risk-lookup`, and `--progress-jsonl`. Selection ids are Preview-specific opaque values; symbols and token addresses are rejected.

## Consent And Execute

1. After the user reviews and explicitly approves a fresh quoted Preview, invoke `consent`:

```bash
node <skill-directory>/scripts/sweep-dust.mjs consent --confirm EXECUTE_REAL_SWAPS
```

This verifies the local session, binds the exact Preview, and returns a one-time 5-minute `consentProof`.
2. Execute the consented Preview sequentially chain-by-chain:

```bash
node <skill-directory>/scripts/sweep-dust.mjs execute --consent-proof <proof>
```

- **Guard Mode (`server-wallet` + `guard`)**: executes via verified `@metamask/agent-wallet@8.0.0` without any password.
- **Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`)**: prompts for the local unlock password directly on the hidden TTY (`stderr`) before consuming `consentProof` (or uses volatile in-memory `MM_PASSWORD`), never from chat and never from disk. Non-TTY contexts without `MM_PASSWORD` fail closed cleanly without burning `consentProof`.
- Any uncompleted Stage-2 target conversion stops as `partially_completed` (`stage2_target_conversion_requires_fresh_preview`) and never silently re-quotes under prior consent.
- `awaiting_mfa`, `pending`, `broadcasted`, and `approved` remain non-terminal states.

### Bound Consent Fields

Consent binds: `action: "SWEEP_DUST"`, `executionBoundary: "metamask-agent-wallet"`, `executionProvider: "metamask-agent-wallet"`, `serviceFee` (`enabled: false`, `bps: "0"`, `recipient: null`, `capUsd: "0"`), `sweepMode`, `sourceChainIds`, `destinationChainId`/`destinationToken`/`destinationSymbol` (for `single-destination`), `maxDustUsdPerToken`, `maxFeePerOperationUsd`, `maxTotalFeesUsd`, `allowUneconomicSwaps`, `appliedSlippagePercent`/`maxSlippagePercent`, `quoteStrategy`, bounded Agent Wallet `8.0.0` quote-selection evidence, `gasPayment`, and `nativeGasReserveUsd`.

## Status

```bash
node <skill-directory>/scripts/sweep-dust.mjs status --sweep-id <id>
```

Status returns safe job state, completion semantics (`pendingIsSuccess: false`), and aggregate completed/failed/remaining counts, reconciling active/MFA-pending Agent Wallet handles and fresh post-execution balances without re-submitting quotes or exposing quote/polling/tx ids, token addresses, or wallet data.
