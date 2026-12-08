# Linux in Bento — optional build profile

Embed a client-side 32-bit Linux terminal inside a portable Bento Slides HTML file. This import keeps the feature separate from the ordinary upstream editor build. It does not introduce document revision control, document pages, Sigma, QEMU, a hosted browser, or new Linux distributions.

## Capabilities from the existing implementation

- v86 and xterm.js; built-in Buildroot guest and optional Alpine x86 userspace.
- Selectable jq, tree, Lua, SQLite, Zstandard, Git and SSH packages; first-use scripts and embedded dependency files.
- Guest-loopback Git daemon and Dropbear SSH, including key-authenticated clone/push.
- Explicit guest startup; minimize, resume during the same session, close/reset; volatile running VM state.
- Persist configuration and verified downloaded bundles in the saved HTML for offline use.
- Opaque-origin sandbox, restricted frame CSP, no host shell bridge, Base91 and compressed binary package archives; legacy package decoding.
- Node tests and actual Chromium guest qualification, source/notice evidence, and separate network-namespace probe.

## Build and verify

From the root of this fork, on a capable x86-64 Linux Docker host with BuildKit and sufficient RAM/disk:

```sh
docker build --progress=plain --target artifacts --output type=local,dest=./linux-bento-artifacts -f linux-bento/Dockerfile linux-bento
```

The build uses an explicitly pinned checkout of this fork at `aa5b6405a9c4e61964825abd2071f6aa3c35e2f1`, pinned guest/emulator versions, and a disposable source patch. The patch is applied only to the opt-in Linux build; normal Bento releases and their update channel are unchanged. The build acquires dependencies, runs Node tests, builds the real guest, assembles the standalone deck, runs browser checks, and refuses artifact publication if the functional or corresponding-source checks fail. A successful export includes `linux.bento.html`, package bundles, and `lab-qa/` reports and source materials. Review the network-isolation report separately; functional success is not production isolation qualification.

Open the generated deck locally. Use Insert → Linux lab and Linux config to add or configure a lab, then use the terminal button to start it. The Buildroot guest is embedded; optional downloads use pinned URLs and digests. The inherited optional package download endpoint is the existing Render development preview; its availability is not guaranteed. The Alpine CDN or browser policy may require explicit manual bundle import; retain the generated bundles and use the editor's import controls if downloads fail. Once acquired and saved, guest execution does not fetch packages. Setup scripts and dependencies execute in the guest after confirmation.

## Provenance and status

Imported from [slidev-editor/bento at ff3ba9c](https://github.com/johnloucaides/slidev-editor/tree/ff3ba9c7f65e1471bbe39ea85231a1f7d2eda3b9). The earlier Linux preview was functionally tested on the older upstream v1.3.0 source pin. This PR changes that pin to the fork's newer main revision and removes the unrelated document-page patch. All 14 original source-edit anchors were found exactly once on the new base. This is a source-import and compatibility candidate, not a newly qualified build; rerun the full Docker qualification before merging. No Render changes or public release are made by this PR.

The helper Markdown converter is included only to generate the synthetic qualification deck; it is not a separate advertised feature. Full OS-level isolation and third-party license/source correspondence are not certified. No running VM snapshot is saved. Ubuntu, AlmaLinux, NixOS and x86-64 QEMU are excluded.
