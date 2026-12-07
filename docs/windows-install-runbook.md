# Windows Operator Runbook

> This runbook is for people operating the project checkout. A normal user installs only the `skills/sweep-dust` directory through a compatible client; they do not need this project checkout, `npm install`, `.env`, a local HTTP server, or a separate Sweep Dust app. The standalone runtime needs a compatible host with Node.js `>=22.18` and MetaMask Agent Wallet CLI.

## Operator Prerequisites

- Windows PowerShell.
- Node.js and npm available to the project. SQLite storage and the reviewed Agent Wallet CLI contract require Node.js `>=22.18`.
- MetaMask Agent Wallet CLI installed and authenticated.
- A dedicated existing-wallet BYOK home directory, for example
  `.mm-home-byok` inside the project checkout. It must not resolve to the
  existing server-wallet `MM_HOME`.

## One-Time Setup

From the project root:

```powershell
npm install
npm.cmd run setup:windows
```

For low-disk maintenance, run `npm.cmd run maintenance:clean` as a dry run first. The apply form `npm.cmd run maintenance:clean -- --apply --json --min-age-hours 8` deletes only allowlisted generated folders and old `.release` artifacts that have not changed for at least eight hours, keeping the newest two per release family. It does not delete wallet/session state, env files, dependencies, compiled runtime, or the installable Skill runtime.

Edit `.env`. The shipped default source-wallet mode is
`existing-wallet-local-bounded`. Do not place `MM_MNEMONIC`, `MM_PASSWORD`, or
other wallet credentials in `.env`; the loader rejects those keys before
applying any value. Do not configure runtime `MM_PASSWORD` until an
independently signed complete Agent Wallet bundle manifest is available; it
must never be stored in `.env`.

```powershell
MM_CLI_PATH=<operator-only absolute path to the reviewed Agent Wallet 8.0.0 package, or leave empty for the standard global installation>
SWEEP_DUST_BYOK_MM_HOME=.mm-home-byok
SWEEP_DUST_EXPECTED_BYOK_ADDRESS=
SWEEP_DUST_AGENT_WALLET_ADAPTER=cli
SWEEP_DUST_STATE_PATH=.sweep-dust/state.json
SWEEP_DUST_STORAGE_KIND=sqlite
SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY=
SWEEP_DUST_SQLITE_PATH=.sweep-dust/state.sqlite
SWEEP_DUST_NATIVE_GAS_RESERVE_USD=0.50
SWEEP_DUST_NATIVE_MIN_BRIDGE_USD=0
SWEEP_DUST_DESTINATION_NATIVE_TARGET_USD=0
SWEEP_DUST_NATIVE_SWEEP_PERCENT=100
SWEEP_DUST_MAX_DUST_USD=100
SWEEP_DUST_MAX_FEES_USD=1
SWEEP_DUST_MAX_SLIPPAGE_PERCENT=10
SWEEP_DUST_SLIPPAGE_PERCENT=
SWEEP_DUST_MAX_EXECUTABLE_QUOTE_DELTA_BPS=0
SWEEP_DUST_AGENT_READ_ONLY_RETRY_DELAY_MS=5000
SWEEP_DUST_LIVE_READONLY_COMMAND_TIMEOUT_MS=30000
SWEEP_DUST_LIVE_READONLY_MATRIX_TIMEOUT_MS=240000
SWEEP_DUST_LIVE_READONLY_ALL_SUPPORTED_SCAN_TIMEOUT_MS=60000
SWEEP_DUST_LIVE_READONLY_ALL_SUPPORTED_SCAN_CONCURRENCY=4
SWEEP_DUST_ERC20_METADATA_TIMEOUT_MS=10000
SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED=true
SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO=true
SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT=SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS
SWEEP_DUST_PRIVATE_CURATION_CANDIDATES_PATH=
SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH=
SWEEP_DUST_TOKEN_CURATION_EVIDENCE_PATH=
SWEEP_DUST_TOKEN_CURATION_REVIEW_PATH=
SWEEP_DUST_TOKEN_CURATION_PROPOSED_REGISTRY_PATH=
SWEEP_DUST_TOKEN_CURATION_MIN_LIQUIDITY_USD=1000
SWEEP_DUST_TOKEN_CURATION_MAX_TAX_BPS=100
SWEEP_DUST_TOKEN_CURATION_PROVIDER_EVIDENCE_PATH=
SWEEP_DUST_TOKEN_CURATION_POSITIVE_EVIDENCE_PATH=
SWEEP_DUST_TOKEN_CURATION_EXTERNAL_LOOKUP_CONSENT=
SWEEP_DUST_TOKEN_CURATION_PROVIDER_TIMEOUT_MS=8000
SWEEP_DUST_DEXSCREENER_BASE_URL=https://api.dexscreener.com/
SWEEP_DUST_GECKOTERMINAL_BASE_URL=https://api.geckoterminal.com/api/v2/
SWEEP_DUST_TOKEN_REGISTRY_PATH=config/token-registry.json
SWEEP_DUST_TOKEN_SAFETY_FEED_PATH=
SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED=false
SWEEP_DUST_GOPLUS_API_TOKEN=
SWEEP_DUST_GOPLUS_BASE_URL=https://api.gopluslabs.io/api/v1/
SWEEP_DUST_GOPLUS_TIMEOUT_MS=2500
SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH=
SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE=true
```

The runtime accepts only the standard global `@metamask/agent-wallet` `8.0.0` package or an explicit absolute `MM_CLI_PATH` that resolves to that exact reviewed package (`6.0.0` and `6.1.3` remain read-only compatible). It never discovers `mm` from `PATH`, the project checkout, or an npx cache. Use the explicit path only for an operator-managed nonstandard installation; do not copy a path from another machine:

```powershell
$env:MM_CLI_PATH='<absolute path to mm.cmd>'
$env:SWEEP_DUST_BYOK_MM_HOME=(Join-Path (Get-Location) '.mm-home-byok')
$env:MM_TELEMETRY_DISABLED='1'
```

