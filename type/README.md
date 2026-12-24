# bento/type

A word processor where **one HTML file is the whole document**: the text, the
pages it flows into, the reader, and the editor. Same bargain as the rest of
bento — no account, no server, no sidecar folder.

## Status: a preview, with signed releases

**This app is still being built.** jlbento publishes signed releases of it at
`jlbento-type.onrender.com/releases/type/` (`kernel/src/channel.ts`), so a
downloaded copy can update itself (docs/jlbento-releases.md). It has no version on
[bento.page](https://bento.page) and no entry in the release registry
(`scripts/apps.mjs`). A file you build from this source is an unsigned local
build. The site itself serves the current `main`. Pagination, styles,
citations and math are all still moving, and the document format may still
change. The app says so in its About window.

It is developed in the open because the apps share one tree and one kernel, not
because it is finished. Missing and rough behaviour is expected. For a finished
product, use `slides/` or `spaces/`.

## Run it

```sh
cd type
npm install
npm run dev
npm run build:single   # a local build; not a release
```

## Working here

`type/` is this app's ownership zone. Read `AGENTS.md`, `docs/PLATFORM.md` and
`docs/PARALLEL-WORK.md` first; `kernel/` is a separate, serialized zone. The
format is meant to be additive. Until type leaves preview it may still change,
but people keep files in it since 0.1.1, the first signed release: a change that
stops an earlier file from opening needs a migration.
