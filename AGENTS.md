Agent operating rules for this repository.

Purpose: reduce common LLM coding mistakes, keep changes safe and small, and avoid wasting tokens on broad rewrites or repeated troubleshooting.

## 1. Evidence And File Reading

- Inspect relevant files before changing code; prefer `rg` / `rg --files`.
- Do not rely on memory when the worktree can answer the question.
- Explicitly exclude generated/local-runtime directories from searches and reads. Do not inspect `.next/`, `artifacts/`, `cache/`, `typechain-types/`, `node_modules/`, `dist/`, `.release/`, `.sweep-dust/`, `.npm-cache/`, `.mm-home/`, `coverage/`, `out/`, `build/`, or `skills/sweep-dust/runtime/`, and do not inspect generated `*.log` files, unless the user explicitly asks for those artifacts.
- Use `.codexignore` as the project-level ignore list when supported; otherwise pass equivalent exclusions manually. When adding new build, cache, generated, release, or local-runtime directories, add them to `.codexignore` immediately.
- Never use `cat` or another full-file read for files larger than 50 lines. Use `rg -n` first, then read only needed ranges with `Get-Content | Select-Object -Skip/-First`, `sed -n`, or equivalent.
- For large `.json` / `.csv` artifacts, especially historical or backtest data, use a targeted summary or sampling script with the available structured parser/toolchain. Report only needed fields, counts, ranges, or examples; do not dump whole files.
- State assumptions only when they affect implementation or risk. If a safe assumption is available, proceed and mention it briefly. Ask only when guessing would be unsafe or wasteful.

## 2. Scope And Simplicity

- Touch only files required by the request; match existing style, naming, and architecture.
- Prefer the smallest complete, verifiable solution. Do not add speculative features, broad configurability, or future-proof abstractions.
- Do not refactor adjacent code unless required for the task.
- Remove imports, variables, tests, and docs made obsolete by your own change.
- Do not delete pre-existing dead code or unrelated changes; mention them instead.
- Every changed line should trace back to the user request or needed verification.
- Do not apply global linting, indentation, or formatting-only fixes.
- Limit each iteration to 2-3 tightly coupled files when practical. If a task appears to require more than 5 files, split it into smaller independent sub-tasks before proceeding.

## 3. Autonomy And Approval Boundaries

- For questions, reviews, diagnosis, or planning: inspect and report; do not edit unless the user asks for a change.
- For an explicit change, build, or fix: make scoped local edits and run non-destructive verification without pausing for confirmation.
- Require fresh explicit confirmation before external writes, destructive actions, purchases, account changes, wallet actions, or a material expansion of scope. A prior swap consent never carries over to changed Preview bindings or caps.
- Parallelize independent read-only file/status checks when it reduces latency. Keep stateful, wallet, migration, deploy, and browser actions serialized unless their concurrency is explicitly safe.

## 4. Verification

- Use tests as the main feedback loop.
- Bug fixes: write or identify a failing test when practical, then make it pass.
- New behavior: add focused success and important failure tests before or alongside implementation.
- Keep tests scoped; broaden only for shared contracts or security boundaries.
- Do not run full suites automatically for minor non-breaking changes. Run the narrowest relevant check first.
- If a check fails from an unrelated environment issue, flaky dependency, external service, or minor linter warning, pause and report instead of entering an automated troubleshooting loop.
- After 2 fix/verify cycles for the same failing check, report the current status, likely cause, and next action before a third attempt. A third attempt is allowed only when it is a concrete, safe fix supported by new evidence.
- Do not claim completion until relevant verification has run, or clearly state why it could not run.
- A passing narrow test proves only the behavior it covers. Match verification to the user-visible scope and do not rely on earlier runs after relevant code or configuration changed.

Recommended verification, from narrow to broad as risk increases:

- `npm.cmd run build`
- `npm.cmd test`
- `npm.cmd run e2e:local`
- `npm.cmd run security:audit-local`
- `npm.cmd run release:check`
- `npm.cmd run skill:package`
- `npm.cmd run skill:verify-package -- --package <package-path>`
- `npm.cmd run release:bundle`
- `npm.cmd run release:verify-bundle -- --bundle <bundle-path>`

## 5. Web3, Secrets, And Agent Wallet Safety

