# Sweep Dust Project Status

Updated: 2026-08-13

This file is the short current-state index. Detailed chronological evidence
remains in [agent-progress.md](agent-progress.md). Architectural decisions are
indexed in [decisions/README.md](decisions/README.md).
The active release blockers are tracked in
[production-ready-v1-worklist.md](production-ready-v1-worklist.md).

## Current Phase

- Current BYOK MVP path: one active encrypted `byok` Agent Wallet address is
  the inventory owner, quote owner, and signer. The expected address is a local
  assertion only; server-wallet is rejected for existing-user assets. One exact
  Preview plus one consumed consent proof binds the complete batch, and active
  account drift invalidates it before any submission. Swap execution is now
  fail-closed before spawn until an independently signed full-package Agent
  Wallet manifest is available; production never forwards `MM_PASSWORD` or
  `MM_MNEMONIC`. An offline ephemeral-key fixture proves that the real runner
  forwards only `MM_PASSWORD`, only to the exact controlled execute grammar,
  and only after re-verifying the complete signed tree immediately before
  spawn. This is local test evidence, not production authority or readiness.
- The runtime browser-wallet/delegation branch and endpoints were removed from
  the active flow. A 571-line legacy `metamaskExtensionDustSweepIntent`
  compatibility schema intentionally remains with machine-readable
  `deprecated: true` and `executionAuthority: false`; removing that public API
  surface is a breaking deletion and requires fresh explicit approval.
- Offline hardening now enforces the source-account binding across Agent Wallet
  inventory reads, coalesces only concurrent identical per-chain reads, limits
  native RPC balance concurrency to two, and retries slippage only for
  liquidity/no-route failures. Every quote request now also reads the live
  active wallet immediately before and after the request; HTTP Preview does not
  cache that security-sensitive address. Account drift discards the quote before
  it can become executable. These are local behavior guarantees, not live wallet
  evidence.
- The Agent Wallet child environment is allowlisted. Swap execution is blocked
  before spawn pending an independently signed complete CLI bundle manifest;
  help, read-only commands, and task termination receive no credentials. Workspace
  `.env` rejects wallet credentials before applying any parsed value. The
  former `SWEEP_DUST_TEST_WALLET_PRIVATE_KEY` ingress, selector commands,
  Doctor fields, and live-readonly derivation path have been removed; read-only
  inventory now requires exact consent for the active Agent Wallet. The reviewed
  CLI resolver rejects symlink/junction package paths, enforces canonical
  containment, and revalidates file identity immediately before `spawn`; these
  path checks are defense-in-depth and do not replace the missing signed bundle
  authenticity proof. The pure Ed25519 bundle verifier rejects missing, extra,
  changed, linked, escaping, case-colliding, or over-bounds files; production
  deliberately embeds no trust key or self-enrolment path.
- The isolated BYOK `MM_HOME` is carried through init, inspect, scanner, quote,
  and execute; init rejects the same path as the existing profile and doctor
  checks the safe isolation state.
- Background execute now requires the retained reviewed plan and Preview. It
  never obtains an alternate quote under old consent. Immediately before each
  submission, the current step revalidates account, expiry, balance, risk,
  fee/slippage, chains, and lease without invalidating prior terminal progress.
  It also reloads the current signed/governed registry source and requires its
  hash to remain equal to the Preview-bound hash before every operation.
- `PENDING`, `BROADCASTED`, and `APPROVED` remain `running`; only actual
  `AWAITING_MFA` maps to awaiting MFA. Possible-broadcast uncertainty is
  `submission_state_unknown`, requires reconciliation, and is never retried
  automatically. Terminal `REJECTED`, `FAILED`, and `EXPIRED` output is
  recognized as terminal failure. Mixed recovery verifies and credits any
  terminal-success group and its post-balance evidence before recording a
  separate failed group; recovery still never resubmits.
- HTTP status applies the Sweep Dust BYOK-only overlay: server-wallet and an
  invalid/mismatched expected address keep execute disabled while exposing only
  a shortened active-address fingerprint and safe booleans. Public POST request
  schemas reject signer/secret fields before any pipeline or job side effect.
  HTTP Preview intent now also binds a digest of the complete retained execution
  plan, including opaque quote handles; retained-plan drift fails before execute.
- Ordinary Web Preview shows only the shortened BYOK source fingerprint (or
  unavailable), omits registry/signature/internal hashes, and asks for one
  single-use immutable application-batch confirmation in a structured native
  dialog. The review includes source chains, destination, selected value,
  maximum outflow, route-fee estimate and cap, slippage, cleanup cost, disabled
  Sweep Dust fee, expiry, every operation/skipped row through 512, safe token
  fingerprints, and an explicit sequential/non-atomic warning. Escape, Cancel,
  any input change, selection drift, or expiry closes it without creating a
  job. Native dialog focus containment, visible focus styles, forced-colors
  rules, responsive layout, and an 80-row selection page keep the review
  keyboard/zoom usable. Guard TTL/window and separate MetaMask-confirmation
  copy are absent; summary-only output remains address/fingerprint/hash-free.
- A running read-only Preview now exposes an explicit `Cancel Preview` control.
  Cancellation invalidates the client attempt before the server cancellation
  request, so a late response from the old job cannot restore a stale Preview
  or enable submission. Page close uses the same invalidation fence.
- Safe local metrics now derive SQLite integrity, active-job audit-pressure
  buckets, queued-job depth, process-local execution-lease losses, and the
  active unknown-submission flag without exposing identifiers, audit contents,
  paths, hashes, or raw errors. Successful encrypted SQLite backup publication
  now records a private authenticated receipt bound to the exact artifact
  digest; metrics expose only pass/stale/missing/unavailable and age, never the
  receipt, backup path, filename, or digest.

- Runtime target: exact reviewed MetaMask Agent Wallet CLI `5.2.0` from
  `@metamask/agent-wallet`; the MVP uses one active encrypted existing-wallet
  BYOK address and retained Agent Wallet quote handles.
- The standalone Skill runtime now forces the isolated existing-wallet BYOK
  boundary for preflight, Preview, and execute; server-wallet is rejected, and
  one two-step Preview consumes one consent before two retained submissions in
  the injected execution model. Production execute checks bundle authority
  before opening session/job stores or consuming consent, so the current
  unsigned build makes zero execute calls and returns a bounded blocker.
- GoPlus security evidence is now loaded once per request/chain and reused by
  adaptive admission only when complete and source-bound; incomplete evidence
  retains the fail-closed lookup/fallback path. Provider candidates are scoped
  to balances in the current inventory instead of absent curated assets on
  unrelated chains. Independent 32-token metadata batches use bounded
  concurrency two, reducing worst-case prefetch from 16 to 8 waves without
  changing request count, cache eviction, or Preview freshness.
- Maximum-coverage Preview now considers every unknown token with a positive
  resolved balance after the user grants the one-session read-only external
  evidence permission. Complete positive evidence is eligible, and benign
  unavailable/omitted/incomplete provider, liquidity, or security coverage may
  remain `AUTO_ELIGIBLE` so the token reaches MetaMask quote/simulation instead
  of being silently omitted. Explicit proxy, owner-control/mint, mutable
  fee/blacklist, tax-above-policy, honeypot/cannot-sell, blacklist,
  paused/frozen, sanctions, or unsafe feed/simulation evidence is
  `HARD_BLOCKED`.
- Ordinary CLI, HTTP, and UI use cleanup-over-profit by default while retaining
  positive-output, fee, slippage, risk, native-reserve/outflow, fresh-balance,
  Preview, and consent gates. Scanner and pipeline share the 512-row cap,
  preserve raw-positive balances that round to zero, and accept display symbols
  with quotes, spaces, `$`, or Unicode without using them as identity. Adaptive
  lookups and quote scheduling default to the existing cap of four. Skill
  inventory keeps all retained rows selected even when only 50 are displayed;
  empty-exclude refine keeps all, while named exclusions remove only those rows.
- The current complete offline suite passes 132 test files and 3,349/3,349
  tests, including strict test typecheck, followed by a fresh production build.
  It covers the P0 pre-spawn/recovery/storage/deadline/valuation/privacy/review/
  API/hermetic boundaries and the P1 storage, routing, HTTP, supply-chain, UI,
  observability, documentation, packaging, and publication contracts. Final
  security/package/bundle/release evidence for this exact post-documentation
  snapshot is recorded in the latest `agent-progress.md` entry below; none of
  those artifacts grants execution authority or replaces live canaries.
- Native product RPC/metadata transport now accepts only compiled curated
  same-chain RPC origins and the exact compiled official metadata provider.
  Custom `*_RPC_URL`, metadata-RPC, and GeckoTerminal origins require an
  explicitly caller-injected read-only transport/resolver; a hostname supplied
  through configuration can no longer reach native fetch and use DNS rebinding
  to target a private address. Literal private/reserved/loopback hosts,
  credentials, query/fragment, and redirects remain rejected.
- `skill:package` now shares the compiled-runtime freshness gate with
  `release:bundle` and refuses to package source changes made after the last build.
- Skill packages and full release manifests declare `executionMode:
  quote-only` plus `requiresExternalAgentWalletAuthority: true`; strict
  verifiers reject omission or any contradictory executable claim. Packaging
  read-only Preview cannot turn missing Agent Wallet authority into production
  execute readiness.
- Three non-live or external-contract blockers remain. The reviewed CLI has no safe, typed,
  non-signing password-validation probe, so readiness can prove only that an
  unlock value is configured; an exact wrong password still fails closed at
  execute without retry or diagnostic leakage. Its quote response also exposes
  an opaque handle without a typed owner/signer field; live active-wallet checks
  now bracket every quote and execute call, but the application cannot
  cryptographically inspect handle ownership. Deleting the legacy public Extension
  compatibility schema remains approval-blocked as a breaking API change.
- Remaining external evidence: an actual isolated BYOK profile and unlock, a
  fresh live read-only inventory and Preview, and only then a separately
  reviewed exact consent plus terminal canary. None of that evidence exists
  from this offline hardening pass. The current local `.env` still contains the
  name of the removed legacy private-key slot and is now deliberately rejected;
  its value was never read or printed, and the file was not modified.

## Historical Current-Phase Log

The dated bullets below preserve earlier evidence and may describe superseded
Guard/server-wallet or Extension/delegation work. They are not the current BYOK
product path or current release evidence. The still-present compatibility
schema is tracked as an explicit blocker above rather than an active flow.

- Active v6 documentation now lives in `goal-v3-agent-wallet-v6.md`; the old
  v5 contract is explicitly historical and no active plan/spec links point to
  it. Release readiness now verifies that the active Windows installation
  guidance also pins `@metamask/agent-wallet` `6.0.0` and Node `>=22.18`.
  The ordinary Web flow exposes `Clean up within fee limit`, bound to the
  existing fee, quote, risk, and post-balance controls, instead of silently
  dropping zero-net valid dust routes.
- Web Preview now requires one explicit in-memory permission to use external
  read-only portfolio and token-safety providers. It is reused only while the
  page remains open and is discarded on page close; execute never uses that
  permission in place of fresh Preview, bounded consent, or MFA.
- Agent Wallet all-quotes parsing now retains a bounded provider expiry when
  v6 actually returns one and rejects malformed or contradictory expiry values.
  When no provider expiry exists, Preview keeps the conservative local
  freshness deadline rather than inventing provider evidence.
- After the ordinary one-time read-only evidence consent, adaptive admission now
  enables bounded built-in Honeypot.is sellability simulation by default when
  GoPlus omits or cannot provide evidence. It sends only chain id and token
  address and remains operator-disableable. Provider coverage is currently
  Ethereum, BSC, and Base only; this is not nine-chain simulation evidence.
- Missing liquidity metadata no longer short-circuits GoPlus or sellability
  evidence. Explicit unsafe evidence still hard-blocks the token; otherwise
  liquidity absence is a bounded warning that continues through quote and
  simulation safeguards.
- ADR 0006 preserves the MetaMask-only executor boundary for the remaining six
  chains: exact sell-route simulation must arrive as a reviewed typed MetaMask
  pre-sign capability, not through external quote/calldata forwarding.
- Latest local verification after durable post-balance proof persistence:
  focused pipeline/recovery/store tests (179), build, and `security:audit-local`
  pass. `release:check` remains correctly red: both fresh terminal canary
  artifacts are missing, and independent exact-bundle security plus macOS/Linux
  runtime evidence remain external requirements.
- A bounded read-only v6 quote-shape probe reached the Agent Wallet after safe
  preflight but returned a sanitized generic quote-command failure. It created
  no transaction, signature, or MFA request, and does not count as live quote
  shape evidence.
- Fresh compact live read-only Previews passed for both all-nine-chain routes:
  `per-chain-native` and `single-destination` to Linea ETH. Each found zero
  ERC-20 assets in the active dedicated Agent Wallet and therefore planned zero
  operations; neither result can prove quoting, execution, or a terminal canary.
- Agent Wallet command resolution now accepts only the reviewed v6 package from
  the standard global install or a verified explicit path. `PATH`, workspace,
  and npx-cache discovery are rejected; the actual local standard installation
  passed bounded preflight through this resolver.
- Active API descriptions, security-review text, and their audit fixtures now
  consistently use the Agent Wallet v6 contract. The focused security and HTTP
  contract suite passes; historical v5 material remains isolated from active
  release guidance.
- The release documentation gate now also rejects a v5 regression in the
  active security checklist or service-fee design and requires ADR 0003 to
  remain superseded by ADR 0005. Focused release/quote/pipeline tests (197),
  build, and `release:check:structural` pass.
- Public npm metadata confirms `@metamask/agent-wallet` `6.0.0` is latest and
  requires Node `>=22.18`. Its published README has no documented typed
  sellability simulation, so ADR 0006 remains the honest all-nine-chain
  release blocker rather than inventing an external execution path.
- CI is configured for Windows/macOS/Linux on Node `22.18.0` and `24`. Fresh
  local Windows portable verification passed on Node 24 with 11 Skill files,
  394 release files, 18 Skill checks, and 17 release checks; actual macOS/Linux
  runner evidence remains a release blocker.
- The refreshed Windows standalone Skill smoke also passes from an isolated
  temporary directory with spaces and Unicode, no repository checkout or Skill
  `node_modules`, and a reviewed v6-shaped mock Agent Wallet package. This is
  local mocked evidence only, not clean-install proof on macOS/Linux or a live
  wallet canary.
- The current complete local suite passes: 115 test files and 2,930 tests. Its
  CI workflow contract now asserts the exact reviewed Node matrix `22.18.0`
  and `24`, matching the pinned cross-platform workflow.

- Runtime target: exact reviewed MetaMask Agent Wallet CLI `6.0.0` from
  `@metamask/agent-wallet`.
- Execution provider: `metamask-agent-wallet`.
- Execution mode: one active encrypted existing-wallet BYOK address through
  retained MetaMask Agent Wallet quote handles. Browser Extension,
  external-EOA scanner, EIP-7702/ERC-7710 delegation, and typed Sepolia routes
  are not active product flows; ADR 0008 is superseded by ADR 0010.
- External routing: the operator-only `lifi:quote-coverage` diagnostic is
  read-only and cannot create an executable plan; it is not packaged with the
  Skill or bound to Preview, consent, or execute.
- Service fee: disabled until MetaMask exposes a reviewed integrator mechanism.
  `security:audit-local` now also gates the service-fee design for
  terminal-success-only charging, partial-failure accounting, and
  user-visible fee disclosure before consent, so future monetization work
  cannot silently drop those requirements.
- Current work: preserve the completed GoPlus request deduplication and local
  gates, obtain explicit approval before deleting the Extension compatibility
  public API, and wait for the external BYOK/live evidence. None of this
  authorizes a wallet operation.
- Public Agent Wallet 6.0.0 lifecycle evidence confirms a fundamental scope
  gap: server-wallet production can create/list/select a dedicated wallet but
  cannot import an arbitrary existing Extension EOA. BYOK mnemonic mode is not
  production Guard Mode. Skill preflight now uses the active Agent Wallet with
  no wallet identifier or `.env` input and gives bounded login/init/select
  recovery; an empty inventory points to selecting or funding the Agent Wallet.
  Existing-wallet cleanup uses the isolated encrypted BYOK profile. The former
  delegation candidate is historical and is not a fallback.
- Latest verification refresh fixes the reviewed 6.0.0 CLI argv contract:
  `wallet balance --chain-ids`, quote `--from-chain-id/--to-chain-id`, positional
  request-watch polling ID, token transfer `--token`, and bounded 600-second
  wallet-job timeouts. Focused adapter/runner/recovery coverage passes (153
  tests), build passes, and the rebuilt installable Skill Preflight reports
  runtime, registry, and Agent Wallet execution capability `pass` with
  `executeReady:true`.
- Fresh all-supported compact `per-chain-native` Preview passed with
  `execute:false`, but the active Agent Wallet exposed zero ERC-20 assets. A
  separate read-only quote-shape probe reached its 120-second external timeout.
  No transaction, signature, bridge, or MFA request was created.
- Current external validation: the official CLI package changed to 6.0.0, so
  fresh read-only Previews are required before relying on earlier live results.
  The compact output must continue to expose no wallet, token, quote, or session
  data. Live execution remains blocked pending fresh Preview, exact consent,
  MFA when required, and terminal verification.
- Normal execute and persisted restart recovery now retain an immutable step
  type plus exact source-token before/sell binding. A completed `swap` or
  ERC-20 `bridge` requires terminal Agent Wallet status and bounded RPC
  `balanceOf` proof of the expected reduction; the durable recovery marker is
  written only after all required post-balance checks pass. Unavailable or
  unchanged evidence fails the job without another submission. Live
  destination/native reconciliation remains open.
- Fixed a terminal canary blocker in the live scanner: RPC `balanceOf` had been
  cached for the resolver lifetime, so a post-swap check could repeatedly see
  the pre-swap balance. Sequential balance reads are now always fresh; exact
  Agent Wallet `amountRaw` is preferred and bounded RPC is fallback-only, with
  deduplication limited to concurrent identical reads. The clean copied-Skill
  mocked terminal smoke now passes this real source-balance path.
- Current local release evidence: 115 test files and 2,923 tests pass, as do
  build, local security audit, structural release check, standalone Skill smoke,
  and Windows Node 24 portable verification. Production `release:check`
  intentionally remains red until both strict terminal canary artifacts exist.
- Preliminary exact-bundle security review found and current source fixed
  stricter risk merge ordering, quoted minimum destination reconciliation,
  nested status parsing, nested `.env.*` release exclusion, critical quote
  warning handling, conservative discovered-token valuation, bounded RPC/feed
  reads, legacy recovery completion, execute/recovery concurrency, plaintext
  SQLite adoption, release junction traversal, and bundled registry trust-path
  overrides. The final rebuilt bundle still requires a separate exact-artifact
  scan before release evidence is complete.
- The same review found a cancellation/execution race. Stale cancellation now
  atomically refuses a live lease; terminal jobs cannot acquire or update with
  one, and Agent Wallet calls stop after terminal transition while bounded
  terminal audit cleanup remains possible.
- Controlled `e2e:live-execute` now acquires the same renewable lease for both
  single-route and sequential multi-chain canaries, binds job/status/wallet
  access to it, maintains heartbeat, and releases in `finally`. A focused test
  proves a competing owner is blocked inside `executeQuote`.
- Standalone Skill execute and synchronous HTTP execute now use the same lease
  boundary after atomic Preview reservation and before consuming or executing
  the retained plan. Focused tests prove a competing process cannot acquire the
  job while either production pipeline is entering its wallet-changing path.
- `security:audit-local` statically gates the controlled canary, standalone
  Skill, and synchronous HTTP lease invariants. The current exact full bundle
  contains 392 verified files and is pending independent exact-artifact review;
  it is not production release evidence yet. Its generated path is recorded in
  the external review handoff so this release-included file cannot stale it.
