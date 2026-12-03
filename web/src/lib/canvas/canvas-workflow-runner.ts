import { imageQualityForModel } from "@/lib/image-quality";
import { nanoid } from "nanoid";

import { applyCanvasAgentOps, type CanvasAgentOp } from "@/lib/canvas/canvas-agent-ops";
import { finishImageGenerationTiming, startImageGenerationTiming } from "@/lib/generation-timer";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { generationTaskKey, startCanvasImageTask, useGenerationRunnerStore, type RunningGenerationTask } from "@/stores/canvas/use-generation-runner-store";
import { imageOutputCropContext } from "@/lib/canvas/canvas-local-fusion";
import { arrangeGrid } from "@/lib/canvas/canvas-grid-layout";
import { getGroupWrapRect } from "@/lib/canvas/canvas-node-geometry";
import { configNodeSize, fitNodeSize, TEXT_NODE_DEFAULT_SIZE } from "@/lib/canvas/canvas-node-size";
import { imageMetadata, videoMetadata } from "@/lib/canvas/canvas-node-factory";
import { CONCURRENT_TYPE, generationRows, selectedGenerationRows, runRowPool, runningTableBatches, type DxBatchRun } from "@/lib/canvas/dxos-table";
import { uploadMediaFile } from "@/services/file-storage";
import { uploadImage } from "@/services/image-storage";
import { resolveModelRequestConfig, selectableModelsByCapability, type AiConfig } from "@/stores/use-config-store";
import { isWebChannelModel } from "@/services/web-channels/catalog";
import { isWebModelReady } from "@/stores/use-web-channel-store";
import type { CanvasConnection, CanvasNodeData, CanvasNodeMetadata, GenerationStage } from "@/types/canvas";
import type { CanvasPluginAi, PluginModelCapability } from "@/types/canvas-plugin";

export type CanvasWorkflowHost = {
    getNode: (id: string) => CanvasNodeData | null | undefined;
    getNodes: () => CanvasNodeData[];
    getConnections: () => CanvasConnection[];
    applyOps: (ops: CanvasAgentOp[]) => unknown;
    ai: CanvasPluginAi;
    getConfig: () => AiConfig;
    isActive?: () => boolean;
};
export type CanvasWorkflowRunOptions = { signal?: AbortSignal; prompt?: string; retry?: boolean; projectId?: string };
type WorkflowRun = { key: string; controller: AbortController; host: CanvasWorkflowHost; onStop?: () => void; imageTask?: RunningGenerationTask };
const activeRuns = new Map<string, WorkflowRun>();
export function isWorkflowNodeRunning(id: string, projectId?: string) { return projectId ? activeRuns.has(generationTaskKey(projectId, id)) : activeRuns.has(id) || runningTableBatches.has(id); }
function write(host: CanvasWorkflowHost, id: string, patch: CanvasNodeMetadata) { host.applyOps([{ type: "update_node", id, metadata: patch }]); }
function visible(host: CanvasWorkflowHost, id: string) { return host.isActive?.() !== false && Boolean(host.getNode(id)); }
function owns(_id: string, run: WorkflowRun) { return activeRuns.get(run.key) === run; }
function stopRun(id: string, run: WorkflowRun) {
    if (!owns(id, run)) return;
    if (!run.controller.signal.aborted) run.controller.abort();
    if (!owns(id, run)) return;
    // Release synchronously: an uncooperative transport must not lock the next run.
    // Its later catch/finally paths all check this same run identity before writing.
    try {
        if (visible(run.host, id)) {
            run.onStop?.();
            write(run.host, id, { status: "idle", generationStartedAt: undefined, generationStage: undefined, errorDetails: undefined });
        }
    } finally { if (owns(id, run)) { activeRuns.delete(run.key); runningTableBatches.delete(run.key); } }
}
export function stopWorkflowNode(id: string, projectId?: string) { const run = activeRuns.get(projectId ? generationTaskKey(projectId, id) : id); if (run) stopRun(id, run); }
function assertActive(host: CanvasWorkflowHost, id: string, signal?: AbortSignal) {
    if (signal?.aborted || !visible(host, id)) throw new DOMException("节点已停止或画布已切换", "AbortError");
}
function assertRun(host: CanvasWorkflowHost, id: string, run: WorkflowRun) {
    assertActive(host, id, run.controller.signal);
    if (!owns(id, run)) throw new DOMException("节点已停止或画布已切换", "AbortError");
}
function checkedModel(host: CanvasWorkflowHost, model: string, mode: PluginModelCapability) {
    const config = host.getConfig();
    if (!selectableModelsByCapability(config, mode).includes(model) || !host.ai.listModels(mode).some((option) => option.value === model)) throw new Error("请选择当前已配置渠道下的对应模型；模型缺失时不会回退其他渠道");
    if (isWebChannelModel(model)) {
        if (!isWebModelReady(model)) throw new Error("所选网页渠道尚未登录，请先在画布内置浏览器中登录账号");
        return model;
    }
    // Resolving verifies that this exact channel has its own URL/Key before any paid request starts.
    const resolved = resolveModelRequestConfig(config, model);
    if (!resolved.baseUrl.trim()) throw new Error("请配置所选渠道的 URL");
    return model;
}

