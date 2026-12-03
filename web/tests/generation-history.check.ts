import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { nanoid } from "nanoid";
import { CanvasNodeType, type CanvasNodeData, type CanvasConnection } from "../src/types/canvas";
import { beginGenerationHistory, appendGenerationVersion, selectGenerationVersion, restoreGenerationVersion } from "../src/lib/canvas/canvas-generation-history";
import { parseGroupSequenceOrder, planGroupBatch, runGroupBatch } from "../src/lib/canvas/group-batch-schedule";
import { cloneDragSelection, expandDragNodeIds } from "../src/lib/canvas/canvas-drag-copy";
import { createGenerationBranch } from "../src/lib/canvas/canvas-generation-branch";
import { generatedImageNodeSize, configNodeSize, fitNodeSize, nodeSizeFromRatio } from "../src/lib/canvas/canvas-node-size";
import { buildImageGenerationMetadata, imageMetadata, videoMetadata, audioMetadata, buildAudioGenerationMetadata } from "../src/lib/canvas/canvas-node-factory";
import { NODE_DEFAULT_SIZE } from "../src/constant/canvas";
import { startImageGenerationTiming, finishImageGenerationTiming } from "../src/lib/generation-timer";
import { startCanvasImageTask, ownsCanvasImageTask, useGenerationRunnerStore } from "../src/stores/canvas/use-generation-runner-store";
import { textNodeDraft, buildNodeGenerationContext, buildNodeResponseMessages } from "../src/components/canvas/canvas-node-generation";
import { setMediaBlob } from "../src/services/file-storage";
import { hydrateCanvasImages, resetInterruptedGeneration } from "../src/lib/canvas/canvas-generation-helpers";
import { showsGenerationPanel } from "../src/lib/canvas/canvas-node-panel-visibility";
import { withWebComposeSystemPrompt } from "../src/services/web-channels/prompts";

assert.deepEqual(["01", "01-换背景", "02 主图", "03_细节", "01换背景", "1", "普通节点", "图01"].map(parseGroupSequenceOrder), [1, 1, 2, 3, 1, null, null, null]);
assert.throws(() => planGroupBatch([{ id: "a", title: "01-a" }, { id: "b", title: "001-b" }]), /重复顺序编号 01.*01-a.*001-b/);
const plan = planGroupBatch([{ id: "c", title: "03" }, { id: "a", title: "01" }, { id: "x", title: "普通A" }, { id: "y", title: "普通B" }]);
assert.deepEqual(plan.serial.map(n => n.id), ["a", "c"]);
assert.deepEqual(plan.parallel.map(n => n.id), ["x", "y"]);
for (const proceed of [false, true]) {
    const seen: string[] = [];
    let failed = false;
    await runGroupBatch(plan, async node => { seen.push(node.id); if (node.id === "a") throw new Error("mock failure"); }, async node => { assert.equal(node.id, "a"); failed = true; return proceed; }, () => true);
    assert.equal(failed, true);
    assert.deepEqual(seen, proceed ? ["a", "c", "x", "y"] : ["a"]);
}
const entered: string[] = [];
let release!: () => void;
const waiting = new Promise<void>(resolve => { release = resolve; });
const parallelRun = runGroupBatch({ serial: [], parallel: plan.parallel }, async node => { entered.push(node.id); await waiting; }, async () => false, () => true);
assert.deepEqual(entered, ["x", "y"]); release(); await parallelRun;

