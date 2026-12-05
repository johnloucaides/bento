#!/usr/bin/env bash
set -euo pipefail
if [[ $# != 2 ]]; then echo 'Usage: bash change-review/hardening/build-review-shell.sh /path/to/clean-pinned-fork /path/to/new-output-directory' >&2; exit 2; fi
here="$(cd "$(dirname "$0")" && pwd)"
src="$(realpath "$1")"
out="$(realpath -m "$2")"
[[ ! -e "$out" ]] || { echo 'Output already exists' >&2; exit 1; }
node "$here/patch-net.mjs" "$src"
node "$here/../version-control/patch-editor.mjs" "$src" offline
(cd "$src/slides" && npm ci --offline --no-audit --no-fund && npm run build:single)
mkdir -p "$out"
cp "$src/slides/dist-single/Bento_Slides.bento.html" "$out/Bento_Slides.bento.html"
node - "$out" <<'NODE'
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const dir=process.argv[2],shell=fs.readFileSync(path.join(dir,'Bento_Slides.bento.html'));
fs.writeFileSync(path.join(dir,'shell-pin.json'),JSON.stringify({version:'v1.3.0',profile:'offline',sourceCommit:'aa5b6405a9c4e61964825abd2071f6aa3c35e2f1',sha256:crypto.createHash('sha256').update(shell).digest('hex'),qualification:'fork compatibility candidate; not yet qualified'},null,2));
NODE
