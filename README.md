# Sweep Dust — MetaMask Agent Wallet Skill

> Independent community project. This repository is not an official MetaMask
> or Consensys product and is not affiliated with or endorsed by MetaMask or
> Consensys.

**Current status:**
- **Standalone Skill (`skills/sweep-dust`, `executionMode: "guard-mode-consent-bound"`):** Supports **Guard Mode (`server-wallet` + `guard`)** and **Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`)** with fresh exact consent over verified `@metamask/agent-wallet` `8.0.0`, zero-config `<state-root>/runtime.env` bootstrap & safe legacy state-root adoption, hidden terminal password entry on `execute` (never in chat, never on disk), 12+-language `--intent` (up to 500 chars) + smart 1-question clarification, `--destination-token`, `--max-total-fees-usd` (default `10`, cap `100`), profitability-first default (`--allow-uneconomic-swaps` = `false`), 8 public commands (`preflight`, `--preflight` alias, `inventory`, `preview`, `refine`, `consent`, `execute`, `status`), 512-row `assets` cap, 4-stage `skill.flow`, concurrency `4`, and fail-closed Stage-2 `partially_completed` (`stage2_target_conversion_requires_fresh_preview`). Unencrypted BYOK and `beast` mode remain blocked.
- **Repository HTTP/UI & operator canary surface:** Remains `quote-only` (no production swap-submission authority without an independently signed complete Agent Wallet authority bundle or explicit local operator policy).

Skill-first MVP for sweeping small ERC-20 and native dust balances either into each source chain's native token or into one explicitly selected destination chain and native or curated ERC-20 target through MetaMask Agent Wallet. The HTTP server and Web UI remain optional developer/operator surfaces, not a normal-user installation requirement.

The current product flow reads one active wallet (Guard Mode `server-wallet` + `guard` or Encrypted Local BYOK `byok` + `mnemonicEncrypted: true` in the standalone Skill; active existing encrypted BYOK wallet in the HTTP/operator flow) and prepares quotes for that same account across supported networks. The user reviews one immutable batch Preview; account, route, amount, fee, slippage, token, network, registry, provider, or expiry drift requires a fresh Preview. This repository is not a replacement wallet or external custody bot.

The installable skill contains a deterministic standalone runtime for preflight, inventory, Preview, refinement, explicit `consent` (`consentProof`), chain-by-chain `execute`, and safe `status`. It requires Node.js 22.18+ and MetaMask Agent Wallet CLI `8.0.0`, but no separate Sweep Dust app, daemon, HTTP service, MCP process, or `npm install`. It ships the curated registry, detached signature, and pinned Ed25519 public verification key (`d3660710ae22ead36188d343a30bfabc39819eb620cf2ef963e6b28799860a33`), so registry verification needs no separate key setup. The installed runtime contains no legacy developer CLI fallback or Relay/Jumper/Bungee adapters.

Ordinary users never enter a wallet address, mnemonic, password in chat, or `.env` value in the Skill/UI/API. The Agent Wallet CLI owns encrypted mnemonic storage. For Encrypted Local BYOK in the standalone Skill, `execute` prompts via hidden terminal TTY on `stderr` (never in chat, never on disk). The reviewed dependency is MetaMask Agent Wallet CLI `8.0.0` (`6.0.0` and `6.1.3` remain read-only compatible; repository HTTP/operator BYOK operations use an isolated `SWEEP_DUST_BYOK_MM_HOME` that must differ from `MM_HOME`). Until an independently signed complete Agent Wallet authority bundle is verified, repository HTTP/operator swap submission remains blocked before spawn and the repository HTTP build remains quote-only.

Supported production mainnet chain ids: `1`, `137`, `56`, `43114`, `10`, `42220`, `42161`, `8453`, `59144`. These are the only source and destination chains accepted by the Sweep Dust UI, CLI, HTTP API, and Skill. Agent Wallet CLI may also report diagnostic testnets; they are not user-selectable in this MVP. HTTP and CLI requests accept only aliases for these production networks, including `ethereum`, `polygon`, `bsc`, `avalanche`, `optimism`, `celo`, `arbitrum`, `base`, and `linea`; aliases are case-insensitive and may use spaces, underscores, or hyphens. Unsupported source or destination chains are rejected before scan, quote, job creation, or execution.

Source chains are always explicit. The UI starts with none selected; API and CLI callers must name one or more supported chains, or explicitly use `all` only when they intend to scan every supported production network. `per-chain-native` has no destination and targets each selected source chain's native token. `single-destination` has one final collection chain and that destination must be chosen explicitly before Preview, Sweep, or CLI route execution. After Preview, the UI shows eligible tokens with checkboxes; changing that selection requires a fresh Preview before approval.

## Docs

- [Current project status](docs/project-status.md)
- [Architecture decision index](docs/decisions/README.md)
- [Security threat model](docs/security-threat-model.md)
- [Security review checklist](docs/security-review-checklist.md)
- [Security review report](docs/security-review-report.md)
- [API contract](docs/api-contract.md)
- [Consensys / MetaMask demo brief](docs/demo-consensys.md)
- [MetaMask demo script](docs/demo-script.md)
- [External security review packet](docs/external-security-review.md)
- [Windows operator runbook](docs/windows-install-runbook.md)
- [Token registry governance](docs/token-registry-governance.md)
- [External provider execution validation](docs/external-provider-execution-validation.md)

## Skill-first Runtime

The stable launcher is `skills/sweep-dust/scripts/sweep-dust.mjs`. Its 8 public commands/aliases are `preflight`, `--preflight`, `inventory`, `preview`, `refine`, `consent`, `execute`, and `status` across the 4-stage `skill.flow` (`["inventory_scan", "preview", "bounded_consent", "chain_by_chain_execution"]`); see [the Skill contract](skills/sweep-dust/references/contract.md). Preview shows ERC-20 and native dust as chain-grouped rows (512-row `assets` cap, concurrency `4`) identified only by opaque selection ids, while refinement uses one encrypted user-only session that expires no later than its earliest quote. On first run, it bootstraps a 32-byte hex key into `<state-root>/runtime.env` (`0600`) and safely adopts eligible legacy state directories without reading workspace `.env` files. `npm.cmd run smoke:skill-runtime` proves the standalone boundary without a real wallet or network access.

For low-disk workspaces, `npm.cmd run maintenance:clean` reports disposable generated artifacts without deleting them. `npm.cmd run maintenance:clean -- --apply --json` deletes only allowlisted project-local generated directories and old `.release` artifacts while preserving `.env`, `.sweep-dust`, `.mm-home`, `.npm-cache`, `node_modules`, `dist`, and `skills/sweep-dust/runtime`. The release cleanup keeps the newest two artifacts per release family.

## Safety Model

- Uses MetaMask Agent Wallet CLI for inventory, quotes, and status. The retained quote-handle execution workflow still enforces exact session/consent checks and an `ALLOW` reasoning gate, but every `mm swap execute` call currently fails closed before spawn until an independently signed complete Agent Wallet bundle manifest is verified.
- Uses the active encrypted BYOK address as the sole source, quote owner, and signer; server-wallet is not accepted as existing-user assets.
- Models one batch approval as a bounded local Preview: TTL, selected Preview value, fee/slippage caps, selected source chains, destination only when applicable, reviewed token safety scope, provider constraints, and preview drift checks.
- ERC-20 balances are admitted into sweep planning only when exact token identity and raw balance are available, the token is either curated or adaptive risk admission does not hard-block it, and MetaMask Agent Wallet returns a valid quote. Missing optional adaptive-provider evidence is warning-tier; explicit honeypot, cannot-sell, blacklist, sanctions, or other hard-block evidence still prevents quoting/execution.
- MetaMask Agent Wallet is the only product inventory source. Bounded RPC reads may verify `decimals` and exact `balanceOf(account)` only for token identities Agent Wallet already discovered; they cannot enumerate the wallet or introduce new executable candidates. Policy uses the most conservative available scanner/quote valuation, and missing or malformed evidence remains blocked.
- Real execution requires explicit consent plus a reviewed preview hash. The signed Preview token also contains a private keyed hash of the retained execution plan, binding raw amounts, routes, quote handles, expiry, and slippage without exposing them. The standalone Skill keeps matching quote handles only in an encrypted, user-only session. A quote-backed session is capped at the earliest local quote freshness deadline (currently five minutes); an inventory-only session remains capped at ten minutes. If any retained quote expires, execution makes zero submissions and requires a fresh Preview plus fresh consent; it never silently re-quotes under the old approval. The optional HTTP surface retains its own handles in process memory. Missing, expired, tampered, consumed, or restarted HTTP state fails closed and also requires a fresh Preview.
- Raw quote output is redacted unless `--include-raw` is passed.
- Quote, dry-run, and local inspection can use the atomic local state file `.sweep-dust/state.json`.
- Real execute/preflight paths require `SWEEP_DUST_STORAGE_KIND=sqlite` so jobs and audit events use the transactional SQLite backend.
- Atomic state snapshots, `.bak` backups, SQLite job/audit JSON payloads, and legacy JSONL job/audit payloads can be encrypted at rest with `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY`; encrypted state fails closed without the same key. Controlled real execute and execute preflight require this 16+ character key in addition to SQLite storage. `storage:migrate` dry-runs by default and can encrypt readable plaintext active atomic state, `.bak`, and legacy JSONL job/audit lines in place. `storage:migrate -- --harden-private-acl` safely plans Windows private-ACL recovery; adding `--apply` restricts and verifies the existing storage directory without deleting or rewriting state. `storage:migrate -- --help` and `-h` take precedence over `--apply` and exit without reading or modifying storage.
- Atomic state mutations use a transient `.sweep-dust/state.json.lock` advisory lock around read-modify-write updates.
- Atomic writes preserve the previous valid snapshot as `.sweep-dust/state.json.bak`. A corrupted, oversized, or unexpected active snapshot is preserved in place and fails closed; it is never silently replaced by an empty or stale backup. Recovery requires explicit operator review and restoration of a verified backup.
- MetaMask Agent Wallet is the only packaged Skill quote and execution provider. Repository HTTP/operator execution remains blocked pending an independently signed complete bundle manifest, while the standalone Skill (`guard-mode-consent-bound`) supports Guard Mode (`server-wallet` + `guard`) and Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`) over verified `@metamask/agent-wallet` `8.0.0`. Capability disclosure reports `approvalManagedByProvider=true` and `allowanceCleanupSupported=true` for CLI `8.0.0`. `npm.cmd run lifi:quote-coverage` is a separate operator-only read-only diagnostic, excluded from the Skill runtime and every Preview/consent/execute path. It requires `--allow-external-route-lookup`, sends wallet address, candidate token addresses, raw candidate amounts, and route chain ids to LI.FI, and reports aggregate route coverage only. It never returns calldata, creates approvals, signs, submits, or executes a transaction. Relay/Jumper/Bungee/Socket adapters remain removed.
- The MVP charges no additional Sweep Dust service fee; disabled service fee defaults are bound into preview and consent only for future compatibility.
- Route, recipient, source chains, destination only when applicable, token registry, fee, slippage, and native reserve drift from the reviewed preview requires a fresh preview intent instead of silent execution.
- Execute mode refuses empty plans with `NO_EXECUTABLE_STEPS`; preview must contain at least one executable MetaMask Agent Wallet quote id.
- Read-only Agent Wallet status, balance, and quote checks retry transient `fetch failed` and HTTP 429/rate-limit failures, but swap execution commands are never retried automatically.
- Agent Wallet CLI `8.0.0` quotes are parsed as structured data. The selected candidate must match the reviewed route, amount, slippage, and asset identities. Candidate count, strategy, candidate-set hash, selected-route hash, and expiry are bound into Preview; quote-plan readiness alone does not grant submission authority.
- Because the CLI quote command accepts token symbols, Sweep Dust also supplies the expected CAIP-19 source and destination asset ids to its parser. Every executable candidate must echo those exact identities; a missing identity or a same-symbol quote for another ERC-20 contract fails before the quote enters Preview.
- Selected quotes bind gas-payment economics. Contradictory fee flags, fee-token drift, unknown fee identity, or a value above the per-operation or total fee cap blocks the plan. By default (`allowUneconomicSwaps: false`), strictly positive net USD is required for every token swap/bridge and native bridge; explicit `--allow-uneconomic-swaps` (`true`) opts into zero-net cleanup within fee/slippage limits.
- Uncompleted Stage-2 target conversions return `partially_completed` (`stage2_target_conversion_requires_fresh_preview`) and never silently re-quote under prior consent.
- Provider expiry is retained exactly. Already expired quotes and quotes with less than the required remaining lifetime are rejected; a five-minute local freshness fallback is used only when the provider supplies no expiry. Quote-backed Preview state never outlives its earliest accepted quote.

