# Goal v3: Skill-first Sweep Dust Runtime

## Product outcome

Ship Sweep Dust as one installable Agent Skill. A normal user installs the skill, uses their existing MetaMask Agent Wallet session, asks for a sweep in plain language, reviews a compact Preview, selects or excludes tokens, and gives one exact execution consent. No separately installed Sweep Dust desktop app, daemon, cloud coordinator, or public HTTP service is required.

The bundled runtime is deterministic. The LLM interprets intent and explains results; it never decides policy, changes caps, constructs calldata, or bypasses the execution gate.

## Fixed boundaries

- Execution provider: `metamask-agent-wallet` only.
- Current host: controlled MetaMask Agent Wallet CLI adapter.
- Future host: typed Extension/native adapter behind the same `AgentWalletHost` contract.
- External aggregators are absent from the normal production path and physically excluded from the installable Skill runtime. Quote-only adapters remain only in explicit developer/operator repository surfaces.
- Sweep Dust service fee stays disabled and hidden.
- No install-time execution, dynamic downloads, telemetry, remote Sweep service, raw wallet credentials, calldata, transaction requests, approvals, quote IDs, or polling IDs in public output.
- Pending, broadcasting, and MFA states are never reported as completed.

## P0: Installable runtime

1. Add a standalone bundled runtime entrypoint under the skill package.
2. Make the runtime use the existing planner, scanner, policy, gate, consent, job, recovery, and audit modules instead of duplicating them.
3. Keep Node.js and the MetaMask Agent Wallet CLI as explicit prerequisites for the CLI-hosted MVP; require no `npm install` after skill installation.
4. Add deterministic build output and a release assertion that the skill package contains the runtime and every relative/runtime dependency.
5. Add a permission manifest declaring local state, network-read, Agent Wallet quote, and Agent Wallet execute capabilities. Execution permission must require a fresh exact consent.
6. Reject unsupported runtime or CLI major versions before execute while allowing bounded read-only diagnostics.

Acceptance: a copied skill directory can run preflight and a mocked Preview from a clean temporary directory without the repository, `node_modules`, HTTP, or MCP.

## P0: Preview and consent session

1. Introduce a short-lived local Preview session store for quote capabilities and the canonical reviewed plan.
2. Store it only in the current user's application-data directory with bounded size, strict expiry, integrity binding, and restrictive permissions where the OS supports them.
3. Never print session contents, quote/polling IDs, Preview hashes, registry hashes, or backend instance bindings in ordinary output. Ordinary public output contains expiry, a local-session binding marker, counts, fees, destination, expected result, and sanitized summaries; the opaque transport token and internal hashes stay inside the local session/UI transport or Advanced/operator evidence.
4. Bind selected tokens, source chains, destination, maximum value per token, maximum fee per operation, maximum slippage, native reserve, execution provider, and disabled service fee.
5. Consume or lock the session atomically on execute. Duplicate submission returns the existing job or an idempotency conflict; it never re-executes.
6. Expired, missing, tampered, or version-incompatible sessions require a fresh Preview.

Acceptance: only the exact, unexpired Preview and consent can reach `executeQuote`; all mismatch cases prove `executeQuote` call count is zero.

## P0: Controlled CLI host

1. Implement controlled CLI execution through quote-handle-only commands.
2. Before each operation, rerun the deterministic gate and verify route, amount, balance, caps, fee per operation, maximum slippage, native reserve, quote expiry, registry hash, provider, and disabled service fee.
3. Submit sequentially by source chain and by operation until MetaMask batch execution is available.
4. Poll to a terminal state. Awaiting MFA remains pending and recoverable.
5. Sanitize all CLI failures into stable public categories without stdout, stderr, addresses, identifiers, or auth material.
6. Add CLI capability probing so format drift fails closed before execute.

Acceptance: mocked same-chain, cross-chain, partial-failure, MFA, expired quote, duplicate, and CLI-format-drift scenarios pass; controlled live execution still requires fresh user consent.

## P1: Simple user flow

