"""Opt-in version-control browser regression; run with egress denied outside the browser."""
import argparse
import json
import shutil
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("deck",type=Path)
    ap.add_argument("evidence",type=Path)
    ap.add_argument("--chromium",default="/usr/bin/chromium")
    args=ap.parse_args()
    out=args.evidence.resolve()
    out.mkdir(parents=True,exist_ok=False)
    result={"checks":{},"requests":[],"websockets":[],"page_errors":[],"service_workers":[],"os_network_isolation":"NOT TESTED by runner"}
    def require(name,condition):
        result["checks"][name]="PASS" if condition else "FAIL"
        if not condition: raise AssertionError(name)
    try:
        with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
            root=Path(tmp)
            original=root/"original.bento.html"
            saved=root/"saved.bento.html"
            history=root/"history.json"
            versioned=root/"versioned.bento.html"
            shutil.copyfile(args.deck,original)
            browser=p.chromium.launch(executable_path=args.chromium,headless=True,
                args=["--disable-background-networking","--disable-component-update"])
            c=browser.new_context(service_workers="allow",accept_downloads=True,viewport={"width":1440,"height":900})
            # Playwright 1.56's built-in blocking init script reads navigator.serviceWorker
            # unguarded in opaque-origin sandboxed frames. Preserve the sandbox and
            # block registration with a guarded equivalent; fail on any worker creation.
            c.on("serviceworker",lambda worker:result["service_workers"].append(worker.url))
            c.add_init_script("""try {
                const sw=navigator.serviceWorker;
                if(sw) Object.defineProperty(sw,'register',{value:async()=>{throw new Error('Service worker registration disabled in QA');},writable:false,configurable:false});
            } catch(e) { if(e.name!=='SecurityError') throw e; }""")
            c.set_default_timeout(15000)
            def route(r):
                u=r.request.url
                if u.split("#")[0] in (original.as_uri(),saved.as_uri(),versioned.as_uri()) or urlsplit(u).scheme in ("data","blob","about"):
                    r.continue_()
                else:
                    result["requests"].append(u);r.abort("blockedbyclient")
            def ws(r):
                result["websockets"].append(r.url);r.close()
            c.route("**/*",route);c.route_web_socket("**/*",ws)
            c.add_init_script("""Object.defineProperty(window,'showSaveFilePicker',{value:undefined,configurable:true});
                window.__vcChannels=[];const Original=window.BroadcastChannel;
                window.BroadcastChannel=class extends Original{constructor(name){super(name);window.__vcChannels.push(name)}};""")
            def open_deck(path,isolated=True):
                page=c.new_page()
                page.on("pageerror",lambda e:result["page_errors"].append(str(e)))
                page.goto(path.as_uri()+("#version-control" if isolated else ""),timeout=30000)
                page.wait_for_function("window.bento?.doc && document.querySelector('.ed-title')")
                return page
            page=open_deck(original)
            peer=open_deck(original)
            require("no_sync_transport",page.evaluate("window.bento.sync.transports().length===0 && !window.bento.doc.collab"))
            require("no_deck_broadcast_channel",page.evaluate("!window.__vcChannels.some(n=>n.startsWith('bento-sync-'))"))
            baseline=page.evaluate("window.bento.doc.title")
            def panel():return page.locator("[data-bento-version-panel]")
            def click(label):panel().get_by_role("button",name=label,exact=True).click()
            def open_panel():page.locator("[data-bento-versions]").click()
            def answer(*values):
                responses=iter(values)
                def respond(d):
                    value=next(responses)
                    if d.type=="prompt":d.accept(value)
                    else:d.accept()
                page.on("dialog",respond)
                return respond
            def edit(title):
                page.locator(".ed-title").fill(title);page.locator(".ed-title").press("Tab")
                page.wait_for_function("(title)=>window.bento.doc.title===title",arg=title)
            open_panel();click("Initialize main branch")
            panel().get_by_text("Active branch: main",exact=False).wait_for()
            handler=answer("experiment");click("New branch");page.remove_listener("dialog",handler)
            panel().get_by_text("Active branch: experiment",exact=False).wait_for()
            click("Back to editor");edit("Version control test title")
            open_panel();handler=answer("Edit title");click("Commit");page.remove_listener("dialog",handler)
            panel().get_by_text("Edit title",exact=False).wait_for()
            panel().get_by_label("Checkout branch").select_option("main");click("Checkout")
            page.wait_for_function("(title)=>window.bento.doc.title===title",arg=baseline)
            require("isolated_branch_checkout",peer.evaluate("window.bento.doc.title")==baseline)
            panel().get_by_label("Proposed branch").select_option("experiment");click("Review proposed branch")
            click("Compare slides visually")
            panel().locator("iframe[title='Current slide preview']").wait_for()
            panel().locator("iframe[title='Proposed slide preview']").wait_for()
            require("visual_preview_sandboxed",panel().locator("iframe[title='Current slide preview']").get_attribute("sandbox")=="")
            decision=panel().get_by_label("Decision for title",exact=True);decision.wait_for()
            decision.select_option("reject")
            # Rejection creates a target-only commit and keeps the proposal reviewable.
            handler=answer("", "Reject title");click("Merge selected changes");page.remove_listener("dialog",handler)
            panel().get_by_text("Reject title",exact=False).wait_for()
            require("reject_preserves_target",page.evaluate("window.bento.doc.title")==baseline)
            panel().get_by_label("Proposed branch").select_option("experiment");click("Review proposed branch")
            panel().get_by_label("Decision for title",exact=True).select_option("accept")
            handler=answer("", "Accept title");click("Merge selected changes");page.remove_listener("dialog",handler)
            page.wait_for_function("window.bento.doc.title==='Version control test title'")
            require("accept_merges_proposal",page.evaluate("window.bento.doc.title")=="Version control test title")
            require("peer_unchanged",peer.evaluate("window.bento.doc.title")==baseline)
            page.screenshot(path=str(out/"review-result.png"))
            # Actual portable proposal file exchange with an independent workspace.
            proposal_file=root/"proposal.json"
            handler=answer("")
            with page.expect_download() as event:click("Export active branch as pull request")
            page.remove_listener("dialog",handler);event.value.save_as(str(proposal_file))
            require("portable_proposal_export",json.loads(proposal_file.read_text())["format"]=="bento/pull-request")
            # The peer still has the original deck and can initialize the same root.
            peer.locator("[data-bento-versions]").click()
            peer_panel=peer.locator("[data-bento-version-panel]")
            peer_panel.get_by_role("button",name="Initialize main branch",exact=True).click()
            peer_panel.get_by_text("Active branch: main",exact=False).wait_for()
            peer_handler=lambda d:d.accept("incoming")
            peer.on("dialog",peer_handler)
            peer_panel.locator("input[type=file]").set_input_files(str(proposal_file))
            peer_panel.get_by_text("Review incoming → main",exact=False).wait_for()
            peer.remove_listener("dialog",peer_handler)
            require("portable_proposal_import_preserves_target",peer.evaluate("window.bento.doc.title")==baseline)
            # For the Linux deck, check a real setup-script edit and rejection.
            if page.evaluate("window.bento.doc.slides.some(s=>s.elements.some(e=>e.app==='bento/linux-lab'))"):
                handler=answer("linux-review");click("New branch");page.remove_listener("dialog",handler)
                click("Back to editor")
                setup_before=page.evaluate("window.bento.doc.slides.flatMap(s=>s.elements).find(e=>e.app==='bento/linux-lab').doc.setup || ''")
                page.locator('button[title="Configure offline dependencies and first-use setup"]').click()
                page.get_by_label("First-use shell script").fill("printf VERSION_CONTROL_TEST\\n")
                page.get_by_role("button",name="Save Linux configuration",exact=True).click()
                open_panel()
                handler=answer("Linux setup proposal");click("Commit");page.remove_listener("dialog",handler)
                panel().get_by_text("Linux setup proposal",exact=False).wait_for()
                # Start the real guest in the feature branch, minimize without
                # resetting, then switch branches. Assert it was ready beforehand
                # and is torn down, rather than merely hidden, by checkout.
                click("Back to editor")
                page.bring_to_front()
                handler=answer("")
                page.get_by_role("button",name="Open Linux terminal",exact=True).click()
                lab=page.locator('iframe[title="Isolated Linux lab"]')
                lab.wait_for(state="attached",timeout=60000)
                page.remove_listener("dialog",handler)
                actual=lab.element_handle().content_frame()
                # Direct DevTools evaluation avoids Playwright wait_for_function's
                # eval, which is blocked by the guest's CSP.
                deadline=time.monotonic()+120
                while time.monotonic()<deadline:
                    diagnostics=actual.evaluate("()=>window.bentoLabDiagnostics?.() ?? null") or {}
                    serial=diagnostics.get("serialTail","")
                    if "BENTO_SHELL_READY" in serial:break
                    if any(token in serial for token in ("BENTO_SETUP_FAILED","BENTO_DROP_FAILED","can't set groups")):raise AssertionError("Linux guest setup failed")
                    time.sleep(0.25)
                else:raise AssertionError("Linux guest did not reach shell readiness")
                require("linux_guest_ready_before_checkout",lab.count()==1)
                page.get_by_role("button",name="Back to slide",exact=True).click()
                require("linux_guest_minimized_not_reset",lab.count()==1)
                open_panel()
                panel().get_by_label("Checkout branch").select_option("main");click("Checkout")
                lab.wait_for(state="detached")
                require("linux_guest_terminated_by_checkout",lab.count()==0)
                panel().get_by_label("Proposed branch").select_option("linux-review");click("Review proposed branch")
                panel().get_by_text("Linux/executable configuration: review before running.",exact=True).first.wait_for()
                require("linux_review_does_not_launch_guest",page.locator('iframe[title="Isolated Linux lab"]').count()==0)
                for select_box in panel().get_by_label("Decision for ",exact=False).all():select_box.select_option("reject")
                handler=answer("", "Reject Linux changes");click("Merge selected changes");page.remove_listener("dialog",handler)
                panel().get_by_text("Reject Linux changes",exact=False).wait_for()
                require("linux_rejection_preserves_setup",page.evaluate("window.bento.doc.slides.flatMap(s=>s.elements).find(e=>e.app==='bento/linux-lab').doc.setup || ''")==setup_before)
            handler=answer("")
            with page.expect_download() as event:click("Export history")
            page.remove_listener("dialog",handler);event.value.save_as(str(history))
            require("history_export",history.is_file() and json.loads(history.read_text())["format"]=="bento/version-workspace")
            handler=answer("")
            with page.expect_download() as event:click("Save HTML with history")
            page.remove_listener("dialog",handler);event.value.save_as(str(versioned))
            require("embedded_history_saved",'id="bento-version-history"' in versioned.read_text(encoding="utf-8"))
            click("Back to editor")
            with page.expect_download() as event:page.keyboard.press("Control+s")
            event.value.save_as(str(saved))
            require("actual_html_save",saved.is_file())
            require("ordinary_save_omits_history",'id="bento-version-history"' not in saved.read_text(encoding="utf-8"))
            page.close();peer.close()
            page=open_deck(saved);open_panel()
            panel().locator("input[type=file]").set_input_files(str(history))
            panel().get_by_text("Active branch: main",exact=False).wait_for()
            require("history_reopens",page.evaluate("window.bento.doc.title")=="Version control test title")
            page.close();page=open_deck(versioned,isolated=False);open_panel()
            click("Open embedded history")
            panel().get_by_text("Active branch: main",exact=False).wait_for()
            require("embedded_history_reopens",page.evaluate("window.bento.doc.title")=="Version control test title")
            require("embedded_history_removed_before_serialization",page.evaluate("!window.bento.serialize().includes('id=\\\"bento-version-history\\\"')"))
            click("Back to editor");page.keyboard.press("F5")
            page.wait_for_selector(".bento-present-overlay .reveal .slides > section",state="attached")
            require("versions_hidden_during_presentation",not page.locator("[data-bento-versions]").is_visible())
            require("zero_browser_egress",not result["requests"] and not result["websockets"])
            require("zero_service_workers",not result["service_workers"])
            require("zero_page_errors",not result["page_errors"])
            c.close();browser.close()
    except Exception as exc:
        result["error"]=str(exc)
        raise
    finally:
        (out/"report.json").write_text(json.dumps(result,indent=2),encoding="utf-8")
        print(json.dumps(result,indent=2),flush=True)

if __name__=="__main__":
    main()
