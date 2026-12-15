import assert from "node:assert/strict";
import { test } from "node:test";
import { startEditorBrowser } from "./support/editor-browser.mjs";

// Keep the real bundle, Shadow DOM, editor and browser event handling. Only the host responses are simulated.
const setup = `
window.mountPanel = () => {
  const app = document.getElementById("app");
  app.style.cssText = "width:410px;height:660px;overflow:hidden";
  const theme = document.createElement('style');
  theme.textContent = [
    ':root { --dsw-alias-label-primary:#252930; --dsw-alias-label-secondary:#515967; --dsw-alias-bg-layer-1:#fff; --dsw-alias-bg-layer-2:#f1f3f6; --dsw-alias-bg-base:#fafbfc; --dsw-alias-border-l1:#e7e9ed; --dsw-alias-border-l2:#d5dae1; --dsw-alias-state-idle-primary:#687382; --dsw-alias-brand-primary:#2765ce; --dsw-alias-state-success-primary:#168657; --dsw-alias-state-error-primary:#c53043; --dsw-alias-state-warn-primary:#be7810; }',
    ':root.dark { color-scheme:dark; --dsw-alias-label-primary:#ededf0; --dsw-alias-label-secondary:#bec5cf; --dsw-alias-bg-layer-1:#252629; --dsw-alias-bg-layer-2:#36393f; --dsw-alias-bg-base:#202124; --dsw-alias-border-l1:#3a3b42; --dsw-alias-border-l2:#4a4b52; --dsw-alias-state-idle-primary:#a6abb5; --dsw-alias-brand-primary:#83b4ff; --dsw-alias-state-success-primary:#63bd8d; }',
  ].join(' ');
  document.head.append(theme);
  const names = ['注意力机制','词向量','词向量','缩放因子','梯度下降','残差连接','矩阵乘法','层归一化'];
  window.requests = [];
  window.envelope = data => ({ok:true,status:200,json:async()=>data,text:async()=>JSON.stringify(data)});
  window.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : {kind:"get", root:new URL(url, location.href).searchParams.get("root")};
    window.requests.push(body);
    const override = await window.respond?.(body);
    if (override) return window.envelope(override);
    const nodes = names.map((title,i)=>({ id:"n"+i, title: title + (body.root === "D:/B" ? " B" : ""), status:"todo",
      path:"Nodes/"+title+(i===2?"-2":"")+".md",aliases:["topic"+i],revision:1,health:"ok"}));
    if (body.kind === "get") return window.envelope({ok:true,library:{root:body.root,libraryId:body.root},nodes,edges:[],
      goals:[],focusId:"n0",revision:1,understanding:{n1:true}});
    if (body.kind === "read-node-document" || body.kind === "save-node-document") return window.envelope({ok:true,document:{
      nodeId:body.nodeId,title:nodes.find(n=>n.id===body.nodeId).title,text:body.text??"## 自注意力\\n\\n每个词会根据上下文给其他词分配权重。",path:"Nodes/A.md",hash:"v1",revision:1}});
    if (body.kind === "list-node-questions") return window.envelope({ok:true,groups:[
      {id:"g1",title:"为什么要除以维度的平方根？",source:{kind:"chat",sessionId:"s"},processed:false},
      {id:"g2",title:"注意力机制",source:{kind:"note",nodeId:"n0"},processed:false}],
      questions:["方差与缩放因子的关系","Softmax 的梯度变化","如何理解权重矩阵？"].map((title,i)=>({id:"q"+i,title,processed:i===0,groupId:i===2?"g2":"g1"}))});
    return window.envelope({ok:true,plans:[],root:body.root ?? 'D:/A',cwd:'D:/A',conversations:[],leaseMs:30000});
  };
  window.scope = path => root.render(React.createElement(window.plugin.GraphPanel,{
    sessionId:'s',useWorkspaces:()=>({items:[{path,sessionIds:['s']}]})
  }));
  window.scope('D:/A');
};`;

async function panel(t) {
  const browser = await startEditorBrowser({ extraExports: ["GraphPanel"], setup });
  t.after(() => browser.close());
  const { page, errors } = browser;
  page.setDefaultTimeout(7500);
  await page.evaluate(() => window.mountPanel());
  await page.locator(".kn-sel-edit").waitFor();
  t.after(() => assert.deepEqual(errors, []));
  return page;
}

const menu = page => page.evaluate(() => window.dispatchEvent(new CustomEvent("knowledgenet:node-context-menu",
  {detail:{nodeId:"n0",x:innerWidth-3,y:innerHeight-3}})));
