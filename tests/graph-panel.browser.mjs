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
    return window.envelope({ok:true,plans:[],conversations:[],leaseMs:30000});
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
    ? {ok:true,added:{candidates:[{id:"n1",title:"词向量"},{id:"n4",title:"梯度下降"}]}} : null; });
  await menu(page);
  await page.locator(".kn-menu-item").filter({hasText:"添加前置"}).click();
  await field.fill("相近词");
  await field.press("Enter");
  await page.locator(".kn-candidate").last().waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".kn-modal").waitFor({state:"detached"});
  assert.equal((await writes()).length,2);
  assert.equal(await field.inputValue(),"相近词");
  await field.press("Enter");
  await page.locator(".kn-candidate").last().click();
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