- The canary evidence template is now also gated to require safe booleans for
  fresh Preview binding, active Agent Wallet binding, token-registry binding,
  and operation-count cap verification. These public canary records still must
  not expose wallet addresses, Preview hashes, token-registry hashes, quote
  handles, or raw diagnostics.
- Compact live-execute preflight now points missing internal bindings back to
  a fresh local Skill/UI Preview session instead of telling ordinary users to
  enter hashes or `.env` values. It still prints only binding-presence booleans,
  not Preview hashes, token-registry hashes, consent values, or raw diagnostics.
- Large-wallet Skill Preview coverage now also proves ordinary `summary` and
  `consent` stay aggregate-only when 50+ assets exist; capped asset rows remain
  in the separate public `assets` surface and the complete binding stays inside
  the local encrypted session.
- Skill implicit-session coverage now also proves the ordinary consent and
  execute JSON omit the active wallet address, `SWEEP_DUST_*` environment
  names, Preview hashes, token-registry hashes, Preview tokens, and consent
  proof while still executing the retained local Preview once.
- Native MetaMask Agent Wallet quote-handle coverage now explicitly rejects
  zero destination output and zero minimum output before planning or execute;
  raw quote handles and calldata remain outside bounded error details.
- Avalanche and Celo chain-surface coverage now also pins their native symbols,
  CoinGecko price ids, and RPC-native-balance fallback boundary so future chain
  metadata drift cannot silently break read-only Preview explanations.
- Preview metadata performance coverage now pins Agent Wallet token metadata
  prefetch batching at 32 assets per call and proves later reads are served
  from cache instead of re-querying Agent Wallet.
- Repeat-submit regression coverage now also pins durable `awaiting_mfa`
  idempotency: pressing execute again with the same idempotency key returns the
  existing MFA-waiting job and does not schedule or submit another execution.
- Fresh release bundle verification passed after the latest source, runtime,
  and docs updates with 371 files.
- Fresh installable Skill package verification passed after the latest runtime
  rebuild with 11 reviewed standalone Skill files:
  `.release\sweep-dust-skill-0.1.0-1785861664`.
- Latest external read-only Preview refresh used compact `--summary-only`
  output and `execute:false` only. `per-chain-native` across all 9 supported
  chains passed with 3 executable operations, 11 skipped groups, estimated
  fees about 0.1377 USD, and no bridge destination. `single-destination`
  across all 9 supported chains into Linea ETH remained partial at the bounded
  deadline: 2 executable operations, 11 skipped groups, estimated fees about
  0.1192 USD, and 2 chains still remaining. These are Preview evidence only,
  not execute consent or terminal canary success.
- `release:check` now reports external evidence gaps explicitly: real live
  swaps remain `requires-consent`, while the independent security scan and
  macOS/Linux runtime evidence remain `requires-evidence`. These statuses keep
  local release checks green only when no local gate fails.
- Canary readiness boundary: read-only Preview and `--summary-only` evidence
  prove only safe Preview behavior. They never count as execute consent or
  terminal canary success; real-swap readiness still requires fresh exact
  consent, MFA completion when required, terminal Agent Wallet success, and
  post-execution read-only verification.
- Latest bounded all-supported per-chain-native read-only matrix completed in
  65 seconds without a CLI/backend timeout. Its plain operator mode found no
  curated candidate; a second run with external dynamic risk and liquidity
  checks also found zero executable operations. The ordinary Skill enables
  this dynamic path after the user's read-only provider consent, while keeping
  scam, unsellable, illiquid, unquoted, or uneconomic assets blocked. No
  transaction was submitted.
- A fresh all-supported single-destination read-only run against another
  explicit supported destination again reached its bounded deadline with
  partial coverage and no executable operation. This is an external
  provider-latency blocker; ordinary output remains aggregate-only and does
  not expose internal timeout or diagnostic codes.
- Custom multi-source Preview now bulk-prefetches inventory in one bounded
  read when available, retaining a per-chain fallback. The first live
  verification improved the same bounded route from one to six covered chains;
  three chains still remained, so external risk/quote latency continues to
  block a complete all-supported Preview.
- Latest controlled `per-chain-native` canary attempt did not submit a
  transaction: execute failed closed before Agent Wallet submission because the
  current token balance no longer matched the reviewed Preview
  (`fresh_token_balance` / `balance_or_value_changed`). A new fresh read-only
  Preview was then produced and refined to one operation with aggregate-only
  output, but it still requires a new exact consent before any real execute.
- `security:audit-local` also gates the canary checklist against unattended
  real swaps from CI, release checks, or unattended Codex work.
- `security:audit-local` also gates mode-specific canary evidence: the
  `per-chain-native` canary must include terminal success plus source-chain
  post-execution read-only verification, and the `single-destination` canary
  must include terminal success plus read-only verification of the expected
  destination effect.
- The canary checklist is now also gated so owner signing and MFA remain
  user/operator-only actions in MetaMask; unattended Codex work must skip any
  canary requiring wallet approval.
- The installable Skill permissions manifest now gates ordinary public output
  against wallet addresses, token addresses, quote IDs/handles, polling IDs,
  transaction hashes, calldata, raw provider diagnostics, credentials, `.env`
  values, Preview hashes, token-registry hashes, and Preview/session tokens.
  `security:audit-local` now also checks this exact source manifest before
  package or bundle verification.
- README now has the same ordinary-user binding boundary: normal Skill/UI users
  do not type wallet addresses, `.env` values, Preview hashes,
  token-registry hashes, quote handles, token addresses, calldata, raw
  diagnostics, or internal Preview/session tokens. `security:audit-local`
  gates this README wording so operator-only canary internals cannot silently
  drift back into the ordinary UX contract.
- Skill execute now fails closed with `PREVIEW_INTENT_INVALID` when a retained
  Preview token is no longer available after token-selection refinement. This
  keeps old Skill consent/token pairs from falling through to partial settings
  parsing or job submission; users must run a fresh Preview and consent.
- Skill Advanced execution-group output is aggregate-only for step indexes: it
  reports group counts and `stepIndexCount` without returning the full
  `stepIndexes` array, keeping large-wallet Preview output compact while
  preserving chain/group execution planning visibility.
- Agent Wallet execute failures with structured cannot-sell codes now stay in
  the bounded `agent_wallet_cannot_sell` category instead of collapsing into
  route-unsupported, and executor regression coverage verifies raw quote IDs,
  calldata, and provider diagnostics remain redacted.
- Agent Wallet quote/execute failures with structured `WALLET_NOT_FOUND` or
  text-only "No wallet found" now normalize to the bounded
  `agent_wallet_unavailable` category, so active-wallet selection problems are
  surfaced as local Agent Wallet readiness issues instead of generic
  quote/execute failures.
- Agent Wallet all-quotes parser coverage now also pins array-shaped
  `feeData` entries so named fee records are normalized into existing fee
  accounting without exposing raw quote payloads.
- Execution-plan validator coverage now pins zero expected output and zero
  minimum output as bounded pre-execute failures with no quote handles,
  addresses, or calldata in diagnostics.
- Agent Wallet CLI update warnings are regression-tested: a warning advertising
  `5.2.1` in stderr does not break a reviewed `5.2.0` stdout, while the exact
  reviewed version contract still rejects unreviewed stdout versions.
- Current local verification refresh passed: focused Preview/Skill/capability/
  scanner/risk coverage (7 files, 329 tests), `npm.cmd run build`, full
  `npm.cmd test` (109 files, 2794 tests), `npm.cmd run security:audit-local`,
  and `npm.cmd run release:check`. Real swaps, MFA, owner signing, batch,
  gasless execution, and service-fee activation were not performed.
- Fresh local regression recheck confirms risk/simulation feeds, Agent Wallet
  quote/execute failure classification, skipped diagnostics, execution
  idempotency, partial failure, and terminal/non-terminal job semantics remain
  covered without wallet actions.
- Source-native consolidation remains disabled for `per-chain-native` plans:
  the planner keeps those routes as source-chain swaps and does not request
  native bridge consolidation quotes in that mode.
- Live read-only `--progress-jsonl` output is now allowlist-only. Progress
  events retain only compact counts/phase and cannot accidentally print future
  quote handles, token addresses, calldata, Preview hashes, registry hashes,
  Preview/session tokens, raw diagnostics, or chain arrays.
- Main CLI preflight now supports `--summary-only` for ordinary/operator
  readiness checks. Compact preflight output reports readiness counts,
  bounded Agent Wallet readiness, sequential fallback, and disabled
  experimental execution state without token-registry hashes, wallet
  addresses, raw capability objects, or active job identifiers.
- Public execution results now replace internal `finalDestinationAmountRaw`
  with the bounded `finalDestinationAmountObserved: true` flag. Raw final
  destination amounts remain internal execution evidence and stay out of the
  ordinary HTTP/API response; per-chain/per-asset summaries still report
  bounded counts, native received asset evidence, and sanitized fee/value
  aggregates.
- `security:audit-local` now gates that public execution boundary directly:
  public presenter/schema/docs must expose only the observed flag and must not
  reintroduce raw final destination amount fields.
- Preview quote deadline handling now also covers the insufficient-native-gas
  recovery path: if the budget expires after a native gas top-up quote but
  before the dependent dust retry, Preview skips the dust retry instead of
  producing a top-up-only plan.
- Release bundle verification has been refreshed after this public execution
  contract change.
- Controlled live-execute preflight now also supports `--summary-only`. Compact
  canary readiness output reports route counts, cap count, Preview/registry
  binding presence booleans, and live readiness counts without printing the
  binding hash values or raw doctor details.
- `security:audit-local` now gates the compact live-execute preflight formatter
  itself: summary-only canary readiness must expose binding presence booleans
  and counts, not `previewHash` or `tokenRegistryHash` values.
- Latest local gate refresh after token-selection invalidation hardening passed:
  `npm.cmd run build`, full `npm.cmd test` with 109 files and 2782 tests,
  `npm.cmd run security:audit-local` with 235 checks and 0 failures, and
  `npm.cmd run release:check` with 61 gates and 0 failures.
- The controlled-canary checklist now includes a bounded public evidence
  template and `security:audit-local` gates it, so operator canary records stay
  aggregate-only instead of copying raw CLI output.
- Natural Preview intent now treats bare `CELO` as an ambiguous destination
  token symbol instead of silently selecting Celo; `from Celo` remains a valid
  explicit source-chain phrase.
- Latest verified local artifacts: the current 11-file Skill package and
  371-file release bundle verified `ok:true` after the latest source/docs
  changes. Exact generated artifact directories are recorded in
  `docs/agent-progress.md`, not treated as stable product contract.
- Latest portable-release evidence: `npm.cmd run ci:verify-portable-release`
  passed on Windows `win32` with Node 24 after the latest refreshed artifacts,
  release external-evidence gates, serialized release-pipeline audit gate, and
  project-status sync. It verified the 11-file Skill package and 371-file
  release bundle, and removed temporary artifacts. Remote
  macOS/Linux runtime evidence still requires an actual CI or host run.
- Live-readonly unknown-argument redaction now avoids echoing untrusted CLI
  input in helper error details; direct fatal CLI output remains message-only.
  Focused live-readonly coverage, full test suite, build, security audit, and
  release check passed after this change.
- Latest external read-only `single-destination -> Linea ETH` all-supported
  Preview completed with `execute:false`, 3 executable operations, 19 skipped
  groups, estimated total fees about `$0.122`, and max estimated fee per
  operation about `$0.092` under the 1 USD cap. A shorter first attempt timed
  out with two chains remaining; the bounded rerun completed cleanly. No
  transaction was submitted.
- Latest local artifacts after the live-readonly redaction/docs update:
  installable Skill package `.release\sweep-dust-skill-0.1.0-1785855024`
  verified 11 files `ok:true`, and full release bundle
  `.release\sweep-dust-agent-wallet-mvp-0.1.0-1785855050` verified 371 files
  `ok:true`.
- CI workflow contract coverage now also asserts that every OS/Node matrix
  target runs `security:audit-local` and `release:check`, in addition to the
  portable release verification. This protects the release evidence path but
  still does not replace actual remote macOS/Linux runtime results.
- Latest terminal-status regression hardening adds explicit coverage that a
  post-submit `mm swap status` value such as `BROADCASTED` remains
  non-terminal and cannot be recovered as success after an execute command
  failure. Current verification passed: focused Agent Wallet/failure/
  idempotency tests (5 files, 422 tests), full `npm.cmd test` (109 files,
  2796 tests), `npm.cmd run build`, `npm.cmd run security:audit-local`, and a
  serialized `npm.cmd run release:check`. A parallel release check during
  `build` failed only because `build` cleans `dist`; the serialized rerun
  passed.
- Large-wallet Preview cap coverage was rechecked without new code changes:
  Skill tests already cover 60 selected plus 60 blocked assets, capped
  Advanced/operator samples, omitted counts, and redaction of quote handles,
  token addresses, calldata, raw diagnostics, Preview hashes, registry hashes,
  and session tokens. Focused large-wallet/public-summary/API tests passed
  (3 files, 393 tests).
- Preview-speed guard coverage now also asserts the live-readonly CLI caps
  `--scan-concurrency` at the reviewed upper bound of 8 even when CLI and env
  inputs request a larger value. Focused latency/cache/retry/timeout tests
  passed (4 files, 331 tests), followed by `npm.cmd run build`,
  `npm.cmd run security:audit-local`, and `npm.cmd run release:check`.

## Historical Verification Baseline

This section is retained as dated evidence only. Execution-contract changes on
2026-08-12 require the broad sequential gates and live BYOK evidence to be
collected again; prior Guard/server-wallet runs are not current proof.

- Latest read-only Agent Wallet preflight capability check passed with compact
  `--summary-only` output: Guard Mode/server-wallet ready, 5 checks passed, no
  blockers, quote handles and status polling ready, sequential fallback enabled,
  and experimental smarter/gasless/batch execution disabled.
- Latest controlled live-execute preflight compact run was readiness-only:
  execute false, no quote request, no MFA, no transaction, Preview and registry
  binding hashes absent in the current shell, and public output showed only
  binding presence booleans plus live readiness counts.
- Latest external read-only Preview rerun used `--summary-only`, no execute, no
  MFA, no transaction, and aggregate output only. `per-chain-native`
  all-supported passed with 9 supported chains, 3 executable operations, 11
  skipped groups, estimated fees about `$0.1387`, and max estimated
  per-operation fee about `$0.0561` under the 1 USD cap. `single-destination`
  to explicit Linea ETH passed with 9 supported chains, 3 executable
  operations, 19 skipped groups, estimated fees about `$0.1890`, and max
  estimated per-operation fee about `$0.1031` under the 1 USD cap. A manually shortened 300s
  attempt hit `live_readonly_deadline_exceeded` with two remaining chains, so
  focused all-supported single-destination runs should keep the default 600s
  matrix timeout unless faster per-chain retry handling is added.
- Additional external read-only destination checks for Celo CELO and Avalanche
  AVAX passed with aggregate-only `--summary-only` output. Both destinations
  produced zero executable operations for the current wallet/route set, with
  skipped groups explained by bounded `no_quote`, `policy`, and, for Avalanche,
  `unsupported` counts rather than raw provider diagnostics. The latest fresh
  reruns scanned all 9 supported chains with `execute:false`; Avalanche AVAX
  returned 22 skipped groups and Celo CELO returned 22 skipped groups, with no
  parse or fee-shape failure.
- A fresh explicitly authorised all-supported-to-Base LI.FI coverage check
  inspected 12 inventory balances. Six had confirmed raw amounts, four had an
  available read-only route, two were provider-unavailable, and six were
  skipped without raw balance evidence. The command made no signature,
  approval, MFA, transaction, or swap request and returned aggregate counts
  only.

- Agent Wallet v5 all-quotes selection and gas-payment economics are bound to
  Preview, retained plan, consent, and the deterministic reasoning gate.
  The capability probe now detects advertised smarter routing, gasless swap,
  and atomic batch quote flags, but those experimental capabilities remain
  unreviewed for execution: preflight keeps the base sequential path ready,
  reports that experimental capabilities were advertised, and exposes them as
  disabled in the public capability matrix. Quote requests stay on the
  sequential all-quotes fallback without adding `--smart`, `--smarter`,
  `--gasless`, or `--batch`.
- Preflight provider readiness now exposes a short `capabilitySummary` for
  ordinary surfaces while keeping the detailed capability matrix as
  operator/back-compat data. Integrator service fee remains disabled.
- Standalone Skill preflight/status now exposes only a bounded Agent Wallet
  `capabilitySummary` in ordinary output. Raw experimental capability names
  such as smarter routing, gasless swap, atomic batch, and integrator fee stay
  out of ordinary status; the summary reports only readiness booleans,
  sequential fallback, and whether experimental capabilities were advertised
  while remaining disabled. `security:audit-local` now gates this source-level
  boundary so raw Agent Wallet capabilities cannot silently return to ordinary
  Skill preflight output.
- Agent Wallet quote/execute failure classification has focused regression
  coverage for expiry, zero output, cannot-sell, insufficient native gas, user
  cancellation, and backend auth refresh failures; nested raw provider text is
  reduced to bounded internal reason codes before ordinary reporting.
- Executor terminal reporting now keeps skipped assets in the same per-asset
  outcome list as submitted/completed/failed assets, preserving chain id,
  symbol, and bounded reason code while making zero Agent Wallet submission
  calls for skipped rows.
- Background execution now has regression coverage for an in-flight duplicate
  submit after a durable `before_submit` checkpoint: the duplicate returns the
  retained job, schedules no second task, and makes no second Agent Wallet
  execute call.
- Public execution reporting now has regression coverage for observed
  user-operation hashes: they are exposed only as non-finality evidence, keep
  `independentFinalityVerified:false`, and do not turn partial/non-terminal
  execution into Agent Wallet terminal success.
- Standalone Skill `consent` and `execute` no longer require the ordinary user
  to copy a Preview token when exactly one matching local Preview session
  exists. Multiple active sessions fail closed and require explicit operator
  disambiguation.
- Skill runtime now has regression coverage for the stricter token-selection
  boundary: once execution consent has been issued for a Preview, `refine`
  fails closed instead of changing the selected assets under that consent.
- Ordinary Skill consent no longer accepts legacy `previewHash` or
  `tokenRegistryHash` fields from the user-facing consent object. Those
  bindings stay in the local Preview session and verifier inputs instead of the
  visible consent payload.
- Latest external read-only Previews passed in compact `--summary-only` mode for
  `per-chain-native` all-supported and `single-destination` all-supported to
  Linea ETH on 2026-08-04. The latest `per-chain-native` run scanned 9
  supported chains, found 3 executable steps and 11 skipped groups, with
  estimated fees `$0.131085885838282512` and max estimated per-operation fee
  `$0.052396362703747317`. The latest Linea ETH run scanned 9 supported
  chains, found 3 executable steps and 19 skipped groups, with estimated fees
  `$0.2317302849665535644` and max estimated per-operation fee
  `$0.13492229513540656`. Both remained `execute:false`,
  returned aggregate counts only, did not expose hashes, wallet identifiers,
  quote IDs, token addresses, calldata, or raw diagnostics, and did not submit
  transactions.
- Additional compact read-only `single-destination` checks to Avalanche AVAX and
  Celo CELO also passed with all 9 supported chains scanned, `execute:false`, 0
  executable steps, aggregate skipped counts only, and no transaction
  submission.
- Additional compact read-only `single-destination` check to Optimism ETH passed
  after one bounded retry with all 9 supported chains scanned, `execute:false`,
  4 executable steps, 18 skipped groups, estimated fees
  `$0.3134599551910947292`, and max estimated per-operation fee
  `$0.20408888095042205`.
- Additional compact read-only `single-destination` checks to Base ETH and
  Arbitrum ETH passed with all 9 supported chains scanned and `execute:false`.
  Base produced 3 executable steps and 19 skipped groups with estimated fees
  `$0.45141774985759586`; Arbitrum produced 6 executable steps and 17 skipped
  groups with estimated fees `$0.3025878955984428895`.