const capture = async (page, file) => {
  if (process.env.KN_SCREENSHOTS) await page.locator("#app").screenshot({ path: "tmp/kn-" + file + ".png" });
};

test("space hints match the scene, search returns keyboard focus and the note isolates the 3D view", async t => {
  const page = await panel(t);
  const canvas = page.locator(".universe");
  await canvas.waitFor();
  assert.doesNotMatch(await canvas.getAttribute("aria-label"), /Shift|平移|定位/);
  assert.equal((await canvas.locator(".universe-hint").innerText()).trim(), "拖动旋转");
  assert.equal(await canvas.locator(".universe-offstage, kbd").count(), 0);
  const search = page.locator(".kn-search-field");
  await search.fill("topic3");
  await search.press("Enter");
  await page.waitForFunction(() => {
    const root = document.querySelector('#app > div > div').shadowRoot;
    return root.activeElement === root.querySelector(".universe");
  });
  assert.equal(await page.locator(".kn-sel-title").innerText(), "缩放因子");
  await page.locator(".kn-sel-edit").click();
  await page.locator(".kn-editor .ProseMirror").waitFor();
  assert.equal(await canvas.evaluate(el => el.closest(".kn-graph-stage").inert), true);
  await page.locator(".kn-editor-close").click();
  await page.locator(".kn-editor").waitFor({ state: "detached" });
  assert.equal(await canvas.evaluate(el => el.closest(".kn-graph-stage").inert), false);
});

test("graph keyboard search, composition and the create shortcut keep their focus inside the panel", async t => {
  const page = await panel(t);
  const canvas = page.locator(".universe");
  const search = page.locator(".kn-search-field");
  await canvas.press("/");
  await search.waitFor();
  assert.ok(await search.evaluate(el => el === el.getRootNode().activeElement));
  await search.dispatchEvent("compositionstart");
  await search.fill("topic");
  assert.equal(await page.locator(".kn-search-list").count(), 0);
  await search.dispatchEvent("compositionend");
  await search.press("PageDown");
  assert.match(await search.getAttribute("aria-activedescendant"), /-7$/);
  await search.press("PageUp");
  assert.match(await search.getAttribute("aria-activedescendant"), /-0$/);
  await search.press("Escape");
  await search.press("Escape");
  assert.ok(await canvas.evaluate(el => el === el.getRootNode().activeElement));
  const shortcut = page.locator(".kn-quick-create");
  await shortcut.press("Enter");
  await page.locator(".kn-prompt-input").press("Escape");
  await shortcut.evaluate(el => new Promise(resolve => requestAnimationFrame(() => resolve())));
  assert.ok(await shortcut.evaluate(el => el === el.getRootNode().activeElement));
  assert.equal(await page.evaluate(() => window.requests.some(req => req.kind === "create-node")), false);
});

test("outline tracks duplicate and edited headings, docks only when space permits and jumps without editing", async t => {
  const page = await panel(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => {
    document.getElementById("app").style.width = "1200px";
    const rows = Array.from({length:12}, (_, i) => "第 " + (i + 1) + " 个自然段。");
    const text = ["# 计划", "## 同名", ...rows, "> ### 子标题", "## 同名", ...rows,
      "## 附注", "参考资料", "## 结论", "回顾"].join("\n\n");
    window.respond = req => req.kind === "read-node-document"
      ? {ok:true,document:{nodeId:req.nodeId,title:"计划",text,path:"Nodes/A.md",hash:"v1",revision:1}} : null;
  });
  await page.locator(".kn-sel-edit").click();
  const editor = page.locator(".kn-editor");
  const body = editor.locator(".kn-editor-body");
  const toggle = editor.locator(".kn-outline-toggle");
  const nav = editor.locator(".kn-outline");
  await editor.locator('.kn-outline[data-docked="true"]').waitFor();
  assert.equal(await nav.locator("button").count(), 6);
  const duplicate = editor.locator(".ProseMirror h2").filter({hasText:"同名"});
  await nav.getByRole("button", {name:"同名",exact:true}).last().click();
  await duplicate.last().evaluate(el => {
    if (Math.abs(el.getBoundingClientRect().top - el.closest(".kn-editor-body").getBoundingClientRect().top - 24) > 2)
      throw new Error("did not land on the exact second heading");
  });
  assert.equal(await editor.getAttribute("data-dirty"),"false");
  await page.keyboard.insertText("新的");
  await nav.getByText("新的同名").waitFor();
  assert.deepEqual(await editor.locator(".ProseMirror h2").allTextContents(), ["同名", "新的同名", "附注", "结论"]);
  await page.keyboard.press("Control+z");
  await nav.getByText("新的同名").waitFor({state:"detached"});
  for (const label of ["附注", "结论", "附注"]) {
    await nav.getByText(label).click();
    await body.evaluate(el => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await nav.locator('[aria-current="location"]').textContent(), label);
  }
  await body.evaluate(el => el.scrollTop = 0);
  await nav.locator('[aria-current="location"]').filter({hasText:"计划"}).waitFor();
  await editor.locator(".kn-editor-tools > .kn-question-toggle").click();
  await nav.waitFor({state:"detached"});
  await editor.locator(".kn-editor-tools > .kn-question-toggle").click();
  await nav.waitFor();
  await page.locator("#app").evaluate(el => el.style.width = "320px");
  await nav.waitFor({state:"detached"});
  await toggle.press("ArrowDown");
  await nav.locator("button:focus").waitFor();
  await page.keyboard.press("End");
  assert.equal(await nav.locator("button:focus").textContent(), "结论");
  assert.ok(await nav.evaluate(el => el.getBoundingClientRect().right <= el.closest(".kn-editor").getBoundingClientRect().right));
  await page.keyboard.press("Escape");
  assert.ok(await toggle.evaluate(el => el === el.getRootNode().activeElement));
  await toggle.click();
  await nav.getByText("子标题").click();
  await nav.waitFor({state:"detached"});
  await page.keyboard.insertText("嵌套");
  assert.equal(await editor.locator(".ProseMirror h3").textContent(), "嵌套子标题");
});

