# External Security Review Packet

## Scope For Reviewer

Review the current Sweep Dust build: the repository HTTP/operator build remains quote-only until independently signed full-package authority is verified, while the standalone Skill (`executionMode: "guard-mode-consent-bound"`) supports Guard Mode (`server-wallet` + `guard`) and Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`) over verified `@metamask/agent-wallet` `8.0.0`:

- Preview binding, expiry, drift detection, and replay resistance.
- Exact MetaMask Agent Wallet CLI `8.0.0` package verification (`6.0.0`/`6.1.3` read-only compatible) and command isolation.
- Isolation between `MM_HOME` and the existing-wallet `SWEEP_DUST_BYOK_MM_HOME` profile.
- Truthful readiness: `quotePlanReady` is distinct from `executionAuthorityVerified` and `submissionReady`.
- Zero-spawn behavior for the repository HTTP surface while Agent Wallet execution authority is unverified, plus strict Guard Mode / Encrypted Local BYOK gating and hidden terminal password entry in the standalone Skill.
- Token registry, risk evidence, conservative valuation, profitability-first default (`allowUneconomicSwaps: false`), fee/slippage caps, and unknown-token disclosure.
- Local API authentication, Host/Origin validation, rate limits, response schemas, and browser rendering.
- Redaction of wallet/token addresses, quote and polling identifiers, transaction hashes, raw CLI output, calldata, credentials, and provider payloads.
- Storage-root containment, zero-config `<state-root>/runtime.env`, private permissions, encryption, atomicity, backup, and recovery behavior.
- Release/package manifests that declare `executionMode: "guard-mode-consent-bound"` and `requiresExternalAgentWalletAuthority: true`, plus pinned Ed25519 token-registry public key verification.

## Out Of Scope

This packet does not certify MetaMask Agent Wallet internals, DEX/bridge execution, token contracts, external risk providers, RPC providers, operating-system security, internet-facing hosting, or real swap behavior. No current artifact should be treated as production-ready or transaction-capable.

## Required Evidence

The reviewer should run or inspect the following local/offline evidence:

```powershell
npm.cmd run build
npm.cmd test
npm.cmd run e2e:local
npm.cmd run security:audit-local
npm.cmd run release:check:structural
npm.cmd run skill:package
npm.cmd run skill:verify-package -- --package <package-path>
```

Optionally, with separate authorization for real balance and quote reads only:

```powershell
npm.cmd run e2e:live-readonly -- --summary-only
```

Successful local checks prove only their named scope. They do not verify Agent Wallet execution authority, authorize a wallet action, or establish production readiness. Test counts and pass/fail evidence must be captured from the reviewer's fresh run rather than copied from an older report.

## Evidence Map

- CLI version/resolution and pre-spawn revalidation: `src/config/agentWalletCliContract.ts`, `src/agentWallet/commandRunner.ts`, and their focused tests.
- BYOK profile isolation and account binding: `src/agentWallet/byokRuntimeEnv.ts`, login/preflight code, and their focused tests.
- Execution-authority gate: `src/agentWallet/executionAuthority.ts`, release readiness, server preflight, and Skill summary tests.
- Preview/consent binding: `src/security/previewIntent.ts`, retained session/plan validation, and HTTP/Skill contract tests.
- Quote expiry and deadline handling: quote engine, pipeline scheduling, and focused expiry/deadline tests.
- Token admission and conservative valuation: scanner, risk engine, pipeline, and focused negative tests.
- Child-process environment and redaction: command runner, safe environment helpers, error presenter, and release audit tests.
- Storage boundary: storage hardening, persistent stores, backup/restore, and recovery tests.
- Package truthfulness: Skill/package/bundle manifest builders, verifiers, and semantic documentation checks.

## Review Questions

1. Can any path spawn `mm swap execute` while execution authority is unverified?
2. Is the CLI package identity and exact version revalidated immediately before spawn, not only when the adapter is created?
3. Can an executable path use an arbitrary `PATH` shim, workspace cache, symlink, junction, or replaced package after preflight?
4. Can `MM_HOME` and `SWEEP_DUST_BYOK_MM_HOME` overlap directly or through canonical-path aliases?
5. Is the active account rechecked against the Preview-bound account before every possible submission?
6. Can a complete quoted plan be mislabeled as submission-ready?
7. Can an expired or nearly expired provider quote enter Preview, or can scheduling continue after the Preview deadline?
8. Can a stale/replayed Preview or drifted account, route, asset, amount, fee, slippage, registry, provider, or expiry reach submission?
9. Can unknown or unsafe tokens bypass scoped consent, risk evidence, curated policy, conservative USD caps, or fee/slippage checks?
10. Can external discovery valuations lower the effective USD value below a safer quote/scanner value?
11. Can public output leak wallet/token addresses, identifiers, raw diagnostics, credentials, calldata, or provider payloads?
12. Can a configured storage root escape the intended private state directory or target a symlink/reparse point?
13. Can recovery invent a new quote, duplicate a submission, or mark a non-terminal state as completed?
14. Can a package or release manifest omit or contradict quote-only/external-authority metadata?

## Current Red Lines

- Do not execute real swaps or call `mm swap execute` from this build.
- Do not expose the local HTTP API beyond localhost.
- Do not treat `quotePlanReady`, local tests, structural release checks, or read-only runs as production readiness.
- Do not accept an unreviewed CLI; standalone execution requires `@metamask/agent-wallet` `8.0.0` (`6.0.0`/`6.1.3` read-only compatible).
- Do not trust arbitrary `PATH` shims or workspace cache discovery.
- Do not let `SWEEP_DUST_BYOK_MM_HOME` overlap the ordinary `MM_HOME` profile.
- Do not bypass Preview, expiry, account, registry, fee, slippage, risk, or consent bindings.
- Do not expose raw wallet credentials, identifiers, calldata, or raw provider/CLI output.
- Do not add executable tokens without reviewed governance and signed-registry verification.

## Current Residual Risks

- Agent Wallet execution authority is not independently verified; submission is intentionally unavailable.
- The adapter still depends on CLI `8.0.0` output shape until a typed SDK/API is available.
- This is a local single-user backend, not a hosted multi-tenant service.
- Registry signatures and external safety evidence do not prove liquidity or universal token safety.
- Application-level storage encryption does not replace OS/disk security and may leave documented filesystem/SQLite metadata.
- Live-readonly evidence depends on external services and cannot prove terminal swap behavior.

## Reviewer Deliverable

Produce findings with severity, exact file/line evidence, exploitability, recommended patch, and regression tests. Any finding that could enable process spawn or wallet submission without independently verified authority is a P0 blocker. Findings affecting account binding, quote expiry, Preview/consent binding, token admission, redaction, storage containment, or package truthfulness block any production or hosted claim until resolved and independently retested.
