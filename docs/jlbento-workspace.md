# jlbento workspace

One file that holds slides decks, dash workbooks, draw drawings and requirements analyses alongside
ordinary spaces pages, and opens each in its own app.

It is bento/spaces with the single-file builds of slides, dash, draw and Requirements Studio
bundled inside it (`spaces/src/workspace.ts`). Plain bento/spaces is unchanged
and carries none of them.

## Using it

- **＋ ▾ in the page list → Other apps**: *New deck*, *New workbook*,
  *New drawing*, *New requirements* make a page holding a blank document of that kind, titled like
  the page.
- **Import a Bento file…** takes a `.bento.html` deck, workbook or drawing and
  keeps its document as a page. It also takes a file from a Bento app the
  workspace does not bundle (a PEFA-SAR review, say): that file brings its
  own app (below).
- Opening such a page runs that app on its document. Its work reaches the
  workspace when the app saves (⌘S, or its autosave), and at the latest when
  the workspace is saved: **Save** has every open app save first. The unsaved
  dot counts work that is still inside a deck, workbook or drawing; an app that
  came with a file is asked only when the workspace is saved or closed. If an
  app does not save, the workspace says which one and stays unsaved.
- **Save as standalone file** downloads the document as its own
  `.bento.html`, which opens in that app on its own. It is at the top right of
  a deck, workbook or drawing. A page whose app came with a file shows that
  app alone, with no row above it: the button is in the page's menu (⋯ in the
  page list), and so is Rename.

Switching pages keeps each opened app running, so nothing unsaved in it is
lost by looking at another page. Closing the workspace closes them; it asks
first while anything is unsaved.

## Requirements Studio template

The [Requirements Studio](../spaces/public-workspace/templates/Requirements-Studio.bento.html)
is bundled alongside Deck, Workbook and Drawing. **New requirements** creates
a blank, independent analysis with its own document ID, without an import or
network connection. The same reusable blank template is served at
`/templates/Requirements-Studio.bento.html` and can be downloaded and opened
offline. Existing imported analyses retain their original app shell and trust
prompt rather than being downgraded to the built-in version.
Requirements analyses can save in an encrypted outer workspace, but standalone
encrypted export is refused: the v1 standalone app cannot unlock that envelope.

The tool records Why/How links, necessity and sufficiency arguments, evidence,
test results and implementation references. It does not establish independent
verification or compliance. Project-specific requirements, evidence and results
belong in users' saved analyses, not this blank source template.

## How it works

- A page's document is `Page.app = { format, block }`: `format` is
  `bento/slides`, `bento/dash`, `bento/draw` or `bento/requirements`, and `block` is the document
  block (`#bento-doc`'s body) exactly as the app wrote it. The shell is never
  stored: it comes from the workspace build, so updating the workspace updates
  every app in it.
- Opening a page splices `block` into a clean copy of the app's shell and runs
  it in a frame sandboxed without same-origin, so the app cannot reach the
  workspace's window, storage or file.
- The app saves through `home/bridge.js`, the same host bridge the native
  hosts use, with the workspace as its transport (begin, read, write). No app
  needed changing. A whole file crosses as a Blob (`blobs` in bridge.js), not
  as JSON text: as text, one save of a 141 MB deck ran the tab out of memory.
- The workspace asks an app whether it holds unsaved work by raising
  `beforeunload` in its frame, which the app's own leave-page guard answers,
  and has it save by pressing its ⌘S (`asker` in `workspace.ts`).
- The bundled shells have every `<` and `"` replaced by private-use
  characters in the build (`spaces/vite.config.ts`) and restored at runtime,
  so the workspace file has exactly one `id="bento-doc"` (PLATFORM §2) and
  compresses like any shell.

## Files from apps it does not bundle

A Bento file is its own app: the shell is in the file beside the document. So
the workspace opens a document from an app it was never built with by keeping
that app from the file, with none of the app's source in this repository and
nothing in the workspace's release.

- Importing such a file keeps its document as a page (`Page.app`, as for the
  bundled apps) and its app once in the space: `SpacesDoc.apps`, keyed by the
  SHA-256 of the shell with the document block emptied, the language packs
  and any first-page preview out (the preview is the document in plain HTML,
  and every export is built from this shell) and the title reset
  (`keptShell`), so every document from one build of an app shares one copy.
  A file whose preview cannot be taken out cleanly is refused. The page names
  it in `Page.app.shell`. `apps` syncs per key (`DOC_MAPS`), so two people
  importing different apps both keep theirs.
- The page runs in that app exactly as a bundled app runs: the same sandboxed
  frame, the same bridge, saves into the workspace, Save as standalone file.
  Each page keeps the build it came with; a newer file brings a newer build,
  which *New …* then uses.
- The page list offers **New …** for each kept app, named after its format
  (`bento/review` → *New review*). A new document is an empty block, which the
  app starts the way it starts its own empty file.
- A kept app is code that came with a file, so a browser runs it only once
  someone there has said to. Importing the file says so; opening a space that
  carries an app this browser has not run shows **Run this app** in the page
  first. The answer is kept in the browser (`localStorage`), never in the
  space, by the shell's hash, which is taken again from the shell before it
  counts: a space that files other code under a trusted key is asked about,
  and refused.
- Never kept: a `bento/spaces` file (it has its own import, as pages) or a
  workspace.
- An app no page opens in is dropped the next time a file that brings an app
  is imported. Copying
  pages out of a space (and into another) takes the apps they open in.
- The kept app is not updated by the workspace's release. Its own *Check for
  updates* inside the frame does not replace it; importing a newer file does.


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

- A kept app (above) is megabytes: a space carries each build it holds once.
- A kept app is not in version history (like the asset pool); the pages'
  documents are. *Versions in this file* holds at most 128 KB, and a page's
  document counts: once one with a picture in it is saved, the file keeps no
  versions. *Version history*, kept by the browser, still does. A version restored after its app was dropped shows the
  page's note instead of the app.
- A new document from a kept app (*New …*) is an empty block until its app
  first saves into the workspace: opened again before that, the app starts
  a new one. A bundled app's new document is made by the workspace instead.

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
