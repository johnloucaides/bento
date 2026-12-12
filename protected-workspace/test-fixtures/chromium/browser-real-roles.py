"""Full synthetic graphical qualification; use an approved unprivileged host."""
import hashlib
import json
import os
import pathlib
import shlex
import tempfile
from playwright.sync_api import sync_playwright

extension = pathlib.Path(os.environ["BENTO_GRAPHICAL_BUILD"]).resolve(strict=True)
fixture = pathlib.Path(os.environ["BENTO_CHROMIUM_ROLES"]).resolve(strict=True)
if os.geteuid() == 0:
    raise SystemExit("unprivileged test account required")
origin = "chrome-extension://" + "".join(
    chr(97 + int(c, 16)) for c in hashlib.sha256(os.fsencode(extension)).hexdigest()[:32]
) + "/"
with sync_playwright() as p:
    for role in ("catalog", "editor", "inspector"):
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
                print("CHROMIUM_REAL_ROLE_PASS", role)
            finally:
                browser.close()