- Never ask the user to paste a private key, seed phrase, mnemonic, recovery phrase, or raw wallet credential into chat.
- Never print or summarize secrets from `.env*`, private keys, mnemonics, API tokens, wallet files, raw calldata, auth tokens, quote IDs, polling IDs, wallet diagnostics, or `.env` values. Only report whether required variables are present, missing, or invalid.
- Real swap execution requires a fresh reviewed Preview, fresh exact user/operator consent for that Preview's bindings, and the repository's existing execute guards. Consent never carries across expiry or route, asset, cap, fee, registry, provider, or service-fee drift.
- Do not add one-click scripts that execute real swaps.
- Call `mm swap execute` only through the bundled controlled runtime after capability probing and an explicit deterministic `ALLOW` gate. Keep Agent Wallet CLI `5.2.0` as the reviewed Skill contract unless an explicit upgrade includes compatibility tests and matching docs.
- Guard Mode is required for demo/production canaries. Any BYOK opt-out remains an explicit local-only test path and is not production evidence.
- Do not bypass MetaMask Agent Wallet execution boundaries with external provider calldata.
- The installable Skill must not package or advertise Relay, Jumper, Bungee, or similar execution adapters. The full repository may use them only for explicit operator quote-only comparison unless a separate execution design and security review are approved.
- Token execution must remain gated by the curated token registry, risk checks, and signed-registry policy when enabled.
- Do not add executable tokens casually; update registry metadata deliberately and keep security docs current.
- Preview intent, token registry hash, fee limits, slippage, source/destination chains, and user-visible execution settings must remain bound before execute.
- Treat `awaiting_mfa`, `pending`, and `broadcasted` as non-terminal states; only a confirmed terminal status may be reported as completed.
- The current MVP keeps Sweep Dust `serviceFee` disabled. Enabling monetization is a separate reviewed change requiring an explicit collection mechanism, recipient, basis points, cap, Preview/consent binding, separate user-visible fee disclosure, terminal-success-only charging, partial-failure accounting, idempotency, tests, and updated security/docs contracts.

## 6. Docs And API Contracts

- Update docs when behavior, CLI flags, env vars, HTTP request fields, API response shape, or security assumptions change.
- Update tests for API contract changes.
- Keep README and security docs factual and current; avoid marketing language in technical docs.
- Prefer concrete examples over long explanations.

## 7. Communication And Progress

- Keep chat updates short and specific: what changed, what is running, what failed, and what is next.
- Summarize command results by outcome and important failures, not full logs.
- Use file paths and function names instead of long prose.
- Do not paste large file contents, long logs, raw JSON, or repeated context unless requested.
- When reading integrated terminal output, avoid full raw buffers for verbose tasks. Prefer quiet flags, temp logs, `Select-Object -First/-Last`, `head`/`tail`, or targeted `Select-String` / `rg`.
- For long-running work, keep the concise current state in `docs/project-status.md` and append detailed verification evidence to `docs/agent-progress.md`.
- Record durable architecture or security decisions under `docs/decisions/` and keep `docs/decisions/README.md` current. Do not use an ADR as a substitute for implementation or tests.
- The project-memory surface is Markdown-only. Do not add prompt hooks, transcript capture, Obsidian, QMD, MCP servers, background indexers, or memory-specific runtime dependencies.
- In final responses, list what changed, what was verified, and any remaining risk or skipped verification.

## 8. Completion Standard

A task is complete only when:

- The requested behavior is implemented.
- Relevant tests or checks pass.
- Docs/contracts are updated when public behavior changed.
- Security-sensitive changes have explicit negative tests or documented reasoning.
- No unrelated worktree changes were reverted or overwritten.
- Any skipped verification is called out clearly.

## 9. Browser Automation & Profile Configuration Rules

When executing any browser automation tasks, web scraping, UI testing, or using the "Control Chrome with Codex" extension, you **MUST NOT** launch an ephemeral, headless, or guest browser session. You are strictly required to use the existing persistent Chrome profiles pre-configured on the host machine.

**1. Base User Data Directory:**
Resolve the persistent Chrome user-data directory from the host configuration.
On Windows the conventional location is:
`%LOCALAPPDATA%\Google\Chrome\User Data`

**2. Profile Mapping (Context-Dependent):**
Use a dedicated persistent profile selected by the operator. Never assume a
machine-specific profile name in committed scripts or documentation.

**3. Execution Guidelines:**
*   Use `launchPersistentContext` (if using Playwright) or the exact equivalent for your current automation library.
*   For profile lock detection, do not rely only on `tasklist`; some Windows environments return `Access denied`. Detect active `chrome.exe` processes with PowerShell `Get-Process chrome` plus `Get-CimInstance Win32_Process` command lines, and skip or attach to the existing browser when the selected profile is already active.
*   Example implementation pattern:
```javascript
    const chromeUserDataDir = path.join(
      process.env.LOCALAPPDATA,
      'Google',
      'Chrome',
      'User Data',
    );
    const profileDirectory = process.env.SWEEP_DUST_CHROME_PROFILE;
    if (!profileDirectory) throw new Error('A dedicated Chrome profile is required');
    const context = await chromium.launchPersistentContext(
      chromeUserDataDir,
      {
        headless: false,
        args: [`--profile-directory=${profileDirectory}`]
      }
    );
```
*   **CRITICAL:** Before attempting to launch the browser, assume that the directory might be locked if a manual Chrome window for that specific profile is already open. Handle potential lock errors gracefully.
