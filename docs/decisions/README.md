# Architecture Decision Index

ADRs record durable decisions that affect security, public contracts, or future
implementation choices. They do not replace tests, threat models, or the current
status in [project-status.md](../project-status.md).

| ADR | Status | Decision |
| --- | --- | --- |
| [0001](0001-metamask-agent-wallet-execution-boundary.md) | Accepted | MetaMask Agent Wallet is the only MVP execution provider |
| [0002](0002-preview-consent-fail-closed-binding.md) | Accepted | Preview and consent binding fails closed on expiry or drift |
| [0003](0003-exact-agent-wallet-cli-version.md) | Superseded by 0005 | Historical CLI 5.2.0 contract |
| [0004](0004-service-fee-activation-boundary.md) | Accepted | Service fee remains disabled until execution, compliance, and accounting gates pass |
| [0005](0005-trusted-agent-wallet-cli-resolution.md) | Accepted | CLI resolution requires the exact reviewed Agent Wallet CLI 5.2.0 package and rejects PATH/workspace discovery |
| [0006](0006-multichain-sellability-simulation.md) | Accepted | All-nine sellability simulation requires a typed MetaMask pre-sign capability |
| [0007](0007-multi-address-direct-execution-boundary.md) | Superseded by 0008 | Historical block before a typed Agent Wallet redemption composition was established |
| [0008](0008-typed-erc7710-agent-wallet-redemption.md) | Superseded by 0010 | Historical Extension/ERC-7710 candidate; removed from the active product flow |
| [0010](0010-byok-existing-wallet-local-mvp.md) | Accepted | Existing-wallet encrypted BYOK is the local Sweep Dust MVP; production review remains separate |
| [0011](0011-separate-publication-trust-roles.md) | Accepted | Publication requires distinct pre-enrolled publisher, reviewer, and cross-platform evidence signers |

## ADR Rules

- Use one ADR per durable decision.
- Never rewrite an accepted decision to hide history. Supersede it with a new
  ADR and link both records.
- Keep evidence links local and stable.
- Do not include secrets, wallet identifiers, quote handles, or raw diagnostics.
