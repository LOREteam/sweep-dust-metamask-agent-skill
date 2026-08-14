# Production-Ready Sweep Dust Skill v1 Worklist

Updated: 2026-08-11

This is the active delivery list. Local tests do not replace live terminal
evidence. The current release is local BYOK quote-only until an independently
signed complete Agent Wallet execution bundle is trusted. Guard Mode is a
separate future production-canary evidence path and must not be presented as
equivalent to the current local BYOK product.

## P0 - Make Real Swaps Work

- [x] Pin and probe exact `@metamask/agent-wallet` `5.2.0` and Node `>=22.18`.
- [x] Align live argv with the reviewed 5.2.0 contract: `--chain-ids`, `--from-chain-id`,
  `--to-chain-id`, positional request polling ID, `--token`, and bounded
  `--wallet-timeout`.
- [x] Make both main Doctor and bundled Skill Preflight probe version, auth,
  initialization, active wallet, quote, execute, watch, status, and transfer
  capabilities without exposing raw output.
- [x] Discover ERC-20 candidates without user `.env`; verify `decimals()` and
  `balanceOf(activeWallet)` through bounded RPC fallback.
- [x] Permit RPC-proven external tokens to continue through adaptive risk and
  quote-backed valuation; reserve hard blocks for explicit danger evidence.
- [x] Use bounded quote concurrency/retries/cache, local quote freshness,
  initial and default maximum `0.5%` slippage, and retry higher only to an
  explicit user-selected maximum.
- [x] Verify the reviewed 5.2.0 wallet lifecycle. Ordinary Skill flow uses the
  active isolated local BYOK Agent Wallet without address or `.env` input and
  explains empty/no-active-wallet states safely. It does not claim Guard Mode
  or production submission authority.
- [x] Ship the current release explicitly as Agent-Wallet-only and local BYOK
  quote-only. It has no browser-wallet or arbitrary external-EOA execution path,
  and local BYOK is not presented as equivalent Guard Mode. Direct
  existing-account cleanup remains blocked on a reviewed typed upstream host
  capability.
- [x] Resolve Agent Wallet commands only to the reviewed 5.2.0 package from the
  standard global installation or a verified explicit path; reject `PATH`,
  workspace, and npx-cache discovery before any wallet command can run.
- [ ] Run a safe live quote-shape probe on a token-bearing wallet. Validate real
  5.2.0 amount, asset identity, fee, gas, route, and status shapes without logging
  quote IDs, addresses, calldata, or raw diagnostics.
- [x] Parse provider expiry when the reviewed provider contract returns it. Otherwise retain the
  bounded local freshness deadline; never invent provider expiry.
