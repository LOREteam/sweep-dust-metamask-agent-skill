# ADR 0004: Service Fee Activation Boundary

Status: Accepted

Date: 2026-07-24

## Context

Sweep Dust needs a transparent revenue path, but Agent Wallet CLI 5.2.0 does
not expose a reviewed integrator-fee input. Adding a hidden transfer or
modifying provider calldata would create a new execution and custody risk.

## Decision

Keep the Sweep Dust service fee disabled until an official MetaMask
integrator-fee mechanism, or a separately audited settlement mechanism, binds
the fee to quote, Preview, consent, execute, terminal receipt, and destination
balance reconciliation. The same activation rule applies to both
`per-chain-native` and `single-destination`; no mode may collect a fee through a
weaker path.

The proposed `0.625%` rate is a commercial hypothesis, not an active tariff.
Activation also requires the legal, tax, disclosure, accounting, incident
response, and independent security gates in
[`service-fee-design.md`](../service-fee-design.md).

## Consequences

- The current contract remains `enabled:false`, `bps:"0"`, `recipient:null`,
  and `capUsd:"0"`.
- Failed, blocked, cancelled, pending, reverted, and uncertain operations
  cannot create revenue.
- Partial success is reconciled per terminally successful operation.
- Future fee accounting is per terminally successful operation in both sweep
  modes, not per Preview and not per submitted batch.
- A unique operation and tariff version can produce at most one fee claim.
- Any future fee mechanism or external executor must supersede this ADR and
  receive a separate security review before release.
