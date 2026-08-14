# ADR 0003: Exact Agent Wallet CLI Version

Status: Superseded by [ADR 0005](0005-trusted-agent-wallet-cli-resolution.md)

Date: 2026-07-23

Historical record of the exact-version decision. The active trusted-resolution decision in ADR 0005 preserves @metamask/agent-wallet 5.2.0; this ADR remains background, not separate command guidance.

## Context

Agent Wallet CLI commands and structured response schemas can change across
major, minor, or patch releases. Version-major checks alone cannot prove that
the reviewed quote and execute contract is still present.

## Decision

Controlled execution requires exact CLI `5.2.0` plus machine-readable probes for
quote-id execute, request watch, swap status, quote strategy, all-quotes, and
gas-token support. Any other version remains read-only until compatibility tests
and documentation approve it.

## Consequences

- A newly published CLI does not become executable automatically.
- Updating the reviewed version requires contract tests and a fresh release.
- Read-only diagnostics can provide a clear upgrade or compatibility action
  without weakening execution safety.
