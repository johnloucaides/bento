# jlbento releases and "Check for updates"

A downloaded jlbento file (bento/slides, dash, spaces, draw, type, or the jlbento
workspace) checks for
updates on that app's own Render site, not on upstream's bento.page. It
accepts only releases signed with the jlbento key: ECDSA P-384, signing with
SHA-384. The private key stays offline with you; the apps embed only its
public half. (Upstream's key is P-256 with SHA-256; the code picks the hash
from the key's curve, so both work.)

| App | Site | Manifest a downloaded file asks for |
| --- | --- | --- |
| bento/slides | https://jlbento.onrender.com | `/releases/slides/manifest.json` |
| bento/dash | https://jlbento-dash.onrender.com | `/releases/dash/manifest.json` |
| bento/spaces | https://jlbento-spaces.onrender.com | `/releases/spaces/manifest.json` |
| bento/draw | https://jlbento-draw.onrender.com | `/releases/draw/manifest.json` |
| bento/type (preview) | https://jlbento-type.onrender.com | `/releases/type/manifest.json` |
| jlbento workspace | https://jlbento-workspace.onrender.com | `/releases/workspace/manifest.json` |

The workspace (docs/jlbento-workspace.md) is released on its own:
`node scripts/jlbento-release.mjs workspace` builds it with slides, dash,
draw and Requirements Studio inside (so all four apps' `node_modules` must be installed), signs it at
spaces' `package.json` version, and stages it in
`spaces/public-workspace/releases/workspace/`, which only the workspace build
serves. A spaces release never updates a workspace file, nor the reverse.

Slides also reads its signed language packs from `/releases/slides/` on its site.

All of this is set in one place, `kernel/src/channel.ts`.

## One-time setup

1. **The key.** Done for the current key: its public half is in
   `RELEASE_KEY_JWK` in `kernel/src/channel.ts`, and the private half is in
   `~/.bento/release-key.json` on the maintainer's machine. Back that file up
   somewhere safe and never commit it: if it is lost, no file already shipped
   can be updated again, and anyone who has it can sign an update.

   A new key is made with `node scripts/keygen.mjs` (P-384 by default; pass
   `--curve P-256` for upstream's curve). Replacing the key orphans every file
   already shipped, which keeps trusting the old one.

2. **The sites build from `main` with auto-deploy on**, so whatever key is in
   `channel.ts` when a change merges is the key every file downloaded from then
   on trusts, permanently.

3. **Let downloaded files read the release folder.** A file opened from disk
   can only fetch from a site that allows it. In the Render dashboard, for each
   of the static sites, open Settings → Headers and add (render.yaml, the
   Blueprint, already sets it):

   | Path | Name | Value |
   | --- | --- | --- |
   | `/releases/*` | `Access-Control-Allow-Origin` | `*` |

   Without it the browser blocks the request and the check fails.

## Cutting a release

1. Bump the app's version in `<app>/package.json`. A file is offered an
   update only when the release is strictly newer than itself.
2. Merge that, then on your machine, on an up-to-date `main`:

   ```bash
   node scripts/jlbento-release.mjs dash --notes "What changed"
   ```

   It builds the single-file app, checks it, copies it to
   `dash/public/releases/dash/`, signs `manifest.json` beside it with your key,
   and verifies the signature against the public key in `channel.ts`. For
   slides it also builds and signs the language packs, and regenerates
   `schema/slides.json` and `schema/slides-<version>.json`, which CI requires
   to match the version. It refuses a version that is not newer than the one
   already staged.
3. Commit `dash/public/releases/` (for slides, also `schema/`) and push or
   merge it. Render copies
   `public/` into the site as-is, so the next deploy publishes the release.

## What files see

- **Files downloaded before this change** still ask bento.page, so they never
  see a jlbento release. Download a fresh copy from the site.
- **A file older than the release** is offered "Update this file". The update
  downloads a new file with the same document inside the new app; the
  original file is left as it was.
- **A file at the release's version or newer** says it is up to date.