test("graph search, late DOM focus, dirty switch cancellation, refresh failure and workspace identity", async t => {
  const page = await panel(t);
  const search = page.locator(".kn-search-field");
  await search.fill("topic");
  await search.dispatchEvent("keydown", { key: "ArrowDown", isComposing: true });
  await search.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  assert.equal(await search.inputValue(), "topic");
  assert.match(await search.getAttribute("aria-activedescendant"), /-0$/);
  for (let i = 0; i < 7; i++) await search.press("ArrowDown");
  await page.waitForFunction(() => {
    const list = document.querySelector('#app > div > div').shadowRoot.querySelector(".kn-search-list");
    return list.scrollTop > 0 && list.lastElementChild.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom;
  });
  await capture(page, "search");
  await search.press("Escape");
  await page.locator(".kn-sel-edit").click();
  const editor = page.locator(".kn-editor .ProseMirror");
  await editor.waitFor();
  await editor.press("Control+End");
  await page.keyboard.insertText("草稿");
  await search.fill("残差连接");
  await search.press("Enter");
  await page.locator(".kn-modal").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".kn-modal").waitFor({state:"detached"});
  await page.evaluate(() => { window.respond = b => b.kind === "get" ? {ok:false,error:{code:"offline",message:"暂时无法刷新"}} : null; });
  await page.locator(".kn-head-panel > button").last().click();
  await page.locator(".kn-refresh-error").waitFor();
  assert.match(await editor.innerText(), /草稿/);
  await page.evaluate(() => { window.respond = null; });
  await page.locator(".kn-refresh-error button").click();
  await page.locator(".kn-refresh-error").waitFor({state:"detached"});
  await editor.press("Control+s");
  await page.waitForFunction(() => window.requests.some(r => r.kind === "save-node-document"));
  await page.locator(".kn-editor-title").filter({hasText:"注意力机制"}).waitFor();
  await page.evaluate(() => window.scope("D:/B"));
  await page.locator(".kn-sel-title").filter({hasText:"注意力机制 B"}).waitFor();
  assert.equal(await editor.count(), 0);
  assert.equal(await page.evaluate(() => window.requests.some(r => r.kind === "read-node-document" && r.root === "D:/B")), false);
});

