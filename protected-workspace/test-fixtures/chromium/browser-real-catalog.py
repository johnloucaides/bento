"""Exercise the real compiled catalog UI on an approved unprivileged host."""
import hashlib
import json
import os
import pathlib
import shlex
import tempfile

from playwright.sync_api import sync_playwright

ext = pathlib.Path(os.environ["BENTO_CATALOG_BUILD"]).resolve(strict=True)
fixture = pathlib.Path(os.environ["BENTO_CHROMIUM_FIXTURE"]).resolve(strict=True)
if os.geteuid() == 0:
    raise SystemExit("unprivileged test account required")
origin = "chrome-extension://" + "".join(
    chr(97 + int(c, 16)) for c in hashlib.sha256(os.fsencode(ext)).hexdigest()[:32]
) + "/"
with tempfile.TemporaryDirectory(prefix="bento-real-catalog-") as name:
    root = pathlib.Path(name)
    config = root / "config"
    hosts = config / "chromium" / "NativeMessagingHosts"
    hosts.mkdir(parents=True)
    script = root / "native-host"
    script.write_text(
        "#!/bin/sh\nexport BENTO_CHROMIUM_SYNTHETIC=1\n"
        "export BENTO_CHROMIUM_FIXTURE_ORIGIN=" + shlex.quote(origin)
        + "\nexec " + shlex.quote(str(fixture))
        + ' -test.run=^TestChromiumNativeChild$ -- "$@"\n'
    )
    script.chmod(0o700)
    (hosts / "org.forge.bento_synthetic.json").write_text(json.dumps({
        "name": "org.forge.bento_synthetic", "description": "Synthetic only",
        "path": str(script), "type": "stdio", "allowed_origins": [origin],
    }))
    env = {**os.environ, "HOME": str(root), "XDG_CONFIG_HOME": str(config),
           "XDG_RUNTIME_DIR": str(root)}
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            str(root / "profile"), executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium"),
            headless=True, chromium_sandbox=True, env=env,
            args=["--disable-extensions-except=" + str(ext), "--load-extension=" + str(ext)],
            ignore_default_args=["--disable-extensions"], timeout=15000,
        )
        try:
            page = ctx.new_page()
            page.goto(origin + "index.html", timeout=10000)
            page.wait_for_function("document.querySelector('main [role=status]')?.textContent==='Listed'", timeout=10000)
            assert page.locator("main li").count() == 1
            search = page.get_by_role("searchbox")
            search.fill("no-match")
            page.get_by_role("button", name="Search", exact=True).click()
            page.wait_for_function("document.querySelector('main [role=status]')?.textContent==='No workspaces'", timeout=10000)
            assert page.locator("main li").count() == 0
            search.fill("")
            page.get_by_role("button", name="Refresh", exact=True).click()
            page.wait_for_function("document.querySelector('main [role=status]')?.textContent==='Listed'", timeout=10000)
            assert page.locator("main li").count() == 1
            page.get_by_role("button", name="Close", exact=True).click()
            page.wait_for_function("document.querySelector('#fixture-status').textContent==='CLOSE PASS'", timeout=10000)
            assert page.locator("main li").count() == 0
            print("CHROMIUM_REAL_CATALOG_PASS")
        finally:
            ctx.close()
