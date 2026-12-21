# jlbento workspace

One file that holds slides decks, dash workbooks and draw drawings alongside
ordinary spaces pages, and opens each in its own app.

It is bento/spaces with the single-file builds of slides, dash and draw
bundled inside it (`spaces/src/workspace.ts`). Plain bento/spaces is unchanged
and carries none of them.

## Using it

- **＋ ▾ in the page list → Other apps**: *New deck*, *New workbook*,
  *New drawing* make a page holding a blank document of that kind, titled like
  the page.
- **Import a Bento file…** takes a `.bento.html` deck, workbook or drawing and
  keeps its document as a page.
- Opening such a page runs that app on its document. Save inside the app as
  usual (⌘S, or its autosave): the document is written into the workspace,
  and the workspace shows it unsaved until you save the workspace.
- **Save as standalone file** (top right of an app page) downloads the
  document as its own `.bento.html`, which opens in that app on its own.

Switching pages keeps each opened app running, so nothing unsaved in it is
lost by looking at another page. Closing the workspace closes them.

## How it works

- A page's document is `Page.app = { format, block }`: `format` is
  `bento/slides`, `bento/dash` or `bento/draw`, and `block` is the document
  block (`#bento-doc`'s body) exactly as the app wrote it. The shell is never
  stored: it comes from the workspace build, so updating the workspace updates
  every app in it.
- Opening a page splices `block` into a clean copy of the app's shell and runs
  it in a frame sandboxed without same-origin, so the app cannot reach the
  workspace's window, storage or file.
- The app saves through `home/bridge.js`, the same host bridge the native
  hosts use, with the workspace as its transport (begin, read, write). No app
  needed changing.
- The bundled shells have every `<` and `"` replaced by private-use
  characters in the build (`spaces/vite.config.ts`) and restored at runtime,
  so the workspace file has exactly one `id="bento-doc"` (PLATFORM §2) and
  compresses like any shell.

## Building

```bash
npm run build:workspace --prefix spaces
```

That builds the slides, dash and draw single files first, then
`spaces/dist-workspace/Bento_Workspace.bento.html`. Its app id is
`bento-workspace` and it updates from its own channel
(`https://jlbento-workspace.onrender.com/releases/workspace/`), never from
spaces': a spaces release would replace the workspace with an app that has
none of the others inside it.

`npm run build:workspace-shell --prefix spaces` rebuilds only the workspace
from the app files already built, and `npm run build:workspace-site --prefix
spaces` is the site's build: the workspace, also as `index.html`.

## The site and its releases

https://jlbento-workspace.onrender.com serves the workspace (render.yaml,
service `jlbento-workspace`, built from the repository root because it reads
all four apps). Its releases live in `spaces/public-workspace/releases/workspace/`,
which is the workspace build's public folder: plain spaces never serves them,
and the workspace never serves spaces'. Cut one with
`node scripts/jlbento-release.mjs workspace` (docs/jlbento-releases.md).

Test: `node scripts/test-spaces-workspace-browser.mjs` (needs the slides,
dash, draw and plain spaces single files). It builds the workspace shell and
runs the splice gate on it first; `--no-build` reuses the one on disk.

## Limits

- Each save an app makes into the workspace is one step of the workspace's
  undo. Undoing it (or restoring an older version of the workspace) reopens
  that app on what is stored now; edits the app had not saved yet are lost.
  Inside the app, its own undo works as usual.
- A frame whose document the workspace changed underneath it cannot save:
  the app reports the save failed. Open the page again to continue.
- A read-only workspace (a reading copy, or a file from a newer Bento) refuses
  saves from its apps; the app reports the save failed.
- Changing the workspace's language keeps open apps running where the
  browser can move a frame without reloading it (Chromium's `moveBefore`);
  elsewhere the apps reopen on what is stored, and edits not yet saved inside
  them are lost.
- "Save as standalone file" protects the file the way the workspace is
  protected: with the workspace's password or seal when it has one. A
  document that has its own password keeps exactly that one (never two). An
  app's own "Save a copy…" goes through the same export. If the protection
  cannot be applied, nothing is downloaded.
- No live sharing yet: the workspace never connects to the relay. An app
  page's document syncs as one value, and a deck with large images can
  outgrow the relay's message limit (its media are not offloaded like a
  space's own). Share a document live from its own file.
- An app page cannot be saved as a template (templates copy a page's blocks,
  and an app page keeps its document elsewhere).
- A reading copy of the workspace carries no comment threads from inside its
  pages' documents either (a deck's slide threads, a workbook's sheet
  threads; its data is kept).
- Printing or exporting the workspace to PDF or Markdown does not include
  app pages' documents: each page says what it holds. Print or save a deck,
  workbook or drawing from its own app.
- Language packs installed in a deck, workbook or drawing stay with it: they
  are kept beside its document on the page and written back into its files.
- A document kept in a page has no live room. Its live-session credentials
  (`collab`) are dropped when it is imported or saved, because a space is
  shared and exported through its own copy rules, which do not look inside its
  pages' documents. Share the deck, workbook or drawing from its own file to
  collaborate on it live.
- An app page is not searchable from the workspace and has no backlinks.
- A deck, workbook or drawing that was encrypted with a password is kept and
  opens with its password prompt, but cannot be imported if the file says
  nothing about its kind.

## Apps from outside this repository

A workspace can bundle an app that is not built here, such as the PEFA-SAR
review tool, without any of its source entering this repository. Build with
`WORKSPACE_EXTRA_APPS=<manifest.json>`:

```json
{ "apps": [{ "format": "bento/review", "newLabel": "New review", "untitled": "Untitled review",
             "icon": "🛡️", "shell": "Bento_Review.bento.html", "blank": { "format": "bento/review", "title": "" } }] }
```

`shell` is the app's built single file, relative to the manifest. The app then
has its own *New …* entry beside deck, workbook and drawing, and **Import a
Bento file…** takes its files. The format must not already be bundled, and
`blank` must be a document of that format. The build refuses both. The shell
is masked like the others (one `#bento-doc` in the workspace file). Its menu
label and default title are English unless the manifest gives them per locale
(`"i18n": { "de": { "newLabel": "…", "untitled": "…" } }`, by the code the
interface uses). A build that carries outside apps is not the stock workspace:
it has its own app id (`bento-workspace-custom`), makes no update request at
launch and disables Check for updates, because the stock workspace's release
would replace the file with a build that lacks those apps. Rebuild it to update. Test:
`node scripts/test-workspace-extra-apps.mjs`.
