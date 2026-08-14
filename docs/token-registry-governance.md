# Token Registry Governance

This registry is the execution allowlist for Sweep Dust. Unknown tokens may appear in Preview as non-executable dust, but they must not become executable until this process is followed and the registry is signed.

## Curation Criteria

Every shipped registry entry, including disabled metadata-only entries, must have:

- Supported chain id only: one of the production Sweep Dust mainnet chains configured in `src/config/chains.ts`. This currently includes Ethereum `1`, Polygon `137`, BSC `56`, Avalanche `43114`, Optimism `10`, Celo `42220`, Arbitrum One `42161`, Base `8453`, and Linea `59144`.
- Contract address, symbol, and decimals verified from at least two independent sources, with one source preferably being the issuer or canonical chain registry.
- Explicit `riskLevel`, explicit `riskReasons`, and explicit `executableByDefault`; metadata-only entries must use a non-safe risk level such as `unknown` and `executableByDefault: false`. Release curation fails if a disabled metadata-only entry is still labeled `safe`.
- A bounded `governance` object with `reviewedAt` as `YYYY-MM-DD`, a reviewer label, non-empty evidence strings, and a rollback trigger. This is machine-checked for real execute paths and complements the human changelog below.

Every executable registry entry must additionally have:

- `riskLevel: "safe"` and `executableByDefault: true`.
- No known honeypot, blacklist, malicious transfer, fee-on-transfer, unsellable, pausable-without-notice, proxy-upgrade-risk, or sanctions warning that would make automated selling unsafe.
- External provider evidence collection for private candidates must require explicit operator consent before token addresses are sent to DexScreener, GeckoTerminal, GoPlus, or similar services; provider-evidence and positive-evidence artifacts remain private local review inputs.
- Positive curation evidence may be prefilled with `curation:evidence-template -- --positive-evidence <path>` only when normalized provider checks verify matching metadata, liquidity, sellability, tax, blacklist, honeypot, proxy, owner-risk, and sanctions fields. This is review input, not registry approval.
- Successful dry-run Preview in this repo with the token still passing local registry validation, optional token safety feed, optional GoPlus checks, policy caps, and Agent Wallet quote binding.

Do not add a token only because an unreviewed route appears available. A token becomes executable only after curation, signed registry verification, safety checks, and a bound MetaMask Agent Wallet quote.

## Change Workflow

1. Add or update entries in `config/token-registry.json`.
2. Add a changelog entry below with date, chain id, token address, symbol, reason, evidence summary, reviewer, and rollback trigger.
3. Run `npm.cmd test -- tests/tokenRegistry.test.ts tests/tokenSafetyFeed.test.ts tests/sweepPipeline.test.ts`.
4. Run `npm.cmd run registry:verify` when verifying an existing signed registry and review its aggregate `riskSummary`, or sign the exact registry bytes with `npm.cmd run registry:sign` from an offline private key path.
5. Run `npm.cmd run security:audit-local` and `npm.cmd run release:check`. `release:check` fails when any shipped registry entry lacks explicit curation metadata, even when that entry is disabled and metadata-only.
6. Distribute only the registry JSON, detached `.sig.json`, and public verification key. Never ship the signing private key.

## Rollback Criteria

Remove or set `executableByDefault: false` immediately, then sign a new registry, when any of these are true:

- Token becomes unsellable, blacklisted, honeypot-like, malicious-transfer, or fee-on-transfer in a way that breaks net-value assumptions.
- Issuer deprecates, migrates, pauses, freezes, or warns against the token contract.
- Agent Wallet quotes no longer bind the expected source/destination chain, symbol, human amount, or raw amount.
- Safety feed, GoPlus, external review, or live-readonly evidence contradicts the safe classification.
- Any route requires executable third-party calldata outside the MetaMask Agent Wallet quoteId boundary.

After rollback, rerun Preview before any real job. Existing preview intent tokens bind the registry hash and must not be reused across registry changes.

## Changelog

### 2026-06-19

- Baseline registry covers curated LINEA on Linea, ARB on Arbitrum, USDC on Linea/Arbitrum/Base/OP Mainnet/Polygon, and USDT on Arbitrum. New chains are selectable when supported by MetaMask Agent Wallet, but ERC-20 execution on them remains disabled until entries pass registry governance.
- Added metadata-only Ethereum USDC and USDT entries with `riskLevel: "unknown"` and `executableByDefault: false`. These improve scan display and decimal handling on Ethereum but do not allow execution until a future signed governance update promotes them after issuer, simulation, safety-feed, blacklist, and Agent Wallet quote evidence.
- Shipped registry entries:
  - Chain 1 USDC `0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48`, metadata-only, not executable.
  - Chain 1 USDT `0xdac17f958d2ee523a2206206994597c13d831ec7`, metadata-only, not executable.
  - Chain 59144 LINEA `0x1789e0043623282d5dcc7f213d703c6d8bafbb04`, executable safe.
  - Chain 42161 ARB `0x912ce59144191c1204e64559fe8253a0e49e6548`, executable safe.
  - Chain 59144 USDC `0x176211869ca2b568f2a7d4ee941e073a821ee1ff`, executable safe.
  - Chain 42161 USDC `0xaf88d065e77c8cc2239327c5edb3a432268e5831`, executable safe.
  - Chain 42161 USDT `0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9`, executable safe.
  - Chain 8453 USDC `0x833589fcd6edb6e08f4c7c32d4f71b54bda02913`, executable safe.
  - Chain 10 USDC `0x0b2c639c533813f4aa9d7837caf62653d097ff85`, executable safe.
  - Chain 137 USDC `0x3c499c542cef5e3811e1192ce70d8cc03d5c3359`, executable safe.
- Evidence: local token registry validation, signed-registry tooling, safety-feed downgrade tests, GoPlus/simulation hooks, local E2E matrix coverage, and live-readonly Agent Wallet matrix coverage.
- Reviewer: local operator.
- Rollback trigger: any criteria in the Rollback Criteria section.
