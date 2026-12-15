"""Full synthetic graphical qualification; use an approved unprivileged host."""
import hashlib
import json
import os
import pathlib
import shlex
import tempfile
from playwright.sync_api import expect, sync_playwright

extension = pathlib.Path(os.environ["BENTO_GRAPHICAL_BUILD"]).resolve(strict=True)
fixture = pathlib.Path(os.environ["BENTO_CHROMIUM_ROLES"]).resolve(strict=True)
if os.geteuid() == 0:
    raise SystemExit("unprivileged test account required")
origin = "chrome-extension://" + "".join(
    chr(97 + int(c, 16)) for c in hashlib.sha256(os.fsencode(extension)).hexdigest()[:32]
) + "/"
with sync_playwright() as p:
    for role, fmt in (("catalog", ""), ("editor", ""), ("inspector", ""), ("editor", "bento/type")):
        with tempfile.TemporaryDirectory(prefix="bento-real-role-") as name:
            root = pathlib.Path(name)
            config = root / "config"
            hosts = config / "chromium" / "NativeMessagingHosts"
            hosts.mkdir(parents=True)
            script = root / "native-host"
            script.write_text(
                "#!/bin/sh\nexport BENTO_CHROMIUM_SYNTHETIC=1\n"
                "export BENTO_CHROMIUM_FIXTURE_ORIGIN=" + shlex.quote(origin)
                + "\nexport BENTO_CHROMIUM_FIXTURE_ROLE=" + shlex.quote(role)
                + "\nexport BENTO_CHROMIUM_FIXTURE_FORMAT=" + shlex.quote(fmt)
                + "\nexec " + shlex.quote(str(fixture))
                + ' -test.run=^TestChromiumRoleChild$ -- "$@"\n'
            )
            script.chmod(0o700)
            (hosts / "org.forge.bento_synthetic.json").write_text(json.dumps({
                "name": "org.forge.bento_synthetic", "description": "Synthetic only",
                "path": str(script), "type": "stdio", "allowed_origins": [origin],
            }))
            env = {**os.environ, "HOME": str(root), "XDG_CONFIG_HOME": str(config),
                   "XDG_RUNTIME_DIR": str(root)}
            browser = p.chromium.launch_persistent_context(
                str(root / "profile"), executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium"),
                headless=True, chromium_sandbox=True, env=env,
                args=["--disable-extensions-except=" + str(extension), "--load-extension=" + str(extension)],
                ignore_default_args=["--disable-extensions"], timeout=15000,
            )
            try:
                page = browser.new_page()
                page.goto(origin + "protected-qualification.html", timeout=10000)
                page.wait_for_function(
                    "role => document.querySelector('#fixture-status').textContent==='Mounted '+role",
                    arg=role, timeout=10000
                )
                if role == "catalog":
                    page.wait_for_function("document.querySelectorAll('main li').length===1")
                elif role == "inspector":
                    page.wait_for_function("document.querySelectorAll('main tbody tr').length===3")
                    assert "Untitled" not in page.locator("main tbody").inner_text()
                elif fmt == "bento/type":
                    page.get_by_label("Document title", exact=True).fill("Synthetic document")
                    body = page.locator('main [aria-label="Document body"]')
                    paragraph = body.locator('[data-kind="para"]').first
                    expect(paragraph).to_have_attribute("contenteditable", "true")
                    paragraph.click()
                    page.keyboard.type("alpha beta")
                    assert paragraph.inner_text() == "alpha beta"
                    page.get_by_role("button", name="Save revision", exact=True).click()
                    page.wait_for_function("document.querySelector('#fixture-status').dataset.committed==='true'")
                    expect(page.get_by_role("button", name="Refresh comments", exact=True)).to_be_enabled()
                    # Wait for the saved-revision review snapshot; select real DOM text.
                    def select_text(start, end):
                        paragraph.evaluate("""(el, bounds) => {
                          el.focus(); const r=document.createRange(), t=el.firstChild;
                          r.setStart(t,bounds[0]);r.setEnd(t,bounds[1]);
                          const s=getSelection();s.removeAllRanges();s.addRange(r);
                        }""", [start, end])
                    select_text(6, 10)
                    page.get_by_role("button", name="Comment on selection", exact=True).click()
                    page.get_by_label("New comment", exact=True).fill("Synthetic comment")
                    page.get_by_role("button", name="Post comment", exact=True).click()
                    page.get_by_text("Synthetic comment", exact=True).wait_for()
                    page.get_by_label("Reply to comment", exact=True).fill("Synthetic reply")
                    page.get_by_role("button", name="Reply", exact=True).click()
                    page.get_by_text("Synthetic reply", exact=True).wait_for()
                    page.get_by_role("button", name="Resolve", exact=True).click()
                    page.get_by_text("Resolved", exact=True).wait_for()
                    expect(paragraph).to_have_attribute("contenteditable", "true")
                    select_text(6, 10)
                    page.get_by_role("button", name="Suggest change at selection", exact=True).click()
                    page.get_by_label("Suggested replacement (empty means deletion)", exact=True).fill("gamma")
                    page.get_by_role("button", name="Submit suggestion", exact=True).click()
                    page.get_by_text("Pending suggestion", exact=True).wait_for()
                    page.get_by_role("button", name="Accept", exact=True).click()
                    page.wait_for_function("document.querySelector('main [data-kind=para]').textContent==='alpha gamma'")
                    page.get_by_text("Accepted", exact=True).wait_for()
                    page.get_by_role("button", name="Insert table", exact=True).click()
                    assert body.locator("table td, table th").count() == 9
                    # Format one continuous selection spanning a paragraph and
                    # the table, without altering any cell identity or text.
                    cell = body.locator("table td, table th").first
                    cell.click()
                    page.keyboard.type("Cell")
                    expect(cell).to_have_text("Cell")
                    page.get_by_role("button", name="Select all document text", exact=True).click()
                    page.get_by_role("button", name="Bold", exact=True).click()
                    expect(paragraph.locator("strong")).to_have_text("alpha gamma")
                    expect(cell.locator("strong")).to_have_text("Cell")
                    page.get_by_role("button", name="Undo", exact=True).click()
                    assert paragraph.locator("strong").count() == 0
                    assert cell.locator("strong").count() == 0
                    page.get_by_role("button", name="Redo", exact=True).click()
                    expect(paragraph.locator("strong")).to_have_text("alpha gamma")
                    expect(cell.locator("strong")).to_have_text("Cell")
                    assert body.locator("table td, table th").count() == 9
                    page.get_by_role("button", name="Save revision", exact=True).click()
                    page.wait_for_function("Number(document.querySelector('#fixture-status').dataset.commitCount)===2")
                    expect(page.get_by_role("button", name="Refresh comments", exact=True)).to_be_enabled()
                    page.wait_for_function("Array.from(document.querySelectorAll('main output')).some(x=>x.textContent==='saved')")
                else:
                    page.get_by_label("Title", exact=True).fill("Synthetic edited title")
                    page.get_by_label("Notes", exact=True).fill("Synthetic notes")
                    page.get_by_role("button", name="Save", exact=True).click()
                    page.wait_for_function("document.querySelector('#fixture-status').dataset.committed==='true'")
                    page.wait_for_function("Array.from(document.querySelectorAll('main [role=status]')).some(x=>x.textContent==='Saved')")
                    page.get_by_role("button", name="Present", exact=True).click()
                    page.wait_for_function("Array.from(document.querySelectorAll('main [role=status]')).some(x=>x.textContent.startsWith('Restricted presentation — 1 / 1'))")
                    page.get_by_role("button", name="Stop presenting", exact=True).click()
                page.get_by_role("button", name="Close", exact=True).click()
                page.wait_for_function("document.querySelector('#fixture-status').textContent==='CLOSE PASS'")
                assert page.locator("main").inner_html() == ""
                print("CHROMIUM_REAL_ROLE_PASS", role, fmt or "default")
            finally:
                browser.close()
