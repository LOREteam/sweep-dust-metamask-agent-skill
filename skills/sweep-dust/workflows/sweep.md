# Sweep Dust Workflow

Use this workflow for a dust sweep request through the bundled local runtime (`guard-mode-consent-bound`), following the 4-stage `skill.flow`: `inventory_scan` -> `preview` -> `bounded_consent` -> `chain_by_chain_execution`.

Supported execution postures: **Guard Mode (`server-wallet` + `guard`)** and **Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`)**. Unencrypted BYOK and `beast` mode remain strictly blocked. Every execution requires a reviewed, non-expired Preview and separate, fresh exact consent.

## 1. Preflight & Zero-Config Bootstrap

Run bundled preflight first (cross-shell single-line):

```bash
node <skill-directory>/scripts/sweep-dust.mjs preflight
```

On first run, the runtime auto-initializes a 32-byte hex `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY` into owned non-symlink `<state-root>/runtime.env` (`0600`) and safely adopts eligible legacy state directories. Inspect `walletMode`, `passwordRequiredForExecute`, and `executeReady`. Stop if Agent Wallet is unauthenticated, unencrypted BYOK, or `beast` mode.

## 2. Preview & Smart 1-Question Clarification

1. Product inventory comes from MetaMask Agent Wallet (bounded concurrency `4`). Never configure a remote portfolio-discovery URL. For unknown ERC-20 dust, ask once per session before sending token addresses to external risk providers and pass `--allow-external-token-risk-lookup` with `--intent "<request>"` (or pass `--risk-mode safe-only` if declined).
2. Translate the user's request (up to 500 chars across 12+ languages) into `--intent "<request>"`. If the mode or destination is ambiguous (e.g. `ambiguous_any_destination`), ask **one** short clarification question in the user's language while preserving already-extracted parameters (such as `--max-dust-usd 10`).
3. Profitability-first default: `--allow-uneconomic-swaps` defaults to `false` (strictly positive net USD). Pass `--allow-uneconomic-swaps true` only when the user explicitly chooses cleanup over net profit.
4. For `single-destination`, accept native destinations (`--destination-symbol`) or curated ERC-20 destination tokens (`--destination-token <symbol-or-address>`). `per-chain-native` omits destination flags.
5. In the ordinary flow, offer per-token threshold (default `100` USD, cap `1000`), maximum fee per operation, total fee cap (`--max-total-fees-usd`, default `10`, cap `100`), and maximum slippage (starts at `0.5%`, auto-ladders up to `5%` by default when omitted, cap `10%`).
6. Run `node <skill-directory>/scripts/sweep-dust.mjs inventory ...` when interactive row selection is needed before quoting. Show `summary` (`operationCount`, `executionGroupCount`, `expectedResult`, `recommendedAction`) and chain-grouped rows using opaque `selectionId`s. Inventory selection displays up to 50 rows (<32 KB); quoted `preview`/`refine` returns all selected and blocked rows through the 512-row `assets` cap (<400 KB).
7. If present, show redacted `inventoryParity` as aggregate coverage only (`inventoryCoverageExplanation`, `blockedReasonGroups`, `blockedDiagnosticDetails`, `blockedReasonExplanations`, `readOnlyRawBalanceUnavailable`). Treat an incomplete source network as unknown, not empty.

## 3. Refine Selection

1. Keep every eligible asset below the threshold selected by default unless the user excluded it.
2. Call `node <skill-directory>/scripts/sweep-dust.mjs refine` with `--exclude-selection-ids` or `--include-selection-ids` (and `--max-total-fees-usd` / `--progress-jsonl` when needed). Omit `--preview-intent-token` when one active session exists; use it only from retained transport state to disambiguate multiple sessions. Never pass symbols or token addresses as selection ids.
3. Show the fresh quoted Preview summary, fees, expected/minimum receive amounts, and blockers. Do not expose `previewHash`, `tokenRegistryHash`, or `previewIntentToken`.

## 4. Explicit Consent & Chain-by-Chain Execute

1. Present the exact reviewed Preview and wait for explicit user approval. Never infer approval from the Preview request itself.
2. After explicit user approval, issue the one-time 5-minute `consentProof`:

```bash
node <skill-directory>/scripts/sweep-dust.mjs consent --confirm EXECUTE_REAL_SWAPS
```

3. Submit execution with that `consentProof`:

```bash
node <skill-directory>/scripts/sweep-dust.mjs execute --consent-proof <proof>
```

4. **Password handling (Encrypted Local BYOK only):** Never ask the user to paste a password, mnemonic, or private key in chat, and never write `MM_PASSWORD` to `runtime.env` or disk. In an interactive terminal, `execute` prompts securely on `stderr` for the local BYOK unlock password before consuming `consentProof`. In non-TTY contexts without volatile `MM_PASSWORD`, `execute` fails closed cleanly without consuming `consentProof` so the user can run `execute` directly in their terminal.
5. **Sequential & partial completion:** Execution runs sequentially per source group and is non-atomic. `awaiting_mfa`, `pending`, `broadcasted`, and `approved` are non-terminal; poll with `node <skill-directory>/scripts/sweep-dust.mjs status --sweep-id <id>`. Any uncompleted Stage-2 target conversion stops as `partially_completed` (`stage2_target_conversion_requires_fresh_preview`) and never silently re-quotes.
6. If any quote expires or any bound parameter changes, discard the old Preview and run a fresh Preview plus fresh exact consent. Prior approval or consent never carries over.

## Prohibitions

- Do not call `mm swap`, `mm execute`, or any Agent Wallet execute command directly from the Skill agent.
- Use only the 8 bundled public commands (`preflight`, `--preflight`, `inventory`, `preview`, `refine`, `consent`, `execute`, `status`).
- Submit no raw calldata, raw transaction objects, router payloads, approvals, provider requests, or external execution fallback.
- Expose no quote ids, polling ids, transaction hashes, wallet/token addresses, raw Agent Wallet output, provider payloads, or wallet secrets in user-facing output.
