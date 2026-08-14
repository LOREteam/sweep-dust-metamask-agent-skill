# External Executor Security Design

Status: design only. No external provider is executable in the MetaMask Agent Wallet MVP.

## Activation Decision

The preferred monetization path is an official MetaMask integrator-fee
capability bound to `quote -> execute -> status`. As of 2026-07-24, the public
Agent Wallet command reference and local CLI `5.2.0` help expose route,
recipient, slippage, refuel, strategy, and all-quotes inputs, but no integrator,
affiliate, referral, fee-recipient, split-recipient, or service-fee input.

An external executor may be implemented only after a separate security review. Until then, external providers must remain absent from the standalone Skill runtime and `serviceFee` remains disabled.

## Required Architecture

1. Keep inventory, token selection, planning, Preview, consent, audit, and recovery provider-independent.
2. Normalize provider quotes into one typed internal contract. Provider payloads are untrusted input.
3. Separate quote adapters from transaction construction and submission. A quote provider cannot become an executor implicitly.
4. Use a signed, versioned, chain-specific allowlist for provider endpoints, routers, spenders, bridge contracts, function selectors, and code hashes where stable.
5. Decode calldata with typed ABI parsers. Reject unknown selectors, arbitrary calls, delegate calls, unbounded multicalls, dynamic recipients, and value transfers not represented in Preview.
6. Bind chain, source token, destination token, exact input amount, minimum output, recipient, deadline, slippage, fee terms, router, spender, and provider version to Preview and consent.
7. Simulate the exact transaction immediately before submission using an independent RPC path. Reject reverts, unexpected transfers, approvals, balance drains, or state changes.
8. Keep signing and submission inside a reviewed wallet boundary. Never accept a provider response as authorization to sign.
9. Reconcile terminal receipts and destination balance deltas before marking an operation successful or charging a fee.
10. Preserve one immutable operation id across quote, consent, submission, status, receipt, and fee reconciliation.

## Approval Policy

- Prefer permit-style or exact-amount approvals when the token and router safely support them.
- Never use unlimited approvals by default.
- Bind spender, token, amount, chain, expiry, and revoke policy to consent.
- Reject fee-on-transfer, rebasing, callback, proxy, blacklist, mutable-fee, or owner-mint behavior unless a reviewed adapter explicitly supports it.
- Do not execute a dependent swap or bridge until its approval is terminally confirmed.

## Service Fee Policy

- Initial candidate: `62.5` basis points (`0.625%`), configurable only through a versioned tariff approved before Preview.
- The fee must be a provider-native integrator fee or an independently audited settlement mechanism. A hidden extra transfer is forbidden.
- Preview must show Sweep Dust fee, MetaMask/provider fee, gas, bridge fee, total cost, and net received separately.
- Calculate the Sweep Dust fee from the actual successful received value and round down in destination-token base units.
- Apply both a per-operation cap and an optional user-visible aggregate estimate; tariff rate, recipient, cap, mechanism, or version drift invalidates consent.
- Failed, blocked, cancelled, MFA-pending, broadcast-only, reverted, and uncertain operations pay zero.
- Partial completion is reconciled per successful operation only.
- Persist a unique fee claim keyed by immutable operation id and terminal receipt evidence. Replays and retries return the existing result and cannot charge twice.

## Mandatory Negative Tests

- Unknown provider, router, spender, selector, code hash, or chain.
- Recipient, token, amount, minimum output, deadline, slippage, route, fee, or tariff drift.
- Extra calldata call, native-value transfer, approval, permit, callback, or token transfer.
- Simulation revert, stale block, unexpected balance delta, or missing receipt evidence.
- Unlimited approval, approval overshoot, stale approval, and failed revoke.
- Duplicate submission, duplicate fee claim, conflicting idempotency key, and process restart replay.
- Rounding boundaries, zero-value fee, cap boundary, partial success, and failed operation.

Every pre-submission rejection must prove zero wallet submission calls. Every non-success result must prove zero fee claims.

## Activation Gates

1. Provider and router allowlists are owner-signed and independently reviewed.
2. Typed calldata validation and independent simulation cover every enabled route.
3. Approval and revoke behavior is tested per supported token class.
4. Preview/consent/gate bindings include provider and full tariff metadata.
5. Same-chain, cross-chain, partial-success, replay, recovery, and fee-rounding canaries pass with small controlled values.
6. Legal, tax, disclosure, incident-response, and independent security reviews are complete.
7. The standalone release verifier proves the external executor is either fully reviewed and enabled or completely absent.

If MetaMask adds a reviewed integrator-fee mechanism first, this executor path should remain unimplemented and its unused code should not be added to the MVP.
