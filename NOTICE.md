# jlbento — modification notice

This repository, **jlbento** ([johnloucaides/bento](https://github.com/johnloucaides/bento)),
is a modified fork of bento ([nyblnet/bento](https://github.com/nyblnet/bento)).
It is maintained by **John Loucaides** (GitHub `johnloucaides`). It is not the
upstream project and is not endorsed by the bento authors.

## Licensing

- The original bento code is © 2026 The Bento authors under the MIT License.
  That copyright and permission notice is kept unchanged in [`LICENSE`](LICENSE).
- jlbento's modifications are © 2026 John Loucaides and are released under
  the same MIT License.
- [`server/directory/`](server/directory/) is AGPL-3.0-only under its own
  [`LICENSE`](server/directory/LICENSE). jlbento has **not** modified it. If
  a later jlbento change does, the changed files will carry dated
  modification notices (AGPL-3.0 §5(a)), and anyone who runs a modified copy
  as a network service owes its users the Corresponding Source (§13).
- jlbento adds no third-party components. Third-party attributions are in
  [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md), and the font licence is
  in [`LICENSES/OFL-1.1.txt`](LICENSES/OFL-1.1.txt).

## What was modified, and when

The changes were made from 2026-12-06 onward. jlbento last merged upstream
`main` at `2fffc69` (2026-12-14). `git diff 2fffc69 HEAD` shows every
change relative to upstream, and `git log --author=Loucaides` lists the
commits. The changed areas are:

- **kernel** (`kernel/src/`): incremental crash-recovery journal and
  asset-delta planner (`autosave-delta.ts`, `autosave-journal.ts`), recovery
  chunks, envelopes, transfer and streamed restoration (`recovery-*.ts`),
  bounded document body parts for saving (`save-body-parts.ts`), and changes
  to `autosave.ts`, `docstore.ts`, `save.ts`, `sync/crdt.ts` and
  `sync/session.ts`.
- **bento/slides** (`slides/src/`): thumbnail invalidation
  (`editor/thumbchanges.ts`), and changes to `autosave.ts`, `editor/editor.ts`,
  `render.ts`, `save.ts`, `store.ts` and `undodelta.ts` (an incremental undo
  index and a byte budget for the undo history). (jlbento's snapshot undo history, `history.ts`,
  was retired for upstream's per-value undo when slides 1.3.2 was merged.)
- **browser extension** (`home/webext/src/`): recovery storage, relay and
  save-as changes in `background.js`, `relay.js`, `saveas.js` and `store.js`.
- **checks and tooling**: new benchmark and qualification rigs under
  `scripts/` and `scripts/lib/`, plus their steps in
  `.github/actions/validate-kernel/`, `.github/actions/validate-slides/` and
  `.github/checks/ci-slides.yml`.
- **docs**: [`docs/incremental-recovery.md`](docs/incremental-recovery.md),
  [`docs/save-body-parts.md`](docs/save-body-parts.md),
  [`docs/slides-undo-performance.md`](docs/slides-undo-performance.md), and
  the jlbento notes in `README.md`, `LICENSE`, `THIRD_PARTY_NOTICES.md`,
  `SECURITY.md`, `CONTRIBUTING.md`, `AGENTS.md`, `CLAUDE.md`,
  `docs/README.md` and `.github/ISSUE_TEMPLATE/config.yml`.
- **shell notice**: the `NOTICE` comment in `slides/index.html`, which every
  built bento/slides shell and saved document carries, names jlbento and
  corrects the third-party attributions (NAVER Corp., keycode, Space Mono).

Files that jlbento added carry the repository's usual
`SPDX-License-Identifier: MIT` header. Their "The Bento authors" copyright
line, where present, is the project's collective line; this notice records
that John Loucaides wrote them.

## Upstream services

jlbento keeps upstream's update channel, release signing key, collaboration
relay, language-pack channel and in-app links. A build from this repository
therefore offers **upstream** updates, and accepting one replaces jlbento's
changes. See "Builds from jlbento talk to upstream" in [`README.md`](README.md).
