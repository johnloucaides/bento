#!/usr/bin/env bash
# Synthetic component qualification only. Not a Forge acceptance record.
set -euo pipefail
umask 077
fail() { printf 'CANNOT VERIFY: %s\n' "$*" >&2; exit 2; }
[[ $# == 6 ]] || fail 'usage: qualify-fleet.sh BENTO_ROOT BENTO_SHA FORGE_ROOT FORGE_SHA CHROMIUM NEW_EVIDENCE_DIR'
[[ $(id -u) != 0 ]] || fail 'requires an unprivileged dedicated qualification account'
case $(hostname -s) in eta|delta|xp5520|ext-t7|gamma) ;; *) fail 'not an eligible native Linux fleet host' ;; esac
bento=$(realpath -e "$1"); bsha=$2; forge=$(realpath -e "$3"); fsha=$4
chrome=$(realpath -e "$5"); evidence=$(realpath -m "$6")
[[ $bsha =~ ^[0-9a-f]{40}$ && $fsha =~ ^[0-9a-f]{40}$ ]] || fail 'exact full commit IDs required'
for pair in bento forge; do
  if [[ $pair == bento ]]; then repo=$bento; expected=$bsha; else repo=$forge; expected=$fsha; fi
  [[ $(git -C "$repo" rev-parse HEAD) == "$expected" ]] || fail "$pair checkout head mismatch"
  [[ -z $(git -C "$repo" status --porcelain) ]] || fail "$pair checkout is not clean"
  case "$evidence/" in "$repo/"*) fail 'evidence directory must be outside checkouts' ;; esac
done
[[ ! -e $evidence && ! -L $evidence && -x $chrome ]] || fail 'new evidence directory and approved Chromium required'
lock=${FORGE_HOST_LOCK:-$HOME/.local/state/fleet-ci/host.lock}
[[ -d $(dirname "$lock") ]] || fail 'fleet host lock directory missing'
exec 9>>"$lock"
flock -n 9 || fail 'fleet host busy; do not displace builds or verification'
mkdir -- "$evidence"
export GOTOOLCHAIN=local GO111MODULE=off GOPROXY=off GOSUMDB=off
export CHROMIUM="$chrome"
summary=$evidence/results.tsv
printf 'gate\tresult\n' > "$summary"
record() { printf '%s\t%s\n' "$1" "$2" | tee -a "$summary"; }
run() { local name=$1 seconds=$2; shift 2; if timeout --kill-after=10s "$seconds" "$@" > "$evidence/$name.log" 2>&1; then record "$name" PASS; else record "$name" FAIL; fi; }
passed() { grep -Fxq "$(printf '%s\tPASS' "$1")" "$summary"; }
{
  printf 'host=%s\nbento=%s\nforge=%s\n' "$(hostname -s)" "$bsha" "$fsha"
  uname -srvm; date -u +%FT%TZ
  sha256sum "$forge/flake.lock" "$bento/slides/package-lock.json"
  node --version; go version; "$chrome" --version
} > "$evidence/identity.log" 2>&1
cd "$bento"
# No dependency installation or policy changes. The operator supplies locked dependencies.
if [[ -x slides/node_modules/.bin/tsc && -d slides/node_modules/vite ]]; then
  run receipt-validation 120 bash -c 'set -e; mkdir "$1/receipts"; slides/node_modules/.bin/tsc --strict --noUnusedLocals --noUnusedParameters --target ES2022 --module commonjs --outDir "$1/receipts/out" slides/src/protected-qualification-receipts.ts; cp protected-workspace/test-fixtures/chromium/test-qualification-receipts.cjs "$1/receipts/"; cd "$1/receipts"; node --test test-qualification-receipts.cjs' _ "$evidence"
  run fixture-bootstrap 120 bash -c 'set -e; mkdir "$1/bootstrap"; slides/node_modules/.bin/tsc --strict --noUnusedLocals --noUnusedParameters --target ES2022 --module commonjs --outDir "$1/bootstrap/out" slides/src/protected-fixture-bootstrap.ts slides/src/protected-chromium-port.ts slides/src/protected-graphical-scope.ts; cp protected-workspace/test-fixtures/chromium/test-fixture-bootstrap.cjs "$1/bootstrap/"; cd "$1/bootstrap"; node --test test-fixture-bootstrap.cjs' _ "$evidence"
  run model-slides 120 node scripts/test-protected-slides.ts
  run model-canvas 120 node scripts/test-protected-canvas.ts
  run page-breaks 120 node --experimental-strip-types --test scripts/test-protected-page-breaks.ts
  run text-profile 120 node --experimental-strip-types scripts/test-protected-text-profile.ts
  run model-store 120 node --experimental-strip-types --test scripts/test-protected-text-store.ts
  run model-type 120 node --experimental-strip-types scripts/test-protected-type.ts
  run review-controller 120 node --experimental-strip-types scripts/test-protected-review-controller.ts
  run transport-build 120 node protected-workspace/test-fixtures/chromium/build-document-transport.mjs "$evidence/transport"
  run combined-ui-fixture 180 bash -c 'set -e; mkdir -p "$1/combined-test/protected-workspace/test-fixtures"; slides/node_modules/.bin/tsc --strict --noUnusedLocals --noUnusedParameters --isolatedModules --target ES2022 --module commonjs --moduleResolution node --lib ES2022,DOM,DOM.Iterable --rewriteRelativeImportExtensions --rootDir . --outDir "$1/combined-test/out" protected-workspace/test-fixtures/combined-ui-demo.ts protected-workspace/test-fixtures/sample-document-images.ts; cp protected-workspace/test-fixtures/test-combined-ui-demo.cjs protected-workspace/test-fixtures/test-formatting.cjs protected-workspace/test-fixtures/test-paragraph-format.cjs protected-workspace/test-fixtures/test-text-styles.cjs protected-workspace/test-fixtures/test-multi-format.cjs protected-workspace/test-fixtures/test-page-layout.cjs protected-workspace/test-fixtures/test-page-furniture.cjs protected-workspace/test-fixtures/test-workspace-serialization.cjs protected-workspace/test-fixtures/test-office-actions.cjs protected-workspace/test-fixtures/test-office-icons.cjs protected-workspace/test-fixtures/test-sample-document-images.cjs "$1/combined-test/protected-workspace/test-fixtures/"; node --test "$1/combined-test/protected-workspace/test-fixtures/"*.cjs; node protected-workspace/test-fixtures/build-combined-ui-demo.mjs "$1/combined-ui.html"' _ "$evidence"
  run document-graph 120 slides/node_modules/.bin/tsc --strict --noUnusedLocals --noUnusedParameters --noFallthroughCasesInSwitch --isolatedModules --target ES2022 --module ESNext --moduleResolution bundler --lib ES2022,DOM,DOM.Iterable --allowImportingTsExtensions --noEmit type/src/protected-flow.ts
  run graphical-build 600 node slides/build-protected-qualification.mjs "$evidence/graphical"
