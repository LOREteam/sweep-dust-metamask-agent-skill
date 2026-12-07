# MetaMask Dust Sweep Demo Script

## Audience

Consensys / MetaMask product, Agent Wallet, Extension, and security reviewers.

## Demo Goal

Show the current Sweep Dust reference build as a private, local, quote-only planning flow. The user can inspect inventory, token-safety decisions, route quotes, caps, and expiry without submitting a swap. The current build has no verified Agent Wallet execution authority.

## Current Boundary

- The reviewed CLI contract is MetaMask Agent Wallet CLI `8.0.0` (`6.0.0`/`6.1.3` read-only compatible).
- The existing-wallet BYOK profile is isolated with `SWEEP_DUST_BYOK_MM_HOME`; it must not resolve to the same directory as the operator's ordinary `MM_HOME`.
- `quotePlanReady` means that a complete plan is available for review. It does not mean a transaction can be submitted.
- In the repository HTTP/UI quote-only build, `executionAuthorityVerified` and `submissionReady` remain `false`. (In the standalone Skill package `guard-mode-consent-bound`, Guard Mode and Encrypted Local BYOK require fresh Preview + explicit `consent` + `consentProof`, with hidden terminal password entry on `execute`, never in chat.)
- Do not call an execute endpoint or `mm swap execute` during this demo. A future executable build would require an independently verified authority plus a fresh quote, exact review, and fresh bounded consent.

## Pre-Demo Verification

Run only offline/local structural checks before recording or presenting:

```powershell
npm.cmd run build
npm.cmd test
npm.cmd run e2e:local
npm.cmd run security:audit-local
npm.cmd run release:check:structural
```

These commands are local evidence only. A green result does not authorize swaps and does not establish production readiness.

Confirm the local configuration uses separate profile roots:

```powershell
$env:MM_HOME=(Join-Path (Get-Location) '.mm-home')
$env:SWEEP_DUST_BYOK_MM_HOME=(Join-Path (Get-Location) '.mm-home-byok')
```

If `MM_CLI_PATH` is set, it must be an absolute path that resolves to the reviewed `@metamask/agent-wallet` `8.0.0` package (`6.0.0`/`6.1.3` read-only compatible). Otherwise the runtime accepts only the standard reviewed global package location; it does not trust arbitrary `PATH` shims or workspace cache discovery.

Optional live-readonly verification is allowed only when the operator intentionally authorizes real balance and quote reads:

```powershell
npm.cmd run e2e:live-readonly -- --summary-only
```

Expected public shape: `execute: false`, sanitized aggregate counts and route summaries, and no wallet address, token address, quote identifier, transaction identifier, calldata, raw provider output, mnemonic, password, or `.env` value.

## Demo Flow

1. Show the installable package shape: `skills/sweep-dust/SKILL.md`, `references/contract.md`, `references/safety.md`, and `workflows/sweep.md`.
2. Open the local UI at `http://127.0.0.1:8787/` or use the standalone Skill Preview.
3. Select explicit source chains and either `per-chain-native` or an explicit single destination.
4. Keep unknown-token external lookups disabled unless the user checks the scoped disclosure. Without that consent, Preview stays `safe-only`.
5. Run Preview and review selected dust value, quoted routes, fee cap, slippage, native reserve, earliest quote expiry, token-safety groups, and bounded skip reasons.
6. Explain that any expired quote or account, route, amount, fee, slippage, token, chain, registry, or provider drift invalidates the plan and requires a fresh Preview.
7. Show the readiness distinction: a complete quote plan may set `quotePlanReady: true`, while `executionAuthorityVerified: false` and `submissionReady: false` keep submission disabled.
8. End the demo at review. Do not create a background execution job and do not submit a wallet request.

## Screenshot Checklist

- No wallet or token addresses, quote or polling identifiers, transaction hashes, calldata, private keys, mnemonics, passwords, API tokens, or `.env` values are visible.
- Desktop and mobile layouts have no horizontal overflow.
- Unknown-token disclosure is unchecked by default and clearly states what leaves the machine when enabled.
- Quote expiry and the need for a fresh Preview are visible.
- The UI does not label a quoted plan as executable or production-ready.
- MetaMask Agent Wallet is labelled `quote-only`; `submissionReady` remains false.

## What To Ask MetaMask

- Provide a typed Agent Wallet / Extension SDK with independently verifiable execution authority.
- Provide opaque execute-by-reviewed-quote handles without raw calldata or generic provider/signing access.
- Define wallet-host policy, confirmation, MFA, terminal-status, and recovery metadata as typed fields.
- Confirm the exact authority artifact and verification chain required before Sweep Dust may expose submission.
- Preserve the quote-review-execute boundary: expired or changed quotes require a fresh review and fresh consent.