Real execution and preflight require `SWEEP_DUST_STORAGE_KIND=sqlite` and `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY` set to the same 16+ character local secret in `.env` and in the current shell. The key encrypts atomic snapshots, `.bak` files, SQLite job/audit JSON payloads, and legacy JSONL job/audit payloads; do not paste it into Agent Wallet commands or demo output. When encryption is enabled after plaintext atomic state already exists, use `npm.cmd run storage:migrate` first as a dry-run, then `npm.cmd run storage:migrate -- --apply` to encrypt readable plaintext active atomic state, `.bak`, and legacy JSONL job/audit lines in place. Real execution and execute preflight block on a missing encryption key, readable plaintext active atomic state/`.bak`/legacy JSONL artifacts, unreadable storage artifacts, persistent atomic locks, orphaned SQLite WAL/SHM without the configured database file, SQLite rollback/master-journal metadata, SQLite sidecar lock/index metadata, corrupt SQLite storage artifacts, and corrupt atomic artifacts. SQLite WAL/SHM metadata beside an existing SQLite database is diagnostic only because active SQLite can legitimately create it; use `npm.cmd run storage:migrate -- --checkpoint-sqlite` to dry-run an explicit checkpoint and `npm.cmd run storage:migrate -- --apply --checkpoint-sqlite` to request `PRAGMA wal_checkpoint(TRUNCATE)` without manually deleting WAL/SHM files. SQLite rollback/master journals, sidecar lock/index metadata, and corrupt SQLite artifacts remain manual-review artifacts; authorized diagnostics still need local filesystem or disk protection.

Keep `SWEEP_DUST_AGENT_WALLET_ADAPTER=cli` for the current local MVP. Any unconfigured native adapter fails closed.

## Agent Wallet Readiness

Real execution also requires verified private permissions on the SQLite storage directory. `doctor` checks this boundary without changing the ACL and blocks if the directory belongs to another untrusted account or the private ACL cannot be verified. From the same Windows account that owns the state, run `npm.cmd run storage:migrate -- --harden-private-acl` first as a dry-run, then `npm.cmd run storage:migrate -- --apply --harden-private-acl` to restrict and verify the directory recursively. The command does not delete, move, or rewrite state and returns only bounded action status. If verification still fails, do not bypass the check or weaken permissions.

If `npm.cmd run doctor` reports Node 20 while `node -v` reports Node 24, the npm lifecycle is still bound to an older Node runtime. For safety-critical checks, run the TypeScript entrypoint directly with the Node 24 binary until the shell PATH/npm shim is fixed:

```powershell
node --import tsx src\doctor.ts
node --import tsx src\liveReadonlyMatrix.ts
```

```powershell
& $env:MM_CLI_PATH doctor --toon
& $env:MM_CLI_PATH auth status --toon
& $env:MM_CLI_PATH init show --toon
```

The project CLI doctor and authenticated local `/doctor` endpoint run this same bounded health check with a 15-second timeout. They expose only `authenticated`, `initialized`, and `compatible` booleans or bounded categories such as `authentication_required`, `backend_unreachable`, `timeout`, and `unavailable`; raw CLI output is never returned. For `authentication_required`, use the Agent Wallet browser login flow, then rerun doctor:

```powershell
npm.cmd run agent-wallet:login
npm.cmd run preflight -- --summary-only
```

`agent-wallet:login` launches interactive MetaMask login with the same local
Agent Wallet profile used by the project runtime. It does not print the profile
path, `.env` values, or wallet address. Do not replace it with a global `mm
login` from another shell profile: that can authenticate a different Agent
Wallet home and leave project Preflight unavailable.

If generic Agent Wallet tooling reports a healthy server-wallet/Guard profile,
leave it intact: that profile is not the source of existing-user assets for
Sweep Dust. Configure a separate BYOK home below. Do not run reset, logout,
wallet selection, or Guard initialization against the existing profile as a
Sweep Dust recovery action.

For `backend_unreachable`, keep the current profile intact, check network/backend availability, and retry. Do not automatically logout, reset, reinitialize, or change wallets for a transient backend failure.

For manual operator diagnostics, invoke only the same reviewed absolute `MM_CLI_PATH` configured for the runtime. Do not run an arbitrary `mm` resolved from another shell profile or `PATH`; it can select a different Node runtime or Agent Wallet home before the local diagnostics begin.

The reviewed runtime is `@metamask/agent-wallet` `8.0.0` on Node.js `>=22.18`. See [the active reviewed CLI contract](goal-v3-agent-wallet-v6.md) for the supported desktop scope and execution boundary. The project runner forces `MM_TELEMETRY_DISABLED=1` for isolated Agent Wallet child commands. If a read-only command emits complete top-level `ok: true` output but keeps an internal handle open, the runner terminates only that completed child after a bounded idle period. Execute commands never use this path. Execute readiness still probes the required machine-readable help contracts before real execution.

If the CLI prints an `update available` warning after `8.0.0`, do
not upgrade during a canary or release run. Treat the warning as informational
until compatibility tests and the Agent Wallet capability audit are updated for
the new exact version.

Required Sweep Dust BYOK readiness:

```text
authenticated: true
walletMode: byok
mnemonicEncrypted: true
```

Run `npm.cmd run agent-wallet:inspect-byok -- --summary-only` before a
read-only scan. It reports only safe match/mismatch state; normal output uses a
short address fingerprint and summary output has no address.

For the existing-wallet flow, initialize a separate BYOK profile locally. Do
not reset, select, or overwrite the current server-wallet profile. Then set the
local execution boundary and exact local address assertion:

```powershell
$env:SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE='existing-wallet-local-bounded'
$env:SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT='I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE'
$env:SWEEP_DUST_EXPECTED_BYOK_ADDRESS='<existing active address>'
```

Authenticate the dedicated profile with `npm.cmd run agent-wallet:login-byok-local`,
then initialize it with `npm.cmd run agent-wallet:init-byok-local`. Both commands
resolve the isolated `SWEEP_DUST_BYOK_MM_HOME`; neither resets or overwrites the
existing server-wallet profile. The interactive CLI owns the login, mnemonic entry,
and encryption prompt. Remove `MM_MNEMONIC` from the shell after initialization.
The wrapper rejects a BYOK home that is canonically equal to, inside, or an
ancestor of the existing Agent Wallet home, including filesystem aliases.
BYOK is local-only evidence, not Guard Mode or production evidence. Encrypted BYOK
remains required for future execute readiness, but swap execution currently
fails before spawn until an independently signed complete Agent Wallet bundle
manifest is verified; the runtime forwards neither `MM_PASSWORD` nor
`MM_MNEMONIC` to child processes. The local acknowledgement is not swap consent:
execution will still require one fresh immutable Preview and its one-time consent
proof after that authenticity blocker is closed. Do not configure a runtime
unlock merely to bypass the current bundle-authenticity blocker.