## Setup

Use Node.js `>=22.18` for project commands because SQLite storage and the reviewed MetaMask Agent Wallet CLI contract require it. Run `node -v` and `npm.cmd -v` in the same PowerShell session before setup so both resolve to the intended Node installation.

Copy `.env.example` to `.env`, then keep the ordinary Agent Wallet profile and the existing-wallet BYOK profile separate. If `MM_CLI_PATH` is configured, it must be an absolute path that resolves to the reviewed `@metamask/agent-wallet` `8.0.0` package (`6.0.0`/`6.1.3` remain read-only compatible). Otherwise the runtime accepts only the standard reviewed global package location; arbitrary `PATH` shims and workspace cache discovery are not trusted.

```powershell
MM_CLI_PATH=
MM_HOME=.mm-home
SWEEP_DUST_BYOK_MM_HOME=.mm-home-byok
```

On Windows, the safe bootstrap script can create `.env`, `.sweep-dust`, and `.mm-home` without logging in, quoting, or executing swaps:

```powershell
npm.cmd run setup:windows
```

On macOS or Linux, use `npm run setup:portable`. It creates the same local
files with owner-only POSIX permissions and refuses to run on Windows.

It leaves an existing `.env` unchanged. On first `.env` creation it generates a stable local `SWEEP_DUST_PREVIEW_INTENT_SECRET` without printing the secret. Doctor verifies the exact CLI package/version and rejects equal, overlapping, symlinked, or otherwise unverifiable `MM_HOME` and `SWEEP_DUST_BYOK_MM_HOME` roots.

Use `npm.cmd run doctor -- --offline --summary-only` while wallet credentials are unavailable. That mode does not load `.env`, invoke Agent Wallet CLI, or make network probes; it separates safe local `offlineFixable` check ids from external authority/canary/review/platform blockers. Use `npm.cmd run doctor` later for the bounded live setup diagnostics. Do not paste authentication output, mnemonic, password, wallet address, or `.env` values into chat or logs. The project runner applies the isolated BYOK home internally and sets telemetry disabled for its child process.

Expected init:

```text
walletMode: byok
mnemonicEncrypted: true
```

The local existing-wallet acknowledgement and runtime unlock are readiness inputs only; they do not grant execution authority. `GET /agent-wallet/status` keeps submission disabled while the independently signed complete Agent Wallet authority bundle is unavailable.
Read-only status checks are bounded by `SWEEP_DUST_AGENT_STATUS_TIMEOUT_MS` and default to `15000` ms. Live readonly matrix retries use `SWEEP_DUST_AGENT_READ_ONLY_RETRY_DELAY_MS` and default to `5000` ms between transient balance/quote fetch failures; individual live-readonly CLI commands are bounded by `SWEEP_DUST_LIVE_READONLY_COMMAND_TIMEOUT_MS`, default `30000` ms. The whole live-readonly matrix is bounded by `SWEEP_DUST_LIVE_READONLY_MATRIX_TIMEOUT_MS`, default `240000` ms; the default inventory-only all-supported-chain scan uses the full matrix deadline. When an explicit custom quote route is appended, the built-in scan uses `SWEEP_DUST_LIVE_READONLY_ALL_SUPPORTED_SCAN_TIMEOUT_MS`, defaulting to the smaller of `60000` ms and 60% of the matrix deadline, so the custom route can still quote. The all-supported inventory first uses one bounded multi-chain Agent Wallet balance request; if it fails, the scanner falls back to per-chain read-only balance reads with concurrency `4` by default, capped at `4` inside the Agent Wallet scanner and `8` for the live-readonly matrix prefetch. Independent read-only token quotes use `SWEEP_DUST_QUOTE_CONCURRENCY`, default `3`, clamped to `1..4`, while execute submissions remain strictly sequential. Adaptive liquidity/security evidence lookups use `SWEEP_DUST_ADAPTIVE_ADMISSION_CONCURRENCY`, default `3`, capped at `4`; they remain read-only and preserve candidate order. Focused CLI custom scans using `--source-chains all-supported` default to a 10 minute matrix deadline and use the full matrix timeout for the scan cap so the default bounded scan can complete all supported chains without a separate timeout override. Inventory-only scans defer missing ERC-20 raw `balanceOf(account)` evidence until an explicit quote Preview and keep those rows non-executable as `deferredUntilQuote`; this avoids slow contract reads before the user selects a destination or tokens. Safe-only quote Preview resolves raw balances only for curated candidates; unknown tokens receive their non-executable risk verdict without an unnecessary RPC call. Include-unknown admission and every candidate that can become executable still require fresh raw balances, as does execute revalidation. Unknown ERC-20 `decimals()` and required `balanceOf(account)` reads are bounded by `SWEEP_DUST_ERC20_METADATA_TIMEOUT_MS`, default `10000` ms, and fail soft to non-executable zero-raw placeholders when evidence cannot be read. Native product transport uses only compiled curated same-chain public RPC origins; custom `*_RPC_URL`, metadata-RPC, or GeckoTerminal origins require a caller-injected read-only transport/resolver and are never passed to native fetch. With `SWEEP_DUST_ERC20_METADATA_AUTO=true` and `SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT=SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS`, missing `decimals()` may fall back to the exact compiled official GeckoTerminal origin; this sends token addresses only, never wallet addresses, balances, calldata, quote ids, or transaction payloads. If a deadline is reached, affected read-only scenarios return sanitized `status: "partial"` summaries instead of letting the process run until an external timeout kills it. If the local Agent Wallet CLI cannot be read in time, the UI gets a safe blocked status instead of raw command output.
Agent Wallet child process output is capped to 1 MB by default before parsing, so unexpectedly verbose CLI output fails closed instead of growing backend memory without bound.

