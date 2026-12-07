# Security Review Checklist

## Scope

This checklist covers the local Sweep Dust Agent Wallet MVP: CLI, local HTTP API, bundled browser UI, token registry, quote comparison providers, job state, recovery, and diagnostics.

It does not certify MetaMask Agent Wallet internals, Guard Mode infrastructure, DEX/bridge execution, token contracts, RPC providers, Relay, Jumper/LI.FI, or user device security.

## Pre-Review Commands

```powershell
D:\npm.cmd run build
D:\npm.cmd test
D:\npm.cmd run setup:windows
D:\npm.cmd run doctor
D:\npm.cmd run doctor -- --offline --summary-only
D:\npm.cmd run e2e:local
D:\npm.cmd run e2e:live-readonly
D:\npm.cmd run registry:verify -- --registry config/token-registry.json --signature config/token-registry.json.sig.json --public-key C:\secure\registry-ed25519-public.pem
D:\npm.cmd run security:audit-local
D:\npm.cmd run release:check:structural
D:\npm.cmd run release:manifest
D:\npm.cmd run release:bundle
D:\npm.cmd run release:verify-bundle -- --bundle .release\sweep-dust-agent-wallet-mvp-0.1.0-<timestamp>
```

Expected project-level baseline:

```text
build: pass
test: project test suite pass
setup:windows: idempotent local bootstrap; no login, quote, execute, or secret output
e2e:local: EXIT 0
e2e:live-readonly: EXIT 0 for inventory-only scans and explicit quote routes; no execute path
e2e:live-execute: operator-only; EXIT 0 only for an explicitly consented real-swap run with SQLite storage and all `SWEEP_DUST_LIVE_EXECUTE_*` guards set
registry:verify: EXIT 0 when configured with the curated public key and detached registry signature
security:audit-local: EXIT 0 and no one-click real execute scripts, forbidden release paths, credential-like public release text including webhook secrets and JWT-like tokens, source interpolation of Agent Wallet IDs into text, or missing safety docs
release:check:structural: EXIT 0 with security-audit-local pass, compiled runtime present/fresh against `src/**/*.ts`, shipped token registry curation metadata present for every entry, real-live-swaps marked requires-evidence, and no wallet-changing action
release:check: EXIT 1 until both fresh source-bound terminal canary artifacts pass; EXIT 0 only after those artifacts exist and all structural gates pass
release:manifest: EXIT 0 and no local secrets, runtime state, dependency folders, or compiled tests in listed paths
release:bundle: EXIT 0 and package directory contains only release-manifest files, compiled runtime files under dist/src, plus release-manifest.json
release:verify-bundle: EXIT 0 and selected package matches release-manifest hashes, compiled runtime relative imports resolve, no forbidden extra or manifest-listed forbidden files are present, and public release text contains no credential-like material including webhook secrets and JWT-like tokens
doctor: EXIT 0 when local Agent Wallet env is configured; EXIT 1 with clear blockers when setup is missing
```

## Execution Boundary

- [x] Real swaps require explicit CLI consent flag or HTTP consent string.
- [x] `--demo-account` is rejected with `--execute`.
- [x] Sweep Dust execute is blocked unless Agent Wallet is authenticated in encrypted `byok` mode, uses `existing-wallet-local-bounded`, and has the local acknowledgement plus runtime unlock configured.
- [x] Existing-wallet BYOK is local-only: the active CLI address is the source/signer, expected address is assertion-only, and exact Preview, one-time consent, registry, account, fee, slippage, route, storage, and lease checks stay bound.
- [x] Encrypted BYOK swap execution is fail-closed before spawn until an
  independently signed complete Agent Wallet bundle manifest is verified;
  `MM_PASSWORD`, `MM_MNEMONIC`, and generic credentials are not forwarded to
  child processes. Exact execute help remains read-only and credential-free.
- [x] The isolated BYOK home is applied to login, init, inspect, scanner, quote,
  and execute adapters; canonical equal, ancestor, descendant, and
  alias-overlapping paths with the existing Agent Wallet home fail closed,
  and doctor reports only safe isolation/readiness state.
- [x] Workspace dotenv parsing rejects wallet mnemonic/password/private-key
  keys before applying any parsed value. Shell-provided `MM_PASSWORD` remains
  outside `.env` and `MM_MNEMONIC` is never forwarded.
- [ ] Add a non-signing, non-transactional wrong-password probe. Current
  readiness proves only that a non-empty runtime unlock is configured; invalid
  unlock still fails closed at the reviewed execute boundary.
- [x] Execute mode rejects empty executable plans with `NO_EXECUTABLE_STEPS`.
- [x] Execute commands are not retried automatically after failures or timeouts.
- [x] Controlled live execute matrix requires `SWEEP_DUST_LIVE_EXECUTE_CONSENT=EXECUTE_REAL_SWAPS`, SQLite storage, selected scenario ID, expected wallet match, and live USD caps before any real swap path; one-operation canaries can additionally bind `SWEEP_DUST_LIVE_EXECUTE_MAX_OPERATION_COUNT` and fail closed before Agent Wallet submission if the Preview exceeds it.
- [x] `e2e:live-readonly` requires `SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT=READ_ACTIVE_AGENT_WALLET` and a readable active Agent Wallet address before balance scans or quotes. It never accepts or derives an account from raw wallet key material and cannot enable execute.
- [x] Native gas top-up policy skips are split into bounded diagnostics for quote unavailable, funding reserve, fee cap, route quality, and policy scope so operators do not need raw provider output to identify the blocker.
- [x] Native gas top-up funding chains are explicit reviewed policy scope: `nativeGasFundingChainIds` can fund gas top-ups without becoming dust source chains, and changes to that list invalidate preview intent tokens.
- [x] Controlled live execute matrix checks storage-hardening blockers directly before reading the Agent Wallet address, quoting, or executing; it does not rely only on doctor, CLI preflight, or HTTP preflight.
- [x] Controlled live execute requires verified signed registry governance and an explicit deterministic reasoning-gate `ALLOW` over the reviewed Preview, current settings hash, registry hash, execution plan, and quote expiry before `SweepExecutor` can call Agent Wallet.
- [x] Quote-backed Skill sessions cannot outlive the earliest retained local quote freshness deadline. The reviewed Agent Wallet CLI `8.0.0` contract exposes no authoritative provider expiry, so the five-minute deadline is treated only as a conservative local maximum and expiry always requires a fresh Preview and consent.
- [x] `doctor` CLI and the authenticated local HTTP endpoint run the same bounded version, auth-status, init-status, and active-EVM-wallet probes; failures expose only bounded categories and recovery actions, never raw CLI output or wallet addresses.
- [x] Controlled live execute fails closed before quoting or executing when the active Agent Wallet address is unavailable or does not exactly match `SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET`; raw wallet private keys are rejected rather than used for diagnostics, readiness, or execution.
- [x] Every Agent Wallet quote submission re-reads the active wallet address; an unavailable or changed address stops that and all remaining submissions before `executeQuote`.
- [x] Every retained-plan step runs a pre-submit fresh-state hook after the
  active-account and expiry checks and before `executeQuote`. It revalidates the
  exact step's balance, risk evidence, freshly reloaded signed/governed registry
  and exact Preview-bound registry hash, fees,
  slippage, chains, and lease without requoting or invalidating an already
  completed prior step.
- [x] Background jobs require both retained reviewed plan and retained Preview
  before reservation; a preview hash alone cannot fall back to aggregate or
  per-chain requoting under old consent.
