# ADR 0002: Preview and Consent Fail-Closed Binding

Status: Accepted

Date: 2026-07-23

## Context

A reviewed multi-token Preview can become unsafe when balances, routes, fees,
risk evidence, registry metadata, wallet identity, or quote validity changes.

## Decision

Execution requires an exact retained Preview, deterministic `ALLOW`, and fresh
one-time consent. Any quote expiry or material binding drift causes zero
submissions and requires a fresh Preview plus fresh consent. The runtime never
silently replaces an expired quote under old approval.

## Consequences

- Convenience cannot override expiry, route, fee, risk, or wallet drift.
- `pending`, `broadcasted`, and `awaiting_mfa` remain non-terminal.
- Public recovery for an expired quote is bounded to `fresh_preview`.
- Tests must assert zero execute calls for every BLOCK or UNCERTAIN path.