Run the local setup doctor before previewing or executing swaps:

```powershell
npm.cmd run doctor
npm.cmd run doctor -- --offline --summary-only
```

If that command reports an older Node version while `node -v` reports a supported version, the npm lifecycle is using a different Node shim. Run the safety-critical entrypoints directly with the `node` binary that reported the supported version until PATH/npm is fixed:

```powershell
node --import tsx src\doctor.ts
node --import tsx src\liveReadonlyMatrix.ts
```

The doctor checks Node runtime support for `node:sqlite`, Agent Wallet adapter mode, reviewed CLI `8.0.0` (`6.0.0`/`6.1.3` read-only compatible) package resolution, isolated `MM_HOME`/`SWEEP_DUST_BYOK_MM_HOME` roots, bounded status/init/account probes, token registry state, storage hardening, read-only discovery, quote-only execution-authority status, and Preview-secret configuration. CLI resolution accepts an explicit absolute reviewed package or the standard reviewed global package location; it does not use arbitrary `PATH` shims or workspace cache discovery. Probes expose only allowlisted booleans and bounded recovery categories, never raw Agent Wallet diagnostics, active address, credentials, or `.env` values. `doctor -- --offline --summary-only` skips dotenv and CLI/network probes and returns only aggregate check counts, safe local remediation ids, and fixed external evidence categories.

`SWEEP_DUST_AGENT_WALLET_ADAPTER=cli` is the local MVP default. `SWEEP_DUST_AGENT_WALLET_ADAPTER=native` selects the future MetaMask-native API boundary and intentionally fails closed until a typed MetaMask Agent Wallet client is injected by the host surface.

### Production Boundary

The controlled CLI adapter is the current MVP inventory/quote/status transport boundary. Execution remains disabled before spawn until complete independently signed Agent Wallet authority can be verified. A future typed MetaMask Agent Wallet / Extension API should attest the same mandate inside the wallet host while exposing only wallet readiness, read-only balances, opaque expiring quote handles, execute-by-reviewed-handle, status, and recovery.

Ordinary users do not type wallet addresses, `.env` values, `previewHash`, `tokenRegistryHash`, quote handles, token addresses, calldata, raw diagnostics, or internal Preview/session tokens; the Skill or UI transport retains and submits those bindings internally.

The production API must not expose raw calldata, transaction requests, provider `request`, signing methods, private-key/BYOK material, third-party router calldata, quote IDs as public preview data, or any way for the local app to bypass MetaMask policy validation. MetaMask Agent Wallet is the only quote boundary and intended future execution boundary in this MVP; no execution authority is enabled in the current build.

Run the local safe E2E smoke before a demo or release candidate:

```powershell
npm.cmd run e2e:local
```

This scenario runner checks the doctor report, a fake-ready Agent Wallet preflight, demo dry-run planning, safe curated-token matrix cases across configured MetaMask-supported EVM chains, native gas top-up total-cap enforcement, cumulative gas top-up funding reserve preservation, native dust bridge planning, SQLite persistence reload, unsupported-chain rejection, execute-consent enforcement, and `--execute --demo-account` rejection. It uses no real Agent Wallet execution commands and cannot submit swaps.

Run live readonly network/quote checks when Agent Wallet is configured and you want to validate real balances and quote availability without any execute path:

```powershell
npm.cmd run e2e:live-readonly -- --help
npm.cmd run e2e:live-readonly
```

`--help` and `-h` exit before Agent Wallet adapter creation, balance scans, or network access.

For the generic all-supported read-only scan used by release validation, keep execution disabled and pass the route explicitly. Its summary reports the `destinationChainIds` set and does not expose a single `destinationChainId` or `destinationSymbol` when every supported destination is selected:

```powershell
npm.cmd run e2e:live-readonly -- --sweep-mode single-destination --source-chains all-supported --destination-chains all-supported --dry-run --scan-concurrency 4 --risk-mode include-unknown
```

For the keep-assets-on-source-chains mode, omit destination flags and request
`per-chain-native` explicitly:

```powershell
npm.cmd run e2e:live-readonly -- --sweep-mode per-chain-native --source-chains all-supported --dry-run --scan-concurrency 4 --risk-mode include-unknown
```

For long all-supported read-only Previews, keep the run bounded with explicit
deadlines:

```powershell
npm.cmd run e2e:live-readonly -- --sweep-mode per-chain-native --source-chains all-supported --dry-run --scan-concurrency 4 --risk-mode include-unknown --max-duration-ms 180000 --all-supported-scan-timeout-ms 120000 --command-timeout-ms 45000
```

Add `--progress-jsonl` to receive one bounded stderr event after each completed
source-chain Preview. Each event contains only its fixed type, phase, and
completed/total chain counts; stdout remains the final sanitized JSON report.

The main CLI and live-readonly CLI also accept user-facing aliases for the same
reviewed fields: `--destination-chain-id` for `--destination-chain`,
`--max-fee-per-transaction-usd` for `--max-fee-per-operation-usd`, and
`--max-slippage` for `--max-slippage-percent`. In `single-destination` mode,
`--destination-symbol` is validation-only: it must match the selected
destination chain native token, and the canonical native symbol is bound into
Preview and consent.

To measure real read-only provider latency without exposing wallet or quote
details, run one explicit route repeatedly:

```powershell
$env:SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT='READ_ACTIVE_AGENT_WALLET'
npm.cmd run preview:benchmark-live-readonly -- --sweep-mode single-destination --source-chains all-supported --destination-chain 8453 --destination-symbol ETH --dry-run --samples 5 --warmups 1 --scan-concurrency 4
```

The benchmark is serialized and never enables execute. It reports aggregate
P50/P95/min/max latency, pass/partial/fail/timeout counts, and bounded observed
chain/balance/executable-count ranges. It omits wallet and token addresses,
symbols, Preview and registry hashes, quote identifiers, diagnostics, and raw
provider output. The command succeeds only when every measured sample reaches
`pass` without a deadline; partial, failed, or timed-out samples remain visible
but return a non-zero exit status.

For a shorter read-only inventory parity report before a demo, run:

```powershell
npm.cmd run start:cli -- --inventory-parity --sweep-mode single-destination --source-chains all --destination-chain optimism --destination-symbol ETH --risk-mode include-unknown
```

This uses the same quote-mode preview pipeline and prints only aggregate counts: Agent Wallet inventory count, preview balance count, executable route count, blocked count, inventory gap, and grouped blocker categories such as unsafe token risk, missing liquidity evidence, raw balance unavailable, no quote, policy/caps, and gas reserve protected. It does not print token addresses, wallet addresses, raw skip reasons, quote IDs, polling IDs, transaction hashes, calldata, or provider payloads.

This runner requires exact read-only consent for the active Agent Wallet and reads that active address only for an internal alignment check. It then scans all configured MetaMask-supported EVM chains and quotes the supported network matrix in `quote` mode only. The ordinary compact path is `--summary-only`: it returns only sanitized route, fee, executable-count, blocked-count, skipped-group, destination, and expected-result summaries, and omits wallet identifiers, Preview hashes, registry hashes, quote identifiers, diagnostics, token addresses, calldata, and raw provider output. The full JSON report is controlled operator evidence only and may include `previewHash` and `tokenRegistryHash` so a later real canary can prove it is still bound to the reviewed Preview; it still does not print full or shortened wallet addresses, token addresses, private keys, quote IDs, raw skip reasons, or raw quote output, and never calls Agent Wallet execute commands.

