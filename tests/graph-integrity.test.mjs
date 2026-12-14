import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile, readdir, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { __internal } from "../index.js";
import { addEdge, createLibrary, createNode, readLibrary, removeNode, writeNote } from "../src/host/v3/store.ts";
import { patchRuntimeStatus, recordProbe, recordClientDiag, recordScan, recordIsolation, recordDocRead, recordNoteApi, runtimeStatus } from "../src/host/status.ts";
import { cleanupFixtures, makeV3Fixture } from "./support/v3-fixture.mjs";

after(cleanupFixtures);

test("runtime diagnostics preserve the registered Mermaid route", () => {
  const mermaidRuntime = { path: "mermaid.js", registered: true };
  patchRuntimeStatus({ mermaidRuntime });
  for (const log of [recordProbe, recordClientDiag, recordScan, recordIsolation, recordDocRead, recordNoteApi]) {
    log({ at: 1 });
    assert.deepEqual(runtimeStatus().mermaidRuntime, mermaidRuntime);
  }
});

async function post(root, kind, args) {
  const { body } = await __internal.handleApiRequest({}, {}, {
    url: `http://dsh.local/${__internal.GRAPH_API_ROUTE}`, method: "POST",
    json: async () => ({ root, kind, ...args }),
  });
  return body;
}

test("concurrent creations never replace another note with the same filename", async () => {
  const { root } = await makeV3Fixture();
  const requests = Array.from({ length: 6 }, (_, index) => createNode(root, { title: "同名", note: String(index) }));
  const nodes = (await Promise.all(requests)).map(result => result.node);
  assert.equal(new Set(nodes.map(n => n.relativePath)).size, requests.length);
  const disk = await readLibrary(root, { withNotes: true });
  for (const n of nodes) assert.equal(disk.nodes.find(item => item.id === n.id)?.note, n.note + "\n");
});

test("interrupted initialization is idempotent and preserves existing relationships", async () => {
  const fixture = await makeV3Fixture({ nodes: ["A", "B"], edges: [["A","B"]] });
  const root = join(fixture.workspace, "recovery");
  await mkdir(root);
  const original = await readFile(join(fixture.root, "graph.json"), "utf8");
  const graphPath = join(root, "graph.json");
  await writeFile(graphPath, "truncated");
  assert.equal((await createLibrary(root)).ok, false);
  assert.equal(await readFile(graphPath, "utf8"), "truncated");
  assert.equal((await readdir(root)).includes("library.json"), false);
  await writeFile(graphPath, original);
  const results = await Promise.all([createLibrary(root), createLibrary(root)]);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.find(result => !result.ok).code, "already_library");
  assert.equal(await readFile(graphPath, "utf8"), original);
  assert.equal((await readLibrary(root)).libraryId, results.find(result => result.ok).libraryId);
});

test("a missing workspace library stops all note, plan and graph actions before storage", async t => {
  // A child of an existing workspace inherits its library, so use an independent empty directory.
  const workspace = await mkdtemp(join(tmpdir(), "kn-empty-"));
  t.after(() => rmdir(workspace));
  for (const action of ["read-node-document", "save-node-document", "search-nodes", "create-node",
    "add-prerequisite", "remove-prerequisite", "remove-node", "list-plans", "apply-plan", "undo-plan"]) {
    const result = await post(workspace, action, {nodeId:"missing",title:"A"});
    assert.equal(result.ok, false, action);
    assert.equal(result.error.code, "library_unavailable", action);
  }
  assert.deepEqual(await readdir(workspace), []);
});

test("listing proposals checks the manifest without rescanning the whole library", async () => {
  const { root } = await makeV3Fixture({ nodes: ["A", "B"], edges: [["A", "B"]] });
  await __internal.loadLibrary(root);
  const before = __internal.runtimeStatus().scans.length;
  const result = await post(root, "list-plans", {});
  assert.equal(result.ok, true);
  assert.equal(__internal.runtimeStatus().scans.length, before,
    "2 秒一次的提案轮询不能触发整库扫描");
});

for (const duplicate of [false, true]) {
  test(`first save preserves incoming and outgoing edges for an imported ${duplicate ? "duplicate ID" : "plain note"}`, async () => {
    const { root, nodes } = await makeV3Fixture({ nodes: ["Alpha", "Beta"] });
    const source = duplicate ? await readFile(join(root, nodes.Alpha.relativePath), "utf8") : "manual";
    await writeFile(join(root, "Nodes/Z.md"), source);
    const temp = (await readLibrary(root)).nodes.find(n => n.adopted);
    const incoming = await addEdge(root, { fromId: nodes.Alpha.id, toId: temp.id, description: "keep me" });
    const outgoing = await addEdge(root, { fromId: temp.id, toId: nodes.Beta.id });
    const before = await readLibrary(root);
    const saved = await writeNote(root, { id: temp.id, text: "new", expectedHash: temp.hash });
    assert.equal(saved.ok, true);
    assert.notEqual(saved.node.id, nodes.Alpha.id);
    assert.notEqual(saved.node.id, temp.id);
    const after = await readLibrary(root, { withNotes: true });
    assert.equal(after.nodes.find(n => n.id === saved.node.id).note, "new\n");
    assert.equal(after.nodes.find(n => n.id === nodes.Alpha.id).hash, nodes.Alpha.hash);
    assert.equal(after.graphRevision, before.graphRevision + 1);
    assert.deepEqual(after.edges, [{ ...incoming.edge, toId: saved.node.id }, { ...outgoing.edge, fromId: saved.node.id }]);
  });
}

