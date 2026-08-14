# 0007: Multi-Address Direct Execution Requires a Reviewed MetaMask Delegate

Status: Superseded by ADR 0008

Date: 2026-08-11

Superseded because the official ERC-7710 EOA-delegate redemption flow and the
Agent Wallet raw-transaction sender can be composed behind a typed local
boundary. ADR 0008 accepts that composition for a feature-gated testnet P0;
production enablement still requires the external evidence listed there.

## Context

Production-Ready Sweep Dust v4 aims to clean selected MetaMask Extension EOA
accounts directly. Funds must not first move into a dedicated Agent Wallet.
The Agent Wallet must stay the controlled orchestrator, and the ordinary Skill
must never receive private keys, seed phrases, raw execution calldata, or an
unbounded approval.

## Decision

Do not enable direct execution, an EIP-5792 fallback, or a multi-address
execute UI with the currently reviewed public interfaces.

The public Smart Accounts Kit can request ERC-7715 permissions, but its shown
redeem path gives a session account a signing client and requires target plus
calldata. The public Agent Wallet CLI documents quote and execute for its
active server wallet; it does not document accepting an Extension permission,
redeeming it, or executing an Agent Wallet quote handle against the selected
Extension EOA. Combining those paths would either introduce a local signing
key or expose route calldata outside the reviewed Agent Wallet boundary.

EIP-5792 was assessed separately and is not a safe fallback. Its
`wallet_sendCalls` request accepts application-provided `{to, data, value}`
call tuples. That would make the local Skill construct and hand raw execution
material to the Extension instead of allowing Agent Wallet to redeem an opaque,
Preview-bound permission. It also does not establish the requested Agent Wallet
delegate identity, revocation binding, or direct post-balance contract.

The existing dedicated Agent Wallet flow remains the only executable path and
the regression/operator mode. The v4 direct path stays capability-unavailable
until MetaMask exposes and a testnet PoC proves a typed delegate contract that
keeps the whole route inside MetaMask.

## Required Contract Before Implementation

The reviewed public API and testnet proof must demonstrate all of the
following for one selected external EOA and one ERC-20 same-chain swap:

- MetaMask's own selector returns only explicitly selected accounts; no
  enumeration of hidden accounts is possible.
- Permission and redemption bind account, chain, source token, raw amount cap,
  allowed target, selector/calldata constraints, destination, and expiry.
- Agent Wallet redeems that permission using its controlled identity without a
  private key, mnemonic, raw calldata, or raw transaction request entering the
  Skill or loopback API.
- Revocation and expiry reject a later redemption; unlimited ERC-20 approval is
  neither requested nor created.
- Status is resumable as `submitted -> awaiting_mfa -> pending -> terminal`;
  post-balance evidence determines success and repeated execute is idempotent.
- The exact supported-chain matrix includes positive proof for Avalanche and
  Celo. A Smart Accounts Kit network row alone is not direct-execution proof.

## Rejected Until Re-reviewed

- BYOK/session-account private keys in the Skill, local service, or browser.
- Forwarding permission context, target, selector, calldata, quote IDs, or
  provider requests to an external executor.
- EIP-5792 `wallet_sendCalls`: the reviewed current request surface carries
  raw calls, so it violates the opaque MetaMask Agent Wallet executor boundary.
  Reconsider only with an official typed Agent Wallet bridge that proves the
  same Preview binding, limits, revocation, recovery, and reconciliation.
- Claiming Smart Accounts Kit support as proof that Agent Wallet can act as the
  session delegate.

## Evidence

- MetaMask Smart Accounts Kit delegation and Advanced Permissions guides:
  https://docs.metamask.io/smart-accounts-kit/guides/delegation/execute-on-smart-accounts-behalf/
  and
  https://docs.metamask.io/smart-accounts-kit/guides/advanced-permissions/execute-on-metamask-users-behalf/
- MetaMask Agent Wallet commands reference:
  https://docs.metamask.io/agent-wallet/reference/commands/
- EIP-5792 Wallet Call API:
  https://eips.ethereum.org/EIPS/eip-5792
- MetaMask Wallet JSON-RPC reference:
  https://metamask.github.io/api-playground/api-documentation/
- v1.7 Smart Accounts Kit supported networks:
  https://docs.metamask.io/smart-accounts-kit/get-started/supported-networks/

## Consequences

- `existingExtensionWalletDelegation: false` remains fail-closed in the
  packaged runtime.
- No wallet-changing command, browser automation, or external API mutation was
  performed for this decision.
- P1-P6 direct-path implementation is blocked; read-only and dedicated-wallet
  regression work can continue independently.
