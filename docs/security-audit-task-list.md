# Sweep Dust: Prioritized Audit Backlog

## Remediation Status (2026-07-10)

- Completed: mandatory host execute binding; CLI execute fail-closed; account/recipient/address binding; unknown-token positive evidence; external discovery inventory-only; duplicate recovery credit prevention; honest mixed-chain terminal status; pre-submit quote expiry checks; non-terminal `APPROVED`; running-job cancellation fence.
- Completed: bounded external HTTP reader; aggregate inventory cap; Preview abort propagation and active-work semaphore; mandatory subprocess timeout; HttpOnly loopback auth; authenticated rate-limit ordering; deterministic SQLite handle closure.
- Completed: Relay/LI.FI/Jumper/0x/Socket/Bungee adapters, configuration, diagnostics and normal-path tests are removed from the current MetaMask-only MVP. External execution requires a separate reviewed design.
- Product blocker remaining: controlled same-chain/cross-chain terminal live canaries. The bundled Skill runtime may use controlled quote-handle CLI execution after retained-plan, consent, registry, capability, Guard Mode and deterministic gate checks; generic CLI execution remains disabled. A typed native MetaMask host is a future stronger boundary when MetaMask exposes one.

## P0: Maintain The Controlled Execution Boundary

1. Keep reviewed execution binding mandatory at every Agent Wallet adapter boundary. The default CLI adapter remains fail-closed; only the bundled runtime may opt into controlled execution after locally validating preview, registry, account, chains, asset address, caps, fee, reserve, slippage and expiry. Agent Wallet validates each quote/transaction, but the public CLI does not independently attest the complete multi-operation Sweep mandate. Covers SDS-004 and reduces SDS-002/SDS-003 uncertainty.
2. Make `include-unknown` preview-only. Unknown assets require positive, current admission evidence before they can become executable. Covers SDS-001.
3. Do not derive executable amount or USD caps from discovery-provider values. Reconcile raw balance on chain and use an independent bounded price source before planning and again before execute. Covers SDS-025 and SDS-026.
4. Replace recovery counters with a durable per-step state machine: chain id, request id, consumed recovery transition, cursor and terminal settlement proof. Covers SDS-007, SDS-027 and SDS-028.
5. Revalidate quote expiry and route-delta policy immediately before every submission. Treat non-terminal Agent Wallet states as non-success until an official host contract proves otherwise. Covers SDS-006, SDS-011 and SDS-030.
6. Make stale cancellation fence or terminate the scheduled runner and preserve indeterminate external-submission state. Never release a job lock simply because a local handle is missing. Covers SDS-008.

## P1: Reliability, Safety and Performance

1. Keep the MVP MetaMask-only. Do not restore Relay/LI.FI/Jumper/0x/Socket/Bungee clients, configuration, diagnostics or execution without a separate reviewed external-execution design.
2. Add one shared bounded HTTP reader: end-to-end abort signal, body byte limit, numeric length limit, record/route limit and aggregate deadline. Apply it to discovery, price, metadata, safety feed, GoPlus and admission clients. Covers SDS-018 through SDS-023 and SDS-032.
3. Add aggregate inventory limits, per-chain progress, cancellation propagation and an active-work semaphore. Covers SDS-014 and SDS-016.
4. Set mandatory timeouts for Agent Wallet subprocesses and close SQLite handles deterministically per request. Covers SDS-015 and SDS-031.
5. Keep partial chain outcomes explicit in API/UI. `completed` requires all selected steps terminally successful; otherwise return `partial_failed`, `awaiting_mfa` or `pending`.
6. Stop embedding the loopback mutation bearer token in unauthenticated HTML, and apply rate limiting after origin/token checks. Covers SDS-012 and SDS-013.
7. Add contract tests for: same symbol/different token address, account switch between Preview and execute, duplicate status fields, preview replay, cancellation race, repeated recovery, stale quote per later chain and provider body limits.

## P2: Product and Goal-v2 Gaps

1. Replace the demo CLI transport with typed native Agent Wallet API only after host-side binding, status semantics and structured errors are available.
2. Keep the primary flow simple: natural-language intent -> token/chain selection -> Preview -> bounded consent -> per-chain progress -> honest terminal result. Advanced policy/provider data stays out of the primary UI.
3. Keep selection granular: user can deselect a chain or token before consent; “all dust” is an initial selection, not an irreversible command.
4. Add explicit UX coverage for empty wallet, unknown tokens, same-symbol assets, unavailable chains, partial routes, no liquidity, native reserve, 50+ assets and cancellation.
5. Do not enable service fees or external execution providers until a separate fee/security design is reviewed.
6. Update README, API schema, demo script and supported-chain audit together; Celo/Avalanche ERC-20 inventory coverage remains fail-closed until an explicitly consented active-wallet probe confirms current Agent Wallet runtime support or a reviewed discovery provider is configured.

## Before Any New Canary

- P0 is implemented and regression-tested.
- Fresh Preview runs on the current wallet state.
- A new explicit consent is collected after Preview.
- First canary is a small same-chain controlled swap, then a small cross-chain route.
- Pending, MFA and partial failure are never reported as success.
