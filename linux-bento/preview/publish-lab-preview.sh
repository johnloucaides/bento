#!/usr/bin/env bash
set -euo pipefail
out="$1"
candidate="$2"
# Only the synthetic tested deck, never private presentation content.
# Failure keeps the baseline operational. Do not claim release qualification.
python3 - "$out" "$candidate" <<'PY'
import hashlib,json,pathlib,shutil,sys,tarfile
out,candidate=map(pathlib.Path,sys.argv[1:])
qa=out/"lab-qa"
status=json.loads((qa/"status.json").read_text())
report=json.loads((qa/"report.json").read_text())
expected={"editor_floating_terminal","no_automatic_guest_start","editor_configuration_saved","actual_ui_save","readonly_player_launcher","config_survives_actual_download","present_floating_terminal","serial_guest_banner","first_use_and_dependency","guest_nonroot_serial_shell","toggle_minimizes","toggle_restores","toggle_preserves_guest_state","back_to_slide_minimizes","frame_removed","guest_reset","serialized_title_preserved","transferred_lab_boot","normal_no_unexpected_requests","csp_canary_blocked","zero_page_errors","package_selection_saved","package_selection_survives_download","selected_packages_run_and_unselected_absent","optional_assets_downloaded","downloaded_assets_survive_save","downloadable_package_runs","alpine_download_save_boot","alpine_builtin_package_runs","built_in_default_remains_available","no_runtime_bundle_downloads","unselected_services_absent","service_bundles_acquired","service_selection_persists","guest_loopback_only","ssh_key_login_nonroot","ssh_host_key_format","ssh_wrong_host_key_rejected","git_push_over_ssh","git_daemon_clone","services_loopback_bind"}
checks=report.get("checks",{})
materials=[pathlib.Path("/guest-cache/guest-source-review.tar"),candidate/"source-review.tar"]
ready=status.get("exitCode")==0 and all(checks.get(k)=="PASS" for k in expected) and not report.get("error") and not report.get("page_errors") and not report.get("requests") and not report.get("websockets") and (candidate/"lab.bento.html").is_file() and all(p.is_file() for p in materials)
iso=qa/"os-isolation.json"
status["osIsolation"]=json.loads(iso.read_text()) if iso.exists() else "NOT TESTED"
status["releaseQualified"]=False
status["guestPublished"]=False
status["note"]="Development preview withheld: functional tests or source materials missing."
if ready:
    # Require actual corresponding source archive entries, not just an inventory.
    with tarfile.open(materials[0]) as tar:
        names=tar.getnames()
        ready=any("linux-6.18.7.tar" in n for n in names) and any("busybox-" in n and ".tar" in n for n in names)
    with tarfile.open(materials[1]) as tar:
        names=tar.getnames()
        ready=ready and all(any(n.endswith(s) for n in names) for s in ("seabios-rel-1.16.2.tar.gz","seabios.config","fetch-and-build-seabios.sh","COPYING.LESSER","musl-1.2.5.tar.gz","npm-notices.tar"))
if ready:
    shutil.copyfile(candidate/"lab.bento.html",out/"linux.bento.html")
    shutil.copyfile(candidate/"build-report.json",qa/"build-report.json")
    shutil.copytree(candidate/"bundles",out/"lab-bundles")
    shutil.copyfile(materials[0],qa/"guest-source.tar")
    shutil.copyfile(materials[1],qa/"third-party-source.tar")
    status["guestPublished"]=True
    status["note"]="Development preview only. Functional tests passed; source materials included. Full license/compliance review and production isolation not certified."
    status["sha256"]=hashlib.file_digest(open(out/"linux.bento.html","rb"),"sha256").hexdigest()
    print("PUBLISHED DEVELOPMENT PREVIEW",status["sha256"])
    review=json.loads((qa/"source-review.json").read_text())
    review["publication"]="DEVELOPMENT PREVIEW WITH SOURCE MATERIALS; review incomplete"
    (qa/"source-review.json").write_text(json.dumps(review,indent=2))
else:
    raise SystemExit("REFUSING UPGRADE: functional or source archive check failed; retain existing deployed preview")
(qa/"status.json").write_text(json.dumps(status,indent=2))
print(json.dumps(status,indent=2))
PY
# Never link to a missing candidate.
if [[ -s "$out/linux.bento.html" ]]; then
  sed -i 's|<!--LINUX_PREVIEW-->|<li><strong><a href="/linux.bento.html">Open presentation with Linux terminal</a></strong> — click the semi-transparent terminal icon on the first slide.</li><li><a href="/download/linux.bento.html">Download Linux-enabled HTML</a></li><li><a href="/lab-qa/guest-source.tar">Guest corresponding source materials</a> · <a href="/lab-qa/third-party-source.tar">Third-party source and notices</a></li>|' "$out/index.html"
else
  sed -i 's|<!--LINUX_PREVIEW-->|<li>Linux-enabled download unavailable in this build. See the Linux status report.</li>|' "$out/index.html"
fi