For bounded registry-update previews, `SWEEP_DUST_LIVE_READONLY_MIN_DUST_USD`, `SWEEP_DUST_LIVE_READONLY_MAX_DUST_USD`, `SWEEP_DUST_LIVE_READONLY_MAX_FEE_PER_OPERATION_USD`, and `SWEEP_DUST_LIVE_READONLY_NATIVE_GAS_RESERVE_USD` can adjust the live-readonly policy caps while keeping `execute: false`. `SWEEP_DUST_LIVE_READONLY_MAX_FEE_PER_OPERATION_USD` is a cap for each operation, not an aggregate sweep cap; `SWEEP_DUST_LIVE_READONLY_MAX_FEES_USD` remains a legacy alias. `SWEEP_DUST_LIVE_READONLY_MAX_TOTAL_USD` is a deprecated compatibility input and is not part of the ordinary Preview UX. Quote summaries expose `estimatedFeesUsd`, `maxEstimatedFeePerOperationUsd`, and the applied `maxFeePerOperationUsd` cap. Profitability-first (`--allow-uneconomic-swaps` = `false`) is the default; add `--allow-uneconomic-swaps` (`true`) only when the user explicitly prefers zero-net cleanup over net profit (natural intent may infer the same mode from clear wording such as `all dust` or `всю пыль`, but not from `from all chains` alone). The mode can admit zero-net dust routes after quote/fee/slippage checks, but still cannot execute from the read-only command. For an already selected Agent Wallet, set `SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT=READ_ACTIVE_AGENT_WALLET`. That exact flag authorizes only read-only inventory and quote checks; it cannot enable execute. Raw wallet key material is not an alternative input.

For local curation only, set `SWEEP_DUST_PRIVATE_CURATION_CANDIDATES_PATH` to write an opt-in private artifact containing `risk_not_executable` candidate token metadata. The file is created exclusively with owner-only mode or a verified private Windows ACL; if private permissions cannot be verified, the new file is removed and the command fails. The public live-readonly report returns only `{ written, candidateCount }` for that artifact and still omits token addresses, balances, raw reasons, quote IDs, calldata, and wallet secrets. Do not commit or ship the private artifact; use it only as input for token safety review, governance metadata, registry signing, and a fresh preview. To inspect curation progress without exposing private artifact contents, run `npm.cmd run curation:status -- --private-candidates <private-candidates.json> --draft <draft.json> --provider-evidence <provider-evidence.json> --positive-evidence <positive-evidence.json> --evidence <evidence.json> --review <review.json> --proposed-registry <proposed-registry.json> --signature <proposed-registry.sig.json> --public-key <registry-public.pem>`; it prints only presence/count/signature-verified summaries, bounded review blocked-code counts, and a bounded `nextAction`. When draft entries are blocked only by metadata verification, sellability, and liquidity evidence gaps, and provider/positive evidence is absent, `curation:status` points the next action at explicit-consent provider evidence collection.

To prepare a local curation workspace from that private artifact, run `npm.cmd run curation:prepare -- --input <private-candidates.json> --draft-output <draft.json> --evidence-output <evidence.json> --reviewed-at YYYY-MM-DD`. Draft entries remain `riskLevel: "unknown"` and `executableByDefault: false`. External provider collection requires explicit scoped token-address disclosure consent and returns aggregate evidence only. Review and registry-patch commands can prepare an unsigned proposed registry, but they do not make a token executable. The proposal remains inactive until governance review, `registry:sign`, `registry:verify`, and a fresh Preview; even then the current build remains quote-only until Agent Wallet execution authority is independently verified.

Real swap canaries are unavailable in the current quote-only build. Do not set legacy real-swap consent variables, call an execute endpoint, or run `mm swap execute`. Before any future canary, the project must verify an independently signed complete Agent Wallet authority bundle, revalidate the exact CLI package and bound account immediately before spawn, create a fresh non-expired Preview, show the exact quote to the user, and obtain fresh bounded consent for that unchanged Preview.

The retained execution/recovery code and its tests are defensive scaffolding, not enabled product capability. `awaiting_mfa`, `pending`, and `broadcasted` remain non-terminal; only confirmed terminal status may ever be reported as completed.

Verify that the configured safe chain allowlist still matches the current MetaMask Agent Wallet EVM chain surface:

```powershell
npm.cmd run chains:audit
```

This read-only check calls `mm chains list --toon`, parses only EIP-155 chain ids, and returns production mainnet counts plus missing/extra chain ids. Known Agent Wallet testnets are reported as `diagnosticOnlyAgentWalletChainIds`; any other extra EIP-155 chain is reported as `unclassifiedAgentWalletChainIds` and fails the audit until the chain is deliberately classified or added. The command reports balance coverage only as `reviewed-local-config`; `mm chains list` alone does not prove per-chain balance behavior. The report separates Agent Wallet ERC-20 discovery from native-balance discovery: Avalanche and Celo remain Agent Wallet ERC-20 discovery chains, while their native balances are reported under RPC native fallback chain ids `[43114, 42220]`. It does not print raw CLI output, wallet addresses, balances, quote ids, or transaction identifiers.

For chains where `mm wallet balance` does not currently expose balances, the live scanner can add read-only discovery without changing the execution boundary:

- Native balances: configure that chain's `*_RPC_URL` and `SWEEP_DUST_NATIVE_PRICE_USD_<SYMBOL>` such as `SWEEP_DUST_NATIVE_PRICE_USD_AVAX`, or use the curated public read-only RPC and CoinGecko native-price fallback for supported mainnet native assets. The RPC client reads only native balance, converts it to USD locally or through the bounded public price fallback, and never receives Agent Wallet execution identifiers.
- ERC-20 balances: MetaMask Agent Wallet is the only product inventory source and scans the active EVM address across supported chains. Bounded RPC fallbacks may resolve only metadata (`decimals`) or exact `balanceOf(account)` for identities Agent Wallet already discovered; they cannot enumerate the wallet or add executable candidates. `SWEEP_DUST_ERC20_DISCOVERY_URL` is ignored and should be removed from local configuration.
- Unknown Agent Wallet ERC-20 balances first use safe decimals/raw fields when Agent Wallet balance inventory supplies them, then fall back to read-only `decimals()` and `balanceOf(account)` through compiled curated same-chain public RPC origins. Registry-known Agent Wallet ERC-20 rows use the same read-only `balanceOf(account)` fallback when the displayed amount would otherwise convert to zero raw units. Custom RPC or metadata origins are accepted only with a caller-injected read-only transport/resolver, never by the native product fetch path. This resolver is cached per preview, bounded by `SWEEP_DUST_ERC20_METADATA_TIMEOUT_MS`, and performs read-only contract calls only; it never supplies execution payloads or bypasses Agent Wallet quotes.

Discovery only makes balances visible. Real execution still requires curated token registry approval, risk checks, reviewed preview intent, policy caps, and MetaMask Agent Wallet executable quote handles.

Generate a release readiness summary:

```powershell
npm.cmd run release:check
```

This command is a production gate only in the sense that it must fail while mandatory evidence is absent. In the current quote-only build the independently signed Agent Wallet execution authority is absent, so it must not produce a green production-release claim. Structural/package checks remain useful local evidence but cannot replace authority, independent security review, cross-platform evidence, or future terminal canaries.

CI and unattended local verification must use `npm.cmd run release:check:structural`. It never executes swaps and cannot authorize or replace the production gate. Run `build` after source changes before either check, and do not run release checks in parallel with `build` because `build` cleans and rewrites compiled output.

Run the local security audit:

```powershell
npm.cmd run security:audit-local
```

This checks that the release manifest excludes local secrets/runtime state, required release files and safety docs are present, and no package script embeds real swap consent.

Generate a safe release manifest:

```powershell
npm.cmd run release:manifest
```

The manifest lists release files and SHA-256 hashes only, including the full installable `skills/sweep-dust` package: launcher, standalone runtime, runtime manifest, permission manifest, public registry, detached signature, public verification key, contract, safety reference, and workflow. It excludes local runtime state, Agent Wallet homes, dependency folders, `.env`, private keys, state backup files, screenshots, and internal planning notes.

Build the normal-user Skill-only package:

```powershell
npm.cmd run build
npm.cmd run skill:package
npm.cmd run skill:verify-package -- --package .release\sweep-dust-skill-0.1.0-<timestamp> --root .
```

