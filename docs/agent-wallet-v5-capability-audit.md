# MetaMask Agent Wallet CLI capability audit

Date: 2026-07-27

## Current reviewed 6.0.0 addendum

Date: 2026-08-06

The installed reviewed runtime is `@metamask/agent-wallet` 6.0.0. It replaced
the legacy `@metamask/agentic-cli` package after static command-contract
inspection. No wallet operation was submitted during this upgrade.

- `mm swap quote --help` retains `--strategy` and `--all-quotes`.
- `mm swap quote` uses `--from-chain-id` and optional `--to-chain-id`;
  `wallet balance` uses `--chain-ids`.
- `mm swap execute --help` retains quote-id execution but also advertises a
  parameter form that can re-quote. Sweep Dust continues to execute only its
  reviewed quote handle and does not use that parameter form.
- `mm wallet requests watch` binds the polling ID positionally and exposes a
  bounded `--wallet-timeout` of at most 600 seconds. Execute and watch use this
  timeout while status reads remain short.
- `mm transfer` uses `--token`, `--chain-id`, `--to`, and `--amount`; the old
  `--gas-token` flag is not part of the 6.0.0 contract.
- `--smarter`, `--gasless`, and `--batch` are absent from the reviewed help and
  remain disabled. This does not enable service fees.
- Exact-version tests, Skill packaging, release verification, and fresh
  read-only Previews are required before this upgrade becomes live-canary
  evidence.

The 5.2.0 command table below is retained as historical evidence and must not
be used to construct 6.0.0 commands.

## Current reviewed 5.4.0 addendum

Date: 2026-08-05

The installed reviewed runtime is now `@metamask/agentic-cli` 5.4.0. The
upgrade was accepted only after exact-version regression, packaged Skill, and
release-bundle verification. The checks used version and help commands plus
the bounded project Preflight; no wallet operation was submitted.

- `mm swap quote --help` confirms `--strategy` and `--all-quotes`.
- `mm swap execute --help` confirms quote-id execution.
- Project Preflight confirms quote-handle and status-polling contracts, while
  keeping sequential fallback and experimental execution disabled.
- `--smarter`, `--gasless`, and `--batch` are absent from the reviewed quote
  help and remain disabled. This does not enable service fees.
- Current Preflight is blocked only by bounded Agent Wallet backend readiness;
  it does not authorize execute until that external condition clears.

The remainder of this document records the historical 5.2.0 audit evidence.

## Scope

The globally installed and reviewed runtime is `@metamask/agentic-cli` 5.2.0.
The audit used only read-only version, status, help, and chain-list commands. It
did not submit wallet operations.

## Confirmed public CLI contracts

| Capability | Confirmed command contract |
| --- | --- |
| Version | `@metamask/agentic-cli/5.2.0` |
| Browser login | `mm login browser [--otp-pair] [--no-wait]` |
| Quote strategy | `mm swap quote ... [--strategy <cost,speed,impact,output>]` |
| Quote comparison | `mm swap quote ... [--all-quotes]` |
| Quote execution | `mm swap execute --quote-id <id>` |
| Strategy-aware re-quote | `mm swap execute ... [--strategy <cost,speed,impact,output>]` |
| Swap status | `mm swap status --quote-id <id> [--tx-hash <hash>]` |
| Request status | `mm wallet requests watch --polling-id <id>` |
| Gasless transfer | `mm transfer ... [--gas-token <symbol-or-address>]` |
| Trading mode edit | `mm wallet trading-mode set <guard|beast>` with MFA-aware wait |
| Policy edit | `mm wallet policy set --policy <yaml>` with MFA-aware wait |
| Earn | `mm earn markets|positions|supply|withdraw` through LI.FI |

## Important limits

- The public 5.2.0 help does not expose a multi-token batch request, a
  multi-quote execute command, or an explicit atomic-batch identifier.
- An Agent Wallet CLI "update available" warning is not an approval to upgrade
  this runtime contract. `5.2.1` or any later version remains unsupported until
  the exact version/help compatibility tests pass and this audit plus operator
  docs are updated.
- Public MetaMask Help Center batch-sell documentation describes a MetaMask
  product flow, not an Agent Wallet CLI execution contract. It is same-network
  only, targets stablecoins, and says standard MetaMask swap fees apply per
  token. Sweep Dust must not infer a bindable multi-token native sweep execute
  surface from that product documentation.
- The public swap help does not expose a gas-token or gasless flag. A gasless
  swap can only be treated as present when the returned quote explicitly
  identifies that route and its fee payment.
- `--all-quotes` is compare-only and does not create a batch execution surface.
  Sweep Dust uses it to validate the ranked candidate set, then executes only
  the selected candidate through the regular quote-id execute command.
- Smart or smarter swap routing is not a separate reviewed Sweep Dust execution
  capability in the 5.2.0 contract. Even if help text advertises smart-routing
  flags later, Sweep Dust keeps `smarterSwapRouting:false` until a typed
  Preview/consent/execute binding is reviewed.
- `swap execute --quote-id` remains the controlled execution contract.
- No integrator, affiliate, referral, fee-recipient, split-recipient, or
  service-fee flag is exposed by the probed swap commands.
