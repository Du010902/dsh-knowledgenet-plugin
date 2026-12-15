import assert from "node:assert/strict";
import { test } from "node:test";
import { startEditorBrowser } from "./support/editor-browser.mjs";

const setup = `
  window.reads = [];
  window.writes = [];
  window.fetch = async (url, opts) => {
    if (opts?.body) {
      const body = JSON.parse(opts.body);
      if (body.kind !== 'image-save') return Response.json({ok:true});
      window.writes.push(body.name);
      if (window.failUpload) return Response.json({ok:false,error:{message:'无法保存图片'}});
      if (window.waitUpload) await new Promise(resolve => window.finishUpload = resolve);
      return Response.json({ok:true,path:'image/photo.png'});
    }
    const path = new URL(url, location.href).searchParams.get('path');
    window.reads.push(path);
    if (path.includes("missing") && window.reads.length === 1) return new Response("",{status:404});
    const canvas = document.createElement('canvas');
    canvas.width = 180;
    canvas.height = 50;
    return new Response(await new Promise(resolve => canvas.toBlob(resolve)));
  };
`;

async function start(t, markdown) {
  const browser = await startEditorBrowser({ setup });
  t.after(() => browser.close());
  const { page, errors } = browser;
  page.setDefaultTimeout(10000);
  await browser.mount(markdown);
  t.after(() => assert.deepEqual(errors, []));
  return browser;
}

test("缺图显示失败提示，按键重试只读一次，复用同路径的请求，正文不随显示状态变化", async t => {
  const h = await start(t, '![1.00](image/missing.png "图注")\n\n![1.00](image/missing.png "图二")');
  const { page } = h;
  const failed = page.locator('.image-wrapper[data-kn-image="error"]');
  await failed.nth(1).waitFor();
  const before = await h.flush();
  assert.equal(await failed.first().getAttribute("data-kn-message"), "图片加载失败，点击重试");
  assert.deepEqual(await page.evaluate(() => window.reads), ["image/missing.png"]);
  await failed.first().locator("img").press("Enter");
  await page.locator('.image-wrapper[data-kn-image="ready"]').waitFor();
  await failed.first().locator("img").click();
  await page.locator('.image-wrapper[data-kn-image="ready"]').nth(1).waitFor();
  assert.deepEqual(await page.evaluate(() => window.reads), ["image/missing.png", "image/missing.png"]);
  assert.equal(await h.flush(), before);
});

test("图注立即可保存，组合输入期间不提前提交，回车继续书写且保留图片", async t => {
  const h = await start(t, '> ![1.00](image/photo.png "旧图注")\n>\n> 下一行');
  const { page } = h;
  const caption = page.locator(".caption-input");
  await caption.fill("新图注");
  assert.match(await h.flush(), /"新图注"/);
  await caption.evaluate(el => {
    el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    el.value = "新图注shu";
    el.dispatchEvent(new InputEvent("input", {bubbles: true, isComposing:true}));
    el.dispatchEvent(new KeyboardEvent("keydown", { key:"Enter", isComposing:true, bubbles:true }));
  });
  assert.equal(await caption.evaluate(el => el === document.activeElement), true);
  assert.equal(await page.locator(".image-wrapper img").getAttribute("alt"), "新图注");
  await caption.evaluate(el => {
    el.value = "新图注说明";
    el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  });
  await caption.press("Enter");
  await page.keyboard.insertText("接着写");
  assert.match(await h.flush(), /> !\[1\.00\]\(image\/photo\.png "新图注说明"\)\n>\n> 接着写下一行/);
});

test("空图片支持键盘确认，中文输入法的 Enter 不会提交未完成的链接", async t => {
  const h = await start(t, '![1.00]()');
  const { page } = h;
  const link = page.locator(".link-input-area");
  await link.fill("image/photo.png");
  await link.dispatchEvent("keydown", { key:"Enter", isComposing:true });
  await link.dispatchEvent("keydown", { key:"Enter", keyCode:229 });
  assert.equal(await link.count(), 1);
  await link.press("Escape");
  assert.equal(await link.inputValue(), "");
  await link.fill(" image/photo.png ");
  await link.press("Enter");
  await page.waitForFunction(() => document.activeElement?.matches(".ProseMirror"));
  await page.keyboard.insertText("图片下方");
  assert.match(await h.flush(), /!\[1\.00\]\(image\/photo\.png(?: "")?\)\n\n图片下方/);
  const operation = page.locator(".operation-item");
  await operation.press("Space");
  await page.waitForFunction(() => document.activeElement?.matches(".caption-input"));
  await page.locator(".caption-input").press("Escape");
  assert.equal(await page.locator(".image-wrapper img").evaluate(el => el === document.activeElement), true);
});

test("上传失败可重选同名文件，保存期间离开图片时迟到的成功响应不抢焦点", async t => {
  const h = await start(t, '![1.00]()\n\n正文');
  const { page } = h;
  const file = { name: "photo.png", mimeType: "image/png", buffer: Buffer.from("png") };
  const input = page.locator('.image-edit input[type="file"]');
  await page.evaluate(() => { window.failUpload = true; });
  await input.setInputFiles(file);
  await page.locator('.image-edit[data-kn-upload-error="无法保存图片"]').waitFor();
  assert.equal(await input.inputValue(), "");
  await page.evaluate(() => { window.failUpload = false; window.waitUpload = true; });
  await input.setInputFiles(file);
  await page.locator('.image-edit[aria-busy="true"]').waitFor();
  await page.waitForFunction(() => !!window.finishUpload);
  await page.locator(".ProseMirror p").last().click();
  await page.keyboard.press("End");
  await page.evaluate(() => window.finishUpload());
  await page.locator('.image-wrapper[data-kn-image="ready"]').waitFor();
  await page.keyboard.insertText("继续");
  assert.deepEqual(await page.evaluate(() => window.writes), ["photo.png", "photo.png"]);
  assert.match(await h.flush(), /image\/photo\.png(?: "")?\)\n\n正文继续/);
  await h.mount('![1.00](image/photo.png "图注")\n\n![1.00]()', true);
  assert.equal(await page.locator(".caption-input").evaluate(el => el.readOnly), true);
  assert.equal(await page.locator(".link-input-area").isDisabled(), true);
  assert.equal(await page.locator('input[type="file"]').isDisabled(), true);
  assert.equal(await page.locator(".operation-item").getAttribute("tabindex"), "-1");
});