test("switching workspaces immediately after typing preserves the last edit only in the original library", async t => {
  const page = await panel(t);
  await page.locator(".kn-sel-edit").click();
  const editor = page.locator(".kn-editor .ProseMirror[contenteditable=true]").filter({hasText:"每个词会根据上下文"});
  await editor.click();
  await editor.press("Control+End");
  // Switch before Milkdown can report its debounced Markdown update.
  await page.keyboard.insertText("刚输入的草稿");
  assert.match(await editor.textContent(), /刚输入的草稿/);
  await page.evaluate(() => window.scope("D:/B"));
  await page.locator(".kn-sel-title").filter({hasText:"注意力机制 B"}).waitFor();
  await page.locator(".kn-sel-edit").click();
  assert.doesNotMatch(await editor.textContent(), /刚输入的草稿/);
  await page.evaluate(() => window.scope("D:/A"));
  await page.locator(".kn-editor-title-text").filter({hasText:/^注意力机制$/}).waitFor();
  await editor.filter({hasText:"刚输入的草稿"}).waitFor();
  assert.match(await editor.textContent(), /刚输入的草稿/);
  await page.locator(".kn-editor-close").click();
  await page.locator(".kn-modal-btn").filter({hasText:"放弃"}).click();
  await editor.waitFor({state:"detached"});
  await page.locator(".kn-sel-edit").click();
  assert.doesNotMatch(await editor.textContent(), /刚输入的草稿/);
  assert.equal(await page.evaluate(() => window.requests.some(r => r.kind === "save-node-document")), false);
});

test("context menu fits viewport, IME, candidate cancellation and explicit reuse", async t => {
  const page = await panel(t);
  await menu(page);
  const box = await page.locator(".kn-menu").boundingBox();
  assert.ok(box.x + box.width <= page.viewportSize().width && box.y + box.height <= page.viewportSize().height);
  await page.locator(".kn-menu-item").filter({hasText:"添加前置"}).click();
  const field = page.locator(".kn-prompt-input");
  await field.fill("词向量");
  await field.dispatchEvent("keydown", {key:"Enter",isComposing:true});
  await field.dispatchEvent("keydown", {key:"Escape",keyCode:229});
  assert.equal(await page.locator(".kn-prompt-suggest-item").count(), 2);
  await capture(page,"suggest");
  await page.locator(".kn-prompt-suggest-item").filter({hasText:"-2.md"}).click();
  await field.press("Enter");
  await field.waitFor({state:"detached"});
  const writes = () => page.evaluate(() => window.requests.filter(r => r.kind === "add-prerequisite"));
  assert.equal((await writes())[0].toId,"n2");
  await page.evaluate(() => { window.respond = b => b.kind === "add-prerequisite" && !b.toId && !b.create
    ? {ok:true,added:{candidates:[{id:"n1",title:"同名笔记",path:"Nodes/原理.md"},{id:"n4",title:"同名笔记",path:"Nodes/方法.md"}]}} : null; });
  await menu(page);
  await page.locator(".kn-menu-item").filter({hasText:"添加前置"}).click();
  await field.fill("相近词");
  await field.press("Enter");
  await page.locator(".kn-candidate").last().waitFor();
  assert.deepEqual(await page.locator(".kn-candidate small").allTextContents(), ["原理.md","方法.md"]);
  assert.equal(await page.locator(".kn-candidate[aria-pressed=true] svg:last-child").isVisible(), true);
  await page.keyboard.press("Escape");
  await page.locator(".kn-modal").waitFor({state:"detached"});
  assert.equal((await writes()).length,2);
  assert.equal(await field.inputValue(),"相近词");
  await field.press("Enter");
  await page.locator(".kn-candidate").last().click();
  assert.equal(await page.locator(".kn-candidate").first().locator("svg:last-child").isVisible(), false);
  await page.locator(".kn-modal-primary").click();
  await field.waitFor({state:"detached"});
  assert.equal((await writes()).at(-1).toId,"n4");
});

test("a late auto-create response from a previous workspace cannot replace the active panel", async t => {
  const page = await panel(t);
  await page.evaluate(() => {
    window.respond = req => {
      if (req.kind === "get" && req.root === "D:/new") {
        return {ok:false, error:{code:"library_missing",createPath:"D:/new/.dsh_knowledge"}};
      }
      if (req.kind === "create-library") return new Promise(resolve => {
        window.finishOld = () => resolve({ok:false, error:{code:"write_failed",message:"过期响应"}});
      });
    };
    window.scope("D:/new");
  });
  await page.waitForFunction(() => window.finishOld !== undefined);
  await page.evaluate(() => window.scope("D:/B"));
  const title = page.locator(".kn-sel-title").filter({hasText:"注意力机制 B"});
  await title.waitFor();
  await page.evaluate(() => {
    window.finishOld();
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  assert.equal(await title.count(), 1);
  assert.equal(await page.locator(".kn-refresh-error, .kn-error").count(), 0);
  assert.equal(await page.evaluate(() => window.requests.filter(r => r.kind === "create-library").length), 1);
});

test("question actions skip unavailable choices and composing an idea cannot submit a draft", async t => {
  const page = await panel(t);
  await page.locator(".kn-sel-edit").click();
  await page.locator(".kn-editor-tools > .kn-question-toggle").click();
  const pane = page.locator(".kn-questions");
  const row = pane.locator(".kn-question-row").first();
  await row.locator(".kn-question-actions").press("ArrowDown");
  await row.locator(".kn-question-menu button:focus").waitFor();
  assert.equal(await row.locator(".kn-question-menu button:focus").textContent(), "创建为前置节点");
  await page.keyboard.press("End");
  assert.ok(await row.locator(".kn-question-delete:focus").isVisible());
  await page.keyboard.press("Escape");
  await row.locator(".kn-question-menu").waitFor({state:"hidden"});
  await pane.getByRole("button", {name:"记一条"}).click();
  const field = pane.locator("form input").first();
  await field.fill("zhuyili");
  await field.evaluate(input => {
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles:true }));
    input.form.requestSubmit();
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles:true }));
  });
  assert.equal(await page.evaluate(() => window.requests.some(req => req.kind === "add-node-question")), false);
  assert.equal(await field.inputValue(), "zhuyili");
});

