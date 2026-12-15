import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { startEditorBrowser } from "./support/editor-browser.mjs";

// PreviewFrame's action slot is a sibling of the viewport. CodeMirror is
// separately bundled here, just as the host and the plugin ship separate views.
const cm = fileURLToPath(import.meta.resolve("@codemirror/view")).replaceAll("\\", "/");
const setup = `
import { EditorView as FileView, drawSelection } from ${JSON.stringify(cm)};
window.showDocument = (name = "教学笔记.md", sessionId = "s1") => {
  const h = React.createElement;
  const action = h(window.plugin.QuestionDocumentAction, {absolutePath:"D:/course/"+name,sessionId});
  root.render(h(React.Fragment,null,
    h(window.plugin.ChatSelectionBar,{
      useWorkspaces:()=>({items:[{workspaceId:"w1",path:"D:/course",sessionIds:["s1","s/3"]}]}),
      sessionId:"s1", copy:{addNode:"添加节点",addPrereq:"添加为前置",cancel:"取消",recommended:"最近使用",
        searchHint:"搜索",searching:"正在搜索",noResult:"无结果",failed:"失败",reuse:"复用"}
    }),
    h("div",{"data-textpreview-url":name,"data-textpreview-state":"text"},
      h("header", null,h("span",{"data-textpreview-path":"",id:"path"},name),action),
      h("div",{"data-textpreview-content":""},
        h("div",{"data-textpreview-body":"",id:"body"},h("div",{id:"content"})))
    )
  ));
};
window.previewSetup = () => {
  document.head.insertAdjacentHTML("beforeend", '<style>:root{--dsw-alias-bg-layer-1:white;--dsw-alias-label-primary:#252930;--dsw-alias-label-secondary:#58667b;--dsw-alias-brand-primary:#2765ce;--dsw-alias-border-l1:#dbe1e8;--dsw-alias-border-l2:#cbd5e0;--dsw-alias-bg-base:#f5f7fb;--dsw-alias-bg-layer-2:#f0f3f7}body{margin:0}#app{width:100%;height:auto}header{display:flex;align-items:center;justify-content:space-between;background:#f5f7fb;font-size:13px;padding:10px}#body{padding:0 18px;height:320px;overflow:auto}#content{min-height:900px;font-size:15px;line-height:2}#chat{position:fixed;bottom:0}.cm-editor{height:160px}</style>');
  document.body.insertAdjacentHTML("beforeend", '<aside data-row-key="workspace:w1"><div data-row-key="session:s1" aria-selected="true"></div></aside><div id="chat" data-conversation-content data-conversation-session="s1"><p id="chatline">选中对话</p><div data-text-interaction-surface><button>引用</button></div></div>');
  window.requests=[];
  window.fetch=async (url,opts={})=>{
    const req=opts.body?JSON.parse(opts.body):{kind:"get",url};
    window.requests.push(req);
    if (req.kind==="add-node-question" && req.source && window.rejectLink) {
      return {ok:false,json:async()=>({ok:false,error:{code:window.rejectLink,message:"来源不可用"}})};
    }
    return {ok:true,json:async()=>({ok:true,ownerNodeId:"owner",root:"D:/course/.dsh_knowledge",library:{root:"D:/course/.dsh_knowledge"},nodes:[{id:"owner",title:"注意力机制"}],added:{created:true}})};
  };
  window.showDocument();
};
window.previewSelect = (id,endId=id,key=false)=>{
  const start=document.querySelector(id),end=document.querySelector(endId);
  if (key) start.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",shiftKey:true,bubbles:true}));
  const range=document.createRange();
  range.setStart(start.firstChild,0);
  range.setEnd(end.lastChild,end.lastChild.length);
  const sel=getSelection();sel.removeAllRanges();sel.addRange(range);
  start.dispatchEvent(key?new KeyboardEvent("keyup",{key:"Shift",bubbles:true}):new MouseEvent("mouseup",{bubbles:true,button:0}));
};
window.sourceFile = ()=>{
  const parent=document.querySelector("#content");
  parent.innerHTML='<div data-code-preview></div>';
  const view=new FileView({parent:parent.firstChild,doc:Array.from({length:500},(_,i)=>"f_"+i+"(x)").join("\\n"),extensions:[
    FileView.editable.of(false), drawSelection(),
    FileView.contentAttributes.of({tabindex:'0',role:'textbox','aria-readonly':'true'})
  ]});
  const line=view.state.doc.line(420);
  view.dispatch({effects:FileView.scrollIntoView(line.from,{y:'center'})});
};`;

