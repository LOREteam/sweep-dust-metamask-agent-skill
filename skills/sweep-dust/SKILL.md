---
name: sweep-dust
description: Use when a user wants to sweep small ERC-20 or native balances either into each source chain's native token or into one explicit destination chain through MetaMask Agent Wallet.
license: MIT
metadata:
  author: sweep-dust-agent-wallet-mvp
  version: "0.1.0"
  cliVersion: "5.2.0"
  boundary: metamask-agent-wallet
  flow: inventory_scan_preview_refine_quote_only
---

# Sweep Dust Skill

Sweep Dust sweeps small ERC-20 and native balances across supported EVM chains in two explicit modes: `per-chain-native` keeps assets on their source networks and swaps ERC-20 dust into each chain's native token; `single-destination` consolidates dust into one user-selected destination chain. It runs through the bundled deterministic runtime and stays inside the MetaMask Agent Wallet boundary.

**Current package capability: `quote-only`.** The installed package supports read-only inventory, Preview, and refinement. It does not currently authorize or submit swaps.

Use the routing tables to load the relevant reference or workflow before acting. The Skill package includes its runtime; it does not require a separately installed Sweep Dust server, daemon, Web UI, MCP process, router, custody path, or transaction-provider fallback.

## Command Routing

| User Intent | Bundled Runtime | Reference |
| --- | --- | --- |
| Check local runtime, registry, and Agent Wallet readiness | `node <skill>/scripts/sweep-dust.mjs preflight` | [contract.md](references/contract.md) |
| Build a read-only sweep preview from one short request | `node <skill>/scripts/sweep-dust.mjs preview --intent "<request>" ...` | [contract.md](references/contract.md) |
| Include or exclude reviewed assets | `node <skill>/scripts/sweep-dust.mjs refine ...` | [contract.md](references/contract.md) |
| Explain why authorization is unavailable | `consent` returns the bounded execution-authority blocker | [contract.md](references/contract.md) |
| Explain why submission is unavailable | `execute` returns the bounded execution-authority blocker | [contract.md](references/contract.md) |
| Read safe job status | `node <skill>/scripts/sweep-dust.mjs status ...` | [contract.md](references/contract.md) |
| Confirm execution boundaries and risk gates | Skill safety rules | [safety.md](references/safety.md) |

## Workflows

| Pattern | Workflow |
| --- | --- |
| Inventory scan, Preview, selection, and refinement | [sweep.md](workflows/sweep.md) |

## Preflight

Run these checks before the first Preview operation in a session.

### 1. Version Compatibility

Check the installed MetaMask Agent Wallet CLI version when shell access is available:

```bash
mm --version
```

`metadata.cliVersion` is the exact reviewed read-only integration release. Preview requires CLI `5.2.0` and probes only the required machine-readable inventory and quote contracts. Any other version remains unsupported until compatibility tests approve it.

### 2. Agent Wallet Readiness

Run bundled preflight before the first Preview. `--preflight` remains an alias for host compatibility:

```bash
node <skill-directory>/scripts/sweep-dust.mjs --preflight
```

If Agent Wallet is unavailable, unauthenticated, has no active wallet, or its read-only inventory and quote paths are unavailable, stop before Preview. Preflight returns bounded setup guidance without returning an address. When the active Agent Wallet inventory is empty, ordinary Preview reports no quotable assets; it does not ask for an address or `.env` value.

The current Sweep Dust scope is one active existing wallet. Its address is read
from Agent Wallet and is used only as the inventory and quote owner; an expected
address is a local comparison. The current package does not request, read,
forward, or wait for a wallet password, unlock secret, Guard Mode approval, or
MFA. It never receives a mnemonic. Local BYOK read-only evidence is not
execution authority or production readiness.

Preflight also checks Node.js support, the installed runtime self-hash, the Agent Wallet read-only quote capability, and the absence or presence of separately verified execution authority. The bundled runtime automatically verifies its curated token registry with the shipped Ed25519 public key. No separate public-key setup is required; a missing, changed, or invalid registry/signature/key blocks Preview.

## Command Discovery

Before invoking the bundled runtime, inspect the relevant contract reference and workflow. The Skill agent must not construct `mm swap` commands itself or guess flags from memory.

The bundled runtime accepts only the documented commands and fields. Treat new fields, raw transaction material, router payloads, quote ids, polling ids, wallet diagnostics, and provider payloads as invalid public inputs unless the contract is deliberately updated with tests and safety docs.

For ordinary users, prefer a natural Preview intent instead of route flags. Examples:

```bash
node <skill-directory>/scripts/sweep-dust.mjs preview --intent "swap all dust into native tokens on each chain"
node <skill-directory>/scripts/sweep-dust.mjs preview --intent "collect dust from all chains into Linea ETH"
node <skill-directory>/scripts/sweep-dust.mjs preview --intent "collect dust from Base into Linea ETH"
node <skill-directory>/scripts/sweep-dust.mjs preview --intent "collect dust up to $200 into Linea ETH, fee not above $1 per operation, slippage up to 7%"
```