test("conversation history and prerequisites stay usable from the keyboard in a short sidebar", async t => {
  const page = await panel(t);
  await page.evaluate(() => {
    document.getElementById("app").style.cssText = "width:330px;height:395px";
    let failed = false;
    window.respond = req => {
      if (req.kind !== "node-conversations") return null;
      if (!failed) { failed = true; return {ok:false,error:{message:"对话暂时不可用"}}; }
      return {ok:true,root:"D:/A",cwd:"D:/A",conversations:Array.from({length:12},
        (_, i) => ({sessionId:"same-prefix-chat-" + i, createdAt:Date.now()}))};
    };
  });
  await page.locator(".kn-sel-edit").click();
  const chat = page.locator(".kn-node-conversations > button");
  await chat.click();
  const popup = page.locator(".kn-note-relations-popover");
  await popup.getByRole("button", {name:"重试"}).click();
  await popup.locator(".kn-note-relation-item").last().waitFor();
  const labels = await popup.locator(".kn-note-relation-item > span").allTextContents();
  assert.equal(new Set(labels).size, 12);
  const fits = () => popup.evaluate(el => {
    const editor = el.closest(".kn-editor").getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    return rect.bottom <= editor.bottom && rect.left >= editor.left && el.scrollWidth <= el.clientWidth + 1;
  });
  assert.ok(await fits());
  await chat.press("ArrowUp");
  assert.equal(await popup.locator("button:focus").innerText(), "自述理解");
  await page.keyboard.press("Escape");
  await page.locator(".kn-note-relations:not(.kn-node-conversations) > button").first().click();
  await popup.locator(".kn-note-relations-add").click();
  const field = popup.locator("input");
  await field.fill("词向量");
  await field.dispatchEvent("keydown", {key:"ArrowDown", isComposing:true});
  assert.ok(await field.evaluate(el => el.getRootNode().activeElement === el));
  await field.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert.ok(await fits());
  assert.equal(await popup.locator(".kn-relation-choice:focus small").textContent(), "词向量-2.md");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.requests.some(req => req.kind === "add-prerequisite"));
  const added = await page.evaluate(() => window.requests.find(req => req.kind === "add-prerequisite"));
  assert.equal(added.toId, "n2");
  assert.equal(added.create, false);
});

test("questions retry without false empty state and keep the draft until explicitly cancelled", async t => {
  const page = await panel(t);
  await page.evaluate(() => {
    window.respond = body => {
      if (body.kind === "list-node-questions") {
        window.respond = undefined;
        return {ok:false,error:{message:"读取失败"}};
      }
    };
  });
  await page.locator(".kn-sel-edit").click();
  const toggle = page.locator(".kn-editor-tools > .kn-question-toggle");
  await toggle.click();
  const pane = page.locator(".kn-questions");
  await pane.getByRole("alert").waitFor();
  assert.equal(await pane.locator("p").count(), 0);
  await pane.locator(".kn-question-error button").click();
  await pane.locator(".kn-question-row").first().waitFor();
  const add = pane.locator(".kn-questions-head button");
  await add.click();
  const input = pane.locator("input").first();
  await input.fill("待继续研究的疑问");
  await add.click();
  await toggle.click();
  await toggle.click();
  assert.equal(await input.inputValue(), "待继续研究的疑问");
  await input.press("Escape");
  await pane.locator("form").waitFor({state:"detached"});
  await add.press("Escape");
  await pane.waitFor({state:"detached"});
  assert.equal(await page.evaluate(() => window.requests.some(req => req.kind === "add-node-question")), false);
});