else
  record receipt-validation 'NOT RUN'; record fixture-bootstrap 'NOT RUN'; record model-slides 'NOT RUN'; record model-canvas 'NOT RUN'; record page-breaks 'NOT RUN'; record text-profile 'NOT RUN'; record model-store 'NOT RUN'; record model-type 'NOT RUN'; record review-controller 'NOT RUN'; record transport-build 'NOT RUN'; record combined-ui-fixture 'NOT RUN'; record document-graph 'NOT RUN'; record graphical-build 'NOT RUN'
fi
if passed combined-ui-fixture; then
  run browser-combined-workspace 180 env BENTO_COMBINED_HTML="$evidence/combined-ui.html" BENTO_COMBINED_EVIDENCE="$evidence" python3 protected-workspace/test-fixtures/chromium/browser-combined-workspace.py
else record browser-combined-workspace 'NOT RUN'; fi
run classical-boundary 120 bash -c 'cd protected-workspace/opentdfbridge && go test -v classical_boundary_test.go'
run pq-wrap-shape 120 bash -c 'cd protected-workspace/opentdfbridge && go test -v pq_wrap_shape.go pq_wrap_shape_test.go'
run native-build 300 bash -c 'cd protected-workspace/opentdfbridge && go test -c -o "$1" chromium_messaging.go chromium_roles_fixture_test.go graphical_bridge.go published_host.go published_host_test.go workspace_creation.go revision_persistence.go document_review.go text_profile.go host_catalog.go inventory.go inventory_snapshot.go scoped_channel.go stream_channel.go stream_transfer.go' _ "$evidence/native-roles"
run native-documents 300 bash -c 'cd protected-workspace/opentdfbridge && go test -race -v -run "^(TestText|TestPublished|TestComment|TestReview|TestTracked|TestScopedReview|TestScopedChange|TestScopedDocument)" published_host.go published_host_test.go workspace_creation.go revision_persistence.go document_review.go document_review_test.go document_review_persistence_test.go document_channel_persistence_test.go mixed_workspace_test.go portable_source.go portable_source_test.go portable_closure.go portable_closure_test.go portable_canonical_test.go portable_decoder_test.go portable_authority_test.go portable_signature_test.go portable_manifest_test.go portable_object_test.go text_object_parts.go text_object_parts_test.go slide_object_parts.go slide_object_parts_test.go object_plan.go object_plan_test.go object_binding.go object_binding_test.go object_stage.go object_stage_test.go object_blob.go object_blob_test.go object_refs.go object_refs_test.go object_publish.go object_publish_test.go object_recover.go object_recover_test.go object_operation.go object_operation_test.go text_profile.go text_profile_test.go text_unicode_test.go text_paragraph_test.go text_styles_test.go text_page_test.go text_furniture_test.go host_catalog.go inventory.go inventory_snapshot.go scoped_channel.go stream_channel.go stream_transfer.go'
run inspector-build 120 env TSC="$bento/slides/node_modules/.bin/tsc" node protected-workspace/test-fixtures/chromium/build-real-inspector.mjs "$evidence/inspector"
if passed native-build && passed inspector-build; then
  run native-roles 180 env BENTO_INSPECTOR_BUILD="$evidence/inspector" BENTO_CHROMIUM_ROLES="$evidence/native-roles" node --test protected-workspace/test-fixtures/chromium/test-real-roles.mjs
