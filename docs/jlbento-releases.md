# jlbento releases and "Check for updates"

A downloaded jlbento file (bento/slides, dash, spaces or draw) checks for
updates on that app's own Render site, not on upstream's bento.page. It
accepts only releases signed with the jlbento key. The private key stays
offline with you; the apps embed only its public half.

| App | Site | Manifest a downloaded file asks for |
| --- | --- | --- |
| bento/slides | https://jlbento.onrender.com | `/releases/slides/manifest.json` |
| bento/dash | https://jlbento-dash.onrender.com | `/releases/dash/manifest.json` |
| bento/spaces | https://jlbento-spaces.onrender.com | `/releases/spaces/manifest.json` |
| bento/draw | https://jlbento-draw.onrender.com | `/releases/draw/manifest.json` |

Slides also reads its signed language packs from `/releases/slides/` on its site.

All of this is set in one place, `kernel/src/channel.ts`.

## One-time setup

1. **Make the key, on your own machine**, in a clone of this repository:

   ```bash
   node scripts/keygen.mjs
   ```

   It writes the private key to `~/.bento/release-key.json` and prints the
   public key. Back the private key up somewhere safe and never commit it: if
   it is lost, no file already shipped can be updated again, and anyone who
   has it can sign an update.

2. **Put the public key in the apps.** Copy the printed `x` and `y` into
   `RELEASE_KEY_JWK` in `kernel/src/channel.ts`, then commit and merge. Until
   then the check reports that it could not check.

3. **Let downloaded files read the release folder.** A file opened from disk
   can only fetch from a site that allows it. In the Render dashboard, for each
   of the four static sites, open Settings → Headers and add:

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
   slides it also builds and signs the language packs. It refuses a version
   that is not newer than the one already staged.
3. Commit `dash/public/releases/` and push or merge it. Render copies
   `public/` into the site as-is, so the next deploy publishes the release.

## What files see

- **Files downloaded before this change** still ask bento.page, so they never
  see a jlbento release. Download a fresh copy from the site.
- **A file older than the release** is offered "Update this file". The update
  downloads a new file with the same document inside the new app; the
  original file is left as it was.
- **A file at the release's version or newer** says it is up to date.
