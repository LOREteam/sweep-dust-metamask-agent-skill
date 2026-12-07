---
name: sweep-dust
description: Use when a user wants to sweep small ERC-20 or native balances either into each source chain's native token or into one explicit destination chain/asset through MetaMask Agent Wallet.
license: MIT
metadata:
  author: sweep-dust-agent-wallet-mvp
  version: "0.1.0"
  cliVersion: "8.0.0"
  boundary: metamask-agent-wallet
  flow: inventory_scan_preview_bounded_consent_chain_by_chain_execution
---

# Sweep Dust Skill

Sweep Dust sweeps small ERC-20 and native balances across supported EVM chains in two explicit modes: `per-chain-native` keeps assets on their source networks and swaps ERC-20 dust into each chain's native token; `single-destination` consolidates dust into one user-selected destination chain and native or curated ERC-20 target asset. It runs through the bundled deterministic runtime (`guard-mode-consent-bound`) and stays strictly inside the MetaMask Agent Wallet boundary.

**Supported execution modes:** Guard Mode (`server-wallet` + `guard`) and Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`). Unencrypted BYOK and `beast` mode remain strictly blocked. Every execution requires a reviewed, non-expired Preview and a separate, fresh exact consent (`consent` -> one-time `consentProof` -> `execute`).

Use the routing tables to load the relevant reference or workflow before acting. The Skill package includes its runtime; it does not require a separately installed Sweep Dust server, daemon, Web UI, MCP process, router, custody path, or transaction-provider fallback.

## Command Routing (8 Public Commands)

| User Intent | Bundled Runtime | Reference |
| --- | --- | --- |
| Check local runtime, registry, and Agent Wallet readiness | `node <skill>/scripts/sweep-dust.mjs preflight` | [contract.md](references/contract.md) |
| Host-compatibility preflight alias | `node <skill>/scripts/sweep-dust.mjs --preflight` | [contract.md](references/contract.md) |
| Scan balances without requesting quotes | `node <skill>/scripts/sweep-dust.mjs inventory ...` | [contract.md](references/contract.md) |
| Build a read-only sweep preview from one short request or explicit flags | `node <skill>/scripts/sweep-dust.mjs preview --intent "<request>" --allow-external-token-risk-lookup` | [contract.md](references/contract.md) |
| Include or exclude reviewed assets and build a fresh quoted Preview | `node <skill>/scripts/sweep-dust.mjs refine ...` | [contract.md](references/contract.md) |
| Mint a one-time, 5-minute `consentProof` after explicit user approval | `node <skill>/scripts/sweep-dust.mjs consent --confirm EXECUTE_REAL_SWAPS` | [contract.md](references/contract.md) |
| Submit an explicitly consented Preview sequential chain-by-chain | `node <skill>/scripts/sweep-dust.mjs execute --consent-proof <proof>` | [contract.md](references/contract.md) |
| Read safe job status and reconcile active/MFA-pending requests | `node <skill>/scripts/sweep-dust.mjs status --sweep-id <id>` | [contract.md](references/contract.md) |
| Confirm execution boundaries and risk gates | Skill safety rules | [safety.md](references/safety.md) |

## Workflows

| Pattern | Workflow |
| --- | --- |
| Inventory scan, Preview, selection, refinement, consent, and execution | [sweep.md](workflows/sweep.md) |

## Preflight & Zero-Config Runtime Bootstrap

Run preflight before the first Preview or execute operation in a session.

### 1. Version Compatibility

`metadata.cliVersion` pins the reviewed `@metamask/agent-wallet` `8.0.0` contract (`6.0.0` and `6.1.3` remain read-only compatible; standalone execution authority requires exact `8.0.0` canonical non-symlink installation).

### 2. Zero-Config State Root & Agent Wallet Readiness

Run bundled preflight (cross-shell single-line):

```bash
node <skill-directory>/scripts/sweep-dust.mjs preflight
```

`--offline` checks Node.js `>=22.18`, runtime self-hash, encrypted local-state bootstrap, and Ed25519 registry verification without contacting Agent Wallet. On first run, if `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY` is unset, the runtime automatically generates a 32-byte hex key into an owned, non-symlink `<state-root>/runtime.env` (`0600`) and safely adopts eligible legacy state directories without reading workspace `.env` files.

Normal preflight auto-detects Guard Mode (`server-wallet` + `guard`) or Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`) and reports `walletMode`, `passwordRequiredForExecute`, and `executeReady` without exposing wallet addresses or secrets. If Agent Wallet is unavailable, unauthenticated, unencrypted BYOK, or in `beast` mode, stop and surface the bounded setup guidance.

## Command Discovery & 12+-Language Natural Intent

Before invoking the bundled runtime, inspect [contract.md](references/contract.md) and [sweep.md](workflows/sweep.md). Never construct `mm swap` commands directly or guess flags from memory.

For ordinary users, prefer a single-line `--intent` request (up to 500 chars across 12+ languages: EN, RU, ZH-CN/ZH-TW, ES, FR, DE, PT, IT, UK, TR, PL, JA, KO). Ask once per session before sending token addresses to external risk providers (`--allow-external-token-risk-lookup`), or use `--risk-mode safe-only` if declined. Cross-shell single-line examples:

