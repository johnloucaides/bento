# Protected workspace client

Bento's side of the Forge protected workspace. Forge owns the workspace:
the broker, authorization, keys, persistence and the authoritative history
(owner directive 2026-12-19, recorded in Forge `docs/components/bento-tdf.md`).
Bento owns the editor and is a broker client. It may display versions,
review threads and access status that Forge returns; Forge decides what can
be opened or committed.

Nothing here stores, encrypts or authorizes anything. The standalone Bento
format, boot, save, recovery and sync paths are unchanged.

## What is here

- `slides/src/protected-document.ts`: the `WorkspaceChannel` client
  controller (`open`, `commit`, `close`; conditional save, single-flight
  commit, exact retry on an uncertain receipt, dirty, conflict, denied and
  closed states). This is the integration point with the Forge broker
  (wire version 0; the Forge v1 interface renames `commit` to `save`).
- `slides/src/protected-*.ts`: the protected slides entry, editor surfaces,
  library and inspector views (metadata only, filled by Forge), and the
  channel adapters for the transports Forge may select.
- `protected-workspace/test-protected-*.cjs` and `scripts/test-protected-*.ts`:
  client tests against synthetic in-memory channels. They test client
  behaviour only, not storage, cryptography, isolation or a broker.

## What moved to Forge

The Go broker spike (`protected-workspace/opentdfbridge`), the JavaScript
revision-store and broker stand-ins, the Keycloak preview client generator,
the PQ SDK candidate, the jail and native-messaging qualification fixtures
and `qualify-fleet.sh` were removed from Bento. They are input to the Forge
workspace broker and its qualification (#1933, #2012, #2016). Their last
source is preserved on the Bento branch `pin/forge-a0` (commit `bb05282`,
the Forge A0 pin) and, with the later document-editor broker work, on
`demo/v8.8j` (commit `7dcff23`).

Do not use any of this for protected data until Forge's broker, KAS and
confinement gates pass.
