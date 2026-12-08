# Protected workspace client contract spike

Related: [Forge #1933](https://github.com/johnloucaides/forge/issues/1933), [Forge PR #1934](https://github.com/johnloucaides/forge/pull/1934).

This isolated, non-shipping synthetic provider explores the provider-neutral library list/search/open/inspect/close shape with two independent scoped clients and logical object graphs. It uses only in-memory fixture metadata; no real document bytes, keys, authentication, storage, encryption, sync, network or isolation. The test actor and role checks model expected broker behavior, not an actual trust boundary. Never use for protected data. Existing bento HTML, kernel, save, autosave and sync are unchanged.

Run `node protected-workspace/test-local-provider.mjs` from the root. The first author run executed the same provider and test function bodies in an isolated JavaScript runtime before committing (9 checks passed); Node on an actual checkout, full build and browser integration remain NOT RUN.

Next: implement trusted Forge catalog and opaque ciphertext persistence after formal requirement allocation, specify the broker IPC and provider adapter, connect library UI and inspector in protected mode, then qualify real KAS and confinement. Remote provider is out of scope.

## Durable revision-store spike

`revision-store.mjs` is a separate host-side SQLite prototype, not yet wired to the catalog, UI or Forge broker. It accepts only marked synthetic fixtures (a safety reminder, not an authorization boundary). Immutable revisions, parent references, atomic head changes, compare-and-swap, idempotent operation retries and SHA-256 corruption detection. The hash does not authenticate a maliciously modified database. No real ciphertext, policy, authorization, key custody or adversarial rollback protection. Node 22.16.0 `node --test protected-workspace/test-revision-store.mjs`: 7 passed, 0 failed/skipped on locally reconstructed files; their Git blob SHA-1 values exactly match the fetched committed files. SQLite API experimental warning on Node 22.16.0. Reopen and transactional fault injection tested; process kill/power loss, full checkout, browser and fleet NOT RUN. The 16 MiB fixture limit is not a proposed production limit. Next: allocate Forge IDs on an eligible checkout, reuse #1363/#1364 catalog primitives, implement authenticated broker IPC and wire real OpenTDF encryption before persistence, then connect Bento's local catalog and inspector. No remote transport.