- [x] Controlled live execute matrix hard-caps total live sweep and fee env limits at `5` USD and rejects invalid or excessively long decimal env values before execution.
- [x] Controlled live execute matrix returns execution counts only and does not print quote IDs, polling IDs, transaction hashes, raw errors, raw CLI output, tx hashes, or credential-shaped provider keys in fatal formatter output.
- [x] Read-only Agent Wallet checks can retry one transient auth fetch failure.
- [x] Agent Wallet balance scans fail closed when the CLI explicitly reports `ok: false`.
- [x] Agent Wallet balance scans fail closed with generic diagnostics when known-token amount or USD fields are malformed.
- [x] Agent Wallet raw quote parsing fails closed when EVM raw amounts exceed uint256 decimal length or fee decimals exceed the bounded decimal length.
- [x] Agent Wallet parse-shape diagnostics collapse execution-shaped field names such as quote IDs, polling IDs, token addresses, calldata, provider requests, transaction requests, transaction hashes, spenders, recipients, and user-operation payloads into a bounded `unsafe-payload-key` bucket before public diagnostics or aggregate blocker details can include them.
- [x] MetaMask CLI all-quotes candidates fail closed before `selectedRaw` retention if they contain raw execution payload fields such as calldata, calls, transaction requests, authorization lists, spender, recipient, target, permit, provider request, or user-operation payloads.
- [x] Live-readonly and Skill Advanced/operator parse-shape summaries also sanitize compound `object.keys.*` buckets segment by segment, so mixed safe and execution-shaped field labels cannot expose quote IDs or calldata-shaped names.
- [x] Live-readonly `--summary-only` output is a user-facing aggregate Preview only: it omits internal/public Preview session tokens, preview hashes, registry hashes, quote IDs, token addresses, calldata, raw diagnostics, wallet diagnostics, and raw route rows even when the full read-only report contains them.
- [x] Agent Wallet execute output is parsed fail-closed for missing polling IDs on non-terminal statuses, unsafe IDs, duplicate quote IDs, and unknown statuses. Confirmed terminal success or failure may omit a polling ID and is never treated as pending recovery.
- [x] Agent Wallet watch output is parsed fail-closed for mismatched polling IDs and unknown statuses.
- [x] Agent Wallet execution handles real request lifecycle statuses: `BROADCASTED` stays recoverable as active `running`/`wait` rather than MFA, `CONFIRMED` is successful, and `EXPIRED` is failed.
- [x] `PENDING`, `BROADCASTED`, and `APPROVED` map to running audit/job state;
  only an actual `AWAITING_MFA` response maps to awaiting MFA.
- [x] Possible-broadcast uncertainty is normalized to
  `submission_state_unknown`; it requires reconciliation and never authorizes
  automatic resubmission.
- [x] Agent Wallet command and parse failure diagnostics are redacted before being attached to structured errors.
- [x] Agent Wallet command failures preserve redacted stdout diagnostics so safe provider errors, such as policy-evaluation failures, remain actionable without leaking wallet execution identifiers.
- [x] Agent Wallet child process env excludes every `SWEEP_DUST_*`, `RELAY_*`, `LIFI_*`, `SOCKET_*`, `*_RPC_URL`, generic `*_API_KEY`, `*_TOKEN`, `*_SECRET`, and private-key/seed-phrase-like variable case-insensitively before spawning `mm`.
- [x] Agent Wallet child process stdout/stderr is capped to 1 MB by default so malformed CLI output cannot grow backend memory without bound.
- [x] Core execution, quote, pipeline, recovery, preflight, scanner, live-matrix code, and HTTP request injection use typed Agent Wallet gateway interfaces instead of importing the CLI adapter directly.
- [x] `SWEEP_DUST_AGENT_WALLET_ADAPTER=native` is fail-closed in the local MVP until the MetaMask host injects a typed native Agent Wallet client.
- [x] The native MetaMask Agent Wallet adapter requires the complete typed quote-handle gateway surface before calling any host method.
- [x] The native MetaMask Agent Wallet adapter validates the injected wallet address as an EVM address, rejects unsafe quote or polling identifiers, rejects quote handles whose source symbol, destination symbol, source chain, destination chain, human amount, slippage, expected raw output, minimum raw output, or fee USD metadata drift from the requested quote input/economics, and rejects unknown pending request statuses before they enter planning, execution, recovery, or audit paths.
- [x] The native MetaMask Agent Wallet adapter rejects injected host clients that expose raw signing, provider request, transaction sending, or calldata execution methods; the local product boundary accepts quote-handle execution only.
- [x] The native MetaMask Agent Wallet adapter rejects quote and pending-request handles that include own, inherited, or nested raw execution payload fields such as calldata, calls, transaction requests, user operations, authorization lists, target, spender, recipient, permit, value, or transaction hash before they enter planning, execution, recovery, or audit paths.
- [x] The native MetaMask Agent Wallet adapter rejects unsafe or oversized read-only host text from auth status, wallet initialization status, balance scans, and swap status before it can enter preflight, scanner, UI, logs, or API responses.
- [x] Executor completion requires a follow-up terminal-success swap status after Agent Wallet submission; `awaiting_mfa`, `pending`, `broadcasted`, and `approved` requests remain non-success states and cannot emit a completed execution result. Completed `swap` and ERC-20 `bridge` steps additionally require exact source-token balance reduction through bounded read-only `balanceOf`; unavailable or unchanged evidence fails closed.
- [x] Mutable token balances are never retained in the ERC-20 metadata TTL cache. Sequential pre-submit and post-submit checks read fresh Agent Wallet raw inventory or bounded RPC `balanceOf`; only concurrent identical RPC reads share an in-flight promise, preventing a pre-execution balance from blocking or falsely satisfying terminal verification.
- [x] Standalone Skill preflight, Preview, and execute force the isolated
  existing-wallet BYOK runtime environment; generic server-wallet readiness
  cannot authorize this flow. Preview remains read-only without unlock or
  consent, and one multi-step retained Preview consumes one batch consent.
- [ ] Production integration should prefer a typed MetaMask SDK/API over parsing text CLI output.

## User Intent And Replay

- [x] Real HTTP jobs require a signed preview intent token.
- [x] Execute mode requires a reviewed preview hash before scanning, quoting, creating a job, or calling Agent Wallet execution.
- [x] Execute mode rejects a bound token registry hash that differs from the signed registry metadata before scanning, quoting, creating a job, or calling Agent Wallet execution.
- [x] Executable MetaMask Agent Wallet quotes must match the requested source/destination chain, source/destination symbol, and human amount before quote IDs can enter an executable plan.
- [x] Native route executable quotes must match both the reviewed human amount and its 18-decimal raw amount before executeQuote is called.
- [x] Preview intent binds settings, reviewed preview hash, active token registry hash, and expiry.
- [x] Retained execution plans carry the exact Preview settings hash; the machine-readable reasoning gate blocks missing, malformed, or changed settings before Agent Wallet execute. The reviewed Preview is also revalidated as MetaMask-only with the MVP service fee exactly disabled.
- [x] Retained Preview settings, bundled Skill builders, standalone Skill runtime Preview arguments, local Preview sessions, policy building, and doctor live-execute readiness reject missing or invalid `sweepMode` before job creation, policy construction, or Agent Wallet execution; no retained path may fall back to a hidden `single-destination` mode.
- [x] Reviewed preview hash binds skipped-route diagnostic codes, so a policy/no-quote/risk explanation category change requires a fresh preview approval.
- [x] Skipped-route diagnostics prefer bounded machine `diagnosticCode` fields; sanitized human reason text is a legacy fallback and cannot override the machine code.
- [x] Preview intent binds user token include/ignore filters, so execute cannot swap a different filtered token set than the reviewed preview.
- [x] Preview intent creation rejects malformed preview hashes, registry hashes, and server instance ids before signing a token.
- [x] Preview intent binds the current HTTP server process instance id and is rejected after server restart or process mismatch.
- [x] Execute requires the retained reviewed plan and Preview and never obtains a replacement quote under old consent. Before the batch and immediately before each submission, it revalidates the active account, expiry, exact step balance, current risk/registry evidence, fee/slippage caps, route, chains, and lease.
- [x] Preview intent replay is rejected for new jobs.
- [x] Job idempotency key deduplicates double-click/retry behavior.
- [x] Active-job lock prevents overlapping `queued`, `running`, or `awaiting_mfa` execution flows.
- [x] Partial execution results with errors map to `failed`. Partial execution without errors remains `running` unless a persisted checkpoint proves actual Agent Wallet `AWAITING_MFA`; `PENDING`, `BROADCASTED`, and `APPROVED` remain running and are not terminal success.
- [x] Local preview-intent guarantees are scoped to the current local server secret, active registry hash, reviewed preview, submitted settings, and server process instance.