// Execute the actual generation callback, with only model I/O and rendering setters replaced.
const source = readFileSync("src/pages/canvas/project.tsx", "utf8");
const ast = ts.createSourceFile("project.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function actual(name: string, scope: Record<string, unknown>) {
    let body: ts.Node | undefined;
    const visit = (node: ts.Node) => {
        if (ts.isFunctionDeclaration(node) && node.name?.text === name) body = node;
        if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name && node.initializer && ts.isCallExpression(node.initializer)) body = node.initializer.arguments[0];
        ts.forEachChild(node, visit);
    };
    visit(ast); assert.ok(body, name);
    const js = ts.transpileModule(`const actual = (${body.getText(ast)});`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
    return new Function(...Object.keys(scope), `${js}; return actual;`)(...Object.values(scope));
}
const node = (id: string, title: string, type = CanvasNodeType.Image): CanvasNodeData => ({ id, title, type, position: { x: 10, y: 20 }, width: 240, height: 240, metadata: { content: `https://example.test/${id}.png`, storageKey: `image:${id}`, naturalWidth: 512, naturalHeight: 512, model: "example", generationType: "generation", count: 1, status: "success", composerContent: "draw a cat" } });
const nodesRef = { current: [node("a", "01-底图"), node("b", "02-融合")] };
const connectionsRef = { current: [{ id: "edge", fromNodeId: "a", toNodeId: "b" }] as CanvasConnection[] };
const setNodes = (next: CanvasNodeData[] | ((old: CanvasNodeData[]) => CanvasNodeData[])) => { nodesRef.current = typeof next === "function" ? next(nodesRef.current) : next; };
const setConnections = (next: CanvasConnection[] | ((old: CanvasConnection[]) => CanvasConnection[])) => { connectionsRef.current = typeof next === "function" ? next(connectionsRef.current) : next; };
const generationProjectRef = { current: { id: "test-version-history", alive: true } };
const generationOwnersRef = { current: new Map() }, generationRequestsRef = { current: new Map() };
let counter = 0; let fail = false;
const refsReceived: string[][] = [];
const request = async () => { if (fail) throw new Error("test generation failure"); return [{ dataUrl: `https://example.test/result-${++counter}.png` }]; };
const noop = () => {};
const scope: Record<string, unknown> = {
    nodesRef, connectionsRef, generationProjectRef, generationOwnersRef, generationRequestsRef, setNodes, setConnections, writeNodes: setNodes, writeConnections: setConnections,
    guardGenerationSetter: actual("guardGenerationSetter", {}), startCanvasImageTask, ownsCanvasImageTask, useGenerationRunnerStore,
    setRunningNodeId: noop, setSelectedNodeIds: noop, setSelectedConnectionId: noop, setDialogNodeId: noop, setExpandedBatchNodeIds: noop,
    effectiveConfig: {}, isAiConfigReady: () => true, buildGenerationConfig: (_config: unknown, n: CanvasNodeData, mode: string) => ({ model: "example", count: String(n.metadata?.count ?? 1), size: "1:1", videoSeconds: "5", audioFormat: "mp3" }),
    createGenerationBranch, beginGenerationHistory, appendGenerationVersion, restoreGenerationVersion, getGenerationCount: Number, isWebChannelModel: () => false,
    viewportRef: { current: { x: 0, y: 0, k: 1 } }, containerRef: { current: null }, size: { width: 1000, height: 800 }, getNodeDefinition: () => undefined,
    CanvasNodeType, NODE_STATUS_LOADING: "loading", NODE_STATUS_IDLE: "idle", NODE_STATUS_SUCCESS: "success", NODE_STATUS_ERROR: "error", NODE_DEFAULT_SIZE,
    buildNodeGenerationContext, hydrateNodeGenerationContext: async (context: unknown) => context, buildNodeResponseMessages, withWebComposeSystemPrompt,
    findRetrySourceNode: () => null, resolveMetadataReferences: async () => [], imageOutputCropContext: () => undefined, buildImageGenerationMetadata, imageMetadata, buildAudioGenerationMetadata, audioMetadata,
    configNodeSize, generatedImageNodeSize, fitNodeSize, nodeSizeFromRatio, nanoid, generationReferenceUrls: () => [],
    startImageGenerationTiming, finishImageGenerationTiming, requestGeneration: request, requestEdit: async (_c: unknown, _p: string, refs: { dataUrl: string }[]) => { refsReceived.push(refs.map(ref => ref.dataUrl)); return request(); },
    uploadImage: async (url: string) => ({ url, storageKey: "image:" + url, width: 512, height: 512, bytes: 5, mimeType: "image/png" }),
    isGenerationCanceled: () => false, isVideoTaskFailed: () => false, t: (s: string) => s, message: { error: noop }, recordDiagnostic: noop, projectId: generationProjectRef.current.id,
};
const run = actual("handleGenerateNode", scope);
const schedule = planGroupBatch(nodesRef.current.slice());
await runGroupBatch(schedule, async n => { assert.equal(await run(n.id, "image", "draw", undefined, true, true), n.id); assert.equal(nodesRef.current.find(x => x.id === n.id)?.metadata?.status, "success"); }, async (_n, e) => { throw e; }, () => true);
assert.equal(nodesRef.current.length, 2);
assert.equal(nodesRef.current[0].metadata?.generationHistory?.length, 2);
assert.equal(nodesRef.current[0].metadata?.activeHistoryIndex, 1);
assert.deepEqual(refsReceived, [[nodesRef.current[0].metadata!.content!]], "Second node must read the first node's newly committed output");
assert.equal(nodesRef.current[0].title, "01-底图");
assert.equal(connectionsRef.current.length, 1);
await run("a", "image", "draw again");
assert.equal(nodesRef.current[0].metadata?.generationHistory?.length, 3);
const latest = nodesRef.current[0].metadata!.content;
nodesRef.current[0] = selectGenerationVersion(nodesRef.current[0], 0);
assert.equal(nodesRef.current[0].metadata?.content, "https://example.test/a.png");
assert.equal(nodesRef.current[0].metadata?.primaryImageId, nodesRef.current[0].metadata?.generationHistory?.[0].id);
const clone = cloneDragSelection(nodesRef.current, connectionsRef.current, new Set(["a"])).nodes[0];
assert.equal(clone.metadata?.content, "https://example.test/a.png");
assert.equal(clone.metadata?.generationHistory, undefined);
setNodes([...nodesRef.current, clone]);
await run(clone.id, "image", "independent");
assert.equal(nodesRef.current.find(n => n.id === clone.id)?.metadata?.generationHistory?.length, 2);
assert.equal(nodesRef.current[0].metadata?.generationHistory?.length, 3);
nodesRef.current[0] = selectGenerationVersion(nodesRef.current[0], 2);
assert.equal(nodesRef.current[0].metadata?.content, latest);
fail = true;
await run("a", "image", "fail");
assert.equal(nodesRef.current[0].metadata?.status, "error");
assert.equal(nodesRef.current[0].metadata?.content, latest);
assert.equal(nodesRef.current[0].metadata?.generationHistory?.length, 3);
fail = false;
nodesRef.current[0] = { ...nodesRef.current[0], metadata: { ...nodesRef.current[0].metadata, count: 4 } };
const before = nodesRef.current.length;
const newId = await run("a", "image", "four");
assert.notEqual(newId, "a");
assert.equal(nodesRef.current.length, before + 4, "Selecting count=4 must spawn 4 separate image nodes");
assert.equal(connectionsRef.current.filter(c => c.fromNodeId === "a").length >= 4, true);
assert.equal(nodesRef.current[0].metadata?.generationHistory?.length, 3);
assert.equal(Object.keys(useGenerationRunnerStore.getState().tasks).length, 0);
// Exercise the same production callback in the video, audio and text branches.
const textPromptsSeen: string[] = [];
Object.assign(scope, {
    VIDEO_NODE_MAX_WIDTH: 420, VIDEO_NODE_MAX_HEIGHT: 420, videoMetadata,
    createVideoGenerationTask: async () => ({ id: "video-task", provider: "openai" }),
    waitForVideoGenerationTask: async () => ({ url: "mock:video" }),
    storeGeneratedVideo: async () => ({ url: "https://example.test/new.mp4", storageKey: "video:new", width: 512, height: 512, bytes: 5, mimeType: "video/mp4" }),
    requestAudioGeneration: async () => ({ url: "mock:audio" }),
    storeGeneratedAudio: async () => ({ url: "https://example.test/new.mp3", storageKey: "audio:new", bytes: 5, mimeType: "audio/mpeg" }),
    requestImageQuestion: async (_config: unknown, messages: Array<{ content?: string }>, onDelta: (text: string) => void) => {
        textPromptsSeen.push(messages.map(m => m.content || "").join("\n"));
        onDelta("新正文");
        return "新正文";
    },
});
Object.assign(scope, { startGenerationRequest: actual("startGenerationRequest", scope), finishGenerationRequest: actual("finishGenerationRequest", scope), applyGeneratedVideo: actual("applyGeneratedVideo", scope) });
scope.completeVideoNodeTask = actual("completeVideoNodeTask", scope);
const runMedia = actual("handleGenerateNode", scope);
for (const mode of [CanvasNodeType.Video, CanvasNodeType.Audio, CanvasNodeType.Text] as const) {
    const original = { ...node("media-" + mode, "01-" + mode, mode), metadata: { content: "old-result", model: "example", status: "success" as const, composerContent: "new instruction", textCount: 2 } };
    setNodes([original]); setConnections([]);
    assert.equal(await runMedia(original.id, mode, "new instruction", undefined, true, true), original.id);
    assert.equal(nodesRef.current.length, 1);
    assert.equal(nodesRef.current[0].metadata?.status, "success");
    assert.equal(nodesRef.current[0].metadata?.generationHistory?.length, 2);
    assert.equal(selectGenerationVersion(nodesRef.current[0], 0).metadata?.content, "old-result");
    assert.notEqual(nodesRef.current[0].metadata?.content, "old-result");
    assert.equal(nodesRef.current[0].title, original.title);
    assert.deepEqual(nodesRef.current[0].position, original.position);
}
assert.equal(textPromptsSeen[0], "new instruction", "Regenerating text node with new composer prompt must not include old body text");
const textOrigin = { ...node("text-multi", "多条文本", CanvasNodeType.Text), metadata: { content: "", model: "example", status: "idle" as const, composerContent: "write 4", textCount: 4 } };
setNodes([textOrigin]); setConnections([]);
await runMedia(textOrigin.id, CanvasNodeType.Text, "write 4");
assert.equal(nodesRef.current.length, 5, "Selecting textCount=4 must spawn 4 separate text nodes");
assert.equal(nodesRef.current.slice(1).every(n => n.type === CanvasNodeType.Text && n.metadata?.status === "success" && n.metadata?.content === "新正文"), true);
console.log("PASS production video, audio and text callbacks preserve IDs and version history");
console.log("PASS production image callback: in-place result, latest upstream, history, Alt branch, failure preservation, multi-result branch; scheduler order and stop/skip");


