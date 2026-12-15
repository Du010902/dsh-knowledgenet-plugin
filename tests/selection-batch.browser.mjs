import assert from "node:assert/strict";
import { test } from "node:test";
import { startEditorBrowser } from "./support/editor-browser.mjs";

const setup = `
window.mountBatch = () => {
  document.body.insertAdjacentHTML("beforeend", [
    '<div data-row-key="workspace:w1"><div data-row-key="session:s1" aria-selected="true"></div></div>',
    '<div data-conversation-content data-conversation-session="s1" data-conversation-region="chat">',
    '<div data-conversation-scroll><p id="one" data-text-interaction-source>矩阵乘法</p>',
    '<p id="two" data-text-interaction-source>梯度</p></div></div>'
  ].join(""));
  window.calls = [];
  window.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : {kind:"get", url};
    window.calls.push(body);
    const data = await window.respond?.(body) ?? {
      ok:true, library:{root:"D:/A/.dsh_knowledge"}, nodes:[{id:"owner",title:"自注意力"}]
    };
    return {ok:true, json:async () => data};
  };
  root.render(React.createElement(window.plugin.ChatSelectionBar, {
    sessionId:"s1",
    useWorkspaces: () => ({items:[{workspaceId:"w1", path:"D:/A", sessionIds:["s1"]}]}),
    copy:{addNode:"添加节点",addStandalone:"创建独立节点",addPrereq:"添加为前置",cancel:"取消",recommended:"最近用过",
      searchHint:"搜索",searching:"正在搜索",noResult:"无结果",failed:"失败",reuse:"复用",
      createAnyway:"仍然创建",candidatesTitle:"相近节点",candidatesMessage:"选择已有节点"}
  }));
};
window.selectLine = id => {
  const range = document.createRange();
  range.selectNodeContents(document.getElementById(id));
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  const rect = range.getBoundingClientRect();
  document.dispatchEvent(new MouseEvent("mouseup", {
    bubbles:true,button:0,clientX:rect.left + rect.width / 2,clientY:rect.top + 2
  }));
};`;

async function batch(t) {
  const browser = await startEditorBrowser({extraExports:["ChatSelectionBar"], setup});
  t.after(() => browser.close());
  const {page, errors} = browser;
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(7500);
  await page.evaluate(() => window.mountBatch());
  await page.waitForFunction(() => document.getElementById("knowledgenet-selection-style"));
  await page.evaluate(() => window.selectLine("one"));
  await page.locator(".kn-sel-action").first().click();
  const dialog = page.locator(".kn-pick-dialog");
  await dialog.waitFor();
  await page.evaluate(() => window.selectLine("two"));
  await dialog.locator(".kn-ms-chip").nth(1).waitFor();
  return {page, dialog, submit: dialog.locator(".kn-pick-btn.is-primary")};
}

test("standalone partial failure keeps only failed edits for retry and uses the same library", async t => {
  const {page, dialog, submit} = await batch(t);
  await page.evaluate(() => {
    window.respond = req => {
      if (req.kind === "create-node" && req.title === "矩阵乘法") {
        window.respond = undefined;
        return {ok:false, error:{message:"文件占用"}};
      }
    };
  });
  await submit.click();
  await dialog.getByRole("alert").filter({hasText:"文件占用"}).waitFor();
  assert.equal(await dialog.locator(".kn-ms-chip input").inputValue(), "矩阵乘法");
  await submit.click();
  await dialog.waitFor({state:"detached"});
  const writes = await page.evaluate(() => window.calls.filter(c => c.kind === "create-node"));
  assert.deepEqual(writes.map(r => r.title), ["矩阵乘法","梯度","矩阵乘法"]);
  assert.ok(writes.every(r => r.root === "D:/A/.dsh_knowledge"));
});

