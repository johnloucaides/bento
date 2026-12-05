"""Candidate Linux lab qualification. Run under independently egress-denied OS policy."""
import argparse, json, re, shutil, tempfile, time
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("deck",type=Path)
    ap.add_argument("evidence",type=Path)
    ap.add_argument("--bundle-dir",type=Path,required=True)
    ap.add_argument("--chromium",default="/usr/bin/chromium")
    a=ap.parse_args()
    out=a.evidence.resolve()
    out.mkdir(parents=True,exist_ok=False)
    r={"checks":{},"requests":[],"websockets":[],"page_errors":[],"os_isolation":"NOT TESTED by runner"}
    checks=r["checks"]
    manifest=json.loads((a.bundle_dir/"downloads.json").read_text())
    fixture_paths={m["url"]:a.bundle_dir/("alpine.tar.gz" if k=="alpine" else m["url"].split("/")[-1]) for k,m in manifest.items()}
    permit_downloads=False
    r["explicit_editor_downloads"]=[]
    def require(name,ok):
        checks[name]="PASS" if ok else "FAIL"
        if not ok: raise AssertionError(name)
    try:
        with tempfile.TemporaryDirectory() as td, sync_playwright() as p:
            root=Path(td)
            source=root/"deck.bento.html"
            shutil.copyfile(a.deck,source)
            target=root/"transfer"/"saved.bento.html"
            target.parent.mkdir()
            player=root/"player.bento.html"
            allowed={source.as_uri(),target.as_uri(),player.as_uri()}
            browser=p.chromium.launch(executable_path=a.chromium,headless=True,args=["--disable-background-networking","--disable-component-update"])
            def context():
                ctx=browser.new_context(accept_downloads=True,viewport={"width":1440,"height":900})
                def route(x):
                    u=x.request.url
                    if permit_downloads and u in fixture_paths:
                        r["explicit_editor_downloads"].append(u)
                        x.fulfill(path=str(fixture_paths[u]),headers={"Access-Control-Allow-Origin":"*","Content-Type":"application/octet-stream"})
                    elif u in allowed or urlsplit(u).scheme in ("data","blob","about"):
                        x.continue_()
                    else:
                        r["requests"].append(u)
                        x.abort("blockedbyclient")
                def ws(x):
                    r["websockets"].append(x.url)
                    x.close()
                ctx.add_init_script("Object.defineProperty(window, 'showSaveFilePicker', {value: undefined, configurable: true})")
                ctx.route("**/*",route)
                ctx.route_web_socket("**/*",ws)
                return ctx
            def open_deck(ctx,file):
                page=ctx.new_page()
                page.on("pageerror",lambda e:r["page_errors"].append(str(e)))
                page.on("console",lambda m:r.setdefault("console_errors",[]).append(m.text[:1000]) if m.type=="error" and len(r.get("console_errors",[]))<30 else None)
                page.on("dialog",lambda d:d.accept() if d.type=="confirm" and d.message.startswith("Start this offline Linux lab?") else d.dismiss())
                page.goto(file.as_uri(),timeout=30000)
                page.wait_for_function("window.bento?.doc && document.querySelector('.ed-title')",timeout=30000)
                return page
            # Frame.wait_for_function internally uses eval, forbidden by the frame CSP.
            # Direct DevTools function evaluation plus bounded host-side polling preserves CSP.
            def serial_wait(actual,token,timeout):
                deadline=time.monotonic()+timeout/1000
                while time.monotonic()<deadline:
                    d=actual.evaluate("()=>window.bentoLabDiagnostics?.() ?? null")
                    if d:
                        serial=d.get("serialTail","")
                        if token in serial: return
                        if "can't set groups" in serial or "BENTO_SETUP_FAILED" in serial or "BENTO_DROP_FAILED" in serial or "BENTO_SERVICE_FAILED" in serial:
                            raise AssertionError("Guest user/setup failure: "+serial[-1200:])
                    time.sleep(0.25)
                raise AssertionError("Serial token timeout: "+token)
            def start(page):
                page.get_by_role("button",name="Open Linux terminal",exact=True).click()
                iframe=page.frame_locator('iframe[title="Isolated Linux lab"]')
                iframe.locator(".xterm-helper-textarea").wait_for(state="attached",timeout=60000)
                # Wait for the guest's serial banner, not merely emulator construction.
                try:
                    actual=page.locator('iframe[title="Isolated Linux lab"]').element_handle().content_frame()
                    serial_wait(actual,"BENTO_SHELL_READY",120000)
                    checks["serial_guest_banner"]="PASS"
                except Exception:
                    try:
                        r["guest_status"]=iframe.locator("#status").inner_text(timeout=2000)
                        r["emulator_diagnostics"]=actual.evaluate("window.bentoLabDiagnostics?.()")
                        r["guest_terminal"]=iframe.locator(".xterm-rows").inner_text(timeout=2000)[-12000:]
                        page.screenshot(path=str(out/"linux-running.png"))
                    except Exception as diagnostic:
                        r["diagnostic_error"]=str(diagnostic)
                    raise
                iframe.locator(".xterm-helper-textarea").focus()
                return iframe
            def command(page,frame,cmd,expected):
                page.keyboard.type(cmd)
                page.keyboard.press("Enter")
                actual=page.locator('iframe[title="Isolated Linux lab"]').element_handle().content_frame()
                try:
                    serial_wait(actual,expected,60000)
                except Exception:
                    r["command_failure"]={"command":cmd,"expected":expected,"diagnostics":actual.evaluate("window.bentoLabDiagnostics?.()")}
                    page.screenshot(path=str(out/"linux-running.png"))
                    raise
            ctx=context()
            page=open_deck(ctx,source)
            page.get_by_role("button",name="Open Linux terminal",exact=True).wait_for(state="visible")
            checks["editor_floating_terminal"]="PASS"
            require("no_automatic_guest_start",page.locator('iframe[title="Isolated Linux lab"]').count()==0)
            page.locator('button[title="Configure offline dependencies and first-use setup"]').click()
            page.get_by_label("Install jq",exact=True).check()
            page.get_by_label("Install Lua",exact=True).check()
            page.get_by_label("Install SQLite",exact=True).check()
            page.get_by_label("Install tree",exact=True).check()
            page.get_by_label("Install tree",exact=True).uncheck()
            page.get_by_label("First-use shell script").fill("printf setup > /tmp/bento-first-use\n")
            page.get_by_label("Add offline dependency files").set_input_files({"name":"lab-helper","mimeType":"application/octet-stream","buffer":b"#!/bin/sh\nprintf 'DEPENDENCY_OK\\n'\n"})
            page.get_by_text("Dependencies embedded locally",exact=True).wait_for()
            page.get_by_role("button",name="Save Linux configuration",exact=True).click()
            cfg=page.evaluate("window.bento.doc.slides.flatMap(s=>s.elements).find(e=>e.app==='bento/linux-lab').doc")
            require("editor_configuration_saved",cfg["setup"]=="printf setup > /tmp/bento-first-use\n" and cfg["dependencies"][0]["name"]=="lab-helper")
            require("package_selection_saved",cfg["packages"]==["jq","lua","sqlite"])
            # Verify the actual portable download before spending time waiting for the guest.
            with page.expect_download(timeout=15000) as event:
                page.keyboard.press("Control+s")
            event.value.save_as(str(target))
            checks["actual_ui_save"]="PASS"
            serialized=target.read_text(encoding="utf-8")
            pattern=r'(<script type="application/bento\+json" id="bento-doc">)([\s\S]*?)(</script>)'
            match=re.search(pattern,serialized)
            if not match: raise AssertionError("portable data block missing")
            data=json.loads(match.group(2))
            data["readonly"]=True
            player.write_text(serialized[:match.start(2)]+json.dumps(data,ensure_ascii=True).replace("<","\\u003c")+serialized[match.end(2):],encoding="utf-8")
            ctx.close()
            ctx=context()
            view=ctx.new_page()
            view.goto(player.as_uri(),timeout=30000)
            view.get_by_role("button",name="Open Linux terminal",exact=True).wait_for(state="visible",timeout=30000)
            require("readonly_player_launcher",view.locator(".ed-title").count()==0 and view.locator('iframe[title="Isolated Linux lab"]').count()==0)
            view.close()
            page=open_deck(ctx,target)
            cfg=page.evaluate("window.bento.doc.slides.flatMap(s=>s.elements).find(e=>e.app==='bento/linux-lab').doc")
            require("config_survives_actual_download",cfg["setup"]=="printf setup > /tmp/bento-first-use\n" and cfg["dependencies"][0]["name"]=="lab-helper")
            require("package_selection_survives_download",cfg["packages"]==["jq","lua","sqlite"])
            page.keyboard.press("F5")
            page.wait_for_selector(".bento-present-overlay .reveal .slides > section",state="attached",timeout=10000)
            page.get_by_role("button",name="Open Linux terminal",exact=True).wait_for(state="visible")
            checks["present_floating_terminal"]="PASS"
            frame=start(page)
            command(page,frame,"uname -s; id","uid=1000")
            command(page,frame,"test -f /tmp/bento-first-use && lab-helper","DEPENDENCY_OK")
            checks["first_use_and_dependency"]="PASS"
            checks["guest_nonroot_serial_shell"]="PASS"
            command(page,frame,"jq -n '2+3' | grep -qx 5 && printf 'JQ_%s\\n' OK","JQ_OK")
            command(page,frame,"lua -e 'print(2+3)' | grep -qx 5 && printf 'LUA_%s\\n' OK","LUA_OK")
            command(page,frame,"sqlite3 :memory: 'select 2+3;' | grep -qx 5 && printf 'SQL_%s\\n' OK","SQL_OK")
            command(page,frame,"test ! -e /opt/bento-lab/packages/bin/tree && printf 'ABSENT_%s\\n' OK","ABSENT_OK")
            checks["selected_packages_run_and_unselected_absent"]="PASS"
            command(page,frame,"echo hello > /tmp/bento-lab-marker; printf 'MA%sR_OK\\n' RKE","MARKER_OK")
            page.get_by_role("button",name="Hide Linux terminal",exact=True).click()
            require("toggle_minimizes",page.locator('[data-bento-lab-panel]').is_hidden() and page.locator('iframe[title="Isolated Linux lab"]').count()==1)
            page.get_by_role("button",name="Resume Linux terminal",exact=True).click()
            require("toggle_restores",page.locator('[data-bento-lab-panel]').is_visible() and page.locator('iframe[title="Isolated Linux lab"]').count()==1)
            frame.locator(".xterm-helper-textarea").focus()
            command(page,frame,"test -f /tmp/bento-lab-marker && printf 'PRE%sVED\\n' SER","PRESERVED")
            checks["toggle_preserves_guest_state"]="PASS"
            page.get_by_role("button",name="Back to slide",exact=True).click()
            require("back_to_slide_minimizes",page.locator('[data-bento-lab-panel]').is_hidden())
            page.get_by_role("button",name="Resume Linux terminal",exact=True).click()
            page.screenshot(path=str(out/"linux-running.png"))
            page.get_by_role("button",name="Close / reset lab",exact=True).click()
            require("frame_removed",page.locator('iframe[title="Isolated Linux lab"]').count()==0)
            frame=start(page)
            # The token is output only if the guest file is absent; avoid echoing it verbatim in the command.
            command(page,frame,"test ! -e /tmp/bento-lab-marker && printf 'RE%sT_OK\\n' SE","RESET_OK")
            checks["guest_reset"]="PASS"
            page.get_by_role("button",name="Close / reset lab",exact=True).click()
            page.keyboard.press("Escape")
            page.locator(".ed-title").fill("Portable Linux qualification")
            page.locator(".ed-title").press("Tab")
            page.wait_for_function("window.bento.doc.title==='Portable Linux qualification'")
            target.write_text(page.evaluate("window.bento.serialize()"),encoding="utf-8")
            ctx.close()
            ctx=context()
            page=open_deck(ctx,target)
            require("serialized_title_preserved",page.evaluate("window.bento.doc.title")=="Portable Linux qualification")
            page.keyboard.press("F5")
            frame=start(page)
            command(page,frame,"id","uid=1000")
            checks["transferred_lab_boot"]="PASS"
            require("normal_no_unexpected_requests",not r["requests"] and not r["websockets"])
            actual=page.locator('iframe[title="Isolated Linux lab"]').element_handle().content_frame()
            canary=actual.evaluate("""async()=>{let violation=false;document.addEventListener('securitypolicyviolation',()=>violation=true,{once:true});let rejected=false;try{await fetch('https://bento-test.invalid/canary')}catch{rejected=true}await new Promise(r=>setTimeout(r,250));return {rejected,violation}}""")
            r["negative_canary"]=canary
            require("csp_canary_blocked",canary["rejected"] and canary["violation"])
            page.get_by_role("button",name="Close / reset lab",exact=True).click()
            require("zero_page_errors",not r["page_errors"])
            ctx.close()
            # Explicit editor acquisition uses pinned fixtures; no external connection.
            ctx=context()
            page=open_deck(ctx,source)
            permit_downloads=True
            page.locator('button[title="Configure offline dependencies and first-use setup"]').click()
            page.get_by_label("Linux distribution",exact=True).select_option("alpine")
            page.get_by_label("Install Zstandard",exact=True).check()
            page.get_by_label("Install jq",exact=True).check()
            page.get_by_role("button",name="Save Linux configuration",exact=True).click()
            page.get_by_role("button",name="Save Linux configuration",exact=True).wait_for(state="hidden",timeout=120000)
            require("optional_assets_downloaded",set(r["explicit_editor_downloads"])=={manifest[k]["url"] for k in ("alpine","zstd")})
            permit_downloads=False
            with page.expect_download(timeout=30000) as event:
                page.keyboard.press("Control+s")
            event.value.save_as(str(target))
            ctx.close()
            ctx=context()
            page=open_deck(ctx,target)
            cfg=page.evaluate("window.bento.doc.slides.flatMap(s=>s.elements).find(e=>e.app==='bento/linux-lab').doc")
            require("downloaded_assets_survive_save",cfg["distro"]=="alpine" and {x["id"] for x in cfg["downloaded"]}=={"alpine","zstd"} and all(x.get("encoding")=="b91-json" for x in cfg["downloaded"]))
            page.keyboard.press("F5")
            frame=start(page)
            command(page,frame,"test -s /etc/alpine-release && printf 'ALPINE_%s\\n' OK","ALPINE_OK")
            checks["alpine_download_save_boot"]="PASS"
            command(page,frame,"printf hello | zstd -qc | zstd -dqc | grep -qx hello && printf 'ZSTD_%s\\n' OK","ZSTD_OK")
            checks["downloadable_package_runs"]="PASS"
            command(page,frame,"jq -n '2+3' | grep -qx 5 && printf 'ALPINE_JQ_%s\\n' OK","ALPINE_JQ_OK")
            checks["alpine_builtin_package_runs"]="PASS"
            page.get_by_role("button",name="Close / reset lab",exact=True).click()
            page.keyboard.press("Escape")
            page.locator('button[title="Configure offline dependencies and first-use setup"]').click()
            page.get_by_label("Linux distribution",exact=True).select_option("buildroot")
            page.get_by_label("Install Zstandard",exact=True).uncheck()
            page.get_by_label("Install jq",exact=True).uncheck()
            page.get_by_role("button",name="Save Linux configuration",exact=True).click()
            page.get_by_role("button",name="Save Linux configuration",exact=True).wait_for(state="hidden",timeout=30000)
            page.keyboard.press("F5")
            frame=start(page)
            command(page,frame,"test ! -e /etc/alpine-release && test ! -e /opt/bento-lab/packages/bin/zstd && printf 'DEFAULT_%s\\n' OK","DEFAULT_OK")
            checks["built_in_default_remains_available"]="PASS"
            command(page,frame,"test ! -e /usr/bin/git && test ! -e /opt/bento-lab/packages/bin/dropbear && printf 'NO_SVC_%s\\n' OK","NO_SVC_OK")
            checks["unselected_services_absent"]="PASS"
            page.get_by_role("button",name="Close / reset lab",exact=True).click()
            page.keyboard.press("Escape")
            permit_downloads=True
            page.locator('button[title="Configure offline dependencies and first-use setup"]').click()
            page.get_by_label("Install Git server",exact=True).check()
            page.get_by_label("Install SSH server",exact=True).check()
            page.get_by_role("button",name="Save Linux configuration",exact=True).click()
            page.get_by_role("button",name="Save Linux configuration",exact=True).wait_for(state="hidden",timeout=120000)
            require("service_bundles_acquired",set(r["explicit_editor_downloads"])==set(fixture_paths))
            permit_downloads=False
            with page.expect_download(timeout=30000) as event:
                page.keyboard.press("Control+s")
            event.value.save_as(str(target))
            ctx.close()
            ctx=context()
            page=open_deck(ctx,target)
            cfg=page.evaluate("window.bento.doc.slides.flatMap(s=>s.elements).find(e=>e.app==='bento/linux-lab').doc")
            require("service_selection_persists",cfg["packages"]==["git","ssh"] and {x["id"] for x in cfg["downloaded"]}=={"git","ssh"} and all(x.get("encoding")=="b91-json" for x in cfg["downloaded"]))
            page.keyboard.press("F5")
            frame=start(page)
            command(page,frame,"test \"$(ls /sys/class/net)\" = lo && printf 'LOOP_%s\\n' OK","LOOP_OK")
            checks["guest_loopback_only"]="PASS"
            command(page,frame,"git init --template= work && cd work && git config user.name Lab && git config user.email lab@example.invalid && echo hello > demo.txt && git add demo.txt && git commit -m demo && printf 'COMMIT_%s\\n' OK","COMMIT_OK")
            command(page,frame,"awk 'NF != 3 || $1 != \"127.0.0.1\" || $2 != \"ssh-ed25519\" {exit 1} END {if(NR!=1)exit 1}' ~/.ssh/known_hosts && printf 'HOST_FORMAT_%s\\n' OK","HOST_FORMAT_OK")
            checks["ssh_host_key_format"]="PASS"
            # Prove a different (valid) host key is refused, then restore the
            # original trusted key. No TOFU or host verification bypass.
            command(page,frame,"cp ~/.ssh/known_hosts ~/.ssh/known_hosts.good && { printf '127.0.0.1 '; cat ~/.ssh/authorized_keys; } > ~/.ssh/known_hosts && ssh -i ~/.ssh/lab_client -p 2222 lab@127.0.0.1 id >/tmp/bento-ssh-negative.log 2>&1; rc=$?; mv ~/.ssh/known_hosts.good ~/.ssh/known_hosts && test \"$rc\" -ne 0 && grep -q 'host key mismatch' /tmp/bento-ssh-negative.log && printf 'HOST_REJECT_%s\\n' OK","HOST_REJECT_OK")
            checks["ssh_wrong_host_key_rejected"]="PASS"
            command(page,frame,"ssh -i ~/.ssh/lab_client -p 2222 lab@127.0.0.1 id | grep -q uid=1000 && printf 'SSH_%s\\n' OK","SSH_OK")
            checks["ssh_key_login_nonroot"]="PASS"
            command(page,frame,"GIT_SSH_COMMAND='ssh -i /home/lab/.ssh/lab_client' git push ssh://lab@127.0.0.1:2222/home/lab/repositories/demo.git HEAD:refs/heads/main && printf 'PUSH_%s\\n' OK","PUSH_OK")
            checks["git_push_over_ssh"]="PASS"
            command(page,frame,"cd /home/lab && git clone -b main git://127.0.0.1:9418/demo.git clone && grep -qx hello clone/demo.txt && printf 'CLONE_%s\\n' OK","CLONE_OK")
            checks["git_daemon_clone"]="PASS"
            command(page,frame,"cat /proc/net/tcp; awk '$4==\"0A\" {if($2==\"0100007F:08AE\")ssh++; else if($2==\"0100007F:24CA\")git++; else bad++} END {exit !(ssh==1 && git==1 && bad==0)}' /proc/net/tcp && test ! -e /proc/net/tcp6 && printf 'BIND_%s\\n' OK","BIND_OK")
            checks["services_loopback_bind"]="PASS"
            require("no_runtime_bundle_downloads",len(r["explicit_editor_downloads"])==4 and not r["requests"] and not r["websockets"] and not r["page_errors"])
            page.get_by_role("button",name="Close / reset lab",exact=True).click()
            ctx.close()
            browser.close()
    except Exception as e:
        r["error"]=str(e)
        raise
    finally:
        checks.setdefault("actual_ui_save","NOT TESTED")
        (out/"lab-report.json").write_text(json.dumps(r,indent=2),encoding="utf-8")
if __name__=="__main__":
    main()