else record native-roles 'NOT RUN'; fi
if passed native-build && passed transport-build; then
  run node-native-transport 90 node protected-workspace/test-fixtures/chromium/node-document-transport.mjs "$evidence/transport" "$evidence/native-roles"
  run browser-transport 120 env BENTO_TRANSPORT_BUILD="$evidence/transport" BENTO_CHROMIUM_ROLES="$evidence/native-roles" python3 protected-workspace/test-fixtures/chromium/browser-document-transport.py
else record node-native-transport 'NOT RUN'; record browser-transport 'NOT RUN'; fi
if passed native-build && passed graphical-build; then
  run browser-roles 180 env BENTO_GRAPHICAL_BUILD="$evidence/graphical" BENTO_CHROMIUM_ROLES="$evidence/native-roles" python3 protected-workspace/test-fixtures/chromium/browser-real-roles.py
else record browser-roles 'NOT RUN'; fi
# Use the approved Forge Nix environment (source its shell-env beforehand
# if using nix-portable); require its real sandbox, never enable fallback.
if command -v nix >/dev/null && nix show-config --json 2> "$evidence/nix-config.log" | python3 -c 'import json,sys; c=json.load(sys.stdin); s={k:c[k]["value"] for k in ("sandbox","sandbox-fallback")}; print(json.dumps(s)); sys.exit(0 if s=={"sandbox":True,"sandbox-fallback":False} else 1)' > "$evidence/nix-sandbox.json"; then
  export FORGE_QUAL_ROOT="$forge" BENTO_QUAL_ROOT="$bento"
  run headless-build 1800 nix build --offline --impure --no-write-lock-file --out-link "$evidence/headless" --expr 'let f = builtins.getFlake ("git+file://" + builtins.getEnv "FORGE_QUAL_ROOT"); pkgs = import f.inputs.nixpkgs { system = builtins.currentSystem; }; in (import ((builtins.getEnv "BENTO_QUAL_ROOT") + "/protected-workspace/nix/headless-probe.nix") { inherit pkgs; }).qualification'
  if passed headless-build; then
    if timeout --kill-after=10s 90 "$evidence/headless/bin/bento-headless-qualify" > "$evidence/headless-isolation.log" 2>&1 && grep -Fq -- '--- PASS: TestRendererLiveIsolation/normal' "$evidence/headless-isolation.log" && grep -Fq -- '--- PASS: TestRendererLiveIsolation/cancel' "$evidence/headless-isolation.log" && grep -Fq -- '--- PASS: TestProbeUnsandboxedNegative' "$evidence/headless-isolation.log"; then record headless-isolation PASS; else record headless-isolation FAIL; fi
  else record headless-isolation 'NOT RUN'; fi
else record headless-build 'NOT RUN'; record headless-isolation 'NOT RUN'; fi
# A successful synthetic run still does not qualify real KAS, PQ-only
# cryptography, installed GUI confinement, or an image/release.
record live-KAS 'NOT RUN'; record PQ-only 'NOT RUN'; record production-display 'NOT RUN'; record preview-admission 'NOT RUN'
for gate in receipt-validation fixture-bootstrap model-slides model-canvas page-breaks text-profile model-store model-type review-controller native-documents transport-build node-native-transport browser-transport combined-ui-fixture browser-combined-workspace document-graph graphical-build classical-boundary pq-wrap-shape native-build inspector-build native-roles browser-roles headless-build headless-isolation; do
  passed "$gate" || fail "synthetic component gates incomplete; see $summary"
done
printf 'Synthetic component gates PASS; NOT a release or preview admission.\n'
