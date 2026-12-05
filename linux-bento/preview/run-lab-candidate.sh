#!/usr/bin/env bash
set -euo pipefail
out="$1"
work="$(mktemp -d /tmp/bento-lab-build.XXXXXX)"
chown node:node "$work"
# Preserve the working baseline even if this heavier candidate fails.
# Do not publicly distribute the guest until license/source and assurance gates are reviewed.
set +e
timeout 30m runuser -u node -- bash /work/preview/build-lab-candidate.sh "$work"
rc=$?
set -e
mkdir -p "$out/lab-qa"
cp /guest-cache/kernel.config "$out/lab-qa/kernel.config"
if [[ -s "$work/evidence/lab-report.json" ]]; then
  cp "$work/evidence/lab-report.json" "$out/lab-qa/report.json"
else
  printf '{"checks":{},"error":"Linux candidate stopped before browser qualification"}\n' > "$out/lab-qa/report.json"
fi
if [[ -s "$work/assets/observed.json" ]]; then cp "$work/assets/observed.json" "$out/lab-qa/observed-inputs.json"; fi
if [[ -s "$work/evidence/linux-running.png" ]]; then cp "$work/evidence/linux-running.png" "$out/lab-qa/linux-running.png"; fi
printf '{"exitCode":%d,"guestPublished":false,"releaseQualified":false,"osIsolation":"NOT TESTED","note":"See build logs; guest distribution held pending source/licensing review"}\n' "$rc" > "$out/lab-qa/status.json"
# Publish only a bounded inventory of source evidence, not private source files.
python3 /work/preview/source-review.py /guest-cache/guest-source-review.tar "$work/source-review.tar" "$out/lab-qa/source-review.json"
cat "$out/lab-qa/source-review.json"
cat "$out/lab-qa/status.json"
cat "$out/lab-qa/report.json"
if [[ -s "$work/source-review.tar" ]]; then
  mkdir -p /candidate
  cp "$work/source-review.tar" /candidate/source-review.tar
fi
if [[ "$rc" == 0 && -s "$work/lab.bento.html" ]]; then
  mkdir -p /candidate
  cp "$work/lab.bento.html" /candidate/lab.bento.html
  cp "$work/lab.bento.html.report.json" /candidate/build-report.json
  cp -a "$work/bundles" "$work/qa-fixtures" /candidate/
  chown -R node:node /candidate
fi
rm -rf "$work"
