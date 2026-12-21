import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

// base './' so builds open from file:// or any static host.
// SINGLEFILE=1 → everything (JS, CSS, assets) inlined into one HTML file:
// that file IS the Bento document format.
// THE WORKSPACE FLAVOUR (WORKSPACE=1, `npm run build:workspace`). jlbento's
// workspace is this app plus the single-file builds of slides, dash and draw,
// so a space can hold and open their documents (src/workspace.ts). They reach
// the app as one build-time constant, __BENTO_WORKSPACE_BUNDLE__: null in the
// plain spaces build, which carries none of their bytes, and in the workspace
// build each shell as a string, a blank document of each kind, and the host
// bridge. Build the three shells first (build:workspace does).
//
// EXTERNAL APPS (WORKSPACE_EXTRA_APPS=<manifest.json>). A workspace can also
// carry apps that are not in this repository, from a manifest of
// `{ apps: [{ format, newLabel, untitled, icon, shell, blank }] }`: `shell` is
// the path (relative to the manifest) of that app's built single file, and
// `blank` its new, empty document. Only the built file's bytes enter the
// workspace; no source of the app is read or committed here.
const WORKSPACE = process.env.WORKSPACE === '1'
async function workspaceBundle(): Promise<unknown> {
  if (!WORKSPACE) return null
  // Every `<` and `"` becomes a private-use character (U+E000, U+E001), and
  // src/workspace.ts turns them back. Escaping is not enough: esbuild
  // re-quotes string literals and undoes `\u003c`, and a shell's own markup
  // in this file's plain text — `id="bento-doc"` above all — gives an old
  // updater a second document block to splice into (PLATFORM §2) and tells
  // postbuild-compress the file is already compressed.
  const read = (p: string) => {
    const s = readFileSync(new URL(p, import.meta.url), 'utf8')
    if (/[\uE000\uE001]/.test(s)) throw new Error(`${p} contains U+E000/U+E001, the workspace bundle's stand-ins for < and "`)
    return s.replaceAll('<', '\uE000').replaceAll('"', '\uE001')
  }
  // A NEW document of each kind, from each app's own model (node imports
  // the .ts directly), so a new deck is what slides itself makes and not its
  // welcome sample. workspace.ts gives each one a fresh docId.
  const model = (p: string) => import(new URL(p, import.meta.url).href)
  const slides = await model('../slides/src/model.ts')
  const draw = await model('../draw/src/model.ts')
  const dash = await model('../dash/src/model.ts')
  const dashBlank = dash.parseDoc(JSON.stringify({
    format: 'bento/dash', title: '', sheets: [{ id: 'sheet-1', name: 'Sheet 1', kind: 'canvas', cells: {} }],
  }))
  if (!dashBlank.ok) throw new Error('workspace: a blank bento/dash workbook did not parse')
  const blanks: Record<string, unknown> = { 'bento/slides': slides.newDoc(), 'bento/dash': dashBlank.doc, 'bento/draw': draw.emptyDoc('') }
  const shells: Record<string, string> = {
    'bento/slides': read('../slides/dist-single/Bento_Slides.bento.html'),
    'bento/dash': read('../dash/dist-single/Bento_Dash.bento.html'),
    'bento/draw': read('../draw/dist-single/Bento_Draw.bento.html'),
  }
  const extras: { format: string; newLabel: string; untitled: string; icon: string; i18n?: unknown }[] = []
  const manifestPath = process.env.WORKSPACE_EXTRA_APPS
  if (manifestPath) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    for (const a of Array.isArray(manifest?.apps) ? manifest.apps : []) {
      const str = (k: string) => {
        if (typeof a?.[k] !== 'string' || !a[k]) throw new Error(`${manifestPath}: an app has no "${k}"`)
        return a[k] as string
      }
      const format = str('format')
      if (!/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/.test(format)) throw new Error(`${manifestPath}: "${format}" is not a format id`)
      if (format in shells) throw new Error(`${manifestPath}: "${format}" is already bundled`)
      if (!a.blank || typeof a.blank !== 'object' || a.blank.format !== format) throw new Error(`${manifestPath}: ${format}'s "blank" must be a document of that format`)
      shells[format] = read(pathToFileURL(resolve(dirname(manifestPath), str('shell'))).href)
      blanks[format] = a.blank
      extras.push({ format, newLabel: str('newLabel'), untitled: str('untitled'), icon: str('icon'), ...(a.i18n && typeof a.i18n === 'object' ? { i18n: a.i18n } : {}) })
    }
  }
  return { blanks, bridge: read('../home/bridge.js'), shells, extras }
}
const bundle = await workspaceBundle()

export default defineConfig({
  base: './',
  // The workspace serves ITS release (releases/workspace/), never spaces': a
  // file of one must not be offered the other as its update.
  publicDir: WORKSPACE ? 'public-workspace' : 'public',
  // The app version baked into every shipped shell — what update checks
  // compare against the release manifest. Single source: package.json.
  // __BENTO_TEST_SEAL__: the sealed TEST document's key handoff (kernel save.ts
  // capturePristine). false, and so dead-code-eliminated, unless BENTO_TEST_SEAL=1
  // (npm run build:sealtest, which writes dist-sealtest/, never dist-single/).
  // shell-gate.mjs refuses any release shell that still carries it.
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BENTO_TEST_SEAL__: JSON.stringify(process.env.BENTO_TEST_SEAL === '1'),
    __BENTO_WORKSPACE_BUNDLE__: JSON.stringify(bundle),
  },
  plugins: [
    // The workspace's tab reads its own name from the first paint, before the
    // app sets it (tabtitle.ts): the site's page, and a file in a downloads list.
    ...(WORKSPACE ? [{ name: 'workspace-title', transformIndexHtml: (html: string) => html.replace('<title>bento/spaces</title>', '<title>jlbento workspace</title>') }] : []),
    ...(process.env.SINGLEFILE ? [viteSingleFile()] : []),
  ],
  // Dev-only: allow serving ../kernel (shared TS-source kernel) — without a
  // workspace root, vite's fs allow-list stops at the app dir. Build output
  // is unaffected (rollup has no such restriction).
  server: { fs: { allow: ['..'] } },
  build: {
    // Keep asset inlining aggressive; a Bento file must have zero external requests.
    assetsInlineLimit: 100_000_000,
    chunkSizeWarningLimit: 4096,
  },
})