test("reveal keeps the note title and controls in place, explains failure and retries once", async t => {
  const page = await panel(t);
  await page.locator(".kn-sel-edit").click();
  await page.locator(".kn-editor .ProseMirror").waitFor();
  const heading = page.locator(".kn-editor-heading");
  const button = heading.getByRole("button", { name: "在资源管理器中显示", exact: true });
  const alert = heading.getByRole("alert");
  const controls = () => heading.evaluate(el =>
    [".kn-editor-title", ".kn-editor-reveal", ".kn-editor-close"].map(selector => {
      const { x, y, width, height } = el.querySelector(selector).getBoundingClientRect();
      return [x, y, width, height];
    }));
  for (const [width, code, message] of [
    [320, "reveal_unavailable", "当前 DSH 无法使用桌面文件管理器"],
    [410, "node_missing", "找不到笔记文件，请刷新图谱"],
    [920, "reveal_path_unavailable", "DSH 无法确认这篇笔记的本机路径"],
  ]) {
    await page.evaluate(({ width, code }) => {
      document.getElementById("app").style.width = width + "px";
      document.documentElement.classList.toggle("dark", width === 920);
      window.respond = req => req.kind === "reveal-note"
        ? { ok: false, error: { code, message: "private/Nodes/hidden.md" } } : null;
    }, { width, code });
    const positions = await controls();
    await button.click();
    await alert.waitFor();
    assert.equal(await alert.innerText(), message);
    assert.equal(await button.getAttribute("aria-describedby"), await alert.getAttribute("id"));
    assert.deepEqual(await controls(), positions);
    assert.ok(await heading.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await capture(page, "reveal-" + width);
    await page.evaluate(() => {
      window.respond = req => req.kind === "reveal-note" ? new Promise(done => { window.finishReveal = done; }) : null;
    });
    await button.click();
    assert.equal(await button.isDisabled(), true);
    await button.evaluate(el => el.click());
    await page.evaluate(() => window.finishReveal({ ok: true }));
    await alert.waitFor({state: "detached"});
    assert.equal(await button.isEnabled(), true);
    assert.deepEqual(await controls(), positions);
  }
  const { calls, diagnostics } = await page.evaluate(() => ({
    calls: window.requests.filter(r => r.kind === "reveal-note"),
    diagnostics: window.requests.filter(r => r.area === "reveal"),
  }));
  assert.equal(calls.length, 6);
  assert.ok(calls.every(r => r.nodeId === "n0" && r.root === "D:/A" && !("path" in r)));
  assert.equal(diagnostics.length, 6);
  assert.ok(diagnostics.every(r => !("message" in r)));
});

test("learning questions and note toolbar fit narrow, wide and dark panels", async t => {
  const page = await panel(t);
  await page.locator(".kn-sel-edit").click();
  await page.locator(".ProseMirror").waitFor();
  await page.locator(".kn-editor-tools > .kn-question-toggle").click();
  await page.locator(".kn-question-row").first().waitFor();
  for (const width of [410, 320, 920]) {
    await page.evaluate(width => {
      document.getElementById("app").style.width = width + "px";
      document.documentElement.classList.toggle("dark",width === 920);
    }, width);
    await capture(page, "questions-" + width);
    for (const selector of [".kn-editor-heading", ".kn-editor-tools", ".kn-questions"]) {
      assert.equal(await page.locator(selector).evaluate(node => node.scrollWidth <= node.clientWidth+1),true,selector + " at " + width);
    }
  }
});

test("a late question deletion cannot take focus back from the note", async t => {
  const page = await panel(t);
  await page.locator(".kn-sel-edit").click();
  await page.locator(".kn-question-toggle").click();
  await page.evaluate(() => {
    window.respond = req => req.kind === "delete-node-question" ? new Promise(done => {
      window.finishDelete = () => done({
        ok: true,
        groups: [{id:"g1", title:"为什么要除以维度的平方根？", source:{kind:"chat",sessionId:"s"}, processed:false}],
        questions: [{id:"q1", title:"注意力矩阵的形状", processed:false, groupId:"g1"}],
      });
    }) : null;
  });
  const row = page.locator(".kn-question-row").filter({hasText:"方差与缩放因子的关系"});
  await row.locator(".kn-question-actions").click();
  await row.locator(".kn-question-delete").click();
  await page.waitForFunction(() => !!window.finishDelete);
  const prose = page.locator(".kn-editor .ProseMirror");
  await prose.locator("p").first().click();
  const focused = () => prose.evaluate(el => el.getRootNode().activeElement === el);
  assert.ok(await focused());
  await page.evaluate(() => window.finishDelete());
  await row.waitFor({state: "detached"});
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.ok(await focused(), "the note still owns the caret after the question panel updates");
  // If the user stayed in the panel, deleting its last row should restore the keyboard target.
  await page.evaluate(() => {
    window.respond = req => req.kind === "delete-node-question" ? {ok: true, groups: [], questions: []} : null;
  });
  const last = page.locator(".kn-question-row");
  await last.locator(".kn-question-actions").click();
  await last.locator(".kn-question-delete").click();
  await page.locator(".kn-questions-head button:focus").waitFor();
});

test("note controls stay aligned and the folded questions cannot be focused", async t => {
  const page = await panel(t);
  await page.locator(".kn-sel-edit").click();
  const toolbar = page.locator(".kn-editor-tools");
  const conversations = toolbar.getByRole("button", { name: "对话 0", exact: true });
  await conversations.click();
  const create = toolbar.getByRole("button", { name: "打开新对话", exact: true });
  await create.waitFor();
  assert.equal(await create.locator('svg[aria-hidden="true"]').count(), 1);
  assert.equal(await create.textContent(), "打开新对话");
  await conversations.click();
  await toolbar.locator(".kn-question-toggle").click();
  const pane = page.locator(".kn-questions");
  const group = pane.locator(".kn-question-group").first();
  const toggle = group.locator(".kn-question-group-toggle");
  await toggle.waitFor();
  for (const width of [320, 340, 360, 390, 400, 410, 450, 480, 720, 768, 920]) {
    await page.locator("#app").evaluate((el, width) => { el.style.width = width + "px"; }, width);
    const metrics = await toolbar.evaluate(el => {
      const row = el.getBoundingClientRect();
      const buttons = [...el.querySelectorAll("button")];
      return {
        aligned: buttons.every(b => Math.abs(b.getBoundingClientRect().top - row.top) < 1),
        labelsFit: buttons.every(b => b.scrollWidth <= b.clientWidth + 1
          && [...b.querySelectorAll("span")].every(s => s.scrollWidth <= s.clientWidth + 1)),
        icons: buttons.filter(b => b.querySelector("svg")?.getBoundingClientRect().width > 0).length,
      };
    });
    assert.ok(metrics.aligned && metrics.labelsFit, "toolbar at " + width + "px " + JSON.stringify(metrics));
    if (width === 320) assert.equal(metrics.icons, 0);
    if (width === 920) assert.equal(metrics.icons, 4);
  }
  await toggle.press("Enter");
  const folded = group.locator(".kn-question-group-reveal");
  assert.equal(await folded.evaluate(el => el.inert), true);
  assert.equal(await group.getByRole("checkbox").count(), 1);
  await folded.evaluate(el => el.querySelector("input").focus());
  assert.equal(await toggle.evaluate(el => el.getRootNode().activeElement === el), true);
  // Reverse in mid-transition, then use the other keyboard activation path.
  await toggle.press("Space");
  assert.equal(await group.getByRole("checkbox").count(), 3);
  assert.equal(await folded.evaluate(el => el.inert), false);
  await page.emulateMedia({reducedMotion:"reduce"});
  await toggle.click();
  assert.equal(await folded.evaluate(el => el.getBoundingClientRect().height), 0);
  await toggle.click();
  assert.ok(await folded.evaluate(el => el.getBoundingClientRect().height > 0));
  await page.locator("#app").evaluate(el => { el.style.width = "320px"; });
  await pane.locator(".kn-questions-head button").click();
  const submit = pane.locator("form button[type=submit]");
  await submit.waitFor();
  assert.ok(await submit.evaluate(el => el.getBoundingClientRect().bottom <= el.closest(".kn-questions").getBoundingClientRect().bottom),
    "the add button is visible without scrolling the form");
});

test("reduced motion, search highlighting and the empty graph keep keyboard and pointer access", async t => {
  const page = await panel(t);
  await page.emulateMedia({reducedMotion:"reduce"});
  const field = page.locator(".kn-search-field");
  await field.fill("向量");
  const result = page.locator(".kn-search-item.is-active");
  assert.equal(await result.locator("mark").innerText(), "向量");
  assert.equal(await result.locator(".kn-search-item-title").textContent(), "词向量");
  assert.equal(await page.locator(".kn-search-list").evaluate(el => getComputedStyle(el).animationName), "none");
  await field.press("Escape");
  await menu(page);
  assert.equal(await page.locator(".kn-menu").evaluate(el => getComputedStyle(el).animationName), "none");
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    window.respond = req => req.kind === "get"
      ? {ok:true,library:{root:req.root,libraryId:req.root},nodes:[],edges:[],revision:1,goals:[],understanding:{}} : null;
    window.scope("D:/empty");
  });
  const illustration = page.locator(".kn-empty-mark");
  await illustration.waitFor();
  await page.locator(".kn-new-node").click();
  await page.locator(".kn-prompt-input").press("Escape");
  await page.locator(".kn-prompt").waitFor({state:"detached"});
  assert.equal(await page.locator(".universe-status:visible, .universe-hint:visible").count(), 0);
  const rect = await illustration.boundingBox();
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2, {button:"right"});
  await page.getByRole("menuitem", {name:/独立节点/}).click();
  assert.equal(await page.locator(".kn-prompt").evaluate(el => getComputedStyle(el).animationName), "none");
  await page.locator(".kn-prompt-input").press("Escape");
  await page.locator(".kn-prompt").waitFor({state:"detached"});
});