Initialization and inspection use `SWEEP_DUST_BYOK_MM_HOME` end to end and fail
closed if it resolves to the same profile as `MM_HOME`. Doctor reports only the
safe isolation/readiness result. Current readiness verifies that a non-empty
unlock is configured; it does not yet perform a non-signing wrong-password
probe. An incorrect password therefore remains a safe execute-time blocker and
must never be diagnosed by printing or echoing it.

## Safe Verification

Run these before any live quote or real swap:

```powershell
npm.cmd run build
npm.cmd test
npm.cmd run setup:windows
npm.cmd run storage:migrate -- --help
npm.cmd run storage:migrate
npm.cmd run storage:schema-migrate -- --help
npm.cmd run storage:prune -- --help
npm.cmd run doctor
npm.cmd run doctor -- --offline --summary-only
npm.cmd run chains:audit
npm.cmd run e2e:local
npm.cmd run agent-wallet:quote-shape-probe -- USDC 0.01 8453 ETH 8453 0.5
npm.cmd run e2e:live-readonly
npm.cmd run e2e:live-readonly -- --help
npm.cmd run preview:benchmark-local -- --help
npm.cmd run preview:benchmark-live-readonly -- --help
npm.cmd run e2e:live-readonly -- --sweep-mode single-destination --source-chains all-supported --destination-chains all-supported --dry-run --scan-concurrency 4 --risk-mode include-unknown
npm.cmd run e2e:live-readonly -- --sweep-mode per-chain-native --source-chains all-supported --dry-run --scan-concurrency 4 --risk-mode include-unknown
npm.cmd run e2e:live-readonly -- --sweep-mode per-chain-native --source-chains all-supported --dry-run --scan-concurrency 4 --risk-mode include-unknown --max-duration-ms 180000 --all-supported-scan-timeout-ms 120000 --command-timeout-ms 45000
npm.cmd run security:audit-local
npm.cmd run release:check:structural
npm.cmd run release:manifest
npm.cmd run release:bundle
npm.cmd run release:verify-bundle -- --bundle .release\sweep-dust-agent-wallet-mvp-0.1.0-<timestamp> --root .
npm.cmd run release:sign-bundle -- --bundle .release\sweep-dust-agent-wallet-mvp-0.1.0-<timestamp> --private-key C:\secure\release-ed25519-private.pem
npm.cmd run release:verify-signature -- --bundle .release\sweep-dust-agent-wallet-mvp-0.1.0-<timestamp> --public-key C:\secure\release-ed25519-public.pem
npm.cmd run preflight
```

Run these commands sequentially. Do not run `release:check`, `release:bundle`, or `release:verify-bundle` in parallel with `build`, because `build` cleans and rewrites compiled output under `dist`.

`agent-wallet:quote-shape-probe` is an optional operator-only, compare-only
read. It requires explicit source token, amount, source chain, destination
token, destination chain, and slippage. It uses the
same bounded Agent Wallet adapter as Preview, never invokes a shell, never
executes a quote, and prints only route/shape categories without quote IDs,
addresses, calldata, or raw diagnostics.

Expected:

- `build` passes.
- `test` passes.
- `setup:windows` is idempotent, creates local `.env`, `.sweep-dust`, and `.mm-home` when missing, generates a stable local preview-intent secret on first `.env` creation, and does not log in, quote, execute, or print secrets.
- Runtime-created state, Preview-session, SQLite, atomic-state, and legacy-log paths are automatically restricted to the current Windows user plus SYSTEM/Administrators. This protection does not require a separate daemon or user-facing setup step; reparse points, unprotectable paths, and unverifiable private storage permissions fail closed.
- `storage:migrate -- --help` and `-h` exit before reading or modifying storage, even when combined with `--apply`.
- `storage:backup -- --help`, `storage:verify-backup -- --help`, and `storage:restore-drill -- --help` exit before reading or writing SQLite storage, even when combined with path arguments. `storage:restore-drill -- --input <backup.sqlite> --target <new.sqlite>` accepts only a new dedicated target, re-verifies and fsyncs the published copy, and never activates or replaces the live database. A later cutover requires a stopped backend and separate explicit operator approval.
- Existing legacy SQLite schemas are never upgraded during normal startup. Stop the backend, run `storage:schema-migrate -- --input <state.sqlite> --backup <new-pre-migration-backup.sqlite>`, and keep the backup. The command rejects an existing backup destination, verifies and fsyncs the published versioned snapshot, checks that no writer changed the database before its exclusive lock, and applies the upgrade in one transaction. Failure rolls back the live schema; it never auto-activates a restore.
- Retention is dry-run first. With the backend stopped, inspect `storage:prune -- --input <state.sqlite>` before using `--apply --backup <new-pre-prune-backup.sqlite>`. Apply requires a new verified backup, deletes only bounded old terminal jobs that have no lease row, retains the configured newest terminal jobs, and writes permanent keyed replay tombstones before removal. It never prunes active jobs, leased jobs, or replay tombstones, and it never runs `VACUUM` automatically.
- `storage:migrate` dry-runs by default and returns only action ids, statuses, counts, and safe messages. If the encryption key is missing, readable plaintext active atomic state, `.bak`, legacy job log, and legacy audit log are reported as separate blocked artifact classes with JSONL line counts only. With `-- --apply`, it encrypts readable plaintext active atomic state, `.bak`, and legacy JSONL job/audit lines in place. `-- --harden-private-acl` plans private Windows ACL recovery, and `-- --apply --harden-private-acl` applies and verifies it without exposing paths, owners, SIDs, or raw PowerShell errors. With `-- --checkpoint-sqlite`, it plans a SQLite WAL checkpoint; with `-- --apply --checkpoint-sqlite`, it requests `PRAGMA wal_checkpoint(TRUNCATE)`. It does not read, move, delete, or encrypt corrupt artifacts.
- `doctor` has no `block` checks when the current Node runtime supports `node:sqlite`, Agent Wallet env is configured, the local CLI is discoverable, and existing SQLite storage has verified private permissions.
- `doctor` includes a `read-only-discovery` check for Agent Wallet inventory and bounded RPC metadata/raw-balance resolution. Remote portfolio discovery is not a product input: `SWEEP_DUST_ERC20_DISCOVERY_URL` is ignored and should be removed from local configuration. Doctor never requires or prints it.
- `doctor` may warn when `.sweep-dust/state.json.lock`, `.corrupt-*`, SQLite WAL/SHM/rollback/master-journal/sidecar lock/index/corrupt metadata, or plaintext legacy JSONL artifacts are present. It reports only safe storage hardening states/counts, not file contents; inspect active processes before removing a persistent lock.
- `doctor` may warn with `live-execute-readiness` when controlled real-swap guards are missing, empty, or invalid. It lists only guard names and safe booleans. It does not accept, inspect, or derive accounts from raw wallet private keys.
- `doctor -- --summary-only` is the ordinary compact form: it exposes only pass/warn/block counts, safe blocker ids, readiness status, the next safe action, and storage-blocker count. It never exposes details, environment names, hashes, paths, wallet information, or dev-key diagnostics.
- `doctor -- --offline --summary-only` is the credential-free preparation form. It does not load `.env`, call `mm`, or perform network probes. `offlineFixable` contains only bounded local check ids; `externalBlockers` separately names signed execution authority, fresh terminal canaries, independent exact-bundle review, and cross-platform runtime evidence. `submissionReady` remains false.
- CI publication evidence is machine-bound to one exact release manifest, SBOM, Skill runtime manifest, and common source digest across Windows/macOS/Linux on Node `22.18.0` and `24`. The aggregate CI JSON is unsigned evidence only; it must be signed by a separately enrolled matrix-evidence key, while an independent reviewer and publisher use two other enrolled keys. Do not add public-key fingerprints from command output or local files to trust automatically.
- The product flow never requests a private key, seed phrase, password, wallet
  address, or an operator `.env` value. Regular Preview and browser/Skill
  execution use the active encrypted BYOK session. The user confirms the exact
  batch once; wallet statuses that are pending or broadcast remain running, and
  only an actual MFA state is labelled awaiting MFA. The
  `SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET` comparison belongs only to the
  controlled operator canary harness.