```bash
node <skill-directory>/scripts/sweep-dust.mjs preview --intent "swap all dust into native tokens on each chain" --allow-external-token-risk-lookup
node <skill-directory>/scripts/sweep-dust.mjs preview --intent "collect dust from all chains into Linea ETH" --allow-external-token-risk-lookup
node <skill-directory>/scripts/sweep-dust.mjs preview --intent "collect dust from Base into Base USDC up to $200, fee not above $1 per operation, slippage up to 7%" --allow-external-token-risk-lookup
node <skill-directory>/scripts/sweep-dust.mjs preview --intent "Свапни все активы во всех сетях в актив линея в сети линея" --allow-external-token-risk-lookup
```

The runtime deterministically translates `--intent` into canonical flags (`--sweep-mode`, `--source-chains`, `--destination-chain`, `--destination-token`, `--destination-symbol`, `--max-dust-usd`, `--max-fee-per-operation-usd`, `--max-total-fees-usd`, `--max-slippage-percent`, `--allow-uneconomic-swaps`) and fails closed on conflicts with explicit flags or credential-like text. It never treats `ETH` alone as a destination network and never inserts hidden defaults. If the request is ambiguous (`ambiguous_any_destination` or missing route), ask **one** concise question in the user's language while preserving any already-extracted parameters.

## Output & Policy Rules

- **Profitability-first default:** `--allow-uneconomic-swaps` defaults to `false` (strictly positive net USD required). Set `--allow-uneconomic-swaps true` (or explicit cleanup phrasing) only when the user wants zero-net cleanup within fee/slippage limits.
- **Ordinary controls:** source scope, sweep mode, destination chain/token only for `single-destination`, per-token threshold (default `100` USD, max `1000` USD), maximum fee per operation, total fee cap (`--max-total-fees-usd`, default `10` USD, max `100` USD), and maximum slippage (starts at `0.5%`, auto-ladders up to `5%` by default when omitted, max `10%`).
- **4-stage `skill.flow`:** `["inventory_scan", "preview", "bounded_consent", "chain_by_chain_execution"]`, with bounded read-only concurrency `4`.
- **Complete review surface:** Inventory selection displays up to 50 rows (<32 KB); quoted `preview` and `refine` include all selected and blocked rows through the shared 512-row `assets` cap (<400 KB) with opaque `selectionId` values.
- **No secret/internal exposure:** Display symbols only beside chain, `assetType`, and opaque `selectionId`. Never expose wallet addresses, token addresses, quote ids, polling ids, transaction hashes, calldata, `previewHash`, `tokenRegistryHash`, `previewIntentToken`, raw Agent Wallet output, raw provider payloads, or passwords/keys.
- **Non-terminal states:** `awaiting_mfa`, `pending`, `broadcasted`, and `approved` are never completion. Any uncompleted Stage-2 target conversion stops as `partially_completed` (`stage2_target_conversion_requires_fresh_preview`) and never silently re-quotes under prior consent.

## Credential Safety

Never store, log, display, or ask the user to paste private keys, mnemonics, recovery phrases, passwords, or auth tokens in chat or `.env`/`runtime.env`.
- In **Guard Mode (`server-wallet` + `guard`)**, no password is used or accepted.
- In **Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`)**, `execute` reads the unlock password only via hidden interactive terminal TTY prompt on `stderr` (or volatile in-memory `MM_PASSWORD`), never from chat and never written to disk.

## Operating Model & Consent Rules

1. `inventory` runs a fast read-only balance scan (concurrency `4`) without requesting swap quotes.
2. User reviews and optionally excludes/includes rows via opaque `selectionId`s.
3. `refine` (or direct `preview`) builds a fresh quoted read-only Preview bound to the installed runtime SHA-256 and signed token registry.
4. Only after the user explicitly reviews and approves that exact Preview: call `consent --confirm EXECUTE_REAL_SWAPS` to obtain a one-time 5-minute `consentProof`, then call `execute` with `--consent-proof <proof>`.
5. An expired quote always requires a fresh Preview and fresh exact consent; prior consent never carries over.

## Safety Rules

- Do not call `mm swap`, `mm execute`, or any Agent Wallet execute command directly from the Skill agent.
- Use only the 8 bundled public commands (`preflight`, `--preflight`, `inventory`, `preview`, `refine`, `consent`, `execute`, `status`).
- The bundled runtime has no fallback to the repository developer CLI and contains no external comparison-provider adapters (Relay/Jumper/Bungee).
- Never accept raw calldata, raw transaction objects, router payloads, approvals, provider requests, or execution-provider fallback.
- GoPlus hard-danger verdicts (`HARD_BLOCKED`) remain authoritative and fail closed. Only benign unavailable/omitted/incomplete coverage may remain warning-tier `AUTO_ELIGIBLE` in adaptive mode and still pass MetaMask quote/simulation and execution gates.
- Do not charge an additional Sweep Dust service fee in this MVP (`serviceFee.enabled: false`).
- Every expired quote, changed selection, changed route/cap, Skill update, or rollback requires a fresh Preview and fresh explicit consent.
