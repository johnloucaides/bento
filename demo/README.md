# Bento workspace demo (not protected)

A single-file synthetic demo of the protected slides and document editors.
It is **not protected**: no broker, no encryption and no Forge. It keeps a
sample library in memory and saves by downloading a new plaintext HTML file.
Never use it for real data, and never call it a Forge workspace.

The demo's sample library implements the same `WorkspaceChannel` client
contract that the editors use against the Forge broker, so editor changes
that break the demo also break the protected client.

- Build the combined demo: `node demo/build-combined-ui-demo.mjs OUT.html`
- Build the document-only demo: `node demo/build-document-ui-demo.mjs OUT.html`
- Tests: compile the demo with `slides/node_modules/.bin/tsc` (see the
  builders for flags, `--rootDir .`) into `out/`, then run `demo/test-*.cjs`.

v8.8j (HTML SHA-256 `33fa670988f9f3f1e54023993cd2b821f57784be39c7e7a87c1d8bf99bcd708e`)
was built from commit `7dcff23`, kept on branch `demo/v8.8j`. Forge never
pins or ships this demo.
