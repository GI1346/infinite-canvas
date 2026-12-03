import { useCallback, useEffect, useMemo, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";

import { requestEdit, requestGeneration, requestImageQuestion, type AiTextMessage } from "@/services/api/image";
import { imageToDataUrl } from "@/services/image-storage";
import { requestVideoGeneration, storeGeneratedVideo } from "@/services/api/video";
import { modelOptionLabel, selectableModelsByCapability, type AiConfig, type ModelCapability } from "@/stores/use-config-store";
import { decodeWebChannelModel, isWebChannelModel } from "@/services/web-channels/catalog";
import { applyCallOrdinal, webRunModeOf } from "@/services/web-channels/run-config";
import { useWebChannelStore } from "@/stores/use-web-channel-store";
import { buildGenerationConfig } from "@/lib/canvas/canvas-generation-helpers";
import { buildNodeContext } from "@/lib/canvas/plugin-node-context";
import { emitCanvasEvent } from "@/lib/canvas/canvas-event-bus";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { ensurePluginsLoaded } from "@/lib/canvas/plugin-loader";
import { canvasThemes } from "@/lib/canvas-theme";
import type { CanvasNodeToolbarItem, CanvasPluginAi, CanvasPluginHost } from "@/types/canvas-plugin";
import type { ReferenceImage } from "@/types/image";
import type { CanvasAgentOp } from "@/lib/canvas/canvas-agent-ops";
import type { CanvasConnection, CanvasNodeData, ViewportTransform } from "@/types/canvas";

type CanvasTheme = (typeof canvasThemes)[keyof typeof canvasThemes];

type PluginHostParams = {
    contentNodes: CanvasNodeData[];
    nodeDraggingRef: MutableRefObject<boolean>;
    projectId?: string;
    effectiveConfig: AiConfig;
    isAiConfigReady: (config: AiConfig, model: string) => boolean;
    openConfigDialog: (open: boolean) => void;
    theme: CanvasTheme;
    nodesRef: MutableRefObject<CanvasNodeData[]>;
    connectionsRef: MutableRefObject<CanvasConnection[]>;
    viewportRef: MutableRefObject<ViewportTransform>;
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setSelectedNodeIds?: Dispatch<SetStateAction<Set<string>>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    applyAgentOps: (ops?: CanvasAgentOp[]) => unknown;
};

/**
 * Plugin node host capabilities: expose host-side AI generation, canvas access, and panel controls
 * through plugin-callable host/ai objects. Loads installed remote plugins on mount and returns renderers for plugin panels and toolbars.
 */
export function usePluginHost(params: PluginHostParams) {
    const { t } = useTranslation();
    const { contentNodes, nodeDraggingRef, effectiveConfig, isAiConfigReady, openConfigDialog, theme, nodesRef, connectionsRef, viewportRef, setNodes, setDialogNodeId, applyAgentOps } = params;
    const projectIdRef = useRef(params.projectId);
    projectIdRef.current = params.projectId;
    const graphRefs = useRef({ nodes: nodesRef.current, connections: connectionsRef.current, contentNodes });
    // Graph refs have been committed by the canvas page before passive effects run.
    useEffect(() => {
        if (graphRefs.current.nodes === nodesRef.current && graphRefs.current.connections === connectionsRef.current) return;
        // Still notify real content/connection changes during a drag; publish final positions on release.
        if (nodeDraggingRef.current && graphRefs.current.contentNodes === contentNodes && graphRefs.current.connections === connectionsRef.current) return;
        graphRefs.current = { nodes: nodesRef.current, connections: connectionsRef.current, contentNodes };
        emitCanvasEvent("canvas:graph-changed");
    });

    // Host capabilities available to plugin nodes; methods receive nodeId and are not bound to a specific node.
    const pluginAi = useMemo<CanvasPluginAi>(() => {
        // Convert plugin reference images (data URLs or URLs) into the ReferenceImage[] expected by the host generation API.
        const toReferences = (refs?: string[]): ReferenceImage[] => (refs || []).filter(Boolean).map((src, index) => ({ id: `plugin-ref-${index}`, name: `ref-${index}.png`, type: "image/png", dataUrl: src }));
        // Open the configuration dialog and throw when AI is not configured, allowing the plugin to handle the error.
        const ensureReady = (config: AiConfig) => {
            if (!isAiConfigReady(config, config.model)) {
                if (isWebChannelModel(config.model)) {
                    const decoded = decodeWebChannelModel(config.model);
                    if (decoded) useWebChannelStore.getState().openBrowser(decoded.siteId);
                    throw new Error("请先在内置浏览器中登录所选网页渠道账号");
                }
                openConfigDialog(true);
                throw new Error(t("canvas.plugins.aiConfigRequired"));
            }
        };
        return {
            generateImage: async (prompt, options) => {
                const base = options?.model ? { ...effectiveConfig, model: options.model } : effectiveConfig;
                const config = {
                    ...buildGenerationConfig(base, undefined, "image"),
                    count: String(options?.count || 1),
                    ...(options?.model ? { model: options.model } : {}),
                    ...(options?.size ? { size: options.size } : {}),
                    ...(options?.ratio ? { imageAspectRatio: options.ratio } : {}),
                    ...(options?.quality ? { quality: options.quality } : {}),
                    ...(options?.resolution ? { imageResolution: options.resolution } : {}),
                    ...(options?.background ? { background: options.background, imageBackground: options.background } : {}),
                    ...(typeof options?.forceNewWebSession === "boolean" ? { forceNewWebSession: options.forceNewWebSession } : {}),
                };
                ensureReady(config);
                const references = toReferences(options?.references);
                const requestOptions = { signal: options?.signal, waitForCompletion: options?.waitForCompletion, onStageChange: options?.onStageChange };
                const decodedWeb = isWebChannelModel(config.model) ? decodeWebChannelModel(config.model) : null;
                const webRun = decodedWeb ? webRunModeOf(decodedWeb.siteId, decodedWeb.modelId, "image", Number(config.count) || 1) : null;
                let items: Awaited<ReturnType<typeof requestGeneration>>;
                if (webRun && webRun.kind === "serial" && webRun.calls > 1) {
                    items = [];
                    for (let i = 0; i < webRun.calls; i += 1) {
                        const callPrompt = applyCallOrdinal(prompt, i + 1, webRun.calls);
                        const singleCfg = { ...config, count: "1" };
                        const part = references.length
                            ? await requestEdit(singleCfg, callPrompt, references, requestOptions)
                            : await requestGeneration(singleCfg, callPrompt, requestOptions);
                        if (part[0]) items.push(part[0]);
                    }
                } else {
                    const effectiveCfg = webRun ? { ...config, count: String(webRun.requestedCount) } : config;
                    items = references.length
                        ? await requestEdit(effectiveCfg, prompt, references, requestOptions)
                        : await requestGeneration(effectiveCfg, prompt, requestOptions);
                }
                if (items.length && !options?.signal?.aborted) {
                    options?.onStageChange?.("fetching");
                    options?.onModelResult?.();
                }
                const images = await Promise.all(items.map(async (item) => {
                    try {
                        return await imageToDataUrl({ dataUrl: item.dataUrl }, { signal: options?.signal });
                    } catch (error) {
                        if (options?.signal?.aborted) throw error;
                        return item.dataUrl;
                    }
                }));
                return { images };
            },
            generateVideo: async (prompt, options) => {
                const config = {
                    ...buildGenerationConfig(effectiveConfig, undefined, "video"),
                    ...(options?.model ? { model: options.model } : {}),
                    ...(options?.size ? { size: options.size } : {}),
                    ...(options?.seconds ? { videoSeconds: options.seconds } : {}),
                };
                ensureReady(config);
                const result = await requestVideoGeneration(config, prompt, toReferences(options?.references), { signal: options?.signal, onStageChange: options?.onStageChange });
                options?.onStageChange?.("fetching");
                const file = await storeGeneratedVideo(result);
                return { url: file.url, mimeType: file.mimeType, width: file.width, height: file.height, durationMs: file.durationMs };
            },
            generateText: async (prompt, options) => {
                const base = options?.model ? { ...effectiveConfig, model: options.model } : effectiveConfig;
                const config = {
                    ...buildGenerationConfig(base, undefined, "text"),
                    ...(options?.model ? { model: options.model } : {}),
                    ...(typeof options?.deepThinking === "boolean" ? { deepThinking: options.deepThinking } : {}),
                    ...(typeof options?.smartSearch === "boolean" ? { smartSearch: options.smartSearch } : {}),
                    ...(options?.answerMode ? { answerMode: options.answerMode } : {}),
                    ...(typeof options?.forceNewWebSession === "boolean" ? { forceNewWebSession: options.forceNewWebSession } : {}),
                };
                ensureReady(config);
                options?.onStageChange?.("submitting");
                const references = await Promise.all(toReferences(options?.references).map((image) => imageToDataUrl(image, { signal: options?.signal })));
                const userContent: AiTextMessage["content"] = references.length ? [{ type: "text", text: prompt }, ...references.map((url) => ({ type: "image_url" as const, image_url: { url } }))] : prompt;
                const messages: AiTextMessage[] = [...(options?.system ? [{ role: "system" as const, content: options.system }] : []), { role: "user" as const, content: userContent }];
                const text = await requestImageQuestion(config, messages, (delta) => options?.onDelta?.(delta), { signal: options?.signal, onStageChange: options?.onStageChange });
                return { text };
            },
            // List configured models for a capability; labels use the model name without the channel prefix.
            listModels: (capability) => selectableModelsByCapability(effectiveConfig, capability as ModelCapability | undefined).map((value) => ({ value, label: modelOptionLabel(effectiveConfig, value) })),
            defaultModel: (capability) => buildGenerationConfig(effectiveConfig, undefined, capability).model,
        };
    }, [effectiveConfig, isAiConfigReady, openConfigDialog, t]);

    const pluginHost = useMemo<CanvasPluginHost>(
        () => ({
            getProjectId: () => projectIdRef.current,
            selectNodes: params.setSelectedNodeIds ? (ids) => params.setSelectedNodeIds!(new Set(ids)) : undefined,
            getNode: (id) => nodesRef.current.find((node) => node.id === id) || null,
            getNodes: () => nodesRef.current,
            getConnections: () => connectionsRef.current,
            getUpstream: (nodeId) =>
                connectionsRef.current
                    .filter((conn) => conn.toNodeId === nodeId)
                    .map((conn) => nodesRef.current.find((node) => node.id === conn.fromNodeId))
                    .filter((node): node is CanvasNodeData => Boolean(node)),
            getDownstream: (nodeId) =>
                connectionsRef.current
                    .filter((conn) => conn.fromNodeId === nodeId)
                    .map((conn) => nodesRef.current.find((node) => node.id === conn.toNodeId))
                    .filter((node): node is CanvasNodeData => Boolean(node)),
            updateNode: (nodeId, patch) => setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, ...patch } : node))),
            updateMetadata: (nodeId, patch) => setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...patch } } : node))),
            applyOps: (ops) => applyAgentOps(ops),
            ai: pluginAi,
            openPanel: (nodeId) => setDialogNodeId(nodeId),
            closePanel: () => setDialogNodeId(null),
        }),
        [applyAgentOps, params.setSelectedNodeIds, pluginAi],
    );

    const renderPluginPanel = useCallback(
        (panelNode: CanvasNodeData) => {
            const Panel = getNodeDefinition(panelNode.type)?.Panel;
            if (!Panel) return null;
            const ctx = buildNodeContext(pluginHost, panelNode, theme, viewportRef.current.k);
            return <Panel ctx={ctx} onClose={() => setDialogNodeId(null)} />;
        },
        [pluginHost, theme],
    );

    // Build the node toolbar from plugin items and a host-provided interaction/move toggle when enabled.
    const buildNodeToolbarItems = useCallback(
        (node: CanvasNodeData): CanvasNodeToolbarItem[] => {
            const definition = getNodeDefinition(node.type);
            const ctx = buildNodeContext(pluginHost, node, theme, viewportRef.current.k);
            const custom = definition?.toolbar?.(ctx) || [];
            // Show the interaction/move toggle only for nodes with content that are not forced into an interactive state.
            if (!definition?.interactionToggle || !node.metadata?.content || definition.forceInteractive?.(node)) return custom;
            const interactive = Boolean(node.metadata?.interactive);
            const toggle: CanvasNodeToolbarItem = {
                id: "node-interaction-toggle",
                title: t(interactive ? "canvas.plugins.interactiveTitle" : "canvas.plugins.movableTitle"),
                label: t(interactive ? "canvas.plugins.move" : "canvas.plugins.interact"),
                icon: interactive ? "✋" : "🖐",
                active: interactive,
                onClick: () => pluginHost.updateMetadata(node.id, { interactive: !interactive }),
            };
            return [toggle, ...custom];
        },
        [pluginHost, t, theme],
    );

    // Load installed remote plugins on startup.
    useEffect(() => {
        void ensurePluginsLoaded();
    }, []);

    return { pluginHost, renderPluginPanel, buildNodeToolbarItems };
}