This package contains exactly the 11 reviewed files under `skills/sweep-dust` plus `release-manifest.json`. The manifest explicitly records `executionMode: "guard-mode-consent-bound"` and `requiresExternalAgentWalletAuthority: true`; verification checks internal manifest integrity and pinned Ed25519 token-registry public key SHA-256 (`d3660710ae22ead36188d343a30bfabc39819eb620cf2ef963e6b28799860a33`) even without `--root`, and compares runtime/registry bytes against the source tree when `--root` is supplied. It has no developer source, server, Web UI, dependencies, install hooks, local state, or external execution providers. Use `skill:sign-package` and `skill:verify-signature` (with optional `--root`) for the same detached Ed25519 publication boundary as the full release bundle. See [Standalone Skill package lifecycle](docs/skill-package-lifecycle.md) for host-managed install, update, and rollback rules. Updating or rolling back the runtime invalidates existing Preview sessions and requires a fresh Preview and consent.

Build the full developer/operator release bundle:

```powershell
npm.cmd run build
npm.cmd run release:bundle
```

This creates a versioned package directory under `.release/` by copying only files listed in the safe release manifest, then writes `release-manifest.json` for SHA-256 verification. That manifest carries the same mandatory quote-only/external-authority fields as the Skill package. `release:bundle` fails unless both the compiled developer runtime and standalone skill runtime artifacts exist, so run `build` first and wait for it to finish before any release check or bundle command.

For a byte-reproducible bundle, set `SOURCE_DATE_EPOCH` to the same non-negative Unix timestamp on each builder, or pass `--generated-at-unix-seconds <value>` to `release:bundle`. With identical source files and timestamp, the manifest and all packaged files are byte-identical even when the output directory receives a numeric suffix.

Verify a generated release bundle before sharing it (omit `--root` for detached packages, or pass `--root .` to byte-compare against the source tree):

```powershell
npm.cmd run release:verify-bundle -- --bundle .release\sweep-dust-agent-wallet-mvp-0.1.0-<timestamp> --root .
```

Publication is a stricter, separate boundary. `publish:check` requires the exact verified bundle (with optional `--root`) and its detached Ed25519 publisher signature, a separately signed independent review of those exact manifest bytes, and a separately signed six-run Windows/macOS/Linux × Node 22.18.0/24 evidence payload. The three signers must be distinct and their SHA-256 fingerprints must already be compiled into the release trust policy; command-line keys select evidence but never enroll trust.

CI writes one digest-bound `portable-release-run-evidence` record per matrix job and aggregates exactly six reproducible records into `cross-platform-runtime-evidence.json`. That aggregate is deliberately an **unsigned candidate**. An approved independent matrix signer must review and sign it before `publish:check`; CI output, an arbitrary public key, or a locally generated self-signature is not publication authority. Current empty compiled trust lists therefore keep production publication fail-closed.

The verifier reads the package-local `release-manifest.json`, checks every packaged file byte length and SHA-256 hash, verifies compiled runtime relative imports resolve to packaged files, and fails if the bundle contains extra forbidden paths such as `.env`, `.mm-home`, `.sweep-dust`, dependency output, state locks/backups, compiled test output, or credential-like public release text including private-key material, webhook secrets, and JWT-like tokens.

Sign a verified bundle before publishing it, then verify the detached signature with the corresponding public key:

```powershell
npm.cmd run release:sign-bundle -- --bundle .release\sweep-dust-agent-wallet-mvp-0.1.0-<timestamp> --private-key C:\secure\release-ed25519-private.pem --root .
npm.cmd run release:verify-signature -- --bundle .release\sweep-dust-agent-wallet-mvp-0.1.0-<timestamp> --public-key C:\secure\release-ed25519-public.pem --root .
```

`release:sign-bundle` first verifies the complete bundle, then signs the exact `release-manifest.json` bytes. Its deterministic `.sig.json` artifact is stored beside, never inside, the bundle. Keep the Ed25519 private key outside the repository and distribution package; verification prints only hashes, byte counts, file count, algorithm, and public-key fingerprint.

Run a verified release bundle with production dependencies:

```powershell
cd .release\sweep-dust-agent-wallet-mvp-0.1.0-<timestamp>
npm install --omit=dev
npm start
```

After `npm install --omit=dev`, use only compiled production scripts inside the package: `npm start`, `npm run start:cli`, and `npm run doctor:prod`. Development scripts that call `tsx`, tests, release tooling, and live matrix harnesses require the source workspace with dev dependencies.

## Safe Workflow

Check local execution readiness without scanning, quoting, creating jobs, or executing swaps:

```powershell
npm.cmd run preflight
```

The JSON output includes `generatedAtUnixSeconds`, `durationMs`, `tokenRegistryHash`, safe provider configuration, and active-job recovery diagnostics when a previous sweep is still `queued`, `running`, or `awaiting_mfa`.
The command exits with code `0` when ready and `2` when blocked, while still printing the JSON checklist.
The shortcut uses explicit `per-chain-native` mode, so it checks the no-bridge flow without choosing a hidden destination chain.

Dry run with demo balances:

```powershell
npm.cmd run dry-run
```

The shortcut uses explicit `per-chain-native` mode with all supported source chains, demo balances, and adaptive unknown-token admission.

Read live Agent Wallet balances without quotes:

```powershell
$env:MM_CLI_PATH='<absolute path to mm.cmd>'
$env:MM_HOME=(Join-Path (Get-Location) '.mm-home')
$env:SWEEP_DUST_BYOK_MM_HOME=(Join-Path (Get-Location) '.mm-home-byok')
npm.cmd run live-scan
```

The bundled live-readonly default scans the full supported source-chain set with bounded parallel read-only chain scanning, explicit `per-chain-native` mode, and bounded unknown-token admission. Unavailable chains or a reached deadline produce a sanitized partial result while other chains continue. Focused quote validation accepts explicit route flags; malformed or duplicate flags fail before wallet access. This path always reports `execute: false` and cannot grant submission authority.

Get live quotes without executing swaps:

```powershell
npm.cmd run quote
```

The shortcut requests a read-only `per-chain-native` Preview with adaptive unknown-token admission: ERC-20 dust stays on its source chain and targets that chain's native token. To collect into one chain, call the CLI with an explicit route, for example:

```powershell
npm.cmd run start:cli -- --quote --sweep-mode single-destination --source-chains all --destination-chain linea --destination-symbol ETH --min-net-usd 0 --risk-mode include-unknown
```

For long read-only Preview runs, add `--progress-jsonl` to print bounded
inventory/quote progress to stderr while the final sanitized Preview remains
the only stdout JSON payload.

To collapse that progress stream into a safe timing summary, wrap the Preview
with:

```powershell
node scripts/safe-preview-summary.mjs --progress-timing -- node skills\sweep-dust\scripts\sweep-dust.mjs preview --intent "swap all dust into native tokens on each chain" --allow-external-token-risk-lookup --max-per-token-usd 100 --max-fee-per-operation-usd 1 --max-slippage 10 --progress-jsonl
```

The wrapper reports only aggregate counts, bounded blocker buckets, duration,
and stage timings. It suppresses raw token addresses, wallet identifiers,
quote ids, calldata, and raw Agent Wallet diagnostics.

Native gas top-up is planned during quote/execute mode when a selected source chain cannot cover both the configured post-execution reserve and the estimated fees of its dependent dust operations. If an executable curated dust quote fails with `insufficient_native_gas`, Preview also attempts a bounded native gas top-up quote and one dust quote retry before the token is skipped. The agent computes the pre-execution target, USD shortfall, and safety buffer, quotes a native route such as `ETH -> ETH` or `ETH -> POL`, inserts a `gas_top_up` step before the dust step, and shows the source chain, target chain, native amount, USD value, reserve breakdown, and route fee in Preview. It skips the affected dust step if the top-up route or per-operation fee cap is unsafe:

```powershell
$env:SWEEP_DUST_NATIVE_GAS_RESERVE_USD='0.50'
npm.cmd run quote -- --native-gas-reserve-usd 0.50
```

Native gas top-up value is bound to the reviewed Preview; each top-up route fee must stay within the per-operation `--max-fee-per-operation-usd` cap. The initial amount is the shortfall plus a 25% buffer. If that buffer cannot also absorb the quoted top-up route fee, Preview requotes at most three times and fails closed unless the amount stabilizes. Funding selection accounts for accepted top-up value plus quoted route fees before accepting a funding chain, falls back or skips instead of draining that funding chain below its own native reserve, and does not collect native surplus from chains already funding gas top-ups in the same plan. After a native gas top-up quote completes, executor polls the target-chain pre-execution target before submitting the dependent dust quote and records source chain, target chain, attempt count, and delay in sanitized audit metadata. The defaults are `SWEEP_DUST_NATIVE_GAS_READINESS_ATTEMPTS=30` and `SWEEP_DUST_NATIVE_GAS_READINESS_DELAY_MS=10000`; values are bounded so the wait cannot become unbounded. If the target still is not visible after the wait window, execution pauses with `native_gas_top_up_not_ready` instead of retrying dust execution while gas is unavailable. Preview `grossUsd` still reports only dust value, so the user can distinguish dust collected from gas prefunding.

