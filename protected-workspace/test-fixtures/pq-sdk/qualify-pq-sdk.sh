#!/usr/bin/env bash
# Qualification only: use approved exact upstream checkouts, locked cached
# modules and Go >=1.26.11. Never install or modify a deployed service.
set -euo pipefail
if [[ $# != 3 ]]; then echo 'usage: bash qualify-pq-sdk.sh PINNED_PLATFORM_ROOT CANDIDATE_PLATFORM_ROOT NEW_EVIDENCE_DIRECTORY' >&2; exit 2; fi
if [[ $(id -u) == 0 ]]; then echo 'run as an approved unprivileged test account' >&2; exit 2; fi
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
old=$(cd -- "$1" && pwd -P); new=$(cd -- "$2" && pwd -P)
check_source() {
 local root=$1 commit=$2 client=$3
 [[ $(git -C "$root" rev-parse HEAD) == "$commit" && -z $(git -C "$root" status --porcelain --untracked-files=all) ]] || { echo 'wrong or dirty upstream checkout' >&2; return 1; }
 [[ $(git hash-object "$root/sdk/kas_client.go") == "$client" ]] || { echo 'unexpected SDK client blob' >&2; return 1; }
}
check_source "$old" 9d79df1a012cffa1cd389c3faf73fb99b576b884 b9c0374f9918e19118d5a240da64d3c63133fc22
check_source "$new" 5d54dfe16352f85a5a6e632784bec5cc3b603d59 3aaf6dcfa7b1d1e0f95d70bb9c84b816607ff9f2
# Check the actual matched release rather than building a mixed workspace.
[[ $(git hash-object "$new/sdk/go.mod") == 8d547dee5200ea76f848d4756f0a23409a24bedb ]]
[[ $(git hash-object "$new/service/go.mod") == aa9d50a88f1c7658cfaadd77368c6f0a82bd1db1 ]]
[[ $(git hash-object "$new/service/kas/access/rewrap.go") == fb0d9ab81c23824546207b27ee679b7aa15c888c ]]
[[ $(git hash-object "$new/sdk/schema/manifest.schema.json") == ab094875c7767b864c0956d8e3c5727225d1cfeb ]]
[[ $(git hash-object "$new/sdk/schema/manifest-lax.schema.json") == 386c41d022029f97248a6f5a3c951701ae1820ec ]]
export GOTOOLCHAIN=local GOWORK=off GOPROXY=off GOFLAGS='' GOENV=off
unset GONOSUMDB GOPRIVATE GONOPROXY GOINSECURE
# Use the operator-approved Go binary on PATH. No dependency fetching.
mkdir -- "$3"; evidence=$(cd -- "$3" && pwd -P)
work=$(mktemp -d); trap 'rm -rf -- "$work"' EXIT
{ go version; printf 'pinned=%s\ncandidate=%s\n' "$(git -C "$old" rev-parse HEAD)" "$(git -C "$new" rev-parse HEAD)"; } > "$evidence/identity.log"
for role in pinned candidate; do
 if [[ $role == pinned ]]; then src=$old; else src=$new; fi
 mkdir "$work/$role"
 git -C "$src" archive HEAD | tar -x -C "$work/$role"
 fixture="$work/$role/sdk/forge_pq_rewrap_qualification_test.go"
 [[ ! -e $fixture ]]
 if [[ $role == pinned ]]; then
  sed -e 's/const forgeExpectPinnedFailure = false/const forgeExpectPinnedFailure = true/' -e 's/\.handleKeyResponse(/.handleRSAKeyResponse(/g' "$here/pq_rewrap_regression.go.txt" > "$fixture"
 else cp "$here/pq_rewrap_regression.go.txt" "$fixture"; fi
done
run() {
 local name=$1 dir=$2; shift 2
 if (cd "$dir" && timeout 600 "$@") > "$evidence/$name.log" 2>&1; then printf '%s\tPASS\n' "$name" >> "$evidence/results.tsv"; else printf '%s\tFAIL\n' "$name" >> "$evidence/results.tsv"; return 1; fi
}
# A generic failing build or missing test is never a reproduced defect.
run pinned-regression "$work/pinned/sdk" go test -mod=readonly -count=1 -v -run '^TestForgePQRewrapRegression$' .
grep -q 'FORGE_PINNED_RSA_TYPE_ASSERTION_REPRODUCED' "$evidence/pinned-regression.log" || { printf 'pinned-marker\tFAIL\n' >> "$evidence/results.tsv"; exit 1; }
run candidate-regression "$work/candidate/sdk" go test -mod=readonly -race -count=1 -v -run '^TestForgePQRewrapRegression$' .
grep -q 'FORGE_CANDIDATE_PQ_REWRAP_REGRESSION_PASS' "$evidence/candidate-regression.log" || { printf 'candidate-marker\tFAIL\n' >> "$evidence/results.tsv"; exit 1; }
run candidate-upstream "$work/candidate/sdk" go test -mod=readonly -race -count=1 -v -run '^(Test_processAsymResponse|Test_handleKEMKeyResponse_RejectsRSASessionKey|TestCreateTDFKeyAccessTypesPassSchemaValidation)$' .
for test in Test_processAsymResponse Test_handleKEMKeyResponse_RejectsRSASessionKey TestCreateTDFKeyAccessTypesPassSchemaValidation; do grep -Fq -- "--- PASS: $test (" "$evidence/candidate-upstream.log" || { printf 'upstream-marker\tFAIL\n' >> "$evidence/results.tsv"; exit 1; }; done
# Service audit unit test, not a running KAS or authenticated rewrap.
run candidate-audit "$work/candidate/service" go test -mod=readonly -race -count=1 -v -run '^TestCreateRewrapAuditEventHappyPath$' ./logger/audit
grep -Fq -- '--- PASS: TestCreateRewrapAuditEventHappyPath (' "$evidence/candidate-audit.log" || { printf 'audit-marker\tFAIL\n' >> "$evidence/results.tsv"; exit 1; }
printf 'SOURCE_UNIT_QUALIFICATION_PASS\n' > "$evidence/verdict"
