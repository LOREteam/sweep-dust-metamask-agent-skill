# External Provider Execution Validation

## Status

External provider adapters are not present in the current MVP. The repository contains one operator-only LI.FI quote-coverage diagnostic: it requires explicit local consent, requests read-only routes, discards transaction data, and returns only redacted aggregate coverage. It is not an adapter and is not part of the installable Skill, Preview, consent, or execute contract. This document records prerequisites for a separate future execution design; it is not approval to execute third-party calldata from the local backend.

Execution through these providers can be considered only after MetaMask exposes a native validation boundary that accepts opaque route handles or decoded route attestations and returns a MetaMask-executable handle. The local backend must never submit third-party `target`, `data`, `selector`, `spender`, `recipient`, permit, approval, or bridge calldata directly.

## Required MetaMask Boundary

MetaMask must validate the route before it becomes executable:

- Provider identity and route id are authenticated by MetaMask, not by local backend text parsing.
- Source chain, destination chain, source token, destination token, human amount, raw amount, recipient, slippage, fee estimate, and native gas reserve impact match the reviewed preview.
- Every transaction target, spender, bridge, router, approval, permit, and function selector is decoded and checked against the signed policy.
- Recipient allowlist is enforced inside MetaMask, including bridge final recipient fields.
- Per-token outflow limit, per-operation fee cap, max quote delta, TTL, selected chains, selected tokens, and token registry hash are bound to the executable route.
- Route simulation or equivalent risk validation rejects malicious-transfer, blacklist, honeypot, fee-on-transfer, unsellable, paused, frozen, or approval-expanding behavior.
- The executable handle expires quickly and cannot be replayed against different settings, a different registry hash, a different wallet, or a different recipient.
- Audit events are emitted as structured, redacted statuses without raw calldata, provider API keys, quote IDs, polling IDs, transaction hashes, or private-key-shaped text in public surfaces.

## Local Backend Contract

The normal local backend does not request external routes in the current MVP. The operator-only LI.FI coverage command may request routes after explicit local consent but must discard transaction data and cannot produce an executable plan. A future executable provider adapter must accept only a MetaMask-issued executable handle with typed route metadata and must reject raw calldata fields before execution.

Before any implementation changes:

- Update this document with the exact MetaMask API/SDK contract before adding source code.
- Add negative tests showing raw Relay/Jumper/Bungee calldata is rejected.
- Add positive tests showing only MetaMask-issued executable handles pass validation.
- Future design must keep preview intent binding coverage for MetaMask validation handle digest, reviewed preview intent digest, and expiry.
- Inherited or custom-prototype handle payloads must be rejected before route validation.
- Update the security checklist, threat model, API contract, demo script, and release gates.
- Keep the MVP MetaMask-only until these conditions and a separate security review are complete.

## Non-Goals

- Do not add provider-specific execution keys or server wallets.
- Do not trust provider calldata because a quote looks profitable.
- Do not use an operator private key, local test private key, or external signer to bypass MetaMask validation.
- Do not loosen token registry, safety feed, native gas top-up, fee cap, or preview-hash requirements for external routes.
