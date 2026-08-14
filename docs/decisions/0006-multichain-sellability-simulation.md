# 0006: All-Nine Sellability Simulation Requires a Typed MetaMask Capability

Status: Accepted

## Decision

Sweep Dust may use the built-in Honeypot.is read-only simulation after explicit
external-evidence consent on its documented supported chains: Ethereum, BSC,
and Base. It sends only the chain id and token address and cannot execute a
route, provide calldata, or make a token safe by itself.

For the remaining supported chains, Sweep Dust does not send Agent Wallet quote
handles, transaction requests, calldata, spender data, or wallet data to an
external transaction simulator. GoPlus token-security evidence remains a risk
signal, not proof that the exact selected sell route was simulated.

All-nine route simulation requires a reviewed typed MetaMask Agent Wallet
pre-sign capability that accepts the retained quote handle internally and
returns only a bounded verdict. Until that capability and its nine-chain
coverage are verified, this remains a release blocker rather than an
execution-path fallback.

On 2026-08-11, public npm metadata confirmed that
`@metamask/agent-wallet` `6.0.0` is the latest reviewed package and requires
Node `>=22.18`. Its published README contains no documented `simulate`,
`simulation`, or pre-sign sellability command. This is absence of a public
capability contract, not proof that a private or future capability cannot
exist; it must not be inferred or emulated by an external executor.

## Rationale

Honeypot.is documents simulation only for Ethereum, BSC, and Base. Its
`IsHoneypot` result can expose sell simulation and tax information, but cannot
provide the required all-nine coverage. GoPlus documents an EVM transaction
simulation API, but such an API requires transaction payload material; passing
that material outside the Agent Wallet boundary would violate the MVP security
contract.

References:

- https://docs.honeypot.is/chains
- https://docs.honeypot.is/ishoneypot
- https://docs.gopluslabs.io/reference/api-overview
- https://www.npmjs.com/package/@metamask/agent-wallet

## Required Capability Contract

Before enabling all-nine simulation, the MetaMask capability must prove all of
the following with automated tests and live read-only evidence:

- accepts only an internally retained Agent Wallet quote handle;
- returns a bounded verdict: `safe`, `unsafe`, or `unavailable`;
- binds the same source chain, destination chain, token identities, amount,
  slippage ceiling, and quote expiry reviewed in Preview;
- treats `unsafe` as `HARD_BLOCKED` and `unavailable` as a concrete warning
  that cannot be represented as simulation success;
- exposes no raw route, wallet identifier, quote identifier, calldata,
  transaction request, or provider diagnostic to ordinary UX;
- does not execute, approve, sign, submit, or replace a transaction.

## Consequences

- The dedicated Agent Wallet remains the sole executor.
- Relay, LI.FI, Bungee, Jumper, Tenderly, Blockaid, GoPlus, and similar systems
  cannot become Skill executors through this decision.
- The six unsupported Honeypot.is chains remain explicitly unproven for exact
  sell-route simulation and keep the production release gate red.
