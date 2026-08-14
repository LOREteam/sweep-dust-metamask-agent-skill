# Skill-First Goal Completion Audit

Date: 2026-07-24

This file tracks the full active goal. Local tests and package verification do not replace terminal real-swap canaries.

## Requirement Evidence

| Requirement | Authoritative evidence | Status |
| --- | --- | --- |
| MetaMask Agent Wallet MVP with 9 production chains and `quote -> execute -> status` | `SUPPORTED_CHAINS`, chain-surface audit, adapter and status tests | Complete locally |
| Inventory -> selection/exclusion -> Preview -> consent -> execute flow | Standalone Skill runtime, opaque selection ids, exact consent schema, mocked process smoke | Complete locally |
| Reuse inventory without a second scan and refresh balances before execute | Retained inventory snapshot plus fresh balance/risk revalidation limited to chains containing reviewed token steps; required native chains are refreshed separately | Complete locally |
| Skill/scaffold regression coverage | Full Vitest suite and standalone copied-Skill smoke | Complete |
| User-facing asset, route, output, fee, and blocker details | Skill Preview presenter/API contract tests | Complete locally |
| Direct route versus source-native consolidation comparison | Planner comparison and consolidation integration tests; incomplete groups are removed fail-closed | Complete locally |
| Batch-ready source-chain groups with sequential execution | Public execution groups and batch-ready metadata; current executor remains sequential | Complete locally |
| Parallel inventory, caches, deadlines, progress, cancellation, and partial results | Scanner, metadata/risk cache, quote-budget, progress, timeout, and cancellation tests | Complete locally |
| Encrypted, short-lived, one-time local quote handles | Preview session store, encrypted restart smoke, expiry, replay, tamper, and concurrent-process tests | Complete locally |
| Deterministic Preview/registry/assets/balance/cap/fee/slippage/reserve/expiry/provider gate | Machine-readable reasoning gate and immutable execution reservation bindings | Complete locally |
| Unified negative suite with zero execute calls | 19-case table-driven pipeline matrix plus HTTP, Skill, adapter, and executor negative tests | Complete locally |
| Diverse wallets, 50+ duplicate-symbol tokens, unknown/spam/unsafe assets, and all 9 chains | Scanner/selection 50+ fixtures, risk suites, 9x9 read-only and native-selection matrices | Complete locally |
| Zero-config inventory on all 9 production chains | The 9-chain matrix is covered locally. A consented, execute-disabled Agent Wallet scan on 2026-07-24 completed Avalanche and Celo with zero failed chains; the current wallet exposed no ERC-20 rows on those two chains, so positive ERC-20 discovery evidence there remains unavailable | Network coverage complete; ERC-20 evidence incomplete externally |
| Sanitized errors and logs | Redaction, bounded failure categories, API, audit, adapter, and recovery tests | Complete locally |
| Clean standalone Skill installation | Copied package smoke from a path containing spaces and Unicode, without repository, `node_modules`, HTTP server, network, or real wallet | Complete locally |
| Clean Agent Wallet authentication/onboarding on a separate user environment | An isolated empty `MM_HOME` doctor run on 2026-07-23 returned `ok:true`, `authenticated:false`, and `initialized:false` without inheriting the active session; interactive login/init on a separate clean machine has not been recorded | Incomplete |
| Controlled terminal canaries: same-chain, cross-chain, multi-source, gas top-up | Harness now requires terminal completion, destination balance increase, and a post-execution Preview without prior dust; no current terminal wallet-changing evidence | Incomplete |
| Official MetaMask integrator/service-fee capability | Public Agent Wallet command reference, swap guide, and local CLI 5.2.0 help checked 2026-07-27; `swap quote` / `swap execute` expose no supported fee parameter | Unavailable externally |
| Safe monetization fallback | `serviceFee` remains exactly disabled; policy and non-executable external executor design define `0.625%`, disclosure, rounding, replay, and activation gates | Design complete; runtime inactive |
| Full non-live verification | Build; 98 files/2135 tests; 16 local E2E scenarios; standalone copied-Skill runtime smoke; security audit; release check; portable-release verification; verified 352-file release bundle and 11-file Skill package | Complete on 2026-07-24 |
| Final independent security review | The independent scan of the 332-file bundle completed with 10 findings; all were remediated and regression-tested. A final-bundle scan attempt could not be created because the Codex Security workbench requested plugin script 0.1.11 while 0.1.12 is installed | Incomplete; tooling blocked |

## Current Release Evidence

- `release:bundle` plus `release:verify-bundle` verify the 352-file publishable
  tree at `.release/sweep-dust-agent-wallet-mvp-0.1.0-1784873314`; generated
  output paths are intentionally not part of the stable contract.
- `skill:package` plus `skill:verify-package` verify the current 11-file
  standalone Skill and bundled runtime at
  `.release/sweep-dust-skill-0.1.0-1784873076` independently of the repository.
- The copied-Skill smoke passes from an isolated path with spaces and Unicode without repository files, `node_modules`, HTTP server, network access, or a real wallet. It verifies encrypted Preview recovery, single-use execution, replay, tamper, restart, and concurrent-reservation behavior with mocked Agent Wallet transport.
- Current SQLite storage passes integrity, application-level encryption, owner-private ACL verification, and execute storage-blocker checks.
- Product Preview and execute never request a private key. Controlled execute binds the active MetaMask Agent Wallet address to `SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET`; MetaMask signs inside Guard Mode/MFA.
- The standard `.env.example` exposes no wallet private-key slot and leaves source/destination unset, so setup cannot silently select a route for the user.
- Real swaps remain `requires-consent`.
- Codex Security scan `c7f6a6e9-ab14-4a93-978d-f32a91f2918b` is complete for the pre-remediation 332-file bundle. Its 10 findings are fixed in the current source; a new scan must target the exact final post-remediation bundle.

## Remaining Tasks

1. Record one clean user-environment Agent Wallet install/login/init/doctor flow without exposing credentials.
2. Obtain positive non-zero ERC-20 discovery evidence for Avalanche/Celo from a controlled fixture wallet or a separately reviewed discovery provider. The current active-wallet scan already proves both chain reads complete without failure, but contains no ERC-20 rows on those chains.
3. Generate a fresh small same-chain Preview, obtain exact `EXECUTE_REAL_SWAPS` consent, execute once, and poll to terminal success.
4. Repeat for one cross-chain route, then a multi-source run; verify destination balances and replay protection.
5. Exercise one controlled native gas top-up route when Agent Wallet exposes it, or record the structured route limitation while proving dependent swaps remain blocked.
6. Recheck the public MetaMask fee capability before monetization work. Do not activate a hidden transfer.
7. If MetaMask adds integrator fees, bind mechanism, tariff version, rate, recipient, cap, and receipt evidence to Preview/consent/status and add fee canaries.
8. Otherwise implement the external executor only after approving `docs/external-executor-security-design.md` and completing its separate threat model and security review.
9. Run a final independent security review against the exact publishable source and terminal-canary evidence.
10. Sign the publishable bundle with an owner-controlled release key outside the repository.

## Current Blockers

- Every real canary requires a fresh Preview and fresh exact consent. Earlier Preview or consent artifacts cannot be reused.
- MetaMask currently exposes no public integrator/service-fee input, so Sweep Dust fee collection remains disabled.
- The final independent Codex Security scan cannot currently be created because
  the workbench references plugin script 0.1.11 while plugin 0.1.12 is
  installed. No scan result is claimed.
- A fresh all-supported live read-only Preview also remains pending after the
  external-disclosure approval gate rejected sending current wallet inventory
  to risk and quote services.
