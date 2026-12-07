# API Contract

The Sweep Dust API is a local JSON HTTP API for previewing ERC-20 and native dust sweeps and retaining the execute-job contract. In the current build every real execute entrypoint fails closed before Agent Wallet spawn until an independently signed complete Agent Wallet bundle manifest is verified.

## Common Semantics

- JSON responses use `content-type: application/json; charset=utf-8` unless serving the UI.
- The local UI binds only to `127.0.0.1` and uses an OS-assigned random port by
  default. After binding, it opens the exact local URL in the system browser.
  Set `SWEEP_DUST_PORT` to a validated `1..65535` port only for an operator/API
  script that needs a stable endpoint; `SWEEP_DUST_OPEN_BROWSER=false` disables
  automatic opening. Neither setting enables direct wallet execution.
- Sweep setting fields accept unsigned decimal strings for USD values, capped at 128 characters.
- Preview requests accept either `intent` (up to 500 characters across 12+ languages) as a one-phrase ordinary flow or explicit settings. The server normalizes `intent` into concrete reviewed settings before scan, quote, Preview hashing, consent, or execute. Ambiguous phrases such as native-token-only destinations without a chain are rejected instead of using a hidden route default.
- `sweepMode` is an explicit intent field. `single-destination` keeps the explicit destination flow. `per-chain-native` keeps assets on selected source chains and targets each source chain native token; it must not use a hidden destination default.
- `sourceChainIds` is required and must be a non-empty array/string of supported chain ids or aliases. Use explicit `"all"` only when the user asked to scan every supported production chain; the server never expands an omitted source scope. Supported user-input chain ids come from the production Sweep Dust mainnet allowlist: Ethereum `1`, Polygon `137`, BSC `56`, Avalanche `43114`, Optimism `10`, Celo `42220`, Arbitrum One `42161`, Base `8453`, and Linea `59144`. Safe aliases include names such as `ethereum`, `polygon`, `bsc`, `avalanche`, `optimism`, `celo`, `arbitrum`, `base`, `linea`, and mainnet variants; aliases are case-insensitive and may use spaces, underscores, or hyphens between words.
- `destinationChainId` and `destinationToken` (`"native"` or curated ERC-20 address/symbol on `destinationChainId`) must be explicit for `single-destination` sweeps and have no hidden route default. Unsupported source or destination chains are rejected before scan, quote, job creation, or execution.
- The bundled UI supports a one-phrase `Sweep intent` field (up to 500 characters) for Preview. When that field is empty, the UI starts with no source chains selected and requires an explicit source scope plus sweep mode before submitting Preview or Sweep requests. `single-destination` additionally requires one explicit destination chain via UI selection, `--destination-chain`, a single-value `--destination-chains`, or `SWEEP_DUST_DESTINATION_CHAIN`. `per-chain-native` forbids destination fields and targets each selected source chain native token. Only setup preflight can run without source/route settings.
- Ordinary CLI, HTTP, and bundled-UI requests default to profitability-first (`allowUneconomicSwaps: false` and `minNetProfitUsd: "0"`), requiring strictly positive net USD unless the user explicitly opts into `allowUneconomicSwaps: true` (cleanup mode). Cleanup mode admits a route with positive gross output even when its estimated fee consumes the expected value, and never relaxes token risk, quote/simulation, slippage, per-operation fee cap, native reserve/outflow, route, fresh-balance, Preview, or consent checks; either value remains bound into Preview, consent, and execute.
- Execute consent is the exact string `EXECUTE_REAL_SWAPS`.
- Existing-wallet Sweep Dust execution uses one encrypted BYOK wallet. Its active
  address is read from MetaMask Agent Wallet, never from HTTP input; an expected
  address is a local assertion only. Server-wallet may pass generic health
  checks but is not treated as the owner of existing user assets. The HTTP API
  rejects mnemonic, seed phrase, private-key, password, provider, signature,
  calldata, and source-address attempts as unknown fields.
- Valid idempotency keys match `^[A-Za-z0-9._:-]{8,128}$`.
- State-changing routes and sensitive read routes require local API authentication. Local CLI clients send the per-server API bearer through `X-Sweep-Dust-Token`. The trusted browser launcher instead supplies a short-lived one-time bootstrap capability; consuming it mints a distinct scoped UI-session token in an `HttpOnly; SameSite=Strict` cookie. The API bearer is never sent to the browser or embedded in HTML or JavaScript. This is a local CSRF-style guard, not internet-facing authentication.
- When an `Origin` header is present on any POST route or sensitive GET route, it must be a local HTTP origin: `http://127.0.0.1:<port>`, `http://localhost:<port>`, `http://[::1]:<port>`, or the same local host without a port. Missing `Origin` is allowed for CLI and tests.
- When a `Host` header is present on the bundled UI, any state-changing route, or any sensitive GET route, it must be local: `127.0.0.1:<port>`, `localhost:<port>`, or `[::1]:<port>`.
- The bundled UI shell is served with `cache-control: no-store`, `x-content-type-options: nosniff`, and a same-origin Content Security Policy that restricts scripts, styles, and API calls to `'self'` and disables images, fonts, frames, workers, manifests, object embedding, and framing.
- Public GET routes do not require the token: `/`, `/health`, `/contract`, `/assets/app.js`, `/assets/styles.css`, and `/favicon.ico`.
- `POST /skills/sweep-dust/preview-jobs` starts a bounded read-only Preview job and returns `202`; at most two Preview jobs run concurrently. Its protected polling route `GET /skills/sweep-dust/preview-jobs/{id}` exposes only bounded stage/count progress. The normal fast path keeps one multi-chain Agent Wallet inventory read; quote and execute Preview reuse its combined ERC-20/native snapshot for native route planning instead of issuing a duplicate native balance command. If the grouped read fails, bounded per-chain fallback updates completed, failed, and unsupported counts as each chain settles. Quote candidates use deterministic bounded read-only concurrency controlled by `SWEEP_DUST_QUOTE_CONCURRENCY`, with default and cap `4`, and update route progress independently. `POST /skills/sweep-dust/preview-jobs/{id}/cancel` aborts the local Preview pipeline, prevents further quote work between stages, and ignores any late provider result. These routes accept no consent and cannot execute swaps.
- Real swap paths require `previewIntentToken`, a signed token returned by `POST /sweeps/preview` that binds execution to the server-retained reviewed settings, reviewed preview fingerprint, and a digest of the complete retained execution plan including opaque quote handles; it expires after 15 minutes. Execute recomputes the plan digest from the retained plan, so handle or plan drift fails before job creation or execution. Execute and job requests do not need to repeat route, fee, slippage, reserve, or token-selection settings when the retained Preview is still available. Token-selection rows are short-lived selectable Preview rows and carry `admission: "AUTO_ELIGIBLE"` because only executable token steps receive checkbox ids. Applying a token selection consumes the selection context, invalidates the retained Preview that produced it, and creates a fresh Preview binding for the refined selection. Tokens without a reviewed `previewHash` are rejected before job creation or execution.
- Preview intent tokens also bind the active token registry SHA-256. If `config/token-registry.json` or the configured registry file changes after Preview, the user must run Preview again before starting a real job.
- The retained Preview is the sole Sweep Dust execution mandate. It binds the active BYOK account, chain/token/amount rows, route/provider, destination, slippage, fee caps, registry hash, quote handles, settings, and expiry. Any drift requires a new Preview and consent.
- Background execute requires both the retained reviewed plan and the retained
  reviewed Preview. A preview hash by itself is insufficient. Neither the job
  runner nor recovery creates replacement quotes under old consent.
- The local app does not receive raw calldata, transaction/provider requests, signing methods, approval payloads, quote IDs, private-key material, mnemonics, passwords, or BYOK secrets.
- Preview intent tokens bind the current local HTTP server process instance. If the backend restarts after Preview, the user must run Preview again before starting a real job.
- Real swap paths treat a preview intent as single-use for creating one real execution. For `POST /jobs`, reuse the same `idempotencyKey` for retry/double-click handling; run a fresh preview before starting a different job or synchronous execute. SQLite reserves the key, Preview/registry hashes, route/provider scope, and active slot atomically across local processes. Those fields are immutable after creation; a `pending` account can be bound once to a validated EVM address.
- Real swap paths reject new executions while a job is `queued`, `running`, or `awaiting_mfa`. A partial unique SQLite constraint and transactional reservation prevent overlapping wallet execution flows even when two local clients submit concurrently. Startup verifies the actual unique/partial index definitions rather than trusting their names. Conflicting legacy rows or spoofed index definitions fail closed with aggregate counts and no keys, hashes, or raw SQL.
- Sweep job terminal statuses are `completed`, `failed`, and `cancelled`.
- Active job statuses are `queued`, `running`, and `awaiting_mfa`.
- Real swap paths revalidate the retained Preview before execution. If current
  account, balance, risk, registry, route, fee, slippage, chain, or expiry state
  differs from the reviewed mandate, the API fails closed. Immediately before
  every submission the executor rechecks the active account and that step's
  fresh balance/risk/fee/registry state; it never rebuilds a different plan.
