#!/usr/bin/env bash
# Discovery only: a deliberately wrong FOD hash must fail, then a new
# invocation with the discovered hash must succeed and match its NAR hash.
set -euo pipefail
if [[ $# != 2 ]]; then echo 'usage: discover-candidate-hashes.sh FORGE_ROOT NEW_EVIDENCE_DIR' >&2; exit 2; fi
if [[ $(id -u) == 0 ]]; then echo 'approved unprivileged test account required' >&2; exit 2; fi
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
export FORGE_ROOT=$(cd -- "$1" && pwd -P)
export CANDIDATE_RECIPE="$here/candidate.nix"
expected=e8c9d0e1d35ac50e027cec3a95bfaeaa29fa69ce
[[ $(git -C "$FORGE_ROOT" rev-parse HEAD) == "$expected" && -z $(git -C "$FORGE_ROOT" status --porcelain --untracked-files=all) ]] || { echo 'wrong or dirty Forge checkout' >&2; exit 2; }
[[ $(git hash-object "$FORGE_ROOT/flake.lock") == aa7c7bf16dec1877a73cbfb23a4be04f94e084fe ]] || { echo 'unexpected Forge lock' >&2; exit 2; }
command -v nix >/dev/null; command -v python3 >/dev/null
umask 077
mkdir -- "$2"; evidence=$(cd -- "$2" && pwd -P)
export GOTOOLCHAIN=local GOWORK=off NO_COLOR=1
export SOURCE_HASH='' SERVICE_VENDOR_HASH='' CLI_VENDOR_HASH=''
{ printf 'forge=%s\n' "$expected"; nix --version; sha256sum "$FORGE_ROOT/flake.lock" "$CANDIDATE_RECIPE" "$here/parse-hash-probe.py"; } > "$evidence/identity.log"
python3 "$here/test-hash-probe.py" > "$evidence/parser-tests.log" 2>&1
expr='let f = builtins.getFlake ("git+file://" + builtins.getEnv "FORGE_ROOT"); pkgs = import f.inputs.nixpkgs { system = "x86_64-linux"; }; read = name: let v = builtins.getEnv name; in if v == "" then null else v; in (import (builtins.getEnv "CANDIDATE_RECIPE") { inherit pkgs; forgeRoot = builtins.getEnv "FORGE_ROOT"; sourceHash = read "SOURCE_HASH"; serviceVendorHash = read "SERVICE_VENDOR_HASH"; cliVendorHash = read "CLI_VENDOR_HASH"; discovery = builtins.getEnv "DISCOVERY_TARGET"; }).probe'
opts=(--impure --no-link --print-out-paths --option sandbox true --option sandbox-fallback false --option builders '')
probe() {
 local target=$1 var=$2 drv hash out
 export DISCOVERY_TARGET=$target
 drv=$(nix eval --impure --raw --expr "($expr).drvPath")
 [[ $drv =~ ^/nix/store/[a-z0-9]{32}-[^/[:space:]]+\.drv$ ]]
 printf '%s\n' "$drv" > "$evidence/$target.drv"
 if nix build "${opts[@]}" --expr "$expr" > "$evidence/$target.discovery.path" 2> "$evidence/$target.discovery.log"; then
  echo 'placeholder unexpectedly built successfully' >&2; return 1
 fi
 hash=$(python3 "$here/parse-hash-probe.py" "$drv" "$evidence/$target.discovery.log")
 export "$var=$hash"
 nix build "${opts[@]}" --expr "$expr" > "$evidence/$target.verified.path" 2> "$evidence/$target.verified.log"
 out=$(cat "$evidence/$target.verified.path")
 [[ $out =~ ^/nix/store/[a-z0-9]{32}-[^/[:space:]]+$ && -d $out ]]
 [[ $(nix hash path --type sha256 --sri "$out") == "$hash" ]] || { echo 'recursive output hash mismatch' >&2; return 1; }
 printf '%s\t%s\n' "$var" "$hash" >> "$evidence/hashes.tsv"
 printf '%s\tPASS\n' "$target" >> "$evidence/results.tsv"
}
probe source SOURCE_HASH
probe service SERVICE_VENDOR_HASH
# CLI discovery only receives the verified source; do not expose the service hash.
export SERVICE_VENDOR_HASH=''
probe cli CLI_VENDOR_HASH
printf 'CANDIDATE_HASH_DISCOVERY_PASS\n' > "$evidence/verdict"
