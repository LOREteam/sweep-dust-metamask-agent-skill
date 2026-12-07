# Security Review Report

## Scope And Status

This report describes the current local Sweep Dust Agent Wallet MVP: standalone Skill, CLI, local HTTP/UI surfaces, quote pipeline, token-risk gates, local state, recovery contracts, and release packaging.

The repository HTTP/operator artifact remains quote-only until an independently signed complete Agent Wallet authority bundle is verified. The standalone Skill package (`executionMode: "guard-mode-consent-bound"`) supports Guard Mode (`server-wallet` + `guard`) and Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`) via verified `@metamask/agent-wallet` `8.0.0`, while keeping unencrypted BYOK and `beast` blocked. This report is not a production-readiness certification.

The reviewed MetaMask Agent Wallet dependency is CLI `8.0.0` (`6.0.0` and `6.1.3` remain read-only compatible). References to other CLI majors, arbitrary command lookup, untrusted local cache discovery, real-swap demos, or wallet policy fields not supplied by the reviewed typed contract are not current evidence.

## Current Trust Boundaries

- `MM_CLI_PATH`, when configured, must be absolute and resolve to the reviewed `@metamask/agent-wallet` `8.0.0` package (or read-only compatible `6.0.0`/`6.1.3`). Otherwise only the standard reviewed global package location is accepted.
- The ordinary Agent Wallet profile may use `MM_HOME`; existing-wallet BYOK operations use a distinct `SWEEP_DUST_BYOK_MM_HOME` (default `.mm-home-byok`). Direct overlap, canonical overlap, and unverifiable aliases fail closed.
- MetaMask Agent Wallet is the packaged quote provider. External discovery/risk services may supply bounded evidence only; they cannot supply execution calldata or become an execution fallback.
- A complete plan sets quote-plan readiness only. `executionAuthorityVerified` and `submissionReady` remain false while the independently signed complete Agent Wallet authority bundle is unavailable.
- The application must not accept or expose a private key, mnemonic, recovery phrase, password, raw wallet credential, raw calldata, provider request surface, or public quote/polling identifier.

## Local Verification Evidence

Use fresh command output for every review:

```powershell
npm.cmd run build
npm.cmd test
npm.cmd run e2e:local
npm.cmd run security:audit-local
npm.cmd run release:check:structural
npm.cmd run skill:package
npm.cmd run skill:verify-package -- --package <package-path>
```

An optional Agent Wallet run must remain read-only:

```powershell
npm.cmd run e2e:live-readonly -- --summary-only
```

No pass/fail result or test count is asserted here. Local green checks prove only the named structural or read-only scope; they do not authorize wallet mutation, verify terminal swaps, or establish production readiness.

## Enforced Quote And Preview Controls

- Preview binds source chains, sweep mode, destination when applicable, selected assets, raw amounts, fee/slippage caps, native-reserve policy, registry identity, provider selection, route details, quote expiry, and bounded skip categories.
- Provider expiry is retained exactly. Already expired quotes and quotes with less than the required remaining lifetime are rejected; a bounded local fallback lifetime is used only when the provider supplies no expiry.
- Expired Preview state or drift in account, route, amount, fee, slippage, token, chain, registry, provider, or expiry requires a fresh Preview. Silent re-quote under old consent is forbidden.
- Public Preview and `--summary-only` output omit wallet/token addresses, internal Preview handles, quote/polling identifiers, transaction hashes, calldata, raw diagnostics, and credentials.
- Unknown-token external lookups are opt-in. Without precise scoped disclosure consent, the pipeline stays `safe-only`; explicit unsafe evidence remains a hard block.
- Token admission requires exact identity and raw-balance evidence plus curated or bounded risk evaluation. Honeypot, cannot-sell, blacklist, sanctions, unsafe simulation, and comparable deny signals remain non-executable.
- Effective token USD value is conservative: the pipeline cannot use a weaker discovery valuation to understate a higher scanner or selected-quote source valuation for policy caps.
- Missing identity, balance, valuation, expiry, liquidity, or route evidence fails closed for submission eligibility.

## Execution-Authority Boundary

- Current package and release manifests must declare `executionMode: "guard-mode-consent-bound"` and `requiresExternalAgentWalletAuthority: true`.
- Current status/provider/Skill summaries must distinguish `quotePlanReady` from `executionAuthorityVerified` and `submissionReady`.
- In the repository HTTP surface, no test, build, structural release check, package signature, Preview, consent token, wallet login, or local acknowledgement can substitute for independently verified Agent Wallet execution authority, so repository HTTP submission paths stop before process spawn while authority is unverified. In the standalone Skill runtime, `verified-installed-cli` provenance requires exact canonical non-symlink `@metamask/agent-wallet@8.0.0` and revalidates the CLI package and bound account immediately before any spawn.
- Execution must use only the reviewed opaque quote handle after a fresh exact review and bounded consent (never auto-executing Stage-2 target conversions; incomplete Stage-2 conversions stop as `partially_completed` with `stage2_target_conversion_requires_fresh_preview`). Future execution requires a fresh exact review and bounded consent; expiry or binding drift requires a new quote and new consent.
- `awaiting_mfa`, `pending`, and `broadcasted` are non-terminal. Only confirmed terminal status may be reported as completed.

## Process, Privacy, And API Controls

- Agent Wallet child environments exclude Sweep Dust/provider secrets, RPC URLs, generic API keys/tokens/secrets, and private-key/seed-like variables; only an explicit safe allowlist is inherited.
- Agent Wallet output is size-bounded and parsed fail-closed. Error text is redacted before entering API responses, UI, audit, or logs.
- The local API binds to localhost, protects sensitive routes with a strong local token, rejects unsafe Host/Origin values, rate-limits requests, and validates bounded route identifiers.
- API responses and the machine-readable contract must agree exactly on required fields; compatibility aliases must be marked deprecated rather than presented as new authority.
- Browser rendering must not expose server-retained handles or use unescaped untrusted content.

## Storage And Recovery Controls

- State roots must stay inside a dedicated private application directory. Home, workspace, drive root, system directories, symlinks, junctions, and other reparse points are not valid hardening targets.
- New private roots require an ownership marker and verified owner-private permissions before sensitive state is written.
- Atomic snapshots, backups, SQLite payloads, and legacy JSONL payloads may contain sensitive operational metadata and must be encrypted or treated as private state.
- Restore must verify integrity, decryptability, expected application identity, and account binding before replacement; rollback must remain recoverable.
- Recovery may inspect persisted status but must not invent a new quote, replay a quote, or convert a non-terminal state into success.
- Real execution remains disabled regardless of storage readiness.

## Release And Supply-Chain Controls

- Release manifests exclude `.env`, Agent Wallet homes, local state, credentials, dependency/cache output, screenshots, locks, backups, and internal runtime artifacts.
- Skill and bundle verifiers check file inventory, byte length, hashes, relative import closure, forbidden extras, and mandatory quote-only/external-authority metadata.
- Package signatures prove artifact integrity and configured signer identity only. They do not prove Agent Wallet execution authority unless the separately specified complete authority artifact and trust chain are verified.
- Structural release checks must not emit a green production claim while execution authority, independent security review, cross-platform evidence, and terminal canaries are absent.

## Remaining P0 Release Blockers

- Independently verified Agent Wallet execution authority is absent.
- Real terminal swap canaries cannot be run safely until authority exists, a fresh Preview is reviewed, and fresh exact bounded consent is obtained.
- Pre-spawn package/account revalidation, storage-root containment, restore drills, API contract parity, dependency scanning, and full threat/attack-path review require fresh end-to-end evidence after all relevant code changes settle.
- External provider and chain availability remain runtime dependencies for read-only inventory/quotes and cannot be inferred from offline tests.

## Review Decision

The current build is suitable for local quote-only inspection and controlled read-only evaluation. It is not approved for real swaps, production deployment, hosted multi-user use, or any claim that quoted plans can be submitted.
