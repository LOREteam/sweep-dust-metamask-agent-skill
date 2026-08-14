# 0008: Typed ERC-7710 Redemption Through Agent Wallet

Status: Superseded by [0010](0010-byok-existing-wallet-local-mvp.md)

Date: 2026-08-11

This ADR is preserved as historical investigation only. Its Extension,
external-EOA, EIP-7702/ERC-7710, and delegated-redemption path was removed from
the active Sweep Dust product flow and grants no execution authority.

## Context

Sweep Dust must clean a selected external MetaMask EOA without transferring
its assets into the dedicated Agent Wallet. The user should not manually send
every approval, swap, and approval reset, while Agent Wallet remains the
controlled transaction sender.

Official Smart Accounts Kit documentation establishes that an ERC-7710
delegate may be an EOA and may redeem a delegation by sending a regular
transaction to `DelegationManager`. Agent Wallet 6.0.0 exposes a generic raw
EVM transaction sender plus asynchronous request recovery. The installed CLI
help confirms that exact command surface locally.

## Decision

Add a separate, feature-gated typed delegation backend. Do not weaken or
replace the existing dedicated-wallet quote-handle path.

For each exact account, chain, and gas-bounded batch:

- the external account signs one root delegation;
- `ExactExecutionBatch` binds every target, value, calldata byte, order, and
  batch length;
- P0 permits only zero-value contract calls; native-value routes fail closed
  until a matching bounded-value caveat is designed and reviewed;
- `Redeemer` binds the active Agent Wallet EOA, `Timestamp` binds the validity
  window, and `LimitedCalls(1)` prevents a second redemption;
- the local envelope also binds the reviewed Preview hash, signed token
  registry hash, full existing execute policy, and an exact execution-batch
  hash; a domain-separated hash of those fields is the signed delegation salt;
- Agent Wallet receives only the encoded `DelegationManager` redemption
  transaction and remains responsible for sending it and returning a resumable
  request status.

Immediately before submission the adapter re-creates the canonical delegation,
checks the official chain environment and hashes, confirms the same active
Agent Wallet in server-wallet Guard Mode, and requires the caller to consume
fresh exact consent. A post-consent timeout, nonzero exit, or unparseable result
is `SUBMISSION_STATE_UNKNOWN`: recovery must reconcile state and must not
blindly resubmit.

The public Skill and loopback API must keep delegation signatures, calldata,
wallet addresses, polling IDs, and transaction hashes opaque. The Agent Wallet
EOA pays gas; external-account assets are not transferred into it.

This changes the original internal-calldata decision narrowly: calldata may be
created only by reviewed typed encoders inside this backend. Provider-supplied
arbitrary calldata and EIP-5792 `wallet_sendCalls` as a swap execution fallback
remain rejected. A separate, explicit Extension `wallet_sendCalls` confirmation
may be used only for the one-time EIP-7702 account upgrade; it does not redeem
the Sweep Dust batch and does not replace Agent Wallet as its sender.

## User Approval Model

The target UX is one smart-account upgrade confirmation when needed and one
fresh exact delegation signature per account, chain, and batch. Agent Wallet
then sends all calls in that batch. A changed route, quote, amount, deadline,
order, or chunk requires a new Preview and delegation signature. Guard Mode
may still require MFA according to policy; zero prompts cannot be promised.

## Production Gates

- Prove the experimental Sepolia-only Extension signer against a real upgraded
  account without exporting a key. Smart Accounts Kit 1.7.0 accepts an
  account-bound `WalletClient` in its public types and the local adapter
  compiles, but the current official Stateless7702 guide says JSON-RPC MetaMask
  accounts are unsupported. The adapter rechecks the same provider's account
  and chain and enforces the expected signature shape, but independent signer
  recovery and mock tests do not resolve that contradiction.
- Prove the local typed Sepolia Uniswap V3 USDC-to-WETH route against fresh
  canonical-block reads and deployed contract code. Agent Wallet
  `swap quote/execute` handles remain unusable for an external source EOA.
- Prove one terminal testnet `approve -> swap -> revoke` batch, exact balance
  reconciliation, expiry/revocation/replay rejection, and restart recovery.
- Prove Guard Mode policy behavior for the official `DelegationManager`.
  Network/address allowlists can reduce prompts, but risky contracts still
  require 2FA and zero prompts cannot be promised.
- Obtain independent security review and positive deployment evidence for each
  enabled chain. Smart Accounts Kit 1.7 does not list Avalanche, so all-nine
  direct execution is not currently supportable by this path.

Until these gates pass, packaged Skill direct execution reports unavailable.
No mainnet or wallet-changing action is authorized by this ADR.

## Evidence

- https://docs.metamask.io/smart-accounts-kit/guides/delegation/execute-on-smart-accounts-behalf/
- https://docs.metamask.io/smart-accounts-kit/reference/delegation/caveats/
- https://docs.metamask.io/smart-accounts-kit/guides/smart-accounts/create-smart-account/
- https://docs.metamask.io/smart-accounts-kit/get-started/supported-networks/
- https://docs.metamask.io/agent-wallet/reference/commands/
- Local modules: `src/delegation/exactSweepDelegation.ts`,
  `src/delegation/metamaskExtensionDelegationSigner.ts`,
  `src/quotes/uniswapV3SepoliaRoute.ts`, and
  `src/agentWallet/delegationTransactionAdapter.ts`.