test("unreadable graph is never treated as an empty graph in a write", async () => {
  const { root, nodes } = await makeV3Fixture({ nodes: ["A", "B"] });
  const path = join(root, "graph.json");
  for (const damaged of ['{"edges":[', '{"edges":{}}', '{"formatVersion":4,"edges":[]}']) {
    await writeFile(path, damaged);
    await assert.rejects(addEdge(root, { fromId: nodes.A.id, toId: nodes.B.id }), /graph\.json/);
    await assert.rejects(removeNode(root, { id: nodes.A.id }), /graph\.json/);
    assert.equal(await readFile(path, "utf8"), damaged);
    assert.equal((await readdir(join(root, "Nodes"))).length, 2);
  }
});

test("selected prerequisite ID wins over duplicate titles, stale IDs cannot recreate a node", async () => {
  const { root, nodes } = await makeV3Fixture({ nodes: ["Start", "Same", "Same"] });
  const fromId = nodes.Start.id;
  const toId = nodes.Same.id;
  const add = id => post(root, "add-prerequisite", { fromId, toId: id, title: "Same" });
  const ambiguous = await add(undefined);
  assert.equal(ambiguous.added.error.code, "ambiguous_target");
  assert.equal(new Set(ambiguous.added.candidates.map(c => c.path)).size, 2);
  const owners = await post(root, "list-node-questions", {sessionId:"s1"});
  assert.deepEqual(owners.nodes.filter(n => n.title === "Same").map(n => n.relativePath).sort(), ["Nodes/Same-2.md","Nodes/Same.md"]);
  assert.deepEqual(owners.nodes.find(n => n.id === fromId), {id:fromId, title:"Start"});
  assert.equal((await add("deleted")).ok, false);
  assert.equal((await add(fromId)).ok, false);
  assert.equal((await readLibrary(root)).edges.length, 0);
  assert.equal((await add(toId)).added.node.id, toId);
  const disk = await readLibrary(root);
  assert.equal(disk.edges[0].toId, toId);
  assert.equal(disk.nodes.length, 3);
});

test("plan undo protects notes edited outside the plugin, even without a revision bump", async () => {
  const { root, nodes, workspace } = await makeV3Fixture({ nodes: ["Start"] });
  const tool = __internal.createTools({}).find(t => t.name === "kn_propose_prerequisites");
  const { planId } = await tool.execute({ items: [{ fromId: nodes.Start.id, title: "New" }] },
    { agent: { id: "undo", session: { header: { cwd: workspace }, snapshotEvents: () => [] } } });
  const applied = await post(root, "apply-plan", { planId });
  assert.equal(applied.created.length, 1);
  const path = join(root, "Nodes/New.md");
  const edited = (await readFile(path, "utf8")) + "\nExternal edit";
  await writeFile(path, edited);
  const undo = await post(root, "undo-plan", { planId });
  assert.equal(undo.ok, false);
  assert.equal(await readFile(path, "utf8"), edited);
  assert.equal((await readLibrary(root)).edges.length, 1);
});

test("a shared prerequisite in one plan is created once, and undo only removes plan-owned edges", async () => {
  const { root, nodes, workspace } = await makeV3Fixture({ nodes: ["A", "B", "Keep"] });
  const tool = __internal.createTools({}).find(t => t.name === "kn_propose_prerequisites");
  const items = [nodes.A, nodes.B].map(n => ({ fromId: n.id, title: "Shared" }));
  const { planId } = await tool.execute({ items },
    { agent: { id: "shared", session: { header: { cwd: workspace }, snapshotEvents: () => [] } } });
  const requests = await Promise.all([post(root, "apply-plan", {planId}), post(root, "apply-plan", {planId})]);
  assert.equal(requests.filter(r => r.ok).length, 1);
  const applied = requests.find(r => r.ok);
  assert.equal(applied.created.length, 1);
  assert.equal(applied.reused[0].nodeId, applied.created[0].nodeId);
  assert.deepEqual(Object.keys(applied.created[0]).sort(), ["itemId","nodeId","title"]);
  const before = await readLibrary(root);
  assert.equal(before.nodes.length, 4);
  assert.equal(before.edges.length, 2);
  const undone = await post(root, "undo-plan", {planId});
  assert.equal(undone.undone, 1);
  const after = await readLibrary(root);
  assert.deepEqual(after.nodes.map(n => n.title).sort(), ["A","B","Keep"]);
  assert.equal(after.edges.length, 0);
});

test("undo preflight protects the entire batch if a new relation now points to a plan node", async () => {
  const { root, nodes, workspace } = await makeV3Fixture({ nodes: ["A", "B"] });
  const tool = __internal.createTools({}).find(t => t.name === "kn_propose_prerequisites");
  const items = ["New1", "New2"].map(title => ({ fromId: nodes.A.id, title }));
  const { planId } = await tool.execute({ items },
    { agent: { id: "linked", session: { header: { cwd: workspace }, snapshotEvents: () => [] } } });
  const applied = await post(root, "apply-plan", {planId});
  assert.equal(applied.created.length, 2);
  await addEdge(root, { fromId: nodes.B.id, toId: applied.created[1].nodeId });
  const before = await readLibrary(root);
  const undone = await post(root, "undo-plan", {planId});
  assert.equal(undone.error.code, "undo_conflict");
  assert.deepEqual(await readLibrary(root), before);
});
