# Production-Ready Sweep Dust Skill v1

## Active contract

The reviewed execution runtime is `@metamask/agent-wallet` `8.0.0` on Node
`>=22.18`. This document is the active product and engineering contract.
Older planning documents are historical evidence only and must not be used to form
CLI commands, release claims, or user guidance.

Sweep Dust is a desktop Skill for an active dedicated MetaMask Agent Wallet.
The ordinary flow is:

1. Choose `per-chain-native` or `single-destination`, source chains, a fee
   limit, and a maximum slippage.
2. Grant one read-only provider permission when external inventory, risk, or
   quote services are needed.
3. Review a compact Preview: discovered, executable, skipped categories, fees,
   and explicit destination when applicable.
4. Give fresh bounded execution consent. The local encrypted session binds the
   reviewed Preview, token registry, active wallet, route, fee limit, and
   selected assets; none of those internal values are shown or entered by the
   ordinary user.
5. Complete any Agent Wallet MFA. Success means terminal completion plus fresh
   post-execution balance verification, never `awaiting_mfa`, `pending`, or
   `broadcasted`.

There are no hidden Base, Ethereum, destination, or service-fee defaults.
Guard Mode is the production mode. Beast Mode is local diagnostics only.

## P0: Executable reviewed CLI path

- Probe bounded `auth status`, `init show`, active wallet, and exact reviewed CLI swap,
  execute, watch, status, and transfer help contracts. Do not call legacy
  `mm doctor`.
- Discover ERC-20 inventory from Agent Wallet and bounded read-only providers;
  resolve `decimals()` and `balanceOf(activeWallet)` through RPC. Inventory USD
  data is never sufficient execution evidence.
- Admit an RPC-resolved discovery balance to risk and quote-backed valuation.
  The selected Agent Wallet quote must independently establish usable source
  USD value before the asset becomes executable.
- Classify risk as explicit hard danger, temporary technical unavailability, or
  auto-eligible warning. Hard blocks remain limited to honeypot, cannot-sell,
  blacklist, sanctions, paused/frozen, or malicious simulation evidence.
- Use bounded cache, retries, and parallel quote workers. Parse provider quote
  expiry when it is present; otherwise bind a conservative local freshness
  deadline. Refresh stale quotes before consent and never change the reviewed
  route after consent.
- Start at `0.5%` slippage and increase only to the user-selected maximum.
  The user-visible per-operation and total fee caps apply to every operation.
  Profitability-first (`allowUneconomicSwaps: false`) is the default; explicit
  cleanup mode (`allowUneconomicSwaps: true`) opts into zero-net dust removal.
- Persist checkpoints before MFA/polling. Resume status polling after restart,
  never create a replacement submission for an existing request, and prove
  source/destination balances before terminal success.
- Execute only MetaMask Agent Wallet quote handles through the controlled
  runtime. Relay, LI.FI, Bungee, Jumper, and similar providers are never Skill
  executors. Service fee remains disabled.

## P1: Product evidence

- Ordinary output is aggregate-only and omits wallet addresses, token
  addresses, hashes, quote/polling IDs, calldata, RPC settings, diagnostics,
  and `.env` details. Advanced/operator surfaces remain separately bounded.
- Skips use concrete categories: danger, no balance, no gas, no quote, fee cap,
  or provider unavailable.
- Validate a garbage-heavy dedicated Agent Wallet across all nine supported
  chains against read-only RPC/reference inventory.
- Produce two fresh controlled canaries: one `per-chain-native` no-bridge swap
  and one cross-chain `single-destination` swap. Each requires exact fresh
  consent, user MFA, terminal status, post-balance proof, and a replay check
  that sends no second transaction.
- Prove forced-process-stop recovery in `awaiting_mfa` and `pending` against a
  live Agent Wallet request.
- Keep the production release gate red until both canary artifacts are fresh.

## P2: Supported desktop scope

- Obtain actual Windows, macOS, and Linux CI/host evidence on Node 22.18 and
  24, including clean Skill-only install, path-with-spaces, session restart,
  interrupted recovery, `.cmd` resolution, and POSIX permissions.
- Publish only desktop Windows/macOS/Linux with Node and MetaMask Agent Wallet.
  Mobile support is out of scope until independently proven.
- Run an independent security review of the exact final bundle before release.
- Split oversized scanner, quote parser, Skill CLI, and HTTP modules only after
  functional canaries, without changing the reviewed behavior.

## Current release boundary

Local tests, build, security audit, read-only Preview, and package verification
are necessary but not terminal swap evidence. The release is not ready until
the P1 canaries and P2 external evidence are complete.