- Additional compact read-only `single-destination` checks to Polygon POL, BSC
  BNB, and Ethereum ETH passed with all 9 supported chains scanned and
  `execute:false`. Polygon produced 7 executable steps and 16 skipped groups;
  BSC produced 4 executable steps and 18 skipped groups; Ethereum produced 3
  executable steps and 19 skipped groups.
- `chains:audit` now separates ERC-20 discovery coverage from native-balance
  discovery coverage. Avalanche and Celo remain Agent Wallet ERC-20 discovery
  chains, while their native balances are explicitly reported under RPC native
  fallback chain ids `[43114, 42220]`.
- Live read-only progress events are covered as aggregate chain-completion
  counters only. They must not include wallet addresses, token addresses,
  quote handles, calldata, raw diagnostics, or internal Preview bindings.
- Live read-only progress regression now exercises the real matrix runner and
  proves emitted progress events contain only `phase`, completed chain count,
  and total chain count, with no wallet, quote, Preview hash, registry hash,
  calldata, or session token data.
- Live read-only `--summary-only` output now has large-report regression
  coverage: even when the full report has 50+ executable route rows, skipped
  rows, quote IDs, token addresses, calldata, and raw diagnostics, the compact
  report keeps only bounded aggregate fields and expected result/destination
  copy.
- Ordinary web Preview route details are now bounded to the shared row limit
  and skipped rows render a safe diagnostic category instead of raw skipped
  reasons. Raw provider diagnostics remain out of the ordinary Preview surface,
  and `security:audit-local` now fails if raw skipped reasons are reintroduced
  into the ordinary web Preview renderer.
- Ordinary web Preview skipped summaries now group skipped assets by safe
  user-facing categories instead of one row per internal diagnostic code. This
  keeps repeated provider/quote failure variants out of the normal Preview
  surface while preserving detailed operator hints in route details.
- Policy regression coverage now directly exercises stale destination fields in
  a `per-chain-native` request and proves they are ignored before native gas
  funding chains are derived. Hidden Base/Ethereum/destination defaults remain
  blocked at policy construction.
- Live read-only `--summary-only` also rejects successful-report session token
  leakage: internal/public Preview session tokens stay out of compact user
  output alongside preview hashes, registry hashes, quote IDs, token addresses,
  calldata, and raw diagnostics.
- `security:audit-local` now gates the same live-readonly `--summary-only`
  session-token redaction requirement through `docs/security-review-checklist.md`,
  so release checks fail if the documented compact-output boundary is removed.
- Ordinary web Preview route details are bounded to 20 displayed rows. Full
  executable/skipped counts remain visible in the summary, and large-wallet
  per-asset details are pushed to Advanced/operator output instead of expanding
  the ordinary Preview.
- Public Preview responses now include a bounded ordinary-user
  `previewSummary` with mode, destination, source chains, operation/skipped
  counts, fees, expected result, and top skipped reason counts. The full
  redacted `preview` remains available for Advanced/operator surfaces, while
  ordinary clients can avoid rendering 50+ per-token rows.
- The ordinary-user `previewSummary` now includes an explicit `summaryLimit`
  contract proving it contains zero per-step rows, zero per-skipped-asset rows,
  and at most five top skipped reasons. The 50+ token regression stays below a
  compact payload budget without exposing quote IDs, token addresses, calldata,
  or raw diagnostics. The same contract is documented in `docs/api-contract.md`
  and covered by scaffold regression tests.
- The same compact `previewSummary` regression now explicitly rejects wallet
  account fields, Preview hashes, registry hashes, service-fee fields, local env
  names, and MetaMask CLI runtime binding names.
- Ordinary Skill `summary` and `consent` also have explicit redaction coverage
  for wallet addresses, Preview/session internals, registry hashes, service-fee
  fields, and local MetaMask runtime binding names.
- Read-only ERC-20 metadata lookup now keeps successful Agent Wallet/RPC
  decimals cached but evicts unavailable `undefined` results from each local
  resolver cache. A repeated Preview in the same process can recover after a
  transient metadata miss without restarting the Skill/runtime, while shared
  metadata cache still deduplicates fresh in-flight successes.
- MetaMask CLI all-quotes parsing now rejects raw execution payload fields
  before retaining the selected quote route. Candidate objects containing
  calldata, transaction requests, calls, authorization lists, spender,
  recipient, target, permit, provider request, or user operation fields fail
  closed instead of entering Preview, retained-plan, consent, or execute state.
- Token simulation approval traces now carry an explicit `HARD_BLOCKED`
  execution eligibility whenever an approval path expands allowance, uses an
  unexpected spender, requires unlimited allowance/permit/reset, cannot revoke,
  mutates balances, drains native balance, blacklists parties, reverts, or makes
  external calls. Warning-only owner/state traces can still remain
  `AUTO_ELIGIBLE`; dangerous approval traces do not rely solely on
  `executableByDefault:false`.
- Agent Wallet structured failure-code normalization now accepts additional
  quote expiry, zero-output, and cannot-sell aliases (`EXPIRED_QUOTE`,
  `QUOTE_HANDLE_EXPIRED`, `NO_OUTPUT`, `NO_OUTPUT_AMOUNT`,
  `DESTINATION_AMOUNT_ZERO`, `ASSET_NOT_SELLABLE`, and `UNABLE_TO_SELL`) so
  provider parse-shape drift maps to bounded public reason categories instead
  of raw diagnostics.
- Agent Wallet all-quotes native network-fee parsing now also accepts bounded
  raw amount fields at the `networkFee` root when the native symbol is provided
  by a nested `asset`/`token`-style object. Avalanche AVAX and Celo CELO
  regressions cover this response shape without enabling gasless, batch,
  external executors, or service fees.
- Ordinary web Preview rendering has source-level regression coverage proving
  the DOM renderer can show Preview expiry while keeping Preview session tokens,
  Preview hashes, token registry hashes, quote IDs, polling IDs, and calldata
  out of the user-visible Preview markup.
- `security:audit-local` now includes a source-level controlled live-execute
  summary gate. Public execution summaries must expose only safe binding
  booleans/counts and fail audit if `previewHash`, `previewHashesByChain`, or
  `tokenRegistryHash` return as summary fields.
- Latest standalone Skill runtime smoke passed on 2026-08-03 with encrypted
  Preview-session storage, idempotent replay, restart status recovery, consumed
  Preview rejection, tampered Preview rejection, parallel execution
  reservation, and strict command arguments. Terminal-state regressions also
  passed across executor, presenter, and recovery tests, preserving the rule
  that `awaiting_mfa`, `pending`, and `broadcasted` are not terminal success.
- Agent Wallet swap-status parsing now accepts top-level `requestStatus` and
  `swapStatus` aliases in addition to `status`, using the same supported-state
  allowlist and conflict rules. Nested status aliases remain ignored when a
  top-level non-terminal status is present, so pending/broadcasted/MFA states
  still cannot become terminal-success evidence.
- All-quotes parsing now accepts Agent Wallet destination raw output aliases
  `destAssetAmountRaw` and `minDestAssetAmountRaw`, normalizes those aliases
  for selected-route matching, and rejects conflicting canonical/raw amount
  aliases before planning or execution.
- Agent Wallet `feeData` parsing accepts bounded array entry labels as fee
  names, so common `label: "metabridge"`/`label: "network"` shapes preserve
  service-fee classification while duplicate named entries still fail closed.
- Agent Wallet `feeData` USD parsing also accepts bounded `totalFeeUsd` and
  `totalFeeUSD` aliases. This only normalizes additional read-only quote fee
  shapes; it does not enable gasless, batch, external executors, or service
  fees.
- Avalanche/Celo fee-shape regression coverage also accepts native network-fee
  raw amounts nested under `networkFee.value.nativeToken`, preserving the same
  native-symbol and chain-binding checks.
- Planner now fails closed if a `single-destination` policy reaches route
  planning without an explicit positive `destinationChainId`; it must not
  create bridge steps with an implicit, hidden, or undefined destination.
- Latest local Preview benchmark passed on 2026-08-03 for 1, 10, and 50 asset
  fixture scenarios with all p95 timings inside budget. Bounded retry,
  concurrency, timeout, compact summary, and all-supported read-only scan
  controls also passed focused regression coverage.
- Latest installable Skill package verification passed on 2026-08-03 for
  `.release\sweep-dust-skill-0.1.0-1785787926`, preserving the reviewed exact
  file allowlist, runtime-only launcher, runtime boundary, permissions
  boundary, and signed token registry.
- Latest planner/route-mode evidence passed on 2026-08-03 across planner,
  sweep pipeline, execution-plan validator, and CLI argument tests. Coverage
  includes `per-chain-native` no-bridge routing, all-supported source-local
  execution groups, explicit `single-destination` routing for supported
  destinations, hidden default rejection, and independent native gas reserve
  behavior.
- Latest risk/approval-boundary evidence passed on 2026-08-03 across adaptive
  admission, token safety feed, execution-plan validator, and executor tests.
  Coverage includes GoPlus fail-closed behavior, honeypot/cannot-sell/blacklist
  hard blocks, warning-only owner/control risk handling, simulation approval
  risk classification, raw calldata rejection, raw approval-spender rejection,
  and executor fail-closed behavior before Agent Wallet `executeQuote`.
- Latest negative execution scenario evidence passed on 2026-08-03 across
  failure classifier, all-quotes parser, execution-plan validator, executor,
  job runner, sweep pipeline, Skill runtime, and negative scenario matrix
  tests. Coverage includes quote expiry, partial failure, insufficient native
  gas, zero destination output, cannot-sell, native gas top-up not-ready
  handling, and retained Preview expiry requiring a fresh Preview instead of
  replacement quotes.
- Agent Wallet all-quotes fee parsing accepts additional bounded USD fee alias
  shapes (`feeUSD`, `feeAmountUsd`, `estimatedFeeUsd`, `networkFeeUsd`, and
  `totalUsd` variants) while preserving strict decimal/USD-display validation
  and fail-closed parse behavior.
- Agent Wallet all-quotes native network-fee parsing also accepts bounded
  top-level `networkFee.value`/display aliases as `networkFee.amount` aliases,
  including Avalanche/Celo chain-qualified native units, while parse failures
  still expose only bounded `networkFee.amount` shape buckets.
- Avalanche/Celo quote parsing now also extracts the native unit from
  `networkFee.display`/formatted strings such as chain-qualified
  `AVAX:43114` or `CELO:42220`, and rejects mismatched chain-qualified units
  without exposing the raw display value.
- Planner coverage now includes a deterministic 60-token, multi-chain wallet
  regression plus all-supported source/destination route matrix checks. This
  guards large-wallet ordering, explicit destination binding, and
  `per-chain-native` no-bridge behavior.
- Read-only metadata caches share fresh successful decimals across Preview
  resolver instances, but soft-failed `undefined` metadata reads are removed
  from the shared cache so transient Agent Wallet/RPC metadata gaps do not block
  the next Preview until TTL expiry.
- Repeat-submit safety now has HTTP coverage for the practical non-terminal
  case where the first background job is still `awaiting_mfa`: the second
  submit with the same idempotency key returns the existing bounded public job
  summary, schedules no duplicate task, and exposes only identifier/error
  counts instead of raw idempotency keys, Preview hashes, quote IDs, polling
  IDs, transaction hashes, or raw errors.
- Public execution outcome summaries now cap ordinary outcome and per-asset
  sample rows to 20 each while preserving full aggregate counts and omitted
  counts. This keeps large execution results out of normal UX without exposing
  quote IDs, polling IDs, transaction hashes, idempotency keys, Preview hashes,
  raw errors, or raw diagnostics.
- Controlled canary repeat-submit evidence is now explicitly terminal-only in
  the checklist and security audit: `awaiting_mfa`, `approved`, `pending`, and
  `broadcasted` are not enough replay-safety evidence, and the second submit
  must not make another Agent Wallet `executeQuote` call.
- Executor completion semantics are now also security-audit gated: after Agent
  Wallet submission, `awaiting_mfa`, `pending`, `broadcasted`, and `approved`
  remain non-success states until a follow-up terminal-success swap status is
  observed.
- Controlled live-execute canary coverage now includes a valid Agent Wallet
  `AWAITING_MFA` request whose follow-up watch/status evidence remains
  non-terminal; the report stays `ok:false` with
  `canaryVerification:"not_completed"` and exposes no polling or quote IDs.
- Controlled live-execute execution summaries now expose Preview/registry
  binding as booleans and counts, not as `previewHash`, `previewHashesByChain`,
  or `tokenRegistryHash` fields.
- Latest release bundle verification passed on 2026-08-03 with 371 files after
  the experimental capability preflight boundary change.
- Background job idempotency now has terminal-success regression coverage: a
  repeat submit after the original job completed returns the existing terminal
  job, schedules no second task, and makes no additional Agent Wallet
  `executeQuote` call.
- Background execute runner idempotency now also covers pre-completion double
  submit: an exact same-session repeat with the same idempotency key returns
  the existing queued job, leaves only one persisted job, and does not schedule
  another background execution task before the first task reaches terminal
  status.
- Store-level idempotency also treats same-wallet repeat submits as identical
  case-insensitively while rejecting a different wallet for the same
  idempotency key before a duplicate execution can be scheduled.
- Swap status parsing now prefers the top-level Agent Wallet status over nested
  detail objects, so a top-level non-terminal `PENDING` cannot be masked by a
  nested `COMPLETED` field.
- Agent Wallet CLI terminal recovery now uses the same indentation-aware swap
  status parser, so post-submit status lookup can accept a top-level
  `COMPLETED` even when nested transaction rows also contain status fields.
- Read-only Agent Wallet retry coverage now proves transient Preview command
  failures stop after the bounded attempt limit instead of looping until a
  later success.
- Fresh compact live-readonly `--summary-only` evidence exists for both current
  user-facing modes with active Agent Wallet read-only consent: per-chain-native
  all-supported completed with `execute:false`, 9 supported chains, 0 executable
  steps, and only grouped skip counts; single-destination all-supported to
  Linea ETH completed with `execute:false`, 9 supported chains, 1 executable
  step, estimated fee about `$0.0032`, max fee cap `$1`, and only grouped skip
  counts.
- Latest compact live-readonly `--summary-only` evidence on 2026-08-03 also
  passed for both main user-facing modes with active Agent Wallet read-only
  consent: `per-chain-native` all-supported found 3 executable steps, 11
  skipped groups, and estimated fees about `$0.1290`; `single-destination`
  all-supported to Linea ETH found 3 executable steps, 19 skipped groups, and
  estimated fees about `$0.1556`. Both stayed `execute:false` and exposed only
  aggregate counts, fee caps, destination, expected result, and recommended
  action.
- Celo now has the same opt-in GeckoTerminal ERC-20 metadata decimals fallback
  network mapping as the other supported chains. The fallback still requires
  explicit external metadata lookup consent and sends only the token address to
  the bounded metadata endpoint, never wallet addresses, balances, quote IDs,
  polling IDs, calldata, or execution payloads.
- Native Agent Wallet quote/pending handle validation now rejects raw execution
  payload field names case-insensitively, so host-returned `CallData`,
  `TransactionRequest`, or `To` variants cannot bypass the raw-payload guard.
- Adaptive token admission feeds also reject nested execution-shaped payloads
  such as `transactionRequest.calldata` and `quoteId`, keeping risk evidence
  read-only before quote, Preview, consent, or execution planning.
- Public per-asset execution outcome summaries now sanitize asset symbols,
  target symbols, source USD values, and fee USD values before aggregation, so
  unsafe upstream fields cannot expose token addresses, quote IDs, calldata, or
  raw diagnostic text in ordinary UX.
- Public per-asset execution outcome reason codes now use one shared bounded
  allowlist for presenter output and the machine-readable API contract. Unknown
  raw reason codes collapse to safe status-level fallbacks for non-terminal
  outcomes, and completed outcomes omit unsafe reason codes.
- Public skipped-diagnostic API fields now use the shared
  `skippedDiagnosticCodes` allowlist in the machine-readable contract instead
  of hand-maintained or open strings, covering Skill skip reason counts and
  Preview skipped rows.
- Executor partial-failure reporting now marks the attempted asset outcome as
  failed when `executeQuote` throws after submission has started, while keeping
  the overall execution state uncertain and stopping later source networks.
  Public summaries receive per-asset chain/symbol/target/fee fields plus a
  bounded reason code, not raw exception text.
- `per-chain-native` Preview now has regression coverage proving insufficient
  source-chain native gas stays local and skipped; it does not plan cross-chain
  native gas top-ups from another network and does not add destination-chain
  bindings.
- `single-destination` CLI, live-readonly quote, doctor, and controlled
  live-execute paths now require an explicit destination native symbol and
  validate it against the selected destination chain. They no longer infer
  hidden `ETH`/native-token defaults after only a destination chain is
  supplied; plural destination scans remain inventory-only until one
  destination chain and token are explicit.
- Controlled live-execute fatal diagnostics no longer infer
  `single-destination` when `NO_EXECUTABLE_STEPS` details carry a missing or
  invalid `sweepMode`; safe scenario counts are shown only for explicit valid
  modes.
- Token simulation risk policy now keeps only benign state behavior such as
  rebasing as warning-tier. Proxy upgrade risk, hidden owner, owner-mint,
  mutable supply, and mutable fee/trading controls are `HARD_BLOCKED`. Hard
  sell, transfer, approval, balance-change, blacklist, sanctions, zero-output,
  and critical MetaMask security failures remain non-executable. Dangerous
  approval traces are covered at the quote/execution guard level, including
  expanding allowances, unexpected spenders, unlimited approvals, approval
  external calls, nonzero reset requirements, permit-only approval flows, and
  non-revocable approvals.
- Follow-up Preview token selection now returns an opaque selection context
  only when selectable executable token rows exist. Empty no-route previews do
  not put the UI into token-selection mode, so users can rerun Preview without
  changing settings first. Selection rows include display-only `assetKind`
  (`erc20` or `native`) so native route rows are clear without exposing the
  internal native-token filter marker.
- Changing selected token checkboxes now clearly invalidates the old executable
  Preview with "Selection changed - update Preview" instead of a generic status
  message, so users understand they need a fresh Preview/consent binding before
  execution.
- Applying a follow-up token selection now also consumes the opaque selection
  context and deletes the server-retained Preview binding that produced it; the
  refined selection receives a new Preview intent and needs fresh consent.
- `security:audit-local` now gates the same source invariant, so removing the
  retained Preview invalidation during token-selection refinement fails release
  checks.
- Large-wallet Skill Preview output keeps ordinary `summary` compact and caps
  Advanced selected/blocked asset samples while retaining true counts. Advanced
  diagnostic aggregation accepts only reviewed safe Agent Wallet shape-code
  buckets and drops arbitrary raw diagnostic detail fields.
- Skill Preview summary now includes a short redacted `expectedResult` so the
  ordinary user sees the selected mode outcome without wallet addresses,
  Preview hashes, registry hashes, quote IDs, token addresses, calldata, or raw
  diagnostics. Exact bindings remain in the local Preview/consent session.
- README and Windows runbook now separate ordinary Skill/UI UX from the
  controlled live-execute canary harness: ordinary users do not type wallet
  addresses, `.env` guards, `previewHash`, or `tokenRegistryHash`; full hashes
  are operator evidence only, while `--summary-only` remains the compact
  privacy-preserving read-only surface.
- MetaMask Agent Wallet quote output is now fail-closed for critical
  security, threat, guard, risk, or simulation warnings before amounts become
  an executable Preview route. Non-critical warning text still flows through
  the normal quote, simulation, fee, and minimum-output gates. The resulting
  skipped asset uses the bounded `no_quote_agent_wallet_security_warning`
  diagnostic instead of a generic quote failure, including in live-readonly
  safe quote trace summaries.
