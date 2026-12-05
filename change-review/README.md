# Change Tracking and Review

A portable, offline document revision and review feature for Bento Slides. Compare independently edited copies, accept or reject individual changes, and restore earlier versions without a Git server.

## Existing implementation brought into this fork

- Content-addressed commits and snapshots; branch creation, checkout, history and restore.
- Structured three-way comparison of native slide, layout and element fields; individual accept/reject and explicit conflict resolution; validation before updating the target.
- Static side-by-side slide previews in script-disabled sandboxed frames; exact structured changes remain authoritative.
- Export a branch as a portable proposal and import it into a matching-root workspace without modifying the active target.
- Explicit history JSON import/export and a portable HTML download with embedded history; normal saves omit history.
- Dirty-state and stale-head guards, integrity checks, bounded archive size and atomic import/merge.
- Isolated editor mode without live collaboration, ordinary recovery or automatic history. Shared writable decks require explicit detachment; reader copies are refused.

History and proposals are **plaintext and unsigned**, can reveal deleted material, and do not authenticate authorship. Import/export is blocked for sealed/encrypted decks. Automatic order reconciliation, branch-aware live collaboration, encryption-aware history and remote Git sync are not implemented. Visual comparisons are approximate for some content. This is not character-level Word-style track changes; decisions operate on the structured Bento document.

## Build and use

Use Node 22+, npm, git, and a disposable checkout of the exact fork revision `aa5b6405a9c4e61964825abd2071f6aa3c35e2f1` on Linux. From the root of this PR:

```sh
git clone https://github.com/johnloucaides/bento.git /tmp/bento-review-source
git -C /tmp/bento-review-source checkout --detach aa5b6405a9c4e61964825abd2071f6aa3c35e2f1
(cd /tmp/bento-review-source/slides && npm ci --no-audit --no-fund)
bash change-review/hardening/build-review-shell.sh /tmp/bento-review-source /tmp/bento-review-shell
node --test change-review/version-control/*.test.mjs
```

Open the generated `/tmp/bento-review-shell/Bento_Slides.bento.html`. Save a clean document, then click Version control (reload) or append `#version-control`. Initialize main, create a branch, edit, commit, checkout main, review the branch, and accept or reject changes. Save HTML with history explicitly if you need the revisions to travel with the file. The candidate shell deliberately locks the upstream offline mode; normal stock Bento builds and releases are unaffected.

## Qualification and scope

Imported from [original PR #4](https://github.com/johnloucaides/slidev-editor/pull/4), exact source `5b9b2e6610413e094989e5300c07e907766f03e8`. The prior ordinary editor unit and real browser qualification passed on the old source pin; the newer fork has not yet been built or browser-tested with this import. All 18 editor patch anchors, three session-stamp occurrences, and five network-hardening anchors matched the new base exactly. The dedicated branch-scoped job in the fork's single CI workflow builds the actual standalone HTML, runs the imported unit tests and both version-review and ordinary browser suites, and preserves evidence. It does not deploy anything. Browser request interception is not independent OS-level network isolation.

The opt-in build and fixtures are isolated under `change-review/`. No Linux runtime, guest cache, document-page feature, QEMU, Sigma, Biz or Render changes are included. Combined Linux/review compatibility must be qualified separately after the two independent PRs are ready. This is a source-import candidate, not a new qualified release.