- Raw wallet private keys, mnemonics, recovery phrases, and seed phrases must not be placed in `.env`, command arguments, HTTP, UI, or Skill input. Read-only inspection uses only the active encrypted BYOK Agent Wallet session.
- `chains:audit` returns `ok: true` when every configured production mainnet supported-chain id is present in the current MetaMask Agent Wallet EIP-155 chain list and every extra Agent Wallet EIP-155 chain is a known diagnostic-only testnet. Known testnets are listed as `diagnosticOnlyAgentWalletChainIds`; unknown extras are listed as `unclassifiedAgentWalletChainIds` and fail the audit until deliberately classified or added. The report includes counts and bounded chain-id lists only, not raw CLI output or wallet data.
- `chains:audit -- --summary-only` is the ordinary compact form: it returns aggregate coverage and discovery counts only, never configured or discovered chain-id lists or command details.
- `chains:audit` separates Agent Wallet ERC-20 discovery from native-balance discovery. Avalanche and Celo remain Agent Wallet ERC-20 discovery chains, while their native balances are reported under RPC native fallback chain ids `[43114, 42220]`; this is read-only discovery metadata and never enables external execution.
- `chains:audit` `refresh-agent-wallet-profile` means re-authenticate or reinitialize the local Agent Wallet profile, then rerun `doctor` and `chains:audit` without printing raw Agent Wallet diagnostics.
- `e2e:local` returns `ok: true` and includes safe curated-token matrix scenarios across configured MetaMask-supported EVM chains, native gas top-up cap and cumulative funding reserve scenarios, native dust bridge planning, and SQLite persistence reload without submitting swaps.
- `e2e:live-readonly` returns sanitized wallet diagnostics and an all-supported-chain inventory scan by default; quote summaries require an explicit destination. Its default per-token dust ceiling is `$100`; set `SWEEP_DUST_LIVE_READONLY_MAX_DUST_USD` for another read-only scope. It requires `SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT=READ_ACTIVE_AGENT_WALLET`, which authorizes only inventory and quote checks for the readable active Agent Wallet and can never enable execute. Use `--summary-only` for ordinary compact UX; it exposes only bounded route, fee, executable-count, blocked-count, skipped-group, destination, and expected-result summaries. Full operator reports may include `previewHash`, `tokenRegistryHash`, recovery actions, deadlines, and partial results for controlled canary binding, but still omit full or shortened wallet addresses, token addresses, quote IDs, raw reasons, calldata, and raw CLI output. All-supported balance reads use bounded concurrency up to `8`; multi-source quote routes remain serialized by source chain. Use `--max-duration-ms`, `--all-supported-scan-timeout-ms`, and `--command-timeout-ms` to get a bounded partial read-only result instead of waiting for an outer shell/process timeout.
- Main CLI and `e2e:live-readonly` accept user-facing aliases for the same reviewed fields: `--destination-chain-id`, `--max-fee-per-transaction-usd`, and `--max-slippage`. `--destination-symbol` is a native-token match check in both CLIs and must match the selected destination chain; the canonical symbol is bound into Preview and consent. Main CLI read-only Preview runs can add `--progress-jsonl` to stream bounded inventory/quote progress to stderr while keeping stdout as the final sanitized JSON payload. Operators can wrap that command with `node scripts/safe-preview-summary.mjs --progress-timing -- <preview command>` to produce a safe duration/stage summary without token addresses, wallet identifiers, quote ids, calldata, or raw Agent Wallet diagnostics. `e2e:live-readonly` also supports `--custom-only` as the CLI form of focused custom-route scanning. Unknown live-readonly flags, duplicate aliases, and missing values fail before Agent Wallet access.
- `e2e:live-readonly -- --progress-jsonl` emits one stderr JSONL event per
  completed source-chain Preview with only `type`, `phase`, and completed/total
  chain counts. It never exposes a chain id, token, wallet identifier, quote
  handle, calldata, or diagnostic; stdout remains the final sanitized report.