- Public Preview/API/UI output now recognizes
  `no_quote_agent_wallet_security_warning` as a first-class runtime
  diagnostic and replaces raw warning text with fixed user-facing copy before
  rendering skipped assets.
- Safe Agent Wallet all-quotes parse-shape diagnostics now reach both custom
  quote Preview summaries and aggregate live-readonly summaries as bounded
  `blockedDiagnosticDetails` buckets, without raw quote output, quote IDs, or
  token addresses, or wallet diagnostics. Live read-only full reports now also
  allow only reviewed Agent Wallet quote diagnostic groups and bounded bucket
  shapes; unreviewed safe-looking diagnostic labels are dropped.
- Agent Wallet structured error codes for insufficient native gas, stale or
  expired quotes, zero output, and cannot-sell/not-sellable route failures are
  normalized into bounded quote/execute categories before they reach planner,
  recovery, or public skipped diagnostics.
- The five-minute shared Preview metadata cache now also deduplicates fresh
  Agent Wallet `token assets` ERC-20 decimals reads across concurrent and
  repeated Preview resolver instances. Its cache key is isolated from RPC
  metadata; raw balances, quotes, and execute-time revalidation stay fresh.
- Agent Wallet command-failed quote blockers now include a bounded public
  exit/code shape such as `exit.positive.public_code.ROUTER_EMPTY`, when the
  CLI exposes a safe public error code. The summary still excludes raw stdout,
  stderr, quote IDs, polling IDs, calldata, wallet diagnostics, token
  addresses, and secrets.
- Agent Wallet native network fee parsing accepts additional bounded native
  amount display forms with attached or leading unit labels only when they
  match the separate `networkFee.symbol`; chain-qualified native suffixes such
  as `SYMBOL:<chainId>` are also accepted, while mismatched unit drift still
  blocks.
  If Agent Wallet nests the native fee symbol inside `networkFee.amount`
  display or raw-amount objects, parsing accepts it only after the same
  source-chain or destination-chain native-token validation. This keeps
  Avalanche `AVAX` and Celo `CELO` fee shapes compatible without allowing
  unrelated native symbols or leaking raw quote diagnostics.
  The separate `networkFee.symbol` is now bound to the source-chain or
  destination-chain native token symbol before fee pricing. Polygon retains
  reviewed `POL`/legacy `MATIC` compatibility; unrelated native fee symbols
  fail closed without exposing the raw symbol.
  USD-display `networkFee.amount` is ignored only when separate bounded USD
  fee evidence is already present in `feeData`, so it is not treated as native
  gas amount evidence. Source-token display amounts follow the same rule and
  are accepted only when they match the requested source symbol and `feeData`
  already provides bounded USD fee evidence.
- MetaMask Agent Wallet fee USD aliases now also accept bounded display
  objects such as `display`, `formatted`, `amount`, `value`, or `humanAmount`
  when they contain a safe USD amount. Conflicting aliases still fail closed,
  and parse diagnostics continue to expose only bounded shapes.
- Quote-phase expired/stale quote responses now map to the bounded
  `no_quote_agent_wallet_quote_expired` diagnostic with fresh-Preview guidance
  instead of collapsing into a generic quote failure. Zero-output quote text is
  classified as output validation failure and remains non-executable.
- Current focused Optimism read-only evidence still keeps the native-paid USDT
  route non-executable because `networkFee.amount` is a different symbol-like
  unit, does not match the source symbol, and has zero-or-missing bounded USD
  fee evidence. The diagnostic is bucketed as
  `networkFee.amount.string.amount-unit.unit.differs-symbol.category.symbol.source.differs-source-symbol.feeUsd.zero-or-missing.length.1-32`
  without exposing the raw amount or unit.
- Ordinary Preview now describes this class only as an unpriceable route fee and
  keeps the asset skipped; the unit/shape classification remains redacted to
  Advanced/operator diagnostics.
- A `quote_handle_missing` all-quotes result remains non-executable. The CLI
  contract requires a returned quote handle for later execute/status, and the
  current Preview binding requires the reviewed ranked candidate set. Sweep
  Dust does not replace that evidence with a parameter re-quote or an
  unranked single-quote fallback; a compatible Agent Wallet all-quotes response
  is required.
- Preflight exposes a safe v5 capability matrix for the MetaMask Agent Wallet
  provider. It confirms quote-id execute/status/watch, quote strategy,
  all-quotes, and gas-token support, while keeping smarter swap routing,
  atomic multi-token batch, and integrator service fee explicitly disabled
  until reviewed host support exists.
- A 2026-07-29 configured-runtime `doctor` probe confirmed the exact reviewed
  CLI contract and authenticated, initialized readiness. CLI help advertises
  strategy and all-quotes, but not batch or gasless flags; neither capability is
  enabled without a separate reviewed host probe and contract update.
- Exact ERC-20 asset identity now survives the full all-quotes path into the
  secondary gas-economics binding check. A fresh focused Arbitrum+Linea
  `per-chain-native` read-only Preview with `minDustUsd=0.05` produced 1
  executable USDC -> ETH dust swap, skipped only the below-threshold WETH row,
  and kept execute disabled.
- Native quote asset ids now use each supported chain's configured slip44 code
  instead of assuming ETH `slip44:60`. A fresh all-supported
  `per-chain-native` read-only Preview with `minDustUsd=0.05` produced 3
  executable dust swaps, including the previously blocked Polygon native-target
  routes, with zero remaining no-quote blockers.
- MetaMask Agent Wallet v5 gasless relay fee tokens are now validated as
  separately bound fee assets instead of being forced to match the source
  token. The fee amount and USD value remain included in the per-operation fee
  cap and retained Preview binding.
- Local security audit now checks the installable Skill portable surface:
  Skill docs, launcher, permissions, and runtime manifest must not contain
  workspace-specific paths or operator-only shell commands.
- Windows private ACL hardening no longer launches PowerShell with
  `-EncodedCommand`, `ExecutionPolicy Bypass`, hidden windows, or generated
  script files. The ACL scripts are supplied as ordinary `-Command` arguments,
  reducing false-positive AV risk while keeping dry-run/apply semantics.
- Operator npm scripts no longer use `ExecutionPolicy Bypass`; the remaining
  Windows setup and local fingerprint helper scripts launch PowerShell with
  `-NoProfile -File` only. Local security audit now fails if package scripts
  reintroduce `-EncodedCommand`, `-ExecutionPolicy Bypass`, or hidden
  PowerShell launch flags.
- Public execution reports now include a dedicated `submittedAssets` list for
  MFA/pending/broadcasted-style operations that are submitted but not completed,
  so they cannot be mistaken for received assets.
- Public job and synchronous execute reports now have regression coverage
  proving raw per-asset outcome reasons are not exposed. Dirty internal
  provider strings, quote IDs, polling IDs, calldata hints, and credential-like
  text are replaced by bounded reason-code copy or omitted from ordinary
  reports.
- Public job diagnostics now rewrite operator-level recovery hints into short
  ordinary-user guidance. Counts and booleans for wallet execution identifiers
  remain visible, but raw quote IDs, polling IDs, error arrays, local
  `MM_HOME`/`MM_CLI_PATH` names, and SQLite/storage details stay out of the
  public diagnostics response.
- Public job failure categories now preserve safe Agent Wallet categories such
  as quote expired, cannot sell, and quote output validation failed while still
  omitting raw error arrays, quote handles, polling IDs, calldata, and secret-like
  text from ordinary job responses.
- The machine-readable API contract now mirrors that boundary with an explicit
  `executionFailureCategory` enum instead of an open string, so public job
  schemas cannot silently expand to raw provider diagnostics.
- Skill execute submission now applies the same bounded failure-category
  normalization before returning a public job summary, so unsafe caller-provided
  category strings collapse to `execution_failed`.
- HTTP job responses, the machine-readable API contract, and the Skill execute
  presenter now share one public failure-category allowlist to prevent drift
  between documented and rendered ordinary failure output.
- Latest active-wallet read-only `per-chain-native` Preview scanned all 9
  supported production chains, stayed `execute:false`, found 12 balances, built
  3 executable dust swaps, created 0 bridge and 0 gas top-up steps, and kept
  all 9 skipped rows below the configured `minDustUsd=0.05` threshold. No
  tokens remained blocked by `balance_raw_unavailable`, MetaMask quote surface,
  or risk-policy blockers.
- Latest active-wallet read-only `single-destination` Preview to explicit Base
  ETH scanned all 9 supported production chains, stayed `execute:false`, found
  12 balances, built 3 executable steps, including 1 dust swap, 1 gas top-up,
  and 1 native bridge, and returned fresh Preview/registry hashes. The latest
  run completed in about 180 seconds with full JSON output; no empty CLI
  failure was observed after the read-only report flush fix.
- A fresh bundled Skill read-only `single-destination` Preview to explicit
  Base ETH after the same-chain route fix stayed `execute:false`, found 12
  preview balances, selected 6 executable Base swaps, grouped the remaining 6
  blocked assets into bounded no-quote diagnostics, and exposed redacted
  `sourceNativeFallback` counts only.
- Same-chain `single-destination` dust now reuses the source-native quote path
  when the source chain already equals the explicit destination chain. A
  regression test proves this produces a local native swap only, with no bridge
  or source-native fallback diagnostics. Local E2E includes the same Base
  USDC -> Base ETH quote-only scenario.
- Bundled Skill runtime metadata now reports the final selected Preview value
  instead of the preliminary compatibility bound, so it no longer contradicts
  `summary.caps.selectedPreviewValueUsd` in ordinary Preview output.
- Public API and Skill contract docs now describe the redacted
  `summary.sourceNativeFallback` aggregate diagnostic field.
- Focused active-wallet read-only Arbitrum+Linea `per-chain-native` Preview
  confirmed the ERC-20 raw-balance resolver fix: the previous
  `balance_raw_unavailable` blockers for USDC/Arbitrum and WETH/Linea are gone.
  USDC/Arbitrum now remains executable even when MetaMask returns a display
  symbol alias for the exact wallet ERC-20 asset; WETH/Linea is skipped when it
  is below the configured dust threshold.
- The local UI renders that preflight capability summary so demo/operator
  surfaces can see v5 readiness without raw Agent Wallet diagnostics.
- Local UI natural-intent Preview keeps ordinary changed limits for dust size,
  maximum slippage, and per-operation fee, while still letting the one-phrase
  intent own route selection and destination binding.
- Live read-only `--summary-only` is now the default-safe operator surface for
  compact canary evidence: help advertises it, unknown direct CLI flags fail
  before wallet access, compact output omits wallet diagnostics, quote IDs,
  token addresses, calldata, raw diagnostics, token symbols, and per-chain
  internal Preview hashes, while retaining aggregate executable/skipped/fee and
  binding hashes for operator review.
- Live read-only token-registry signature options are resolved from the
  per-run CLI environment instead of leaking from the parent process
  environment. Storage diagnostics now tolerate unreadable runtime directories
  as bounded diagnostic state instead of throwing from Doctor-style reports.
- Current local verification is green after the read-only/ACL/storage fixes:
  full `npm.cmd test` passed with 105 files and 2495 tests; `npm.cmd run
  build`, `npm.cmd run security:audit-local`, `npm.cmd run release:check`,
  `npm.cmd run skill:package`, and `npm.cmd run skill:verify-package` passed.
- Ordinary Skill Preview output no longer exposes `previewHash` or
  `tokenRegistryHash` as standalone fields in `summary`, `consent`, or
  `previewIntent`; bundled runtime and HTTP Skill Preview now return an opaque
  `preview_...` local session handle instead of the internal signed Preview
  payload. The bindings remain inside encrypted/retained local Preview
  sessions, retained plan checks, and execute-time validation. Legacy stored
  consent containing the old hash fields is accepted for compatibility but new
  public Skill consent does not ask users to copy or retype hashes.
- Latest release artifact verification passed for
  `.release\sweep-dust-agent-wallet-mvp-0.1.0-1785413299`: 364 manifest-bound
  files, deterministic SBOM, compiled runtime imports, Skill runtime boundary,
  launcher permissions, and token-registry signature all verified.
- Natural intent now treats clear cleanup wording such as `all dust` and
  `всю пыль` as cleanup-over-profit Preview intent, while `from all chains`
  alone does not enable that mode. Fee cap, slippage, quote, simulation, and
  hard safety gates remain binding.
- Fresh bundled Skill read-only Preview through the ordinary phrase `swap all
  dust into native tokens on each chain` completed without execute, normalized
  to `per-chain-native`, selected 10 executable assets, and left 2 assets in
  quote-level blocked groups.
- Active-job resume summaries render any available final/partial outcome
  counts, received assets, fees, failed assets, and skipped assets, so a
  resumed sweep does not hide already-known per-asset results behind a minimal
  status row.
- Preview skipped-reason wording now avoids legacy internal `approval bounds`
  and `sweep cap` language in the ordinary UI. Users see fee, selection, route,
  native-gas, quote, and safety categories with the next action stated in
  product terms.
- Preview summary wording now uses ordinary product terms for the wallet review:
  max fee per operation, gas kept on each chain, sweep scope, review limits, and
  new wallet confirmation. The underlying fee, slippage, route, and gas-reserve
  bindings are unchanged.
- HTTP Preview technical and skipped-route wording now avoids old `approval
  scope`, `fee cap`, `bounded caps`, and `native gas reserve target` phrases in
  public copy. It uses reviewed route scope, wallet confirmation, reviewed
  limits, maximum fee per operation, and gas kept target while preserving the
  same Preview/consent bindings.
- HTTP main/Advanced gas wording now says gas funding chains and gas kept on
  chain instead of gas reserve chains/protected, so the ordinary surface stays
  aligned with the v3 user journey while keeping the same native-gas execution
  rules.
- Skill preview explanations and Skill docs now use the same product language:
  review limits, exact-amount evidence, gas kept on each chain, and fresh
  Preview before changing selected chains, threshold, fee, or slippage. Contract
  field names and execute bindings remain unchanged.
- Expired quotes require a fresh Preview and fresh consent; old consent cannot
  silently authorize a replacement quote.
- Controlled execution requires exact CLI `5.2.0`; v4, patch drift, prerelease
  drift, and unreviewed later versions stop before capability probes.
- Doctor now proves the same exact CLI version before checking authentication
  and initialization; incompatible versions receive a bounded install action.
- The current baseline passed build, 2339 tests, 18 local E2E scenarios, local
  security audit, release check, standalone Skill smoke, package verification,
  and bundle verification.
- The latest post-UI-polish installable Skill package contains 11 reviewed
  files and verifies successfully; the latest full release bundle contains 363
  manifest-tracked files and verifies manifest integrity, hashes, SBOM, secret
  scan, runtime imports, Skill runtime boundary, permissions, and registry
  signature.
- Single-destination Preview/Skill/API contracts now bind
  `destinationToken: "native"` alongside destination chain and symbol. Ordinary
  CLI/UI users do not configure a separate token selector until non-native
  destinations are supported.
- One-phrase Preview intent is shared across the bundled Skill, HTTP API, and
  local UI. It is Preview-only, normalizes into concrete reviewed settings, and
  never gives execute routes a hidden destination or a natural-language input
  shortcut.
- Natural Preview phrasing accepts common dust synonyms including `junk`,
  `trash`, Russian `мусор`, and `хлам` when extracting the per-token dust
  threshold from ordinary user requests.
- HTTP `/sweeps/execute`, background `/jobs`, and bundled Skill execute now
  reuse the server-retained reviewed Preview settings from
  `previewIntentToken`, so ordinary clients send only the retained Preview
  token, consent, and job idempotency key instead of repeating route, fee,
  slippage, reserve, or token-selection settings.
- Retained Preview execute, standalone Skill builders, and the local Preview
  session store now reject missing `sweepMode` instead of falling back to a
  hidden `single-destination` mode.
- The policy builder now also rejects a missing `sweepMode`, so internal
  integrations cannot silently mint a `single-destination` policy when the
  intent contract was not explicit.
- Doctor live-execute readiness requires explicit `SWEEP_DUST_SWEEP_MODE`; a
  missing mode is a missing guard, while an unsupported explicit value is an
  invalid guard.
- Local security audit now enforces a source-level guard against hidden
  `single-destination` fallbacks in policy building, doctor readiness,
  live-readonly, live-execute, and Skill runtime entrypoints.
- Preview token selection is route-scoped. Opaque selected-token ids can refine
  only the same reviewed source/destination/mode/registry scope; changing the
  route requires a fresh Preview before consent or execution.
- Large-wallet selection coverage includes 54 same-symbol assets, one
  deselected opaque id, and 53 remaining chain-qualified assets without symbol
  ambiguity or public token addresses.
- Native-paid v5 routes now require complete USD fee coverage. The quoted
  network-fee amount is conservatively priced from current source-chain native
  valuation or internal native unit-price evidence, included in the
  per-operation total, and refreshed against the reviewed fee cap before
  submission.
- Ordinary CLI, HTTP, and UI flows now default to cleanup-over-profit so more
  dust can be removed even when estimated fees consume the token value.
  Explicit `allowUneconomicSwaps=false` restores profitability-first admission;
  either value is Preview/consent/execute bound, and zero-net routes are admitted
  only while quote, positive gross output, risk, slippage,
  per-operation fee cap, route, and fresh-balance guards still pass.
- Gas-included v5 routes bind the source asset and separate source-token
  service/relay fee amounts through opaque hashes. Execute reprices those raw
  amounts from the fresh token balance and current USD valuation with upward
  rounding; identity, price, or per-operation fee-cap drift makes zero Agent
  Wallet submissions.
- Preview totals now separate MetaMask service fees from remaining
  gas/network/route/bridge fees when every executable v5 step has complete gas
  economics. Mixed or incomplete evidence remains explicitly aggregate-only;
  the disabled Sweep Dust service fee stays hidden from the ordinary UI.
- Execute results now include a sanitized per-asset `outcomeSummary` when the
  executor has step evidence: completed/submitted/failed/skipped counts,
  target assets by chain, estimated source USD, estimated fees by source chain,
  and bounded skip reasons without token addresses or Agent Wallet identifiers.
- Background `/jobs`, `/jobs/active`, and `/jobs/:id` summaries now persist and
  expose the same sanitized outcome shape when available, so the UI can show
  per-chain/per-asset results after an async sweep without reading raw job
  internals.
- Public policy schema now matches the v3 mode contract: destination fields are
  present only for `single-destination` and are omitted for `per-chain-native`;
  there is no hidden Base, Ethereum, or ETH default in the public response.
- Bundled Skill Preview now accepts one deterministic natural `--intent` for
  ordinary sweeps. It expands clear per-chain-native requests without
  destination fields and clear single-destination requests only when the
  destination chain is explicitly named; `ETH` alone remains ambiguous.
- Packaged Skill smoke now exercises the one-phrase `preview --intent` path,
  not only explicit low-level flags.
- Natural-intent fee amounts are not reused as dust caps. A request such as
  `collect dust from Base into Base ETH, fee not above $0.1 per operation`
  keeps the fee cap separate from the default dust threshold.
- Public Skill asset selection now defaults only executable assets to selected.
  Blocked assets remain visible with bounded reasons, but `defaultSelectedCount`
  no longer counts rows that cannot be executed.
- Public Skill and local UI asset previews expose machine-readable admission
  classes: executable rows are `AUTO_ELIGIBLE`, technical skips are
  `TECHNICALLY_UNAVAILABLE`, and only hard danger/impossibility verdicts are
  `HARD_BLOCKED`.
- The main local UI intent placeholder now shows both normal v3 paths:
  per-chain native conversion and explicit single-destination collection,
  without implying a hidden default destination.
- The local UI ordinary controls now use destination-neutral intent copy,
  `Max token value USD` for the dust threshold, and a tested mode-card border
  style with no undefined CSS token.
