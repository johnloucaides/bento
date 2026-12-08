# Protected workspace client contract spike

Related: [Forge #1933](https://github.com/johnloucaides/forge/issues/1933), [Forge PR #1934](https://github.com/johnloucaides/forge/pull/1934).

This isolated, non-shipping synthetic provider explores the provider-neutral library list/search/open/inspect/close shape with two independent scoped clients and logical object graphs. It uses only in-memory fixture metadata; no real document bytes, keys, authentication, storage, encryption, sync, network or isolation. The test actor and role checks model expected broker behavior, not an actual trust boundary. Never use for protected data. Existing bento HTML, kernel, save, autosave and sync are unchanged.

Run `node protected-workspace/test-local-provider.mjs` from the root. The first author run executed the same provider and test function bodies in an isolated JavaScript runtime before committing (9 checks passed); Node on an actual checkout, full build and browser integration remain NOT RUN.

Next: implement trusted Forge catalog and opaque ciphertext persistence after formal requirement allocation, specify the broker IPC and provider adapter, connect library UI and inspector in protected mode, then qualify real KAS and confinement. Remote provider is out of scope.
