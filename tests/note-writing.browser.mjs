import assert from "node:assert/strict";
import { test } from "node:test";
import { startEditorBrowser } from "./support/editor-browser.mjs";

test("starting a list inside a paragraph keeps the suffix, marks and caret; undo restores the marker", async t => {
  const h = await startEditorBrowser();
  t.after(() => h.close());
  const { page } = h;
  for (const [marker, tag] of [["*", "ul"], ["1.", "ol"], ["7.", "ol"]]) {
    await h.mount("abcd **bold**");
    const paragraph = page.locator(".ProseMirror p").first();
    await paragraph.click();
    // Simulate the caret moving and Shift+Enter arriving in the same frame.
    await paragraph.evaluate(p => {
      document.getSelection().collapse(p.firstChild, 2);
      p.closest(".ProseMirror").dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter", keyCode: 13, shiftKey: true, bubbles: true, cancelable: true,
      }));
    });
    await page.keyboard.type(marker + " ");
    const item = page.locator(".ProseMirror " + tag + " li p").first();
    await item.waitFor({ timeout: 3000 });
    assert.equal(await item.innerText(), "cd bold");
    assert.equal(await item.locator("strong").innerText(), "bold");
    if (tag === "ol") assert.equal(await page.locator(".ProseMirror ol").evaluate(el => el.start), parseInt(marker, 10));
    await page.keyboard.press("Control+z");
    assert.equal(await page.locator(".ProseMirror li").count(), 0);
    assert.equal(await page.locator(".ProseMirror p").first().textContent(), "ab" + marker + "cd bold");
    await page.keyboard.press("Control+Shift+z");
    await page.keyboard.type("X");
    assert.equal(await item.innerText(), "Xcd bold");
  }
  assert.deepEqual(h.errors, []);
});

test("Ctrl+Enter toggles the current task without losing formatting, nested items or cursor", async t => {
  const h = await startEditorBrowser();
  t.after(() => h.close());
  const { page } = h;
  await h.mount("- [ ] **one** item\n  - [x] child");
  const task = page.locator(".ProseMirror li p").first();
  await task.click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await page.keyboard.press("Control+Enter");
  await page.locator(".ProseMirror .label.checked").nth(1).waitFor({ timeout: 3000 });
  assert.equal(await task.innerText(), "one item!");
  assert.equal(await task.locator("strong").innerText(), "one");
  assert.equal(await page.locator(".ProseMirror li li").count(), 1);
  await page.keyboard.press("Control+z");
  assert.equal(await task.innerText(), "one item!");
  await page.locator(".ProseMirror .label.unchecked").waitFor({ timeout: 3000 });
  await page.keyboard.press("Control+Enter");
  await page.keyboard.type("Z");
  assert.equal(await task.innerText(), "one item!Z");
  await page.locator(".ProseMirror").evaluate(el => el.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, isComposing: true, bubbles: true })));
  assert.equal(await page.locator(".ProseMirror .label.checked").count(), 2);
  assert.deepEqual(h.errors, []);
});

test("paste a single web address over a selection to link it, plain paste still replaces it", async t => {
  const h = await startEditorBrowser();
  t.after(() => h.close());
  const { page } = h;
  await h.mount("read **this**");
  const line = page.locator(".ProseMirror p").first();
  // Exercise the same-frame case, before selectionchange reaches ProseMirror.
  const selectLine = async () => {
    await line.click();
    await line.evaluate(p => {
      document.addEventListener("paste", () => document.getSelection().selectAllChildren(p),
        { capture: true, once: true });
    });
  };
  await selectLine();
  const url = "https://example.org/notes?q=1";
  await h.paste(url);
  assert.equal(await line.innerText(), "read this");
  assert.equal(await line.locator("a").first().getAttribute("href"), url);
  assert.equal(await line.locator("strong").innerText(), "this");
  await page.keyboard.press("Control+z");
  assert.equal(await line.locator("a").count(), 0);
  assert.equal(await line.innerText(), "read this");
  await selectLine();
  await h.paste(url, { plainShortcut: true });
  assert.equal(await line.innerText(), url);
  assert.equal(await line.locator("a").count(), 0);
  assert.deepEqual(h.errors, []);
});
