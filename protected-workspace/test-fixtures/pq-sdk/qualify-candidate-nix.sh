#!/usr/bin/env bash
# Isolated candidate package build. No deployment, activation or hash discovery.
set -euo pipefail
if [[ $# != 5 ]]; then echo 'usage: qualify-candidate-nix.sh FORGE_ROOT SOURCE_HASH SERVICE_VENDOR_HASH CLI_VENDOR_HASH NEW_EVIDENCE_DIR' >&2; exit 2; fi
if [[ $(id -u) == 0 ]]; then echo 'approved unprivileged test account required' >&2; exit 2; fi
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
export FORGE_ROOT=$(cd -- "$1" && pwd -P)
export CANDIDATE_RECIPE="$here/candidate.nix"
export SOURCE_HASH=$2 SERVICE_VENDOR_HASH=$3 CLI_VENDOR_HASH=$4
expected=e8c9d0e1d35ac50e027cec3a95bfaeaa29fa69ce
[[ $(git -C "$FORGE_ROOT" rev-parse HEAD) == "$expected" && -z $(git -C "$FORGE_ROOT" status --porcelain --untracked-files=all) ]] || { echo 'wrong or dirty Forge checkout' >&2; exit 2; }
[[ $(git hash-object "$FORGE_ROOT/flake.lock") == aa7c7bf16dec1877a73cbfb23a4be04f94e084fe ]] || { echo 'unexpected Forge lock' >&2; exit 2; }
for h in "$SOURCE_HASH" "$SERVICE_VENDOR_HASH" "$CLI_VENDOR_HASH"; do
 [[ $h =~ ^sha256-[A-Za-z0-9+/]{43}=$ && $h != sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= ]] || { echo 'verified non-placeholder SRI hashes required' >&2; exit 2; }
done
command -v nix >/dev/null; command -v go >/dev/null; command -v python3 >/dev/null
umask 077
mkdir -- "$5"; evidence=$(cd -- "$5" && pwd -P)
export GOTOOLCHAIN=local GOWORK=off
{ printf 'forge=%s\nsource=%s\nserviceVendor=%s\ncliVendor=%s\n' "$expected" "$SOURCE_HASH" "$SERVICE_VENDOR_HASH" "$CLI_VENDOR_HASH"; nix --version; go version; sha256sum "$FORGE_ROOT/flake.lock" "$CANDIDATE_RECIPE" "$here/check-build-info.py"; } > "$evidence/identity.log"
# This selects the locked nixpkgs input; it is not evaluation of the full
# Forge image/overlay graph. The reviewed hardening helper is imported by recipe.
expr='let f = builtins.getFlake ("git+file://" + builtins.getEnv "FORGE_ROOT"); pkgs = import f.inputs.nixpkgs { system = "x86_64-linux"; }; candidate = import (builtins.getEnv "CANDIDATE_RECIPE") { inherit pkgs; forgeRoot = builtins.getEnv "FORGE_ROOT"; sourceHash = builtins.getEnv "SOURCE_HASH"; serviceVendorHash = builtins.getEnv "SERVICE_VENDOR_HASH"; cliVendorHash = builtins.getEnv "CLI_VENDOR_HASH"; }; in builtins.getAttr (builtins.getEnv "CANDIDATE_ATTR") candidate'
python3 "$here/test-build-info.py" > "$evidence/checker-tests.log" 2>&1
for name in opentdf otdfctl; do
 export CANDIDATE_ATTR=$name
 if ! nix build --impure --no-link --print-out-paths --option sandbox true --option sandbox-fallback false --option builders '' --expr "$expr" > "$evidence/$name.path" 2> "$evidence/$name.build.log"; then
  printf '%s\tFAIL\n' "$name" >> "$evidence/results.tsv"; exit 1
 fi
 out=$(cat "$evidence/$name.path")
 [[ $out =~ ^/nix/store/[a-z0-9]{32}-[^/[:space:]]+$ && -x $out/bin/$name ]] || { echo 'invalid candidate output' >&2; exit 1; }
 go version -m "$out/bin/$name" > "$evidence/$name.build-info"
 python3 "$here/check-build-info.py" "$name" "$evidence/$name.build-info" > "$evidence/$name.check.log" || { printf '%s\tFAIL\n' "$name" >> "$evidence/results.tsv"; exit 1; }
 nix path-info --json -r "$out" > "$evidence/$name.closure.json"
 sha256sum "$out/bin/$name" > "$evidence/$name.sha256"
 printf '%s\tPASS\n' "$name" >> "$evidence/results.tsv"
done
printf 'CANDIDATE_PACKAGE_METADATA_PASS\n' > "$evidence/verdict"