async function runConcurrent(node: CanvasNodeData, host: CanvasWorkflowHost, options: CanvasWorkflowRunOptions, run: WorkflowRun) {
    const meta = node.metadata || {}, mode = meta.generationMode === "text" || meta.generationMode === "video" ? meta.generationMode : "image";
    const rows = generationRows(node, host.getNodes(), host.getConnections());
    const chosen = selectedGenerationRows(node, rows).filter((row) => !options.retry || meta.tableBatchRun?.tasks.some((task) => task.rowNumber === row.rowNumber && task.status !== "success"));
    if (!chosen.length) throw new Error("没有可运行的行，请连接表格并检查起始行或独立选择");
    const model = checkedModel(host, meta.model || host.ai.defaultModel(mode), mode);
    const controller = run.controller, signal = controller.signal;
    const signature = () => { const source = host.getNode(node.id); return source ? JSON.stringify({ mode: source.metadata?.generationMode, model: source.metadata?.model, prompt: source.metadata?.prompt, size: source.metadata?.size, resolution: source.metadata?.imageResolution, ratio: source.metadata?.imageAspectRatio, quality: source.metadata?.quality, seconds: source.metadata?.seconds, rows: generationRows(source, host.getNodes(), host.getConnections()) }) : ""; };
    const initialSignature = signature();
    const state: DxBatchRun = { id: nanoid(), state: "running", tasks: chosen.map((row) => ({ rowNumber: row.rowNumber, status: "queued", outputIds: [nanoid()] })) };
    const active = () => owns(node.id, run) && !signal.aborted && visible(host, node.id);
    const publish = () => { if (owns(node.id, run) && visible(host, node.id)) write(host, node.id, { tableBatchRun: structuredClone(state) }); };
    run.onStop = () => {
        state.tasks.forEach((task) => {
            if (task.status !== "queued" && task.status !== "running") return;
            task.status = "stopped"; task.stage = undefined; task.error = "已停止";
            task.outputIds.forEach((id) => { if (host.getNode(id)) host.applyOps([{ type: "update_node", id, metadata: { status: "error", generationStartedAt: undefined, generationStage: undefined, errorDetails: task.error } }]); });
        });
        state.state = "stopped"; publish();
    };
    runningTableBatches.add(run.key);
    if (run.imageTask) useGenerationRunnerStore.getState().updateTask(run.imageTask, { outputNodeIds: state.tasks.flatMap((task) => task.outputIds) });
    write(host, node.id, { status: "loading", generationStage: "submitting", ...(run.imageTask ? startImageGenerationTiming(run.imageTask.startedAt) : {}), errorDetails: undefined }); publish();
    const group = nanoid(), origin = { x: node.position.x + node.width + 100, y: node.position.y };
    const placeholderSize = mode === "image"
        ? configNodeSize(meta.imageAspectRatio === "auto" || !meta.imageAspectRatio ? "auto" : meta.imageAspectRatio || meta.size)
        : mode === "video"
          ? configNodeSize(meta.size || "16:9")
          : { ...TEXT_NODE_DEFAULT_SIZE };
    const columns = Math.ceil(Math.sqrt(chosen.length));
    const placeholders: CanvasNodeData[] = chosen.map((row, index) => ({ id: state.tasks[index].outputIds[0], type: mode, title: `第 ${row.rowNumber} 行`, position: origin, ...placeholderSize, metadata: { groupId: group, status: "idle", prompt: [row.text, options.prompt ?? meta.prompt].filter(Boolean).join("\n"), model } }));
    const placed = arrangeGrid(placeholders, new Set(placeholders.map((item) => item.id)), columns, 40);
    const rect = getGroupWrapRect(placed);
    const geometry = (item: CanvasNodeData) => JSON.stringify([item.position, item.width, item.height, item.metadata?.groupId]);
    const expected = new Map<string, string>();
    let autoLayout = true;
    const remember = () => { for (const id of [group, ...placeholders.map((item) => item.id)]) { const current = host.getNode(id); if (current) expected.set(id, geometry(current)); } };
    host.applyOps([{ type: "add_node", id: group, nodeType: "group", title: "批量生成结果", position: { x: rect.x, y: rect.y }, width: rect.width, height: rect.height }, ...placed.flatMap((item): CanvasAgentOp[] => [{ type: "add_node", id: item.id, nodeType: mode, title: item.title, position: item.position, width: item.width, height: item.height, metadata: item.metadata }, { type: "connect_nodes", fromNodeId: node.id, toNodeId: item.id }])]);
    remember();
    // Only this run's untouched results may move; preserve manual moves, resizing and regrouping.
    const updateOutput = (id: string, output: CanvasNodeMetadata, size?: { width: number; height: number }) => {
        const members = placeholders.map((item) => host.getNode(item.id)).filter((item): item is CanvasNodeData => Boolean(item));
        const currentGroup = host.getNode(group);
        autoLayout = autoLayout && Boolean(currentGroup) && [currentGroup!, ...members].every((item) => expected.get(item.id) === geometry(item));
        const ops: CanvasAgentOp[] = [{ type: "update_node", id, ...(size ? { patch: size } : {}), metadata: output }];
        if (autoLayout && members.length) {
            const arranged = arrangeGrid(members.map((item) => item.id === id ? { ...item, ...size } : item), new Set(members.map((item) => item.id)), columns, 40);
            const bounds = getGroupWrapRect(arranged);
            ops.push(...arranged.map((item): CanvasAgentOp => ({ type: "update_node", id: item.id, patch: { position: item.position } })), { type: "update_node", id: group, patch: { position: { x: bounds.x, y: bounds.y }, width: bounds.width, height: bounds.height } });
        }
        host.applyOps(ops); remember();
    };
    try {
        await runRowPool(chosen, Math.max(1, meta.tableBatchConcurrency || 1), signal, async (row) => {
            assertRun(host, node.id, run);
            if (signature() !== initialSignature) { controller.abort(); throw new Error("生成期间表格输入或模型设置发生变化，请重新运行"); }
            const task = state.tasks.find((item) => item.rowNumber === row.rowNumber)!;
            const id = task.outputIds[0]; task.status = "running"; task.stage = "submitting"; publish();
            const cropContext = imageOutputCropContext(row.media, host.getNodes(), host.getConnections());
            const prompt = [row.text, options.prompt ?? meta.prompt].filter(Boolean).join("\n"), references = row.media.map((media) => media.url);
            const setRowStage = (stage: GenerationStage) => {
                if (!active()) return;
                if (task.stage !== stage) {
                    task.stage = stage;
                    publish();
                }
                if (host.getNode(id) && host.getNode(id)?.metadata?.generationStage !== stage) {
                    write(host, id, { generationStage: stage });
                }
            };
            try {
                if (!host.getNode(id)) throw new Error("生成结果节点已删除，未重新创建");
                const startedAt = Date.now();
                write(host, id, { status: "loading", generationStage: "submitting", ...startImageGenerationTiming(startedAt), ...(mode === "image" ? { cropContext } : {}) });
                if (row.media.some((media) => media.mediaType !== "image")) throw new Error("此批量入口当前只接收图片参考；视频或音频素材请使用画布原生对应节点");
                let output: CanvasNodeMetadata;
                if (mode === "image") {
                    const result = await host.ai.generateImage(prompt, {
                        model,
                        references,
                        count: 1,
                        size: meta.imageAspectRatio === "auto" ? "auto" : meta.size,
                        ratio: meta.imageAspectRatio,
                        resolution: meta.imageResolution,
                        quality: imageQualityForModel(model, meta.quality || host.getConfig().quality),
                        background: meta.background,
                        forceNewWebSession: meta.forceNewWebSession,
                        signal,
                        onStageChange: setRowStage,
                    });
                    assertRun(host, node.id, run);
                    if (!result.images.length) throw new Error("中转站未返回图片");
                    setRowStage("fetching");
                    const uploadedImages = await Promise.all(result.images.map((imgUrl) => uploadImage(imgUrl, { signal })));
                    const primaryMeta = imageMetadata(uploadedImages[0]!);
                    output = {
                        ...primaryMeta,
                        ...(uploadedImages.length > 1
                            ? {
                                  images: uploadedImages.map((img) => ({
                                      id: nanoid(),
                                      status: "success" as const,
                                      content: img.url,
                                      storageKey: img.storageKey,
                                      naturalWidth: img.width,
                                      naturalHeight: img.height,
                                      bytes: img.bytes,
                                      mimeType: img.mimeType,
                                  })),
                              }
                            : {}),
                        ...finishImageGenerationTiming(startedAt),
                        cropContext,
                    };
                } else if (mode === "video") {
                    const result = await host.ai.generateVideo(prompt, { model, references, size: meta.size, seconds: meta.seconds, signal, onStageChange: setRowStage });
                    assertRun(host, node.id, run);
                    setRowStage("fetching");
                    output = { ...videoMetadata(await uploadMediaFile(result.url, "video")), ...finishImageGenerationTiming(startedAt) };
                } else {
                    const generated = await host.ai.generateText(prompt, {
                        model,
                        references,
                        deepThinking: meta.deepThinking,
                        smartSearch: meta.smartSearch,
                        answerMode: meta.answerMode,
                        forceNewWebSession: meta.forceNewWebSession,
                        signal,
                        onStageChange: setRowStage,
                    });
                    output = { status: "success", generationStage: undefined, generationStartedAt: undefined, content: generated.text };
                    if (!output.content?.trim()) throw new Error("模型未返回内容");
                }
                assertRun(host, node.id, run);
                if (signature() !== initialSignature) { controller.abort(); throw new Error("生成期间表格输入或模型设置发生变化，请重新运行"); }
                if (!host.getNode(id)) throw new Error("生成结果节点已删除，未重新创建");
                const current = host.getNode(id)!;
                const size = mode === "image" && current.width === placeholderSize.width && current.height === placeholderSize.height && !current.metadata?.imageSizeManual && !current.metadata?.freeResize
                    ? fitNodeSize(output.naturalWidth!, output.naturalHeight!) : undefined;
                updateOutput(id, output, size); task.status = "success"; task.stage = undefined;
            } catch (error) {
                task.status = !active() || (error instanceof DOMException && error.name === "AbortError") ? "stopped" : "error"; task.stage = undefined; task.error = error instanceof Error ? error.message : String(error);
                if (owns(node.id, run) && visible(host, node.id) && host.getNode(id)) host.applyOps([{ type: "update_node", id, metadata: { status: "error", generationStartedAt: undefined, generationStage: undefined, errorDetails: task.error } }]);
            } finally { publish(); }
        });
    } finally {
        // Never let an older stopped pool publish over a replacement pool or release its lock.
        if (owns(node.id, run)) {
            state.tasks.forEach((task) => {
                if (task.status !== "queued" && task.status !== "running") return;
                task.status = "stopped"; task.stage = undefined; task.error = "已停止";
                if (visible(host, node.id)) task.outputIds.forEach((id) => { if (host.getNode(id)) write(host, id, { status: "error", generationStartedAt: undefined, generationStage: undefined, errorDetails: task.error }); });
            });
            state.state = active() ? "completed" : "stopped";
            publish();
            if (visible(host, node.id)) write(host, node.id, { status: state.tasks.every((task) => task.status === "success") ? "success" : "error", generationStartedAt: undefined, generationStage: undefined, errorDetails: state.tasks.filter((task) => task.status !== "success").map((task) => `第 ${task.rowNumber} 行：${task.error || "已停止"}`).join("\n") || undefined });
        }
    }
    assertRun(host, node.id, run);
    const failures = state.tasks.filter((task) => task.status !== "success");
    if (failures.length) throw new Error(failures.map((task) => `第 ${task.rowNumber} 行：${task.error || "已停止"}`).join("\n"));
    return host.getNode(state.tasks[0]?.outputIds[0]) || undefined;
}

