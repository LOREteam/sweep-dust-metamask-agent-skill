# Sweep Dust Workflow

Use this workflow for a dust sweep request through the bundled local runtime.

The current packaged workflow is `quote-only`: it ends after a reviewed read-only Preview or refinement. It does not request consent, forward a password, wait for MFA, or submit a swap.

## Preview

1. Product inventory comes from MetaMask Agent Wallet; do not configure or use a remote portfolio-discovery URL. Ask once per local session only before token addresses are sent to optional external metadata, liquidity, or security risk providers. After approval, send the user's short request to Preview as `--intent "<request>" --allow-external-token-risk-lookup`; without approval use explicit `--risk-mode safe-only`. This permission can enrich risk evidence but cannot add inventory. The runtime deterministically expands source scope, sweep mode, and destination only when one explicit destination chain is present. If the user asks to keep funds on each network, use `per-chain-native` with no destination. If the user asks to collect into one network, use `single-destination` and require that explicit destination. Ask only when the mode, required route, or external-risk-lookup permission is ambiguous.
2. In the ordinary flow, offer only token threshold, maximum slippage, and maximum fee per operation. The per-token threshold defaults to `100` USD and cannot exceed the shared `1000` USD hard cap. Maximum slippage defaults to `0.5%`, with no higher retry unless the user explicitly selects a higher maximum. The runtime then starts at `min(0.5%, maximum)` and retries at most once at that selected maximum. It also supplies native reserve defaults; expose a different first-attempt slippage only in Advanced/Operator surfaces. Do not ask for or show a separate aggregate total cap.
3. Run `node <skill-directory>/scripts/sweep-dust.mjs inventory ...`. This lists balances but deliberately requests no quotes and cannot be executed.
4. Show the compact `summary`, especially `summary.operationCount`, `summary.executionGroupCount`, `summary.expectedResult`, and `summary.recommendedAction`, with asset rows grouped by chain. Treat route-ready counts only as quote-planning evidence, not current execution authority. Each row uses its opaque `selectionId`; a symbol is display-only and may be duplicated across contracts. Inventory selection displays at most 50 rows and stays below 32 KB; after refine, advanced Preview includes all selected/blocked rows through the 512-row cap and stays below 400 KB.
5. If present, show redacted `inventoryParity` as aggregate coverage only. Include `inventoryCoverageExplanation`, `blockedReasonGroups`, `blockedDiagnosticDetails`, and `blockedReasonExplanations` so the user can distinguish aggregate inventory coverage delta, raw-balance blockers such as `readOnlyRawBalanceUnavailable`, and route or destination quote coverage blockers without token-level data. Treat an incomplete source network as unknown, not empty: it blocks execution until a fresh Preview has complete ERC-20 coverage.
6. Do not show or infer token addresses, symbols, wallet addresses, raw reasons, quote ids, polling ids, transaction hashes, calldata, approvals, provider payloads, or wallet secrets from inventory parity.

## Refine Selection

1. Keep every asset below the requested threshold selected by default, unless the user removed it from the inventory list.
2. To keep every retained asset, call bundled `refine` with no include/exclude flag. To remove visible rows, pass only those opaque ids with `--exclude-selection-ids`; hidden rows beyond the first 50 remain selected. Use `--include-selection-ids` only for an explicit include-only selection. When there is exactly one active local Preview session, omit the Preview handle; use `--preview-intent-token` only from retained transport state to disambiguate multiple sessions. Never pass a symbol or token address from the conversation.
3. `refine` creates the fresh quoted read-only Preview. Show its fresh summary, `summary.recommendedAction`, and asset groups. Do not describe it as executable or submission-ready. Do not show or ask the user to copy Preview or registry hashes; the runtime retains them for internal binding.
4. Excluded assets are filtered before quote planning, so the runtime does not request quotes for them. If selection changes later, the quoted Preview and consent become stale.

## Current Stop Boundary

1. Stop after showing the reviewed quoted Preview and blocked items.
2. Do not ask for consent, a password, an unlock action, Guard Mode approval, or MFA.
3. If `consent` or `execute` is requested, return the bounded `agent_wallet_execution_authority` blocker. The blocker occurs before local Preview/consent consumption, password or unlock access, Agent Wallet process spawn, or transaction submission.
4. If any quote expires, discard its submission eligibility and create a fresh Preview. Prior approval or consent never carries over.

## Future Authority-Enabled Flow

This section is explicitly future behavior, not a current package capability. After independently verified execution authority is installed and reverified at the final pre-spawn boundary, the user must review a fresh Preview and provide separate, fresh, exact consent for it. Any quote expiry, changed selection or setting, changed registry/runtime, or lost/expired proof requires another fresh Preview and another fresh consent. Execution remains sequential and non-atomic; pending, broadcasting, queued, and approval-waiting states are not completion.

## Prohibitions

- Do not call `mm swap`, `mm execute`, or any Agent Wallet execute command directly from the Skill agent.
- Use only bundled `preflight`, `inventory`, `preview`, and `refine` for the current product flow. `status` is read-only recovery inspection; `consent` and `execute` are unavailable without separately verified execution authority.
- Never ask for consent or invoke `execute` in the current quote-only package.
- Submit no raw calldata.
- Submit no raw transaction objects, router payloads, approvals, provider requests, or external execution fallback.
- Expose no quote ids, polling ids, transaction hashes, raw Agent Wallet output, provider payloads, or wallet secrets in user-facing workflow output.