## Local API Surface

- [x] Server binds to `127.0.0.1`.
- [x] State-changing routes require either a matching `X-Sweep-Dust-Token` API bearer or the distinct scoped UI-session cookie.
- [x] Sensitive GET routes require either a matching `X-Sweep-Dust-Token` API bearer or the distinct scoped UI-session cookie.
- [x] `GET /` never discloses the API bearer; the trusted launcher uses a short-lived one-time bootstrap to mint a distinct scoped UI-session cookie.
- [x] Configured `SWEEP_DUST_API_TOKEN` values must be at least 32 characters with no whitespace; weak configured tokens block startup and doctor without exposing the value.
- [x] Protected routes reject non-local Host and Origin values.
- [x] Protected routes are rate-limited per process and client address.
- [x] JSON request bodies are capped at 64KB.
- [x] Concrete endpoint-specific sweep request schemas reject fields not allowed for that endpoint before planning, Preview/job persistence, or Agent Wallet setup; public errors expose only the unknown-field count, not attacker-controlled names or values.
- [x] Every public POST request surface rejects signer- or secret-shaped fields such as mnemonic, seed phrase, private key, password, provider, signature, calldata, and source address before pipeline, submission, retained-session, or job side effects; errors do not echo those values.
- [x] Skill consent mismatch errors expose only bounded known binding-field names; unknown nested consent fields are reported by count, and expected/received values are never returned.
- [x] Job, diagnostics, recovery, cancellation, and audit route `sweepId` params reject unsafe characters and excessive length before store lookup.
- [x] Error responses avoid raw CLI output and secret-like values.
- [ ] This is not internet-facing auth. Do not expose the local API publicly without a separate authentication and TLS design.

## Token And Route Safety

- [x] Supported user-input chain IDs are restricted to the production Sweep Dust mainnet allowlist: Ethereum `1`, Polygon `137`, BSC `56`, Avalanche `43114`, Optimism `10`, Celo `42220`, Arbitrum One `42161`, Base `8453`, and Linea `59144`.
- [x] `chains:audit` verifies the configured production mainnet supported-chain ids are present in `mm chains list --toon` EIP-155 output, reports reviewed non-MVP Agent Wallet chains as `diagnosticOnlyAgentWalletChainIds`, and fails on unknown extra EIP-155 ids via `unclassifiedAgentWalletChainIds`.
- [x] `chains:audit` separates Agent Wallet ERC-20 discovery from native-balance discovery: Avalanche and Celo remain Agent Wallet ERC-20 discovery chains, while their native balances are reported under RPC native fallback chain ids `[43114, 42220]`.
- [x] `chains:audit` Agent Wallet discovery failures return `nextAction: refresh-agent-wallet-profile` with bounded command args and exit code only, without raw stdout, stderr, wallet diagnostics, addresses, quote ids, polling ids, or secrets.
- [x] The supported-chain catalog security gate requires unique chain ids, unique normalized aliases, explicit execution-safe status, explicit Agent Wallet balance-discovery coverage metadata, and complete RPC/native token metadata before release.
- [x] Source-chain `all`/`!chainId`/`!alias` selection sugar and chain aliases only expand inside the supported chain allowlist and reject empty selections.
- [x] `.env.example` leaves source and destination unset and exposes no wallet private-key slot; Preview therefore requires an explicit user route while Agent Wallet remains the signer.
- [x] ERC-20 balances are executable only after exact identity/raw-balance checks and a valid MetaMask Agent Wallet quote. Benign adaptive provider/coverage warnings may be `AUTO_ELIGIBLE`; explicit proxy, owner-control/mint, mutable fee/blacklist, tax-above-policy, honeypot/cannot-sell, blacklist, paused/frozen, sanctions, or unsafe feed/simulation evidence is `HARD_BLOCKED`.
- [x] Unknown or curated ERC-20 dust may reach quote/simulation with only benign provider/liquidity/security coverage warnings, but proxy, owner-control/mint, mutable fee/trading or blacklist controls, tax above policy, honeypot/cannot-sell, blacklist, paused/frozen, sanctions, and unsafe feed/simulation evidence remain deny-dominant `HARD_BLOCKED`. Exact identity, RPC raw balance, quote economics, and every policy cap must still validate.
- [x] Product ERC-20 inventory is supplied by MetaMask Agent Wallet. `SWEEP_DUST_ERC20_DISCOVERY_URL` is not wired into product inventory and cannot enumerate or add assets; bounded RPC fallbacks resolve only metadata/raw balance for already discovered identities.
- [x] Doctor and public setup guidance treat remote portfolio discovery as unsupported and never require, validate for product use, or print `SWEEP_DUST_ERC20_DISCOVERY_URL`.
- [x] A fresh one-time consent covers the complete immutable Preview batch, not one asset at a time. Inventory selection remains display-bounded to 50 rows and below 32 KB; advanced Preview selected/blocked arrays remain complete through the shared 512-row inventory cap and below 400 KB. Sequential source-group execution is not presented as atomic batching.
- [x] Optional live-readonly private curation artifacts are created exclusively with owner-only mode or a verified private Windows ACL; ACL failure removes the newly created file, and public output reports only write status and candidate count without token addresses, balances, raw reasons, output path, quote IDs, calldata, or wallet secrets.
- [x] `curation:status` is read-only and reports only local artifact presence/counts, bounded review blocked-code counts, optional signature verification state, and bounded next action without token addresses, artifact paths, raw evidence, registry contents, quote IDs, calldata, key material, wallet diagnostics, or secrets; when draft entries are blocked only by metadata verification, sellability, and liquidity evidence gaps, and provider/positive evidence is absent, the next action points to explicit-consent provider evidence collection.
- [x] `curation:prepare` combines private candidate drafting and conservative evidence-template generation, can normalize already-approved local provider evidence into positive evidence, and still cannot fetch provider evidence, review evidence, promote tokens, sign registries, preview, or execute.
- [x] `curation:draft` turns private candidate artifacts into metadata-only non-executable registry drafts, rejects execution-shaped fields, and prints only aggregate counts.
- [x] `curation:evidence-template` creates conservative evidence skeletons from metadata-only drafts, rejects execution-shaped draft/safety-feed fields, and starts every token blocked until positive evidence is filled.
- [x] `curation:provider-evidence --preflight` validates draft/provider readiness without sending token addresses, fetching providers, or writing output; fetch mode requires explicit external lookup consent before sending private candidate token addresses to DexScreener, GeckoTerminal, GoPlus, or similar provider APIs, validates HTTPS provider endpoints, writes only a private local provider-evidence artifact, and prints only aggregate counts plus bounded skip-code counts.
- [x] `curation:positive-evidence` normalizes local provider evidence into bounded positive evidence only when metadata matches the draft, liquidity is positive, sellability is true, tax is within policy, every required security field has explicit positive coverage, and honeypot, blacklist, pause/freeze, proxy, owner-risk, and sanctions flags are false.
- [x] `curation:review` consumes bounded safety/sellability/liquidity evidence, can normalize already-approved local provider evidence into review evidence, rejects execution-shaped evidence fields, prints only aggregate counts, and produces only a private human-review eligibility report without promoting tokens to executable.
- [x] `curation:registry-patch --preflight` reads existing review readiness without writing a proposed registry; write mode writes only a separate proposed registry from eligible human-reviewed entries, can normalize and review already-approved local provider evidence before patching, requires explicit governance metadata, rejects execution-shaped inputs, and still requires detached signing plus fresh Preview before execute.
- [x] User `includeTokens`/`ignoreTokens` filters only narrow scanned candidates and cannot make unknown or unsafe tokens executable.
- [x] Native gas top-up value is bounded by funding-chain reserve preservation and route availability, and top-up route fees count against the per-operation fee cap. New ordinary clients do not send or display an aggregate total cap.
- [x] Native balance collection preserves `nativeGasReserveUsd` on each non-destination source chain, applies signed `nativeSweepPercent`, skips collection when destination native balance already meets `destinationNativeTargetUsd`, deducts estimated route fees from the sendable surplus before the final native bridge quote, requires the fee-adjusted quote to stabilize before execution planning, only bridges verified fee-adjusted surplus that meets `nativeMinBridgeUsd`, fits the dust and per-operation fee caps, and applies min-net after route fees.
- [x] MetaMask Agent Wallet is the only quote provider; external comparison adapters and route-quality settings are absent from the MVP, and no execution provider is enabled until an independently signed complete Agent Wallet bundle manifest is verified.
- [x] The retained machine/API compatibility Preview policy exposes the executable provider, TTL, valid-until timestamp, recipient allowlist, outflow limit, and disabled service-fee defaults; all of these fields are bound into the reviewed preview hash. The ordinary BYOK UI omits the compatibility TTL and wallet-window fields.
- [x] Preview policy scope renders selected source chains, destination, executable provider, and reviewed token safety summaries without raw token amounts; this scope is bound into the reviewed preview hash.
- [x] The retained machine-readable legacy host-intent schema binds source
  chains, destination, dust thresholds, native gas reserve, per-operation fee
  cap, slippage cap, policy scope, Preview intent, skipped diagnostic codes,
  fresh-approval triggers, and the MetaMask Agent Wallet boundary. It is a
  compatibility schema, not an active browser Extension/delegation flow.
