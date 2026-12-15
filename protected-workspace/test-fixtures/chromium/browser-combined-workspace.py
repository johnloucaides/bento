"""Plaintext sample fixture only: real browser download and reopen, no host admission."""
import base64
import hashlib
import json
import os
import pathlib
import re
import tempfile

from playwright.sync_api import expect, sync_playwright


def inspect_html(path):
    source = path.read_text(encoding="utf-8")
    scripts = re.findall(r"<script>(.*?)</script>", source, re.S)
    data = re.findall(r'<template id="workspace-data">(.*?)</template>', source, re.S)
    assert len(scripts) == len(data) == 1
    digest = base64.b64encode(hashlib.sha256(scripts[0].encode()).digest()).decode()
    assert "script-src 'sha256-" + digest + "'" in source
    assert not re.search(r'<(?:script|link)\b[^>]+(?:src|href)\s*=', source, re.I)
    return scripts[0], json.loads(data[0])


def run(source, out):
    script, manifest = inspect_html(source)
    assert manifest is None, "expected pristine synthetic fixture"
    if os.geteuid() == 0:
        raise SystemExit("unprivileged test account required")
    failures = []
    with tempfile.TemporaryDirectory(prefix="bento-workspace-browser-") as name, sync_playwright() as p:
        home = pathlib.Path(name)
        env = {**os.environ, "HOME": name, "XDG_CONFIG_HOME": str(home / "config"), "XDG_RUNTIME_DIR": name}
        browser = p.chromium.launch(executable_path=os.environ["CHROMIUM"], headless=True,
                                    chromium_sandbox=True, env=env, timeout=15000)
        try:
            def new_context():
                context = browser.new_context(accept_downloads=True)
                context.on("request", lambda req: failures.append("unexpected network request") if req.url.startswith(("http:", "https:", "ws:", "wss:")) else None)
                page = context.new_page()
                page.on("pageerror", lambda err: failures.append("page exception: " + str(err)))
                page.on("console", lambda msg: failures.append("CSP failure: " + msg.text) if msg.type == "error" and "Content Security Policy" in msg.text else None)
                return context, page

            ctx, page = new_context()
            page.goto(source.as_uri(), timeout=10000)
            library = page.locator("#library")
            editor = page.locator("#editor")
            export = library.get_by_role("button", name="Save workspace HTML", exact=True, include_hidden=True)
            expect(library.locator("li")).to_have_count(2)
            library.locator("li").filter(has_text="Untitled document").get_by_role("button", name="Edit", exact=True).click()
            expect(library).to_be_hidden()
            expect(export).to_be_disabled()
            title = "Round-trip <policy> & notes"
            editor.get_by_label("Document title", exact=True).fill(title)
            body = editor.get_by_label("Document body", exact=True)
            para = body.locator('[data-kind="para"]').first
            expect(para).to_have_attribute("contenteditable", "true")
            para.click()
            page.keyboard.press("Control+a")
            page.keyboard.type("alpha beta")
            expect(para).to_have_text("alpha beta")
            # Browser DOM clipboard-event qualification; does not access the OS clipboard.
            para.evaluate("""node => {
                node.focus();
                const range = document.createRange();
                range.selectNodeContents(node);
                const selection = window.getSelection();
                selection.removeAllRanges(); selection.addRange(range);
                const data = new DataTransfer();
                data.setData('text/plain', '<img src=x> & plain text');
                data.setData('text/html', '<img src=x>');
                node.dispatchEvent(new ClipboardEvent('paste', {
                    clipboardData:data, bubbles:true, cancelable:true
                }));
            }""")
            expect(para).to_have_text("<img src=x> & plain text")
            expect(para.locator("img")).to_have_count(0)
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(para).to_have_text("alpha beta")
            editor.get_by_role("button", name="Redo", exact=True).click()
            expect(para).to_have_text("<img src=x> & plain text")
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(para).to_have_text("alpha beta")
            para.press("End")
            para.press("Enter")
            paragraphs = body.locator('[data-kind="para"]')
            expect(paragraphs).to_have_count(2)
            page.keyboard.type("second")
            expect(paragraphs.nth(1)).to_have_text("second")
            para.evaluate("""node => {
                node.focus();
                const last = node.parentElement.querySelectorAll('[data-kind="para"]')[1];
                const range = document.createRange();
                range.setStart(node.firstChild, 2);
                range.setEnd(last.firstChild, 2);
                const selection = window.getSelection();
                selection.removeAllRanges(); selection.addRange(range);
                const data = new DataTransfer();
                data.setData('text/plain', 'X');
                node.dispatchEvent(new ClipboardEvent('paste', {
                    clipboardData:data, bubbles:true, cancelable:true
                }));
            }""")
            expect(paragraphs).to_have_count(1)
            expect(para).to_have_text("alXcond")
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(paragraphs).to_have_count(2)
            expect(paragraphs.nth(1)).to_have_text("second")
            editor.get_by_role("button", name="Select all document text", exact=True).click()
            page.keyboard.press("Backspace")
            expect(paragraphs).to_have_count(1)
            expect(para).to_have_text("")
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(paragraphs).to_have_count(2)
            editor.get_by_role("button", name="Undo", exact=True).click()
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(paragraphs).to_have_count(1)
            expect(para).to_have_text("alpha beta")
            # Chromium composition-event sequence; no OS IME is claimed.
            para.evaluate("""node => {
                node.focus();
                const r = document.createRange();
                r.selectNodeContents(node);
                const s = window.getSelection();
                s.removeAllRanges(); s.addRange(r);
                node.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}));
                const preview = new InputEvent('beforeinput', {
                    inputType:'insertCompositionText', data:'仮', isComposing:true,
                    bubbles:true, cancelable:true
                });
                if (!node.dispatchEvent(preview)) throw Error('composition preview refused');
                node.textContent = '仮';
                node.dispatchEvent(new InputEvent('input', {
                    inputType:'insertCompositionText', data:'仮', isComposing:true, bubbles:true
                }));
                node.dispatchEvent(new CompositionEvent('compositionend', {data:'日本語',bubbles:true}));
            }""")
            expect(para).to_have_text("日本語")
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(para).to_have_text("alpha beta")
            editor.get_by_role("button", name="Select all document text", exact=True).click()
            editor.get_by_role("button", name="Bold", exact=True).click()
            expect(para.locator("strong")).to_have_text("alpha beta")
            editor.locator("summary").filter(has_text="Insert / table").click()
            editor.get_by_role("button", name="Insert table", exact=True).click()
            expect(body.locator("td,th")).to_have_count(9)
            table_cells = body.locator("td,th")
            original_ids = table_cells.evaluate_all("(nodes) => nodes.map(n => n.dataset.id)")
            table_cells.nth(1).click()
            editor.get_by_role("button", name="Insert row above", exact=True).click()
            expect(table_cells).to_have_count(12)
            expect(table_cells.nth(1)).to_be_focused()
            expect(body.locator("th")).to_have_count(3)
            editor.get_by_role("button", name="Insert column right", exact=True).click()
            expect(table_cells).to_have_count(16)
            expect(table_cells.nth(2)).to_be_focused()
            expect(body.locator("th")).to_have_count(4)
            editor.get_by_role("button", name="Header row", exact=True).click()
            expect(body.locator("th")).to_have_count(0)
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(body.locator("th")).to_have_count(4)
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(table_cells).to_have_count(12)
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(table_cells).to_have_count(9)
            assert table_cells.evaluate_all("(nodes) => nodes.map(n => n.dataset.id)") == original_ids
            table_cells.nth(4).click()
            editor.get_by_role("button", name="Cell above", exact=True).click()
            expect(table_cells.nth(1)).to_be_focused()
            page.keyboard.press("Tab")
            expect(table_cells.nth(2)).to_be_focused()
            table_cells.nth(0).click()
            editor.get_by_role("button", name="Select cell range", exact=True).click()
            expect(body.locator('[data-cell-range="true"]')).to_have_count(1)
            page.keyboard.press("ArrowRight")
            page.keyboard.press("ArrowDown")
            expect(body.locator('[data-cell-range="true"]')).to_have_count(4)
            expect(table_cells.nth(4)).to_be_focused()
            expect(table_cells.nth(4)).to_have_attribute("contenteditable", "false")
            table_cells.nth(8).click()
            expect(body.locator('[data-cell-range="true"]')).to_have_count(9)
            page.keyboard.press("Escape")
            expect(body.locator('[data-cell-range="true"]')).to_have_count(0)
            expect(table_cells.nth(8)).to_have_attribute("contenteditable", "true")
            table_cells.nth(0).click()
            editor.get_by_role("button", name="Select cell range", exact=True).click()
            table_cells.nth(4).click()
            data = editor.get_by_label("Table paste data", exact=True)
            data.fill("wrong shape")
            expect(editor.get_by_role("button", name="Apply table paste", exact=True)).to_be_disabled()
            data.fill("A\t=1+2\n<tag>\tB")
            editor.get_by_role("button", name="Apply table paste", exact=True).click()
            expect(table_cells.nth(0)).to_have_text("A")
            expect(table_cells.nth(1)).to_have_text("=1+2")
            expect(table_cells.nth(3)).to_have_text("<tag>")
            expect(table_cells.nth(3).locator("tag")).to_have_count(0)
            expect(table_cells.nth(4)).to_have_text("B")
            table_cells.nth(0).click()
            editor.get_by_role("button", name="Select cell range", exact=True).click()
            table_cells.nth(4).click()
            editor.get_by_role("button", name="Clear selected cells", exact=True).click()
            editor.get_by_role("button", name="Confirm cell clear", exact=True).click()
            expect(table_cells.nth(0)).to_have_text("")
            expect(table_cells.nth(4)).to_have_text("")
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(table_cells.nth(4)).to_have_text("B")
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(table_cells.nth(4)).to_have_text("")
            assert table_cells.evaluate_all("(nodes) => nodes.map(n => n.dataset.id)") == original_ids
            # Logical pagination regression: enlarge an existing row using
            # transient browser geometry only, not document/model changes.
            table_cells.nth(4).evaluate("(cell) => { cell.style.height = '1800px'; }")
            expect(editor.get_by_label("Page count", exact=True)).not_to_have_text("1 pages")
            expect(editor.get_by_role("button", name="Next page", exact=True)).to_be_enabled()
            editor.get_by_role("button", name="Next page", exact=True).click()
            expect(editor.get_by_label("Preview page number", exact=True)).to_have_value("2")
            expect(editor.get_by_role("button", name="Previous page", exact=True)).to_be_enabled()
            editor.get_by_role("button", name="Previous page", exact=True).click()
            expect(editor.get_by_label("Preview page number", exact=True)).to_have_value("1")
            editor.get_by_role("button", name="Open page preview", exact=True).click()
            preview = editor.locator('[aria-label="Read-only page preview"]')
            expect(preview).to_be_visible()
            expect(preview.get_by_label("Page preview sheet", exact=True)).to_have_count(1)
            expect(preview.locator('[contenteditable="true"]')).to_have_count(0)
            expect(preview.locator("th")).to_have_count(3)
            preview.get_by_role("button", name="Next preview sheet", exact=True).click()
            expect(preview.locator("th")).to_have_count(3)
            expect(preview.locator("td")).to_have_count(3)
            expect(preview).to_contain_text("Oversized content")
            preview.get_by_role("button", name="Close page preview", exact=True).click()
            expect(preview).to_be_hidden()
            assert table_cells.evaluate_all("(nodes) => nodes.map(n => n.dataset.id)") == original_ids
            table_cells.nth(4).evaluate("(cell) => { cell.style.height = ''; }")
            para.click()
            document_png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==")
            # Trigger the same ticket-binding path as the native file chooser.
            doc_picker = editor.get_by_label("Document PNG file", exact=True)
            with page.expect_file_chooser() as chooser:
                editor.get_by_role("button", name="Insert PNG document image", exact=True).click()
            chooser.value.set_files({"name": "invalid.png", "mimeType": "image/png", "buffer": b"bad"})
            expect(body.locator('[data-document-image]')).to_have_count(0)
            with page.expect_file_chooser() as chooser:
                editor.get_by_role("button", name="Insert PNG document image", exact=True).click()
            chooser.value.set_files({"name": "document.png", "mimeType": "image/png", "buffer": document_png})
            image_block = body.locator('[data-document-image]')
            expect(image_block).to_have_count(1)
            expect(image_block).to_have_attribute("contenteditable", "false")
            expect(image_block.locator("img")).to_have_attribute("src", "data:image/png;base64," + base64.b64encode(document_png).decode())
            expect(doc_picker).to_have_attribute("accept", "image/png")
            image_block.click()
            editor.get_by_label("Document image width", exact=True).fill("240")
            editor.get_by_role("button", name="Apply image width", exact=True).click()
            expect(image_block.locator("img")).to_have_css("width", "240px")
            editor.get_by_role("button", name="Remove document image", exact=True).click()
            editor.get_by_role("button", name="Confirm image removal", exact=True).click()
            expect(image_block).to_have_count(0)
            editor.get_by_role("button", name="Undo", exact=True).click()
            expect(image_block).to_have_count(1)
            expect(image_block.locator("img")).to_have_css("width", "240px")
            # Native layout/decoded-image preflight; stub only the print dialog.
            editor.get_by_role("button", name="Prepare document print", exact=True).click()
            expect(editor.get_by_role("button", name="Print prepared document", exact=True)).to_be_enabled()
            print_stage = page.locator('[data-forge-print-stage]')
            expect(print_stage.locator("img")).to_have_count(1)
            expect(print_stage.locator('[contenteditable="true"]')).to_have_count(0)
            page.evaluate("""() => {
                window.__printCalls = 0;
                window.print = () => { window.__printCalls++; };
            }""")
            editor.get_by_role("button", name="Print prepared document", exact=True).click()
            assert page.evaluate("window.__printCalls") == 1
            page.emulate_media(media="print")
            expect(print_stage).to_be_visible()
            expect(editor).to_be_hidden()
            page.emulate_media(media="screen")
            page.evaluate("window.dispatchEvent(new Event('afterprint'))")
            expect(print_stage).to_have_count(0)
            expect(editor).to_be_visible()
            editor.get_by_role("button", name="Save revision", exact=True).click()
            expect(editor.locator("header output").first).to_have_text("saved")
            editor.get_by_role("button", name="Close", exact=True).click()
            expect(export).to_be_enabled()
            library.locator("li").filter(has_text="Untitled presentation").get_by_role("button", name="Edit", exact=True).click()
            expect(library).to_be_hidden()
            expect(export).to_be_disabled()
            editor.get_by_label("Presentation title", exact=True).fill("Round-trip slides")
            # Exercise native pointer selection and input, not just model changes.
            canvas = editor.get_by_label("Slide canvas", exact=True)
            text_field = editor.get_by_label("Text", exact=True)
            first = canvas.get_by_role("button", name="Text box: Presentation title", exact=True)
            expect(text_field).to_be_enabled()
            expect(text_field).to_have_value("Presentation title")
            first.click()
            text_field.fill("")
            text_field.press_sequentially("Edited slide title")
            expect(canvas.get_by_role("button", name="Text box: Edited slide title", exact=True)).to_be_visible()
            canvas.get_by_role("button", name="Text box: Edited slide title", exact=True).dblclick()
            inline = canvas.get_by_label("Edit text on slide", exact=True)
            expect(inline).to_be_focused()
            inline.fill("")
            inline.press_sequentially("Direct slide title")
            expect(inline).to_have_value("Direct slide title")
            expect(text_field).to_have_value("Direct slide title")
            inline.press("Escape")
            expect(inline).to_have_count(0)
            expect(canvas.get_by_role("button", name="Text box: Direct slide title", exact=True)).to_be_visible()
            editor.get_by_role("button", name="Add text", exact=True).click()
            expect(text_field).to_be_enabled()
            expect(text_field).to_be_focused()
            text_field.fill("Added text box")
            expect(canvas.get_by_role("button", name="Text box: Added text box", exact=True)).to_be_visible()
            editor.get_by_label("X", exact=True).fill("200")
            editor.get_by_label("Y", exact=True).fill("150")
            editor.get_by_role("button", name="Apply geometry", exact=True).click()
            expect(editor.get_by_label("X", exact=True)).to_have_value("200")
            expect(editor.get_by_label("Y", exact=True)).to_have_value("150")
            editor.get_by_label("Rotation", exact=True).fill("15")
            editor.get_by_label("Rotation", exact=True).press("Tab")
            expect(editor.get_by_label("Rotation", exact=True)).to_have_value("15")
            original_id = editor.get_by_label("Object", exact=True).input_value()
            editor.get_by_role("button", name="Duplicate object", exact=True).click()
            assert editor.get_by_label("Object", exact=True).input_value() != original_id
            expect(editor.get_by_label("Rotation", exact=True)).to_have_value("15")
            text_field.fill("Independent duplicate")
            expect(canvas.get_by_role("button", name="Text box: Added text box", exact=True)).to_be_visible()
            editor.get_by_role("button", name="Delete object", exact=True).click()
            editor.get_by_role("button", name="Cancel object deletion", exact=True).click()
            expect(text_field).to_have_value("Independent duplicate")
            editor.get_by_role("button", name="Delete object", exact=True).click()
            editor.get_by_role("button", name="Confirm object deletion", exact=True).click()
            expect(canvas.get_by_role("button", name="Text box: Independent duplicate", exact=True)).to_have_count(0)
            editor.get_by_role("button", name="Undo presentation", exact=True).click()
            expect(canvas.get_by_role("button", name="Text box: Independent duplicate", exact=True)).to_be_visible()
            editor.get_by_role("button", name="Redo presentation", exact=True).click()
            expect(canvas.get_by_role("button", name="Text box: Independent duplicate", exact=True)).to_have_count(0)
            editor.get_by_role("button", name="Add shape", exact=True).click()
            expect(text_field).to_be_disabled()
            png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==")
            picker = editor.locator('input[type="file"]')
            picker.set_input_files({"name": "invalid.png", "mimeType": "image/png", "buffer": b"not a PNG"})
            expect(canvas.locator("image")).to_have_count(0)
            picker.set_input_files({"name": "pixel.png", "mimeType": "image/png", "buffer": png})
            expect(canvas.locator("image")).to_have_count(1)
            expect(text_field).to_be_disabled()
            editor.get_by_label("Width", exact=True).fill("160")
            editor.get_by_label("Height", exact=True).fill("160")
            editor.get_by_role("button", name="Apply geometry", exact=True).click()
            editor.get_by_role("button", name="Duplicate object", exact=True).click()
            expect(canvas.locator("image")).to_have_count(2)
            editor.get_by_role("button", name="Delete object", exact=True).click()
            editor.get_by_role("button", name="Confirm object deletion", exact=True).click()
            expect(canvas.locator("image")).to_have_count(1)
            order = lambda: canvas.locator("g[data-object-id]").evaluate_all("(nodes) => nodes.map(n => n.getAttribute('data-object-id'))")
            original_order = order()
            image_id = canvas.locator("g[data-object-id]").filter(has=canvas.locator("image")).get_attribute("data-object-id")
            editor.get_by_label("Object", exact=True).select_option(image_id)
            editor.get_by_role("button", name="Send to back", exact=True).click()
            assert order() == [image_id] + [i for i in original_order if i != image_id]
            expect(editor.get_by_role("button", name="Send backward", exact=True)).to_be_disabled()
            editor.get_by_role("button", name="Undo presentation", exact=True).click()
            assert order() == original_order
            editor.get_by_role("button", name="Redo presentation", exact=True).click()
            editor.get_by_role("button", name="Bring to front", exact=True).click()
            assert order() == original_order
            editor.get_by_role("button", name="Align object right", exact=True).click()
            expect(editor.get_by_label("X", exact=True)).to_have_value("800")
            editor.get_by_role("button", name="Align object middle", exact=True).click()
            expect(editor.get_by_label("Y", exact=True)).to_have_value("190")
            expect(editor.get_by_role("button", name="Align object middle", exact=True)).to_be_disabled()
            editor.get_by_role("button", name="Undo presentation", exact=True).click()
            expect(editor.get_by_label("Y", exact=True)).to_have_value("80")
            editor.get_by_role("button", name="Redo presentation", exact=True).click()
            expect(editor.get_by_label("Y", exact=True)).to_have_value("190")
            first = canvas.locator("g[data-object-id]").first
            first_y = first.get_attribute("transform")
            image = canvas.locator("g[data-object-id]").last
            image_y = image.get_attribute("transform")
            editor.get_by_role("button", name="Multi-select objects", exact=True).click()
            editor.get_by_role("button", name="Object 1: text", exact=True).click()
            expect(editor.get_by_role("button", name="Delete object", exact=True)).to_be_disabled()
            expect(editor.get_by_role("button", name="Distribute horizontally", exact=True)).to_be_disabled()
            editor.get_by_role("button", name="Align selected top", exact=True).click()
            expect(editor.get_by_role("button", name="Align selected top", exact=True)).to_be_disabled()
            editor.get_by_role("button", name="Undo presentation", exact=True).click()
            assert first.get_attribute("transform") == first_y
            assert image.get_attribute("transform") == image_y
            editor.get_by_role("button", name="Redo presentation", exact=True).click()
            expect(editor.get_by_role("button", name="Align selected top", exact=True)).to_be_disabled()
            editor.get_by_role("button", name="Undo presentation", exact=True).click()

            editor.get_by_role("button", name="Next slide", exact=True).click()
            expect(editor.get_by_role("button", name="Multi-select objects", exact=True)).to_have_attribute("aria-pressed", "false")
            expect(text_field).to_have_value("Second slide")
            editor.get_by_role("button", name="Present", exact=True).click()
            playback = editor.get_by_role("region", name="Presentation playback")
            expect(playback).to_be_visible()
            expect(playback.get_by_role("img", name="Playback slide")).to_contain_text("Second slide")
            expect(canvas).to_be_hidden()
            expect(editor.get_by_role("button", name="Save revision", exact=True, include_hidden=True)).to_be_disabled()
            expect(playback.get_by_role("button", name="Playback next", exact=True)).to_be_disabled()
            page.keyboard.press("Home")
            expect(playback.get_by_role("img", name="Playback slide")).to_contain_text("Direct slide title")
            expect(playback.locator("image")).to_have_count(1)
            expect(playback.locator("foreignObject")).to_have_count(0)
            page.keyboard.press("End")
            expect(playback.get_by_role("img", name="Playback slide")).to_contain_text("Second slide")
            page.keyboard.press("Escape")
            expect(playback).to_be_hidden()
            expect(canvas).to_be_visible()
            expect(text_field).to_have_value("Second slide")
            expect(editor.get_by_role("button", name="Present", exact=True)).to_be_focused()
            selected = canvas.locator("g[data-object-id]").first
            selected.focus()
            page.keyboard.press("Control+d")
            expect(canvas.locator("g[data-object-id]")).to_have_count(2)
            page.keyboard.press("Delete")
            expect(editor.get_by_role("button", name="Cancel object deletion", exact=True)).to_be_focused()
            expect(canvas.locator("g[data-object-id]")).to_have_count(2)
            page.keyboard.press("Escape")
            expect(editor.get_by_role("button", name="Cancel object deletion", exact=True, include_hidden=True)).to_be_hidden()
            expect(canvas.locator("g[data-object-id]")).to_have_count(2)
            page.keyboard.press("Control+z")
            expect(canvas.locator("g[data-object-id]")).to_have_count(1)
            expect(text_field).to_have_value("Second slide")
            text_field.fill("Second slide edited")
            editor.get_by_role("button", name="Previous slide", exact=True).click()
            expect(canvas.get_by_role("button", name="Text box: Direct slide title", exact=True)).to_be_visible()
            editor.get_by_label("Speaker notes", exact=True).fill("Speaker notes saved")
            editor.get_by_role("button", name="Duplicate slide", exact=True).click()
            expect(text_field).to_have_value("Direct slide title")
            expect(editor.get_by_label("Speaker notes", exact=True)).to_have_value("Speaker notes saved")
            text_field.fill("Duplicate title")
            editor.get_by_role("button", name="Move slide down", exact=True).click()
            expect(editor.get_by_role("button", name="Move slide down", exact=True)).to_be_disabled()
            editor.get_by_role("button", name="Move slide up", exact=True).click()
            editor.get_by_role("button", name="Delete slide", exact=True).click()
            editor.get_by_role("button", name="Cancel slide deletion", exact=True).click()
            expect(text_field).to_have_value("Duplicate title")
            editor.get_by_role("button", name="Delete slide", exact=True).click()
            editor.get_by_role("button", name="Confirm slide deletion", exact=True).click()
            expect(text_field).to_have_value("Second slide edited")
            editor.get_by_role("button", name="Add slide", exact=True).click()
            expect(text_field).to_have_value("New slide")
            text_field.fill("Inserted slide")
            editor.get_by_role("button", name="Go to slide 1", exact=True).click()
            expect(text_field).to_have_value("Direct slide title")
            editor.get_by_role("button", name="Save revision", exact=True).click()
            expect(editor.locator('[role="status"]:visible')).to_have_text("Saved")
            editor.get_by_role("button", name="Close", exact=True).click()
            expect(export).to_be_enabled()
            with page.expect_download(timeout=15000) as info:
                export.click()
            download = info.value
            assert download.suggested_filename == "forge-workspace-saved.html"
            assert download.failure() is None
            saved = out / "saved-workspace.html"
            download.save_as(str(saved))
            saved_script, rows = inspect_html(saved)
            assert saved_script == script and len(rows["rows"]) == 2
            assert rows["format"] == "forge/sample-workspace" and rows["version"] == 1
            assert all(r["count"] >= 1 for r in rows["rows"])
            ctx.close()

            # A fresh browser context has no in-memory state from the first file.
            ctx, page = new_context()
            page.goto(saved.as_uri(), timeout=10000)
            library = page.locator("#library")
            editor = page.locator("#editor")
            expect(library.locator("li")).to_have_count(2)
            library.locator("li").filter(has_text=title).get_by_role("button", name="View", exact=True).click()
            expect(editor.get_by_label("Document title", exact=True)).to_have_value(title)
            expect(editor.locator('[data-kind="para"]').first.locator("strong")).to_have_text("alpha beta")
            expect(editor.locator("td,th")).to_have_count(9)
            expect(editor.locator('[data-kind="para"]').first).to_have_attribute("contenteditable", "false")
            expect(editor.locator('[data-document-image] img')).to_have_attribute("src", "data:image/png;base64," + base64.b64encode(document_png).decode())
            expect(editor.locator('[data-document-image] img')).to_have_css("width", "240px")
            expect(editor.get_by_role("button", name="Insert PNG document image", exact=True, include_hidden=True)).to_be_disabled()
            editor.get_by_role("button", name="Close", exact=True).click()
            library.locator("li").filter(has_text="Round-trip slides").get_by_role("button", name="View", exact=True).click()
            expect(editor.get_by_label("Speaker notes", exact=True)).to_have_value("Speaker notes saved")
            expect(editor.get_by_label("Speaker notes", exact=True)).not_to_be_editable()
            canvas = editor.get_by_label("Slide canvas", exact=True)
            expect(canvas.get_by_role("button", name="Text box: Direct slide title", exact=True)).to_be_visible()
            expect(canvas.locator("image")).to_have_count(1)
            expect(canvas.locator("image")).to_have_attribute("href", "data:image/png;base64," + base64.b64encode(png).decode())
            expect(canvas.get_by_role("button", name="Text box: Added text box", exact=True)).to_be_visible()
            expect(editor.get_by_label("Text", exact=True)).to_be_disabled()
            editor.get_by_role("button", name="Next slide", exact=True).click()
            expect(canvas.get_by_role("button", name="Text box: Second slide edited", exact=True)).to_be_visible()
            editor.get_by_role("button", name="Next slide", exact=True).click()
            expect(canvas.get_by_role("button", name="Text box: Inserted slide", exact=True)).to_be_visible()
            expect(editor.get_by_label("Rotation", exact=True)).to_be_disabled()
            expect(editor.get_by_role("button", name="Insert PNG image", exact=True)).to_be_disabled()
            for action in ("Multi-select objects", "Align object left", "Align object center", "Align object right", "Align object top", "Align object middle", "Align object bottom", "Bring forward", "Send backward", "Bring to front", "Send to back", "Undo presentation", "Redo presentation", "Duplicate object", "Delete object", "Add slide", "Duplicate slide", "Delete slide", "Move slide up", "Move slide down"):
                expect(editor.get_by_role("button", name=action, exact=True)).to_be_disabled()
            editor.get_by_role("button", name="Present", exact=True).click()
            expect(editor.get_by_role("region", name="Presentation playback")).to_be_visible()
            editor.get_by_role("button", name="End presentation", exact=True).click()
            expect(text_field).to_be_disabled()
            editor.get_by_role("button", name="Close", exact=True).click()
            with page.expect_download(timeout=15000) as info:
                library.get_by_role("button", name="Save workspace HTML", exact=True).click()
            second = out / "resaved-workspace.html"
            info.value.save_as(str(second))
            assert inspect_html(second) == (script, rows)
            ctx.close()
            # Invalid data must not silently seed a new library.
            invalid = out / "invalid-workspace.html"
            invalid.write_text(source.read_text().replace('<template id="workspace-data">null</template>', '<template id="workspace-data">{}</template>', 1))
            ctx, page = new_context()
            page.goto(invalid.as_uri(), timeout=10000)
            expect(page.locator("#status")).to_contain_text("Workspace could not open")
            expect(page.locator("#library li")).to_have_count(0)
            ctx.close()
            assert not failures, failures
            print("CHROMIUM_COMBINED_WORKSPACE_PASS: native text-box editing, download, fresh-context reopen, re-export, invalid manifest refusal")
        finally:
            browser.close()


if __name__ == "__main__":
    run(pathlib.Path(os.environ["BENTO_COMBINED_HTML"]).resolve(strict=True), pathlib.Path(os.environ["BENTO_COMBINED_EVIDENCE"]).resolve(strict=True))
