# Security Policy

Sweep Dust is a security-sensitive MetaMask Agent Wallet integration (`@metamask/agent-wallet` `8.0.0`):
- **Standalone Skill (`guard-mode-consent-bound`):** supports Guard Mode (`server-wallet` + `guard`) and Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`) with fresh exact consent, hidden terminal password entry on `execute` (never in chat, never on disk), zero-config `<state-root>/runtime.env` bootstrap, and fail-closed Stage-2 boundary (`partially_completed` / `stage2_target_conversion_requires_fresh_preview`). Unencrypted BYOK and `beast` mode remain blocked.
- **Repository / HTTP production surface:** remains fail-closed (`quote-only` until an independently signed complete Agent Wallet authority bundle or explicit local operator policy is configured).

## Reporting a vulnerability

Please report suspected vulnerabilities through GitHub private vulnerability
reporting for this repository. Do not open a public issue containing exploit
details, wallet identifiers, credentials, quote identifiers, polling
identifiers, calldata, or other sensitive runtime evidence.

If private vulnerability reporting is unavailable, open a minimal public issue
requesting a private contact channel without including technical details.

Never send a mnemonic, recovery phrase, private key, wallet password, API
token, `.env` / `runtime.env` file, or Agent Wallet profile as part of a report. A minimal
redacted reproduction and the affected source revision are sufficient.

## Supported versions

Security fixes are applied to the latest revision of the `main` branch. Older
commits and generated release artifacts are not maintained independently.

## Testing boundary

Security research must use isolated test fixtures and must not submit real
wallet transactions without a fresh, exact Preview and explicit consent from
the wallet owner. Pending, broadcast, approval, or MFA states are not terminal
success evidence.
