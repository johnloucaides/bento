"""Browser qualification of a real Bento file. Run in a separate egress-denied OS sandbox.
Requires Python Playwright and local Chromium; never installs or downloads a browser.
"""
import argparse, json, shutil, tempfile
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("deck",type=Path)
    ap.add_argument("evidence",type=Path)
    ap.add_argument("--chromium",default="/usr/bin/chromium")
    args=ap.parse_args()
    source=args.deck.resolve(strict=True)
    out=args.evidence.resolve()
    out.mkdir(parents=True,exist_ok=False)
    result={"checks":{}, "denied_requests":[], "websockets":[], "page_errors":[],
            "os_network_isolation":"NOT TESTED by this runner"}
    checks=result["checks"]
    def require(name,condition):
        checks[name]="PASS" if condition else "FAIL"
        if not condition: raise AssertionError(name)
    try:
        with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
            temp=Path(tmp)
            original=temp/"original.bento.html"
            shutil.copyfile(source,original)
            copied=temp/"transfer"
            copied.mkdir()
            saved=copied/"edited.bento.html"
            permitted={original.as_uri(),saved.as_uri()}
            browser=p.chromium.launch(executable_path=args.chromium,headless=True,
                args=["--disable-background-networking","--disable-component-update"])
            def context():
                c=browser.new_context(service_workers="block",accept_downloads=True,
                    viewport={"width":1440,"height":900})
                def route(r):
                    u=r.request.url
                    if u in permitted or urlsplit(u).scheme in ("data","blob","about"):
                        r.continue_()
                    else:
                        result["denied_requests"].append(u)
                        r.abort("blockedbyclient")
                def ws(r):
                    result["websockets"].append(r.url)
                    r.close()
                c.route("**/*",route)
                # Exercise real download fallback without automating the native file picker.
                c.add_init_script("Object.defineProperty(window, 'showSaveFilePicker', {value: undefined, configurable: true})")
                c.route_web_socket("**/*",ws)
                return c
            c=context()
            page=c.new_page()
            page.on("pageerror",lambda e:result["page_errors"].append(str(e)))
            page.goto(original.as_uri(),timeout=30000)
            page.wait_for_function("window.bento?.doc && document.querySelector('.ed-title')",timeout=30000)
            checks["file_boot"]="PASS"
            doc=page.evaluate("window.bento.read()")
            require("slides_present",len(doc["slides"])>0)
            page.screenshot(path=str(out/"editor.png"))
            page.keyboard.press("F5")
            page.wait_for_selector(".bento-present-overlay .reveal .slides > section",state="attached",timeout=10000)
            page.screenshot(path=str(out/"present.png"))
            checks["presentation_mode"]="PASS"
            page.keyboard.press("Escape")
            page.wait_for_selector(".ed-title",state="visible",timeout=10000)
            title="Qualification edit"
            page.locator(".ed-title").fill(title)
            page.locator(".ed-title").press("Tab")
            page.wait_for_function("(title)=>window.bento.doc.title===title",arg=title,timeout=10000)
            checks["ui_edit"]="PASS"
            # Explicitly distinguish runtime serialization from a UI save/download test.
            serialized=page.evaluate("window.bento.serialize()")
            require("serialize_html","bento-doc" in serialized and len(serialized)>1000)
            with page.expect_download(timeout=15000) as event:
                page.keyboard.press("Control+s")
            download=event.value
            download.save_as(str(saved))
            require("actual_ui_save_download",saved.is_file() and saved.stat().st_size>1000)
            require("download_contains_document","bento-doc" in saved.read_text(encoding="utf-8"))
            c.close()
            c=context()
            page=c.new_page()
            page.on("pageerror",lambda e:result["page_errors"].append(str(e)))
            page.goto(saved.as_uri(),timeout=30000)
            page.wait_for_function("window.bento?.doc && document.querySelector('.ed-title')",timeout=30000)
            require("transferred_file_reopens",page.evaluate("window.bento.doc.title") == title)
            page.keyboard.press("F5")
            page.wait_for_selector(".bento-present-overlay .reveal .slides > section",state="attached",timeout=10000)
            checks["reopened_presentation"]="PASS"
            page.keyboard.press("Escape")
            page.locator(".ed-title").fill("Second edit")
            page.locator(".ed-title").press("Tab")
            page.wait_for_function("window.bento.doc.title==='Second edit'",timeout=10000)
            checks["reopened_edit"]="PASS"
            page.wait_for_timeout(1500)
            require("zero_unexpected_browser_requests",not result["denied_requests"] and not result["websockets"])
            require("zero_page_errors",not result["page_errors"])
            # A real application-level network action must be denied before a request.
            canary=page.evaluate("""async()=>{try{return await window.bento.updates.check('https://bento-test.invalid/manifest.json')}catch(e){return {status:'error',message:String(e)}}}""")
            result["update_canary"]=canary
            require("offline_update_canary",canary.get("status")=="error" and "offline" in str(canary).lower() and not result["denied_requests"] and not result["websockets"])
            # Independent Playwright interception; not an OS firewall test.
            before=len(result["denied_requests"])
            denied=page.evaluate("""async()=>{try{await fetch('https://bento-test.invalid/interception');return false}catch{return true}}""")
            require("negative_egress_canary",denied and len(result["denied_requests"])==before+1 and result["denied_requests"][-1]=="https://bento-test.invalid/interception")
            c.close()
            browser.close()
    except Exception as e:
        result["error"]=str(e)
        raise
    finally:
        checks.setdefault("actual_ui_save_download","NOT TESTED")
        checks.setdefault("negative_egress_canary","NOT TESTED")
        (out/"browser-report.json").write_text(json.dumps(result,indent=2),encoding="utf-8")

if __name__=="__main__":
    main()