1. Default request: source scope, destination chain/native token, token value threshold, maximum slippage, and maximum fee per operation.
2. Report the selected reviewed dust value from Preview totals; do not require or display a separate aggregate total cap for ordinary users.
3. Calculate native reserve per source chain conservatively. The current CLI path uses the configured maximum fee per operation multiplied by the busiest source-chain operation count, adds 25%, and applies a $0.10 floor because Agent Wallet does not expose a pre-quote gas estimate. Show protected native amounts and allow an advanced override only through a fresh Preview. Replace this estimate with host-provided gas data when the host exposes it.
4. Show token rows grouped by network with selection enabled by default for assets below the requested threshold.
5. Support include/exclude by chain ID and token address, never by symbol alone.
6. Any selection change invalidates the old Preview and produces a new hash and consent.
7. Keep advanced risk, registry, provider, recovery, and diagnostic controls out of the normal flow.

Acceptance: the user can say `Sweep dust under $25 from all supported chains to Base ETH`, review groups, exclude assets, and approve without understanding internal hashes or quote handles.

## P1: Fast progressive Preview

1. Split progress into inventory, metadata/risk, selected-asset quoting, native routes, and complete.
2. Scan independent chains with bounded concurrency; keep Agent Wallet quote submission serialized unless capability probing proves a safe higher limit.
3. Quote only selected eligible assets.
4. Cache public metadata, prices, and risk evidence with bounded TTL and source/version keys. Never cache balances or executable quotes for execute reuse without refresh and binding.
5. Deduplicate metadata and risk lookups by chain/address.
6. Return partial per-chain results when another chain times out; never silently drop an asset.
7. Add cancellation deadlines and bounded retries with no infinite loops.

Acceptance: progress appears within seconds, one failed chain does not erase others, and stale cache data cannot enter execute binding.

## P1: Supply-chain and privacy hardening

1. Produce a reproducible runtime bundle with pinned dependencies and a SHA-256 manifest.
2. Verify no unexpected files, source maps with local paths, credentials, runtime state, logs, or generated test output enter the skill package.
3. Add a detached signature hook for published bundles and document verification without requiring it during local development.
4. Keep all wallet state and execution capability data local. No telemetry or analytics in MVP.
5. Add log/output tests for secrets, addresses, quote IDs, polling IDs, calldata, raw provider diagnostics, and environment values.

Acceptance: bundle verification detects additions and tampering; install and normal use contact only MetaMask Agent Wallet and documented read-only risk/metadata sources. Operator-only quote-comparison adapters are not packaged.

## P1: Test matrix

- Empty wallet; native-only; one ERC-20; unknown assets; duplicate symbols at different addresses.
- Decimals `0/6/8/18`, missing decimals, missing raw balance, rounded-to-zero display amount.
- 50+ assets; spam, honeypot, blacklist, proxy, mutable fee, owner mint, fee-on-transfer.
- All supported source/destination combinations at contract level.
- RPC timeout/rate limit/malformed metadata; Agent Wallet timeout/format drift/session refresh; no liquidity.
- Wrong destination/source/token selection; amount/per-token/total/fee/slippage/reserve overshoot.
- Preview/registry/provider/service-fee mismatch; raw payload injection; quote expiry; duplicate/idempotency conflict.
- Pending/MFA/broadcasting are not completed; partial failure remains visible and recoverable.

Every negative execute scenario must assert zero calls to `executeQuote`.

## P2: Extension/native host

1. Preserve the same runtime commands, Preview schema, consent artifact, policy gate, and public results.
2. Replace only the `AgentWalletHost` implementation when MetaMask exposes a typed Extension/native host.
3. Prefer host-owned ephemeral quote capabilities and host-attested mandate binding when available.
4. Remove CLI parsing and local quote-capability persistence from the Extension path.

Acceptance: switching host does not change the user flow or planner/gate contracts.

## Verification

- Focused runtime, session-store, host, gate, UX-default, and bundle tests.
- `npm.cmd run build`
- `npm.cmd test`
- `npm.cmd run e2e:local`
- `npm.cmd run security:audit-local`
- `npm.cmd run release:check`
- standalone copied-skill smoke test
- release bundle build and verification
- fresh all-supported read-only Preview
- controlled same-chain and cross-chain terminal live canaries with separate fresh consent

## Definition of done

- Installing the skill is the only Sweep Dust installation step.
- Normal use does not require a separately managed server, daemon, Web UI, or MCP process.
- Preview is progressive, token-selectable, bounded, and deterministic.
- Only explicit `ALLOW` plus exact fresh consent can execute.
- Controlled CLI execution reaches terminal success in same-chain and cross-chain canaries without exposing execution identifiers.
- External blockers do not stop locally verifiable planner, UX, security, packaging, and test work.
- The Extension/native host can replace the CLI adapter without redesigning the product contract.