// Test the real group entry point, including reentry, duplicate detection and confirmation.
const group = node("group", "组", CanvasNodeType.Group);
const members = [node("one", "01-底图"), node("two", "02-融合"), node("three", "普通")].map(n => ({ ...n, metadata: { ...n.metadata, groupId: group.id } }));
setNodes([group, ...members]);
let calls: string[] = [], dialog: any, errorDialog = "", groupRunning = new Set<string>();
let shouldFail = true;
Object.assign(scope, {
    useCanvasStore: { getState: () => ({ projects: [{ id: generationProjectRef.current.id, nodes: nodesRef.current, connections: connectionsRef.current }] }) },
    expandDragNodeIds, showsGenerationPanel, textNodeDraft, planGroupBatch, runGroupBatch,
    groupRunsRef: { current: new Set<string>() }, setRunningGroups: (next: Set<string>) => { groupRunning = next; },
    message: { error: noop, info: noop }, modal: { error: (opts: any) => { errorDialog = opts.content; }, confirm: (opts: any) => { dialog = opts; } },
    handleGenerateNode: async (id: string) => { calls.push(id); if (shouldFail && id === "one") throw new Error("mock fail"); return runMedia(id, "image", "draw", undefined, true, true); },
});
const batch = actual("handleGroupBatchGenerate", scope);
const paused = batch(group.id);
for (let i = 0; !dialog && i < 10; i++) await Promise.resolve();
assert.equal(dialog?.autoFocusButton, "cancel");
assert.deepEqual(calls, ["one"]);
assert.equal(groupRunning.size, 1);
await batch(group.id); assert.deepEqual(calls, ["one"]);
dialog.onCancel(); await paused; assert.equal(groupRunning.size, 0);
assert.deepEqual(calls, ["one"]);
shouldFail = true; dialog = undefined; calls = [];
const resumed = batch(group.id);
for (let i = 0; !dialog && i < 10; i++) await Promise.resolve();
dialog.onOk(); await resumed;
assert.deepEqual(calls, ["one", "two", "three"]);
setNodes(nodesRef.current.map(n => n.id === "two" ? { ...n, title: "01-duplicate" } : n));
calls = []; await batch(group.id);
assert.match(errorDialog, /重复顺序编号 01/); assert.deepEqual(calls, []);
console.log("PASS actual group callback: duplicate preflight, reentry lock, default-stop modal and explicit continuation");