- [x] Historical schema gate text retained for compatibility only, not as an
  active product-flow claim: The API contract exposes a MetaMask Extension Dust Sweep Intent schema that binds source chains, destination, dust thresholds, native gas reserve, per-operation fee cap, slippage cap, policy scope, Guard Mode policy, preview intent, skipped diagnostic codes, fresh-approval triggers, and the MetaMask Agent Wallet execution boundary.
- [x] Native MetaMask quote handles must echo reviewed route, slippage, expected raw output, minimum raw output, and fee USD fields, and native execute calls require reviewed preview, registry, policy expiry, chain scope, native gas reserve, cap, and slippage metadata before the host receives a quote handle for execution.
- [x] Machine-readable `hostExecutionProhibitions` in that compatibility schema forbids raw calldata, raw transaction requests, provider requests, signing methods, approval payloads, third-party router payloads, quote IDs as preview data, secret material, raw provider diagnostics, and execution-provider fallback from crossing into the local app boundary.
- [x] Historical schema gate text retained for compatibility only: Machine-readable `hostExecutionProhibitions` in the Extension intent contract forbids raw calldata, raw transaction requests, provider requests, signing methods, approval payloads, third-party router payloads, quote IDs as preview data, secret material, raw provider diagnostics, and execution-provider fallback from crossing into the local app boundary.
- [x] Preview UI explains skipped-route reasons, bounded machine-readable skipped diagnostic codes, native gas top-up purpose, and when policy or route changes require a fresh approval.
- [x] Machine-readable `/contract` schema requires bounded
  `preview.skipped[].diagnosticCode` enum values for local UI rendering.
