import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

// base './' so builds open from file:// or any static host.
// SINGLEFILE=1 → everything (JS, CSS, assets) inlined into one HTML file:
// that file IS the Bento document format.
// THE WORKSPACE FLAVOUR (WORKSPACE=1, `npm run build:workspace`). jlbento's
// workspace is this app plus the single-file builds of slides, dash, draw and Requirements Studio,
// so a space can hold and open their documents (src/workspace.ts). They reach
// the app as one build-time constant, __BENTO_WORKSPACE_BUNDLE__: null in the
// plain spaces build, which carries none of their bytes, and in the workspace
// build each shell as a string, a blank document of each kind, and the host
// bridge. Build the three shells first (build:workspace does).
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
  // Use the same reviewed blank template for standalone download and embedding.
  const requirementsPath = './public-workspace/templates/Requirements-Studio.bento.html'
  const requirementsSource = readFileSync(new URL(requirementsPath, import.meta.url), 'utf8')
  const requirementsBlock = /<script type="application\/bento\+json" id="bento-doc">([\s\S]*?)<\/script>/.exec(requirementsSource)
  const requirementsBlank = requirementsBlock && JSON.parse(requirementsBlock[1])
  if (!requirementsBlank || requirementsBlank.format !== 'bento/requirements' ||
      requirementsBlank.version !== 1 || requirementsBlank.requirements?.length !== 0 ||
      requirementsBlank.links?.length !== 0 || requirementsBlank.testInventory?.entries?.length ||
      requirementsBlank.scope || requirementsBlank.baseline) {
    throw new Error('workspace: Requirements Studio source must be a blank v1 analysis')
  }
  return {
    blanks: { 'bento/slides': slides.newDoc(), 'bento/dash': dashBlank.doc, 'bento/draw': draw.emptyDoc(''), 'bento/requirements': requirementsBlank },
    bridge: read('../home/bridge.js'),
    shells: {
      'bento/slides': read('../slides/dist-single/Bento_Slides.bento.html'),
      'bento/dash': read('../dash/dist-single/Bento_Dash.bento.html'),
      'bento/draw': read('../draw/dist-single/Bento_Draw.bento.html'),
      'bento/requirements': read(requirementsPath),
    },
  }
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