- `e2e:live-readonly -- --help` and `-h` exit before Agent Wallet adapter creation, balance scans, or network access.
- Optional private curation artifact: set `SWEEP_DUST_PRIVATE_CURATION_CANDIDATES_PATH` only when you intentionally want a local file with `risk_not_executable` token metadata for review. The public report exposes only `written` and `candidateCount`; the file is local-only and must not be committed, shipped, or treated as executable approval.
- Optional curation status: `npm.cmd run curation:status -- --private-candidates <private-candidates.json> --draft <draft.json> --provider-evidence <provider-evidence.json> --positive-evidence <positive-evidence.json> --evidence <evidence.json> --review <review.json> --proposed-registry <proposed-registry.json> --signature <proposed-registry.sig.json> --public-key <registry-public.pem>` reports only artifact presence/counts, bounded review blocked-code counts, optional signature verification state, and a bounded `nextAction`; it never prints token addresses, artifact paths, raw evidence, registry contents, key material, or raw signatures. When draft entries are blocked only by metadata verification, sellability, and liquidity evidence gaps, and provider/positive evidence is absent, the next action points to explicit-consent provider evidence collection.
- Optional live-readonly registry-update/execute-readiness preview caps: set `SWEEP_DUST_LIVE_READONLY_MIN_DUST_USD=<amount>`, `SWEEP_DUST_LIVE_READONLY_MAX_DUST_USD=<amount>`, `SWEEP_DUST_LIVE_READONLY_MAX_FEE_PER_OPERATION_USD=<amount>`, and/or `SWEEP_DUST_LIVE_READONLY_NATIVE_GAS_RESERVE_USD=<amount>` before `npm.cmd run e2e:live-readonly` to adjust the read-only policy caps while keeping `execute: false`. `SWEEP_DUST_LIVE_READONLY_MAX_FEES_USD` remains a legacy alias. Ordinary CLI/HTTP/UI flows default to profitability-first (`allowUneconomicSwaps=false`); pass `--allow-uneconomic-swaps true` only for an explicit zero-net cleanup run. Cleanup mode may admit zero-net dust routes after positive-output, quote, risk, fee, reserve, and slippage checks, but the read-only command still cannot execute. `SWEEP_DUST_LIVE_READONLY_MAX_TOTAL_USD` is a deprecated compatibility input and is not part of the ordinary Preview UX. Use this after signing a proposed registry to separate registry-risk blocks from policy-scope blocks before any controlled execute guard is enabled.
- Optional adaptive token admission: keep `SWEEP_DUST_RISK_MODE=safe-only` for curated-only behavior. For one read-only run, `--allow-external-token-risk-lookup` is the preferred explicit consent: it enables `include-unknown`, requires automatic admission, sends only candidate token addresses to the exact compiled official DexScreener, GeckoTerminal, GoPlus, and optional Honeypot.is origins, and never enables execute. Provider timeout, retry delay, and ordered concurrency remain bounded. When an official provider omits a token, use `SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_PATH` for bounded local reviewed evidence; custom/lookalike provider or reviewed-security URLs are injected-test-only and receive no production bearer. Unknown Agent Wallet ERC-20 balances may resolve `decimals()` and `balanceOf(account)` through compiled curated read-only RPC origins, all under the existing per-call and shared extra-RPC budgets. Custom RPC or metadata origins require a caller-injected read-only transport/resolver and are rejected by the native product transport. Benign provider, liquidity, or security-coverage gaps may remain warning-tier `AUTO_ELIGIBLE` and continue to MetaMask quote/simulation. Explicit proxy, owner-control/mint, mutable supply/fee/trading/blacklist controls, tax above policy, honeypot/cannot-sell, blacklist, paused/frozen, sanctions, or unsafe feed/simulation signals are `HARD_BLOCKED`. This is not a raw-router fallback and cannot bypass Agent Wallet execution.
- Security update: native production provider calls are pinned to the compiled official origins. Do not configure custom `*_BASE_URL`, remote reviewed-security, or remote token-safety URLs for production; custom endpoints are injected-test-only and receive no bearer. Use local bounded reviewed evidence when an official provider omits a token.
- Optional curation prepare: `npm.cmd run curation:prepare -- --input <private-candidates.json> --draft-output <draft.json> --evidence-output <evidence.json> --reviewed-at YYYY-MM-DD` combines the metadata-only draft and conservative evidence-template steps. Add `--positive-evidence <positive-evidence.json>` to prefill reviewed metadata, liquidity, sellability, tax, honeypot, blacklist, proxy, owner-risk, and sanctions fields. To normalize an already-approved local provider export during prepare, use `--provider-evidence <provider-evidence.json> --positive-evidence-output <positive-evidence.json>` instead. It still cannot fetch provider evidence, mark tokens safe, or make tokens executable.
- Optional metadata-only draft: `npm.cmd run curation:draft -- --input <private-candidates.json> --output <draft.json> --reviewed-at YYYY-MM-DD` converts private candidates into non-executable registry draft entries. The draft uses `riskLevel: "unknown"` and `executableByDefault: false`; it is review input, not execute approval.
- Optional provider evidence preflight: `npm.cmd run curation:provider-evidence -- --draft <draft.json> --preflight` validates the draft, HTTPS provider configuration, provider chain support, timeout, and consent readiness without sending token addresses, fetching providers, or writing output.
- Optional provider evidence fetch: set `SWEEP_DUST_TOKEN_CURATION_EXTERNAL_LOOKUP_CONSENT=SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS`, then run `npm.cmd run curation:provider-evidence -- --draft <draft.json> --output <provider-evidence.json> --allow-external-token-address-lookup` only when you approve sending private candidate token addresses to configured DexScreener, GeckoTerminal, and GoPlus HTTPS endpoints. The command writes a private local provider-evidence artifact and prints only aggregate counts.
- Optional positive evidence normalization: `npm.cmd run curation:positive-evidence -- --draft <draft.json> --provider-evidence <provider-evidence.json> --output <positive-evidence.json>` converts local provider exports into bounded positive evidence. The provider evidence file is local-only and must include metadata, liquidity, sellability, and security arrays; the command emits only entries that match draft metadata, have positive liquidity, sellability, acceptable tax, explicit positive coverage for every required security field, and no honeypot, blacklist, proxy, owner-risk, pause/freeze, or sanctions flags. The built-in provider collector leaves unsupported checks uncovered, so an operator must supply reviewed evidence for those checks before promotion.
- Optional evidence template: `npm.cmd run curation:evidence-template -- --draft <draft.json> --output <evidence.json>` writes a conservative local evidence skeleton. It starts every token as unverified, unsellable, and zero-liquidity; optional `--safety-feed <feed.json>` can only add blocking context, while optional `--positive-evidence <positive-evidence.json>` can prefill bounded reviewed provider evidence for tokens whose symbol and decimals match the draft.
- Optional evidence review: `npm.cmd run curation:review -- --draft <draft.json> --evidence <evidence.json> --output <review.json>` checks bounded simulator/safety/liquidity evidence and writes a private report with `eligibleForHumanReview` and `blocked` entries. To normalize an already-approved local provider export during review, use `--provider-evidence <provider-evidence.json> --positive-evidence-output <positive-evidence.json> --evidence-output <evidence.json>` instead of `--evidence`. It rejects execution-shaped fields, prints only aggregate counts, and cannot update the registry or make tokens executable.
- Optional proposed registry patch preflight: `npm.cmd run curation:registry-patch -- --preflight --base-registry config/token-registry.json --draft <draft.json> --review <review.json>` reports only aggregate eligible/new-entry counts, missing output/governance arguments, detached-signature and fresh-preview requirements, and a bounded next action. It does not write a proposed registry.
- Optional proposed registry patch: `npm.cmd run curation:registry-patch -- --base-registry config/token-registry.json --draft <draft.json> --review <review.json> --output <proposed-registry.json> --reviewer <label> --reviewed-at YYYY-MM-DD --risk-reason "<reason>" --evidence "<evidence>" --rollback-trigger "<trigger>"` writes a separate unsigned registry proposal only. To normalize and review an already-approved local provider export before patching, use `--provider-evidence <provider-evidence.json> --positive-evidence-output <positive-evidence.json> --evidence-output <evidence.json> --review-output <review.json>` instead of `--review`. Sign and verify the exact proposed registry file, then rerun Preview before any controlled execute.
- `e2e:live-execute` is intentionally omitted from the standard safe verification batch. It submits real swaps only when all `SWEEP_DUST_LIVE_EXECUTE_*` guards and SQLite storage are set explicitly in the current shell. For a non-executing readiness check, run `npm.cmd run e2e:live-execute -- --preflight-only`; it returns `mode:"live-execute-preflight"`, `execute:false`, safe `route`, `caps`, and `hashes` summaries when configured, and does not create the Agent Wallet adapter, request quotes, or execute swaps.
- `security:audit-local` returns `ok: true` only when release files exclude forbidden local paths, required safety docs/scripts exist, and package scripts do not embed real swap consent.
- `release:check:structural` returns `ok: true` after local structural gates pass and leaves real live swaps as `requires-evidence`; it never executes or authorizes a transaction.
- Production `release:check` remains `ok: false` until fresh source-bound terminal canary artifacts exist for both required modes. It then verifies the same compiled/runtime/security gates while macOS/Linux and independent-review proof remain `requires-evidence`. Run either check after `build` has completed, not while `build` is cleaning or rewriting `dist`.
- `release:manifest` prints release file paths and SHA-256 hashes, including the `skills/sweep-dust` package files, without `.env`, `.mm-home`, `.sweep-dust`, private keys, state lock/backup files, screenshots, dependency folders, compiled tests, or internal planning notes.
- `release:bundle` creates a versioned directory under `.release/` from the safe manifest only, includes compiled runtime files under `dist/src`, writes `release-manifest.json` into the package, and fails if `dist/src/server.js` is missing.
- Set `SOURCE_DATE_EPOCH` to the same non-negative Unix timestamp, or pass `--generated-at-unix-seconds <value>`, when independent builders must produce byte-identical release manifests and package contents.
- `release:bundle -- --out <directory>` can place the bundle outside `.release`. `release:verify-bundle -- --root <reviewed-repository>` returns `ok: true` only when the selected package matches its `release-manifest.json`, compiled runtime relative imports resolve inside the bundle, the packaged Skill runtime matches the reviewed local runtime byte-for-byte, public release text contains no credential-like material, and the bundle contains no forbidden extra files.
- `release:sign-bundle` first verifies the complete bundle and then signs the exact `release-manifest.json` bytes with an Ed25519 private key kept outside the repository and package. The deterministic detached signature is written beside the bundle and is never inserted into it.
- `release:verify-signature` rechecks bundle integrity before verifying the detached artifact and prints only safe hash, byte-count, file-count, algorithm, and public-key fingerprint metadata.
- `preflight` must return `ready: true` before real execution. The current build always returns `ready: false` for execute because the independently signed complete Agent Wallet bundle manifest is unavailable; do not bypass that authority blocker. After a verified manifest is integrated, every other listed blocker must also be resolved before execution can be considered.

