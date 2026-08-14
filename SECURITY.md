# Security Policy

Sweep Dust is a security-sensitive, quote-only reference implementation. The
current public build does not have production Agent Wallet execution authority
and must fail closed before submitting a swap.

## Reporting a vulnerability

Please report suspected vulnerabilities through GitHub private vulnerability
reporting for this repository. Do not open a public issue containing exploit
details, wallet identifiers, credentials, quote identifiers, polling
identifiers, calldata, or other sensitive runtime evidence.

If private vulnerability reporting is unavailable, open a minimal public issue
requesting a private contact channel without including technical details.

Never send a mnemonic, recovery phrase, private key, wallet password, API
token, `.env` file, or Agent Wallet profile as part of a report. A minimal
redacted reproduction and the affected source revision are sufficient.

## Supported versions

Security fixes are applied to the latest revision of the `main` branch. Older
commits and generated release artifacts are not maintained independently.

## Testing boundary

Security research must use isolated test fixtures and must not submit real
wallet transactions without a fresh, exact Preview and explicit consent from
the wallet owner. Pending, broadcast, approval, or MFA states are not terminal
success evidence.
