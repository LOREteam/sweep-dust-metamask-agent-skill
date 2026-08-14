# Multi-Address Direct Execution Capability Matrix

Updated: 2026-08-11

Status: P0 typed backend, experimental Extension signer, and typed Sepolia DEX
route implemented locally; terminal testnet and supported-chain evidence are
pending. This is not a production claim.

## Runtime Matrix

| Surface | Publicly evidenced capability | Missing for direct Sweep Dust | Decision |
| --- | --- | --- | --- |
| MetaMask Extension + Stateless7702 | Can upgrade an EOA through `wallet_sendCalls`; the Kit 1.7.0 public API accepts an account-bound `WalletClient` signer and the isolated adapter compiles. | A real Sepolia upgrade/sign/redeem PoC; the current Stateless7702 guide still says JSON-RPC MetaMask accounts are unsupported. | Experimental testnet adapter only; production disabled. |
| Smart Accounts Kit 1.7.0 | An EOA delegate can redeem ERC-7710 by sending a regular transaction to `DelegationManager`; exact-batch, redeemer, timestamp, and one-call caveats are documented. | Extension signing PoC, revocation/replay proof, and per-chain deployment evidence. | Typed testnet P0 only. |
| Agent Wallet 6.0.0 CLI | The active server wallet can submit a raw EVM transaction and expose asynchronous request recovery. Installed CLI help confirms `wallet send-transaction`. | It does not natively interpret ERC-7710 or quote for an external source EOA. Local typed binding, recovery, and security review remain required. | Controlled sender only. |
| Typed ERC-7710 backend | Builds a Preview-, registry-, policy-, delegate-, expiry-, and exact-batch-bound envelope, locally encodes a pinned Sepolia Uniswap V3 route, then submits only its `DelegationManager` redemption from Agent Wallet. | Terminal same-chain testnet proof, revocation/replay proof, restart recovery, independent review, and per-chain evidence. | Feature-gated; packaged direct mode disabled. |
| EIP-7702 path | Agent Wallet documents gasless handling for eligible active-wallet quotes. | An externally reviewed EOA delegation contract with v4 bindings. | Not evidence of direct delegation. |
| EIP-5792 `wallet_sendCalls` | Official Extension surface for the explicit one-time EIP-7702 upgrade. | It does not provide the Agent Wallet delegate/redemption boundary for swaps. | Upgrade prerequisite only; rejected as a swap fallback. |

## Supported-Chain Assessment

Smart Accounts Kit 1.7 lists eight of the nine Sweep Dust chains for Smart
Accounts: Ethereum, Polygon, BSC, Optimism, Celo, Arbitrum One, Base, and
Linea. Avalanche is not listed. Its ERC-7715 table also omits Celo. These rows
still do not prove Extension signing or terminal Agent Wallet redemption.

| Chain | Smart Accounts | ERC-7715 | Terminal direct proof | v4 result |
| --- | --- | --- | --- | --- |
| Ethereum | listed | listed | unproven | unavailable |
| Polygon | listed | listed | unproven | unavailable |
| BSC | listed | listed | unproven | unavailable |
| Avalanche | not listed | not listed | unproven | unavailable |
| Optimism | listed | listed | unproven | unavailable |
| Celo | listed | not listed | unproven | unavailable |
| Arbitrum One | listed | listed | unproven | unavailable |
| Base | listed | listed | unproven | unavailable |
| Linea | listed | listed | unproven | unavailable |

## Direct-Path Threat Model

| Threat | Required control | Current state |
| --- | --- | --- |
| Hidden-account enumeration | Extension selector only; persist only returned selections. | Open: no reviewed host integration. |
| Cross-account substitution | Bind account + chain + asset + destination in permission, Preview, and job. | Local typed binding covered; host and testnet proof open. |
| Unlimited approval or target drift | Exact approval/swap/reset batch, destination, and expiry enforced onchain. | Local route is `approve(0) -> approve(exact) -> swap(minOut) -> approve(0)`; testnet proof open. |
| Raw route material escape | Skill/API receive opaque bounded handles only; typed backend owns encoding. | Local module boundary covered; public integration and audit open. |
| EIP-5792 fallback bypass | Do not execute asset routes through Extension wallet calls. | Only the explicit account-upgrade call is allowed; swap fallback remains rejected. |
| Stale/revoked permission | Permission state and expiry checked immediately before redeem; revoke is terminal. | Timestamp and one-call caveats are local; disable/revoke canary open. |
| Duplicate/restart execution | Atomic reservation, persisted status polling, and no re-submit after `awaiting_mfa`/`pending`. | Agent Wallet polling exists; delegated job integration and recovery proof open. |
| False success | Terminal result plus source/destination post-balance reconciliation. | Existing dedicated path partially proven locally; direct path unproven. |

## Remaining P0 Exit Evidence

P0 cannot close from documentation or green local tests. It still requires:

- one terminal same-chain testnet `approve -> swap -> revoke` redemption;
- exact amount, target, calldata, destination, Preview, registry, and expiry proof;
- expiry, disable/revoke, and replay rejection;
- restart recovery without re-submission after a non-terminal Agent Wallet status;
- terminal Agent Wallet status plus source and destination post-balances;
- an independent security review; and
- separate positive evidence for every enabled chain.