To run a verified package without dev dependencies:

```powershell
cd .release\sweep-dust-agent-wallet-mvp-0.1.0-<timestamp>
npm install --omit=dev
npm start
```

After `npm install --omit=dev`, use only compiled production scripts inside the package: `npm start`, `npm run start:cli`, and `npm run doctor:prod`. Development scripts that call `tsx`, tests, release tooling, and live matrix harnesses require the source workspace with dev dependencies.

## Signed Token Registry Updates

After curating `config/token-registry.json`, sign the exact file bytes with an offline Ed25519 private key:

```powershell
$env:SWEEP_DUST_TOKEN_REGISTRY_PRIVATE_KEY_PATH='C:\secure\registry-ed25519-private.pem'
npm.cmd run registry:sign -- --registry config/token-registry.json --signature config/token-registry.json.sig.json --private-key $env:SWEEP_DUST_TOKEN_REGISTRY_PRIVATE_KEY_PATH
$env:SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH='C:\secure\registry-ed25519-public.pem'
npm.cmd run registry:verify -- --registry config/token-registry.json --signature config/token-registry.json.sig.json --public-key $env:SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH
```

Keep the private key outside the repo. The runtime machine needs the registry JSON, the detached `.sig.json`, and `SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY` or `SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH` for fail-closed verification. `SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE` controls preflight diagnostics only. It does not disable the verified-signature requirement for real execution.

Executable token additions must follow `docs/token-registry-governance.md`: update the curation evidence, changelog entry, and rollback trigger before signing the exact registry bytes. If a token is later reported as honeypot-like, blacklisted, malicious-transfer, fee-on-transfer, unsellable, migrated, paused, or no longer quote-bound by Agent Wallet, remove it or set `executableByDefault: false`, sign a new registry, rerun Preview, and discard old preview intent tokens because they bind the previous registry hash.