async function preview(t) {
  const browser=await startEditorBrowser({extraExports:["ChatSelectionBar","QuestionDocumentAction"],setup});
  const {page,errors}=browser;
  t.after(async()=>{await browser.close();assert.deepEqual(errors,[]);});
  page.setDefaultTimeout(9500);
  await page.setViewportSize({width:390,height:620});
  await page.evaluate(()=>window.previewSetup());
  await page.locator("[data-question-document-action]").waitFor();
  await page.waitForFunction(()=>document.getElementById("knowledgenet-selection-style"));
  const body=page.locator("#content");
  const bar=page.locator(".kn-sel-bar[data-file]");
  const select=(id,end=id,key=false)=>page.evaluate(args=>window.previewSelect(...args),[id,end,key]);
  return {page,bar,select,body};
}

test("workspace text uses its own floating actions and records the file, group and first line", async t=>{
  const {page,bar,select,body}=await preview(t);
  await body.evaluate(el=>el.innerHTML='<div data-textpreview-plain><h3>缩放点积注意力</h3><p data-textpreview-line="42">使用方差分析解释为什么要除以维度的平方根。</p><p data-textpreview-line="43">对比未缩放时的结果。</p></div>');
  const line=page.locator('[data-textpreview-line="42"]');
  const box=await line.boundingBox();
  await page.mouse.move(box.x+1,box.y+12);
  await page.mouse.down();
  await page.mouse.move(box.x+181,box.y+12,{steps:8});
  await page.mouse.up();
  await bar.waitFor();
  assert.equal(await page.locator("[data-text-interaction-surface] .kn-sel-bar").count(),0);
  assert.equal(await page.evaluate(()=>window.requests.length),0);
  if(process.env.KN_SCREENSHOTS) await page.screenshot({path:"tmp/kn-v4-document.png",clip:{x:0,y:0,width:390,height:245}});
  await select('[data-textpreview-line="42"]','[data-textpreview-line="43"]');
  await bar.getByText("记为疑问").click();
  const dialog=page.locator(".kn-question-capture");
  assert.match(await dialog.locator("input").first().inputValue(),/使用方差.*对比未缩放/);
  await dialog.locator("button[type=submit]").click();
  await dialog.waitFor({state:"detached"});
  const req=await page.evaluate(()=>window.requests.find(r=>r.kind==="add-node-question"));
  assert.equal(req.nodeId,"owner");
  const file={kind:"file",sessionId:"s1",absolutePath:"D:/course/教学笔记.md"};
  assert.deepEqual(req.source,{...file,line:42});
  assert.deepEqual(req.group,{title:"教学笔记.md",source:file});
});

test("Markdown and PDF text can be collected together, preserving code punctuation and requiring explicit confirmation", async t=>{
  const {page,bar,select,body}=await preview(t);
  await body.evaluate(el=>el.innerHTML='<article data-document-markdown><p id="term">多头注意力</p></article><section data-pdf-preview><div data-pdf-text><span id="pdf">3.14</span></div></section>');
  await select("#term","#term",true);
  await bar.getByText("添加为前置").click();
  const dialog=page.locator(".kn-pick-dialog");
  await dialog.locator(".kn-search-input").waitFor();
  assert.ok(await dialog.locator(".kn-search-input").evaluate(el=>el === document.activeElement));
  assert.equal(await dialog.locator(".kn-ms-chip input").first().inputValue(),"多头注意力");
  await select("#pdf");
  await select("#pdf");
  assert.deepEqual(await dialog.locator(".kn-ms-chip input").evaluateAll(nodes=>nodes.map(n=>n.value)),["多头注意力","3.14"]);
  assert.ok(await dialog.locator(".is-primary").isDisabled());
  await dialog.locator(".kn-search-input").fill("注意力");
  await dialog.locator(".kn-pick-row").first().click();
  const writes=()=>page.evaluate(()=>window.requests.filter(r=>r.kind==="add-prerequisite"));
  assert.deepEqual(await writes(),[]);
  await dialog.locator(".is-primary").click();
  await dialog.waitFor({state:"detached"});
  assert.deepEqual((await writes()).map(r=>[r.root,r.fromId,r.snippet]),[
    ["D:/course/.dsh_knowledge","owner","多头注意力"],["D:/course/.dsh_knowledge","owner","3.14"]]);
});

