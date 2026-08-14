# 0005: Trusted Agent Wallet CLI Resolution

Status: Accepted

## Decision

Sweep Dust resolves `mm` only to the reviewed
`@metamask/agent-wallet` `5.2.0` package. The normal Windows path is the
standard global npm package location. A nonstandard operator installation may
use an absolute `MM_CLI_PATH`, but it must resolve to the same reviewed package
and entrypoint.

`PATH`, the current workspace, and npx caches are not CLI discovery sources.
The controlled runner invokes the reviewed package entrypoint through the
current Node runtime rather than a shell shim.

## Rationale

Accepting a same-named executable from `PATH` or a writable project/cache
directory allows command-precedence substitution before any wallet guard can
run. Exact package metadata and direct entrypoint execution remove that
ordinary local discovery path while preserving a supported global install and
an explicit operator escape hatch.

## Consequences

- Doctor reports only the reviewed standard installation or a reviewed explicit
  path as ready.
- Interactive login/init fails before spawn when no reviewed package exists.
- This does not replace package-manager integrity, host compromise protection,
  independent bundle review, or terminal canary evidence.

## Supersedes

It preserves exact reviewed version `@metamask/agent-wallet` `5.2.0` while superseding only CLI-location assumptions of 0003.