test("old searches cannot override results, and Escape on a candidate does not create or repeat earlier items", async t => {
  const {page, dialog, submit} = await batch(t);
  await page.evaluate(() => {
    window.respond = req => {
      if (req.kind === "search-nodes" && req.query === "slow") return new Promise(resolve => {
        window.sendOld = () => resolve({ok:true,nodes:[{id:"wrong", title:"旧结果"}]});
      });
      if (req.kind === "add-prerequisite" && req.title === "梯度" && !req.toId && !req.create) {
        return {ok:true,added:{candidates:[{id:"grad1",title:"梯度一"},{id:"grad2",title:"梯度二"}]}};
      }
    };
  });
  await dialog.getByRole("radio").last().check();
  await dialog.locator(".kn-pick-empty").filter({hasNotText:"正在读取"}).waitFor();
  const search = dialog.getByRole("searchbox");
  await search.fill("slow");
  await page.waitForFunction(() => window.sendOld !== undefined);
  await search.fill("注意力");
  const row = dialog.locator(".kn-pick-row").filter({hasText:"自注意力"});
  await row.waitFor();
  await page.evaluate(() => window.sendOld());
  await row.click();
  await submit.click();
  const choice = page.locator(".kn-candidate").last();
  await choice.waitFor();
  const first = page.locator(".kn-candidate").first();
  await first.press("ArrowDown");
  assert.equal(await choice.getAttribute("aria-pressed"), "true");
  assert.ok(await choice.evaluate(button => button === document.activeElement));
  await choice.press("Home");
  assert.equal(await first.getAttribute("aria-pressed"), "true");
  await page.keyboard.press("Escape");
  await choice.waitFor({state:"detached"});
  assert.equal(await dialog.locator(".kn-ms-chip input").inputValue(), "梯度");
  await submit.click();
  await choice.click();
  await page.locator(".kn-modal-primary").click();
  await dialog.waitFor({state:"detached"});
  const writes = await page.evaluate(() => window.calls.filter(c => c.kind === "add-prerequisite"));
  assert.deepEqual(writes.map(r => r.title), ["矩阵乘法", "梯度", "梯度", "梯度二"]);
  assert.ok(writes.every(r => r.root === "D:/A/.dsh_knowledge" && r.fromId === "owner" && r.create === false));
  assert.equal(writes.at(-1).toId, "grad2");
});

test("switching conversations while a write is pending stops the remaining batch", async t => {
  const {page, dialog, submit} = await batch(t);
  await page.evaluate(() => {
    window.respond = req => {
      if (req.kind === "create-node") return new Promise(resolve => {
        window.finishWrite = () => resolve({ok:true});
      });
    };
  });
  await submit.click();
  await page.waitForFunction(() => !!window.finishWrite);
  await page.evaluate(() => {
    document.querySelector("[data-conversation-session]").dataset.conversationSession = "s2";
    window.finishWrite();
  });
  await dialog.waitFor({state:"detached"});
  const writes = await page.evaluate(() => window.calls.filter(r => r.kind === "create-node"));
  assert.deepEqual(writes.map(r => r.title), ["矩阵乘法"]);
});

test("keyboard navigation selects a prerequisite without submitting, even with duplicate long titles", async t => {
  const {page, dialog, submit} = await batch(t);
  await page.evaluate(() => {
    window.respond = req => req.kind === "search-nodes" ? {
      ok: true, nodes: Array.from({length: 16}, (_, i) =>
        ({id: String(i), title: "同名知识点".repeat(15), path: "chapter/" + i + ".md"})),
    } : undefined;
  });
  await dialog.getByRole("radio").last().check();
  const search = dialog.getByRole("searchbox");
  await search.fill("知识点");
  const rows = dialog.locator(".kn-pick-row");
  await rows.last().waitFor();
  const focused = locator => locator.evaluate(el => el === document.activeElement);
  await search.evaluate(el => el.dispatchEvent(new KeyboardEvent("keydown", {
    key: "ArrowDown", bubbles: true, cancelable: true, isComposing: true,
  })));
  assert.ok(await focused(search), "IME retains arrow keys");
  await search.press("ArrowDown");
  assert.ok(await focused(rows.first()));
  await page.keyboard.press("ArrowUp");
  assert.ok(await focused(search));
  await page.keyboard.press("ArrowUp");
  assert.ok(await focused(rows.last()));
  await page.keyboard.press("Home");
  assert.ok(await focused(rows.first()));
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  assert.equal(await rows.last().getAttribute("aria-pressed"), "true");
  assert.ok(await submit.isEnabled());
  assert.equal(await page.evaluate(() => window.calls.filter(c => c.kind === "add-prerequisite").length), 0);
  assert.ok(await rows.last().evaluate(row => {
    const label = row.querySelector("small")?.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    return label && label.bottom <= rect.bottom && row.scrollWidth <= row.clientWidth;
  }));
});