- [ ] Implement real bounded sellability simulation for all nine supported
  chains. Built-in Honeypot.is simulation now runs by default after read-only
  evidence consent, but [current coverage](https://docs.honeypot.is/chains) is
  documented only for Ethereum, BSC, and Base. GoPlus/provider evidence is not
  equivalent to simulating the exact selected sell route. The remaining six
  chains need a separately reviewed read-only simulation provider and security
  design; see [ADR 0006](decisions/0006-multichain-sellability-simulation.md).
- [x] Distinguish backend timeout, no route, no liquidity, insufficient gas,
  unsupported token, and malformed quote as separate bounded skip categories.
- [x] Prove persisted checkpoint recovery across local store restarts for both
  `awaiting_mfa` and `pending`, with status polling, source-token balance
  verification, and zero repeat submission.
- [ ] Repeat the same recovery proof with forced process stops against a live
  Agent Wallet request in both states.
- [x] Require terminal Agent Wallet completion plus exact source-token balance
  reduction for every completed `swap`/ERC-20 `bridge`, including persisted
  recovery after restart.
- [x] Capture an immutable pre-submit destination-native balance for every
  applicable cross-chain operation and require a fresh strict increase in
  normal execute and persisted recovery without repeat submission.
- [ ] Prove the complete source/destination post-balance contract in both live
  terminal canaries.

## P1 - User Product And Live Evidence

- [x] Keep wallet address, `.env`, Preview/registry hashes, quote/polling IDs,
  token addresses, calldata, and raw diagnostics out of ordinary UX.
- [x] Retain Preview bindings in the encrypted local Skill session and require
  fresh bounded consent only for execute.
- [x] Keep compact Preview output: discovered count, executable count, grouped
  skips, fees, destination, expected result, and recommended action.
- [ ] Validate the ordinary flow end to end on a garbage-heavy wallet across all
  nine chains and compare inventory with RPC/reference evidence.
- [x] Run compact read-only all-nine-chain Preview for both modes against the
  active dedicated Agent Wallet. Current result: zero ERC-20 assets and zero
  operations, so this proves no execution but not quote or canary behavior.
- [ ] Canary 1: one `per-chain-native` operation, no bridge, Guard MFA,
  terminal success, source-chain post-check, replay rejected.
- [ ] Canary 2: one cross-chain `single-destination` operation, Guard MFA,
  terminal success, destination post-check, replay rejected.
- [x] Keep production `release:check` red until both fresh source-bound canary
  artifacts exist; keep structural CI separate and non-wallet-changing.

## P2 - Public Distribution

- [x] Configure CI matrix for Windows, macOS, and Linux on exact Node `22.18.0`
  and Node `24`. Configuration and local Windows verification are not evidence
  that remote macOS/Linux runners have completed.
- [ ] Obtain actual CI evidence for Windows, macOS, and Linux on Node 22 and 24;
  workflow configuration alone is not host evidence.
- [ ] Verify clean Skill-only installation with no project checkout, site,
  server, `.env`, or `npm install` on each supported desktop OS.
- [ ] Verify Windows `.cmd` resolution, POSIX executable permissions, paths with
  spaces, encrypted-session restart, and interrupted status recovery.
- [ ] Run an independent security review against the exact final bundle.
- [ ] Publish only the honest scope: desktop Windows/macOS/Linux with Node and
  MetaMask Agent Wallet. Do not promise mobile support without runtime proof.
- [ ] After live canaries, split the largest scanner, quote parser, Skill CLI,
  and HTTP modules without changing behavior.

## Deferred

- Service fee and monetization remain disabled until a separate reviewed
  provider mechanism, disclosure, cap, recipient, terminal-only charging,
  partial-failure accounting, idempotency, tests, and security review exist.

## Historical v4 P0 — Multi-Address Direct Execution (not the current product)

- [x] Record the public capability assessment, direct-path threat model, and
  ADR 0008 without changing the dedicated-Agent-Wallet executor.
- [x] Historical design evidence recorded an EOA delegation composition and a
  production-disabled typed adapter. It is not an executable path in the current
  local BYOK quote-only product and is not evidence of Guard Mode or submission
  authority.
- [ ] Prove the Extension-selected EOA can upgrade to Stateless7702 and sign
  the exact ERC-7710 root delegation on Sepolia without exporting a key.
- [ ] Add a reviewed typed same-chain DEX quote/encoder. Current Agent Wallet
  swap quote handles are scoped to the active dedicated wallet and cannot be
  reused for the external delegated source account.
- [ ] Complete one testnet same-chain ERC-20 direct terminal swap with bounded
  account/chain/token/amount/target/calldata/destination/expiry, revocation,
  no unlimited approval, idempotency, and post-balance evidence.
- [ ] Prove direct-path capability separately for Avalanche and Celo. Until
  then each must be surfaced as capability unavailable, not silently rerouted.
- [x] Assess official EIP-5792 `wallet_sendCalls` as a fallback. Its raw
  `{to,data,value}` call surface does not preserve the Agent-Wallet-only opaque
  execution boundary, so it remains disabled rather than becoming an executor.
