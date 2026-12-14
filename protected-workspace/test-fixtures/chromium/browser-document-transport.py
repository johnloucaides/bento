"""Synthetic transport diagnosis, not graphical or production admission."""
import hashlib
import json
import os
import pathlib
import shlex
import tempfile
from playwright.sync_api import sync_playwright

extension = pathlib.Path(os.environ["BENTO_TRANSPORT_BUILD"]).resolve(strict=True)
fixture = pathlib.Path(os.environ["BENTO_CHROMIUM_ROLES"]).resolve(strict=True)
if os.geteuid() == 0:
    raise SystemExit("unprivileged test account required")
origin = "chrome-extension://" + "".join(
    chr(97 + int(c, 16)) for c in hashlib.sha256(os.fsencode(extension)).hexdigest()[:32]
) + "/"
with sync_playwright() as p, tempfile.TemporaryDirectory(prefix="bento-transport-") as name:
    root = pathlib.Path(name)
    config = root / "config"
    hosts = config / "chromium" / "NativeMessagingHosts"
    hosts.mkdir(parents=True)
    script = root / "native-host"
    script.write_text(
        "#!/bin/sh\nexport BENTO_CHROMIUM_SYNTHETIC=1\n"
        "export BENTO_CHROMIUM_FIXTURE_ORIGIN=" + shlex.quote(origin)
        + "\nexport BENTO_CHROMIUM_FIXTURE_ROLE=editor"
        + "\nexport BENTO_CHROMIUM_FIXTURE_FORMAT=bento/type"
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
        str(root / "profile"), executable_path=os.environ["CHROMIUM"],
        headless=True, chromium_sandbox=True, env=env,
        args=["--disable-extensions-except=" + str(extension), "--load-extension=" + str(extension)],
        ignore_default_args=["--disable-extensions"], timeout=15000,
    )
    try:
        page = browser.new_page()
        page.goto(origin + "transport.html", timeout=10000)
        page.wait_for_function("document.querySelector('#result').dataset.state", timeout=30000)
        result = page.locator("#result")
        print(result.inner_text())
        assert result.get_attribute("data-state") == "PASS"
        print("CHROMIUM_DOCUMENT_TRANSPORT_PASS")
    finally:
        browser.close()