- Agent Wallet 5.2.0 exposes the Agent Wallet EIP-155 chain set through
  `mm chains list`. Sweep Dust continues to expose
  its reviewed 9-chain production allowlist; the other 35 are diagnostic-only
  until inventory, routing, and execution evidence are added deliberately.
- On Windows, some successful read-only commands can keep an internal handle
  open after emitting complete structured output. The project runner closes
  only that completed child after a bounded idle period. Execute never uses
  this behavior.
- `mm doctor --toon` returns readiness fields inside the exact top-level
  `data:` wrapper. Sweep Dust accepts either that reviewed v5 shape or the
  legacy top-level shape, rejects duplicate or misplaced readiness fields, and
  never includes nested diagnostics in the public doctor report.

## Sweep Dust decisions

1. Keep deterministic source-chain grouping, but retain sequential quote
   execution until MetaMask exposes and documents a bindable multi-token batch
   contract.
2. Quote strategy is now bound through settings, quote request, retained plan,
   Preview hash, consent, and execute binding. Explicit strategy use fails
   before quote when the machine-readable v5 capability is unavailable.
3. Request every executable quote with `--all-quotes --json`; require the
   recommended quote to equal candidate zero, bind candidate/route hashes into
   Preview and consent, and submit only that selected quote handle.
4. Accept gasless swap behavior only from structured `gasIncluded`,
   `gasIncluded7702`, `gasIncludedBreakdown`, `feeData.txFee`, and source-amount
   fields. Bind fee-token identity through an opaque asset hash and expose only
   its chain, symbol, amount, and USD value.
5. Keep native reserve/refuel fallback until gasless swap support is proven for
   the selected route.
6. Keep `serviceFee.enabled=false`; 5.2.0 did not expose a supported collection
   mechanism in the probed swap command surface.
7. Do not integrate `mm earn` into Sweep Dust.

## Remaining probe work

- Find and execute a controlled route where Agent Wallet actually returns
  `gasIncluded7702: true`; current Base read-only candidates were native-paid.
- Verify terminal v5 status output after a controlled canary.

## Public MetaMask Product References

- MetaMask Help Center, "How to sell multiple tokens in one transaction":
  https://support.metamask.io/trade/batch-sell/
- MetaMask Help Center, "How to use gasless swaps":
  https://support.metamask.io/trade/swap/gasless-swaps/
- `@metamask/agentic-cli` npm package page:
  https://www.npmjs.com/package/@metamask/agentic-cli

## Integrated contract evidence

- The installed runtime is 5.2.0. Controlled execution requires this exact
  reviewed version plus machine-readable quote-id execute, polling-id watch,
  quote-id status, quote strategy, all-quotes, and gas-token contracts.
- Typed v5 fixtures verify strategy, all-quotes, and transfer gas-token flags.
  Missing optional flags keep those capabilities disabled instead of blocking
  the proven quote-id execution path.
- Strategy drift, duplicate criteria, unsupported version use, and quote/execute
  binding mismatch are covered by fail-closed regression tests.
- Structured CLI error codes are prioritized over free-form messages for
  bounded quote and execute failure categories. Unknown or malformed codes
  retain the existing safe fallback.
- CLI and HTTP status preflights abort the underlying Agent Wallet command when
  their deadline expires. The 5.2.0 upgrade rechecked version/help contracts;
  local command-runner regression coverage now proves a read-only command that
  emits complete structured success and then hangs is closed after the reviewed
  idle window, including its descendant process tree.
- A fresh empty-`MM_HOME` `auth status` probe on 2026-07-24 completed in
  784 ms, returned the structured unauthenticated state, and left no matching
  `mm` or `node` process. This proves the clean-profile status path no longer
  hangs; interactive login/onboarding remains a separate clean-machine gate.
- Global 5.2.0 project doctor completed authenticated/initialized CLI health in
  Guard Mode with `cliVersionCompatible: true`. A direct `mm auth status --toon`
  attempt timed out once in this Windows session, so controlled live execute
  still uses the bounded project doctor/runtime checks instead of raw CLI output.
- The previous 5.1.0 authenticated preflight completed in Guard Mode, and the
  read-only chain audit parsed all 44 EIP-155 entries with all 9 configured
  production chains present. Both checks left zero Agent Wallet child
  processes.
- Authenticated Base read-only probes confirmed structured JSON `allQuotes`,
  applied strategy, a first-ranked recommended quote, typed route economics,
  fee data, gas sponsorship flags, and a variable candidate count. No quote
  identifier, address, transaction, or execution payload was exposed publicly.
- Installed v5 code and read-only output confirm that `gasIncluded7702`
  selects gasless relay execution, `feeData.txFee` carries the fee-token
  amount/asset/USD, and `gasIncludedBreakdown` separates total source amount
  from swap source amount. Sweep Dust validates and binds those fields.
- The probed native-paid Base candidates expose `networkFee.amount/symbol` but
  no network-fee USD. Sweep Dust now conservatively derives `networkFee.usd`
  from current source-chain native balance valuation, includes it in the
  per-operation fee total, and requires complete coverage before execution.
  Missing valuation evidence blocks the route, and execute refreshes the
  estimate against the reviewed cap before submission.
- Smarter swap routing, atomic multi-token batch, and integrator service fee
  remain disabled.
