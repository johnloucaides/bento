#!/usr/bin/env bash
set -euo pipefail
out="$1"
candidate="$2"
mkdir -p "$out/lab-qa"
# This runs in Docker RUN --network=none. Do not infer isolation from the
# instruction alone: require only loopback plus negative direct TCP canaries.
python3 - "$out/lab-qa/os-isolation.json" <<'PY'
import errno,json,os,socket,sys
from pathlib import Path
r={"scope":"Docker build network namespace, before Chromium test","interfaces":None,"routes":None,"canaries":[],"observation_errors":[]}
try:
    r["interfaces"]=sorted(name for _,name in socket.if_nameindex())
except OSError as e:
    r["observation_errors"].append("interface enumeration: "+str(e))
try:
    r["routes"]=Path("/proc/net/route").read_text()
except OSError as e:
    r["observation_errors"].append("route table: "+str(e))
for family,addr in [(socket.AF_INET,("192.0.2.1",443)),(socket.AF_INET6,("2001:db8::1",443,0,0))]:
    try:
        with socket.socket(family,socket.SOCK_STREAM) as s:
            s.settimeout(1)
            s.connect(addr)
        r["canaries"].append({"address":addr[0],"blocked":False})
    except OSError as e:
        r["canaries"].append({"address":addr[0],"errno":e.errno,"blocked":e.errno in (errno.ENETUNREACH,errno.EHOSTUNREACH,errno.EAFNOSUPPORT,errno.EADDRNOTAVAIL,errno.EPROTONOSUPPORT)})
r["namespace_check"]="INCONCLUSIVE" if r["interfaces"] is None or r["routes"] is None else "PASS" if r["interfaces"]==["lo"] and len(r["routes"].strip().splitlines())==1 and all(x["blocked"] for x in r["canaries"]) else "FAIL"
Path(sys.argv[1]).write_text(json.dumps(r,indent=2))
print(json.dumps(r,indent=2))
PY
if [[ ! -s "$candidate/lab.bento.html" ]]; then
  echo "Isolated test skipped: no passing candidate."
  exit 0
fi
if ! python3 -c 'import json,sys;assert json.load(open(sys.argv[1]))["namespace_check"]=="PASS"' "$out/lab-qa/os-isolation.json"; then
  echo "Isolated test skipped: network namespace check failed."
  exit 0
fi
evidence="$(mktemp -d)"
chown node:node "$evidence"
set +e
timeout 10m runuser -u node -- /opt/qa/bin/python /work/bento-tools/terminal/verify-lab.py "$candidate/lab.bento.html" "$evidence/qa" --bundle-dir "$candidate/qa-fixtures"
rc=$?
set -e
if [[ -s "$evidence/qa/lab-report.json" ]]; then
  cp "$evidence/qa/lab-report.json" "$out/lab-qa/isolated-browser-report.json"
fi
if [[ -s "$evidence/qa/linux-running.png" ]]; then
  cp "$evidence/qa/linux-running.png" "$out/lab-qa/isolated-linux.png"
fi
python3 - "$out/lab-qa/os-isolation.json" "$rc" <<'PY'
import json,sys
p=sys.argv[1]
r=json.load(open(p));r["browser_exit_code"]=int(sys.argv[2]);r["isolated_browser_test"]="PASS" if r["browser_exit_code"]==0 else "FAIL"
open(p,"w").write(json.dumps(r,indent=2))
print(json.dumps(r,indent=2))
PY
rm -rf "$evidence"