test("dragged picker stays inside a shrinking viewport when the target area opens", async t => {
  const {page, dialog, submit} = await batch(t);
  await dialog.locator(".kn-ms-chip input").first().fill("中文English".repeat(24));
  const handle = await dialog.locator(".kn-pick-head").boundingBox();
  const {width, height} = page.viewportSize();
  await page.mouse.move(handle.x + 20, handle.y + 10);
  await page.mouse.down();
  await page.mouse.move(width - 5, height - 5);
  await page.mouse.up();
  await dialog.getByRole("radio").last().check();
  await dialog.getByRole("searchbox").fill("注意力");
  await dialog.locator(".kn-pick-row").first().waitFor();
  for (const size of [{width, height}, {width: 320, height: 420}]) {
    await page.setViewportSize(size);
    assert.ok(await dialog.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 7 && box.top >= 7 && box.right <= innerWidth - 7 && box.bottom <= innerHeight - 7;
    }), "dialog follows both the viewport and its own resized box");
    assert.ok(await dialog.evaluate(el => [el, ...el.querySelectorAll(".kn-pick-content, .kn-ms-composer, .kn-pick-foot")]
      .every(item => item.scrollWidth <= item.clientWidth + 1)), "no horizontal scrolling");
    const footer = await submit.boundingBox();
    assert.ok(footer.y >= 0 && footer.y + footer.height <= size.height);
  }
  assert.ok(await dialog.locator(".kn-pick-content").evaluate(el => el.scrollHeight > el.clientHeight));
  await dialog.locator(".kn-pick-row").first().click();
  assert.ok(await submit.isEnabled());
});

test("keyboard removal keeps focus on the next useful control", async t => {
  const {page, dialog, submit} = await batch(t);
  const buttons = dialog.locator(".kn-ms-remove");
  await buttons.last().focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelectorAll(".kn-ms-remove").length === 1);
  assert.ok(await buttons.first().evaluate(button => button === document.activeElement));
  await page.keyboard.press("Space");
  await dialog.locator(".kn-ms-placeholder").waitFor();
  assert.ok(await dialog.getByRole("radio").first().evaluate(radio => radio === document.activeElement));
  assert.equal(await submit.isEnabled(), false);
});

test("editing chips, choosing the first match and clearing search stay in the picker without writing", async t => {
  const {page, dialog, submit} = await batch(t);
  await dialog.getByRole("radio").last().check();
  const chip = dialog.locator(".kn-ms-chip input");
  const focused = locator => locator.evaluate(el => el === document.activeElement);
  await chip.first().press("Enter");
  assert.ok(await focused(chip.last()));
  await chip.last().press("Enter");
  const search = dialog.getByRole("searchbox");
  assert.ok(await focused(search));
  await search.fill("注意力");
  const row = dialog.locator(".kn-pick-row");
  await row.waitFor();
  assert.equal(await row.locator("mark").innerText(), "注意力");
  await search.dispatchEvent("keydown", {key:"Enter", isComposing:true});
  assert.equal(await submit.isEnabled(), false);
  await search.press("Enter");
  assert.equal(await row.getAttribute("aria-pressed"), "true");
  assert.equal(await submit.isEnabled(), true);
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  assert.equal(await submit.isEnabled(), false);
  await search.press("Escape");
  await dialog.waitFor({state:"detached"});
  assert.equal(await page.evaluate(() => window.calls.some(r => r.kind === "add-prerequisite" || r.kind === "create-node")), false);
});
