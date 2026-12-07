# Sweep Dust Skill

This document describes the intended MetaMask Agent Skill shape for Sweep Dust. It follows the public `MetaMask/agent-skills` pattern: a small Skill entry point, reference-style contract details, workflow steps, and explicit safety rules.

## Skill Entry

- Name: `sweep-dust`
- Boundary: MetaMask Agent Wallet only
- Flow: `inventory_scan -> preview -> bounded_consent -> chain_by_chain_execution` (`4`-stage `skill.flow`)
- Runtime contract: 8 public commands (`preflight`, `--preflight` alias, `inventory`, `preview`, `refine`, `consent`, `execute`, `status`)

The Skill bundles the existing planner/executor as one standalone runtime (`guard-mode-consent-bound`). It does not require a separately installed server or create a second router, quote engine, custody path, or transaction path. The package has no install hooks and downloads no executable code at runtime.

## Guard Mode And Encrypted Local BYOK

The standalone Skill supports both **Guard Mode (`server-wallet` + `guard`)** and **Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`)** with `"auto"` detection in `preflight`, and rejects unencrypted BYOK and `beast` mode before Preview/consent consumption or process spawn. On first run, it automatically generates a 32-byte hex `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY` into an owned, non-symlink `<state-root>/runtime.env` (`0600`) and safely adopts eligible legacy state directories without reading workspace `.env` files.

The Skill never asks the user to paste a mnemonic, password, private key, or `.env` value in chat, and never writes `MM_PASSWORD` to `runtime.env` or disk. For Encrypted Local BYOK, `execute` reads the local unlock password only via hidden interactive terminal TTY prompt on `stderr` (or volatile in-memory `MM_PASSWORD`) before consuming `consentProof`. For repository/operator setups, `SWEEP_DUST_BYOK_MM_HOME` isolates the BYOK profile from `MM_HOME`.

## Workflow

1. Read inventory through MetaMask Agent Wallet balance discovery and safe read-only fallbacks without requesting swap quotes.
2. Show chain-grouped assets with opaque selection ids; the user may exclude tokens or native balances before quoting.
3. Reuse the encrypted inventory snapshot to build a read-only Preview without repeating the full scan.
4. Return a compact Skill response with a shortened active-source fingerprint, sweep mode, source chains, destination only for `single-destination`, selected dust value, executable count, blocked count, top skip reasons, review limits, slippage, and gas kept on each chain. Preview and registry hashes stay in the local session/token binding, not the ordinary response.
5. Keep MetaMask quote calls serialized under a bounded read-only budget. Preserve completed quotes and show unquoted remainder as blocked instead of waiting indefinitely.
6. Show one bounded consent object to the user.
7. After separate explicit approval, issue a short-lived one-time consent proof and submit execution only with that proof plus the exact Preview intent token; balances and risk evidence are refreshed before any execute call.
8. Execute only the retained reviewed plan. The job runner rejects a hash-only
   request without both the retained plan and retained Preview and never obtains
   replacement quotes under old consent.
9. Immediately before each submission, re-read the active wallet and revalidate
   that step's expiry, balance, risk evidence, signed registry, fees, slippage,
   chains, and execution lease. A later-step drift preserves prior terminal
   progress but stops that step without changing the reviewed plan.
10. Treat queued and running jobs as pending states. Only an actual
   `AWAITING_MFA` wallet state maps to `awaiting_mfa`; `PENDING`, `BROADCASTED`,
   and `APPROVED` remain running and are not success. Completion also requires
   every applicable fresh source-token reduction and cross-chain
   destination-native increase. An uncertain possible broadcast maps to
   `submission_state_unknown`, forbids automatic resubmission, and requires
   reconciliation. Terminal `status` output includes the same sanitized
   per-chain/per-asset `outcomeSummary` as the HTTP job surface when asset
   outcomes were recorded.
11. Preserve partial progress when one chain fails or times out.

## Inventory

The preferred inventory path is MetaMask Agent Wallet `wallet balance` JSON shaped as `data.chains[].tokens[]`.

Accepted read-only fields:

- chain id
- asset id
- token type
- token address for ERC-20 assets
- symbol/name
- amount
- USD value
- decimals, when available
- amountRaw, when available

If decimals are missing, the runtime first may use read-only MetaMask Agent Wallet token metadata (`mm token assets --asset-ids <CAIP-19 id>`) and then read-only RPC metadata. If raw balance is missing, it may use read-only `balanceOf` resolution. Missing raw balance remains a blocker; it does not become executable.

## Preview Output

The bundled `preview` command returns:

- `skill`: fixed descriptor and flow
- `summary`: compact route/review-limits/skip summary with sweep mode,
  destination when applicable, source chains, a shortened active-source
  fingerprint (or `unavailable`), selected dust value, fee totals, executable
  count, blocked count, execution group count, top skip reasons,
  `maxTotalOutflowUsd` from the Guard Mode recommendation, and
  `serviceFeeStatus` confirming the disabled Sweep Dust service fee, plus
  `quotePlanReady`, `executionAuthorityVerified`, `submissionReady`, the
  deprecated plan-only compatibility alias `executionReady`, `expectedResult`,
  and bounded `recommendedAction`; the
  full wallet address is never returned
- `advanced`: redacted operator details, including safe `executionGroups` plus
  `assetPreview` with selected asset rows and blocked reason rows capped for
  chat-sized output plus omitted counts when additional rows are hidden
- `assets`: ERC-20 and native rows grouped by chain; pre-quote `inventory` displays up to 50 public rows (<32 KB) while quoted `preview` and `refine` include every selected and blocked row through the shared 512-row cap (`totalCount`, `displayedCount`, `hiddenCount`, `truncated: false`); each displayed row has `assetType`, display-only symbol, amount, USD value, executable/blocked status, opaque Preview-specific `selectionId`, safe route, expected/minimum receive output (with `buyDecimals` for ERC-20 targets), estimated fee, and applied slippage when quoted. The complete selection binding stays only in the encrypted local session.
- `inventoryParity`: optional redacted aggregate inventory coverage summary
- `consent`: exact bounded consent object
- `previewIntent`: public expiry and local-session binding marker. The opaque
  session handle is retained by the local runtime or UI transport and submitted
  automatically; ordinary Skill output does not print it and never asks the
  user to type it. Settings, preview hash, token-registry hash, retained plan,
  and local-session binding stay inside the encrypted session and internal
  signed Preview intent
- encrypted local Preview sessions also bind the exact installed runtime SHA-256; update or rollback invalidates them and requires fresh consent

`inventoryParity` is aggregate-only. It may include `inventoryCoverageExplanation` and bounded diagnostic detail buckets such as raw-balance subcategories (`decimalsUnavailable`, `balanceOfUnavailable`, `metadataResolverUnavailable`, `displayedAmountRoundsToZero`, `readOnlyRawBalanceUnavailable`) or no-quote/route-or-destination quote coverage subcategories, but it must not contain token addresses, symbols, wallet addresses, raw reasons, quote ids, polling ids, transaction hashes, calldata, approvals, or provider payloads.

`advanced.assetPreview` is display-only. Each selected
`admission: "AUTO_ELIGIBLE"` row identifies an ERC-20 with its chain, symbol,
and deterministic address-free `tokenFingerprint` (when a token is sold), so
same-symbol tokens remain distinguishable without exposing an address. It also
shows the exact human sell amount, target symbol, expected/minimum receive
amounts, selected route/provider, approval requirement, applied and maximum
bound slippage, estimated fee, and a safe gas-payment summary when the quote
supplies one. Route selection and gas summaries exclude quote/route/source-asset
hashes and raw amounts. Blocked rows expose only chain id, blocked reason group,
diagnostic code, and admission `TECHNICALLY_UNAVAILABLE` or `HARD_BLOCKED`.
Token addresses, quote ids, polling ids, calldata, raw provider payloads, and
blocked-token symbols stay out of this compact advanced surface. The selectable
`assets` surface keeps opaque row ids for checkbox/refine flows.

`summary.recommendedAction` is the one-line action the client should show after
Preview. It can tell the user to review selected assets and consent, wait for
lower fees, try per-chain native first, choose another explicit destination, or
leave assets untouched. It must not include token addresses, quote ids, calldata,
or raw diagnostics.

`summary.quotePlanReady` is true only when the Preview contains a complete
quoted plan. It never means that a transaction can be submitted.
`summary.executionAuthorityVerified` reports the independently verified Agent
Wallet execution authority, and `summary.submissionReady` is true only when
both the quoted plan and that authority are present. Clients must gate submit
controls exclusively on `submissionReady`. `summary.executionReady` is a
deprecated compatibility alias for `quotePlanReady` and must not enable
submission.

A source network with incomplete scan coverage is unknown, not empty: the runtime blocks execution until a fresh Preview has complete ERC-20 inventory coverage for every selected source chain.

Refinement accepts only opaque selection ids. Excluding a native row removes that native bridge candidate before quoting, just as excluding an ERC-20 row removes its swap or bridge candidate. Token-selection rows carry `admission: "AUTO_ELIGIBLE"` because only executable token steps receive checkbox ids.

## Consent Binding

Execution consent must bind:

- action: `SWEEP_DUST`
- execution boundary: `metamask-agent-wallet`
- execution provider: `metamask-agent-wallet`
- source chain ids
- sweep mode: `single-destination` or `per-chain-native`
- destination chain id and token/symbol for `single-destination`; omitted for
  `per-chain-native`
- max dust USD per token
- max gas and fees USD per operation and total fee cap (`--max-total-fees-usd`, default `10`, cap `100`)
- profitability-first default (`allowUneconomicSwaps: false`) unless cleanup mode (`true`) is explicitly selected
- max slippage; equal to applied slippage in the ordinary flow
- ordered Agent Wallet quote strategy; empty means provider default
- gas kept per source chain
- adaptive mode
- required consent: `EXECUTE_REAL_SWAPS`

The visible consent object does not expose service-fee fields, preview hash, or
token-registry hash in the ordinary Skill response. The local encrypted session
and signed Preview intent bind `serviceFee.enabled:false`, preview hash,
token-registry hash, retained plan, route, quote handles, caps, and selected
assets internally. Any visible consent mismatch or internal binding mismatch
blocks execution.

## Safety Rules

- Always preview first; never execute from a stale preview.
- Sweep Dust execution requires the existing encrypted BYOK wallet; a
  server-wallet can pass generic CLI health checks but cannot become the source
  of the user's existing assets in this flow.
- Never accept raw calldata, raw transaction objects, router payloads, approvals, provider requests, quote ids, or execution-provider fallback from the caller.
- Do not show external executor choices or charge an additional Sweep Dust service fee in this MVP.
- Keep GoPlus hard-danger verdicts fail-closed.
- Do not make honeypot, cannot-sell, blacklist, paused/frozen, sanctions, or unsafe safety-feed/simulation verdicts executable.
- Benign missing, omitted, incomplete, or unavailable provider coverage, including unavailable liquidity evidence, may be `AUTO_ELIGIBLE` in adaptive Preview and reach MetaMask quote/simulation. Explicit proxy, owner-control, owner-mint, mutable-fee, mutable-blacklist, tax-above-policy, honeypot, cannot-sell, blacklist, paused/frozen, sanctions, or unsafe safety-feed/simulation signals remain `HARD_BLOCKED`; no admission result can bypass quote, route, fee, slippage, approval, consent, or execute gates.
- Keep the per-chain gas buffer protected.
- Use small review limits for MVP/demo execution.
- Execute chain by chain, not as a monolithic all-chain operation.
- Reserve execute atomically in local SQLite: one idempotency key maps to one Preview, one Preview can create one job, and only one job may be queued, running, or awaiting MFA at a time across local processes. Reserved mode, key, Preview/registry hashes, source/destination route, and provider list cannot be rewritten later. A `pending` account may be bound once to a validated EVM address and is then immutable.
- Real execution requires fresh explicit user/operator consent.

Current local evidence does not prove that a configured password is correct:
readiness currently verifies only that a non-empty runtime unlock exists, while
the reviewed execute command still fails closed on an invalid unlock. A
non-signing wrong-password probe remains open. Live evidence also remains open
until an isolated BYOK profile is configured, its address is verified, a fresh
read-only inventory and Preview complete, and a separately consented terminal
canary is reconciled. None of those steps is authorized by local tests.

## Demo Flow

1. User expresses a sweep request in any of 12+ supported languages (`--intent`, up to 500 chars) or explicit route flags (`per-chain-native` or `single-destination` with explicit destination chain/token). If ambiguous, the agent asks one short clarification question preserving extracted parameters.
2. In the ordinary flow, the user adjusts only token threshold, maximum slippage, fee budget, and optional cleanup opt-in (`--allow-uneconomic-swaps`, default `false`).
3. Maximum slippage defaults to `0.5%`, with no higher retry unless the user explicitly selects a higher maximum. The runtime then starts Agent Wallet quoting at `min(0.5%, selected maximum)` with concurrency `4` and retries at most once at that selected maximum. It supplies gas-kept-on-chain defaults; a different first-attempt slippage exists only in Advanced/Operator settings.
4. Skill calls preview.
5. Skill shows summary, blocked reason groups, and bounded consent.
6. User explicitly approves exact consent without retyping the bound fields:
   hashes, wallet addresses, and Preview tokens stay in the local session; the
   runtime issues one Preview-bound five-minute proof and retains only its hash.
7. Skill submits execute with the runtime-retained preview intent token and `consentProof` (and in Encrypted Local BYOK mode, `execute` prompts via hidden TTY on `stderr` before consuming `consentProof`).
8. Background/runtime worker executes one source chain at a time and reports safe completed/failed/remaining chain counters. Pending, broadcasting, and awaiting-MFA states are not success; uncompleted Stage-2 target conversions stop as `partially_completed` (`stage2_target_conversion_requires_fresh_preview`).
9. Terminal status shows received native assets, estimated fees by source chain, completed/failed/skipped asset counts by chain, and bounded failed/skipped reason codes without quote ids, polling ids, transaction hashes, token addresses, raw Agent Wallet output, or calldata.

## Why Agent Wallet Native

A normal external dapp would require repeated approve/sign/confirm prompts across chains. Sweep Dust is better as an Agent Wallet Skill because the user can review one bounded preview and consent once to a constrained chain-by-chain execution plan.
