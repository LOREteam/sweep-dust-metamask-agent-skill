# Controlled Canary Checklist

This checklist defines the evidence required before Sweep Dust real-swap
readiness can be claimed. It is an operator checklist, not an automation script.
Do not run real swaps from CI, release checks, or unattended Codex work.

## Scope

Required terminal canaries:

- `per-chain-native`: execute one tightly bounded operation that leaves dust in
  the source chain native token.
- `single-destination`: execute one tightly bounded operation into an explicit
  destination chain and native token.
- Repeat-submit safety: resubmitting the same reviewed job/idempotency key must
  not create duplicate operations.

Optional later canaries, after the two required terminal canaries pass:

- multi-source plan;
- native gas top-up;
- gasless route;
- batch route.

Gasless and batch remain disabled unless the MetaMask Agent Wallet capability
probe positively proves the reviewed capability and matching docs/tests are
updated.

## Preconditions

Before each canary:

- MetaMask Agent Wallet remains the reviewed `8.0.0` CLI contract (`6.0.0`/`6.1.3` read-only compatible). This is necessary but not sufficient for submission in the repository canary runner: the local repository build remains quote-only until an independently signed complete execution bundle is trusted.
- MetaMask Agent Wallet is the only executor.
- Relay, LI.FI, Bungee, raw calldata, raw transaction requests, provider
  requests, approval payloads, and third-party router payloads are not used as
  executors.
- Sweep Dust service fee remains disabled.
- Storage hardening, signed registry verification, doctor, preflight,
  `security:audit-local`, and `release:check:structural` pass in the same source
  state. The production `release:check` is expected to remain red until both
  required canary artifacts exist.
- A fresh read-only Preview was produced after the final route, token selection,
  cap, fee, slippage, registry, destination, and provider settings were chosen.
- Read-only Preview and summary-only evidence never count as execute consent or terminal canary success; real-swap readiness still requires fresh exact consent, MFA completion when required, terminal Agent Wallet success, and post-execution read-only verification.
- Changing token or native-asset selection invalidates the previous Preview and consent; run a fresh Preview and collect fresh exact consent before any later execute attempt.
- The user/operator gave fresh exact consent for that Preview and mode.
- Operator execution caps include the reviewed per-operation fee cap and, for
  one-operation canaries, an explicit max operation count. If the fresh Preview
  contains more executable operations than the reviewed count, execution must
  fail before any Agent Wallet submission.
- MFA, if required, is completed by the user in MetaMask. Do not ask for or
  handle private keys, seed phrases, mnemonics, or recovery phrases.
- Owner signing and MFA must be completed only by the user/operator in MetaMask; unattended Codex work must skip canaries that require wallet approval.
- Use only the bundled Skill launcher for canaries, never its runtime file
  directly. When the calling UI or shell has a bounded timeout, execute with
  the Skill's non-blocking MFA option, return the safe active job state, and
  continue through Skill/UI status polling. `awaiting_mfa` remains
  non-terminal and is never a success result.

## User-Facing Consent

The ordinary user flow is:

- connect or select the intended MetaMask Agent Wallet account in MetaMask;
- run a fresh Preview from the Skill/UI;
- review only the mode, destination, selected operation count, skipped groups,
  fees, and expected result;
- approve the exact visible Preview in the Skill/UI;
- complete MFA in MetaMask if requested.

The ordinary user must not type or see wallet addresses, `.env` values, `previewHash`, `tokenRegistryHash`, quote handles, token addresses, calldata, raw diagnostics, or internal Preview/session tokens. Those bindings stay inside the local Skill/session and are verified by the execute guards.

## Mode Evidence Matrix

`per-chain-native` terminal canary evidence must show:

- one selected ERC-20 dust operation on its source chain;
- destination is the same source chain native token;
- no bridge, destination-chain default, Base default, or Ethereum default;
- terminal success plus post-execution read-only verification on the source
  chain.
- Per-chain-native canary must record terminal success plus post-execution
  read-only verification on the source chain.

`single-destination` terminal canary evidence must show:

- one selected operation into one explicit destination chain/native token;
- the destination was chosen before Preview and bound through consent;
- terminal success plus post-execution read-only verification of the expected
  destination effect;
- skipped assets remain reported only as aggregate bounded reasons.
- Single-destination canary must record terminal success plus post-execution
  read-only verification of the expected destination effect.

Repeat-submit evidence must show:

- it uses the same reviewed job/idempotency key after terminal success;
- the second submit returns the existing job or conflict response;
- no extra `executeQuote` call or additional scheduled operation occurs.

## Terminal Success Criteria

A canary is successful only when all of these are true:

- the Agent Wallet execution reaches a terminal success state for the submitted
  operation;
- `awaiting_mfa`, `approved`, `pending`, and `broadcasted` are treated as
  non-terminal;
- post-execution read-only verification shows the expected source/destination
  balance effect for the canary mode;
- `transaction_hash_observed` and `user_operation_hash_observed` are not
  terminal canary success by themselves; they still require terminal Agent
  Wallet success plus post-execution read-only verification;
- the public report exposes only aggregate counts, bounded reason codes, fees,
  mode, destination, and terminal booleans;
- Public canary reports must not expose wallet addresses, quote IDs, polling IDs, transaction hashes, token addresses, calldata, raw diagnostics, `.env` values, preview hashes, token registry hashes, or internal Preview/session tokens.

## Bounded Evidence Template

Canary evidence records must use this bounded public template instead of raw
CLI output:

- mode;
- destination label;
- source chain count;
- submitted operation count;
- fresh Preview binding verified boolean;
- active Agent Wallet binding verified boolean;
- token registry binding verified boolean;
- operation-count cap verified boolean;
- terminal success boolean;
- post-execution read-only verification boolean;
- repeat-submit duplicate-prevention boolean;
- estimated fee total and max fee per operation;
- bounded failure category and next action, when failed.

## Failure Handling

If a canary does not meet the terminal success criteria:

- do not count it as success;
- do not retry by reusing stale Preview consent;
- record the bounded failure category and next action;
- run a fresh read-only Preview before any later real execute attempt;
- skip to other non-transactional hardening if the blocker requires user
  presence, MFA, wallet re-authentication, secrets, or an unavailable external
  service.

## Production Evidence Artifacts

- A verified live run writes only a strict bounded artifact under
  `.sweep-dust/canary-evidence`; the directory is local runtime state and is
  never packaged or committed.
- The artifact contains no wallet address, token address, quote/polling id,
  transaction hash, calldata, Preview/registry hash, raw diagnostics, or secret.
- The artifact is accepted only for one source chain and one dust operation,
  Guard Mode, disabled service fee, observed MFA, terminal completion,
  post-execution read-only verification, operation-cap verification, and
  repeat-submit duplicate prevention.
- `per-chain-native` evidence must prove no bridge. `single-destination`
  evidence must prove a different explicit destination chain.
- Evidence is bound to the exact release-source digest, the reviewed Agent
  Wallet CLI version, and a seven-day freshness window. Any source change,
  schema drift, stale timestamp, extra field, or missing mode keeps production
  `release:check` red.

## Repeat-Submit Check

After a terminally successful controlled canary, verify replay safety with the
same reviewed job/idempotency key:

- run this check only after terminal success; `awaiting_mfa`, `approved`, `pending`, or `broadcasted` is not enough evidence for replay safety;
- the second submit returns the existing job or conflict response;
- no additional Agent Wallet `executeQuote` call is made;
- no new operation is scheduled, pending, broadcasted, or completed;
- public diagnostics remain redacted and aggregate-only.
