# Consensys / MetaMask Demo Brief

## Product Thesis

Sweep Dust is a MetaMask-native Dust Sweep Intent reference implementation. The current build discovers balances, applies token-safety and policy gates, and prepares reviewable Agent Wallet quotes. It is quote-only: it does not have independently verified execution authority and cannot be presented as a production swap product.

The user journey is intentionally narrow: choose explicit source chains and a sweep mode, review one immutable Preview, then stop at quote review in this build. A future executable release must preserve the MetaMask Agent Wallet skill boundary of quote, exact user review, fresh bounded consent, execute, and terminal-status tracking. Quote expiry or any account, route, amount, fee, slippage, token, network, registry, or provider drift requires a fresh Preview and fresh consent.

## Current Integration Contract

- Reviewed dependency: MetaMask Agent Wallet CLI `8.0.0` (`6.0.0`/`6.1.3` read-only compatible).
- CLI resolution: an explicit absolute `MM_CLI_PATH` that resolves to the reviewed package, or the standard reviewed global package location. Arbitrary `PATH` shims and workspace cache discovery are not trusted.
- Wallet profile isolation: the ordinary profile may remain under `MM_HOME`, while existing-wallet BYOK operations use a distinct `SWEEP_DUST_BYOK_MM_HOME` (default `.mm-home-byok`). Equal, overlapping, symlinked, or otherwise unverifiable profile roots fail closed.
- Current capability: inventory, status, quotes, Preview, refinement, audit, and sanitized readiness summaries.
- Current blocker: `executionAuthorityVerified: false` and `submissionReady: false`. A complete quote plan may set `quotePlanReady: true`, but that is not submission readiness.
- Privacy: no mnemonic, recovery phrase, private key, password, raw wallet credential, raw calldata, or public quote identifier belongs in the Skill/UI/API or demo material.

## Why This Matters For MetaMask

- Wallet-native intent design keeps the eventual authorization boundary inside MetaMask instead of exposing a generic transaction pipe.
- One reviewable Preview can bind selected chains, destination, token selection, amounts, fee and slippage caps, registry identity, quote expiry, and risk decisions.
- Safe-only is the default. Unknown-token external evidence is used only after the user enables a precise disclosure of the data and providers involved.
- Explicit hard blocks cover unsafe token evidence, incomplete identity or balance evidence, expired quotes, policy/cap violations, and missing execution authority.
- Readiness is truthful: quoted plan readiness is separate from verified execution authority and transaction submission readiness.
- Public summaries remain bounded and omit wallet addresses, token addresses, quote/polling identifiers, transaction hashes, calldata, and raw provider output.

## Demo Path

1. Run local structural evidence only:

```powershell
npm.cmd run build
npm.cmd test
npm.cmd run e2e:local
npm.cmd run security:audit-local
npm.cmd run release:check:structural
```

These commands do not establish production readiness and never authorize a wallet-changing action.

2. Show the isolated local configuration without printing values from a real `.env`:

```powershell
$env:MM_HOME=(Join-Path (Get-Location) '.mm-home')
$env:SWEEP_DUST_BYOK_MM_HOME=(Join-Path (Get-Location) '.mm-home-byok')
```

3. Optionally run a consented read-only Agent Wallet matrix:

```powershell
npm.cmd run e2e:live-readonly -- --summary-only
```

The expected public result has `execute: false` and sanitized aggregate inventory/quote evidence only.

4. Open the local UI, choose explicit source chains and sweep mode, and run Preview.

5. Review:

- quote-plan completeness and earliest expiry;
- selected dust value and route/fee estimates;
- fee, slippage, and native-reserve caps;
- safe, warning, and hard-block token groups;
- scoped unknown-token disclosure and consent state;
- `executionAuthorityVerified: false` and `submissionReady: false`.

6. End at review. Do not submit a job, call an execute endpoint, or run `mm swap execute` from the current build.

## What Not To Demo As Production-Ready

- Real swap submission: current artifacts are explicitly quote-only and require external Agent Wallet execution authority.
- Internet-facing or multi-user hosting: the HTTP surface is local and is not a tenant-aware hosted service.
- Arbitrary token sweeping: missing or unsafe evidence remains blocked.
- External-provider execution or calldata forwarding: comparison/evidence providers cannot become an execution fallback.
- Wallet-host policy fields that the reviewed CLI does not provide as a typed, authoritative contract.
- A green build, test, structural release, package, or read-only run as proof that real swaps work.

## Native MetaMask API Ask

To turn the reference build into an executable MetaMask feature, provide a typed wallet API that exposes:

- authenticated wallet readiness and internal account binding without returning raw credentials;
- read-only multi-chain balance discovery and opaque, expiring quote handles;
- an independently verifiable execution-authority artifact and its revocation/update semantics;
- typed wallet-host policy and confirmation state, including any MFA requirement;
- execute-by-reviewed-quote with exact account, route, asset, amount, fee, slippage, registry, and expiry binding;
- terminal status and recovery states that distinguish pending, broadcasted, confirmed, rejected, expired, and failed;
- structured, redacted audit events without calldata, provider request access, signing primitives, or public wallet execution identifiers.

## Suggested Ask To MetaMask

- Validate the CLI `8.0.0` quote fields used by this adapter or provide a stable typed SDK/API.
- Specify the complete signed authority bundle needed before `submissionReady` may become true.
- Keep the quote-review-execute boundary mandatory and require fresh review/consent after expiry or drift.
- Provide a recommended Extension surface for Dust Sweep Intent, including safe recovery and cancellation UX.