- The mobile local UI flow layout now matches the three-step ordinary user
  journey instead of reserving grid columns for the old five-step flow.
- Final execution outcome wording now labels completed target assets as
  `Received`, alongside estimated fees, failed assets, and skipped assets, so
  the post-sweep report reads as a result rather than another route plan.
- Final execution outcome counts now render zero-count asset outcomes as `0`
  instead of `none`, while quote/polling/transaction artifact counters keep
  their existing redacted absence wording.
- Final execution outcome lists now show an explicit `N more hidden` tail when
  received assets, fee rows, per-chain outcomes, failed assets, or skipped
  assets exceed the compact display limit.
- Skill Preview summary now includes a bounded `recommendedAction`: executable
  previews point to selection review and fresh consent, while empty previews
  distinguish fee-only, MetaMask quote-coverage, and safety/evidence blockers
  before suggesting another mode/destination, waiting for better fees, or
  leaving assets untouched.
- Recommended-action behavior is covered for executable previews, fee-only
  blockers, single-destination quote coverage blockers, per-chain-native quote
  coverage blockers, and safety/evidence blockers. Packaged Skill workflow docs
  now tell clients to show `summary.recommendedAction`.
- Skill blocked-reason explanations now distinguish Agent Wallet quote-command
  failures from ordinary route coverage blockers when only bounded diagnostics
  are available. Users see a stable "refresh Agent Wallet session / fresh
  Preview / try another explicit destination / leave untouched" action, while
  raw command output and quote handles remain private.
- Bundled Skill natural-intent Preview now enables the one-Preview adaptive
  unknown-token safety/liquidity check automatically, unless the operator
  explicitly passes `--risk-mode safe-only`. Low-level API/CLI calls still
  default to `safe-only`.
- `refine` now inherits that adaptive unknown-token mode from the reviewed
  Preview session, so checkbox-style token selection creates fresh evidence and
  a fresh Preview without making the user repeat a technical lookup flag.
- Main CLI and live read-only custom routes now accept user-facing aliases:
  `--destination-chain-id`, `--max-fee-per-transaction-usd`, and
  `--max-slippage`.
- Main CLI and live read-only custom routes validate explicit
  `--destination-symbol` against the selected destination chain native token
  and bind the canonical native symbol into Preview/consent.
- Main CLI read-only Preview runs can add `--progress-jsonl` to emit bounded
  inventory/quote progress on stderr while keeping stdout as one final
  sanitized JSON result. This gives long all-supported scans visible progress
  without exposing token addresses, quote ids, calldata, or wallet data.
- `scripts/safe-preview-summary.mjs --progress-timing -- <preview command>`
  can turn that progress stream into a safe operator timing summary with only
  aggregate counts, bounded blocker buckets, duration, and stage timings.
- `scripts/safe-preview-summary.mjs` now keeps the short Preview user-value
  contract visible in sanitized diagnostics by exposing only presence of an
  expected result plus aggregate fee totals/caps; it still suppresses raw
  expected-result text, provider fee internals, quote IDs, token addresses, and
  diagnostics. `security:audit-local` now gates this wrapper against raw
  expected-result text and unreviewed provider fee internals.
- `scripts/safe-preview-summary.mjs` now also sanitizes `blockedDiagnosticDetails`
  and `blockedReasonGroups` through explicit allowlists before printing compact
  output. A 60-asset regression proves the wrapper remains aggregate-only and
  redacts quote handles, token addresses, calldata, raw diagnostics, and unsafe
  diagnostic keys even if upstream Preview output regresses.
- Main CLI public policy output uses user-facing names:
  `selectedPreviewValueUsd` and `maxFeePerOperationUsd`. Legacy internal
  binding names such as `maxTotalSweepUsd` and `maxGasAndFeesUsd` are not shown
  as ordinary user settings.
- Main CLI routed Preview/execute/preflight paths now require explicit
  `--sweep-mode` or `SWEEP_DUST_SWEEP_MODE`; `single-destination` preflight
  also requires an explicit destination chain. This prevents silently inferring
  `single-destination` or the first supported destination for route checks.
- Package shortcut commands now also use explicit `per-chain-native` mode and
  adaptive unknown-token admission where they perform read-only inventory or
  quote checks. Stale destination env vars no longer block explicit
  `per-chain-native` CLI runs, while explicit destination CLI flags still fail
  closed for that mode.
- HTTP Preview/preflight/execute requests now also require explicit
  `sweepMode`. This keeps local UI/API clients from silently inheriting a
  hidden destination mode.
- HTTP Preview parsing no longer keeps a `single-destination` value in the
  shared ordinary-default settings object; `sweepMode` is an explicit required
  route field before any destination validation can run.
- Bundled Skill Preview stays simpler for users: natural intent emits an
  explicit mode, and explicit route arguments must include
  `--sweep-mode single-destination` before a `--destination-chain` Preview
  route is accepted.
- Live read-only route flags now fail closed before wallet access on unknown
  flags, duplicate aliases, missing values, or a `--destination-symbol` that
  does not match the selected destination chain native token. `--custom-only`
  is a real user-facing flag for focused custom-route Preview runs.
- The live read-only CLI also supports `--sweep-mode per-chain-native` without
  destination flags, so the keep-assets-on-source-chains route can be previewed
  from the same user-facing smoke path as `single-destination`.
- Fresh live read-only checks now cover both v3 modes on the active Agent
  Wallet: all-supported `single-destination` to explicit Base/8453 produced `6`
  executable steps, and all-supported `per-chain-native` produced `5`
  executable dust swaps with `0` native bridge steps. Both stayed read-only with
  `execute: false`, `9` successful production source chains, and no failed
  source chains.
- README, Windows runbook, demo notes, and packaged Skill contract now include
  the explicit `per-chain-native` read-only route and identify the old
  live-readonly total USD env as deprecated compatibility input, not ordinary
  UX.
- The future MetaMask Extension/native execute intent schema is also
  mode-aware: destination binding is required for `single-destination` and
  forbidden for `per-chain-native`.
- Ordinary slippage now uses a default hard maximum of `0.5%`. Advanced
  `slippagePercent` may be lower, but both base and maximum slippage remain
  bounded, preview-bound, and consent-bound.
- Ordinary token swaps/bridges and native bridges default to cleanup-over-profit
  when the configured minimum is `0`; explicit `allowUneconomicSwaps=false`
  restores strictly positive net USD. Either mode is bound into Preview,
  consent, retained settings, and execute binding. Positive gross output,
  current token value, and repriced native fees are still checked before wallet
  submission.
- Ordinary Preview, Skill, UI, and MetaMask Extension handoff wording no longer
  expose an aggregate total cap. They show the selected dust value as
  informational Preview evidence, while user-facing controls remain token
  threshold, per-token value limit, per-operation fee cap, maximum slippage, and
  route/destination selection.
- The local UI top-level flow now presents the ordinary sweep as three actions:
  choose intent, Preview, and Sweep. Chain, mode, and safety settings remain
  compact inputs under the intent step rather than separate workflow steps.
- Only benign missing/omitted/incomplete adaptive provider, liquidity, or
  security coverage remains warning-tier in `include-unknown` mode. Unknown dust
  can reach MetaMask quote/simulation when raw amount and metadata are present;
  proxy, owner-control/mint, mutable fee/blacklist, high tax,
  honeypot/cannot-sell, blacklist, paused/frozen, sanctions, unsafe simulation,
  quote failure, zero output, route drift, and fee/slippage limits still block.
- Documented Agent Wallet v5 swap/auth codes take precedence over misleading
  diagnostics. User-cancelled wallet requests have a separate bounded category
  and recovery action.
- The deterministic gate rebuilds the public Preview from the retained plan.
  Valid-shaped route, strategy, gasless fee-token, fee, or output drift is
  blocked with zero Agent Wallet execute calls.
- HTTP execute keeps the Agent Wallet host uncached. After the durable
  pre-submit checkpoint, executor rechecks policy and quote expiry, reads the
  active wallet, and performs a final synchronous policy/quote expiry check
  before every `executeQuote`; wallet switches, checkpoint delays, and slow
  wallet reads produce zero submissions.
- The deterministic local Preview pipeline has measured P50/P95 evidence for
  1, 10, and 50-token inventories. This excludes network and Agent Wallet
  backend latency and is not presented as live-provider performance. Its P95
  budgets are enforced in CI on Windows and Linux.
- A separate serialized live-readonly benchmark command measures real network
  and Agent Wallet backend P50/P95 while exposing only bounded aggregate counts.
  It rejects any scenario that is not explicitly read-only. Its help path exits
  before Agent Wallet adapter or provider creation.
- A five-sample Base read-only provider run after one warmup completed 5/5
  samples without timeout: P50 about 17.8 seconds and P95 about 20.8 seconds
  for a six-balance inventory. Agent Wallet auth, wallet-address, and Base
  balance probes also completed within the bounded command deadline.
- A later focused Linea to Base native-route run completed 5/5 measured samples
  after one warmup: P50 about 25.1 seconds and P95 about 39.7 seconds. Every
  sample remained read-only and produced one executable bridge candidate.
- All-supported inventory now uses one multi-chain Agent Wallet read with a
  per-chain fallback and defers missing raw ERC-20 evidence until explicit quote
  Preview. A live 9-chain/12-balance sample improved from about 119 seconds to
  about 54 seconds; deferred rows remain non-executable.
- Safe-only explicit quote Preview now resolves raw balances only for curated
  candidates. On the current 9-chain/12-balance wallet, the same read-only
  all-supported to Base scope improved from about 147 seconds to about 65
  seconds without weakening executable raw-balance requirements.
- The bundled Skill now supports explicit
  `--allow-external-token-risk-lookup` for inventory, direct Preview, and
  refinement. It enables unknown-token admission for that read-only Preview
  only, sends candidate token addresses only to bounded liquidity/security
  providers, and keeps incomplete or unsafe evidence blocked. It never enables
  execute, approvals, signatures, or transactions.
- A fresh all-supported to Base read-only Preview with this explicit lookup on
  the active wallet found 11 unsafe GoPlus verdicts, 2 unavailable Agent Wallet
  routes, 6 protected native gas-reserve rows, and 1 unsupported route. It
  returned zero executable operations; this is a current wallet/provider result
  and not a completed-swap claim.
- A fresh three-sample all-supported to Base run on the current Agent Wallet
  profile completed 9/9 source chains and 12 balances with zero executable
  routes. Its P50/P95 were about 154/163 seconds. This current external
  latency must not be presented as the earlier 65-second observation; quote
  calls remain serialized for safety, and the UI exposes per-chain progress.
- HTTP Preview jobs expose bounded inventory, risk, quote, native-route, and
  completion stages. The fast path keeps one multi-chain balance read; a failed
  group falls back per chain and reports completed, failed, and unsupported
  counts without exposing assets or wallet identifiers.
- Quote Preview reuses the initial combined ERC-20/native inventory snapshot
  for native route planning and avoids a duplicate Agent Wallet native balance
  command.
- Retained-plan execute refreshes ERC-20 balances only on chains containing
  reviewed token steps and refreshes required native reserves separately.
  Unselected source chains are not rescanned or admitted into execution.
- The ordinary flow has one maximum-slippage control. Its reviewed value is
  sent directly to the Agent Wallet quote and bound into Preview/consent;
  a separate lower first-attempt value exists only for explicit advanced use.
- The ordinary flow does not present or auto-calculate an aggregate total
  sweep cap. Preview reports the selected dust value for review, while the
  deprecated compatibility `maxTotalSweepUsd` input is ignored by new
  HTTP/UI/Skill parsing so it does not block normal sweeps. The user controls
  selection, per-token dust size, per-operation fee cap, slippage, and native
  reserve.
- Active security docs now match that contract and no longer describe a
  user-facing aggregate total cap or top-up value counted against one.
- Operator defaults are aligned with the ordinary v3 UX: `.env.example` and
  the Windows runbook use `$100` max dust per token, `$1` max fee per
  operation, `0.5%` default maximum slippage, no user-facing aggregate total cap, and
  no lower ordinary slippage override.
- Explicit destination coverage is current across HTTP, live-readonly matrix,
  and CLI parsing. Outside preflight, CLI source scope without
  `--destination-chain` fails closed instead of using a hidden destination.
- Active Agent Wallet all-supported `per-chain-native` read-only Preview now
  retains native fee price evidence across split quote sections. The latest
  read-only smoke completed all 9 supported source chains, found 12 balances,
  returned 5 executable dust swaps with complete fee coverage, classified the
  remaining no-quote rows as bounded validation, identity, or route blockers,
  and submitted no MFA, approval, signature, transaction, or swap.
- Read-only `balanceOf` resolution retries one transient thrown RPC failure and
  caches successful raw balances. All-supported read-only remains serial by
  default because current concurrency `4` still regresses raw-balance coverage
  on the active wallet.
- Fresh active-wallet all-supported -> Linea/ETH read-only Preview is covered:
  it completed all 9 source chains, stayed non-executing, produced one
  executable native-bridge step, and reports only bounded no-quote/policy
  blocker groups.
- An earlier active-wallet all-supported -> Base/ETH read-only comparison
  exposed a planner gap: `single-destination` produced 1 executable native
  bridge and 0 ERC-20 dust swaps, while `per-chain-native` on the same wallet
  produced 5 executable ERC-20 dust swaps. That gap is now narrowed by the
  implemented fallback candidate path below.
- A first safe fallback candidate path is implemented and covered: direct
  cross-chain quote failure can become source-native local swaps plus one
  native bridge when that source chain has no existing token step and every
  fallback quote passes fee/output/net checks. Fresh live Base read-only still
  produced 0 ERC-20 dust swaps, so the remaining live issue is narrower:
  same-chain Base dust quotes in `single-destination` are still returning
  Agent Wallet validation failures while `per-chain-native` can quote
  source-native swaps.
- Single-token `single-destination` source chains now also enter the route
  comparison path. A direct ERC-20 cross-chain route can be replaced by one
  source-chain native swap plus one native bridge when the combined route has
  lower fees or better destination output and still passes validator checks.
- Batch-ready groups are planning metadata only until Agent Wallet exposes a
  bindable multi-token batch execute contract. Public UI/API wording now says
  grouped routes execute sequentially today and are only prepared for future
  Agent Wallet batch support. Executor coverage proves a failed local
  consolidation swap does not submit the dependent bridge and does not mark the
  source group completed.
- Benign provider-coverage warning paths are covered as `AUTO_ELIGIBLE`; proxy,
  owner-control/mint, mutable-fee/blacklist, and high-tax evidence is covered as
  `HARD_BLOCKED`.
- The negative execution matrix now includes a zero-output retained quote and
  verifies zero Agent Wallet `executeQuote` calls. Cannot-sell and dangerous
  approval simulation verdicts remain covered as non-executable risk entries.
- Background execute idempotency now covers completed-job replay with internal
  execution identifiers present. The replay returns only a sanitized public job
  summary and schedules no second runner task.
- Public execution outcome summaries and the local UI now include failed
  assets with bounded reason codes, not only failed counts. Received targets,
  estimated fees, failed assets, and skipped assets are all visible without
  exposing wallet execution identifiers or raw diagnostics. Known failed or
  skipped asset outcome reason codes are converted to user-facing text, so
  technical `raw balance`, `balanceOf`, quote, polling, calldata, stdout, or
  stderr wording does not leak into the final report. The local UI renders
  that user-facing reason first and uses the machine code only as a fallback.
- Skill blocked-reason explanations now describe raw-balance blockers as
  "exact spendable amount could not be proved" instead of requiring users to
  understand RPC or `balanceOf` internals.
- The local UI also hides raw-balance/RPC jargon for the same blocker class:
  it shows exact-amount and token-unit labels while preserving machine-readable
  diagnostic codes internally.
- Public Preview JSON now also keeps skipped-route `diagnosticCode` values but
  replaces known technical skip reasons with bounded user-facing text, so raw
  balance and read-only RPC details do not leak into ordinary reports.
- The public HTTP/UI/Skill fee cap name is `maxFeePerOperationUsd`. The old
  `maxGasAndFeesUsd` remains accepted as a backward-compatible internal alias,
  and conflicting values fail closed. Ordinary HTTP/UI Preview defaults are
  aligned with the CLI at `1` USD per operation.
- `e2e:live-readonly` and `e2e:live-execute` handle `--help`/`-h` before
  Agent Wallet adapter creation. Help cannot scan balances or enter the
  execute harness even when live consent remains in the shell.
- Main CLI, wallet inspect/select, storage migration, provider-evidence, and
  signing entrypoints also treat help as a side-effect-free dominant action.
- Preview token refinement is sent only when creating a fresh Preview. The UI
  captures each Preview/preflight/execute payload before freezing its controls,
  so a long request cannot submit stale or contract-invalid form state.
- The standalone Skill passed an isolated Windows temporary-directory smoke
  without repository dependencies or `node_modules`. Windows setup tests also
  passed secret generation, private ACL hardening, idempotent reruns, optional
  PATH-based CLI discovery, and a user-relative Chrome Profile 7 QA guard.
- The CI matrix now covers Node 22/24 across Windows, Ubuntu, and macOS where
  available. Its portable-release gate builds and verifies both artifacts in a
  clean temporary directory; local Windows Node 24 evidence is green, while
  remote Linux/macOS evidence still requires an actual CI run.
- A separate execute-disabled Agent Wallet scan completed Avalanche and Celo
  with zero failed source chains. The current wallet had no ERC-20 rows on
  those chains, so positive ERC-20 discovery evidence there remains external.
- Executable v5 quote candidates are bound to exact CAIP-19 source and
  destination identities. Same-symbol/different-contract and missing-identity
  responses fail before Preview.
- Fresh 11-file standalone Skill and 360-file full release artifacts passed
  manifest, hash, credential scan, runtime-boundary, registry-signature, and
  applicable SBOM verification.
- Opt-in safe quote trace is available for live read-only diagnostics. It
  reports only route-shape counts and classified failure counts. A focused
  Base-only active-wallet run showed `single-destination` and
  `per-chain-native` now have matching same-chain quote behavior: 4 executable
  dust swaps and 2 quote failures in each mode, without exposing quote handles,
  raw diagnostics, asset ids, token addresses, amounts, or wallet identifiers.
- The split all-supported Preview path now preserves the same safe trace. A
  fresh all-supported to Base read-only Preview completed all 9 supported
  source chains, found 12 balances, recorded 16 quote attempts, and had 7
  successful quotes plus 9 classified quote failures. The accepted plan still
  had 0 ERC-20 dust swaps, so the current blocker is fallback-group acceptance
  after successful source-native/native-route quote attempts, not missing
  quote submission.
- Source-native fallback no longer rejects an entire source chain because one
  token fails to quote. Same-chain fallback can accept successful local swaps
  without a redundant native bridge, and live-readonly summary now exposes only
  bounded fallback rejection counters. A fresh all-supported to Base read-only
  run after this fix still produced 0 ERC-20 dust swaps; the new diagnostics
  showed 3 attempted fallback groups, 0 accepted groups, and local quote
  failures for every fallback candidate in that run.
- Split custom quote inventory now retains native balance price evidence for
  `single-destination` as well as `per-chain-native`, so MetaMask v5 native
  network-fee quotes are not rejected after successful quote return. A fresh
  all-supported to Base read-only run after this fix completed all 9 supported
  source chains, found 12 balances, and produced 5 executable steps: 4 ERC-20
  dust swaps and 1 native bridge. It remained read-only.
- GoPlus token security hard-blocks explicit honeypot/cannot-sell, blacklist,
  proxy, owner-control/mint, mutable fee/blacklist, high tax, pause/freeze, and
  sanctions. Only benign incomplete or omitted coverage remains warning-tier
  and must still pass MetaMask quote, simulation, route, fee, approval, consent,
  and execute gates.