/** Dedicated, awaitable plugin workflow execution. Never falls back to an ordinary image node. */
export async function runWorkflowNode(nodeId: string, host: CanvasWorkflowHost, options: CanvasWorkflowRunOptions = {}): Promise<CanvasNodeData | undefined> {
    assertActive(host, nodeId, options.signal);
    const node = host.getNode(nodeId)!;
    if (node.type !== CONCURRENT_TYPE) throw new Error(`没有专用运行器的工作流节点：${node.type}`);
    const originalHost = host;
    const projectId = node.type === CONCURRENT_TYPE && node.metadata?.generationMode !== "text" && node.metadata?.generationMode !== "video" ? options.projectId : undefined;
    if (isWorkflowNodeRunning(nodeId, projectId) || (projectId && useGenerationRunnerStore.getState().isNodeRunning(projectId, nodeId))) throw new Error("节点正在运行，请等待完成");
    const imageTask = projectId ? startCanvasImageTask(projectId, nodeId, Date.now()) : undefined;
    if (projectId) {
        const getProject = () => useCanvasStore.getState().openProject(projectId);
        host = {
            ...host,
            getNode: (id) => getProject()?.nodes.find((item) => item.id === id),
            getNodes: () => getProject()?.nodes ?? [],
            getConnections: () => getProject()?.connections ?? [],
            isActive: () => Boolean(getProject()),
            applyOps: (ops) => useCanvasStore.getState().updateProject(projectId, (project) => {
                const next = applyCanvasAgentOps({ projectId, title: project.title, nodes: project.nodes, connections: project.connections, selectedNodeIds: [], viewport: project.viewport }, ops);
                return { nodes: next.nodes, connections: next.connections, viewport: next.viewport };
            }),
        };
    }
    const run: WorkflowRun = { key: projectId ? generationTaskKey(projectId, nodeId) : nodeId, controller: imageTask?.controller ?? new AbortController(), host, imageTask };
    activeRuns.set(run.key, run);
    const onAbort = () => { stopRun(nodeId, run); if (imageTask) useGenerationRunnerStore.getState().finishTask(imageTask); };
    if (imageTask) run.controller.signal.addEventListener("abort", onAbort, { once: true });
    const forwardAbort = () => { if (!imageTask || originalHost.isActive?.() !== false) stopRun(nodeId, run); };
    options.signal?.addEventListener("abort", forwardAbort, { once: true });
    try {
        assertRun(host, nodeId, run);
        // Preflight validation belongs to this run too; persist its errors like transport errors.
        return await runConcurrent(node, host, options, run);
    } catch (error) {
        if (owns(nodeId, run) && visible(host, nodeId)) {
            const aborted = run.controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError");
            write(host, nodeId, { status: aborted ? "idle" : "error", generationStartedAt: undefined, generationStage: undefined, errorDetails: aborted ? undefined : error instanceof Error ? error.message : String(error) });
        }
        throw error;
    } finally {
        options.signal?.removeEventListener("abort", forwardAbort);
        run.controller.signal.removeEventListener("abort", onAbort);
        if (owns(nodeId, run)) { activeRuns.delete(run.key); runningTableBatches.delete(run.key); }
        if (imageTask) useGenerationRunnerStore.getState().finishTask(imageTask);
    }
}