- [x] Historical schema gate text retained for compatibility only: Machine-readable `/contract` schema requires bounded `preview.skipped[].diagnosticCode` enum values for MetaMask Extension/native UI handoff.
- [x] Slippage is a signed request setting capped at `10` percent and defaults to `0.5` percent; a higher maximum is used only when explicitly selected and is passed only to MetaMask Agent Wallet swap, gas top-up, and native bridge quotes.
- [x] Preview has no external quote comparison network surface. Missing MetaMask liquidity remains a bounded blocked diagnostic and cannot create an executable fallback.
- [x] A future external execution design remains fail-closed until a reviewed MetaMask-native host can bind route, recipient, fees, caps, slippage, preview, registry, and consent without accepting raw calldata.
- [x] HTTP/UI sweep settings enforce hard USD ceilings before preview, job creation, or execute: minimum dust at 100 USD, maximum dust per token at 1,000 USD, native minimum bridge and destination native target at 100 USD, and per-operation fee plus native gas reserve at 25 USD. New ordinary clients do not send or display an aggregate total cap.
- [x] Native-paid Agent Wallet 8.0.0 quotes require a conservative `networkFee.usd` estimate derived from current source-chain native balance valuation before becoming executable; missing price evidence blocks the route, Preview includes that estimate in `estimatedFeesUsd`, and execute recomputes it against the reviewed per-operation fee cap before every submission.
- [x] Ordinary CLI, HTTP, and UI flows default to profitability-first (`allowUneconomicSwaps=false`) so strictly positive net USD is required while quote, positive gross output, risk, slippage, per-operation fee cap, native reserve/outflow, route, and fresh-balance guards still pass. Explicit `allowUneconomicSwaps=true` opts into zero-net cleanup admission, and either value is Preview/consent/execute bound.
- [x] Destination symbols must match the selected destination chain native token before preview, job creation, or execute; supported native symbols include ETH, POL, BNB, AVAX, and CELO.
- [x] Preview responses bind selected dust value, maximum total outflow, per-operation fee cap, aggregate Agent Wallet route fees, disabled zero Sweep Dust service fee, slippage, native gas reserve, native minimum bridge, destination native target, and native sweep percent. The ordinary UI explicitly shows maximum total outflow and `Sweep Dust service fee: Disabled (0 bps; 0 USD cap)`; any fee-policy drift is labeled unsafe. When every executable 8.0.0 step has complete gas economics, the main UI separates MetaMask service fees from remaining gas/network/route/bridge fees; incomplete evidence falls back to an honest aggregate-only total. The fixed execution provider remains hidden from the ordinary flow.
- [x] The ordinary flow binds the single visible maximum slippage into Preview/consent, starts Agent Wallet quoting at `min(0.5%, maximum)`, and permits at most one retry at that maximum; explicit advanced callers may request another first attempt that does not exceed the reviewed maximum.
- [x] Insufficient native gas quote failures for curated executable dust trigger a bounded native gas top-up quote and one dust quote retry before the token is skipped.
- [x] Native gas top-up funding selection accounts for cumulative accepted top-up value plus quoted route fees before accepting a funding chain, falls back or skips instead of draining the funding chain below its native reserve, and does not collect native surplus from chains already funding gas top-ups in the same plan.
- [x] Native gas top-up funding can use already accepted destination-native inflow from earlier executable dust steps in the same reviewed preview, while still preserving source/funding reserves, quoted route fees, per-operation fee cap, and step order.
- [x] After a native gas top-up quote completes, executor polls the target-chain native reserve before submitting the dependent dust quote, records source chain, target chain, attempt count, and delay in sanitized audit metadata, and pauses only after the bounded wait is exhausted.
- [x] Source-native consolidation is selected only when at least two reviewed direct cross-chain token routes share a source chain, local token-to-native swaps plus one native bridge have a strictly lower combined estimated fee, and their expected and minimum destination output are no worse than the direct quotes. Every operation remains under the reviewed per-operation fee cap, the shared bridge sell amount equals the sum of reviewed local minimum outputs, and an incomplete group is removed fail-closed.
- [x] After the final source-native consolidation swap reaches terminal success, executor waits for the reviewed native raw amount before submitting the shared bridge. Missing balance evidence or a bounded readiness timeout pauses with `native_consolidation_not_ready`; it cannot submit the bridge early or recover by changing the reviewed route.
- [x] Failed jobs with `native_gas_top_up_not_ready` tell the operator to inspect audit, wait for target-chain native gas, rerun Preview, and start a new job instead of recovering through MFA.
- [x] Public synchronous execute summaries may expose only whitelisted recovery guidance for `native_gas_top_up_not_ready` and still omit raw execution errors.
- [x] Quote-only external diagnostics may be shown for `no_quote` skips, but they are never converted into executable steps or raw calldata.
- [x] The shipped token registry includes curated Linea LINEA, Arbitrum ARB, Arbitrum USDC, Arbitrum USDT, and Circle canonical USDC entries on Base, OP Mainnet, and Polygon PoS.
- [x] Token registry rejects unsupported chain IDs and duplicate chain/token entries.
- [x] Token registry supports curated `riskLevel`, `riskReasons`, `executableByDefault`, and bounded `governance` metadata and rejects invalid governance metadata or non-safe tokens marked executable by default.
- [x] `release:check` fails when any shipped token registry entry lacks explicit curation metadata, including disabled metadata-only entries.
- [x] Optional detached Ed25519 registry signatures fail closed when a public key is configured.
- [x] Detached registry signatures declare registry SHA-256 and byte length; mismatches fail closed before runtime accepts a registry.
- [x] The installable Skill ships its Ed25519 public verification key and pins registry, detached-signature, and public-key paths to packaged files; ambient environment overrides cannot replace this trust root, and no private signing key is shipped.
- [x] Bundle verification cryptographically verifies the exact bundled registry bytes against the detached signature and shipped public key.
- [x] Signed token registry enforcement is mandatory for real execute paths. `SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE=false` can affect local preflight diagnostics only.
- [x] CLI/HTTP preflight and real execute paths require every executable token registry entry to use explicit governed metadata: `riskLevel: "safe"`, non-empty `riskReasons`, `executableByDefault: true`, `governance.reviewedAt`, `governance.reviewer`, non-empty `governance.evidence`, and `governance.rollbackTrigger`.
- [x] Registry update signing is scriptable through `npm run registry:sign` and signs exact registry JSON bytes without printing the private key.
- [x] Registry update verification is scriptable through `npm run registry:verify` and fails closed unless a public key verifies the detached signature over exact registry JSON bytes.
- [x] Registry updates require `docs/token-registry-governance.md` curation criteria, changelog entry, rollback trigger, and signed registry verification before release.
- [x] `release:check` fails when detached registry signature metadata does not match the current shipped registry SHA-256 and byte length, even before optional public-key verification.
- [x] The standalone Skill exposes 8 public commands/aliases (`preflight`, `--preflight` alias, `inventory`, `preview`, `refine`, `consent`, `execute`, and `status`); every command validates an exact argument shape before Preview/job storage or Agent Wallet setup, direct address-based selection and raw/storage/operator flags fail closed without echoing unknown input, and the external quote-comparison source module, adapters, and default endpoints are absent from its bundle. The launcher initializes only its zero-config `<state-root>/runtime.env` encryption key before command parsing (never reading CWD `.env` or storing `MM_PASSWORD` on disk).
- [x] Standalone Skill execute supports unified Guard Mode (`server-wallet` + `guard`) and Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`) with hidden terminal password entry on `stderr` (never in chat, never on disk). Unencrypted BYOK and `beast` mode remain blocked. A separate explicit `consent` command issues one random five-minute proof, stores only its keyed hash in encrypted state, binds it to one exact Preview, rejects reissue/cross-Preview use/expiry, and consumes it with accepted submission.
- [x] The Skill-only package contains exactly 11 reviewed files, has no install hooks/server/UI/dependencies/external executor code, and is enforced by release and security gates plus manifest/hash/signature verification (including pinned Ed25519 token-registry public key SHA-256).
- [x] Encrypted standalone Preview sessions bind the exact runtime SHA-256, cannot be overwritten under the same token, are atomically consumed once, and are invalidated by Skill update or rollback before execute.
- [x] Large-wallet Skill Preview keeps ordinary `summary` aggregate-only and caps Advanced/operator selected and blocked asset samples with omitted counts; token addresses, quote IDs, calldata, raw diagnostics, preview hashes, token registry hashes, and Preview session tokens stay out of summary, consent, and capped asset rows.
- [x] Standalone preflight checks Node.js, runtime binding, signed governed registry, Agent Wallet readiness, and quote-handle execute capability without scanning balances or requesting quotes.
- [x] Agent Wallet controlled execution requires exact `@metamask/agent-wallet` `8.0.0` (`6.0.0` and `6.1.3` remain read-only compatible) and a typed capability snapshot. Quote-id execute, polling-id watch, quote-id status, strategy, all-quotes, and transfer-gas-token machine-readable help contracts are mandatory; local multi-quote batch and integrator service fee remain disabled unless a public supported contract is probed.
- [x] Doctor checks `mm --version` before the separate `mm auth status --toon`, `mm init show --toon`, and active-EVM-wallet probes; unreviewed CLI versions block readiness with bounded `install_reviewed_agent_wallet_cli` recovery and no raw version diagnostics.
- [x] Explicit Agent Wallet quote strategy is an ordered, bounded Preview/consent/plan/execute binding. Duplicate or unknown criteria, unsupported capability, and strategy drift fail before quote or execute.
- [x] Executable Agent Wallet quotes require structured `--all-quotes --json`: the recommended quote must equal candidate zero, candidate handles must be unique, the selected candidate must match route/amount/slippage/asset identity, malformed non-selected candidates cannot invalidate an otherwise safe selected route, and bounded candidate-set/selected-route hashes are included in Preview and retained-plan binding without exposing quote handles.
- [x] Although the Agent Wallet CLI accepts quote tokens by symbol, the internal quote request carries exact CAIP-19 source/destination asset ids and the structured response must echo them for every executable candidate; missing identity and same-symbol/different-contract responses fail before Preview and cannot reach `executeQuote`.
- [x] Before execute, the deterministic gate rebuilds the public Preview from the retained plan and requires exact equality except for read-only scan coverage. Valid-shaped route, strategy, gasless fee-token, fee, output, group, or token-permission drift returns `execution_plan_preview_mismatch` and makes zero Agent Wallet execute calls.
- [x] Selected Agent Wallet gas-payment economics are parsed fail-closed. Gasless source splitting, 7702/included flags, source-asset identity, separate service/relay fee-token chain/symbol/raw/human/USD values, opaque asset hashes, and breakdown consistency are bound into Preview and deterministic execution validation. Execute reprices source-token fee amounts from the fresh raw balance and current USD valuation with upward rounding; identity/price uncertainty or per-operation fee-cap drift returns a bounded reason and makes zero `executeQuote` calls.
- [x] Gas-included Agent Wallet 8.0.0 source-token service and relay fees bind raw amounts and opaque asset identities into Preview; execute reprices them from the fresh raw balance and current USD valuation with upward rounding, and identity, price, or per-operation fee-cap drift makes zero `executeQuote` calls.
- [x] Standalone state initialization rejects symlinked/junction state roots, atomically publishes one flushed runtime key across concurrent starts, keeps malformed keys fail-closed, and automatically restricts state ACLs/modes to the local user plus required OS administrators.
- [x] Production native RPC fallback is limited to Avalanche and Celo; networks covered by Agent Wallet do not repeat native wallet-address reads through public RPC.
- [x] Clean copied-Skill smoke uses a temporary fake Agent Wallet only and proves read-only capability probing, encrypted Preview persistence, local consent, tampered-session rejection, and the current bundle-authenticity fail-closed execute boundary with zero mocked execute calls, without network or real wallet access.
- [x] All real execute entrypoints use one SQLite transaction to reserve idempotency key, Preview intent hash, required token-registry hash, route/provider scope, and the single active execution slot; unique indexes and focused two-connection tests fail closed before a second Agent Wallet execute call. Startup validates actual index definitions, reserved route bindings are immutable, pending account binding is one-time, and conflicting legacy rows/indexes fail closed with bounded aggregate diagnostics.
- [x] Standalone Preview serializes MetaMask quotes under a bounded 10-300 second budget, preserves completed quotes, and reports remaining candidates as blocked rather than omitting them.
- [x] Registry API exposes hash, count, source category, verification status, and key fingerprint without local filesystem or signature paths.
- [x] Registry API exposes aggregate risk counts and redacted token rows with non-reversible fingerprints and bounded governance/risk counts, without token addresses, raw reasons/evidence, private keys, raw signatures, or wallet execution identifiers.
- [x] Optional local token safety evidence and the pinned official GoPlus endpoint can downgrade curated-safe tokens to non-executable risk levels; arbitrary remote safety-feed URLs are rejected by native production transport and cannot become trust roots.
- [x] Token safety feed simulation verdicts can downgrade curated tokens for malicious-transfer, approval-expanding, honeypot, fee-on-transfer, blacklist, privileged-owner, paused, frozen, proxy-upgrade-risk, rebasing balance behavior, mutable token supply, owner-mint, mutable fee/trading controls, tax, and sellability behavior before quote creation.
- [x] Token simulation trace feeds accept only bounded transfer/approval/sell/state result fields, including drain-on-transfer, transfer/approval/sell native-balance drain, transfer-triggered external calls, unexpected external call targets, transfer/sell supply mutation, unexpected recipient/spender, unchanged transfer recipient balance, transfer sender/recipient blacklisting, approval/sell blacklist side effects, transfer/sell max-amount limits, sender/recipient loss bps, approval-triggered external calls, approval balance mutation, allowance mismatch, nonzero allowance reset requirements, permit-only approval requirements, unlimited approval, non-revocable approval, buy-succeeds-sell-fails honeypot, no sell output, unchanged sell output balance, unexpected sell output token, unexpected sell output recipient, sell input drain beyond requested amount, whitelist-only sell, blocked DEX router/pair/aggregator route, unavailable sell liquidity, sell shortfall/tax, blacklist, paused/frozen, trading-disabled, transfer-restricted, sanctions-risk, rebasing balance behavior, mutable token supply, mutable fee controls, mutable trading rules, proxy, hidden owner, owner-mint, and privileged owner signals; reject calldata/provider payload fields; and convert simulator evidence into non-executable risk downgrades before quote creation.
- [x] Native production risk-provider calls are pinned to compiled official origins; custom origins are injected-test-only, never receive the production GoPlus bearer, and arbitrary remote safety-feed URLs are rejected.
- [x] Exact Agent Wallet swap execution is fail-closed until a complete independently signed CLI bundle manifest is available; read-only capability inspection remains credential-free.
- [x] Unsafe simulation verdicts take precedence over contradictory safe feed labels and cannot be overridden into executable routes.
- [x] Safety feed and simulation feed explicit reason text rejects credential-shaped or execution-id-shaped diagnostics before those reasons can reach preview, audit, or UI surfaces.
- [x] Test-injected custom safety transports remain bounded and fail-closed for non-2xx responses, timeouts, malformed JSON, and invalid entries; they never receive production bearer credentials.
- [x] Duplicate chain/token safety verdicts cannot erase a block: runtime merging keeps the strictest verdict and curation artifacts reject duplicate identities.
- [x] Optional local evidence hashes verify exact bytes but do not establish remote authority or permit an arbitrary native-fetch origin.
- [x] Optional GoPlus token security checks hard-block honeypot/cannot-sell, blacklist, proxy, owner-control, owner-mint, mutable fee/blacklist, tax-above-policy, paused/frozen, and sanctions signals. Benign missing/omitted coverage may remain warning-tier `AUTO_ELIGIBLE` but cannot bypass quote/simulation or execute gates.
- [x] Scanner parsing preserves quoted, `$`-prefixed, spaced, and Unicode symbols without using symbols for identity, and retains raw-positive ERC-20/native balances even when their display amount rounds to zero.
- [x] Scanner and Preview enforce the same bounded inventory cap of 512 rows; Skill output may display only 50 while retaining every selected row in encrypted session state.
- [x] Adaptive admission and quote scheduling use deterministic read-only concurrency with default/cap `4`; this changes latency, not provider authority or request scope.
- [x] A failed direct token route still receives its own source-native fallback when a sibling direct route succeeds. Step-local balance/risk/fee drift fails only its source group; registry, account, policy, and plan-integrity drift abort globally.
- [x] GoPlus token security cannot override safety-feed, policy, quote, or execution guards, and fails closed on missing API tokens, unsafe base URLs, non-2xx responses, malformed whole-response data, or timeouts.
- [x] Automatic adaptive admission provider fetches retry once only for transient network failures, timeouts, HTTP 408, HTTP 429, and 5xx responses; malformed JSON and non-transient provider failures still fail closed.
- [x] Local, built-in Honeypot.is, or HTTPS adaptive admission security evidence is used only when GoPlus omits a candidate or the GoPlus provider response is unavailable, rejects execution-shaped fields, sends only chain id and token address with explicit external lookup consent, and cannot override unsafe GoPlus, safety-feed, policy, quote, or execution guards. The built-in simulation is enabled by default once that consent exists and can be explicitly disabled by an operator.
- [x] Built-in Honeypot.is fallback can block a known honeypot but cannot make a token executable: it lacks affirmative owner-control, mint, and mutable-fee coverage, so a safe-looking fallback remains suspicious until complete evidence is available.
- [x] Adaptive admission external lookup consent can also enable token-address-only GeckoTerminal decimals lookup for ERC-20 metadata resolution; it must not send wallet addresses, balances, calldata, quote ids, polling ids, or execution payloads.
- [x] Extra per-chain read-only ERC-20 metadata RPC fallbacks must use HTTPS URLs without credentials, query, or fragment, remain limited to read-only decimals and `balanceOf` calls, and disable contract-controlled CCIP Read/offchain HTTP resolution.
- [x] External quote and execution adapters are removed from the MVP; no third-party route data reaches the Agent Wallet executor.
- [x] `docs/external-provider-execution-validation.md` is a future-design reference and does not enable external execution.
- [x] Executor preflight validates every executable step as MetaMask Agent Wallet `quoteId`-only, refreshes native balances used by gas top-ups or native bridges, requires those routes to preserve the reviewed sell amount, estimated fee, and native reserve, and rejects raw `target`/`data`/`calldata`/`selector`/`spender`/`recipient`/`transactionRequest`/`providerRequest` fields, expired quotes, unsafe or duplicate quote IDs, non-Agent-Wallet providers, mismatched chain/token/amount fields, invalid native route shape, gas top-ups whose target is not a selected source chain, native surplus bridges whose destination is not the final policy chain, and recomputed per-operation fee cap violations before calling `executeQuote`.
- [x] Fresh token revalidation requires a present bigint raw balance and integer decimals in `0..36`; missing runtime fields cannot pass JavaScript comparisons as an implicit valid balance.
- [x] Inventory-only scans may defer missing ERC-20 `balanceOf` evidence for speed, but mark the row non-executable as `deferredUntilQuote`; explicit quote Preview and execute re-read and require raw balance evidence before a quote can enter the reviewed plan.
- [x] Safe-only quote Preview skips raw RPC reads only for unknown tokens that remain non-executable; curated tokens, positively admitted include-unknown tokens, and execute revalidation still require fresh raw balances.
- [x] Swap status and transaction-hash parsers accept only same-line horizontal whitespace; split-line `status` or hash values cannot be reinterpreted as terminal success or transaction evidence.
- [x] Expired source-native consolidation swap handles refresh only as the same-chain token-to-source-native route, with unchanged sell amount, non-worse minimum output, and reviewed fee cap. Refresh cannot silently replace the approved consolidation leg with a direct cross-chain route.
- [x] CLI/HTTP preflight and execution do not accept external provider selection or configuration; stale legacy values are ignored or rejected before Preview.
- [ ] Registry signatures prove origin/integrity for a configured key and curated risk metadata; they do not independently prove token safety.
- [ ] Simulation verdicts are accepted only as bounded safety-feed or trace-result inputs; an in-process EVM trace simulator is still out of scope for this local reference build.

## State, Recovery, And Observability

- [x] Quote, dry-run, and local inspection can use atomic local state snapshots.
- [x] Real execute preflight and HTTP/CLI execute paths require `SWEEP_DUST_STORAGE_KIND=sqlite`.
- [x] Real execute preflight and HTTP/CLI execute paths require `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY` so SQLite job/audit payloads are encrypted before live swaps.
- [x] Unsupported `SWEEP_DUST_STORAGE_KIND` values block persistent store creation, doctor, and preflight instead of silently falling back to local state.
- [x] Transactional SQLite storage is available with `SWEEP_DUST_STORAGE_KIND=sqlite` and persists jobs/audit events in one local `.sqlite` database.
- [x] Legacy JSONL storage is available only with `SWEEP_DUST_STORAGE_KIND=jsonl`.
- [x] Atomic state mutations use a transient `.lock` advisory lock around read-modify-write updates.
- [x] Doctor warns when the atomic state `.lock` file is present and reports the lock path without reading lock contents.
- [x] Atomic state writes preserve the previous valid snapshot as `.bak`.
- [x] Corrupted, oversized, or invalid active atomic state is preserved in place and fails closed; stale backups are never adopted silently, and verified backup restoration is an explicit operator action.
- [x] SQLite backup publication and `storage:restore-drill` re-verify the published file; the drill fsyncs a new dedicated target, never overwrites or activates it, and wrong-key, corrupt, linked-source, or existing-target cases fail before live state changes.
- [x] Successful encrypted SQLite backup publication writes a private authenticated receipt bound to the exact published digest. Operational metrics derive only bounded status and age from that receipt; deleted, changed, unauthenticated, or future-dated evidence never reports `pass`, and no path, filename, or digest is public.
- [x] Atomic state snapshots and valid `.bak` backups can be encrypted at rest with `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY` using AES-256-GCM.
- [x] Encrypted atomic state fails closed without the configured key or with the wrong key instead of silently falling back to empty state.
- [x] SQLite job/audit JSON payload columns are encrypted at rest with `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY` and fail closed without the configured key.
- [x] SQLite audit rows use keyed bindings and per-sweep append-only heads; changed rows, missing middle rows, changed heads, and deleted tails fail closed.
- [x] Legacy JSONL job/audit payload lines are encrypted at rest with `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY` and fail closed without the configured key.
- [x] JSONL hardening inspects every non-empty line and treats mixed encrypted/plaintext artifacts as plaintext.
- [x] Doctor storage hardening reports active atomic state encryption state, atomic backup encryption state, corrupt artifact count, SQLite WAL/SHM/rollback/master-journal/sidecar lock/index/corrupt metadata presence or counts, and legacy JSONL artifact states without returning file contents.
- [x] `storage:migrate` dry-runs by default, encrypts readable plaintext active atomic state, atomic backups, and legacy JSONL job/audit lines in place, requires `--checkpoint-sqlite` before requesting `PRAGMA wal_checkpoint(TRUNCATE)` for SQLite WAL/SHM metadata, and blocks rollback/master-journal, SQLite sidecar lock/index metadata, and corrupt SQLite artifacts for manual review without reading or deleting it.
- [x] SQLite schema version is explicit. Startup creates a new current-version database but never silently upgrades an existing legacy schema; `storage:schema-migrate` requires a new verified pre-migration backup, rechecks it before an exclusive transactional upgrade, rolls the live schema back on failure, and retains the verified recovery snapshot.
- [x] `storage:prune` is dry-run first; apply requires a newly published and verified backup, selects only bounded old terminal jobs without any lease row, retains newest terminal jobs, atomically installs keyed replay tombstones before deletion, and never deletes active jobs, leased jobs, or tombstones.
- [x] `--help`/`-h` takes precedence before execute, wallet selection, storage apply/backup/verification, external provider lookup, or signing-key access in the corresponding operator entrypoints.
- [x] Execute preflight and real execute block on readable plaintext active atomic state, atomic backups, or legacy JSONL artifacts, unreadable storage artifacts, persistent atomic locks, corrupt atomic artifacts, SQLite rollback/master-journal metadata, orphaned SQLite WAL/SHM metadata without the configured database file, SQLite sidecar lock/index metadata, and corrupt SQLite storage artifacts; SQLite WAL/SHM metadata beside an existing database remains diagnostic/checkpoint-only.
- [x] Doctor live-execute readiness includes storage-hardening blockers as safe messages, so configured consent/caps cannot appear ready while plaintext, unreadable, lock, or corrupt storage artifacts remain.
- [x] Doctor verifies the configured SQLite directory with a read-only ACL/mode probe; untrusted or unverifiable private permissions block doctor, preflight, and execute readiness with one bounded recovery category and no path, owner, SID, or operating-system diagnostic leakage.
- [x] `storage:migrate -- --harden-private-acl` is dry-run by default; only the explicit `--apply` form restricts and re-verifies the owned dedicated storage root and exact private artifacts. It never recursively changes unrelated siblings. Failure remains bounded and state files are not deleted, moved, or rewritten by ACL recovery.
- [x] Doctor, CLI preflight, and HTTP preflight block weak local state encryption keys and do not return the key value.
- [x] MetaMask Agent Wallet child processes receive forced `MM_TELEMETRY_DISABLED=1` but do not receive any `SWEEP_DUST_*`, `RELAY_*`, `LIFI_*`, `SOCKET_*`, `*_RPC_URL`, generic `*_API_KEY`, `*_TOKEN`, `*_SECRET`, or private-key/seed-phrase-like variables.
- [x] CLI preflight, HTTP Agent Wallet status, live-readonly reports, and live-execute reports validate the selected wallet internally but expose only readiness/connection state or alignment booleans, never its full or shortened address.
- [x] Recovery watches persisted MetaMask polling IDs and checks persisted quote IDs only.
- [x] Recovery does not create new quotes or execute quotes.
- [x] New recovery checkpoints bind step type and exact source-token before/sell amounts append-only. Terminal recovery for `swap`/ERC-20 `bridge` verifies this binding through bounded read-only `balanceOf` before crediting completion; failures expose only counts, chain IDs, and bounded reason codes.
- [x] Stale local cancellation does not claim to cancel external MetaMask requests.
- [x] Stale local cancellation is a store-level compare-and-set: status/update time must still match and quote IDs, polling IDs, transaction hashes, and execution attempts must still be empty atomically; a concurrent submission checkpoint blocks cancellation.
- [x] Metrics endpoint is aggregate-only.
- [x] Metrics excludes wallet addresses, job IDs, idempotency keys, preview hashes, quote IDs, polling IDs, transaction hashes, raw errors, raw CLI output, and provider API keys.
- [x] Operations snapshot exposes active-job booleans/counts only and excludes wallet addresses, job IDs, idempotency keys, preview hashes, registry hashes, quote IDs, polling IDs, transaction hashes, raw errors, raw CLI output, and provider API keys.
- [x] Job read and diagnostics endpoints expose compact recovery state and wallet execution identifier counts/booleans instead of wallet address, route settings, registry hash, raw quote IDs, polling IDs, transaction hashes, or error arrays.
- [x] Stale MFA and broadcast/pending request diagnostics provide bounded recovery guidance without exposing raw wallet execution identifiers or creating new execution authority.
- [x] A persisted active job without a worker in the current backend process is identified immediately through the safe `taskActiveHere: false` diagnostic and is routed to status-only recovery or explicit safe cancellation; it is never automatically resubmitted after restart.
- [x] Audit endpoint returns a bounded sanitized public view and redacts quote IDs, polling IDs, transaction hashes, raw output, API keys, tokens, mnemonics, passwords, private keys, public key material, and credential-shaped nested metadata.
- [x] Browser Preview UI hides executable quote IDs and displays only provider/mode/count-style context.
- [x] CLI and HTTP error redaction catches credential-shaped API keys, webhook secrets, JWTs, and 32-byte hex key material even without obvious secret words.
- [x] Atomic local state is not accepted for real execution; use SQLite for local transactional persistence.
- [ ] SQLite indexes/WAL/SHM/rollback/master-journal metadata, `.lock` files, corrupt artifacts, and authorized job/diagnostic endpoint responses are not fully encrypted by this app.
- [ ] A local attacker who can delete the entire SQLite database and its initialization marker can simulate a first run; an external durable audit anchor is not part of this standalone Skill.

## UI And Onboarding

- [x] UI blocks Preview when Agent Wallet status is unavailable or not ready.
- [x] UI blocks job creation when preflight fails.
- [x] UI status exposes BYOK mode, shortened active-address fingerprint,
  mnemonic-encryption boolean, runtime-unlock boolean, readiness, and blockers;
  server-wallet and expected-address mismatch keep execute disabled.
- [x] Ordinary UI Preview exposes only a shortened source fingerprint or
  `unavailable`, removes registry/signature/internal hash fields, and requests
  one single-use immutable application-batch confirmation without Guard TTL,
  wallet-window, or separate MetaMask-confirmation copy. Summary-only output
  remains unchanged and exposes neither an address nor a fingerprint/hash.
- [x] UI invalidates preview when form settings change.
- [x] `setup:windows` creates local bootstrap files/directories without overwriting `.env`, logging in, quoting, executing, or printing secrets.
- [x] `setup:windows` generates a stable local preview-intent secret only on first `.env` creation and does not print the secret value.
- [x] Doctor script reports setup blockers without leaking secret env values.
- [x] `e2e:local` verifies safe onboarding, fake-ready preflight, demo dry-run, curated-token matrix scenarios across configured MetaMask-supported EVM chains, native gas top-up cap and cumulative funding reserve scenarios, native dust bridge planning, SQLite persistence reload, and unsafe CLI flag rejection without submitting swaps.
- [x] `e2e:live-readonly` scans all configured MetaMask-supported EVM chains in inventory-only mode by default, requests quotes only for explicit source/destination routes, and returns sanitized summaries without quote IDs or raw output.
- [x] `e2e:live-execute` exists as an explicitly gated operator harness and is not part of the safe automated test batch.
- [x] `release:manifest` lists release file hashes while excluding local secrets, Agent Wallet homes, runtime state, state locks/backups, dependency folders, compiled tests, screenshots, and internal planning notes.
- [x] `vitest` is configured to run only source tests under `tests/**/*.test.ts`, so stale compiled test output under `dist/` cannot change test results.
- [x] `security:audit-local` checks required scripts/docs, release manifest forbidden paths, public release text credential patterns, source interpolation of Agent Wallet quote/polling IDs into text, and package scripts that would embed real swap consent.
- [x] `release:check` includes the local security audit result as a failing gate if security-audit-local fails, requires compiled runtime entrypoints under `dist/src`, fails when `dist/src` is older than `src/**/*.ts`, blocks release when shipped token registry entries lack curation metadata, and stays red without fresh source-bound terminal canary artifacts for both required modes. `release:check:structural` is the non-wallet CI variant and cannot satisfy the production canary gate.
- [x] `release:bundle` requires compiled runtime output at `dist/src/server.js`, copies only safe release manifest files into `.release/`, and includes a package-local `release-manifest.json`.
- [x] `skill:package` rejects missing or stale compiled runtime instead of packaging source changes made after the last build.
- [x] `release:sign-bundle` signs exact verified `release-manifest.json` bytes with Ed25519 into a deterministic detached artifact outside the bundle; `release:verify-signature` rechecks bundle integrity and rejects wrong keys, changed manifests, malformed artifacts, and in-bundle signature paths.
- [x] `release:verify-bundle` checks a package-local manifest against packaged byte lengths and SHA-256 hashes and fails on forbidden extra files, manifest-listed forbidden files, or credential-like public release text.
- [x] `release:verify-bundle` checks compiled runtime relative imports, re-exports, and dynamic imports resolve to files packaged inside the bundle.
- [x] `release:verify-bundle` compares the packaged standalone runtime byte-for-byte with the reviewed local runtime artifact; mutable marker deny-lists are not treated as runtime provenance.
- [x] SQLite audit integrity includes an authenticated global event-count/last-event anchor updated transactionally, so deleting all event and per-sweep head rows is detected.
- [x] JSON Agent Wallet balance responses with `ok: false` fail closed even when they include syntactically valid balance-shaped rows.
- [x] Native Agent Wallet typed destination/minimum raw amounts must exactly match bounded raw quote economics before a gas top-up or dust route enters the plan.
- [x] Positive curation evidence rejects duplicate chain/token identities before mapping, and public audit metadata structurally redacts `agentWalletQuoteIds`.
- [x] Product direction is documented as a MetaMask-native Dust Sweep Intent reference implementation, not a standalone replacement wallet or external custody bot.
- [x] The minimum dust threshold is part of UI/API/CLI settings, signed preview intent settings, policy candidate filtering, and quote suppression for below-threshold executable tokens.
- [x] Any retained compatibility policy TTL and valid-until timestamp remains
  bound into the reviewed Preview; it does not count as BYOK Guard Mode evidence.
- [ ] Configure the isolated live BYOK profile, verify its active address, run a
  fresh read-only inventory and Preview, then perform a minimal terminal canary
  only after separate exact consent. Local tests and read-only output do not
  satisfy this gate.
- [ ] Production UI should use MetaMask-native surfaces instead of a standalone local web MVP.

## Current Red Lines

- Do not execute real swaps in automated tests.
- Do not treat read-only Preview or `--summary-only` evidence as execute consent or terminal canary success.
- Do not run `e2e:live-execute` unless the current shell explicitly sets every required `SWEEP_DUST_LIVE_EXECUTE_*` guard, including the expected wallet, reviewed Preview and registry hashes, consent, route, and bounded caps.
- Controlled live execute matrix checks storage-hardening blockers directly before reading the Agent Wallet address, quoting, or executing; it does not rely only on doctor, CLI preflight, or HTTP preflight.
- Controlled live execute fails closed before quoting or executing when the active Agent Wallet address is unavailable or does not exactly match `SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET`; an optional test private key is never used for signing, readiness, or execution.
- Every Agent Wallet quote submission re-reads the active wallet address; an unavailable or changed address stops that and all remaining submissions before `executeQuote`.
- Raw wallet private keys, mnemonics, recovery phrases, and seed phrases are rejected from workspace dotenv and are never accepted by Doctor, live-readonly, Skill, HTTP, or UI flows.
- Do not add external execution until a separate reviewed security design and MetaMask-native binding boundary exist.
- Do not restore browser-wallet, external-EOA scanner, EIP-7702/ERC-7710
  delegation, or Extension signing as an active product path without a new ADR
  and security review; ADR 0008 is historical and superseded by ADR 0010.
- [ ] Remove the remaining 571-line
  `metamaskExtensionDustSweepIntent` compatibility schema and its
  release/security gates only after fresh explicit approval for that breaking
  public API deletion. Runtime browser-wallet/delegation branches and endpoints
  are already removed; the residual schema means cleanup is not fully complete.
- Do not treat Agent Wallet CLI text parsing as a permanent production contract.
- Do not expose the local HTTP API beyond localhost.
- Do not skip Preview and preflight before a real job.
- Do not add tokens to the registry without a curation process and a signed registry update.
- Do not add executable tokens without updating `docs/token-registry-governance.md` changelog and rollback criteria.