When at least two selected ERC-20 routes leave the same source chain, Preview also compares the reviewed direct cross-chain routes with `token -> source native` swaps followed by one source-native bridge. It selects consolidation only when every local swap and the shared bridge fit the per-operation fee cap, their combined estimated fee is strictly lower, and both expected and minimum final native output are no worse than the sum of the direct quotes; ties, quote failures, cancellation, or a Preview deadline keep the direct routes. Independent token-to-source-native quote reads use a shared concurrency cap of four, start in deterministic source-chain round-robin order, and merge back into canonical plan order; a source-native bridge quote never starts before the chosen local stage finishes. If an aggregate fallback bridge is unavailable or exceeds the fee/min-net bounds, Preview may salvage only the deterministic canonical token prefix sizes `N`, `ceil(N/2)`, then `1`, with at most three bridge quote attempts. Only the largest attempted safe prefix is retained; every remainder stays visibly skipped and no token is duplicated. The public asset rows show the local operation, `source_native_consolidation` strategy, and final destination chain. The execution group remains batch-ready for the local swaps but executes sequentially until MetaMask supports reviewed batch execution. After the final local swap reaches terminal success, the executor waits for the reviewed native amount to become visible before submitting the shared bridge. An incomplete group, missing gas funding, stale balance, or readiness timeout removes or pauses the whole dependent route instead of leaving a standalone bridge.

Source chains can be listed explicitly or selected with safe sugar. Omitting source chains or passing `--source-chains all` expands only to the supported chain allowlist. `--source-chains ethereum,polygon,op-mainnet` maps aliases to the allowlist, and exclusions such as `--source-chains all,!arbitrum` remove chains from the allowlist without enabling unsupported networks. Destination chain accepts the same supported ids and aliases but has no route default outside setup preflight; the final collection chain must be explicit. Alias matching is case-insensitive, so `OP Mainnet`, `op_mainnet`, and `op-mainnet` all resolve to the same supported chain. A destination symbol typo such as Base/POL or Polygon/ETH fails before Preview instead of creating a mismatched route contract.

Native dust on non-destination source chains is also collectible. The agent preserves `nativeGasReserveUsd` on each source chain, applies `nativeSweepPercent` to the sendable surplus, first quotes the route to estimate source-side fees, deducts those fees from the sendable surplus, and requotes until the fee-adjusted quote is stable. It adds a `native_bridge` step only when the destination chain does not already meet `destinationNativeTargetUsd`, that verified surplus is at least `nativeMinBridgeUsd`, stays under `maxDustUsdPerToken`, and passes min-net after route fees and the per-operation fee cap. If route fees keep moving enough to endanger the source reserve, `nativeSweepPercent` is `0`, the destination already has the requested native target, or the fee-adjusted surplus is below the native bridge minimum, the native bridge is skipped. Destination-chain native balance is left in place because it is already on the final chain.

The ordinary flow has one slippage control: `maxSlippagePercent`, default `0.5` and capped at `10`. Without an explicitly selected higher maximum, Sweep Dust makes only the `0.5%` quote attempt. When the user selects a higher maximum, Sweep Dust starts at `min(0.5, maxSlippagePercent)` and retries at most once at that reviewed maximum when the first quote fails. Internally, `slippagePercent` records the deterministic first-attempt cap. Advanced API/CLI callers may explicitly provide another first-attempt `slippagePercent`, but it cannot exceed `maxSlippagePercent`. Both values remain bound into Preview and consent, and any change requires a fresh Preview.

Ordinary Preview requests also omit aggregate total caps and native reserve tuning. The selected Preview value is derived from the assets that remain selected, and the native gas reserve is derived per source chain from the selected assets plus the reviewed per-operation fee cap. Advanced callers may still provide `nativeGasReserveUsd` explicitly; that manual value is then bound into the fresh Preview and consent.

The current build stops at quote review. Any future wallet-host policy UI must use typed authoritative fields from MetaMask rather than local assumptions, and execution still requires fresh exact review and consent.

Execute after reviewing the quote through the browser UI or the local HTTP API. Direct CLI execute is intentionally not a standalone one-command path because execute mode must be bound to a reviewed preview hash.

## Useful Flags

- `--source-chains all`
- `--destination-chain 59144`
- `--destination-symbol ETH`
- `--custom-only`
- `--min-dust-usd 0`
- `--max-dust-usd 100`
- `--min-net-usd 0`
- `--max-fee-per-transaction-usd 1` (`--max-fee-per-operation-usd` and `--max-fees-usd` remain compatibility aliases)
- `--max-slippage 0.5` (`--max-slippage-percent` remains a compatibility alias; explicitly select a higher value only when reviewed)
- `--state-path .sweep-dust/state.json`
- `--audit-log-path .sweep-dust/audit.jsonl`
- `--job-log-path .sweep-dust/jobs.jsonl`
- `--include-raw`
- `--include-tokens 59144:0x...` to restrict candidates to explicit chain-qualified token addresses.
- `--ignore-tokens 42161:0x...` to remove explicit chain-qualified token addresses before policy, quote, or execution planning.

Storage env:

- `SWEEP_DUST_STATE_PATH=.sweep-dust/state.json`
- `SWEEP_DUST_STORAGE_KIND=atomic-state` to explicitly select the default atomic local state file for quote, dry-run, and local inspection.
- `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY=<16+ character local secret>` to encrypt atomic-state snapshots, `.bak` backups, SQLite job/audit JSON payloads, and legacy JSONL job/audit payloads with AES-256-GCM. Controlled real execute and execute preflight require this key; quote/dry-run/local inspection can still run without it. Plaintext atomic state, SQLite payload rows, and JSONL payload lines can still be read until migrated or rewritten encrypted after the key is configured; the previous valid plaintext atomic snapshot is also rewritten as encrypted `.bak`. Run `npm.cmd run storage:migrate` to dry-run cleanup of readable plaintext active atomic state, `.bak`, and legacy JSONL artifacts, then `npm.cmd run storage:migrate -- --apply` to encrypt those artifacts in place. Encrypted state fails closed without the same key instead of falling back to empty state.
- `SWEEP_DUST_STORAGE_KIND=sqlite` to use the transactional SQLite backend. Real execute, `/sweeps/preflight`, `/jobs`, and `/sweeps/execute` require this setting.
- `SWEEP_DUST_SQLITE_PATH=.sweep-dust/state.sqlite`
- `SWEEP_DUST_STORAGE_KIND=jsonl` to use the legacy append-only `.jsonl` job and audit files.

Any other `SWEEP_DUST_STORAGE_KIND` value is treated as a setup blocker. The backend fails closed instead of silently falling back to local atomic state when a production storage mode is misspelled or not implemented.
Use `sqlite` for durable single-node demos, local production-style operation, and any real execution. A hosted multi-user service still needs a separate remote database and auth design.

Create an online SQLite backup with `npm run storage:backup`. The command fsyncs and re-verifies the published backup, not only its temporary source. Before any cutover, run `npm run storage:restore-drill -- --input <backup.sqlite> --target <new.sqlite>` with the same local encryption key. The drill copies into a new dedicated target, never overwrites a file, fsyncs it, and rechecks SQLite integrity, authenticated job/audit bindings, decryptability, row counts, and exact copied bytes. It does not activate or replace the live database. `storage:verify-backup` remains the read-only verification command. `--help` and `-h` take precedence in all three commands and exit before reading or writing storage. Stop Sweep Dust and obtain separate explicit approval before any manual active-database cutover.

Jobs and audit records are not automatically purged: preserving them is safer for recovery and incident review. Per-job audit events and payload sizes are bounded, and real execution stops before free storage falls below 128 MiB. Archive a verified SQLite backup and intentionally rotate old state only after the backup has been checked; the Skill never deletes execution history on its own.

