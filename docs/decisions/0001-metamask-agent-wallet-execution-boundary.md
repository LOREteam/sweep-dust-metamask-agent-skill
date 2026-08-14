# ADR 0001: MetaMask Agent Wallet Execution Boundary

Status: Accepted

Date: 2026-07-23

## Context

Sweep Dust needs quote, swap, bridge, MFA, and terminal-status execution without
accepting third-party calldata or requiring private keys from users.

## Decision

The installable MVP uses `metamask-agent-wallet` as its only execution provider.
External aggregators are not packaged as executors. They require a separate
design and security review before they can submit transactions.

## Consequences

- The planner may use only Agent Wallet quote handles for executable routes.
- Raw calldata, transaction requests, approvals, and external router payloads
  remain outside the public contract.
- MetaMask capability or route gaps remain visible blockers instead of silently
  falling back to another executor.
- Future provider changes must supersede this ADR.