// A fresh page resolves the stored asset keys for inactive versions too.
const video = node("reload", "reload", CanvasNodeType.Video);
const firstVideo = { content: "blob:old-page-original", storageKey: "video:history-original", model: "example", status: "success" as const };
const nextVideo = { content: "blob:old-page-latest", storageKey: "video:history-latest", model: "example", status: "success" as const };
await setMediaBlob(firstVideo.storageKey, new Blob(["first"], { type: "video/mp4" }));
await setMediaBlob(nextVideo.storageKey, new Blob(["second"], { type: "video/mp4" }));
const savedVideo = appendGenerationVersion({ ...video, metadata: { ...nextVideo, ...beginGenerationHistory(firstVideo) } });
const [hydrated] = await hydrateCanvasImages(JSON.parse(JSON.stringify([savedVideo])));
assert.notEqual(hydrated.metadata?.generationHistory?.[0].content, firstVideo.content);
assert.equal(await (await fetch(selectGenerationVersion(hydrated, 0).metadata!.content!)).text(), "first");
const [interrupted] = resetInterruptedGeneration([{ ...hydrated, metadata: { ...hydrated.metadata, content: undefined, storageKey: undefined, status: "loading" } }]);
assert.equal(interrupted.metadata?.status, "error");
assert.equal(await (await fetch(interrupted.metadata!.content!)).text(), "second");
console.log("PASS persisted historical media URLs resolve on reload and interrupted generation keeps its selected result");
