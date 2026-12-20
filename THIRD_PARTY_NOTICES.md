# Third-party notices

> **jlbento:** this repository is jlbento
> ([johnloucaides/bento](https://github.com/johnloucaides/bento)), a fork of
> [nyblnet/bento](https://github.com/nyblnet/bento) modified by John Loucaides.
> Its modifications are © 2026 John Loucaides under the same MIT License (see
> `LICENSE` and `NOTICE.md`) and add no third-party components. The fork
> corrected and extended the attributions below; the components themselves
> are upstream's.

bento/slides is MIT-licensed (© 2026 The Bento authors; see `LICENSE`).
The shippable single-file shell (`Bento_Slides.bento.html`) bundles the
following third-party open-source components. Their license terms require that
these notices accompany copies, so the same copyright and license lines (in
short form, with the full MIT text) are embedded as a `NOTICE` comment near the
top of every built bento/slides shell and every saved bento/slides document
(the comment in `slides/index.html`; keep the two in step).

## Bundled runtime (ships inside the shell)

### reveal.js
- License: MIT
- Copyright (C) 2011-2024 Hakim El Hattab, http://hakim.se, and reveal.js contributors
- Project: https://revealjs.com / https://github.com/hakimel/reveal.js
- Use: powers the present-mode fullscreen slideshow overlay.

### Moveable
- License: MIT
- Copyright (c) 2019 Daybrush (Younkue Choi)
- Project: https://github.com/daybrush/moveable
- Use: on-canvas element manipulation (drag / resize / rotate handles). Pulls in
  the author's supporting modules (`@daybrush/*`, `@scena/*`, `gesto`,
  `keycon`, `css-styled`, `croact*`, and others), all MIT, © Daybrush, and
  the third-party modules listed below.

### @egjs/agent, @egjs/children-differ, @egjs/component, @egjs/list-differ, @cfcs/core
- License: MIT
- Copyright (c) NAVER Corp. (`@egjs/agent`: Copyright (c) 2015 NAVER Corp.;
  `@egjs/children-differ`, `@egjs/list-differ`: Copyright (c) 2019-present
  NAVER Corp.; `@cfcs/core`: Copyright (c) 2022-present NAVER Corp.;
  `@egjs/component`: Copyright (c) NAVER Corp., from its source header)
- Project: https://github.com/naver/egjs-agent, https://github.com/naver/egjs-component,
  https://github.com/naver/egjs-children-differ,
  https://github.com/naver/egjs-list-differ, https://github.com/naver/cfcs
- Use: runtime dependencies of Moveable and Selecto.

### keycode
- License: MIT
- Copyright (c) 2014 Tim Oxley
- Project: https://github.com/timoxley/keycode
- Use: runtime dependency of `keycon` (Moveable/Selecto keyboard handling).

### Selecto
- License: MIT
- Copyright (c) 2020 Daybrush (Younkue Choi)
- Project: https://github.com/daybrush/selecto
- Use: marquee / rubber-band selection on the editing canvas.

## Bundled fonts (embedded as document assets in decks that use them)

### Fraunces
- License: SIL Open Font License 1.1
- Copyright 2020 The Fraunces Project Authors
- Project: https://github.com/undercasetype/Fraunces

### Instrument Sans
- License: SIL Open Font License 1.1
- Copyright 2022 The Instrument Sans Project Authors
- Project: https://github.com/Instrument/instrument-sans

### Space Mono (gallery decks only)
- License: SIL Open Font License 1.1
- Copyright 2016 The Space Mono Project Authors
- Project: https://github.com/googlefonts/spacemono
- Use: `scripts/gallery-fonts/SpaceMono-{400,700}-latin.woff2`, embedded by
  `scripts/build-example-decks.mjs` into the gallery "Orbital" deck. Not in
  the app shell.

## Other bundled code (outside the slides shell)

### @noble/hashes (vendored in the browser extension)
- License: MIT
- Copyright (c) 2022 Paul Miller (https://paulmillr.com)
- Project: https://github.com/paulmillr/noble-hashes
- Use: `home/webext/src/id/vendor/noble-hashes/` — unmodified files from the
  2.4.0 npm tarball, pinned in `VENDOR.json`, with the package's `LICENSE`
  shipped beside them in the packed extension.

### @noble/post-quantum, @noble/curves, @noble/ciphers, @noble/hashes (home/web dev builds only)
- License: MIT
- Copyright (c) 2024 Paul Miller (`@noble/post-quantum`); Copyright (c) 2022
  Paul Miller (`@noble/curves`, `@noble/ciphers`, `@noble/hashes`)
- Project: https://github.com/paulmillr
- Use: bundled by `home/web/build.mjs` only into `--dev --identity` builds
  with a test key file (the identity port); production builds carry none of it.

### Native hosts (not distributed by this repository)
`home/android` (AndroidX and Material Components under Apache-2.0, Bouncy
Castle under its MIT-style licence) and `home/desktop` (Tauri and RustCrypto
crates; permissive licences enforced by `home/desktop/agent/deny.toml`) are
built from source only. Anyone distributing those binaries must include the
notices and licence texts their dependencies require.

---

Full MIT license text is reproduced in the shell's `NOTICE` comment and in the
`LICENSE` file. The SIL Open Font License 1.1 text, with each font's
copyright line, is in `LICENSES/OFL-1.1.txt` and at
https://openfontlicense.org.

Dev-only tooling (Vite, TypeScript, `vite-plugin-singlefile`, `qrcode`,
`@types/*`) is used to build Bento but is **not** bundled into the shipped shell
and is therefore not listed here.