- Real swap paths reject empty executable plans with `400 NO_EXECUTABLE_STEPS`; an execution request must contain at least one executable MetaMask Agent Wallet quote ID from the reviewed preview.
- Real swap paths and preflight require the active token registry signature to have verified successfully by default, and every executable registry entry must explicitly set `riskLevel: "safe"`, non-empty `riskReasons`, `executableByDefault: true`, and machine-readable governance metadata: `governance.reviewedAt`, `governance.reviewer`, non-empty `governance.evidence`, and `governance.rollbackTrigger`. `SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE=false` may relax preflight diagnostics only; it cannot relax real execution.
- The standalone Skill runtime exposes 8 public commands/aliases: `preflight`, `--preflight` (alias), `inventory`, `preview`, `refine`, `consent`, `execute`, and `status`. Unknown or legacy repository CLI flags fail closed without loading another entrypoint.
- Standalone Skill and HTTP `preview` keep the route contract explicit in the retained Preview: natural intents generate concrete settings including `sweepMode`, and explicit route arguments must include `--sweep-mode single-destination` before any `--destination-chain` can be accepted. Low-level main CLI route calls also require `--sweep-mode` or `SWEEP_DUST_SWEEP_MODE`.
- The installed Skill pins registry, detached-signature, and public-key paths to its bundled `config/` directory and ignores ambient overrides (`SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY` etc.). The release verifier cryptographically checks the exact bundled registry bytes against the detached Ed25519 signature and the compiled pinned public key SHA-256 fingerprint (`d3660710ae22ead36188d343a30bfabc39819eb620cf2ef963e6b28799860a33`).
- MetaMask Agent Wallet is the only quote provider in this MVP. The standalone Skill supports Guard Mode (`server-wallet` + `guard`) and Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`) via `@metamask/agent-wallet` `8.0.0`, while the repository HTTP server remains fail-closed until an independently signed complete Agent Wallet bundle manifest is verified (or explicit local operator policy is configured).
- Standalone preflight checks Node.js 22.18+, zero-config `<state-root>/runtime.env` bootstrap, the installed runtime self-hash, Guard Mode or Encrypted Local BYOK readiness (blocking unencrypted BYOK and `beast`), the active Agent Wallet account, and the CLI capability summary without exposing secrets or a full address. Retained encrypted Preview sessions bind the exact runtime SHA-256, so Skill update or rollback requires a fresh Preview and consent.
- The current Sweep Dust scope is one existing active BYOK wallet. A server-wallet may pass general CLI health checks, but it is rejected as the source of existing user assets. BYOK remains local-only until a separate production security review.
- Runtime browser-wallet/delegation branches and endpoints are removed. The
  still-exported 571-line `metamaskExtensionDustSweepIntent` compatibility
  schema is obsolete and grants no execution authority; deleting that public
  schema plus its release/security helpers and tests is approval-blocked as a
  breaking API removal, so Extension cleanup is not yet complete.
- Standalone Preview uses `SWEEP_DUST_PREVIEW_QUOTE_BUDGET_MS`, default `120000` and bounded to `10000..300000`. MetaMask quote calls use the same deterministic bounded concurrency, default/cap `4`. Quotes completed before the deadline remain in the Preview; remaining candidates stay visible as `no_quote_unavailable` blockers and cannot execute from that Preview.
- A standalone Skill Preview session expires after 10 minutes. The retained execution plan includes the exact settings hash; `sweep_reasoning_gate` requires it to match the submitted source/destination scope, token filters, caps, slippage, and native reserve before execution. The gate also rebuilds the complete public Preview projection from the retained plan and requires exact equality, excluding only read-only scan coverage. This binds route selection, quote strategy, gasless fee-token economics, quoted fees and outputs, execution groups, and token permissions. Any expired retained quote produces zero `executeQuote` calls and the bounded recovery action `fresh_preview`; the runtime never replaces a quote under old consent. Session expiry, missing raw balance/decimals, enabled service fee, or any binding drift also produces zero submissions.
- Standalone refinement resolves the single active local Preview session from encrypted state, so ordinary users submit only opaque asset selection ids. Inventory retains every selected asset up to the bounded `512`-row limit; the inventory/refinement command may display only the first `50` opaque selection rows, but the consent-eligible Preview and Web review expose every retained selected and blocked row through the full `512`-row cap. Hidden inventory rows remain selected by default, and no hidden operation can be authorized without appearing in that complete Preview review. An empty exclusion set keeps all retained rows, while `--exclude-selection-ids` removes only the named visible opaque ids. `--preview-intent-token <token>` remains a retained-transport/operator disambiguation field when multiple sessions exist; the runtime fails closed instead of guessing. Natural intent and `include-unknown` Preview require either explicit `--allow-external-token-risk-lookup` for that command or the exact retained local-session permission; otherwise Preview fails with `external_token_risk_lookup_permission_required` before sending token addresses. Standalone execution has two separate commands. After explicit user approval, `consent --confirm EXECUTE_REAL_SWAPS` issues one random five-minute proof and stores only its keyed hash in the encrypted Preview session when exactly one active quote Preview exists; `--preview-intent-token <token>` remains an operator disambiguation field when multiple sessions exist. `execute` then requires `--consent-proof <proof>` and resolves the same authorized local Preview session only when exactly one match exists; the proof is Preview-bound, single-issue, and consumed with accepted submission. `--idempotency-key` remains optional for this direct Skill command; HTTP execution requests keep their separate documented consent and idempotency contract.

## Endpoints

### `GET /`

Returns the bundled MVP browser UI as HTML.

### `GET /health`

Returns API liveness.

Response:

```json
{ "ok": true }
```

### `GET /contract`

Returns the machine-readable API contract embedded in the backend, including endpoint metadata, schemas, and documented error codes.

### `GET /agent-wallet/status`

Requires `X-Sweep-Dust-Token`. Reads MetaMask Agent Wallet status through the CLI.
The read is bounded by `SWEEP_DUST_AGENT_STATUS_TIMEOUT_MS`; invalid, missing, or nonpositive values fall back to `15000` ms.

Response summary:

- `walletConnected`: boolean confirming that the selected Agent Wallet can be read.
- `activeAddressFingerprint`: optional shortened active address; the full address is never returned.
- `mnemonicEncrypted` and `runtimeUnlockConfigured`: optional booleans only; neither mnemonic nor password is returned. The bundled UI treats each field as tri-state: `true` and `false` receive their explicit labels, while an omitted fail-soft value is shown as `unknown` rather than being inferred as not encrypted or missing.
- `authenticated`: boolean parsed from `mm auth status --toon`.
- `walletMode`: value parsed from `mm init show --toon`.
- `tradingMode`: value parsed from `mm init show --toon`.
- `executionBoundary`: `existing-wallet-local-bounded` for the local BYOK flow.
- `executionReady`: always `false` in the current build because the independently signed complete Agent Wallet bundle manifest is unavailable. Authentication in encrypted `byok` mode, runtime unlock, the legacy-named local-risk acknowledgment `SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT=I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE`, and any configured expected-address match remain additional future prerequisites. That static acknowledgment is not swap consent: execution still requires a separate fresh one-time consent bound to the exact Preview. The assertion uses `SWEEP_DUST_EXPECTED_BYOK_ADDRESS` first, then legacy `SWEEP_DUST_USER_ACCOUNT` and `SWEEP_DUST_DEFAULT_RECIPIENT` aliases, compares case-insensitively, and never substitutes a signer. An authenticated server-wallet remains non-ready for Sweep Dust existing-wallet execution.
- `blockers`: user-visible setup issues when `executionReady` is false.
- `generatedAtUnixSeconds`: server timestamp for this status result.
- `durationMs`: approximate local runtime for the status read.

This read-only endpoint is fail-soft for the browser UI: if local Agent Wallet status cannot be read or times out, it returns `200` with `walletConnected: false`, `authenticated: false`, `walletMode: "unknown"`, `tradingMode: "unknown"`, legacy compatibility metadata `executionBoundary: "guard-mode"`, `executionReady: false`, and `blockers: ["Agent Wallet status is unavailable"]`. That fallback boundary value never enables execution. Real execution paths still enforce Sweep Dust BYOK readiness before scans, quotes, jobs, or swaps.

Raw `authStatus` and `initShow` command output is not returned by default.

### `GET /quote-providers/status`

Requires `X-Sweep-Dust-Token`. Returns safe operational visibility for MetaMask Agent Wallet.

Response summary:

- `providers[]`: provider status list.
- `provider`: `metamask-agent-wallet`.
- `executionMode`: `quote-only`.
- `enabled`: whether the provider is enabled for the current process.
- `configured`: whether required local configuration is present.
- `baseUrl`, `integrator`, and `apiKeyConfigured`: safe metadata only. API key values are never returned.

### `GET /metrics`

Requires `X-Sweep-Dust-Token`. Returns safe aggregate operational metrics without wallet addresses, job IDs, idempotency keys, preview intent hashes, registry hashes, quote IDs, polling IDs, transaction hashes, raw errors, raw CLI output, or provider API keys.

Response summary:

- `generatedAtUnixSeconds`: server timestamp for the metrics snapshot.
- `jobs.total`: number of locally persisted jobs.
- `jobs.active`: number of jobs in `queued`, `running`, or `awaiting_mfa`.
- `jobs.byStatus`: counts by job status.
- `jobs.latestUpdatedAtUnixSeconds`: latest job update timestamp, or `null`.
- `quoteProviders`: aggregate provider readiness counts only.
- `storage.kind`: `atomic-state`, `sqlite`, or `jsonl`.
- `operations`: bounded operational health only: verified-backup status/age, storage-integrity status, audit-pressure bucket, queue depth, lease-loss count, and unknown-submission count. SQLite integrity, active-job audit pressure, process-local lease losses, queue depth, and the current active job's unknown-submission state are observed locally. A successful encrypted SQLite backup atomically records a private authenticated receipt bound to the exact published file digest; status is `pass`, `stale` after 24 hours, `missing` when the receipt or artifact is absent, and `unavailable` when the receipt cannot be authenticated or the artifact changed. Age is never inferred from a filename or modification time. Paths, identifiers, receipt contents, hashes, audit contents, and raw diagnostics are never included.

### `GET /ops/snapshot`

Requires `X-Sweep-Dust-Token`. Returns a one-screen safe operations snapshot for local demos and operator checks. It combines aggregate metrics with an active-job summary that uses only booleans, counts, status, age, and recovery action.

The response does not include wallet addresses, job IDs, idempotency keys, preview intent hashes, registry hashes, quote IDs, polling IDs, transaction hashes, raw errors, raw CLI output, or provider API keys.

Response summary:

- `generatedAtUnixSeconds`: server timestamp for the snapshot.
- `activeJob.present`: whether a non-terminal job exists.
- `activeJob.status`: active job status, when present.
- `activeJob.ageSeconds` and `activeJob.secondsSinceUpdate`: age counters only.
- `activeJob.needsAttention`: whether operator action is needed.
- `activeJob.recoveryAction`: `none`, `wait`, `approve_mfa`, or `inspect_audit`.
- `activeJob.hasQuoteIds` and `activeJob.hasPollingIds`: booleans only; IDs are not returned.
- `activeJob.errorCount`: number of persisted job errors without error text.
- `metrics`: same schema as `GET /metrics`.

### `GET /doctor`

Requires `X-Sweep-Dust-Token`. Returns a redacted local setup checklist without scanning balances, requesting quotes, submitting swaps, watching wallet requests, or executing transactions.

Response summary:

- `ok`: true when no check is blocking local use.
- `checks[]`: setup checks for Agent Wallet adapter mode, explicit `MM_CLI_PATH`, installed `PATH` CLI, or workspace-cache development fallback, `MM_HOME`, token registry loading/signature status, storage mode, local state encryption configuration, storage hardening artifact states, controlled live-execute guard readiness, preview-intent secret configuration, local API token configuration, and token safety feed configuration. CLI resolution uses that same order and reports only the selected source, not its filesystem path.
- `checks[].status`: `pass`, `warn`, or `block`.
- `checks[].details`: safe metadata only, such as registry hash/count, signature verification state, public key fingerprint, governed executable metadata boolean, governance finding count, storage kind, configured local state path, whether local state encryption is configured, CLI autodiscovery source and present-but-empty flags, bounded Agent Wallet health categories (`authentication_required`, `backend_unreachable`, `timeout`, `unavailable`, `command_failed`, or `invalid_output`) and recovery actions, live-execute guard key names, present-but-empty live-execute guard names, supported live-execute scenario ids and bounded scenario-id recovery action when the configured scenario id is invalid, optional `.env` duplicate assignment counts plus empty/configured line-number arrays, Windows Process/User/Machine scope presence/empty/configured booleans in `env:diagnose`, expected-wallet match boolean, and `hardening` states/counts for active atomic state encryption state, atomic backup encryption state, atomic lock presence, corrupt artifact count, SQLite WAL/SHM/rollback/master-journal/sidecar lock/index/corrupt metadata presence or counts, legacy JSONL artifact states, and warning labels. No full or shortened wallet address is returned.
- `live`: redacted convenience summary derived from live-execute guards plus the bounded Agent Wallet CLI health check. It includes `ready`, `status`, `nextAction`, `missing`, `empty`, `invalid`, `storageBlockerCount`, and `sourceWalletExecutionMode`. `nextAction` is a bounded setup category such as `install-reviewed-agent-wallet-cli`, `refresh-agent-wallet-session`, `fix-invalid-guards`, `harden-storage`, `set-live-guards`, or `ready`; it never includes secret values or asks product users for a private key. CLI health checks the reviewed `8.0.0` contract (`6.0.0`/`6.1.3` read-only compatible) with `mm --version`, then independently probes `mm auth status --toon`, `mm init show --toon`, and the active EVM wallet. It exposes only allowlisted `authenticated`, `initialized`, `activeWallet`, `compatible`, and `cliVersionCompatible` booleans plus a bounded category/recovery action. Any unreviewed CLI version blocks readiness before the readiness probes. The repository HTTP build remains quote-only until the independently signed complete execution bundle is trusted; CLI health alone never proves submission authority. The summary intentionally omits private keys, full or shortened addresses, raw Agent Wallet output, quote IDs, polling IDs, transaction hashes, and raw CLI diagnostics.

The response does not include provider API keys, preview-intent secret values, local state encryption keys, raw Agent Wallet CLI output, seed phrases, mnemonics, or private keys.
For `live-execute-readiness`, missing required guard names remain in `missing`; guard variables that are present but blank are also listed in `empty`. Raw wallet private keys, mnemonics, recovery phrases, and seed phrases are not accepted or reported. Real execute requires the MetaMask Agent Wallet execution boundary, SQLite storage, `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY`, explicit consent, `live-execute-custom-route`, explicit `SWEEP_DUST_SWEEP_MODE`, explicit source-chain guards, an exact active-wallet match to the expected Agent Wallet address, reviewed preview and token registry hashes, bounded USD caps, and no storage-hardening blockers. `SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN` is required only when `SWEEP_DUST_SWEEP_MODE=single-destination`; `per-chain-native` omits destination guards and targets each source chain native token. Legacy preset scenario ids are rejected for real execute. Doctor reports live-execute `storageBlockers` as safe messages only; it never returns storage file contents. If `SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID` is invalid, readiness details may include `supportedScenarioIds` and `scenarioIdRecoveryAction: "set_supported_live_execute_scenario_id"`, but not the invalid value.
When the atomic state lock file, corrupt atomic state artifacts, SQLite WAL/SHM/rollback/master-journal/sidecar lock/index/corrupt metadata, plaintext active atomic state, atomic backup, or legacy JSONL artifacts are present, the `storage` check returns `warn` with safe `details.hardening` booleans/counts/states. It does not read or return lock, WAL/SHM/journal, SQLite sidecar, corrupt artifact, active atomic state, backup, or JSONL file contents. For execute preflight and real execute, a missing local state encryption key, readable plaintext active atomic state, atomic backups, or legacy JSONL artifacts, unreadable storage artifacts, persistent atomic locks, SQLite rollback/master-journal metadata, orphaned SQLite WAL/SHM metadata without the configured database file, SQLite sidecar lock/index metadata, corrupt SQLite storage artifacts, and corrupt atomic artifacts become storage blockers with the message `Real execution requires hardened local storage`. SQLite WAL/SHM metadata beside an existing SQLite database remains diagnostic/checkpoint-only because active SQLite can legitimately create it. Storage cleanup is intentionally local-only: `storage:migrate` dry-runs by default and, with `-- --apply`, encrypts readable plaintext active atomic state, atomic backups, and legacy JSONL job/audit lines in place. `-- --harden-private-acl` plans exact dedicated-root/private-artifact ACL recovery; it never recursively changes unrelated siblings. SQLite schema upgrades are separate and fail closed on normal startup: `storage:schema-migrate -- --input <state.sqlite> --backup <new-backup.sqlite>` first publishes, fsyncs, hashes, and re-verifies a versioned pre-migration snapshot, then acquires an exclusive lock and upgrades the live DB in one transaction. The backend must be stopped and the backup path must not exist. If validation or migration fails, the live schema rolls back; a verified pre-migration backup is retained. Retention is also explicit and dry-run first: `storage:prune -- --input <state.sqlite>` reports bounded counts only, while `--apply --backup <new-backup.sqlite>` first verifies a new published backup and then removes only old terminal, non-leased jobs after atomically installing keyed replay tombstones. Active jobs, any job with a lease row, and tombstones are never pruned; `VACUUM` is a separate manual maintenance action. If the encryption key is missing, the dry-run returns one blocked action per readable plaintext artifact class and only includes line counts for JSONL artifacts. SQLite WAL/SHM checkpointing requires the explicit `--checkpoint-sqlite` flag before `PRAGMA wal_checkpoint(TRUNCATE)` is requested; SQLite rollback/master journals, sidecar lock/index metadata, orphaned WAL/SHM metadata, and corrupt SQLite artifacts remain blocked manual-review items and are never read, checkpointed, moved, or deleted automatically.
When `SWEEP_DUST_TOKEN_SAFETY_FEED_PATH`, `SWEEP_DUST_TOKEN_SIMULATION_FEED_PATH`, or `SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED=true` is configured, preview/execute risk filtering can downgrade registry-safe or adaptively admitted tokens before quote creation. Adaptive admission is off by default; `riskMode: "include-unknown"` or `SWEEP_DUST_RISK_MODE=include-unknown` lets uncurated dust enter one Preview only after bounded identity/raw-balance checks and every risk, MetaMask quote, policy, fee, slippage, route, and profitability gate. Production automatic admission requires explicit external lookup consent and uses only the compiled official DexScreener, GeckoTerminal, GoPlus, and optional Honeypot.is origins. Custom/lookalike provider or reviewed-security URLs are accepted only with an injected test transport and never receive the production GoPlus bearer. Provider calls are bounded and retry only transient failures; malformed or non-transient responses fail closed. An omitted official-provider result may be supplemented only by bounded local reviewed evidence. Complete positive evidence may admit a token for the current Preview, while benign provider, liquidity, or security-coverage gaps may remain warning-tier. Explicit proxy, owner-control/mint, mutable supply/fee/trading/blacklist controls, tax above policy, honeypot/cannot-sell, blacklist, paused/frozen, sanctions, and unsafe feed/simulation verdicts are non-executable hard blocks.

Unknown Agent Wallet ERC-20 balances may resolve decimals through read-only MetaMask Agent Wallet token metadata (`mm token assets --asset-ids <CAIP-19 id>`) before falling back to `decimals()` through compiled curated same-chain public RPC origins; raw balances may resolve through the same read-only RPC `balanceOf(account)` path. Custom RPC or metadata origins require a caller-injected read-only transport/resolver and are rejected by the native product fetch path. A displayed human amount plus resolved decimals is not confirmed raw balance. Reads are cached per Preview, individually bounded by `SWEEP_DUST_ERC20_METADATA_TIMEOUT_MS`, and unavailable raw reads fail soft to non-executable placeholders.

Local safety-feed entries may use direct risk verdicts, explicit `executableByDefault:false` disablement, or bounded simulation verdicts. `SWEEP_DUST_TOKEN_SIMULATION_FEED_PATH` accepts only bounded `transfer`, `approval`, `sell`, and `state` result fields, rejects calldata/provider payloads, and can only produce non-executable risk entries. Unsafe verdicts are deny-dominant. Arbitrary remote token-safety URLs are rejected by the native production runtime; non-official evidence must be supplied as bounded local reviewed input. Safety feeds cannot make an unsafe token executable.
`curation:draft` is a local CLI helper for private live-readonly candidate artifacts. It rejects execution-shaped fields, writes metadata-only registry draft entries with `riskLevel: "unknown"` and `executableByDefault: false`, and prints only aggregate counts. It cannot create executable registry entries.

Normative adaptive-risk classification: only benign provider, metadata,
liquidity, or security-coverage gaps may remain warning-tier
`AUTO_ELIGIBLE` and proceed to MetaMask quote/simulation. Explicit proxy,
owner-control, owner-mint, mutable-fee, mutable-blacklist, tax-above-policy,
honeypot/cannot-sell, blacklist, paused/frozen, sanctions, or unsafe
safety-feed/simulation evidence is `HARD_BLOCKED`. This classification
supersedes any older wording in this document that grouped explicit control or
tax signals with benign coverage warnings.

Production provider-origin boundary: native fetch uses only compiled official provider origins. Custom provider URLs and the remote reviewed-security endpoint are test-transport-only and receive no production bearer; arbitrary HTTPS token-safety feeds are rejected by the native runtime. Use bounded local reviewed evidence for non-official sources. Explicit proxy, owner-control/mint, mutable-supply/fee/trading/blacklist, high-tax, honeypot/cannot-sell, blacklist, paused/frozen, and sanctions evidence is `HARD_BLOCKED` even for curated tokens.

`curation:prepare` is a local orchestration helper that combines `curation:draft` and `curation:evidence-template`. It reads the private curation candidate artifact and writes a metadata-only draft plus a conservative evidence skeleton. It can either forward `--positive-evidence <path>` for bounded positive evidence prefill, or normalize an already-approved local provider artifact with `--provider-evidence <path> --positive-evidence-output <path>` before forwarding it to the evidence template. It prints only aggregate counts and a bounded `nextAction`. It cannot fetch provider evidence, review evidence, write a proposed registry, sign, preview, or execute.

`curation:status` is a local read-only curation preflight helper. It accepts optional paths for private candidates, draft, provider evidence, positive evidence, evidence, review, proposed registry, detached signature, and public key artifacts, reports only presence/count/signature-verified summaries, bounded review `blockedCodeCounts`, and a bounded `nextAction`, and never prints token addresses, artifact paths, raw evidence, registry contents, quote IDs, calldata, key material, wallet diagnostics, or secrets. When draft entries are blocked only by metadata verification, sellability, and liquidity evidence gaps, and provider/positive evidence is absent, the bounded next action points to explicit-consent provider evidence collection. It does not fetch providers, write files, sign, preview, or execute.

`curation:provider-evidence` is an explicit-consent network helper for provider evidence collection. Its `--preflight` mode reads the draft, validates the compiled official provider configuration, reports only aggregate candidate/provider support and consent readiness, and performs no network fetches or writes. The fetch mode requires `--allow-external-token-address-lookup` plus `SWEEP_DUST_TOKEN_CURATION_EXTERNAL_LOOKUP_CONSENT=SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS` before sending candidate token addresses to the exact compiled official DexScreener, GeckoTerminal, and GoPlus endpoints. DexScreener is the first metadata/liquidity source, GeckoTerminal is the metadata/liquidity fallback, and GoPlus supplies sellability/security fields. Custom/lookalike origins are accepted only with an injected test transport and receive no production bearer. The command writes a private local provider-evidence artifact with `metadata`, `liquidity`, `sellability`, and `security` arrays, rejects execution-shaped draft fields, bounds provider timeouts, and prints only aggregate counts and skip-code counts.

`curation:positive-evidence` is a local normalization helper for already-approved provider exports. It accepts `--draft <draft.json>`, `--provider-evidence <provider-evidence.json>`, and `--output <positive-evidence.json>`, rejects execution-shaped fields, and prints only aggregate counts. Provider evidence is local-only JSON with `metadata`, `liquidity`, `sellability`, and `security` arrays keyed by `chainId` and `token`; entries are emitted only when metadata matches the draft, liquidity is positive, sellability is true, tax is within policy, every required security field has explicit positive `coverage`, and security booleans for honeypot, blacklist, pause/freeze, proxy, owner-risk, and sanctions are false. The built-in GoPlus collector marks unsupported checks as uncovered instead of claiming a safe result, so provider-only evidence remains blocked until a reviewed source supplies the missing coverage.

`curation:evidence-template` is a local CLI helper that creates a conservative evidence skeleton from a metadata-only draft. It rejects execution-shaped draft, safety-feed, and positive-evidence fields, prints only aggregate counts, and writes each evidence entry with `metadataVerified: false`, `sellable: false`, and `liquidityUsd: "0"` so `curation:review` blocks every token until positive human-reviewed evidence is filled. Optional local safety feed input can only add blocking review status. Optional `--positive-evidence <path>` accepts normalized provider evidence with `metadata`, `liquidity`, `sellability`, and `security` objects, including complete per-field security coverage plus tax, honeypot, blacklist, proxy, owner-risk, and sanctions booleans; entries apply only when verified symbol and decimals match the draft, every coverage flag is true, and the token is not safety-feed-blocked.

`curation:review` is a local report-only CLI helper for bounded simulator/safety/liquidity evidence. It reads a metadata-only draft plus an evidence artifact, or can normalize an already-approved local provider artifact with `--provider-evidence <path> --positive-evidence-output <path> --evidence-output <path>` before reviewing the generated evidence artifact. It rejects execution-shaped evidence fields and prints only aggregate counts: `draftEntryCount`, optional positive-evidence counts, `eligibleForHumanReviewCount`, `blockedCount`, `blockedCodeCounts`, and output booleans. Optional review output may contain token addresses because it is a private local review artifact, but it keeps all entries `executableByDefault: false` and never writes to the executable registry. Block codes are bounded, including `missing_evidence`, `draft_entry_executable`, `metadata_unverified`, `not_sellable`, `low_liquidity`, `high_tax`, and `unsafe_token_controls`.

`curation:registry-patch` is a local proposed-registry writer for human-reviewed eligible entries. It requires base registry, draft, output path, reviewer, reviewed date, risk reason, at least one evidence string, and rollback trigger. Its `--preflight` mode reads an existing review report and reports only aggregate base, eligible, existing, new-entry, missing-argument, signature, preview, and next-action readiness without writing a proposed registry or requiring governance metadata. It can consume an existing `--review <review.json>`, or normalize an already-approved local provider artifact with `--provider-evidence <path> --positive-evidence-output <path> --evidence-output <path> --review-output <path>` before writing the proposed registry. It rejects execution-shaped inputs, writes only private intermediate artifacts plus a separate proposed registry file, prints aggregate counts plus `requiresDetachedSignature: true` and `requiresFreshPreview: true`, and does not sign, select, preview, or execute the proposed registry.

### `GET /registry`

Requires `X-Sweep-Dust-Token`. Returns a redacted audit view of the active token metadata registry.

Response:

```json
{
  "metadata": {
    "source": "configured-file",
    "sha256": "64 lowercase hex characters",
    "tokenCount": 0,
    "signature": {
      "verified": false
    }
  },
  "riskSummary": {
    "safe": 0,
    "unknown": 0,
    "suspicious": 0,
    "spam": 0,
    "unsellable": 0,
    "executableByDefault": 0,
    "blockedByDefault": 0
  },
  "tokens": []
}
```

`metadata.source` is only `configured-file` or `in-memory`; local filesystem paths are never returned. `riskSummary` aggregates curated `riskLevel` and default executability counts. Each token row exposes chain id, symbol, decimals, risk level, reason count, default executability, optional bounded governance counts, and a 16-hex non-reversible `tokenFingerprint`; token addresses and raw risk/evidence text are not returned.
When signature verification is configured and succeeds, `metadata.signature` may also include `alg`, `publicKeyFingerprint`, `registrySha256`, `registryByteLength`, and `signedAtUnixSeconds`.
`metadata.signature.verified` is `true` only when `SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY` or `SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH` is configured, the detached signature artifact declares the exact active registry hash/byte length, and the Ed25519 signature verifies the exact registry JSON bytes. The API returns safe signature metadata and the public key fingerprint, not source/signature paths, the public key value, or the raw signature.

### `POST /sweeps/preview`

Builds a quote-mode preview. It scans Agent Wallet ERC-20 balances, includes unknown-token dust as non-executable risk skips in low-level `safe-only` mode, requests quotes for executable candidates only, applies policy checks, and returns a non-executing plan. Ordinary bundled Skill `preview --intent ...` commands enable adaptive unknown-token checks for that one Preview unless the operator explicitly passes `--risk-mode safe-only`. When `riskMode` is `include-unknown`, unknown dust can be quoted through the adaptive admission path described above; low-level API/CLI calls still default to `safe-only`.

All concrete sweep request bodies are closed, endpoint-specific schemas. Fields not allowed for that endpoint are rejected before planning, Preview/job storage, or Agent Wallet setup; the public error reports only the unknown-field count and never echoes field names or values.

Request summary:

- `sweepMode`: required for HTTP Preview, preflight, and execute requests as `single-destination` or `per-chain-native` and bound into `previewIntentToken` for executable routes. Preflight still requires the explicit user intent mode so the API never falls back to a hidden destination route.
- `sourceChainIds`: required positive integer/alias array, comma-separated string, or safe selection sugar. Explicit `"all"` expands only to the supported chain allowlist; exclusions such as `"!42161"` or `"!arbitrum"` remove chains from that allowlist and cannot enable unsupported networks.
- `destinationChainId`: positive integer or supported chain alias. Required only for `single-destination`; forbidden for `per-chain-native`. Alias matching is case-insensitive and accepts spaces, underscores, or hyphens between words.
- `destinationToken`: final output token for `single-destination`. Required only for `single-destination`; forbidden for `per-chain-native`. Accepts `"native"` or a curated ERC-20 address/symbol on `destinationChainId`.
- `destinationSymbol`: non-empty string that must match the destination chain native token. Required only for `single-destination`; forbidden for `per-chain-native`. Supported native symbols include `ETH`, `POL`, `BNB`, `AVAX`, and `CELO`.
- `minDustUsdPerToken`: optional decimal string, max 128 characters, hard maximum `100` USD for HTTP/UI requests. Defaults to `0`; ERC-20 token balances below this value are not quoted, granted policy permission, or executed.
- `maxDustUsdPerToken`: optional decimal string, max 128 characters, shared hard maximum `1000` USD for CLI, HTTP/UI, and Skill Preview inputs. Defaults to `100`; no public input surface may raise the per-token ceiling above this value.
- `minNetProfitUsd`: optional decimal string, max 128 characters. Defaults to `0`.
- `maxTotalSweepUsd`: deprecated compatibility request input for HTTP/UI and ignored there in favor of automatic bounds. The bundled Skill's explicit consent object still echoes the exact retained `settings.maxTotalSweepUsd` as an immutable total-outflow ceiling and rejects any mismatch. Preview also reports the selected dust value through `preview.totals.grossUsd`, `summary.caps.selectedPreviewValueUsd`, and automatic bounds `selectedPreviewValueUsd`.
- `maxFeePerOperationUsd`: optional decimal string, max 128 characters, hard maximum `25` USD per executable swap, bridge, native bridge, or gas top-up operation for HTTP/UI requests. Defaults to `1`. Preview shows aggregate expected fees for information only; fee gating is per operation, not an aggregate sweep cap.
- `maxGasAndFeesUsd`: backward-compatible alias for `maxFeePerOperationUsd`.
- `nativeGasReserveUsd`: optional decimal string, max 128 characters, hard maximum `25` USD for HTTP/UI requests. Ordinary Preview requests that omit it automatically derive a per-source-chain reserve from the selected assets and per-operation fee cap, then bind the derived value into the Preview. If the caller explicitly supplies `nativeGasReserveUsd`, that manual value is used instead. Underfunded source chains are topped up to the reviewed USD reserve before dust execution when a safe route is available. This value is part of the signed preview intent.
- `nativeMinBridgeUsd`: optional decimal string, max 128 characters, hard maximum `100` USD for HTTP/UI requests. Defaults to `0`; native surplus collection is skipped when the verified fee-adjusted bridge value is below this threshold. This value is part of the signed preview intent.
- `destinationNativeTargetUsd`: optional decimal string, max 128 characters, hard maximum `100` USD for HTTP/UI requests. Defaults to `0`; native surplus collection is skipped when the destination-chain native balance already meets this USD target. This value is part of the signed preview intent.
- `nativeSweepPercent`: optional decimal string from `0` to `100`. Defaults to `100`; controls how much source-chain native surplus is eligible for collection. `0` disables native surplus collection. This value is part of the signed preview intent.
- `maxSlippagePercent`: optional decimal string from `0` to `10`, default `0.5`. This is the only ordinary user slippage control and is part of the signed preview intent. A higher retry is available only when this field explicitly selects a higher maximum.
- `slippagePercent`: optional advanced decimal string from `0` to `10`. It defaults to `min(0.5, maxSlippagePercent)`, records the applied first-attempt quote cap, and is part of the signed preview intent. The quote path may retry at most once at `maxSlippagePercent`; an explicit advanced first-attempt value still cannot exceed the reviewed maximum.
- `quoteStrategy`: optional advanced ranking order such as `cost,speed` or `output,cost,speed,impact` under the reviewed Agent Wallet CLI `8.0.0` capability contract. `provider-default` maps to an empty ordered list. The exact order is bound into Preview, retained quotes, consent, and execute binding; an unreviewed CLI version, or a missing required machine-readable capability, fails before quote.
- Every executable Agent Wallet `8.0.0` quote uses the reviewed all-quotes machine-readable response. Sweep Dust accepts the CLI recommendation only when it exactly matches the selected `allQuotes` candidate, all candidate handles are unique, and the selected candidate matches the requested CAIP-19 source/destination asset identities, route, amount, and slippage. Missing selected-quote asset identity or a selected same-symbol result for another ERC-20 contract fails closed. Malformed non-selected candidates do not invalidate an otherwise safe selected quote; they remain bound only through the bounded candidate count and candidate-set hash. Preview exposes bounded `quoteSelection` evidence (`candidateCount`, applied strategy, candidate-set hash, selected-route hash) without exposing quote handles; consent and the retained-plan hash bind that evidence before execute.
- `riskMode`: optional `safe-only` or `include-unknown`. Defaults to `safe-only`; `include-unknown` only enables the fail-closed adaptive evidence path and never makes an unknown token executable by itself.
- `includeTokens`: optional array of `chainId:0xTokenAddress` strings. When present, only matching scanned tokens remain candidates. This does not make uncurated or unsafe tokens executable.
- `ignoreTokens`: optional array of `chainId:0xTokenAddress` strings. Matching scanned tokens are removed before policy, quote, or execution planning.
- `previewTokenSelectionContextId` and `selectedPreviewTokenIds`: optional local-UI-only fields for a follow-up Preview. The initial Preview returns opaque row ids, display-only `assetKind` (`erc20` or `native`), and token fingerprints without token addresses; the local process resolves those ids to its retained candidate filters only when all other Preview settings and the registry hash still match. A successful resolve is one-time, deletes the original retained Preview binding, and returns a new Preview intent for the refined selection. These fields are rejected on execute and cannot expand the candidate set.
- `includeRaw`: optional boolean; defaults to `false`.

Response summary:

- `mode`: `quote`.
- `execute`: `false`.
- `previewIntent`: signed execution intent token, settings hash, reviewed preview hash, and expiry. The bundled Skill token additionally binds a private keyed hash of the retained execution plan; this internal hash is not returned as a standalone public field. Send `previewIntent.token` as `previewIntentToken` to `POST /jobs` or `POST /sweeps/execute`.
- `previewIntent.tokenRegistryHash`: active token registry SHA-256 bound into the signed token.
- `previewIntent.serverInstanceId`: opaque current local backend process id bound into the signed token. It is safe metadata, not a secret.
- `previewSummary`: bounded ordinary-user Preview summary with mode, destination, source chains, operation/skipped counts, fees, expected result, and at most five top skipped reason counts. `previewSummary.summaryLimit` explicitly records that this ordinary payload includes zero per-step rows and zero per-skipped-asset rows; detailed redacted rows live only in Advanced/operator surfaces.
- The ordinary UI `PublicSweepExecutionPreview` adds only
  `sourceAddressFingerprint`, formatted as a shortened
  `0x1234…abcd`-style value or `unavailable`. It does not render
  `metadata.sha256`, `registrySha256`, `publicKeyFingerprint`, quote handles,
  or full addresses. Its confirmation copy describes one single-use immutable
  application batch; it does not promise a separate MetaMask confirmation or
  present Guard TTL/window guidance. `--summary-only` remains unchanged and
  exposes no address, fingerprint, or internal hash.
- `outcomeSummary`: bounded ordinary-user execution result summary on job and execute surfaces. `outcomeSummary.summaryLimit` records that outcome, submitted-asset, failed-asset, and skipped-asset samples are capped at 20 rows each while full aggregate counts and omitted counts remain available. It never exposes quote IDs, polling IDs, transaction hashes, idempotency keys, Preview hashes, raw errors, raw diagnostics, calldata, or provider payloads.
- `settings`: normalized reviewed sweep settings, including minimum dust, maximum dust, per-operation fee cap, slippage, native gas reserve, optional native gas funding chains, native minimum bridge, destination native target, native sweep percent, token filters, and risk mode. Every `SweepPipelineSettings` field is part of the settings hash; adding a future field without binding it fails the TypeScript build. Source-chain order is canonicalized because it represents a set, while any semantic setting change requires a fresh Preview.
- `inventoryParity` (optional): redacted aggregate inventory coverage summary when the scanner can report Agent Wallet balance inventory counts. It includes only counts, grouped blocker categories, bounded diagnostic detail buckets, aggregate inventory coverage explanation, and aggregate blocker explanations with recommended next actions. Raw-balance diagnostic details may distinguish `decimalsUnavailable`, `balanceOfUnavailable`, `metadataResolverUnavailable`, `displayedAmountRoundsToZero`, and `readOnlyRawBalanceUnavailable`; it never includes token addresses, symbols, wallet addresses, raw reasons, quote ids, polling ids, transaction hashes, calldata, approvals, or provider payloads.
- `preview`: route summary, skipped tokens, totals, and bounded internal policy
  scope. `preview.totals.feeBreakdown` keeps the backward-compatible aggregate
  Agent Wallet fee and current Sweep Dust service fee of `0`. When every
  executable `8.0.0` step has complete gas economics,
  `reportingMode: "agent_wallet_components"` additionally reports total
  MetaMask service fees and remaining gas/network/route/bridge fees; otherwise
  it falls back to `agent_wallet_aggregate_only` with null components. Each
  executable step retains its reviewed gas-payment and fee-economics bindings.
  `preview.policyScope` and the legacy internal `preview.guardModePolicy`
  compatibility object remain hash-bound, including route/provider, outflow,
  recipient, expiry, and disabled service-fee fields, but ordinary BYOK UI does
  not render Guard TTL/window guidance. The user confirms one single-use
  immutable application batch; no additional MetaMask click is promised.
  Any route, economics, or policy-scope drift requires a fresh Preview.
- The bundled local UI explains skipped-route reasons, native gas top-up purpose, when policy or route changes require a fresh approval, and what to do with preflight blockers such as Agent Wallet readiness, storage hardening, stale active jobs, and preview-intent refresh. These are presentation-only explanations derived from existing preview/preflight fields and do not add executable provider authority.
- The local HTTP process may cache read-only ERC-20 decimals metadata for up to five minutes and native price reads for up to 60 seconds across Preview requests. Raw balances are refreshed for every Preview. Before retained-plan execute, the fresh ERC-20 check scans only source chains that contain reviewed token steps; required native balances are refreshed separately for the exact token-step, top-up, and native-bridge chains. Unselected source chains are not rescanned and cannot become executable from that refresh. Executable quote handles are retained only in a short-lived local backend-process record bound to that signed Preview intent. Valid handles execute unchanged; expired handles are never refreshed under old consent and require a fresh Preview plus fresh consent. Local process restart or retained-preview cache loss also fails closed with a fresh-Preview requirement.
- `preview.executionGroups` deterministically groups reviewed steps by source network. Each group exposes ordered step indexes, dependency counts, current `sequential` execution mode, and whether two or more same-network swaps are candidates for a future Agent Wallet batch adapter. Grouping is included in `previewHash`; it does not enable batch execution by itself. A step-local balance, risk, or fee drift fails only that source group and independent groups may continue; registry, account, policy, or plan-integrity drift remains global and aborts the batch. A future host batch adapter must accept the canonical group id, the backend-retained original opaque quote handles, and the exact existing Agent Wallet execution binding; it must return a bounded status for every member handle. No local `executeBatch` surface exists until MetaMask can attest that binding inside the wallet boundary.
- Direct cross-chain routes are replaced by source-native consolidation only under a Pareto improvement: combined fee, expected destination output, and minimum destination output must all be no worse, and at least one must be strictly better. Identical or mixed-better/worse economics keep the direct route.
- A token whose direct cross-chain quote fails independently attempts token-to-native then native-to-destination fallback even when a sibling token on the same source chain already has a successful direct route.
- A cross-chain source-native fallback first quotes the complete canonical token group. If that aggregate bridge is rejected, bounded salvage tries only the unique prefix sizes `N`, `ceil(N/2)`, and `1`, in that order and never more than three bridge quotes per source group. The first safe attempted prefix is retained; non-selected assets preserve their original bounded skipped rows. Rejection diagnostics count attempts, never expose provider payloads, and the algorithm performs no exponential subset search.
- Token-to-source-native quote reads share a maximum concurrency of four and start in deterministic source-chain round-robin order. Their completion order never changes the canonical plan order. Native bridge quotes are derived only after the selected local results are complete; deadline or cancellation prevents further starts.
- `preview.steps[]`: executable steps. A step is executable only when `provider` is `metamask-agent-wallet` and carries `admission: "AUTO_ELIGIBLE"`, meaning it passed balance, policy, risk, quote, fee, slippage, and route gates and is selected automatically unless the user deselects it before a fresh Preview. Step `type` can be `swap`, `bridge`, `gas_top_up`, or `native_bridge`; `gas_top_up` bridges native gas into an underfunded source chain before dust execution, while `native_bridge` collects native surplus after preserving the configured gas reserve.
- `preview.steps[type=bridge|gas_top_up|native_bridge]`: includes `sourceChainId` and `destinationChainId` so the user can review the exact route before execution.
- `preview.steps[type=gas_top_up]`: uses `sellAmountHuman` for the native token amount to bridge and `estimatedUsdValue` for the buffered native gas top-up amount. `nativeGasTopUp` presents only bounded USD values: current target-chain native value, `reserveUsd` as the pre-execution target, optional `postExecutionReserveUsd`, optional `dependentFeesUsd`, reserve shortfall, safety-buffer basis points, buffered top-up amount, and flags confirming that it is bound to the reviewed Preview value and per-operation fee cap. When the optional breakdown is present, `reserveUsd` must equal `postExecutionReserveUsd + dependentFeesUsd`; execute validation rejects drift. The initial amount is the shortfall plus 25%, then Preview may requote at most three times if the quoted top-up fee is larger than that buffer. Each route fee must stay at or below `maxFeePerOperationUsd`; it does not increase dust `grossUsd` or expected destination dust output. Funding chains can be selected separately with `nativeGasFundingChainIds`; they may fund gas top-ups without being scanned as dust source chains, and they are bound into the preview intent and policy scope before execution. The public shape never includes wallet addresses, raw balances, quote identifiers, or provider diagnostics.
- `preview.steps[type=native_bridge]`: uses `sellAmountHuman` for the verified fee-adjusted native token amount to bridge after preserving `nativeGasReserveUsd`, applying `nativeSweepPercent`, and estimated route fees on the source chain. If fee estimates do not stabilize enough to preserve the source-chain reserve, `nativeSweepPercent` is `0`, the destination already meets `destinationNativeTargetUsd`, or the fee-adjusted bridge value is below `nativeMinBridgeUsd`, the bridge appears in `preview.skipped[]` instead of `preview.steps[]`.
- `preview.skipped[].diagnosticCode`: required bounded machine-readable reason in the `/contract` `sweepPreviewSkip` schema for local UI rendering. `preview.skipped[].admission` is required and is either `TECHNICALLY_UNAVAILABLE` for missing quote, gas, fee, route, profitability, balance, or policy blockers, or `HARD_BLOCKED` for dangerous/explicitly non-executable risk blockers. Values include `risk_not_executable`, `balance_raw_unavailable`, `balance_zero_raw`, `no_quote_insufficient_native_gas`, `no_quote_unavailable`, `quote_not_requested`, bounded Agent Wallet quote buckets `no_quote_agent_wallet_unavailable`, `no_quote_agent_wallet_timeout`, `no_quote_agent_wallet_rate_limited`, `no_quote_route_unsupported`, `no_quote_liquidity_unavailable`, `no_quote_agent_wallet_identity_unverified`, `no_quote_agent_wallet_validation_failed`, `no_quote_agent_wallet_amount_validation_failed`, `no_quote_agent_wallet_source_amount_validation_failed`, `no_quote_agent_wallet_destination_amount_validation_failed`, `no_quote_agent_wallet_token_validation_failed`, `no_quote_agent_wallet_option_validation_failed`, `no_quote_agent_wallet_route_validation_failed`, `no_quote_agent_wallet_fee_validation_failed`, `no_quote_agent_wallet_fee_usd_validation_failed`, `no_quote_agent_wallet_network_fee_validation_failed`, `no_quote_agent_wallet_network_fee_amount_validation_failed`, `no_quote_agent_wallet_network_fee_symbol_validation_failed`, `no_quote_agent_wallet_network_fee_shape_validation_failed`, `no_quote_agent_wallet_gas_breakdown_validation_failed`, `no_quote_agent_wallet_fee_token_validation_failed`, `no_quote_agent_wallet_slippage_validation_failed`, `no_quote_agent_wallet_output_validation_failed`, `no_quote_agent_wallet_quote_handle_missing`, `no_quote_agent_wallet_command_exception`, `no_quote_agent_wallet_command_failed`, and `no_quote_agent_wallet_failed`, `not_profitable`, `policy_scope`, policy dust buckets `policy_dust_min`, `policy_dust_max`, `policy_not_dust`, legacy `policy_zero_balance`, `policy_fee_cap`, `policy_sweep_cap`, `policy_native_reserve_protected`, legacy `policy_native_gas_top_up`, native gas top-up subdiagnostics `policy_native_gas_top_up_quote_unavailable`, `policy_native_gas_top_up_funding_reserve`, `policy_native_gas_top_up_sweep_cap`, `policy_native_gas_top_up_fee_cap`, `policy_native_gas_top_up_route_quality`, `policy_native_gas_top_up_scope`, plus `policy_route_quality`, `policy_other`, `execution`, `unsupported_destination_native`, and `unsupported`. New preview generation populates this field from bounded machine `diagnosticCode` values first; sanitized reason parsing is a legacy fallback and cannot override the machine code. The field does not expose token amounts, quote IDs, polling IDs, transaction hashes, raw Agent Wallet output, or provider diagnostics.
- `no_quote_agent_wallet_candidate_set_validation_failed` is also a bounded Agent Wallet quote bucket for malformed, empty, or otherwise unbindable all-quotes candidate sets; it exposes no raw quote candidates or quote handles.
- `preview.skipped[].diagnosticCode` native gas top-up subdiagnostics distinguish the blocker class without exposing raw provider output: executable top-up quote unavailable, funding-chain reserve shortfall after buffered top-up and fees, fee cap, route-quality tolerance, or policy/source-chain scope.
- CLI live-readonly quote summaries expose `previewHash`, `tokenRegistryHash`, `slippagePercent`, and `maxSlippagePercent`; split multi-source quote summaries also expose bounded `previewHashesByChain` keyed only by chain id. They include aggregate `gasPaymentModeCounts`, `feeUsdCoverageCounts`, `gasSponsoredStepCount`, and `gasPaymentUnavailableStepCount` so native, gas-included, and 7702 gasless routes can be verified without exposing fee-token identity, quote handles, or raw quote data. Routed main CLI Preview/execute calls require explicit `--sweep-mode` or `SWEEP_DUST_SWEEP_MODE`; only preflight may use the internal diagnostic fallback. The optional `--max-slippage` / `--max-slippage-percent` aliases bind the same maximum into the Preview settings and do not enable execute; `--destination-chain-id` and `--max-fee-per-transaction-usd` are equivalent user-facing aliases for the reviewed destination and per-operation fee cap. `--destination-symbol` is validation-only for both main CLI and live-readonly routes: it must match the selected destination chain native token, and the canonical native symbol is bound into Preview/consent. `--custom-only` is the CLI equivalent of `SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM=true`. Unknown live-readonly flags, duplicate aliases, and missing values fail before wallet access. CLI live-readonly and controlled live-execute summaries expose only aggregate `skippedCodeCounts`, `skippedDiagnosticCounts`, `skippedSymbolCodeCounts`, `skippedSymbolDiagnosticCounts`, `skippedSymbolReasonCounts`, `skippedChainDiagnosticCounts`, and `skippedChainReasonCounts` for skipped routes. CLI live-readonly summaries may also expose `blockedGroups`, a compact bounded grouping by `diagnosticCode` with only `code`, `count`, sanitized `symbolCounts`, positive EIP-155 `chainCounts`, and optional safe `nextAction`. CLI live-readonly also exposes `reviewCandidates` with only `count`, sanitized `symbolCounts`, and positive EIP-155 `chainCounts` for `risk_not_executable` routes that need token-registry review. Inventory-only scans may defer missing raw balance evidence until the explicit quote Preview; these rows remain non-executable and use the bounded `deferredUntilQuote` bucket with `select_token_and_run_quote_preview`. Safe-only quote Preview resolves raw balances for curated candidates and leaves unknown candidates non-executable at the risk gate; include-unknown candidates that can become executable and every execute path still require fresh resolved raw balances. Other raw-balance buckets are `decimalsUnavailable`, `decimalsAndBalanceOfUnavailable`, `balanceOfUnavailable`, `metadataResolverUnavailable`, `displayedAmountRoundsToZero`, and `readOnlyRawBalanceUnavailable`, with bounded recovery actions. When quote creation is unavailable or intentionally not requested, CLI live-readonly may include bounded `quoteUnavailableNextActions`. Controlled live-execute no-step summaries may include the same aggregate categories, but deferred inventory evidence cannot authorize execution. Controlled live-execute execution summaries expose only binding booleans and counts such as `previewBindingVerified`, `previewBindingChainCount`, and `tokenRegistryBindingVerified`; they do not return preview hashes, per-chain preview hashes, or token registry hashes. Public reports do not expose token addresses, raw skip reasons, quote IDs, polling IDs, transaction hashes, calldata, or raw Agent Wallet output.
- Controlled live-execute custom multi-source summaries include bounded chain-sequence fields: `successfulChainCount`, `failedChainCount`, `failedChainIds`, and `chainExecutionCount`. Each source chain is previewed and executed under its own reviewed preview hash, token-registry hash, policy binding, route/cap/slippage/native-reserve binding, and job entry before the next chain is attempted. Chains with no executable steps are skipped in the aggregate summary. A failure on one selected source chain is recorded in the safe chain counters and the next source chain may still be attempted, so one failed chain does not turn the request into a monolithic all-chain failure.
- Controlled live-execute reports `ok: true` only when `executionStatus` is `completed` and `postExecutionPreviewVerification` is `no_prior_dust_steps`. `single-destination` canaries also require `destinationNativeBalanceVerification: "increased"`; `per-chain-native` reports that field as `"not_applicable"`. The bounded `canaryVerification` is one of `verified`, `not_completed`, `destination_balance_unavailable`, `destination_balance_not_increased`, `post_execution_preview_unavailable`, or `executed_dust_still_planned`. Raw balances, token addresses, quote ids, polling ids, transaction hashes, and provider diagnostics are never returned. Agent Wallet `COMPLETED` alone is insufficient evidence of canary success.
- Execution refreshes selected token raw balances, current USD values, safety/adaptive risk evidence, and native balances used by gas top-ups or native bridges before revalidating reviewed steps as MetaMask Agent Wallet `quoteId`-only. Source-token service/relay fees and native network fees are repriced before submission; unknown fee identity, missing valuation evidence, or upward fee drift fails closed. Native routes must still cover the reviewed sell amount, estimated fee, and protected reserve; scanner-supplied raw native amounts are checked exactly. Dust token swaps may be zero-net only when the reviewed `minNetProfitUsd` is `0`; a positive `minNetProfitUsd` still blocks routes below that minimum, and every route remains bound by the per-operation fee cap. Missing or reduced balances, changed decimals, current per-token value overshoot, selected-route value drift from the reviewed Preview, lost net benefit against the reviewed minimum, new non-executable risk evidence, raw transaction calldata fields, expired quotes, unsafe or duplicate quote IDs, non-Agent-Wallet providers, chain/token/amount mismatches, invalid native route shapes, gas top-ups whose target is not a selected source chain, native surplus bridges whose destination is not the final policy chain, and recomputed per-operation fee-cap violations fail closed before `executeQuote`.
- Safe-only quote Preview may defer raw resolution for unknown tokens that the risk gate will keep non-executable. Curated candidates, include-unknown candidates admitted by positive evidence, and every execute revalidation still require fresh raw balance evidence before quote or submission.
- `SWEEP_DUST_AGENT_WALLET_ADAPTER=native` is a host-injected typed client boundary. It remains quote-handle-only: injected clients that expose raw signing, provider request, transaction sending, or calldata execution methods are rejected before wallet status, quote, or execution methods are called. Native quote handles are accepted only when the returned source symbol, destination symbol, source chain, destination chain, human amount, slippage, expected raw output, minimum raw output, and fee USD metadata are bounded and match the request economics, and native pending requests must use a known Agent Wallet lifecycle status before entering planning, execution, or recovery. Quote and pending-request handles that include own, inherited, or nested raw execution payload fields such as calldata, calls, transaction requests, user operations, authorization lists, target, spender, recipient, permit, value, or transaction hash are rejected before they can enter planning, execution, recovery, or audit surfaces.
- `policy`: computed sweep policy.
- `balances`: scanned dust balances.
- The internal executable plan, Agent Wallet quote IDs, and raw quote output are not returned by the public preview response. Execution recomputes the local backend plan from the reviewed settings and preview intent.

### `POST /skills/sweep-dust/preview`

Builds the same quote-mode preview as `POST /sweeps/preview`, but returns a compact Agent Wallet Skill response instead of the full browser-oriented preview payload. It is read-only and non-executing.

Request summary:

- Same settings as `POST /sweeps/preview`.

Response summary:

- `skill`: fixed descriptor for the `sweep-dust` Skill, including `executionBoundary: "metamask-agent-wallet"` and the intended flow: inventory scan, preview, bounded consent, chain-by-chain execution.
- `summary`: compact agent-facing preview facts: sweep mode, source chains, destination chain/symbol only for `single-destination`, selected dust USD, `maxTotalOutflowUsd` from `preview.guardModePolicy.recommendedOutflowLimitUsd`, estimated fees USD, expected net USD, `serviceFeeStatus` (`enabled: false` and zero Sweep Dust service fee), `executableStepCount`, `operationCount`, `quotePlanReady`, `executionAuthorityVerified`, `submissionReady`, the deprecated compatibility alias `executionReady`, `executionGroupCount`, blocked count, grouped blockers, bounded `expectedResult`/`recommendedAction`, top skipped diagnostic counts, caps, applied/max slippage, and native gas reserve. The count-only `skippedByCategory` map uses the fixed public categories `danger`, `noBalance`, `noGas`, `providerUnavailable`, `noRoute`, `noLiquidity`, `unsupportedToken`, `malformedQuote`, `feeCap`, `notProfitable`, `policy`, `execution`, and `other`; compact runtime output accepts only those keys with positive safe-integer counts. `quotePlanReady` means only that a complete quoted plan is available. Clients must enable submit controls only when `submissionReady` is true; `executionReady` aliases `quotePlanReady` for compatibility and must never enable submission by itself. The retained Preview and its one-time consent cover the complete batch, not one asset at a time. The inventory-selection response remains display-bounded to 50 rows and below 32 KB; after selection, advanced Preview `assetPreview` includes every selected and blocked asset through the shared 512-row inventory cap without silent truncation and remains below 400 KB. Applied and max slippage are equal in the ordinary flow. `recommendedAction` distinguishes quoted plans, authority blockers, fee-only blockers, MetaMask quote coverage blockers, and safety/evidence blockers without exposing token-level data, preview hashes, registry hashes, token addresses, or quote handles.
- `advanced`: redacted operator details for review and recovery. Selected `assetPreview` rows may include chain, symbol, exact human sell amount, deterministic address-free `tokenFingerprint` for a sold ERC-20, expected/minimum receive amounts, route type/provider and safe route-selection metadata, `requiresApproval`, applied and maximum bound slippage, estimated fee, and a safe gas-payment summary when present. Same-symbol tokens are distinguishable by fingerprint; no full token address is returned. It may also include bounded diagnostic buckets, blocked-reason explanations, and source-native fallback counts. It never exposes token addresses, quote IDs, polling IDs, transaction hashes, calldata, raw Agent Wallet output, raw reasons, quote/route/source-asset hashes, raw source amounts, or provider payloads.
- `inventoryParity` (optional): redacted aggregate inventory coverage summary when the scanner can report Agent Wallet balance inventory counts. It includes only counts, grouped blocker categories, bounded diagnostic detail buckets, aggregate inventory coverage explanation, and aggregate blocker explanations with recommended next actions. Raw-balance diagnostic details may distinguish `decimalsUnavailable`, `balanceOfUnavailable`, `metadataResolverUnavailable`, `displayedAmountRoundsToZero`, and `readOnlyRawBalanceUnavailable`; it never includes token addresses, symbols, wallet addresses, raw reasons, quote ids, polling ids, transaction hashes, calldata, approvals, or provider payloads.
- `consent`: exact bounded consent object the agent should show before execution. It binds source chains, destination chain/symbol when applicable, the retained `maxTotalSweepUsd` total-outflow ceiling, max per token, per-operation fee cap, applied/max slippage, native reserve, adaptive mode, `executionBoundary: "metamask-agent-wallet"`, and `executionProvider: "metamask-agent-wallet"`. Preview hash, token-registry hash, disabled service-fee defaults, and retained quote handles remain bound internally through the encrypted local Preview session and signed preview intent; they are not shown as ordinary Skill consent settings. The actual selected Preview value is also shown in `summary.caps.selectedPreviewValueUsd`.
- `previewIntent`: public Skill preview intent surface with `expiresAtUnixSeconds` and a local encrypted-session binding marker. Because MetaMask Agent Wallet CLI `8.0.0` does not always expose an authoritative provider quote expiry, quote-backed Preview sessions use a five-minute local freshness maximum and are capped at the earliest retained quote deadline; inventory-only sessions remain capped at ten minutes. This deadline is a local fail-closed maximum, not a promise that the provider will accept a quote until that instant. Ordinary output does not expose the internal signed payload, preview hash, registry hash, backend instance, or local session handle; a UI/Skill transport may retain an opaque token in process memory for automatic submission and operator disambiguation. Execution must submit that retained token plus fresh explicit `EXECUTE_REAL_SWAPS` consent to `POST /skills/sweep-dust/execute`.

This endpoint intentionally does not return the internal executable plan, quote ids, raw Agent Wallet output, calldata, approvals, router payloads, provider requests, polling ids, transaction hashes, or execution-provider fallback. It is a Skill-friendly contract over the existing backend preview pipeline, not a separate execution path.
### `POST /skills/sweep-dust/execute`

Submits a real sweep job from the Skill flow. This endpoint does not execute directly; it validates the Skill consent object and then submits the existing `POST /jobs` background runner.

Request summary:

- Same sweep settings as `POST /skills/sweep-dust/preview`.
- `idempotencyKey`: required stable key for this confirmed Skill execution attempt.
- `previewIntentToken`: required opaque Skill token from a fresh Skill preview. The server resolves it to the retained internal signed Preview intent, which must still match the reviewed settings, active token registry hash, current backend process, and reviewed preview hash.
- `consent`: required object returned by `POST /skills/sweep-dust/preview`. The server verifies that the consent object exactly matches the submitted route/caps/applied slippage/max slippage/native reserve/adaptive mode, active token registry hash, and reviewed preview hash before job submission.
- `waitForMfa`: optional boolean for background runner behavior.

Consent mismatch errors expose only a bounded known binding field. Unknown nested consent fields are reported by count only; neither expected nor received consent values are returned.

Response summary:

- `skill`: fixed `sweep-dust` descriptor with `executionBoundary: "metamask-agent-wallet"`.
- `job`: public background job summary. It omits idempotency keys, preview intent hashes, token registry hashes, quote ids, polling ids, transaction hashes, wallet addresses, and raw errors.
- `execution`: agent-facing chain-by-chain submission metadata: `model: "chain-by-chain"`, `scanConcurrency: 1`, selected source chains, destination chain/symbol only for `single-destination`, `progressSurface: "job"`, `completionSemantics` (`pendingIsSuccess: false`, pending `queued`/`running`/`awaiting_mfa`, terminal `completed`/`failed`/`cancelled`, `recoverySurface: "job-diagnostics"`), and the next action for tracking progress. It contains no quote ids, polling ids, transaction hashes, preview intent hashes, token registry hashes, calldata, raw Agent Wallet output, or provider payloads.

Execution guard:

- `consent.executionBoundary` must be `metamask-agent-wallet`.
- `consent.requiredConsent` must be `EXECUTE_REAL_SWAPS`.
- Preview hash and token-registry hash are verified from the retained local session and internal signed Preview intent; they are not user-entered Skill consent fields.
- Route/cap/base-slippage/max-slippage/native-reserve/adaptive-mode consent fields must match the normalized submitted settings exactly.
- `sweep_reasoning_gate` runs before execute submission. It rechecks preview hash, token registry hash, route/cap/slippage/native-reserve/adaptive binding, and validates the recomputed executable plan as MetaMask Agent Wallet quote-id-only: no raw calldata, raw transaction object, provider request, non-Agent-Wallet provider, expired quote, or unsafe route can reach `executeQuote`. The gate returns only `ALLOW`, `BLOCK`, or `UNCERTAIN` with bounded checks and reason codes; only `ALLOW` may reach `executeQuote`. `BLOCK` and `UNCERTAIN` create a sanitized policy audit event containing no hashes, identifiers, calldata, or raw Agent Wallet diagnostics.
- For multi-source chain-by-chain execution, each current chain preview must match the corresponding reviewed aggregate preview fragment before that chain can submit `executeQuote`; route/economic drift fails closed.
- Preview intent replay, active job, unsafe quote-provider, storage hardening, and SQLite execution guards are inherited from the existing `/jobs` path.

This endpoint is a Skill-friendly submission contract over the existing chain-by-chain background execution path. It does not accept quote ids, calldata, approvals, router payloads, provider requests, raw transaction objects, or execution-provider fallback from the caller.
### `POST /sweeps/preflight`

Runs a fast local safety checklist before submitting a real sweep job. It does not scan balances, request quotes, create jobs, or execute swaps.
Agent Wallet status reads inside preflight use the same bounded timeout as `GET /agent-wallet/status`.

Request summary:

- Same settings as `POST /sweeps/preview`.
- `previewIntentToken`: optional token returned by a fresh preview. When present, the endpoint validates the token against submitted settings and expiry.

Response summary:

- `ready`: true only when no blocking checks failed. The current mandatory `execution-authority` check fails closed, so real-execute preflight remains `ready: false` until an independently signed complete Agent Wallet bundle manifest is verified.
- `generatedAtUnixSeconds`: server timestamp for this checklist result.
- `durationMs`: approximate local runtime for the preflight checklist.
- `tokenRegistryHash`: SHA-256 of the active token registry used for this preflight checklist.
- `quoteProviders[]`: safe MetaMask Agent Wallet provider status summary. The current provider is `configured: true`, `enabled: true`, and `executionMode: "quote-only"`; these fields describe read-only quote availability and do not grant execute authority. Credential values are never returned.
- `checks[]`: status rows for `execution-authority`, `agent-wallet`, `storage`, optional `token-registry`, `quote-providers`, `preview-intent`, and `active-job`. The current `execution-authority` row is blocking even when quote capability and wallet-state checks pass.
- `token-registry`: included for real execute readiness by default; blocks when the active registry signature is not verified or executable registry entries are missing explicit governance metadata for every real execution.
- `checks[].tokenRegistryHash`: included on `preview-intent` checks when the signed token was bound to a registry hash.
- `checks[].recoveryAction` and `checks[].recoveryHint`: included on active-job blockers so the UI can explain whether to wait, approve MFA, or inspect audit logs.
- `activeJobDiagnostics`: protected preflight-only active job diagnostics for UI recovery when the active-job lock blocks a new submission. `409 ACTIVE_JOB_EXISTS` and `409 PREVIEW_INTENT_REPLAYED` responses still expose only the safe job summary.
- `blockers[]`: user-visible reasons that currently block real job submission.
- `warnings[]`: non-blocking issues reserved for future checks.

The `preview-intent` check also detects already consumed preview tokens using the local job store. The bundled UI calls this endpoint immediately before `POST /jobs`. If `ready` is false, it renders the checklist and does not create an idempotency key or submit a background job.
After `POST /jobs` accepts a background job, the browser may be closed and reopened later against the same local backend. The local machine, backend process, SQLite state, configured `MM_HOME`/`MM_CLI_PATH`, and Agent Wallet session must remain available for polling, MFA recovery, and terminal status updates.
If Agent Wallet status is unavailable or times out, preflight returns `200` with `ready: false`, `blockers` containing `Agent Wallet status is unavailable`, and the `agent-wallet` check set to `block`. This is a normal blocked checklist, not an HTTP error.
If `SWEEP_DUST_STORAGE_KIND` is unsupported, preflight returns `200` with `ready: false`, a `storage` check set to `block`, and no job is created.
If `SWEEP_DUST_STORAGE_KIND` is not `sqlite`, preflight returns `200` with `ready: false`, `Real execution requires SWEEP_DUST_STORAGE_KIND=sqlite`, and no job is created. Atomic-state and JSONL are for quote, dry-run, legacy, or local inspection flows, not real execution.
If the active registry signature is not verified while signed-registry enforcement is enabled, preflight returns `200` with `ready: false`, `Real execution requires a verified signed token registry`, and no job is created. Preflight may be relaxed for local diagnostics, but real execution cannot be relaxed.
If executable registry entries rely on implicit safe defaults or lack explicit risk reasons while signed-registry enforcement is enabled, preflight returns `200` with `ready: false`, `Real execution requires governed executable token registry metadata`, and no job is created.

Protected local API routes are rate limited per process and client address. The default limit is 120 requests per minute and can be changed with `SWEEP_DUST_PROTECTED_RATE_LIMIT_PER_MINUTE`. The server uses a generated per-process local API token unless `SWEEP_DUST_API_TOKEN` is configured; configured tokens must be at least 32 characters with no whitespace.

### `POST /sweeps/execute`

Runs execute mode synchronously and returns the pipeline result. This endpoint requires explicit consent and should be treated as a real swap path.
It requires `SWEEP_DUST_STORAGE_KIND=sqlite`; non-SQLite storage is rejected before reserving preview intent tokens or starting the runner.
After atomic Preview reservation, it acquires the renewable execution lease, starts heartbeat, and passes only leased job, status, and Agent Wallet bindings to the execute pipeline. Recovery and stale cancellation cannot overlap the wallet-changing section; release runs in `finally`.

Request summary:

- Same settings as `POST /sweeps/preview`.
- `consent`: required exact value `EXECUTE_REAL_SWAPS`.
- `previewIntentToken`: required token returned by a fresh `POST /sweeps/preview` for the retained reviewed settings and reviewed preview hash. It can create only one real execution.
- `waitForMfa`: optional boolean; defaults to `false`.
- `includeRaw`: optional boolean; defaults to `false`.
- `idempotencyKey`: optional and validated if present.

Response summary:

- `mode`: `execute`.
- `execute`: `true`.
- `preview`, `policy`, and `balances`. The execute response intentionally omits the internal `plan`, executable `quoteId` fields, and raw quote output.
- `agentWallet`: safe readiness summary with `authenticated`, `walletMode`, `tradingMode`, `executionReady`, and `blockers`. Raw `authStatus` and `initShow` command output is not returned.
- `executionResult`: public execution summary with status, `transactionHashCount`, `userOperationHashCount`, `quoteIdCount`, `pollingIdCount`, `skippedCount`, `errorCount`, boolean `has*` fields, and optional `finalDestinationAmountObserved: true`. Top-level `completionEvidence` reports `"agent_wallet_terminal"` only for a completed result without hashes; partial, pending, broadcasted, or MFA states without hashes report `"none"`. Internally, a completed `swap` or ERC-20 `bridge` also requires an exact read-only source-token `balanceOf` at or below `beforeBalanceRaw - sellAmountRaw`; unavailable or unchanged evidence fails the job with a bounded post-balance code. Every cross-chain operation whose reviewed output is native captures the exact destination native balance before submit and requires a fresh strict increase after terminal wallet status. Each sequential check is fresh: mutable token balances are never retained in the metadata TTL cache. The runtime first asks the active Agent Wallet for an exact fresh token `amountRaw` and falls back to bounded RPC `balanceOf`; concurrent identical RPC reads may share only their in-flight promise. When execute returns per-asset evidence, `executionResult.outcomeSummary` reports sanitized `completed`, `submitted`, `failed`, and `skipped` asset outcomes, target native assets by chain, estimated source USD, estimated fees by source chain, bounded submitted/not-completed asset reason codes, bounded failed asset reason codes, and bounded skipped asset reason codes. Destination reconciliation internals map to distinct public codes for an unavailable pre-submit balance check, an unavailable post-submit verification, and terminal status without confirmed destination funds; the post-submit messages explicitly tell the user not to resubmit yet. It does not expose token addresses, quote IDs, polling IDs, transaction hashes, raw Agent Wallet output, raw final destination amounts, calldata, or raw error text. `receivedAssets[].amountEvidence: "agent_wallet_terminal"` remains a public redacted label; internal completion additionally requires every applicable source and destination balance check. For the known safe `native_gas_top_up_not_ready` condition, this summary may include `needsAttention: true`, `recoveryAction: "inspect_audit"`, and a recovery hint; it still does not expose the raw execution error array.
- `audit`: sanitized audit events recorded for the sweep. Raw command output and execution identifiers are redacted.
- `job`: public job summary with counts/booleans when a job store is available.

The synchronous execute response does not return raw Agent Wallet diagnostics, raw quote IDs, polling IDs, transaction hashes, raw execution errors, or the full internal plan. Those identifiers remain only in local storage for recovery and audit internals.

If another job is already `queued`, `running`, or `awaiting_mfa`, the endpoint returns `409 ACTIVE_JOB_EXISTS` before starting another execution.

If preview or planning produces no executable steps, the endpoint returns `400 NO_EXECUTABLE_STEPS` instead of recording a completed empty sweep.

If the retained reviewed plan or Preview is absent, expired, mismatched, or fails fresh account, balance, risk, registry, fee/slippage, route, chain, or lease checks, the endpoint returns a bounded error instead of requoting or executing under stale consent.

### `POST /jobs`

Submits a background execute job and returns immediately.
It requires `SWEEP_DUST_STORAGE_KIND=sqlite`; non-SQLite storage is rejected before creating a job.

Request summary:

- Same settings as `POST /sweeps/preview`.
- `idempotencyKey`: required stable key for one user-confirmed attempt.
- `previewIntentToken`: required token returned by a fresh `POST /sweeps/preview` for the retained reviewed settings and reviewed preview hash. It can create only one new background job.
- `consent`: required exact value `EXECUTE_REAL_SWAPS`.
- `waitForMfa`: optional boolean; defaults to `false`.
- `includeRaw`: optional boolean; defaults to `false`.

Success response:

- Status: `202`.
- Body: `{ "job": { ... } }`.
- New jobs start as `queued`; the async runner updates them to `running`, `awaiting_mfa`, `completed`, `failed`, or `cancelled`.
- Only an actual Agent Wallet `AWAITING_MFA` state maps to `awaiting_mfa`.
  `PENDING`, `BROADCASTED`, and `APPROVED` remain `running`; none is success.
  Partial results with errors map to `failed`. Partial results without errors
  remain `running` unless a persisted checkpoint proves the MFA state.
- Recovery can confirm the current Agent Wallet request without completing the whole sweep. A recovered source chain increments `chainExecutionCompletedCount`; the job reaches `completed` only when `chainExecutionRemainingCount` is `0`. Otherwise it stays active as `running` for the remaining source chains.
- New execution checkpoints persist the immutable step type, the exact source-token post-balance binding for `swap`/ERC-20 `bridge`, and the exact pre-submit destination-native balance for applicable cross-chain operations. Recovery does not credit a step until bounded read-only checks prove the reviewed source reduction and destination increase. Missing, unavailable, malformed, unchanged, or non-increased evidence terminates the local job as `failed`; it never triggers another quote or submission.
- A possible broadcast followed by an indeterminate command result is recorded as
  `submission_state_unknown`. This is not terminal success and cannot be retried
  automatically; reconcile persisted wallet/request and balance evidence first.

Idempotency behavior:

- If `idempotencyKey` already exists with the same preview intent, the existing job is returned and no new execute flow is started.
- If `idempotencyKey` already exists with a different preview intent, the API returns `409 IDEMPOTENCY_KEY_CONFLICT` with a safe job summary only.
- If a different `idempotencyKey` tries to reuse a preview intent token that already created a job, the API returns `409 PREVIEW_INTENT_REPLAYED` with a safe job summary only.
- If another job is active and the key is different, the API returns `409 ACTIVE_JOB_EXISTS` with a safe job summary only. Active-job conflict summaries may include aggregate `chainExecution*Count` progress fields; they do not include route settings or internal identifiers.
- If no active job exists and the key is new, a new `sweep-${Date.now()}` job is created.

### `GET /jobs`

Requires `X-Sweep-Dust-Token`. Returns all persisted jobs sorted by most recent update first.

Job summaries expose only safe execution evidence: status, completion-evidence level, counts, chain progress, optional bounded failure category, and optional `outcomeSummary` when the background executor recorded per-asset outcomes. The job `outcomeSummary` has the same sanitized shape as synchronous `executionResult.outcomeSummary` and omits token addresses, quote IDs, polling IDs, transaction hashes, raw Agent Wallet output, calldata, raw per-asset reasons, and raw error text. Optional `reason` fields are fixed or sanitized user-facing copy derived from bounded reason codes, not provider diagnostics.

Response:

```json
{ "jobs": [] }
```

### `GET /jobs/active`

Requires `X-Sweep-Dust-Token`. Returns the most recently updated active job and diagnostics, or `null` fields when no job is active.

Response summary:

- `job`: active job or `null`.
- `diagnostics`: active job diagnostics or `null`.

Diagnostics include age, seconds since last update, terminal/active flags, attention flag, recovery action, recovery hint, quote/polling/error counts, and optional `taskActiveHere`. The boolean is true only when the current backend process still owns an in-memory worker for that active job; it does not identify a process or expose a lease. Raw wallet execution identifiers are not returned. After a backend restart, a persisted active job with `taskActiveHere: false` immediately receives bounded status-only recovery guidance and must not be resubmitted while its terminal outcome is unknown; it does not wait for the five-minute stale threshold. Jobs whose local worker is still active retain the ordinary stale guidance: stale `awaiting_mfa` jobs ask for approval and status recovery, while stale `running` jobs with persisted polling ids remain `wait` and require refresh of the saved Agent Wallet request status before retrying.

When a job failed with `native_gas_top_up_not_ready`, diagnostics intentionally return `needsAttention: true` and `recoveryAction: "inspect_audit"` even though the job is terminal. The operator should inspect the sanitized audit log, wait for the bridged native gas to appear on the target chain, rerun Preview, and start a new job. No Agent Wallet request exists to poll because the dependent dust quote was never submitted.

### `GET /jobs/:id`

Requires `X-Sweep-Dust-Token`. Returns a specific job by sweep ID.

Success response:

```json
{ "job": {} }
```

Missing jobs return `404` with `{ "ok": false, "error": "job_not_found" }`.

### `GET /jobs/:id/diagnostics`

Requires `X-Sweep-Dust-Token`. Returns a specific job and diagnostics.

Missing jobs return `404` with `{ "ok": false, "error": "job_not_found" }`.

### `POST /jobs/:id/recover`

Safely resumes local observation of a timed-out or restored MetaMask Agent Wallet job.

The endpoint only uses persisted `pollingIds` and `quoteIds` from the job store:

- Calls MetaMask Agent Wallet request watching for each persisted `pollingId`.
- Calls swap status only after wallet requests are successful: `APPROVED`, `CONFIRMED`, or `COMPLETED`.
- Acquires a renewable SQLite execution lease before scheduling or calling MetaMask Agent Wallet. A live lease owned by execute returns `409 RECOVERY_NOT_POSSIBLE` without wallet calls; after expiry, recovery takes ownership atomically and the stale owner can no longer renew, call the wallet, emit audit events, or update the job. Terminal jobs cannot acquire or update through a lease, and the wallet binding rejects calls after a terminal transition; the current owner may renew only for bounded terminal audit cleanup. Each leased job update verifies ownership, renews the unexpired lease, and writes the non-terminal job in one SQLite transaction.
- Verifies every persisted source-token and destination-native balance binding after terminal wallet status and before crediting recovery completion.
- Never requests a new quote.
- Never calls quote execution again.
- Emits only operation counts, chain IDs, and bounded `post_execution_balance_unavailable` / `post_execution_balance_not_reduced` reason codes when this verification fails; token addresses and raw balances remain local persisted state and are not returned.

Success response:

- Status: `202` when recovery work is scheduled in the background.
- Status: `200` when the job is already terminal.
- Body: `{ "job": { ... }, "diagnostics": { ... }, "scheduled": true|false }`.

Active jobs without persisted `pollingIds` return `409 RECOVERY_NOT_POSSIBLE`; the user should inspect the audit log before retrying manually.

### `POST /jobs/:id/cancel-stale`

Cancels only the local job record for a stale `queued` or `running` job that has no persisted MetaMask Agent Wallet `pollingIds`.

This endpoint is an unblock tool for local state only:

- It does not cancel an external wallet request.
- It does not request a new quote.
- It does not execute or retry a swap.
- It atomically refuses cancellation while an unexpired execution lease owns the job.
- It should be used only after inspecting diagnostics and audit events.

Success response:

- Status: `200`.
- Body: `{ "job": { ... }, "diagnostics": { ... }, "cancelled": true }`.

Optional request body:

- `reason`: string up to 256 characters. Longer values return `400 INVARIANT_FAILED`.

Jobs that are not stale enough, are already terminal, are `awaiting_mfa`, have persisted submission evidence, or are protected by an unexpired execution lease return `409 STALE_JOB_CANCEL_NOT_ALLOWED`.

### `GET /sweeps/:id/audit`

Requires `X-Sweep-Dust-Token`. Returns a public, sanitized audit view for a sweep ID from the configured local storage backend. The default backend is the atomic `.sweep-dust/state.json` file for non-execute local flows; real execution requires transactional SQLite with `SWEEP_DUST_STORAGE_KIND=sqlite` and `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY`, and legacy JSONL audit files are available with `SWEEP_DUST_STORAGE_KIND=jsonl`. Audit metadata redacts wallet execution identifiers, raw output, API keys, bearer tokens, private keys, public key material, and credential-shaped nested values.

The persisted audit state can contain operational metadata needed for recovery, but the HTTP response redacts wallet execution identifiers and raw output fields such as quote IDs, polling IDs, transaction hashes, stdout, stderr, raw command output, API keys, tokens, mnemonics, passwords, and private keys.

Native gas top-up readiness audit events may preserve safe scalar metadata such as `sourceChainId`, `targetChainId`, `attempt`, `maxAttempts`, `delayMs`, `requiredUsdValue`, and `currentUsdValue` so the operator can see which route leg is waiting without exposing wallet execution identifiers.

Response:

```json
{ "sweepId": "sweep-id", "audit": [] }
```

## Route Parameter Shape

Job, diagnostics, recovery, stale-cancellation, and audit endpoints validate `:id` before local store lookup. The value must match `^[A-Za-z0-9._-]{1,96}$`; unsafe characters, encoded separators, or excessive length return `400 INVARIANT_FAILED` with `field: "sweepId"`.

## Public Job Shape

Job read responses include:

- `sweepId`
- `mode`
- `status`
- `transactionHashCount`
- `quoteIdCount`
- `pollingIdCount`
- `errorCount`
- `hasTransactionHashes`
- `hasQuoteIds`
- `hasPollingIds`
- `chainExecutionTotalCount`
- `chainExecutionCompletedCount`
- `chainExecutionFailedCount`
- `chainExecutionRemainingCount`
- `createdAtUnixSeconds`
- `updatedAtUnixSeconds`

Public job responses expose compact recovery state only: status, timestamps, chain-by-chain progress counters, and counts/booleans for on-chain transaction hashes, executable quote IDs, polling IDs, and errors. `chainExecutionCompletedCount` counts only source-chain steps confirmed completed; pending, broadcasting, and awaiting-MFA states are not success and remain reflected in `chainExecutionRemainingCount`. Raw identifiers, wallet address, route settings, selected comparison providers, token registry hash, idempotency key, and preview intent hash remain in the local persistent store for execution/recovery/audit internals and are not returned by normal job read endpoints.

The machine-readable contract marks public `job`, `jobDiagnostics`, `auditResponse`, and `publicAuditEvent` schemas as `additionalProperties: false`, so generated clients should treat unexpected raw identifier fields as contract violations. `publicAuditEvent.metadata` also names the safe native gas readiness fields (`sourceChainId`, `targetChainId`, `attempt`, `maxAttempts`, `delayMs`, `requiredUsdValue`, and `currentUsdValue`) while still allowing other sanitized metadata keys.

## Error Semantics

- `400 INVARIANT_FAILED`: invalid JSON body shape, missing execute consent, missing or malformed idempotency key, invalid settings, unsupported state, unsigned registry in strict execute mode, or similar validation failure.
- `400 AGENT_WALLET_UNAVAILABLE`: MetaMask Agent Wallet CLI is unavailable or not configured in the current local environment.
- `400 AGENT_WALLET_NOT_READY`: execute mode was rejected before quote or execution because the existing encrypted BYOK wallet is not ready, the runtime unlock is missing, or an expected-address assertion does not match. A server-wallet is not a valid source for this Sweep Dust flow.
- `400 NO_EXECUTABLE_STEPS`: execute mode was rejected because the reviewed plan contains no executable MetaMask Agent Wallet quote IDs.
- `400 AGENT_WALLET_COMMAND_FAILED`: MetaMask Agent Wallet CLI command failed on strict preview or execute paths. `GET /agent-wallet/status` and `POST /sweeps/preflight` fail soft instead.
- `400 AGENT_WALLET_PARSE_FAILED`: CLI output did not contain expected fields on strict preview or execute paths. `GET /agent-wallet/status` and `POST /sweeps/preflight` fail soft instead.
- `400 PREVIEW_INTENT_REQUIRED`: real swap request did not include a preview intent token.
- `400 PREVIEW_INTENT_INVALID`: preview intent is malformed, tampered with, does not match submitted settings, does not match the active token registry hash, belongs to another server process, or no longer matches the recomputed preview.
- `400 PREVIEW_INTENT_EXPIRED`: preview intent has expired; run preview again.
- `400 POLICY_NOT_ACTIVE` or `POLICY_EXPIRED`: computed policy is not valid for execution.
- `400 TOKEN_NOT_ALLOWED`: token is not allowed by policy or registry.
- `400 EXECUTION_FAILED`: execute path failed.
- `403 API_TOKEN_INVALID`: state-changing request or sensitive read request did not include the local API token expected by this server process.
- `403 ORIGIN_NOT_ALLOWED`: request included a non-local `Host` or `Origin` header on a protected local route.
- `429 RATE_LIMITED`: protected local API route exceeded `SWEEP_DUST_PROTECTED_RATE_LIMIT_PER_MINUTE` for this client.
- `409 ACTIVE_JOB_EXISTS`: another `queued`, `running`, or `awaiting_mfa` job exists and the request would start another real execution.
- `409 IDEMPOTENCY_KEY_CONFLICT`: the idempotency key already belongs to a different preview intent; reuse the original request or run a fresh preview with a fresh key.
- `409 PREVIEW_INTENT_REPLAYED`: a different real execution already consumed this preview intent token; run preview again.

Conflict and replay error details expose only `sweepId`, `status`, `updatedAtUnixSeconds`, and optional aggregate `chainExecution*Count` progress fields for referenced jobs. They do not echo idempotency keys, preview intent hashes, registry hashes, wallet addresses, route settings, polling IDs, quote IDs, transaction arrays, or raw errors.
- `409 RECOVERY_NOT_POSSIBLE`: recovery cannot safely continue because the job has no persisted MetaMask Agent Wallet polling ID.
- `409 STALE_JOB_CANCEL_NOT_ALLOWED`: local stale-job cancellation preconditions were not met.
- `404 not_found`: route does not exist.
- `404 job_not_found`: requested job ID does not exist.
- `500 INTERNAL_ERROR`: unexpected backend failure.

Error body summary:

```json
{
  "ok": false,
  "error": "human-readable message",
  "code": "ERROR_CODE"
}
```

Some validation errors include extra fields such as `field` or `value`. Conflict and replay errors may include `activeJob` or `existingJob`, but those objects are safe summaries only.