Atomic state lock, backup, and corrupted-state files are preserved next to the configured state path with `.lock`, `.bak`, and `.corrupt-*` suffixes. With `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY` configured, normal atomic snapshots, valid `.bak` files, SQLite `job_json`/`event_json` payloads, and JSONL job/audit payload lines are encrypted; `.lock`, SQLite indexes/WAL metadata, corrupt artifacts, and authorized diagnostics are not fully encrypted by this app. `npm run doctor` reports only safe storage hardening states/counts for these artifacts, never file contents. `npm run storage:migrate` dry-runs by default and `npm run storage:migrate -- --apply` encrypts readable plaintext active atomic state, `.bak`, and legacy JSONL job/audit lines in place. When the encryption key is missing, the dry-run reports separate blocked actions for each readable plaintext artifact class and only includes JSONL line counts, not payload contents. Real execute and execute preflight block when the encryption key is missing, readable plaintext active atomic state/`.bak`/legacy JSONL artifacts remain, storage artifacts are unreadable, persistent atomic locks exist, corrupt atomic artifacts remain, or SQLite WAL/SHM metadata is orphaned without the configured SQLite database file. SQLite WAL/SHM metadata beside an existing SQLite database is diagnostic only because active SQLite can legitimately create it; use `npm run storage:migrate -- --checkpoint-sqlite` to dry-run an explicit SQLite checkpoint, then `npm run storage:migrate -- --apply --checkpoint-sqlite` to request `PRAGMA wal_checkpoint(TRUNCATE)` without manually deleting WAL/SHM files. Corrupt artifacts remain manual-review items. Treat all local state files like operational logs: they may contain job, audit, quote, polling, or transaction metadata and should not be shared publicly. A persistent `.lock` means another writer is active or a previous process exited mid-write; inspect the process before removing it.

Quote provider and disabled execution boundary:

- MetaMask Agent Wallet is the only quote provider. Swap execution is disabled before spawn until an independently signed complete Agent Wallet bundle manifest is verified.
- `SWEEP_DUST_INCLUDE_TOKENS=59144:0x...` optionally restricts candidates to explicit `chainId:token` entries. This does not make unknown or unsafe tokens executable.
- `SWEEP_DUST_IGNORE_TOKENS=42161:0x...` optionally removes matching `chainId:token` entries before policy, quote, or execution planning.
- `SWEEP_DUST_SWEEP_MODE=single-destination` or `per-chain-native` is required for any routed Preview. Inventory-only live-readonly scans may omit it because they do not bind a route or request quotes.
- `SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS` plus explicit `SWEEP_DUST_SWEEP_MODE` optionally add a custom route to the inventory-only live-readonly default. `single-destination` requires `SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN` or `SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAINS`; `per-chain-native` uses only source chains and omits destination guards. `SWEEP_DUST_LIVE_READONLY_SCENARIO_ID` can name that read-only route. Set `SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM=true` to run only that route for focused adaptive validation.
- Low-level API/CLI calls without natural intent remain conservative. Preview stays `safe-only` unless precise scoped external-token-evidence consent is present. `include-unknown` never admits a token by itself: uncurated tokens still need confirmed identity, raw balance, bounded safety evidence, a valid MetaMask quote, and policy/fee/slippage/route checks. Explicit unsafe signals remain blocked.
- `SWEEP_DUST_ERC20_METADATA_AUTO=true` with `SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT=SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS` enables read-only external token metadata fallback for missing ERC-20 decimals. It does not fetch wallet balances, execution payloads, approvals, quotes, or calldata.
- No current environment flag can enable submission. Generic CLI callers and the bundled Skill both remain blocked before spawn until independently verified Agent Wallet execution authority is installed.
- Raw wallet private keys, mnemonics, recovery phrases, and seed phrases are not accepted from `.env`, CLI arguments, HTTP, UI, or Skill input. Read-only inventory and quote identity checks use only the active encrypted BYOK Agent Wallet session.

Safe token metadata lives in `config/token-registry.json`. The registry is the curated execution override/blocklist surface for sweep planning: Agent Wallet may return other ERC-20 balances, and valid unknown dust appears in low-level safe-only Preview as a non-executable risk skip. Bundled Skill natural-intent Preview and explicit `riskMode: "include-unknown"` / `SWEEP_DUST_RISK_MODE=include-unknown` can admit uncurated dust for that preview only when discovery supplies bounded token metadata/raw amount, safety feeds do not downgrade it, MetaMask Agent Wallet returns an executable quote handle, and policy caps, fees, slippage, route, and profitability checks pass. Malformed unknown token rows remain ignored. Per-run `includeTokens` and `ignoreTokens` filters can narrow candidates, but they cannot override an unsafe safety verdict. Each registry entry can include `riskLevel`, `riskReasons`, `executableByDefault`, and a `governance` object. Missing risk metadata defaults to `safe` for backwards-compatible Preview/local inspection, but real execute with signed-registry enforcement requires every executable registry entry to set `riskLevel: "safe"`, non-empty `riskReasons`, `executableByDefault: true`, and `governance.reviewedAt`, `governance.reviewer`, non-empty `governance.evidence`, and `governance.rollbackTrigger` explicitly. Valid risk levels are `safe`, `unknown`, `suspicious`, `spam`, and `unsellable`; only `safe` entries may set `executableByDefault: true`. Executable token additions must also update `docs/token-registry-governance.md` with curation evidence, changelog entry, and rollback trigger before the registry is signed.
Set `SWEEP_DUST_ADAPTIVE_ADMISSION_PATH` to a local JSON array, or `{ "admissions": [...] }`, for ephemeral per-preview positive admission of unknown dust. Set `SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO=true` only with explicit consent to send candidate token addresses to the compiled official DexScreener, GeckoTerminal, and GoPlus origins; optional built-in Honeypot.is checks likewise use the compiled official origin. Provider calls are bounded and retry only transient failures. If an official provider omits a candidate, `SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_PATH` may supply a bounded local reviewed JSON feed. Custom provider and reviewed-security URLs are accepted only with an injected test transport and never receive the production GoPlus bearer. Complete positive evidence can admit a token for the current Preview; benign provider or coverage gaps may remain warning-tier. Explicit proxy, owner-control/mint, mutable supply/fee/trading/blacklist controls, tax above policy, honeypot/cannot-sell, blacklist, paused/frozen, sanctions, and unsafe feed/simulation evidence are hard blocks. Admission only allows quote creation and cannot bypass policy, fee, slippage, profitability, route, approval, or consent guards.
Optionally set `SWEEP_DUST_TOKEN_SAFETY_FEED_PATH` to a bounded local reviewed JSON array with entries such as `{ "chainId": 59144, "token": "0x...", "level": "unsellable", "reasons": ["Safety feed: honeypot detected"] }`. Entries may also carry bounded simulation verdicts; they can only downgrade curated or adaptively admitted tokens before quote creation and cannot make an unsafe token executable. Arbitrary remote token-safety URLs are rejected by the native production runtime.
For simulator integrations, prefer `SWEEP_DUST_TOKEN_SIMULATION_FEED_PATH` over raw verdict entries. It accepts only bounded trace-result fields for `transfer`, `approval`, `sell`, and `state`, then converts them into non-executable `spam`, `unsellable`, or `suspicious` risk entries. Unsupported fields such as calldata, targets, transactions, or provider payloads fail closed; the trace feed cannot mark a token safe or executable.

Security boundary: native production provider fetches use only the compiled official DexScreener, GeckoTerminal, GoPlus, and Honeypot.is origins. Custom provider base URLs and remote reviewed-security endpoints are accepted only with an injected test transport and never receive the production GoPlus bearer. Arbitrary remote token-safety feeds are not a production trust source; use a bounded local reviewed feed instead. Explicit proxy, owner-control, mint, mutable-supply, mutable-fee/trading, blacklist-control, high-tax, honeypot, sanctions, paused, frozen, and cannot-sell evidence is always non-executable.

You can also enable the optional GoPlus token security adapter for provider-specific reputation and honeypot-style risk downgrades on curated registry candidates:

```powershell
$env:SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED='true'
$env:SWEEP_DUST_GOPLUS_API_TOKEN='<redacted>'
$env:SWEEP_DUST_GOPLUS_BASE_URL='https://api.gopluslabs.io/api/v1/'
$env:SWEEP_DUST_GOPLUS_TIMEOUT_MS='2500'
```

When enabled, native GoPlus fetches use the exact compiled official origin. Benign incomplete or omitted coverage may remain warning-tier so the token can reach MetaMask quote/simulation, but explicit proxy, owner-control/mint, mutable supply/fee/trading/blacklist controls, tax above policy, honeypot/cannot-sell, blacklist, paused/frozen, or sanctions signals hard-block it. GoPlus cannot override a safety downgrade into execution. Missing API tokens, non-2xx responses, malformed whole-response data, and exhausted timeouts fail closed.
Override the registry with:

```powershell
$env:SWEEP_DUST_TOKEN_REGISTRY_PATH='config/token-registry.json'
```

Registry entries must use supported MetaMask Agent Wallet chain ids only and may not repeat the same `chainId` + token address pair.

Optional signed registry verification:

```powershell
$env:SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH='C:\secure\registry-ed25519-public.pem'
$env:SWEEP_DUST_TOKEN_REGISTRY_SIGNATURE_PATH='config/token-registry.json.sig.json'
npm.cmd run registry:verify -- --registry config/token-registry.json --signature config/token-registry.json.sig.json --public-key $env:SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH
```

