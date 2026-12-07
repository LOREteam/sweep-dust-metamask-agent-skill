# MetaMask Agent CLI Skills

Skills for the Sweep Dust MetaMask Agent Wallet MVP and the reviewed `@metamask/agent-wallet` `8.0.0` contract (`6.0.0` and `6.1.3` remain read-only compatible; standalone execution requires exact `8.0.0`). This package follows the public `MetaMask/agent-skills` repository shape: a repository-level skill index, one directory per skill, a required `SKILL.md`, and optional `references/` and `workflows/` folders.

## Skills

| Skill | Description |
| --- | --- |
| [`sweep-dust`](sweep-dust/SKILL.md) | Cross-EVM dust sweep orchestration for MetaMask Agent Wallet. It includes a standalone deterministic runtime for preflight, Preview, selection refinement, one-time consent proof, Guard Mode (`server-wallet` + `guard`) or Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`) chain-by-chain execution, and safe status without a separate Sweep Dust server. |

## Package Shape

- `skills/sweep-dust/SKILL.md` is the skill entry point with frontmatter, 8-command routing, workflows, zero-config `runtime.env` preflight, 12+-language `--intent`, operating model, and safety rules.
- `skills/sweep-dust/scripts/` contains the stable Node.js launcher.
- `skills/sweep-dust/runtime/` contains the reproducible standalone bundle and hash manifest.
- `skills/sweep-dust/config/` contains the public token registry, detached signature, and pinned Ed25519 verification key.
- `skills/sweep-dust/permissions.json` declares `guard-mode-execution`, local state, Agent Wallet, RPC/CoinGecko/adaptive network, and output boundaries.
- `skills/sweep-dust/references/` contains runtime contract and safety references.
- `skills/sweep-dust/workflows/` contains repeatable preview, consent, and execution workflow steps.

## Installation

When published from a repository in the same shape as `MetaMask/agent-skills`, install with Vercel's Skills CLI and select `sweep-dust` when prompted:

```bash
npx skills add <owner>/<repo>
```

The installed skill requires Node.js `>=22.18` and the MetaMask Agent Wallet CLI (`8.0.0` for execution). It does not require `npm install`, a Sweep Dust desktop app, daemon, cloud service, HTTP backend, or MCP process. On first run, the runtime automatically initializes a 32-byte hex `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY` in `<state-root>/runtime.env` (`0600`) without reading workspace `.env` files. The Skill directory has no package lifecycle hooks and its runtime performs no dynamic executable downloads. The host's skill installer only places the reviewed directory; for local review, keep the entire `skills/sweep-dust` directory together.

For a release artifact, `npm.cmd run skill:package` creates a verified minimal package containing only this Skill (`executionMode: "guard-mode-consent-bound"`). Install the complete `skills/sweep-dust` directory from that package after detached-signature and manifest verification (`skill:verify-package`, `skill:sign-package`, `skill:verify-signature`). Updates and rollbacks replace the whole verified directory; they never merge versions or copy the per-user state directory. Any runtime change invalidates retained Preview sessions, so execute requires a fresh Preview and consent.

## Boundary

The skill stays inside the MetaMask Agent Wallet boundary. Its bundled runtime uses the existing planner, Preview intent, exact consent, signed token registry, risk gates, native gas reserve, idempotency, recovery, and chain-by-chain executor. The MVP defaults to profitability-first (`--allow-uneconomic-swaps false`) and charges no additional Sweep Dust service fee. It must not accept raw calldata, raw transactions, router payloads, approvals, provider requests, quote ids, polling ids, wallet secrets, or execution-provider fallback as public inputs.