- Agent Wallet v5 all-quotes parsing now validates the selected recommended
  candidate strictly while tolerating malformed non-selected alternatives. This
  prevents one bad comparison candidate from turning an otherwise safe selected
  route into `all-quotes output is invalid`; candidate count, unique handles,
  candidate-set hash, and selected-route hash remain bound.
- Skill Preview keeps the ordinary `summary` aggregate-only. Redacted
  `advanced.assetPreview` may show capped selected rows with chain, symbol,
  amount, USD value, target symbol, and estimated fee, while blocked rows expose
  only chain id plus bounded reason group/code. Token addresses,
  blocked-token symbols, quote handles, polling ids, calldata, and raw
  diagnostics remain outside the ordinary chat-sized summary.
- The standalone Skill public `assets` surface is also bounded for large
  wallets: it exposes at most 50 row details plus `totalCount`,
  `displayedCount`, `hiddenCount`, and `truncated`, while the complete
  selection binding remains only in encrypted local session state.
- Standalone Skill `status` now returns the same sanitized per-chain/per-asset
  `outcomeSummary` as the HTTP job surface when terminal jobs have recorded
  asset outcomes. It reports received native assets, estimated fee totals by
  chain, and completed/failed/skipped counts without exposing quote handles,
  polling ids, transaction hashes, token addresses, raw wallet output, or
  calldata.
- Dangerous approval-shaped quote payloads are covered at both plan validation
  and executor boundaries. A quote that carries a raw approval `spender`
  remains invalid even if `requiresApproval:true`, and executor tests prove it
  makes zero Agent Wallet `executeQuote` calls.
- Safe live-readonly quote tracing now reclassifies returned quotes that later
  fail Sweep Dust binding/identity validation as failed buckets instead of
  counting them as quote successes. A fresh `per-chain-native` all-supported
  read-only scan completed all 9 supported chains, found 12 balances, produced
  1 executable dust step, and reported 11 bounded MetaMask quote blockers:
  identity unverified, validation failed, and route unsupported.
- Same-chain MetaMask quote requests now follow the documented v5 CLI shape and
  omit `--to-chain`, so `per-chain-native` swaps are not sent through a
  bridge-shaped command. Agent Wallet validation blockers are split into
  bounded amount, token, option, route, fee, fee-USD, network-fee,
  gas-breakdown, fee-token, slippage, and quote-output buckets; no raw CLI
  output, quote ids, token addresses, polling ids, calldata, or secrets are
  exposed. A fresh all-supported `per-chain-native` read-only Preview still
  produced 0 executable steps; the dominant current blocker is missing bounded
  fee USD evidence from MetaMask v5 quote output.
- Source-token fee USD pricing, implied same-chain native fee pricing, and
  provider-priced native fee handling now recover executable MetaMask v5 quotes
  without accepting unbounded fees. Amount validation is split into source and
  destination buckets, typed/raw quote binding drift is classified as bounded
  output validation, numeric/scientific/unit-labeled decimal network-fee
  amounts are normalized only when bounded, and exact address+chain identity is
  accepted when MetaMask omits `assetId`.
- Latest active-wallet read-only evidence confirms the UX direction: safe-only
  mode is too restrictive for ordinary dust cleanup on the current wallet, while
  explicit cleanup-over-profit recovers executable routes without executing
  swaps. Fresh all-supported `per-chain-native` produced `5` executable dust
  swaps from `12` balances with no hidden destination, complete fee coverage,
  and zero bridge/native-bridge/gas-top-up steps. Fresh all-supported
  `single-destination` to explicit Base ETH produced `6` executable steps from
  `12` balances: `5` dust swaps plus `1` native bridge. The Base route also
  attempted source-native fallback for `2` groups, but accepted none because
  Agent Wallet local quote parsing/route checks failed safely. Remaining
  skipped routes are bounded by raw-balance unavailable, identity-unverified,
  route unsupported, quote-handle/command failures, native-reserve protection,
  and destination-native skip categories.
- Safe local E2E now has 19/19 passing scenarios. It covers every supported
  `single-destination` target and a multi-source `per-chain-native` route that
  swaps Base USDC -> Base ETH and Polygon USDC -> Polygon POL with zero
  bridge/native-bridge/gas-top-up steps.
- Live execute readiness now requires the explicit per-operation fee guard
  `SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD`; the normal setup no
  longer exposes a user-entered aggregate total cap or the legacy fee env name.
- Latest fresh live read-only `per-chain-native` all-supported Preview succeeds
  with 9/9 source chains, 12 balances, 5 executable dust swaps, complete fee
  coverage, and zero bridge, native-bridge, or gas-top-up steps.
- Source-native fallback bridge quotes now receive a bounded reviewed
  `sourceUsdValue`, so native network fees can be priced from the already
  reviewed source-native amount when MetaMask v5 omits explicit network-fee
  USD. The normal Skill Preview also exposes redacted
  `sourceNativeFallback` diagnostics when this fallback is attempted. Fresh
  all-supported `single-destination` Base ETH read-only evidence remains
  route-dependent: one run produced 6 executable Base steps, while a later run
  selected 0 assets and reported 20 technical blockers from current Agent
  Wallet quote/top-up conditions. No execute was submitted.
- Local E2E now includes the main `single-destination` fallback route: when a
  direct cross-chain token quote is unavailable, the planner builds
  source-chain token -> native swap plus one native bridge to the explicit
  destination. The fixture confirms the original token is not left skipped, and
  no execute path is touched.
- Polygon native fee pricing now treats `POL` and the legacy Agent Wallet
  `MATIC` network-fee symbol as chain-bound native aliases. This reduces
  false `networkFee.usd` blockers for Polygon routes while preserving fail
  closed behavior on unrelated chains such as Base ETH. Execute-time fresh fee
  cap rechecks use the same chain-bound alias rule before any `executeQuote`
  call.
- A fresh all-supported read-only `single-destination` Preview to explicit
  Base ETH after the alias fix still produced 0 executable steps under current
  Agent Wallet route conditions. The sanitized blockers were dominated by
  native gas top-up quote unavailable, native reserve protection, command
  failures, quote-handle missing, fee USD validation, unsupported destination
  native, and one unavailable quote category. Source-native fallback attempted
  3 groups and accepted none.
- Agent Wallet all-quotes parsing now accepts bounded `id` quote-handle aliases
  when selected and candidate handles still bind exactly, bounded alternate fee
  USD keys, and common display/object shapes for native network-fee amounts.
  Conflicting fee USD aliases and unsafe ids still fail closed. After these
  parser changes, a fresh all-supported read-only `single-destination` Preview
  to explicit Base ETH recovered 6 executable steps and 1 execution group with
  6 remaining bounded blockers; fresh all-supported `per-chain-native` produced
  11 executable steps across 4 groups with 1 remaining network-fee amount
  validation blocker.
- Agent Wallet all-quotes parse failures now retain only a bounded
  `valueShape` diagnostic for invalid native network-fee values: type,
  object key labels, array size bucket, or string length bucket. Raw amounts,
  token/wallet addresses, quote handles, polling ids, calldata, and raw Agent
  Wallet output remain excluded. This gives the next read-only Preview enough
  safe evidence to classify the last network-fee amount blocker without
  leaking sensitive route data.
- Agent Wallet all-quotes `valueShape.keys` now also collapses execution-shaped
  field names such as quote ids, polling ids, token addresses, calldata,
  transaction requests, provider requests, and transaction hashes into one
  `unsafe-payload-key` bucket before public diagnostics or aggregate blocker
  details can include them. The local security audit now gates the matching
  security-review checklist coverage.
- Live read-only aggregate `blockedDiagnosticDetails` now applies the same
  unsafe-key bucket to Agent Wallet parse-shape field paths before compact
  reports can include them, so `quoteId`-shaped parse locations do not leak as
  public bucket names.
- Skill Advanced/operator `blockedDiagnosticDetails` now uses the same
  parse-shape bucket sanitizer as live-readonly, including compound
  `object.keys.*` buckets, so mixed safe and execution-shaped field labels
  collapse before public or operator summaries can expose quote ids or
  calldata-shaped names. The local security audit now gates this compound-key
  checklist coverage separately.
- Bounded parse-shape diagnostics now also cover missing quote handles and
  missing/conflicting fee-USD evidence, then flow into the existing Skill
  `blockedDiagnosticDetails` aggregate. A fresh read-only `per-chain-native`
  Preview completed 7 source-chain scans, selected 10 executable steps across
  4 groups, and left 2 current route blockers as generic
  `no_quote_unavailable`. A fresh read-only explicit Base ETH
  `single-destination` Preview selected 6 executable steps in 1 group and left
  6 bounded blockers: command failed, quote-handle missing, and fee-USD
  validation. No execute was submitted.
- Live-readonly all-supported diagnostics now default to bounded parallel
  source-chain scanning with `scanConcurrency: 4` and cap `8`; CLI/env
  overrides still take precedence, including `--scan-concurrency 1` for a
  conservative serial comparison. A fresh default live-readonly smoke completed
  all 9 production chains with 12 balances, `status: "pass"`, and no execute.
- The normal Agent Wallet live balance scanner now uses 4 read-only workers
  for per-chain fallback after a failed multi-chain balance request. This
  aligns ordinary Preview inventory fallback with the faster live-readonly
  default while keeping quote and execute calls serialized.
- Skill Preview now exposes safe blocker groups and bounded diagnostic details
  directly in the main summary, not only in inventory parity. A fresh
  per-chain-native read-only Preview produced 11 executable steps, 4 groups,
  1 current no-quote blocker, and a safe parse-shape bucket for the remaining
  MetaMask network-fee amount validation issue.
- Token-selection UI now separates selected-row status labels into `ready`,
  `unavailable`, and `blocked` instead of collapsing every skipped token into a
  generic not-executable state. This keeps obvious scams distinct from routes
  that simply need liquidity, gas, fee, quote, or provider recovery.
- The visible provider status no longer prints disabled internal capability
  flags such as `batch off` or `service fee off`; those remain enforced in the
  API contract and release checks without adding ordinary user-facing noise.
- Safe Preview timing is now available through
  `scripts/safe-preview-summary.mjs --progress-timing`. A fresh read-only
  per-chain-native Preview returned 11 executable steps, 4 groups, 1 blocked
  asset, and took about 84.9 seconds end to end. Inventory progress appeared
  within about 0.4 seconds and finished around 11.1 seconds; the remaining time
  was dominated by serialized MetaMask quote/backend work. Execute, quote
  parallelism, and route semantics were not changed.
- Low-disk maintenance now has `npm.cmd run maintenance:clean`, dry-run by
  default, and an apply mode that deletes only allowlisted generated artifacts
  plus old `.release` bundles while preserving wallet/session/env/dependency
  and compiled-runtime state. Cleanup supports `--min-age-hours`; the safe
  autonomous profile is `--apply --json --min-age-hours 8` so fresh test/build
  artifacts are not deleted while they are still active. The Codex cleanup
  heartbeat `sweep-dust-safe-cleanup-heartbeat` uses this dry-run-then-apply
  profile and is active.
- Fresh Agent Wallet read-only Preview evidence after the cleanup-heartbeat
  pause:
  - `per-chain-native`, all-supported, explicit cleanup-over-profit:
    12 token balances, 9 executable dust swaps, 3 skipped assets, complete fee
    coverage, `execute:false`.
  - `single-destination`, all-supported -> explicit Base ETH, explicit
    cleanup-over-profit: 12 token balances, 11 executable operations including
    8 dust swaps, 1 gas top-up, and 2 native bridge steps; 8 skipped rows,
    complete fee coverage, `execute:false`.
- Fresh `single-destination` all-supported -> explicit Base ETH after the
  quote-handle diagnostic fallback still selected 11 executable operations
  with complete fee coverage and `execute:false`. Current skipped rows are
  bounded to 2 token metadata/raw-balance decimals blockers, 2 Agent Wallet
  quote-handle surface blockers, 1 Agent Wallet network-fee unit-shape
  blocker, 3 protected native reserve rows, and 1 destination-native skip.
  `blockedDiagnosticDetails` now includes
  `agentWalletQuoteFailureShape.quote_handle_missing_without_value_shape`
  without raw quote output or quote IDs.
- A custom-only read-only rerun with explicit external ERC-20 metadata lookup
  consent removed the 2 `decimalsUnavailable` blockers. Those same rows then
  advanced to bounded Agent Wallet quote failures, proving the metadata path
  works and the remaining blocker is quote/route availability rather than raw
  balance metadata. Execute remained false.
- Preview token selection now covers native bridge candidates as well as
  ERC-20 swap/bridge rows. The public API/UI still uses opaque selection ids,
  display-only `assetKind`, and token fingerprints; the internal native-token
  filter marker is never exposed. Changing the selection still creates a fresh
  Preview and consent binding before any execute path.
- Agent Wallet v5 preflight now validates the complete reviewed execution
  capability matrix. Unreviewed smarter swap routing, atomic batch, or
  integrator service-fee exposure blocks readiness instead of becoming a
  visible executable capability.
- The compact Skill Preview summary no longer exposes batch-candidate counts or
  current execution-mode internals. Detailed execution groups still bind the
  ordered per-network plan, while the ordinary UI describes the result as a
  simple per-network queue.
- CLI parsing now has table-driven coverage for every execution-safe production
  destination chain, matching the existing HTTP and natural-intent destination
  matrices.
- Skill-facing consent no longer shows the disabled Sweep Dust service-fee
  object. Internal reviewed Preview/guard-policy binding still keeps service
  fees disabled and rejects any Skill consent that tries to add them.
- Batch planning remains batch-ready, but the executable surface is still
  fail-closed: gateway, adapter, executor, and sweep job runner expose no batch
  execute API before a reviewed MetaMask host contract exists. The serial
  `release:check` rerun passed after the earlier invalid parallel
  `build`/`release:check` race, and `security:audit-local` now gates the
  Windows runbook requirement to keep `build` and release checks serialized.
- Skill Preview now includes `summary.executionReady`, a direct UX flag that is
  true only when the Preview has at least one executable operation. Clients can
  hide execute controls for empty, fully blocked, or no-route Previews without
  parsing counts; deterministic execute gates remain the authority.
- Empty `per-chain-native` Skill Previews no longer suggest changing
  destination, because that mode keeps assets on source chains and has no
  destination fields.
- Source-chain coverage UI copy now says that some chains need an extra
  read-only token scan before all visible assets can enter Preview, avoiding
  ordinary-user wording about external discovery providers.
- Adaptive token admission now keeps missing, unavailable, or incomplete
  GoPlus/security coverage non-executable unless bounded reviewed replacement
  evidence is present. Complete warning-tier security signals still cannot
  bypass MetaMask quote, route, fee, slippage, approval, consent, or execute
  gates.
- GoPlus token security flags now accept explicit textual boolean forms
  (`true`/`false`/`yes`/`no`) in addition to booleans and `1`/`0`, so textual
  honeypot and cannot-sell signals hard-block, and textual `is_open_source`
  false/no values remain bounded owner/control warnings instead of becoming
  silent passes. Unknown flag text remains incomplete/fail-closed.
- `SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED=true` now requires a matching
  adaptive admission verdict for unknown tokens before quote creation. Missing
  positive provider evidence is a bounded risk skip, not a demo executable path.
- Live read-only `--summary-only` now includes ordinary-user `expectedResult`
  and `recommendedAction` text while continuing to omit internal Preview
  bindings, quote handles, addresses, calldata, raw diagnostics, and wallet
  diagnostics.
- Live read-only `--summary-only` also includes a short ordinary-user
  `destination` label, including explicit no-bridge wording for
  `per-chain-native`.
- Browser token-registry visibility keeps governance/risk metadata available
  but no longer renders opaque token fingerprints as ordinary visible token
  IDs. The contracted API identifier remains internal/client-only where needed.
- Skill Advanced asset preview is bounded for large wallets: selected and
  blocked asset lists expose at most 25 entries each, report omitted counts,
  and keep quote ids, token addresses, calldata, raw diagnostics, preview hash,
  token registry hash, and Preview session tokens out of ordinary
  summary/consent surfaces. The local security audit now gates this
  large-wallet Skill Preview cap as a documented security invariant.
- Preview benchmark commands now support compact `--summary-only` output for
  local and live-readonly runs, keeping latency/counter evidence while omitting
  verbose timing ranges and internal wallet/quote/registry fields.
- Controlled canary checklist now has a security-audit gate requiring fresh
  Preview and fresh exact consent after any ERC-20 or native-asset selection
  change; stale selection consent must not be reused for execute.
- Controlled canary checklist now separates ordinary user consent from operator
  internals: users review mode, destination, counts, skipped groups, fees, and
  expected result, while wallet addresses, `.env` values, hashes, quote
  handles, token addresses, calldata, raw diagnostics, and internal
  Preview/session tokens stay inside local Skill/session bindings.
- Controlled canary checklist now has a security-audit gate requiring public
  canary reports to redact wallet addresses, quote IDs, polling IDs,
  transaction hashes, token addresses, calldata, raw diagnostics, `.env`
  values, preview hashes, token registry hashes, and internal Preview/session
  tokens.
- Controlled canary checklist now has a security-audit gate requiring both
  terminal canary modes to stay documented: `per-chain-native` and
  `single-destination`.
- Latest read-only chain-surface audit passed: all 9 configured MVP production
  chains matched MetaMask Agent Wallet inside a 44-chain EIP-155 surface, no
  configured chains were missing, and no unclassified Agent Wallet chain ids
  were present.
- Avalanche and Celo native-balance fallback coverage now also pins their
  native asset metadata (`AVAX` slip44 `9000`, `CELO` slip44 `52752`) in the
  supported-chain regression suite.
- Latest verified artifact commands after the autonomous hardening pass are
  tracked in `docs/agent-progress.md`; exact generated bundle directories are
  command output, not a stable product contract.
- Agent Wallet fee-shape parser coverage now includes nested display-object
  USD aliases for both service-fee-style `metabridge` and gasless `txFee`
  entries, with conflicting display text failing closed without raw leakage.
- Avalanche/Celo network-fee parser coverage now accepts bounded leading
  chain-qualified native units while preserving unit-drift fail-closed checks.
- Agent Wallet quote failure classification now treats bounded provider
  cannot-sell wording as an unsupported route diagnostic, keeping those assets
  skipped without raw provider output.

The baseline must be rerun after any execution-contract change. A previous green
run is not evidence for modified source.

## Remaining Product Gates

- Obtain explicit approval before deleting the obsolete Extension compatibility
  public API/gates. Local build, security, Skill-package, and release-bundle
  gates pass; real release remains blocked on external evidence below.
- Add a safe non-signing wrong-password probe; current readiness proves only
  that a non-empty runtime unlock was supplied.
- Configure and verify a separate isolated encrypted BYOK profile without
  putting mnemonic or password material in the repository or application.
- Collect a fresh redacted live read-only inventory and Preview. A real canary
  remains separately blocked on a fresh exact bounded consent and terminal
  reconciliation; no previous consent carries forward.

### Historical gate evidence

- Controlled terminal canaries required for MVP readiness:
  `per-chain-native`, `single-destination`, and repeat-submit replay safety.
  Gasless, batch, native gas top-up, grouped, cross-chain, and multi-source
  canaries are later optional evidence only after the two required terminal
  canaries pass and the relevant capability/security design is reviewed.
- On 2026-07-29, full 600-second all-supported read-only Previews completed:
  `per-chain-native` found 3 executable steps, while `single-destination` to
  explicit Linea ETH found 3. They remain Preview evidence only, not canary or
  execute-readiness evidence.
- On 2026-07-30, refreshed `--summary-only` all-supported read-only Previews
  again completed without execution: `per-chain-native` found 3 executable
  steps and `single-destination -> Linea ETH` found 3. They remain Preview
  evidence only, not terminal swap evidence.
