# Sweep Dust Service Fee Design

## Verified Current Boundary

Last checked: 2026-12-07 against the current public Agent Wallet command reference,
swap/bridge guide, and local `@metamask/agent-wallet` `8.0.0` help.

The isolated MetaMask Agent Wallet `8.0.0` probe confirmed strategy-aware
`swap quote`, `--all-quotes`, and retained quote-id execution. The reviewed
quote/execute surface exposes no integrator, affiliate, recipient-split,
referral, fee-recipient, or service-fee parameter.

Authoritative references: [Agent Wallet commands](https://docs.metamask.io/agent-wallet/reference/commands/#mm-swap) and [swap/bridge guide](https://docs.metamask.io/agent-wallet/guides/swap-and-bridge/). The public command reference was rechecked on 2026-07-26: its documented `swap quote` and `swap execute` flags still expose no integrator, referral, fee-recipient, recipient-split, or service-fee input.

The current MVP therefore binds `serviceFee.enabled:false`, `bps:"0"`, `recipient:null`, and `capUsd:"0"`. It must not create a hidden transfer or modify MetaMask calldata to collect revenue.

Current Preview output always keeps the backward-compatible aggregate total and `sweepDustServiceFeeUsd: "0"`. When every executable step has complete Agent Wallet gas economics, `reportingMode: "agent_wallet_components"` separates MetaMask service fees from the remaining gas/network/route/bridge fees. Mixed or incomplete evidence uses the honest `agent_wallet_aggregate_only` fallback with null components. Step-level `gasPayment` exposes reported service and gasless-relay fee components plus opaque source/fee asset hashes. Execute reprices source-token fee amounts from the fresh raw balance and current USD valuation with upward rounding. Native-paid swap JSON still lacks network-fee USD, so Sweep Dust conservatively prices that amount from current source-chain native valuation. Missing identity or valuation evidence blocks the route; executable steps require complete USD coverage and refreshed totals within the reviewed per-operation fee cap.

## Preferred Activation Path

Use an official MetaMask integrator-fee capability if MetaMask exposes one through the quote and execute contract. The capability must bind fee rate, recipient, cap, version, quote, Preview, and consent inside Agent Wallet before submission.

If that capability is not provided, fee collection requires a separately reviewed external executor. That path needs router allowlists, typed calldata validation, approval controls, independent simulation, receipt reconciliation, recovery, and a new security audit. It is not part of the current Agent Wallet MVP.

The non-executable design and activation gates are documented in `docs/external-executor-security-design.md`.

## Proposed Commercial Policy

- Initial candidate rate: 62.5 basis points (`0.625%`).
- Apply the same fee policy to both `per-chain-native` and
  `single-destination` sweeps. The fee basis is each terminally successful
  operation's actual output, not the overall Preview estimate and not a
  mode-specific shortcut.
- Calculate the fee from the actual successful received value, never from a failed or blocked operation.
- For partial execution, charge only successful operations and reconcile each operation once.
- Show Sweep Dust fee, MetaMask/provider fee, gas and bridge fees, total cost, and net received before consent.
- Any fee rate, recipient, cap, or mechanism change invalidates Preview and consent.
- Idempotency and replay protection must prevent a second fee for the same successful operation.

## Activation Gates

1. Provider capability and fee receipt are machine-verifiable.
2. Full Preview/consent/execute binding is covered by negative tests.
3. Failed, cancelled, blocked, MFA-pending, and uncertain states collect zero fee.
4. `per-chain-native`, `single-destination`, same-chain, cross-chain,
   partial-success, rounding, and replay canaries pass.
5. Legal, tax, disclosure, and security review are complete.

## Compliance And Revenue Reporting

This section is a design gate, not legal or tax advice. Before activation, the
operator must document the legal entity receiving revenue, supported user
jurisdictions, required terms and fee disclosure, privacy and retention rules,
sanctions obligations, indirect-tax treatment, accounting currency, and the
process for refunds, reversals, disputes, and incident response.

The fee recipient must be an owner-controlled treasury configured outside the
Skill package. No treasury private key, signing credential, or unrestricted
withdrawal capability may be stored by Sweep Dust.

Each private accounting record must be derived only after terminal success and
contain:

- an opaque immutable operation id and tariff version;
- provider fee mechanism and terminal receipt digest;
- chain id and an opaque destination-asset identity;
- actual received amount, fee amount, base-unit decimals, and rounding result;
- fee USD value, recognition currency, timestamp, and named FX source;
- status `accrued`, `settled`, `reversed`, or `refunded`;
- idempotency and reconciliation version.

Wallet addresses, raw quote handles, polling ids, calldata, credentials, and
raw provider diagnostics are excluded. A transaction reference needed for
private reconciliation must be encrypted, access-controlled, retention-bounded,
and absent from public reports.

Revenue is recognized once per terminally successful operation. Partial runs
create separate records only for successful operations. Failed, blocked,
cancelled, MFA-pending, broadcast-only, reverted, and uncertain operations
create no fee claim. Fee calculation uses actual successful destination output,
rounds down in destination-token base units, and must remain below the reviewed
cap. A unique constraint on operation id plus tariff version prevents duplicate
claims across retry, restart, and recovery.

Daily reporting should reconcile accrued, settled, reversed, and refunded
amounts by tariff version, mechanism, chain, asset, and recognition currency.
Aggregate public reporting must not expose user or wallet identifiers. Raw
accounting exports require owner-only access, encrypted storage, documented
retention, and an auditable correction trail rather than destructive edits.
