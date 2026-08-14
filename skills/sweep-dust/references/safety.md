# Sweep Dust Safety Reference

These safety rules are mandatory for Sweep Dust.

## Hard Boundaries

- Do not call `mm swap`, `mm execute`, or any Agent Wallet execute command directly from the Skill agent.
- Use only the bundled `preflight`, `inventory`, `preview`, `refine`, `consent`, `execute`, and `status` commands; token mappings and quote handles stay encrypted inside local runtime state and the Agent Wallet boundary.
- The bundled runtime must not fall back to repository/operator commands or contain external comparison-provider adapters.
- Accept token selection only through opaque Preview-specific `selectionId` values. Symbols are display-only; token addresses remain encrypted local state.
- Do not accept raw calldata.
- Do not accept raw transaction objects.
- Do not accept router payloads.
- Do not accept approvals from the caller.
- Do not accept provider requests or execution-provider fallback.
- Do not expose or execute raw Agent Wallet output.
- Do not expose quote ids, polling ids, transaction hashes, raw provider payloads, or wallet secrets in user-facing Skill output.
- External comparison-provider adapters are not included in the installable Skill runtime or the current MVP.
- Do not show external executor choices or enable a Sweep Dust service fee in the MVP; service fee defaults must remain disabled and bound to preview/consent.
- Do not execute without a valid 10-minute Preview session, exact bounded consent, separately issued five-minute one-time `consentProof`, and opaque `previewIntentToken`. Use the deterministic Preview-derived `idempotencyKey` unless an operator supplies an explicit bounded key.
- Do not accept Preview-bound settings on execute. Execute accepts only the opaque Preview token, one-time consent proof, optional idempotency key, and optional MFA wait flag.
- Do not treat the local encrypted Preview session as custody. It contains short-lived quote capabilities, is user-only, expires after 10 minutes, and is atomically consumed before submission. An expired retained quote may be replaced only by MetaMask Agent Wallet and only when the sell amount is unchanged, the minimum output is not worse, the fee remains inside the reviewed cap, and all fresh balance/risk/route/gate checks pass.
- Require the user-local state root and Preview directory to be ordinary non-symlink directories. Never follow a redirected state root when creating the runtime key or encrypted Preview sessions.
- Use public native-balance RPC fallback only for supported networks not covered by Agent Wallet balance discovery; do not duplicate native wallet-address reads on covered networks.

## Consent And Binding

- Consent must require `EXECUTE_REAL_SWAPS`.
- Invoke the bundled `consent` command only after a separate explicit user approval. Never infer consent from Preview creation or invoke consent automatically.
- In the ordinary UI/Skill flow, the local session resolves the active Preview token internally; the user approves the displayed Preview and must not type or see Preview/session tokens.
- Store only a keyed consent-proof hash in encrypted local state. Bind the proof to one Preview, expire it within five minutes, reject reissue, and consume it with the accepted Preview submission.
- Consent must bind source chains, destination chain, caps, slippage, ordered quote strategy, native reserve, adaptive mode, execution boundary, and execution provider. `previewHash`, `tokenRegistryHash`, retained quote handles, execution-plan hash, and disabled service fee defaults remain bound privately inside the signed Preview token, encrypted local session, and reviewed guard policy; do not expose them as ordinary user-entered fields.
- Pass an explicit non-empty quote strategy only after the exact reviewed Agent Wallet CLI `5.2.0` machine-readable capability probe confirms `--strategy`. An unsupported or changed strategy must stop before quote or execute.
- The internal signed Preview token must privately bind the complete retained execution plan, including raw amounts, exact quote handles, route, expiry, and quote slippage. Public Skill output must expose only the opaque local session token, not the signed payload or private plan hash.
- If any bound field changes, the prior approval is stale consent and execution must stop until a new preview and fresh consent exist.
- Treat `sweep_reasoning_gate` `BLOCK` and `UNCERTAIN` as terminal for the current attempt; only `ALLOW` may submit to MetaMask Agent Wallet, and only bounded verdict metadata may enter audit output.
- Execute only through the MetaMask Agent Wallet boundary.

## Token Risk

- Native production risk lookups use only the exact compiled official provider origins; custom/lookalike origins require an injected test transport and receive no production bearer.
- GoPlus hard-danger verdicts are authoritative and fail-closed. Tokens with proxy, owner-control/mint, mutable supply/fee/trading/blacklist controls, tax above policy, honeypot/cannot-sell, blacklist, paused/frozen, sanctions, or unsafe safety-feed/simulation verdicts must not become executable.
- Only benign unavailable, omitted, or incomplete provider, liquidity, or security coverage may remain warning-tier in adaptive Preview and reach MetaMask quote/simulation; it still cannot bypass quote, route, fee, slippage, approval, or execute gates.
- Bounded local reviewed evidence or the built-in official Honeypot.is origin can supplement an omitted official-provider result. Arbitrary remote safety feeds are not a production trust source.
- Missing raw balance or missing decimals must block execution until resolved by read-only evidence.
- Refresh selected token raw balances, current USD cap values, dynamic safety/adaptive risk evidence, and native balances funding gas top-ups or native bridges before submission. Native routes must still cover the reviewed sell amount, fee, and reserve; any drift must make zero calls to `executeQuote`.
- Native-paid Agent Wallet routes require complete USD fee coverage: price the quoted native network fee from current source-chain native balance valuation, bind it into Preview, and refresh it against the reviewed per-operation fee cap before every submission. Missing price evidence blocks execution.
- Require strictly positive net USD for every token swap/bridge and native bridge even when the configured minimum net value is `0`. Recheck current token USD and repriced native fees before submission; net-benefit drift must make zero calls to `executeQuote`.
- Displayed human amount plus decimals is not confirmed raw balance for unknown tokens; require `amountRaw` or read-only `balanceOf(account)` before any executable route.
- Missing liquidity evidence must be surfaced as a warning and can execute only if MetaMask quote/simulation, route binding, fee/slippage, and minimum-received checks pass.

## Execution

- Preserve native gas reserve on each source chain.
- Use small caps for MVP or demo execution.
- Execute chain by chain, not as a monolithic all-chain sweep.
- Re-read the active Agent Wallet address immediately before every quote submission and stop before `executeQuote` if it is unavailable or differs from the Preview-bound account.
- Failure on one source chain may be recorded and the next source chain may continue.
- Every execute attempt must remain inside MetaMask Agent Wallet.
