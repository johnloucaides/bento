<p align="center">
  <a href="https://github.com/nyblnet/bento" title="upstream bento (nyblnet/bento), which jlbento is based on">
    <img src="docs/assets/bento-logo.svg" alt="bento logo (upstream project)" width="96" height="96">
  </a>
</p>

# [jlbento — the office suite that fits in a file](https://github.com/johnloucaides/bento)

**jlbento is based on [bento](https://github.com/nyblnet/bento) by The Bento
authors** ([nyblnet/bento](https://github.com/nyblnet/bento),
[bento.page](https://bento.page/)). All credit for the original design and
code goes to them; jlbento would not exist without their work.

> **jlbento is a modified fork, not upstream bento.**
> [johnloucaides/bento](https://github.com/johnloucaides/bento) is modified and
> maintained by **John Loucaides** (GitHub `johnloucaides`) from December 2026
> onward. It is not the upstream project, is not an official bento release,
> and is not endorsed by the bento authors. Most of this README is
> upstream's text; its links to bento.page and `nyblnet/bento` go to
> **upstream** builds and channels, which do not contain jlbento's changes.
> See [About jlbento](#about-jlbento-modifications-by-john-loucaides) and
> [NOTICE.md](NOTICE.md).

**This PowerPoint alternative is a single HTML file.** A Bento deck carries
its own viewer, presenter, and editor inside the document — open it in any
browser, edit it, present it, send it. The person you send it to needs
nothing: the file *is* the software.

**Try it in 10 seconds:** open [bento.page/slides](https://bento.page/slides)
— that's the entire app, running on a starter deck that doubles as the
feature tour. Or grab a designed template from the
[gallery](https://bento.page/) and make it yours.

**Download the app:** grab the single `Bento_Slides.bento.html` from the
upstream [GitHub Releases](https://github.com/nyblnet/bento/releases) page or straight
from [bento.page](https://bento.page/releases/slides/Bento_Slides.bento.html)
(~560 KB, no account, no installer). Open it in any modern browser and it *is*
the editor. Save, and it rewrites itself with your deck inside.

*(jlbento: those are upstream builds. jlbento publishes no releases of its own;
to run jlbento's changes, build from this repository's source.)*

## Why this exists

Office documents used to be things you *had*. Now they're things you rent —
locked in someone's cloud, behind someone's login, readable only while a
company keeps its servers on. Bento takes the other path:

- **One file, forever.** Deck, fonts, images, charts, animations, and the
  full editor travel together. A copy from 2026 will open in 2036.
- **View-source honest.** Your data sits in a plain, readable JSON block at
  the top of the file. No binary formats, no lock-in, no archaeology.
- **It saves itself.** The file rewrites its own data block on save (File
  System Access API, with a download fallback). No app to install, ever.
- **Local-first, provably.** Flip on Offline mode and nothing leaves your
  machine — updates and collaboration are hard-blocked, and the app says so.

## What's inside

| Feature | Description |
|---|---|
| **Morph presenting** | Elements that share an id animate between slides — position, size, color, even gradients. Duplicate a slide, rearrange, and the motion designs itself. |
| **Live collaboration** | E2EE (AES-GCM) with keys that live in your file, never on a server. The file itself is the invitation: anyone who opens a copy joins. Offline edits merge back precisely — our own CRDT, character-level text merging included. |
| **A blind relay** | The optional sync relay ([`server/sync-worker/`](server/sync-worker/)) stores ciphertext and learns nothing. Read the source; it's about one file. You can [run it on your own computer](docs/local-sync.md), with no internet. |
| **Charts, built in** | Bar / line / pie / scatter drawn by our own dependency-free engine, live during presentations: tooltips, zoom, and data that morphs when a bar chart becomes a pie. |
| **Designed for AI** | The document is plain JSON in the file, so agents edit `.bento.html` files in place and chatbots round-trip the JSON (`window.bento.loadDoc`). See [docs/agents.md](docs/agents.md). |
| **Signed self-updates** | Releases are ECDSA-signed and offered in-app. Updating writes a *new* file — the old one stays as your rollback. No server ever touches your documents. |
| **Everything else** | Speaker view, comments, layouts, hidden interactive states, hover reveals, motion paths, PDF export, page sizes, 8 UI languages — in a ~560 KB shell. |

## Optional Linux in Bento build

A separate [Linux in Bento build profile](linux-bento/README.md) imports the existing client-side Linux lab implementation for qualification against this fork. It is not part of the standard release; see the build instructions and limitations before distributing artifacts.

## Use it with AI

Because the document is plain JSON living in one plaintext block near the top
of the file, any assistant that can read and write a file can edit your deck —
no plugin, no API. Two ways in:

- **File harnesses** edit the `#bento-doc` JSON in place:
  [Claude Code](https://claude.com/claude-code), Cursor, Aider, or any agent
  with filesystem access. Claude Code users get a packaged `bento-slides`
  skill (installable from upstream's plugin marketplace: `/plugin marketplace
  add nyblnet/bento`) that even downloads the latest Bento app by itself.
  (jlbento: the marketplace and the skill are upstream's, and the skill
  downloads the upstream app from bento.page, not jlbento.)
- **Chat round-trip** for any chatbot: copy the document JSON out (*Save →
  Copy document JSON*), let the assistant rewrite it, paste it back.

**It works fully offline with local open-weight models** — point
[Ollama](https://ollama.com), llama.cpp, or LM Studio at the deck and nothing
leaves your machine. The agent guide is a single page you can drop into any
model's context: [bento.page/agents.md](https://bento.page/agents.md) (also in
this repo at [docs/agents.md](docs/agents.md)).

## Architecture in one paragraph

`slides/src/model.ts` defines the JSON document model; one renderer
(`render.ts`) draws it for the editor canvas, thumbnails, and present mode
(Reveal.js drives navigation; morphs are computed from the model, not the
DOM). Animation is an in-house engine (`anim.ts`), charts are in-house
(`charts.ts`), collaboration is an in-house CRDT (`sync/crdt.ts` — pure
data, fuzz-tested by `scripts/test-sync.ts` across hundreds of thousands of
convergence checks). The shell compresses to ~560 KB with the document block
left as plaintext so old files and outside tools can always splice it. The
deep dive: [docs/architecture.md](docs/architecture.md).

## Security model, honestly

- Collab keys are minted client-side at document creation and live only in
  the file. Possession of the file = membership; "Rotate keys" = revocation.
- The relay sees: ciphertext, connection timing, and a hash of the room key.
  It cannot read content, names, or structure.
- Presence names are claims, not proofs — fine within a shared-key room;
  enterprise identity would need signed frames (designed, not built).
- Update checks fetch a static manifest and send nothing about you or your
  document. Signature + hash + version monotonicity are verified in-app.
- Known trade-offs: undo during live collab is snapshot-based and can revert
  a collaborator's concurrent edit to the same property; editing is
  desktop-first (phones view and present well).

## Build from source

Use the Node.js version pinned in [`.nvmrc`](.nvmrc) and npm. The app is a
single-page build with no backend to stand up.

```bash
cd slides
npm install
npm run dev            # dev server (http://localhost:5173)
npm run build:single   # → dist-single/Bento_Slides.bento.html (the product)
```

From the repository root, `node scripts/test-sync.ts` runs the CRDT convergence
rig. If you are still in `slides/`, use `node ../scripts/test-sync.ts` instead.
Releases are cut locally so the signing key never leaves the maintainer's
machine — see
[docs/RELEASING.md](docs/RELEASING.md).

## Where to read more

- [CLAUDE.md](CLAUDE.md) — the deep architecture + development guide (also what
  AI agents read to work in this repo).
- [docs/architecture.md](docs/architecture.md) — how a `.bento.html` file is
  built, the on-disk format, and the runtime layout.
- [docs/format.md](docs/format.md) — the normative `bento/slides` document-model
  spec (every element type, slide/state/layout shape, and collab fields).
- [docs/collab-design.md](docs/collab-design.md) — the CRDT, E2EE relay, and
  signed-write RBAC design + threat model.
- [docs/agents.md](docs/agents.md) — the document format, for AI agents.
- [CHANGELOG.md](CHANGELOG.md) — the version history.
- **Layout:** `slides/` is the app (source in `slides/src/`);
  `server/sync-worker/` is the blind relay; `docs/` and `scripts/` are the
  guides and build tooling.

Contributions welcome — start with [CONTRIBUTING.md](CONTRIBUTING.md). Found a
security issue? See [SECURITY.md](SECURITY.md).

## Community

These are upstream bento's channels. Report problems in code jlbento changed
at [johnloucaides/bento issues](https://github.com/johnloucaides/bento/issues)
(the fork has no Discussions).

- **Questions and help** — [Discussions →
  Q&A](https://github.com/nyblnet/bento/discussions/categories/q-a)
- **Ideas and feature requests** — [Discussions →
  Ideas](https://github.com/nyblnet/bento/discussions/categories/ideas)
- **Built something with Bento?** — [Show and
  tell](https://github.com/nyblnet/bento/discussions/categories/show-and-tell)
- **Bugs** — [open an issue](https://github.com/nyblnet/bento/issues).
  Security issues go through [SECURITY.md](SECURITY.md) instead, never a
  public issue.

Planning a substantial contribution? Check the pinned **What's in flight**
issue and the open PRs first, and say what you're planning before you build it
— see [CONTRIBUTING.md](CONTRIBUTING.md).

## Roadmap

**bento/slides** is the first app — a PowerPoint alternative, shipping now.
**bento/spaces** (notes), **bento/dash** (sheets & tables) and **bento/vault**
follow, each as its own self-contained `.bento.html` distributable. The
current release lives on [bento.page](https://bento.page) and reaches every
existing file through the signed update channel.

## About jlbento (modifications by John Loucaides)

jlbento is [johnloucaides/bento](https://github.com/johnloucaides/bento), a
fork of upstream [nyblnet/bento](https://github.com/nyblnet/bento) modified by
John Loucaides since December 2026. It last merged upstream `main` at
`2fffc69` (2026-12-14, slides 1.3.2). Its changes are large-deck performance and
crash-recovery work, aimed at decks of about 1,500 slides and 141 MB:

- **Undo and editing:** bento/slides uses upstream's per-value undo
  (`slides/src/undodelta.ts`, slides 1.3.2), and invalidates only changed
  thumbnails (`slides/src/editor/thumbchanges.ts`). jlbento's earlier
  snapshot-sharing undo history was retired in favour of upstream's; jlbento
  keeps upstream's undo index incrementally, copies without re-reading media on
  undo, and bounds the undo and redo stacks by bytes (#87); see
  [docs/slides-undo-performance.md](docs/slides-undo-performance.md).
- **Saving:** bounded plaintext document body parts and streamed native and
  portable-HTML saves, so a save does not build the whole document as one
  string (`kernel/src/save-body-parts.ts`; see
  [docs/save-body-parts.md](docs/save-body-parts.md)).
- **Crash recovery and version history:** an incremental, generation-safe
  recovery journal and asset-delta planner, streamed restoration, recovery
  seal handling for encrypted saves, and metadata-only version history
  (`kernel/src/autosave-delta.ts`, `kernel/src/autosave-journal.ts`,
  `kernel/src/recovery-*.ts`, `home/webext/src/`; see
  [docs/incremental-recovery.md](docs/incremental-recovery.md)).
- **Measurement:** benchmark and qualification rigs under `scripts/` and the
  validate actions.

The full list of changed areas is in [NOTICE.md](NOTICE.md); `git log
--author=Loucaides` lists every change. PR and issue numbers in jlbento's
docs refer to johnloucaides/bento.

### Builds from jlbento talk to upstream

A build from this repository behaves like upstream bento on the network, except
for live collaboration:

- **Self-update** checks `https://bento.page/releases/<app>/manifest.json`
  (for example `slides/src/main.ts`) and trusts only upstream's release
  signing key (`PUBLIC_KEY_JWK` in `kernel/src/update.ts`). jlbento keeps
  upstream's version number (bento/slides 1.3.1), so any newer upstream
  release is offered, and accepting it rewrites the document into the
  **upstream** shell, dropping jlbento's changes. When it can write silently,
  the update keeps the previous file beside it as
  `<name>.v<version>-backup.bento.html`. To stay on a jlbento build, turn off
  automatic update checks or use Offline mode. Both are settings in your own
  browser, not in the file: anyone you send a jlbento-saved document to is
  still offered the upstream update, and accepting it replaces jlbento's code
  in their copy.
- **Collaboration** in bento/slides, dash, spaces and type uses no server until
  you choose one. A new document has none, connects to nothing, and cannot go
  live until you enter the address of a server you or someone you trust runs:
  open Share, then **Set server…**. Unencrypted `ws://` addresses are accepted
  for this computer and private networks only. The address is stored in the
  document, so a copy you send uses the same server. A document that already
  names one, such as upstream's `wss://sync.bento.page`, keeps it until someone
  changes it. Changing it does not reach copies already sent: each person must
  enter the new address or get a new copy. bento/talk still uses upstream's
  relay by default.
- **Language packs** come from bento.page (`slides/src/packs.ts`).
- **In-app links** such as "What's new" and "Ask or report a problem" open
  `github.com/nyblnet/bento`.

## License

Bento is open source under the [MIT License](LICENSE) — all software here is
MIT, © 2026 The Bento authors, except the bento/id directory service in
[`server/directory/`](server/directory/), which is
[AGPL-3.0-only](server/directory/LICENSE). Bundled runtime components (reveal.js,
Moveable, Selecto) are MIT; the embedded typefaces (Fraunces, Instrument Sans)
are OFL; gallery imagery is public-domain (see
`scripts/gallery-photos/SOURCES.md`). Each component keeps its own license.

jlbento's modifications are © 2026 John Loucaides and are released under the
same MIT License; the original copyright and permission notice in
[LICENSE](LICENSE) is kept unchanged. jlbento does not modify
`server/directory/` (still AGPL-3.0-only under its own license) and adds no
third-party components. Third-party attributions, including the gallery font
Space Mono, are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), and the
SIL Open Font License text is in [LICENSES/OFL-1.1.txt](LICENSES/OFL-1.1.txt).