## Browser Demo

```powershell
npm.cmd run server
```

The Skill binds an OS-assigned `127.0.0.1` port, prints the exact URL, and
opens it in the system browser. It never binds to a LAN address. For a manual
API script only, set `SWEEP_DUST_PORT` to a chosen free `1..65535` port before
startup; set `SWEEP_DUST_OPEN_BROWSER=false` when no browser should open.

Demo flow: Preview and review steps are available now; background-job execution steps remain future-only until the independently signed complete Agent Wallet bundle manifest is verified.

1. Confirm Agent Wallet status.
2. Select source networks.
3. Set dust and minimum-net thresholds.
4. Choose destination chain and symbol.
5. Run Preview.
6. Review the shortened BYOK source fingerprint, skipped tokens, executable MetaMask quote steps, totals, fee cap, native gas reserve, minimum native bridge, destination native target, native sweep percent, and Preview expiry. Internal hashes and quote handles are not user-facing confirmation fields.
7. Only after explicit approval, start the background job.
8. After the job is accepted, the browser can be closed and reopened later against the same local backend, but keep the machine, backend process, SQLite state, configured `MM_HOME`/`MM_CLI_PATH`, and Agent Wallet session running for polling and recovery.

## Real Swap Guardrails

Do not run execute unless:

- An independently signed complete Agent Wallet bundle manifest has been verified by the runtime. The current build deliberately fails this requirement before spawn.
- Agent Wallet status is authenticated.
- Wallet mode is encrypted `byok` in the isolated BYOK profile.
- Execution boundary is `existing-wallet-local-bounded`, the local BYOK
  acknowledgement is configured, and the expected-address assertion matches.
- Runtime unlock is configured in the current shell. Its presence is not proof
  that the password is correct.
- Preview has at least one executable MetaMask Agent Wallet quote.
- Execute is bound to a reviewed preview hash through the UI/HTTP preview intent or the controlled live execute harness preview-first pass.
- Active account, retained plan, route, registry, amount, fee, slippage, chain,
  and expiry bindings match the exact Preview.
- `SWEEP_DUST_STORAGE_KIND=sqlite` is configured.
- Preflight returns `ready: true` after the signed complete-bundle authority gate and every other blocker are closed; the current build cannot satisfy this yet.
- The operator explicitly accepts real swap execution.

## Dusty Wallet Live Test

This section is retained for a future verified execution bundle. Today, use only its read-only checks; the execute path remains deliberately disabled before spawn.

Do not paste a private key, mnemonic, password, or seed phrase into this repo, chat, shell history, or `.env`. Test a real dusty wallet only after it is locally available inside the MetaMask Agent Wallet profile.

Read-only wallet selection checks:

```powershell
& $env:MM_CLI_PATH auth status --toon
& $env:MM_CLI_PATH init show --toon
& $env:MM_CLI_PATH wallet list --chain-namespace evm --toon
& $env:MM_CLI_PATH wallet address --toon
& $env:MM_CLI_PATH wallet balance --currency usd --chain-ids 1,137,56,43114,10,42220,42161,8453,59144 --toon
npm.cmd run operator:agent-wallet:match-address
```

If the dusty wallet is not the active address, select it locally through Agent Wallet tooling or MetaMask UI, then repeat the read-only checks. Execute is allowed only after:

- `wallet address` matches the intended test wallet.
- `e2e:live-readonly` returns `ok: true`.
- At least one scenario reports `executableStepCount > 0`, and the breakdown fields identify whether it is ERC-20 dust (`dustExecutableStepCount`), native gas top-up (`gasTopUpStepCount`), or native surplus collection (`nativeBridgeStepCount`).
- The selected scenario, expected wallet, per-token dust cap, per-operation fee cap, SQLite storage, and live execute consent are set in the current shell.

Native gas top-up bridges source-chain gas before execute. For every selected source chain, Preview calculates a pre-execution native target equal to the configured post-execution reserve plus the estimated fees of dependent dust operations. If the current balance is below that target, Preview attempts to quote a capped native top-up route from the destination, selected source chains, or explicitly reviewed `nativeGasFundingChainIds` before the dust step. The initial requested amount is the shortfall plus a 25% safety buffer. If that buffer is smaller than the quoted top-up route fee, Preview requotes at most three times and fails closed unless the amount stabilizes. If an executable curated dust quote fails with `insufficient_native_gas`, Preview also attempts a bounded native gas top-up quote and one dust quote retry before the token is skipped. Funding selection accounts for accepted top-up value plus quoted route fees before accepting a funding chain, falls back or skips instead of draining that funding chain below its own native reserve, and does not collect native surplus from chains already funding gas top-ups in the same plan. Preview can also use already accepted destination-native inflow from earlier executable dust steps in the same reviewed plan, so a funded chain may sweep first, the collected destination native token can fund a later gas top-up, and only then can the dependent underfunded-chain dust step execute. After a native gas top-up quote completes, executor polls the target-chain pre-execution target before submitting the dependent dust quote, records source chain, target chain, attempt count, and delay in sanitized audit metadata, and pauses only after the bounded wait is exhausted. If the top-up route is unavailable or would violate the per-transaction fee cap, the affected dust step is skipped. Remaining quote or execution failures caused by missing native gas are classified publicly as `insufficient_native_gas`, while raw CLI diagnostics, quote IDs, polling IDs, private-key-shaped text, and command output stay out of preview, job, audit, and public error responses.

The default post-top-up wait is `SWEEP_DUST_NATIVE_GAS_READINESS_ATTEMPTS=30` with `SWEEP_DUST_NATIVE_GAS_READINESS_DELAY_MS=10000`. Increase these only for controlled operator runs where longer bridge-finality waiting is acceptable; values are capped by the runtime.

Direct CLI execute is not a standalone real-swap path. Use the browser UI/local HTTP flow, or use the controlled live execute matrix below; the harness performs a preview-first pass and then executes only if the reviewed preview hash still matches.

Controlled live execute matrix command (future verified-bundle use only; `--help` remains read-only today):