- On 2026-07-31, refreshed `--summary-only` all-supported read-only Previews
  again completed without execution: `per-chain-native` found 3 executable
  steps with 11 skipped assets, and `single-destination -> Linea ETH` found 3
  executable steps with 19 skipped assets. An operator typo using unsupported
  `--destination-token` failed closed with a bounded unknown-argument message
  before any Preview work.
- Later on 2026-07-30, refreshed compact all-supported read-only Previews after
  the summary-only UX wording change completed without execution:
  `per-chain-native` found 10 executable steps and `single-destination ->
  Linea ETH` found 4. They remain Preview evidence only, not terminal swap
  evidence.
- Additional 2026-07-30 explicit-destination read-only Previews completed
  without execution: `single-destination -> Optimism ETH` found 3 executable
  steps and `single-destination -> Polygon POL` found 6. They remain Preview
  evidence only, not terminal swap evidence.
- Additional 2026-07-30 Avalanche/Celo destination read-only Previews completed
  without execution: `single-destination -> Avalanche AVAX` and
  `single-destination -> Celo CELO` both passed with zero executable steps and
  only aggregate skip-code output. They remain Preview evidence only, not
  terminal swap evidence.
- On 2026-07-31, refreshed compact all-supported read-only Previews completed
  without execution after the bounded cannot-sell diagnostic change:
  `per-chain-native` found 0 executable steps and 14 skipped assets, while
  explicit `single-destination -> Linea ETH` found 1 executable step,
  estimated about 0.0033 USD max fee, and 21 skipped assets. They remain
  Preview evidence only, not terminal swap evidence.
- Later on 2026-07-31, refreshed compact all-supported read-only Previews
  completed without execution after planner/outcome/quote regression hardening:
  `per-chain-native` found 3 executable steps with 11 skipped assets, and
  explicit `single-destination -> Linea ETH` found 3 executable steps with 19
  skipped assets. They remain Preview evidence only, not terminal swap
  evidence.
- Later on 2026-07-31, live read-only and live execute CLI native-symbol
  helpers were hardened to fail closed on unsupported chain ids instead of
  falling back to `ETH`; focused live CLI, live matrix, supported-chain tests,
  and build passed.
- Later on 2026-07-31, refreshed compact destination read-only Previews for
  Avalanche AVAX and Celo CELO both completed without execution. Each scanned
  9 supported chains, found 0 executable steps, and returned only aggregate
  skip-code output. They remain Preview evidence only, not terminal swap
  evidence.
- Later on 2026-07-31, the standalone Skill Preview response moved source
  network execution groups out of the ordinary top-level response and into
  redacted Advanced/operator details. Ordinary Preview keeps the compact
  `executionGroupCount` plus route/destination/count/fee/skip/expected-result
  summary, without quote handles, wallet identifiers, Preview hashes, registry
  hashes, token addresses, calldata, or raw diagnostics.
- Later on 2026-07-31, planner coverage was extended for independent native
  reserve handling across source chains: a chain below protected reserve is
  skipped without blocking another source chain that still has bridgeable native
  surplus.
- Later on 2026-07-31, Agent Wallet structured quote codes
  `CANNOT_SELL`, `TOKEN_NOT_SELLABLE`, and `SELL_TOKEN_UNAVAILABLE` were
  tightened from generic route-unsupported classification into bounded
  cannot-sell Preview diagnostics.
- Later on 2026-07-31, adaptive admission risk coverage was extended so GoPlus
  blacklist evidence remains a hard block even when liquidity and sellability
  checks otherwise look positive.
- Later on 2026-07-31, ordinary bundled Skill Preview output was tightened so
  `previewIntent` exposes only the expiry and local encrypted-session binding
  marker. The opaque local Preview session handle remains in runtime/UI
  transport, tokenless consent/execute works for a single matching session, and
  explicit-idempotency repeat submit can return the existing public job without
  reprinting the Preview token.
- Later on 2026-07-31, refreshed compact all-supported read-only Previews
  completed without execution after cannot-sell classification hardening:
  `per-chain-native` found 3 executable steps with 11 skipped assets and
  explicit `single-destination -> Linea ETH` found 3 executable steps with 19
  skipped assets. They remain Preview evidence only, not terminal swap evidence.
- On 2026-08-01, ordinary log and summary redaction was tightened so opaque
  local Preview session handles matching `preview_...` are treated as
  credential-like material and blocked from compact output. Release bundle
  verification and local security audit public-text scans now block the same
  handle shape in shipped text and compiled runtime artifacts.
- On 2026-08-01, the Skill Preview builder also validates the local UI
  transport Preview session handle shape before echoing it to transport; the
  ordinary Skill Preview response continues to expose only expiry and the local
  encrypted-session binding marker. HTTP preview, standalone Skill runtime,
  Skill Preview response building, and local Preview session storage now share
  one exact public Preview session token helper.
- On 2026-08-01, `e2e:live-readonly -- --summary-only` regression coverage was
  extended so compact output omits internal Preview hashes and local Preview
  session tokens even if upstream scenario summaries contain them.
- On 2026-08-03, packaged Skill references were aligned with the ordinary UX:
  the machine/operator contract examples remain documented, but the ordinary
  UI/Skill flow now states that the local session resolves the active Preview
  token and one-time consent proof internally. Users approve the displayed
  Preview and complete Guard Mode/MFA when prompted; they must not type or see
  Preview/session tokens, wallet addresses, Preview hashes, registry hashes,
  quote handles, token addresses, calldata, or raw diagnostics.
- Fresh verification after that Skill reference update passed:
  `npm.cmd test -- tests\sweepDustSkillScaffold.test.ts`,
  `npm.cmd run security:audit-local`, and `npm.cmd run release:check`.
  Rebuilt and verified the installable Skill package and full release bundle;
  detailed artifact paths are recorded in `docs/agent-progress.md`.
- On 2026-08-03, ordinary browser job summaries were simplified by removing
  Agent Wallet quote/polling handle counters from the normal job and recent-job
  views. The public API still retains safe aggregate diagnostics for
  Advanced/operator inspection, but ordinary UX now focuses on sweep status,
  finality, transactions, errors, and outcome summary. Focused HTTP/UI tests
  and the full local suite passed after the update.
- On 2026-08-03, operator docs were clarified for Agent Wallet CLI update
  warnings: `5.2.0` remains the reviewed runtime, and `5.2.1` or later must not
  be used for canary/release execution until exact version/help compatibility
  tests pass and the capability audit is updated.
- On 2026-08-03, store-level repeat-submit coverage was extended: exact
  repeated execute reservation after terminal success returns the existing
  completed job and does not create another job, while a different idempotency
  key for the same Preview remains replay-blocked.
- On 2026-08-03, compact `e2e:live-readonly -- --summary-only` output was
  made more user-facing by adding aggregate `operationCount`, `skippedGroups`,
  and `fees` fields while retaining the existing operator-compatible counters.
  The compact formatter still omits wallet addresses, quote handles, token
  addresses, calldata, raw diagnostics, preview hashes, registry hashes, and
  local Preview session tokens.
- On 2026-08-03, the ordinary Skill/HTTP Preview summary was aligned with the
  compact CLI Preview by adding aggregate `operationCount`, `skippedCount`,
  `skippedGroups`, and `fees` fields. Existing technical counters remain for
  compatibility, and 50+ token Preview tests keep ordinary summary
  aggregate-only with bounded Advanced/operator samples.
- On 2026-08-03, the Skill execute submission presenter was hardened with an
  internal public-job allowlist, so even an incorrect future caller cannot echo
  idempotency keys, preview/registry hashes, wallet addresses, quote IDs,
  polling IDs, transaction hashes, raw errors, or raw diagnostics through the
  Skill execute response. Focused Skill tests, the full local suite, build,
  security audit, release check, release bundle verification, and Skill package
  verification passed.
- MetaMask Agent Wallet capability gating was rechecked for the reviewed 5.2.0
  contract: smarter swap routing, gasless swap, atomic multi-token batch, and
  integrator service fee remain disabled/fail-closed unless a future reviewed
  capability design explicitly enables them.
- On 2026-08-04, `security:audit-local` was hardened so ordinary Skill
  preflight must expose bounded `capabilitySummary` fields for sequential
  fallback, disabled experimental execution, and advertised experimental
  capability detection instead of raw Agent Wallet capability objects.
- An opt-in safe trace of the full single-destination run classified the
  remaining Agent Wallet failures as quote-handle missing, command failure, and
  one network-fee amount validation failure. No raw provider data was retained.
  Quote-handle fallback and unproven fee-shape parsing remain fail-closed.
- Remaining Agent Wallet quote/provider blockers for non-executable dust:
  identity-unverified quote routes, cannot-sell quote routes, unsupported
  routes, output-validation routes, policy skips, and no-quote routes. The
  cannot-sell path now uses a bounded public diagnostic instead of collapsing
  into generic route-unavailable output. Fresh all-supported read-only paths
  with explicit cleanup-over-profit now produce executable steps for the current
  wallet, but this is still not terminal swap evidence; real readiness requires
  fresh Preview plus controlled terminal-success canaries.
- On 2026-08-03, fresh `--summary-only` live read-only Previews passed for
  both supported user modes with the current active Agent Wallet: per-chain
  native all-supported produced 3 executable operations and 11 skipped groups;
  single-destination all-supported to Linea ETH produced 3 executable
  operations and 19 skipped groups. Both stayed read-only and reported only
  compact aggregate counts/fees/destination.
- On 2026-08-03, Agent Wallet all-quotes parsing was hardened for array-shaped
  `feeData` entries with bounded names and duplicate-name rejection. Focused
  parser tests, full local tests, build, security audit, release check, Skill
  package verification, and release bundle verification passed. This improves
  quote fee-shape tolerance while keeping ambiguous provider output fail-closed.
- On 2026-08-03, additional `--summary-only` live read-only single-destination
  Previews for Avalanche AVAX and Celo CELO both passed safely with
  `execute:false`, but produced zero executable operations. Current blocker is
  quote/policy coverage for those destinations, not hidden chain metadata or
  native-symbol selection.
- On 2026-08-04, additional `--summary-only` live read-only single-destination
  Previews for Base ETH and Arbitrum ETH passed safely with `execute:false`.
  Base produced 3 executable operations and 19 skipped groups; Arbitrum
  produced 6 executable operations and 17 skipped groups. Both outputs stayed
  compact and aggregate-only.
- On 2026-08-04, controlled live execute gained an optional
  `SWEEP_DUST_LIVE_EXECUTE_MAX_OPERATION_COUNT` guard. It validates a positive
  integer before the execute harness and rejects a reviewed Preview whose
  executable operation count exceeds the bound before any Agent Wallet
  submission. Preflight exposes this as a bounded cap count/value rather than
  hashes or wallet details.
- On 2026-08-04, a user-present `per-chain-native` canary was refined to
  Arbitrum `42161`: fresh read-only Preview found exactly 1 operation, 0
  skipped groups, and max estimated fee about 0.0566 USD under the 1 USD cap.
  The guarded execute attempt did not submit a transaction because the active
  Agent Wallet did not match the locally configured expected-wallet binding.
  This remains a wallet-binding/ordinary-session UX blocker, not terminal swap
  evidence.
- The controlled live execute fatal formatter now returns a bounded recovery
  category/action for expected-wallet mismatch while still omitting both wallet
  addresses from public output.
- Operation-count cap failures now also return bounded public recovery details:
  category, next action, executable count, and reviewed count only. The output
  still omits env names, Preview hashes, wallet addresses, and other internal
  bindings.
- Rebuilt and verified post-change release artifacts: installable Skill package
  `.release\sweep-dust-skill-0.1.0-1785857501` passed 18 verifier checks, and
  full release bundle `.release\sweep-dust-agent-wallet-mvp-0.1.0-1785857542`
  passed 17 verifier checks with 371 files.
- On 2026-08-04, additional `--summary-only` live read-only single-destination
  Previews for Polygon POL, BSC BNB, and Ethereum ETH passed safely with
  `execute:false`. Polygon produced 7 executable operations and 16 skipped
  groups; BSC produced 4 executable operations and 18 skipped groups; Ethereum
  produced 3 executable operations and 19 skipped groups. Combined with the
  existing Linea, Avalanche, Celo, Optimism, Base, and Arbitrum runs, every
  supported native destination now has fresh compact read-only evidence.
- On 2026-08-03, route policy regression coverage was expanded so every
  execution-safe supported chain can be built as an explicit single-destination
  native target, while `per-chain-native` policies keep destination fields and
  destination gas-funding defaults absent. Focused route tests, full local
  tests, build, security audit, and release check passed.
- On 2026-08-03, HTTP background execute repeat-submit coverage was tightened:
  an exact repeat with the same retained Preview token and idempotency key
  returns the existing public job, does not schedule another runner, and keeps
  idempotency keys, preview intent hashes, and registry hashes out of the
  public response.
- On 2026-08-03, ordinary browser execution outcome rendering was hardened so
  failed/submitted/skipped asset rows prefer bounded reason codes and only use
  free-form reasons after a local safe-text check. This gives the browser a
  defense-in-depth guard against quote IDs, polling IDs, calldata, secret-like
  text, raw diagnostics, and address/hash-shaped payloads even if a future
  caller supplies an unsafe public reason string.
- On 2026-08-04, public execution reporting gained regression coverage that
  observed transaction hash evidence does not turn an asset-level
  `submitted`/`pending` outcome into a completed asset. Pending assets remain
  visible in per-chain counts and public guidance without exposing quote IDs,
  polling IDs, or raw hash-shaped reason text.
- On 2026-08-04, executor state-machine coverage was expanded for mixed source
  groups: an earlier terminal-success asset plus a later still-broadcasted
  asset keeps the sweep `partially_completed`, keeps the source group
  remaining, and reports asset outcomes separately instead of promoting the
  group to completed.
- On 2026-08-04, `security:audit-local` gained a dedicated canary checklist
  gate requiring the ordinary user flow to keep wallet addresses, `.env`
  values, Preview hashes, registry hashes, quote handles, token addresses,
  calldata, raw diagnostics, and internal Preview/session tokens out of user
  consent.
- On 2026-08-03, Preview metadata-cache regression coverage was expanded so
  concurrent read-only RPC decimals lookups across separate Preview resolver
  instances share one in-flight cache entry and retry only after TTL expiry.
  This protects all-supported Preview latency from duplicate same-token RPC
  reads without changing wallet or execution behavior.
- On 2026-08-03, the MetaMask Extension/native intent API contract was aligned
  with runtime quote validation: `nativeQuoteBinding.destAssetAmountRaw` and
  `minDestAssetAmountRaw` are positive raw amount strings, so zero-output quote
  handles are rejected by both schema and parser/adapter expectations.
- On 2026-08-04, live read-only progress JSONL was moved behind a source-level
  `security:audit-local` allowlist gate. Progress events may expose only a
  safe phase label and completed/total chain counts; future raw quote, Preview,
  wallet, calldata, token, or diagnostic fields fail closed at audit time.
- On 2026-08-04, Agent Wallet all-quotes parsing accepts additional bounded
  native network-fee aliases seen in provider-shaped payloads:
  `formattedAmount`, `amountFormatted`, `displayValue`, `assetSymbol`,
  `tokenSymbol`, and `nativeSymbol`. Avalanche AVAX and Celo CELO coverage
  remains chain-bound and fail-closed on wrong-chain symbols.
- On 2026-08-04, `security:audit-local` now gates the MetaMask v5.2 capability
  boundary: the adapter may probe smarter routing, gasless swap, and
  multi-token batch flags, but the ordinary quote path must not pass
  `--smart`, `--smarter`, `--gasless`, or `--batch` until a separate reviewed
  execution design enables them.
- On 2026-08-04, the ordinary browser Preview rendering boundary gained
  regression coverage: `renderPreview()` may use the retained Preview expiry,
  but must not read or render Preview session tokens, preview hashes, registry
  hashes, settings hashes, or backend instance ids. The UI keeps the transport
  token in local JS state for automatic preflight/execute submission only.
- On 2026-08-04, bundled Skill `refine` was aligned with the ordinary UX
  boundary: it can use the single active local Preview session without asking
  the user/operator to type a Preview handle. Explicit handles remain an
  operator/debug escape hatch for ambiguous sessions.
- On 2026-08-04, focused regression evidence reconfirmed the same ordinary UX
  boundary across live-readonly compact Preview, Skill `consent`/`execute`,
  local Preview session storage, Agent Wallet v5.2 capability probing, and
  Avalanche/Celo quote fee parsing. The focused run passed 335 tests and did
  not perform MFA, signing, transactions, real swaps, batch/gasless activation,
  or service-fee activation.
- On 2026-08-04, another compact external read-only `single-destination`
  Preview to Linea ETH passed with all 9 supported chains scanned,
  `execute:false`, 2 executable operations, 20 skipped groups, and aggregate
  fee counts only. It remains Preview evidence, not terminal canary evidence.
- On 2026-08-04, focused planner/Preview tests reconfirmed destination
  coverage across the current supported-chain allowlist: `per-chain-native`
  stays source-local without bridge steps, `single-destination` binds each
  destination explicitly, and missing destination settings do not fall back to
  Ethereum, Base, or Linea.
- On 2026-08-04, focused risk/executor tests reconfirmed GoPlus and approval
  safety boundaries: omitted or incomplete GoPlus evidence stays fail-closed,
  honeypot/blacklist signals hard-block execution, and raw calldata or
  approval-spender payloads stop before Agent Wallet `executeQuote`.
- Release bundles are rebuilt and verified after source or public-doc changes;
  the latest exact bundle path is command evidence, not a stable product
  contract.
- On 2026-08-04, stale runtime-v3 goal documentation was aligned with the
  current ordinary UX boundary: public Skill output must not expose Preview
  session tokens, preview hashes, registry hashes, settings hashes, backend
  instance ids, quote IDs, polling IDs, calldata, or raw diagnostics. A
  `security:audit-local` doc gate now fails if that old public-hash model is
  reintroduced.
- On 2026-08-04, controlled canary criteria were tightened so
  `transaction_hash_observed` and `user_operation_hash_observed` can never be
  standalone terminal canary success. Canary success still requires terminal
  Agent Wallet success plus post-execution read-only verification.
- On 2026-08-04, `security:audit-local` gained a planner/Preview destination
  coverage gate. The gate fails if tests stop covering all-supported
  `per-chain-native` source-local groups, explicit `single-destination`
  destinations across supported chains, or rejection of missing destination
  chains.
- On 2026-08-04, pipeline regression coverage now also proves native gas
  reserve requirements stay independent per source chain: each target chain's
  reserve binds only its own dependent token-route fees, so one network's fees
  cannot inflate or mask another network's top-up reserve.
- On 2026-08-04, `409 ACTIVE_JOB_EXISTS` public conflict responses now include
  the same safe aggregate `chainExecution*Count` progress fields as ordinary
  job summaries. They still omit route settings, wallet addresses,
  idempotency keys, Preview/registry hashes, quote IDs, polling IDs,
  transaction hashes, and raw errors.
- On 2026-08-04, the installable Skill package and full release bundle were
  rebuilt and verified after the latest source/docs changes. The Skill package
  verified 11 files `ok:true`; the release bundle verified 371 files
  `ok:true`.
- On 2026-08-04, public HTTP job summaries gained regression coverage for
  submitted/broadcasted asset outcomes with observed transaction hashes. The
  public job surface may expose counts and `transaction_hash_observed`, but it
  must still report zero completed/received assets until terminal Agent Wallet
  success, and it must not expose raw hashes, quote IDs, polling IDs, calldata,
  or provider diagnostics.
- On 2026-08-04, external read-only `single-destination -> Linea ETH` was
  rerun with a longer bounded timeout and passed across all 9 supported chains:
  `execute:false`, 3 executable operations, 19 skipped groups, estimated total
  fees about `$0.1174`, and max estimated fee per operation about `$0.0990`.
  This is Preview evidence only, not terminal canary evidence.