test("an unavailable file can be left out only after explicit confirmation, preserving the question", async t=>{
  const {page,bar,select,body}=await preview(t);
  await body.evaluate(el=>el.innerHTML='<p id="term">待核对的描述</p>');
  await select("#term");
  await bar.getByText("记为疑问").click();
  const dialog=page.locator(".kn-question-capture");
  await dialog.locator("input").first().fill("这条结论的适用条件是什么？");
  const alert=dialog.locator("[role=alert]");
  await page.evaluate(()=>window.rejectLink="network");
  await dialog.locator("button[type=submit]").click();
  await alert.waitFor();
  assert.equal(await alert.locator("button").count(),0);
  await page.evaluate(()=>window.rejectLink="bad_source");
  await dialog.locator("button[type=submit]").click();
  await alert.getByText("仅保存疑问，不关联文件").waitFor();
  const writes=()=>page.evaluate(()=>window.requests.filter(req=>req.kind==="add-node-question"));
  assert.equal((await writes()).length,2);
  await alert.locator("button").click();
  await dialog.waitFor({state:"detached"});
  const [first,second,last]=await writes();
  assert.deepEqual(first,second);
  const {group,source,...plain}=first;
  assert.ok(group && source);
  assert.equal(last.title,"这条结论的适用条件是什么？");
  assert.deepEqual(last,plain);
});

test("scrolling code behind the preview toolbar clears the file action bar", async t=>{
  const {page,bar,select,body}=await preview(t);
  await body.evaluate(el=>el.innerHTML='<div data-code-preview><div style="height:58px">工具栏</div><div data-code-block-content style="overflow:auto;height:120px"><pre style="height:460px;margin:0"><span class="line" id="line">encode(x)</span></pre></div></div>');
  await select("#line");
  await bar.waitFor();
  await page.locator("[data-code-block-content]").evaluate(el=>el.scrollTop=42);
  await bar.waitFor({state:"detached"});
});

test("a virtualized read-only source preview reports the document line, not the visible row", async t=>{
  const {page,bar}=await preview(t);
  await page.evaluate(()=>window.sourceFile());
  const line=page.locator(".cm-line").filter({hasText:"f_419(x)"});
  await line.waitFor();
  await line.scrollIntoViewIfNeeded();
  const rect = await line.evaluate(el=>{
    const r=document.createRange();r.selectNodeContents(el);
    const {left,right,y,height}=r.getBoundingClientRect();return {left,right,y:y+height/2};
  });
  await page.mouse.move(rect.left+0.5,rect.y);
  await page.mouse.down();
  await page.mouse.move(rect.right+1,rect.y,{steps:8});
  await page.mouse.up();
  assert.equal(await page.evaluate(()=>getSelection().toString()),"f_419(x)");
  await bar.getByText("记为疑问").click();
  await page.locator(".kn-question-capture button[type=submit]").click();
  await page.locator(".kn-question-capture").waitFor({state:"detached"});
  const req=await page.evaluate(()=>window.requests.find(r=>r.kind==="add-node-question"));
  assert.equal(req.title,"f_419(x)");
  assert.equal(req.source.line,420);
});

test("headers, controls, mixed selections and stale hidden tabs cannot become document excerpts", async t=>{
  const {page,bar,select,body}=await preview(t);
  await body.evaluate(el=>el.innerHTML='<div data-document-markdown><span id="md">词向量</span><button id="copy">复制</button></div><div contenteditable="true" id="edit">别的输入框</div>');
  await body.evaluate(el=>el.insertAdjacentHTML("beforeend",'<div role="alert">文件打开失败</div><div role="status">渲染中</div><div data-document-loading>加载中</div>'));
  for (const target of ["#path","#copy","#edit","[role=alert]","[role=status]","[data-document-loading]"]) {
    await select(target);assert.equal(await bar.count(),0);
  }
  await select("#md","#chatline");
  assert.equal(await page.locator(".kn-sel-bar").count(),0);
  await select("#md");
  await bar.waitFor();
  await page.locator("#body").evaluate(el=>el.scrollTop=360);
  await bar.waitFor({state:"detached"});
  await page.locator("#body").evaluate(el=>el.scrollTop=0);
  await select("#md");await bar.waitFor();
  await page.evaluate(()=>window.showDocument("另一个.md","s2"));
  await bar.waitFor({state:"detached"});
  await select("#md");
  assert.equal(await bar.count(),0);
  assert.equal(await page.evaluate(()=>window.requests.length),0);
});