```powershell
npm.cmd run e2e:live-execute -- --help
$env:SWEEP_DUST_STORAGE_KIND='sqlite'
$env:SWEEP_DUST_LIVE_EXECUTE_CONSENT='EXECUTE_REAL_SWAPS'
$env:SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET='0xYourAgentWalletAddress'
$env:SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH='<previewHash-from-live-readonly>'
$env:SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH='<tokenRegistryHash-from-live-readonly>'
$env:SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID='live-execute-custom-route'
$env:SWEEP_DUST_SWEEP_MODE='single-destination'
$env:SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS='all'
$env:SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN='<supported-destination-chain-alias-or-id>'
$env:SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL='<native-symbol-for-destination>'
$env:SWEEP_DUST_LIVE_EXECUTE_MIN_DUST_USD='0.2'
$env:SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD='5'
$env:SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD='1'
$env:SWEEP_DUST_LIVE_EXECUTE_MIN_NET_USD='0'
npm.cmd run e2e:live-execute
```

`--help` and `-h` exit before Agent Wallet adapter creation and before the execute harness, even if live consent remains in the current shell.

Ordinary `e2e:live-readonly` commands automatically use the wallet currently active in MetaMask Agent Wallet. This authorizes only inventory and quote reads and cannot enable execute. Controlled execute independently verifies its reviewed wallet binding. An optional local test-wallet key remains a dev-only internal alignment diagnostic; it is never required for the ordinary user flow, readiness, signing, or execution. Never paste a private key into chat or commit it.

The existing-wallet product path uses `existing-wallet-local-bounded`; it can
exercise an already initialized encrypted BYOK wallet through MetaMask Agent
Wallet with Preview, expected-wallet, cap, registry, route, storage, and
per-step fresh-state guards. It does not provide Guard Mode policy isolation
and requires the explicit BYOK acknowledgement above, which is separate from
fresh batch consent. A terminal wallet status alone is not canary success:
post-execution balance evidence and a fresh post-execution Preview are still
required. Legacy Guard/server-wallet canary settings remain operator-only
diagnostics for other Agent Wallet flows and do not make server-wallet the
source of existing-user dust.

Supported controlled live execute scenario IDs:

- `SWEEP_DUST_SWEEP_MODE=single-destination` or `per-chain-native` is required for routed low-level CLI Preview/execute and live custom routes. `live-execute-custom-route` also requires explicit `SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS`; `SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN` and `SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL` are required only when `SWEEP_DUST_SWEEP_MODE=single-destination`. For `SWEEP_DUST_SWEEP_MODE=per-chain-native`, omit destination guards and each source chain targets its own native token. Source chains may be explicit ids/aliases or the `all` / `all-supported` safe allowlist alias. Legacy preset scenario ids are rejected for real execute.

## Common Blockers

- `MM_CLI_PATH is not set`: install `mm` on `PATH` or set `.env` and current PowerShell `$env:MM_CLI_PATH`. Runtime resolution prefers explicit `MM_CLI_PATH`, then the installed `PATH` CLI, then `.npm-cache/_npx/.../node_modules/.bin` only as a development fallback. Doctor reports the selected source without exposing its path.
- `MM_HOME is not set`: set `.env`, `$env:MM_HOME`, `$env:HOME`, and `$env:USERPROFILE`.
- `Agent Wallet status is unavailable`: verify the configured workspace `MM_HOME`, run the direct status check with `MM_TELEMETRY_DISABLED=1`, then re-authenticate only if the bounded result is actually unauthenticated. Do not treat the known post-success Windows shutdown assertion as an authentication failure.
- `Sweep Dust requires the existing BYOK wallet that owns the assets`: a
  server-wallet may be healthy for other Agent Wallet products, but it cannot
  execute this existing-wallet Sweep Dust flow. Select the isolated BYOK
  profile; do not overwrite or reset the server-wallet profile.
- `Agent Wallet bundle authenticity is not verified`: swap execution is
  deliberately disabled before spawn until an independently signed complete
  bundle manifest is available. Do not attempt to bypass this blocker with a
  local hash, environment-supplied trust key, or package name/version check.
- `Encrypted BYOK runtime unlock is required for future execution readiness`:
  never store `MM_PASSWORD` in `.env`, arguments, chat, logs, or diagnostics.
  The current fail-closed runtime does not forward it to child processes.
- `Dedicated BYOK profile must differ from the existing Agent Wallet profile`:
  configure a distinct `SWEEP_DUST_BYOK_MM_HOME`; initialization will not
  overwrite the existing profile.
- Expected BYOK address mismatch: verify the active address locally and run a
  fresh Preview. The expected value is assertion-only and cannot select a
  signer.
- `Unsupported SWEEP_DUST_STORAGE_KIND`: use the default empty value, `atomic-state`, `sqlite`, or `jsonl`. Other values are blocked instead of silently falling back to local state.
- `Real execution requires SWEEP_DUST_STORAGE_KIND=sqlite`: set `SWEEP_DUST_STORAGE_KIND=sqlite` before running preflight, `/jobs`, `/sweeps/execute`, or any real swap flow.
- `Real execution requires a verified signed token registry`: verify the configured registry with the curated public key and detached `.sig.json`; real execution has no unsigned-registry override.
- `No executable sweep steps are available for the configured live execute scenario`: the selected BYOK wallet/scenario has no executable dust, gas top-up, or native bridge step under the current caps. Re-run live-readonly/Preview on the verified active BYOK profile and proceed only when a fresh Preview honestly shows eligible steps.
- `A sweep job is already active`: approve pending MFA, wait for recovery, or inspect audit state before retrying.
- `native_gas_top_up_not_ready`: the native gas top-up was submitted, but the target-chain reserve was not visible before the dependent dust swap. Inspect the audit log, wait for the bridged native gas to arrive, rerun Preview, then start a new job. Do not use MFA recovery for this state.
- `.sweep-dust/state.json.bak` appears: the atomic state writer preserved the previous valid snapshot before replacing the active state file. Treat it as operational data and do not share it publicly.
- `.sweep-dust/state.json.lock` appears briefly during a state mutation. If it persists, another writer may be active or a previous process exited mid-write; inspect running processes before removing it.
- Active `.sweep-dust/state.json` is unreadable, oversized, or invalid: startup fails closed and preserves the file in place. Review it locally, verify `.sweep-dust/state.json.bak`, and restore that backup explicitly; the app never silently substitutes stale backup or empty state. Existing `.corrupt-*` artifacts from older versions remain manual-review blockers.