The runtime expands this intent deterministically before Preview. It never treats `ETH` alone as a destination network and never inserts hidden Base, Linea, Ethereum, or ETH defaults. If the phrase does not clearly choose `per-chain-native` or one explicit destination chain, Preview fails closed and asks for clarification.
It may also extract explicit source scope plus ordinary controls from the same phrase: token threshold, maximum fee per operation, and maximum slippage. Conflicts with explicit machine flags fail closed before runtime setup.

## Output Rules

- Keep the ordinary flow to source scope, sweep mode, destination only when `single-destination`, token threshold, maximum slippage, and maximum fee per operation. Offer the explicit `clean up within fee limit` mode when the user wants valid dust routes even if fees consume the expected value; it still binds the same fee cap, quote, risk, and fresh-balance gates. Maximum slippage defaults to `0.5%`; without an explicitly selected higher maximum there is no higher retry. Otherwise start quoting at `min(0.5%, maximum)` and retry at most once at that selected maximum. Keep native reserve, provider, service-fee binding, and the deterministic first-attempt slippage as hidden defaults or Advanced/Operator details; never make a user retype them to request a Preview.
- Do not configure or use a remote portfolio-discovery URL; product inventory comes from MetaMask Agent Wallet, with bounded RPC reads only for metadata/raw balance of already discovered assets. External token-risk lookups remain opt-in and never add inventory.
- Keep user-facing output compact: selected source chains, sweep mode, destination chain only when applicable, token threshold, selected dust value, maximum slippage, maximum fee per operation, executable count, blocked count, and safe chain progress. Keep Preview and registry hashes internal to the bundled runtime. Do not present an aggregate total cap as a user setting.
- The per-token threshold defaults to `100` USD and has one shared hard maximum of `1000` USD across CLI, HTTP/UI, and Skill inputs.
- Show inventory parity only as redacted aggregate counts and bounded diagnostic groups.
- Display every ERC-20 or native asset symbol only as a non-unique label beside its chain, `assetType`, and opaque `selectionId`. Do not expose quote ids, polling ids, transaction hashes, token addresses, internal native sentinels, wallet addresses, raw reasons, raw Agent Wallet output, raw provider payloads, calldata, approvals, auth tokens, or wallet secrets.
- Future authority-enabled flow only: pending, broadcasting, queued, and approval-waiting states are not success.
- If the bounded read-only quote budget is reached, keep completed quotes and show remaining assets as blocked. Let the user refine the selection or retry a fresh Preview; never silently omit them or increase concurrency automatically.

## Credential Safety

Never store, log, or display private keys, mnemonics, passwords, or auth tokens. Do not ask the user to paste raw wallet credentials into chat. If Agent Wallet authentication or unlock is required, use the established MetaMask flow and keep secrets inside Agent Wallet, not in Skill prompts or public payloads.

## Operating Model

The Skill orchestrates:

1. A fast read-only `inventory` scan through Agent Wallet balance discovery and read-only fallbacks. It never requests quotes and cannot execute.
2. Review and optional selection through opaque asset selection ids.
3. A read-only `refine` Preview for the selected assets and reviewed mode/route. It invalidates the inventory session and requests quotes only for assets that remain selected.
4. A bounded encrypted local Preview session containing token mappings and quote capabilities, bound to the exact installed runtime SHA-256; ordinary user output contains only opaque selection ids, safe display fields, and counts. Preview and registry hashes remain internal bindings.

The current quote-only package stops here. `consent` and `execute` return the bounded `agent_wallet_execution_authority` blocker before local Preview/consent consumption, password or unlock access, Agent Wallet process spawn, or transaction submission. An expired quote always requires a fresh Preview and, in a future authority-enabled release, fresh explicit consent; prior consent never carries over.

## Safety Rules

- Do not call `mm swap`, `mm execute`, or any Agent Wallet execute command directly from the Skill agent.
- Use only bundled `preflight`, `inventory`, `preview`, and `refine` for the current product flow. `status` is read-only recovery inspection; `consent` and `execute` are unavailable without separately verified execution authority.
- Never request consent or call `execute` in the current quote-only package.
- The bundled runtime has no fallback to the repository developer CLI and contains no external comparison-provider adapters.
- Never accept raw calldata, raw transaction objects, router payloads, approvals, provider requests, or execution-provider fallback.
- The current MVP has no external provider diagnostics or execution fallback.
- Inventory selection displays at most 50 rows and remains below 32 KB, while the advanced quoted Preview includes every selected and blocked row through the shared 512-row cap and remains below 400 KB. One fresh consent covers that complete immutable batch; execution is still sequential per source chain, not atomic multi-token batching.
- Do not show external executor choices or charge an additional Sweep Dust service fee in this MVP.
- GoPlus hard-danger verdicts remain authoritative and fail-closed. Only benign unavailable/omitted/incomplete provider, liquidity, or security coverage may remain warning-tier `AUTO_ELIGIBLE` and continue to MetaMask quote/simulation. Proxy, owner-control/mint, mutable-fee/blacklist, high-tax, honeypot/cannot-sell, blacklist, paused/frozen, sanctions, and unsafe feed/simulation signals are `HARD_BLOCKED`.
- Future authority-enabled flow only: request exact consent after the user reviews a fresh Preview. Never infer approval from the request that created Preview.
- Future authority-enabled flow only: every expired quote, changed binding, Skill update, or rollback requires a fresh Preview and fresh explicit consent. Never refresh or replace a quote under prior consent.