- On 2026-08-04, API contract regression coverage now pins the Skill Advanced
  asset Preview arrays to `maxItems:25` for both selected and blocked asset
  samples. Large-wallet ordinary `summary` remains aggregate-only; Advanced
  stays capped with omitted counts and redacted asset rows.
- `single-destination` balance increase and post-execution Preview
  verification; `per-chain-native` uses post-execution Preview verification
  with destination balance marked not applicable.
- Independent security scan of the exact final bundle.
- A separate clean Windows user-profile install, followed by macOS and Linux
  evidence.
- Official MetaMask integrator/service-fee mechanism or an explicitly disabled
  monetization state.

## Historical Local Verification Evidence

The dated results below predate the current BYOK hardening. Current focused
evidence is recorded at the top of `agent-progress.md`; broad sequential gates
remain pending after the latest source and documentation changes.

- On 2026-08-05, a project-scoped `agent-wallet:login` launcher was added for
  the runtime `MM_HOME` profile. It prevents a global CLI login from
  authenticating a different profile while Sweep Dust Preflight remains
  unavailable. The launcher strips Sweep Dust execution settings from the
  child environment; 178 focused tests, build, security audit, and release
  check passed. Interactive login and a fresh external Preflight remain
  required before any live Preview.
- On 2026-08-05, the Windows standalone Skill smoke was made consistent with
  its bounded local subprocess model: fourteen isolated Node processes retain
  their 30-second limits, while the outer test allows 150 seconds and both
  parallel-start waits use the same child bound. The isolated mock-only smoke
  passed in 104 seconds; it is packaging evidence, not a wallet interaction.
- On 2026-08-05, `--summary-only` output was hardened to accept only scalar,
  format-checked values for its allowlisted fields. A malformed nested value is
  omitted, preventing technical route data from bypassing redaction through an
  otherwise allowed field name. The focused CLI/matrix suite passed 174 tests.
- On 2026-08-05, current token-registry signature verification and SBOM
  generation passed, followed by 169 focused Skill/security regressions,
  `security:audit-local`, and `release:check`. These are local supply-chain
  and contract checks only; they do not contact Agent Wallet or prove a swap.
- On 2026-08-05, 184 focused MetaMask capability and executor regressions
  passed. Gasless and batch remain disabled after capability probing, with
  sequential execution as the current verified fallback.
- On 2026-08-05, compact Preflight gained an ordinary-user recovery action for
  an Agent Wallet readiness block: reconnect MetaMask Agent Wallet, then rerun
  Preflight. The action exposes no wallet identity or raw diagnostics. Its
  focused test, full 2,815-test regression, build, security audit, and release
  check passed.
- On 2026-08-05, the isolated Windows portable-release verifier passed for
  the current project state: 11 Skill files and 373 release-bundle files were
  checked, and temporary verification artifacts were removed. This does not
  provide macOS/Linux or terminal-swap evidence.
- On 2026-08-05, the reviewed MetaMask Agentic CLI `5.2.0` and live read-only
  chain surface were refreshed. `chains:audit` passed with all nine MVP chains
  matched and fully covered; Avalanche and Celo retain their configured RPC
  native-balance fallback. A separate auth-status query timed out, and the
  bounded Sweep Dust preflight then reported one Agent Wallet readiness
  blocker while its storage, registry, quote-handle, and polling checks stayed
  ready. This is not treated as successful authentication evidence.
- On 2026-08-04, the current worktree passed `npm.cmd test`,
  `npm.cmd run build`, `npm.cmd run security:audit-local`, and
  `npm.cmd run release:check`. This is local verification only; it does not
  establish real swap terminal success.
- On 2026-08-04, `npm.cmd run e2e:local` and the reviewed MetaMask Agent
  Wallet 5.2.0 capability/preflight regressions also passed. Gasless and batch
  remain disabled; sequential execution is the verified fallback.

## Current Canary Blocker

- No isolated live BYOK profile, mnemonic initialization, or verified unlock is
  available in this offline pass. No wallet command, scan, quote, consent, MFA,
  signature, transaction, or swap was attempted.
- Readiness still lacks a safe non-signing wrong-password correctness probe.
- After the profile is available, the next allowed step is a fresh redacted
  read-only inventory and Preview. Any terminal canary requires a new exact
  bounded consent for that Preview and must reconcile uncertain submission
  state without blind retry.

### Historical canary attempts

- On 2026-08-04, a fresh bounded all-supported `per-chain-native` read-only
  Preview found one executable operation but remained partial with three source
  chains unfinished at the 120-second deadline. It was read-only and does not
  establish terminal-swap readiness. This repeats the provider-latency
  boundary already observed in single-destination Preview.
- On 2026-08-04, a controlled one-operation Arbitrum `per-chain-native`
  canary was started only after a fresh Preview and explicit bounded consent.
  The local process timed out while waiting for Agent Wallet/MFA, and two
  subsequent read-only Agent Wallet status checks also timed out. No terminal
  completion evidence was returned, so this attempt is not recorded as a
  successful or failed swap and must not be retried until the active wallet
  request can be inspected without creating a duplicate submission.
- Follow-up bounded Skill preflight completed successfully with reviewed CLI
  capability and status polling available. The timeout was the caller waiting
  for MFA through a direct runtime invocation, not current evidence that the
  Agent Wallet CLI is unavailable. Fresh Skill Previews then completed, but
  found no executable route. The external-data policy now treats incomplete
  liquidity and non-critical provider signals as warnings, while retaining
  hard blocks for unsafe evidence and failed quote/simulation checks. A fresh
  all-supported Preview completed with no profitable operation, so a terminal
  canary still requires a fresh eligible route and must not be manufactured by
  bypassing risk, registry, quote, simulation, or economic gates.
- Two bounded all-supported `single-destination` read-only runs to an explicit
  Linea ETH destination also ended partial with three chains remaining. The
  compact report stayed redacted and no operation was submitted. This is an
  external-provider latency blocker for full matrix coverage, independent of
  the terminal-canary eligibility blocker.

## Update Rules

1. Update this file only when current phase, verified baseline, or remaining
   gates change.
2. Append detailed command and test evidence to `agent-progress.md`.
3. Record durable architecture or security choices as an ADR.
4. Never store wallet addresses, quote IDs, polling IDs, transaction hashes,
   credentials, raw diagnostics, calldata, or `.env` values here.

## 2026-08-05 - Current User-Path Evidence

- The project-scoped Agent Wallet profile is configured in Guard Mode and
  Preflight is ready.
- Ordinary CLI read-only Preview now uses the active Agent Wallet directly;
  no test-wallet setting is required in the normal user flow.
- A fresh all-supported per-chain-native Preview completed across nine chains
  with zero executable operations. This is read-only evidence only; a real
  terminal-success canary remains pending a fresh eligible operation and
  fresh exact user consent.
- A fresh all-supported single-destination Preview to Linea ETH also completed
  with zero executable operations. Full local coverage is green, including
  Avalanche/Celo parsing and metadata regressions; neither result authorizes
  a real transaction.
- The reviewed CLI contract and installed global MetaMask Agentic CLI are now
  5.4.0. Current read-only health is blocked only by the MetaMask backend;
  execute remains fail-closed while that condition persists.
- The live 5.4.0 help confirms quote strategy/all-quotes and quote-id execute;
  it does not advertise smarter, gasless, or batch flags. Those features and
  service fees remain disabled.

## 2026-08-06 - Wide Discovery And Current Canary Prerequisite

- The ordinary Preview now explicitly discloses read-only token-address checks
  and, on that Preview action, enables required positive metadata, liquidity,
  and security evidence for unknown-token admission. It does not authorize
  execution; the normal fresh Preview, bounded execute consent, and MFA
  boundary are unchanged.
- A fresh all-supported `per-chain-native` live Preview with adaptive external
  checks completed with zero discovered ERC-20 assets on the currently active
  Agent Wallet. This establishes a wallet-inventory prerequisite for both
  terminal canaries, not a risk-policy rejection.
- Only one Agent Wallet is currently available to the authenticated CLI
  profile, so a different token-bearing wallet must be added to Agent Wallet
  before a terminal canary can be selected. No wallet switch or transaction
  occurred.

## 2026-08-09 - Agent Wallet 6.0 Planning Hardening

- The reviewed and packaged Agent Wallet CLI contract is `6.0.0`; this
  supersedes the older `5.4.0` status above.
- Provider swap quotes do not expose a documented expiry. Sweep Dust now uses
  a local five-minute maximum and shortens the retained Preview to the earliest
  quote deadline; execute never silently refreshes a quote under old consent.
- Externally discovered ERC-20 balances can become executable only after RPC
  `decimals`/`balanceOf` verification and a matching MetaMask quote with a
  bounded positive source USD valuation. Missing valuation remains skipped.
- Read-only quote planning uses a deterministic bounded worker pool (default
  `3`, maximum `4`); actual execute submissions remain strictly sequential.
- Local structural evidence is green: 2,858 tests, build, security audit,
  structural release check, local E2E, Windows portable-release verification,
  and standalone Skill package verification. This is not terminal real-swap
  evidence.
- Production `release:check` is now intentionally red until strict local
  artifacts prove both required live canaries against the exact release source.
  Artifacts require observed Guard Mode MFA, terminal success, post-execution
  read-only verification, and repeat-submit duplicate prevention; they expire
  after seven days and remain excluded from packages and source control.
- Remaining release blockers are controlled terminal-success canaries for both
  sweep modes, independent review of the exact final artifact, and actual
  macOS/Linux runtime evidence.

## 2026-08-09 - Public Skip Categories And Persisted Recovery

- Ordinary Skill Preview now exposes only count-based `skippedByCategory`
  groups. Backend unavailable/timeout, no route, no liquidity, insufficient
  gas, unsupported token, malformed quote, fee cap, and danger remain distinct
  without exposing token rows, quote handles, addresses, or raw diagnostics.
- The compact runtime applies an exact category allowlist and positive
  safe-integer validation before forwarding those counts.
- Atomic job-state restart coverage now proves that persisted `awaiting_mfa`
  and `pending` requests resume through `watchRequest`/`swapStatus` only, and
  that terminal replay performs no additional polling or submission.
- This is local persistence evidence, not the required live forced-process-stop
  canary. The obligatory exact source-token post-balance gate is now enforced
  for normal execution and persisted recovery; live source/destination
  reconciliation still requires the two controlled terminal canaries.
- Current verification: 114 test files and 2,872 tests pass; build,
  `security:audit-local`, `release:check:structural`, and Windows Node 24
  `ci:verify-portable-release` pass.

## 2026-08-09 - Fresh Mutable Balance And Final Local Gates

- Fixed a terminal-completion blocker where a pre-submit ERC-20 `balanceOf`
  value could remain cached after a successful swap. Sequential balance reads
  are now fresh; only concurrent identical RPC reads share an in-flight
  request, and exact Agent Wallet raw inventory is preferred before RPC
  fallback.
- Focused scanner, execution, recovery, Skill CLI, and copied-Skill smoke
  verification passed 426 tests. The full local suite passed 114 files and
  2,872 tests.
- Build, local security audit, structural release check, and isolated Windows
  Node 24 portable-release verification pass. The portable check verified 11
  Skill files and 388 release files and removed its temporary artifacts.
- Production `release:check` remains intentionally red only because fresh
  terminal-success artifacts are missing or stale for `per-chain-native` and
  `single-destination`. Independent review of the exact final artifact and
  actual macOS/Linux host or CI evidence also remain required.

## 2026-08-09 - Live Readonly, Safe Slippage, And Destination Reconciliation

- Packaged Skill preflight passed against the active Agent Wallet and both
  all-supported read-only modes completed with compact redacted output. The
  active wallet exposed zero ERC-20 assets, so no operation or transaction was
  created and both live terminal canaries remain pending.
- Removed the hidden `10%` maximum-slippage default. Omitted slippage now binds
  both initial and maximum slippage to `0.5%`; a higher retry is possible only
  when the user explicitly reviewed a higher maximum, still capped at `10%`.
- Applicable cross-chain native-output operations now persist the exact
  destination native balance before submit. Normal terminal completion and
  restart recovery require a fresh strict increase; unavailable, unchanged,
  removed, or mutated evidence fails without another submission.
- Verification passed: 114 test files and 2,881 tests, build, clean copied-Skill
  smoke, `security:audit-local`, `release:check:structural`, and isolated
  Windows Node 24 portable-release verification (11 Skill files, 390 release
  files, temporary artifacts removed).
- Production `release:check` remains red only for the two missing/stale live
  terminal canary artifacts. Independent exact-artifact review and actual
  macOS/Linux runtime evidence remain separate external requirements.

## 2026-08-09 - Agent Wallet Capability And Public Recovery UX

- Local CLI 6.0.0 capability probes confirmed quote-id `swap quote`,
  `execute`, and `status`, but no standalone exact-route `simulate` or
  `dry-run` command. Wallet-side execution protection is not represented as a
  separate pre-submit simulation API, and no raw-calldata workaround was
  added.
- The production v1 wallet scope is now closed as dedicated-Agent-Wallet-only.
  Server-wallet mode cannot import an arbitrary EOA; BYOK remains an explicit
  local test boundary rather than Guard Mode. A stale dev-helper recovery
  action that implied import support was replaced with accurate setup guidance.
- Destination reconciliation failures now map to distinct bounded public
  reasons for pre-submit balance-check failure, unavailable post-submit
  verification, and terminal status without confirmed destination funds. Raw
  diagnostics and internal reason codes remain private.
- Redacted doctor passed Agent Wallet authentication, initialization, active
  wallet, CLI version, and execution capability. A fresh all-supported
  `per-chain-native` read-only Preview completed in about 15 seconds but found
  zero ERC-20 assets, so it produced zero operations and no transaction.
- Current verification: 114 test files and 2,882 tests, build, and
  `security:audit-local` pass. Production `release:check` fails only for the
  two missing terminal canaries and separately requires independent exact-bundle
  review plus actual macOS/Linux runtime evidence.

## 2026-08-09 - Quote, Recovery, And Cross-Process Execution Hardening

- Agent Wallet quotes and executable plans now reject a minimum destination
  amount below the exact reviewed slippage floor. Conflicting root and direct
  swap-level statuses also fail instead of allowing one field to override the
  other.
- Normal execution persists the exact quote groups already credited to chain
  progress. Restart recovery cannot count those completed groups again, and
  legacy terminal status without persisted source/destination balance evidence
  cannot become a completed job.
- Execute and recovery now serialize through a renewable 30-second execution
  lease. SQLite acquires and renews it with `BEGIN IMMEDIATE`, stores only the
  owner hash, acquires before background scheduling, and blocks the stale owner
  from later Agent Wallet, job, or audit calls after an atomic takeover.
- Cross-connection and pre-scheduler negative tests prove that recovery returns
  `RECOVERY_NOT_POSSIBLE` before any wallet call while execute owns the lease.
- Current local verification passes 114 test files and 2,903 tests, build,
  `security:audit-local`, `release:check:structural`, clean standalone Skill
  smoke, and Windows Node 24 portable verification. The installable Skill
  package has 11 verified files and the current full bundle has 392 verified
  files.
- Production `release:check` remains intentionally red for the two missing or
  stale terminal canaries. Independent review of this exact bundle and actual
  macOS/Linux evidence remain required. No real quote execution, transaction,
  bridge, signature, or MFA request occurred during this hardening.

## 2026-08-09 - Atomic Lease-Bound Job Updates

- Leased execution and recovery no longer perform a separate lease renewal
  followed by an unguarded job update. SQLite now verifies the owner, renews
  the still-active lease, and mutates the job inside one transaction.
- A two-connection takeover test proves that the expired owner cannot update
  the job after a new owner acquires the lease. Focused persistent-store,
  runner, and recovery verification passes 101 tests.
- A compare-only Agent Wallet 6.0.0 quote probe sent no transaction and exposed
  no raw output, but the external quote path did not produce a usable quote.
  Live quote-shape and terminal canary evidence therefore remain open.

## 2026-08-09 - Publishable Quote Probe Hardening

- Removed the stale v5 quote probe path that used deprecated chain flags, a
  hidden Base/ETH destination, `10%` slippage, unbounded shell execution, and a
  false-green exit on command or parse failure.
- The operator-only probe now requires the full route and slippage, validates
  bounded argv and supported chains, uses the shared no-shell Agent Wallet 6.0
  adapter and sanitized child environment, aborts bounded waits, never calls
  execute, and returns nonzero with `ok:false` on failure.
- A local security gate now fails release verification if this publishable
  script loses its explicit-route, no-shell, bounded-timeout, or fail-closed
  contract. Full verification passes 115 test files and 2,916 tests.

## 2026-08-13 - Whole-batch maximum-coverage contract sync

- CLI, HTTP/UI, and Skill Preview inputs now share the `1000` USD per-token
  hard maximum (`100` USD default). Inventory selection remains limited to 50
  displayed rows and less than 32 KB; advanced Preview includes every selected
  and blocked row through the 512-row cap and remains below 400 KB. One fresh
  consent covers that complete immutable batch; execution is still sequential
  per source group rather than atomic batching.
- Dedicated BYOK login now uses the same isolated profile as init, inspect,
  scan, quote, and execute, and rejects canonical equal/nested/alias-overlapping
  homes. Product ERC-20 inventory comes from Agent Wallet; the remote portfolio
  discovery URL is ignored. Curated tokens remain subject to deny-dominant
  dynamic danger gates.
- Focused changed-path evidence exists for these source contracts, but no new
  full build/package/bundle claim is made here. The upstream ABA-style runtime
  blocker remains open. The reviewed implementation and active contract are
  now aligned on exact Agent Wallet CLI `5.2.0`.

## 2026-08-13 - Final offline maximum-coverage verification

- Ordinary UI review now renders every retained selected and blocked Preview
  row through the shared 512-row bound before the one whole-batch
  confirmation. It no longer hides operations after the first 20 rows; the
  full-row regression also proves quote IDs, polling IDs, calldata, raw
  diagnostics, hashes, token addresses, and wallet addresses remain absent.
- The 117-file/3,104-test run, build, and 231-check security audit are a
  historical baseline from before the latest offline UI, authority, storage,
  and route hardening. They are not current broad proof. Full release readiness
  must remain red for both missing execution authority and fresh terminal
  canary evidence.
- Exact local verification passes for an 11-file Skill package (18 checks) and
  a 409-file release bundle (17 checks). These artifacts are offline evidence,
  not permission to execute. A fresh source-bound Preview and fresh exact
  consent remain mandatory after BYOK access is restored.
- Remaining non-offline closures are the two terminal canaries, independent
  review of the exact final bundle, and actual macOS/Linux runtime evidence.
  The public Extension compatibility schema still needs separately approved
  breaking removal; external active-wallet ABA cannot be fully excluded until
  the reviewed CLI supplies owner/generation-bound atomic quote/execute
  evidence. The active reviewed CLI contract is exact `5.2.0`.

## 2026-08-13 - Current incremental offline evidence

- The Web token selector reviews all 512 retained assets through an 80-row
  mounted page, retains selection outside the DOM, distinguishes duplicate
  symbols with safe fingerprints, and exposes separate Select visible and
  Select all batch controls. Web/API/contract verification passes 396/396.
- Provider status displays the backend's actual `quote-only` mode. Wallet
  blockers map to one bounded local remediation and never ask for mnemonic or
  password input in the browser. Focused Web/readiness verification passes
  389/389.
- Source-native fallback now tries at most three canonical prefix bridge sizes
  (`N`, `ceil(N/2)`, `1`) after aggregate rejection. Only the first safe
  attempted prefix is retained; all remainder assets stay skipped. Independent
  local quote reads use a shared concurrency cap of four with deterministic
  source-chain round-robin starts and canonical merge. The combined route,
  pipeline, and offline Doctor verification passes 221/221.
- Each focused run includes test typecheck. A new final broad
  suite/build/security/package/bundle wave is still pending; no wallet, network,
  signature, approval, swap, or transaction action was performed.