test("a narrow proposal shows its count without a locale service and distinguishes undo from dismiss", async t => {
  const page = await panel(t);
  await page.setViewportSize({width:320,height:560});
  await page.evaluate(() => {
    document.body.style.margin = "0";
    document.getElementById("app").style.cssText = "width:320px;height:560px";
    let applied = false;
    window.respond = req => {
      if (req.kind === "list-plans" && req.root === "D:/review") {
        return {ok:true, plans:[{
          id:"proposal", createdAt:Date.now(), applied, createdCount:applied ? 1 : 0,
          summary:"学习注意力机制", itemCount:2,
          items:["词向量", "缩放点积"].map((title,i) => ({id:"item"+i, title, fromId:"n0", reuse:i === 0})),
        }]};
      }
      if (req.kind === "apply-plan") {
        applied = true;
        return {ok:true, created:[{title:"缩放点积"}], reused:[{title:"词向量"}]};
      }
    };
    window.scope("D:/review");
  });
  const proposal = page.locator(".kn-pdialog");
  assert.equal(await proposal.locator(".kn-pdialog-cardtitle").innerText(), "2 条");
  assert.ok(await proposal.locator(".kn-pdialog-body").evaluate(el => el.scrollWidth <= el.clientWidth));
  const positions = await proposal.locator(".kn-pdialog-actions").evaluate(row =>
    [...row.children].map(element => element.getBoundingClientRect().top));
  assert.ok(positions[0] < positions[1], "on small screens the hint is on its own row");
  assert.equal(positions[1], positions[2], "both decisions are on the same row");
  await proposal.locator(".kn-pdialog-btn.is-primary").click();
  await proposal.waitFor({state:"detached"});
  const receipt = page.locator(".kn-plan-card");
  assert.match(await receipt.innerText(), /撤销会删除这些节点的笔记文件/);
  await receipt.getByRole("button", {name:"关闭操作提示"}).click();
  await receipt.waitFor({state:"detached"});
  assert.equal(await page.evaluate(() => window.requests.some(r => ["discard-plan","undo-plan"].includes(r.kind))), false);
});

