#!/usr/bin/env bash
set -euo pipefail
if [[ $# != 2 && $# != 3 ]]; then echo 'Usage: bash build-offline-shell.sh /path/to/clean-bento-checkout /path/to/new-output-directory [reviewed-frame.html]' >&2; exit 2; fi
here="$(cd "$(dirname "$0")" && pwd)"
src="$(realpath "$1")"
out="$(realpath -m "$2")"
[[ ! -e "$out" ]] || { echo 'Output already exists' >&2; exit 1; }
node "$here/patch-net.mjs" "$src"
profile=offline
if [[ $# == 3 ]]; then
  node "$here/../terminal/patch-sources.mjs" "$src" "$3"
  profile=terminal
fi
# Populate the npm cache separately, before running inside an OS network sandbox.
(cd "$src/slides" && npm ci --offline --no-audit --no-fund && npm run build:single)
mkdir -p "$out"
cp "$src/slides/dist-single/Bento_Slides.bento.html" "$out/Bento_Slides.bento.html"
node - "$out" "$profile" <<'NODE'
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const dir=process.argv[2],shell=fs.readFileSync(path.join(dir,'Bento_Slides.bento.html'));
fs.writeFileSync(path.join(dir,'shell-pin.json'),JSON.stringify({version:'v1.3.0',profile:process.argv[3],sourceCommit:'aa5b6405a9c4e61964825abd2071f6aa3c35e2f1',sha256:crypto.createHash('sha256').update(shell).digest('hex'),qualification:'local candidate; NOT TESTED'},null,2));
NODE
