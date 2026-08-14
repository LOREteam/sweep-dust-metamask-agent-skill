# 0010: Existing-wallet BYOK is the Sweep Dust local MVP

Status: Accepted

Date: 2026-08-11

Supersedes: [0008](0008-typed-erc7710-agent-wallet-redemption.md) for the active
Sweep Dust product flow. ADR 0008 remains historical context only.

Sweep Dust uses one active EVM address reported by the reviewed MetaMask Agent
Wallet CLI in BYOK mode. The address is the inventory owner, quote owner, and
transaction signer. A locally configured expected address is only an assertion;
it cannot choose or replace the active signer.

The BYOK profile is isolated in a dedicated local `MM_HOME`. The Agent Wallet
CLI owns the encrypted mnemonic. Sweep Dust never accepts, persists, serializes,
or logs a mnemonic. The current build never spawns the bounded swap execution
command and never forwards `MM_PASSWORD`, because execution authority remains
blocked until an independently signed complete Agent Wallet bundle manifest is
verified. Only a future verified-manifest execution path may forward the
runtime unlock, and then only to the exact reviewed swap-execute child process.

Server-wallet remains supported by generic CLI health checks, but it is not
presented as the owner of a user's existing dust. BYOK lacks Guard Mode and is
therefore local-only evidence, not production readiness.

The compensating controls are an exact immutable Preview, a one-time Preview
bound consent, token registry and route validation, fee/slippage caps, expiry,
and active-account checks before execution and each submission. Any account,
route, amount, token, network, fee, slippage, registry, or expiry drift fails
closed and requires a fresh Preview.

Background jobs must retain both the reviewed plan and its reviewed Preview; a
hash alone cannot trigger aggregate or per-chain requoting. Before each
submission, Sweep Dust rechecks the active account and only that retained step's
fresh balance, risk, registry, fee, slippage, chain, expiry, and lease state.
Possible-broadcast uncertainty requires reconciliation and no automatic retry.

The workspace `.env` must not contain Agent Wallet mnemonic, password, recovery
phrase, or private-key fields. After local initialization, the application may
receive a runtime `MM_PASSWORD` only to assess encrypted-BYOK readiness; the
current build does not forward it to any child process. A future path may
forward it only after complete bundle-manifest verification and only to the
exact reviewed swap-execute command. Readiness currently proves password
presence, not correctness; a safe non-signing wrong-password probe remains
future hardening.

The browser Extension, external-EOA scanner, EIP-7702/ERC-7710 delegation, and
typed Sepolia route are not part of this MVP. Reintroducing them requires a new
decision and security review. The legacy `metamaskExtensionDustSweepIntent`
compatibility schema and its release/security gates still remain; deleting
that public API requires fresh explicit approval and is tracked as incomplete
cleanup, not as an active execution path.