test("space labels select and open the exact node, and a drag from a name only rotates", async t => {
  const page = await panel(t);
  const labels = page.locator(".universe-label[data-kn-label-id]:visible");
  const target = page.locator(".universe-label[data-kn-label-id=n1]:visible");
  await target.waitFor();
  await target.hover();
  await page.locator(".universe-tooltip strong").filter({hasText:"词向量"}).waitFor();
  await target.click();
  await page.locator(".universe-label.is-selected[data-kn-label-id=n1]:visible").waitFor();
  const next = labels.filter({hasNotText:"词向量"}).first();
  const box = await next.boundingBox();
  const [x,y] = [box.x + box.width/2, box.y + box.height/2];
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x + (x > 230 ? -51 : 51), y + 9, {steps:5});
  assert.equal(await page.locator(".universe").getAttribute("data-dragging"), "true");
  await page.mouse.up();
  assert.equal(await page.locator(".universe-label.is-selected:visible").getAttribute("data-kn-label-id"),"n1");
  assert.equal(await page.evaluate(() => getSelection().toString()), "");
  await target.click({button:"right"});
  await page.locator(".kn-menu-item").filter({hasText:"编辑笔记"}).first().click();
  await page.locator(".kn-editor .ProseMirror").waitFor();
  assert.equal(await page.evaluate(() => window.requests.findLast(req => req.kind === "read-node-document")?.nodeId), "n1");
});