test("a file addressed into another session uses its own session for both question buttons and prerequisite lookup", async t=>{
  const {page,bar,select,body}=await preview(t);
  await body.evaluate(el=>el.innerHTML='<p id="term">卷积运算</p>');
  await select("#term");
  await bar.waitFor();
  await page.locator("[data-textpreview-url]").evaluate(el=>el.dataset.textpreviewUrl="dsh-resource://file/session/s%2F3/notes.md");
  await bar.waitFor({state:"detached"});
  const dialog=page.locator(".kn-question-capture");
  for (const trigger of [bar.getByText("记为疑问"),page.locator("[data-question-document-action]")]) {
    await select("#term");
    await trigger.click();
    await dialog.locator("button[type=submit]").click();
    await dialog.waitFor({state:"detached"});
  }
  const questions=await page.evaluate(()=>window.requests.filter(req=>req.kind==="add-node-question"));
  assert.deepEqual(questions.map(q=>[q.source.sessionId,q.group.source.sessionId]),[["s/3","s/3"],["s/3","s/3"]]);
  await select("#term");
  await bar.getByText("添加为前置").click();
  await page.waitForFunction(()=>window.requests.some(req=>req.kind==="get"));
  assert.equal(await page.evaluate(()=>window.requests.find(req=>req.kind==="get").url.endsWith("?sessionId=s%2F3")),true);
});

test("filtering the owner does not implicitly submit the question, and Escape clears the query first", async t=>{
  const {page,bar,select,body}=await preview(t);
  await body.evaluate(el=>el.innerHTML='<p id="topic">重要概念</p>');
  await page.setViewportSize({width:290,height:425});
  await select("#topic");
  await bar.getByText("记为疑问").click();
  const dialog=page.locator(".kn-question-capture");
  const filter=dialog.getByRole("searchbox");
  await filter.fill("不存在的知识点");
  assert.ok(await dialog.getByRole("combobox").isDisabled());
  await filter.press("Enter");
  await filter.press("Escape");
  assert.equal(await filter.inputValue(),"");
  await filter.fill("注意");
  await filter.press("Enter");
  assert.ok(await dialog.getByRole("combobox").evaluate(el=>el===document.activeElement));
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.equal(await page.evaluate(()=>window.requests.some(req=>req.kind==="add-node-question")),false);
  await dialog.getByRole("button",{name:"取消"}).click();
});

test("file actions work with a collapsed workspace sidebar, and pinyin composition does not search or submit", async t=>{
  const {page,bar,select,body}=await preview(t);
  await page.evaluate(()=>{document.querySelector("aside").remove();document.querySelector("#chat").remove();});
  await body.evaluate(el=>el.innerHTML='<p id="concept">注意力的计算</p>');
  const ime=await page.context().newCDPSession(page);
  const compose=text=>ime.send("Input.imeSetComposition",{text,selectionStart:text.length,selectionEnd:text.length});
  await select("#concept");
  await bar.getByText("记为疑问").click();
  const dialog=page.locator(".kn-question-capture");
  await dialog.locator("select").waitFor();
  await dialog.locator("input").first().focus();
  await compose("zhuyi");
  await dialog.locator("form").evaluate(el=>el.requestSubmit());
  assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.kind==="add-node-question").length),0);
  await compose("");
  await dialog.getByRole("button",{name:"取消"}).click();
  await select("#concept");
  await bar.getByText("添加为前置").click();
  await page.locator(".kn-search-input").focus();
  await compose("zhu");
  await compose("zhuyi");
  const searches=()=>page.evaluate(()=>window.requests.filter(r=>r.kind==="search-nodes").map(r=>r.query));
  assert.deepEqual(await searches(),[]);
  await ime.send("Input.insertText",{text:"注意"});
  await page.locator(".kn-pick-row").first().waitFor();
  assert.deepEqual(await searches(),["注意"]);
  assert.equal(await page.evaluate(()=>window.requests.find(r=>r.kind==="get").url.endsWith("?sessionId=s1")),true);
  await ime.detach();
});