Sign a curated registry update locally:

```powershell
$env:SWEEP_DUST_TOKEN_REGISTRY_PRIVATE_KEY_PATH='C:\secure\registry-ed25519-private.pem'
npm.cmd run registry:sign -- --registry config/token-registry.json --signature config/token-registry.json.sig.json --private-key $env:SWEEP_DUST_TOKEN_REGISTRY_PRIVATE_KEY_PATH
```

The signature file is detached JSON:

```json
{
  "alg": "ed25519",
  "registrySha256": "64 lowercase hex characters",
  "registryByteLength": 1234,
  "signedAtUnixSeconds": 1781685700,
  "signature": "base64-signature-over-token-registry-json"
}
```

`registry:sign` signs the exact registry JSON bytes and prints only redacted metadata: registry path, signature path, hash, byte length, signing timestamp, and algorithm. `registry:verify` loads the same registry and detached signature with a public key and prints only safe metadata plus the public key fingerprint. Do not commit or ship the private key. Commit or distribute only the curated registry JSON, detached `.sig.json`, and the public verification key. When `SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY` or `SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH` is set, startup and every registry load fail closed if the signature file is missing, malformed, has mismatched declared registry hash/byte length, or does not verify the exact registry JSON bytes. `SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE` controls preflight diagnostics only; real execute paths always require a verified signature and cannot be disabled. `GET /registry` exposes verification status, signed registry hash/byte length/timestamp, and the public key fingerprint, never the key itself or raw signature.

## HTTP API

Start the local API:

```powershell
npm.cmd run server
```

The local UI binds a random `127.0.0.1` port, prints the exact URL, and opens
it in the system browser. It does not bind to the LAN. Set
`SWEEP_DUST_OPEN_BROWSER=false` to suppress opening the browser.

For scripts that need a stable local endpoint, set an explicit port before
starting the server:

```powershell
$env:SWEEP_DUST_PORT = '8787'
npm.cmd run server
```

Health check:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/health
```

For PowerShell/API scripts, configure a stable local token before starting the server, then send it explicitly:

```powershell
$env:SWEEP_DUST_API_TOKEN = '<32+ character local random token>'
$headers = @{ 'X-Sweep-Dust-Token' = $env:SWEEP_DUST_API_TOKEN }
```

By default the server keeps its strong per-process API token server-side. The trusted local browser launcher receives a separate short-lived, single-use bootstrap capability and exchanges it for an independent `HttpOnly; SameSite=Strict` UI-session cookie; `GET /` never returns the API bearer. Scripts must set `SWEEP_DUST_API_TOKEN` to a value of at least 32 characters with no whitespace before server startup and send it only in `X-Sweep-Dust-Token`. Weak configured tokens are rejected by startup and `doctor`.

Requests with an `Origin` header to any POST route or sensitive GET route must come from local HTTP origins such as `http://127.0.0.1:8787`, `http://localhost:8787`, or `http://[::1]:8787`. Requests with a `Host` header to the UI, POST routes, or sensitive GET routes must use a local host such as `127.0.0.1:8787`, `localhost:8787`, or `[::1]:8787`. CLI calls that omit `Origin` remain allowed.

Protected local API routes are rate limited per process and client address. The default is 120 requests per minute; set `SWEEP_DUST_PROTECTED_RATE_LIMIT_PER_MINUTE` to a positive integer to adjust it.

Read the active safe token registry:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/registry -Headers $headers
```

The response includes `metadata.source`, `metadata.sha256`, and `metadata.tokenCount` so a preview/job can be checked against the exact loaded allowlist without exposing a local path. It also includes aggregate `riskSummary` counts and redacted token rows with non-reversible fingerprints; token addresses and raw risk/evidence text stay private.
New sweep jobs also persist this registry SHA as `tokenRegistryHash` for later diagnostics and audit review.

Read safe aggregate metrics:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/metrics -Headers $headers
```

The metrics endpoint returns counts only. It does not expose wallet addresses, job IDs, quote IDs, polling IDs, transaction hashes, raw errors, raw CLI output, or provider API keys.

Read the redacted setup doctor checklist:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/doctor -Headers $headers
```

The doctor endpoint reports exact reviewed CLI package/version resolution, isolated BYOK profile state, bounded authentication/initialization compatibility, registry status, storage hardening, quote-only authority status, and Preview-secret configuration. It accepts an explicit absolute reviewed package or the standard reviewed global package location; arbitrary `PATH` shims and workspace caches are rejected. It does not scan balances, request quotes, submit swaps, accept raw wallet keys, or return secret values, raw CLI output, or storage contents.

Read MetaMask Agent Wallet status:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/agent-wallet/status -Headers $headers
```

The current response keeps `executionReady: false` because Agent Wallet execution authority is not independently verified. Authenticated encrypted `byok` mode, the local acknowledgement, runtime unlock, and any expected-address match remain additional prerequisites; when wallet setup is otherwise ready, `blockers` includes the bundle-manifest authority issue. The endpoint does not return raw CLI output.
Status responses include `walletConnected`, `activeAddressFingerprint`, `mnemonicEncrypted`, `runtimeUnlockConfigured`, `generatedAtUnixSeconds`, and `durationMs`, but never the full wallet address or password. If the CLI is unavailable or times out, the endpoint still returns `200` with `walletConnected: false`, `walletMode: "unknown"`, `tradingMode: "unknown"`, `executionReady: false`, and `blockers: ["Agent Wallet status is unavailable"]`.

Read quote provider status:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/quote-providers/status -Headers $headers
```

This reports MetaMask Agent Wallet as `quote-only` and describes the unverified execution-authority boundary without exposing credentials or wallet execution identifiers. A complete quoted plan may set `quotePlanReady: true`, while `executionAuthorityVerified: false` and `submissionReady: false` keep transaction submission disabled.

Preview without execution:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/sweeps/preview -Method Post -Headers $headers -ContentType 'application/json' -Body '{
  "sweepMode": "single-destination",
  "sourceChainIds": "all",
  "destinationChainId": 59144,
  "destinationToken": "native",
  "destinationSymbol": "ETH",
  "minDustUsdPerToken": "0",
  "maxDustUsdPerToken": "100",
  "minNetProfitUsd": "0",
  "maxFeePerOperationUsd": "1",
  "nativeGasReserveUsd": "0.50",
  "nativeMinBridgeUsd": "0",
  "destinationNativeTargetUsd": "0",
  "nativeSweepPercent": "100",
  "slippagePercent": "0.5",
  "maxSlippagePercent": "10"
}'
```

Preview for keeping dust on each source chain as native tokens has no destination fields:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/sweeps/preview -Method Post -Headers $headers -ContentType 'application/json' -Body '{
  "sweepMode": "per-chain-native",
  "sourceChainIds": "all",
  "minDustUsdPerToken": "0",
  "maxDustUsdPerToken": "100",
  "minNetProfitUsd": "0",
  "maxFeePerOperationUsd": "1",
  "nativeGasReserveUsd": "0.50",
  "nativeMinBridgeUsd": "0",
  "destinationNativeTargetUsd": "0",
  "nativeSweepPercent": "100",
  "slippagePercent": "0.5",
  "maxSlippagePercent": "10"
}'
```

The following execute examples are intentionally omitted from the current documentation because the build is quote-only. A future executable release must require a fresh preview intent token, an unchanged non-expired quote, exact user review, fresh bounded consent, and independently verified Agent Wallet execution authority.

Read the API contract:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/contract
```

Read persisted audit events:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/sweeps/sweep-dust/audit -Headers $headers
```

Read job status:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/jobs -Headers $headers
Invoke-RestMethod http://127.0.0.1:8787/jobs/active -Headers $headers
Invoke-RestMethod http://127.0.0.1:8787/jobs/sweep-dust -Headers $headers
Invoke-RestMethod http://127.0.0.1:8787/jobs/sweep-dust/diagnostics -Headers $headers
```

Recover local status after a CLI timeout or browser reload:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/jobs/sweep-dust/recover -Method Post -Headers $headers -ContentType 'application/json' -Body '{}'
```

Recovery only watches persisted MetaMask Agent Wallet `pollingIds`, checks persisted `quoteIds`, and verifies immutable applicable source-token and destination-native balance bindings; it does not create a new quote or execute a quote again.

Cancel a stale local job with no persisted wallet request:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/jobs/sweep-dust/cancel-stale -Method Post -Headers $headers -ContentType 'application/json' -Body '{
  "reason": "operator_inspected_audit_no_polling_id"
}'
```

Stale cancellation is local-only. It can mark an old `queued` or `running` job as `cancelled` when the backend has no `pollingIds` to recover, but it does not cancel any external MetaMask Agent Wallet request and does not retry execution.
