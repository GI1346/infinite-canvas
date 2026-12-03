import { restoreGenerationVersion } from "./canvas-generation-history";
import { imageQualityForModel } from "@/lib/image-quality";
import { getWebModelMeta, isWebChannelModel } from "@/services/web-channels/catalog";
import { defaultWebModelParams } from "@/services/web-channels/run-config";
import { computeMediaSize, computeVideoSize } from "@/lib/media-size";
import { hydrateWorkflowAssetUrls } from "@/lib/canvas/workflow-json";
import type { DxTable } from "@/lib/canvas/dxos-table";
import { defaultConfig, resolveModelForCapability, type AiConfig } from "@/stores/use-config-store";
import i18n from "@/i18n";
import { ensureImagePreview, resolveImageUrl, uploadImage } from "@/services/image-storage";
import { resolveMediaUrl } from "@/services/file-storage";
import { imageMetadata, referenceUrl } from "@/lib/canvas/canvas-node-factory";
import { useCanvasImageSettingsStore, type CanvasGenerationSettings } from "@/stores/canvas/use-canvas-image-settings-store";
import type { NodeGenerationInput } from "@/components/canvas/canvas-node-generation";
import type { CanvasNodeGenerationMode } from "@/components/canvas/canvas-node-prompt-panel";
import type { CanvasImageAngleParams } from "@/components/canvas/canvas-node-angle-dialog";
import type { ReferenceImage } from "@/types/image";
import { CanvasNodeType, type CanvasAssistantSession, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";

export function imageExtension(dataUrl: string) {
    return dataUrl.match(/^data:image[/]([^;]+)/)?.[1] || dataUrl.match(/image[/]([^;]+)/)?.[1] || "png";
}

export function audioExtension(mimeType?: string) {
    if (mimeType?.includes("wav")) return "wav";
    if (mimeType?.includes("opus")) return "opus";
    if (mimeType?.includes("aac")) return "aac";
    if (mimeType?.includes("flac")) return "flac";
    if (mimeType?.includes("pcm")) return "pcm";
    return "mp3";
}

export function generationReferenceUrls(context: { referenceImages: ReferenceImage[]; referenceVideos: Array<{ storageKey?: string; url?: string }>; referenceAudios?: Array<{ storageKey?: string; url?: string }> }) {
    return [
        ...context.referenceImages.map(referenceUrl).filter((url): url is string => Boolean(url)),
        ...context.referenceVideos.map((video) => video.storageKey || video.url).filter((url): url is string => Boolean(url)),
        ...(context.referenceAudios || []).map((audio) => audio.storageKey || audio.url).filter((url): url is string => Boolean(url)),
    ];
}

export async function resolveMetadataReferences(metadata: CanvasNodeMetadata) {
    if (metadata.generationType !== "edit") return [];
    if (!metadata.references?.length) return null;
    const references = await Promise.all(
        metadata.references.map(async (url, index) => {
            const dataUrl = url.startsWith("image:") ? await resolveImageUrl(url, "") : url;
            return dataUrl ? { id: `${index}`, name: `reference-${index}.png`, type: "image/png", dataUrl, storageKey: url.startsWith("image:") ? url : undefined } : null;
        }),
    );
    return references.every(Boolean) ? (references as ReferenceImage[]) : null;
}

export async function hydrateTableInputImages(table: DxTable): Promise<DxTable> {
    if (!table.inputImages) return table;
    const channels = await Promise.all(Object.entries(table.inputImages).map(async ([channel, rows]) => {
        const cells = await Promise.all(Object.entries(rows).map(async ([row, cell]) => {
            const images = await Promise.all(cell.images.map(async (image) => ({ ...image, url: await resolveImageUrl(image.storageKey, image.url) })));
            return [row, { ...cell, images }] as const;
        }));
        return [channel, Object.fromEntries(cells)] as const;
    }));
    return { ...table, inputImages: Object.fromEntries(channels) };
}

export async function hydrateCanvasImages(nodes: CanvasNodeData[]) {
    return Promise.all(
        nodes.map(async (source) => {
            let node = source.metadata?.workflowAssetUrls ? await hydrateWorkflowAssetUrls(source) : source;
            if (node.metadata?.generationHistory) {
                const generationHistory = await Promise.all(node.metadata.generationHistory.map(async (item) => ({ ...item, content: node.type === CanvasNodeType.Image ? await resolveImageUrl(item.storageKey, item.content) : node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio ? await resolveMediaUrl(item.storageKey, item.content) : item.content })));
                node = { ...node, metadata: { ...node.metadata, generationHistory } };
            }
            const table = node.metadata?.table;
            if (table?.inputImages) return { ...node, metadata: { ...node.metadata, table: await hydrateTableInputImages(table) } };
            const metadata = node.metadata;
            const content = metadata?.content;
            if ((node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio) && metadata?.storageKey) return { ...node, metadata: { ...metadata, content: await resolveMediaUrl(metadata.storageKey, content) } };
            if (node.type !== CanvasNodeType.Image || !metadata || !content) return node;
            const images = await Promise.all(
                (metadata.images || []).map(async (image) => {
                    if (!image.content) return image;
                    void ensureImagePreview(image.storageKey);
                    return { ...image, content: await resolveImageUrl(image.storageKey, image.content) };
                }),
            );
            if (metadata.storageKey) {
                void ensureImagePreview(metadata.storageKey);
                return { ...node, metadata: { ...metadata, content: await resolveImageUrl(metadata.storageKey, content), images } };
            }
            if (!content.startsWith("data:image/")) return node;
            return { ...node, metadata: { ...metadata, ...imageMetadata(await uploadImage(content)) } };
        }),
    );
}

export async function hydrateAssistantImages(sessions: CanvasAssistantSession[]) {
    const hydrateItem = async <T extends { dataUrl?: string; storageKey?: string }>(item: T) => {
        if (item.storageKey) return { ...item, dataUrl: await resolveImageUrl(item.storageKey, item.dataUrl) };
        if (item.dataUrl?.startsWith("data:image/")) {
            const image = await uploadImage(item.dataUrl);
            return { ...item, dataUrl: image.url, storageKey: image.storageKey };
        }
        return item;
    };
    return Promise.all(
        sessions.map(async (session) => ({
            ...session,
            messages: await Promise.all(
                session.messages.map(async (message) => ({
                    ...message,
                    references: await Promise.all((message.references || []).map(hydrateItem)),
                })),
            ),
        })),
    );
}

export function getGenerationCount(count: string) {
    return Math.max(1, Math.min(15, Math.floor(Math.abs(Number(count)) || 1)));
}

const WEB_AUTO_RATIOS = new Set(["auto", "自动", "智能比例"]);

/** 新建图片 / 生成节点的默认配置：有记忆就用记忆里的选择，没有才落到全局设置。 */
export function newGenerationMetadata(config: AiConfig): CanvasNodeMetadata {
    const remembered: CanvasGenerationSettings = useCanvasImageSettingsStore.getState().settings || {};
    const model = remembered.model || config.imageModel || config.model;
    const webMeta = isWebChannelModel(model) ? getWebModelMeta(model) : undefined;
    const webDefaults = webMeta ? defaultWebModelParams(webMeta) : undefined;
    const webRatio =
        webDefaults?.ratio && WEB_AUTO_RATIOS.has(webDefaults.ratio.trim().toLowerCase())
            ? "auto"
            : webDefaults?.ratio;
    const webScale =
        webDefaults?.resolution && /^(1k|2k|4k)$/i.test(webDefaults.resolution)
            ? webDefaults.resolution.toLowerCase()
            : "1k";
    return {
        ...remembered,
        model,
        ...(webMeta && !remembered.imageAspectRatio && webRatio
            ? {
                  imageAspectRatio: webRatio,
                  imageResolution: webDefaults?.resolution ?? "auto",
                  size: webRatio === "auto" ? "auto" : computeMediaSize(webScale, webRatio),
              }
            : { size: remembered.size || config.size }),
        count:
            remembered.count ||
            (webMeta?.siteId === "yuanbao" && webMeta.capability === "image"
                ? 4
                : getGenerationCount(config.canvasImageCount || config.count)),
    };
}

export function getInputSummary(inputs: NodeGenerationInput[]) {
    const resources = [...new Map(inputs.flatMap((input) => (input.type === "group" ? input.children : [input])).map((input) => [input.nodeId, input])).values()];
    return {
        textCount: resources.filter((input) => input.type === "text").length,
        imageCount: resources.filter((input) => input.type === "image").length,
        videoCount: resources.filter((input) => input.type === "video").length,
        audioCount: resources.filter((input) => input.type === "audio").length,
    };
}

export function buildGenerationConfig(config: AiConfig, node: CanvasNodeData | undefined, mode: CanvasNodeGenerationMode): AiConfig {
    const resolvedModel = resolveModelForCapability(config, node?.metadata?.model, mode);
    const isWeb = isWebChannelModel(resolvedModel);
    const webMeta = isWeb ? getWebModelMeta(resolvedModel) : undefined;
    const webDefaults = webMeta ? defaultWebModelParams(webMeta) : undefined;
    const uninitializedDefaultSize =
        isWeb &&
        !node?.metadata?.imageAspectRatio &&
        !config.imageAspectRatio &&
        (!node?.metadata?.size || node.metadata.size === "2048x2048");
    const defaultWebRatio =
        webDefaults?.ratio && WEB_AUTO_RATIOS.has(webDefaults.ratio.trim().toLowerCase())
            ? "auto"
            : webDefaults?.ratio;
    const defaultWebScale =
        webDefaults?.resolution && /^(1k|2k|4k)$/i.test(webDefaults.resolution)
            ? webDefaults.resolution.toLowerCase()
            : "1k";
    const resolvedSize = uninitializedDefaultSize
        ? mode === "video"
            ? defaultWebRatio && defaultWebRatio !== "auto"
                ? computeVideoSize(webDefaults?.size ?? "720p", defaultWebRatio)
                : "auto"
            : defaultWebRatio && defaultWebRatio !== "auto"
              ? computeMediaSize(defaultWebScale, defaultWebRatio)
              : "auto"
        : node?.metadata?.size || config.size || defaultConfig.size;
    return {
        ...config,
        model: resolvedModel,
        reasoningEffort: node?.metadata?.reasoningEffort || config.reasoningEffort || defaultConfig.reasoningEffort,
        quality: mode === "image" && !isWeb ? imageQualityForModel(resolvedModel, node?.metadata?.quality || config.quality) : node?.metadata?.quality || config.quality,
        size: resolvedSize,
        imageAspectRatio: node?.metadata?.imageAspectRatio || config.imageAspectRatio || (uninitializedDefaultSize ? defaultWebRatio : undefined),
        imageResolution: node?.metadata?.imageResolution || config.imageResolution || (uninitializedDefaultSize ? webDefaults?.resolution : undefined),
        imageFormat: node?.metadata?.imageFormat || config.imageFormat || (uninitializedDefaultSize ? webDefaults?.imageFormat : undefined),
        background: node?.metadata?.background ?? config.background ?? defaultConfig.background,
        imageBackground: node?.metadata?.background ?? config.imageBackground ?? config.background,
        deepThinking: typeof node?.metadata?.deepThinking === "boolean" ? node.metadata.deepThinking : config.deepThinking,
        smartSearch: typeof node?.metadata?.smartSearch === "boolean" ? node.metadata.smartSearch : config.smartSearch,
        answerMode: node?.metadata?.answerMode || config.answerMode,
        forceNewWebSession: node?.metadata?.forceNewWebSession ?? (mode === "text" && getWebModelMeta(resolvedModel)?.siteId === "grok" ? true : config.forceNewWebSession),
        videoSeconds: node?.metadata?.seconds || config.videoSeconds || defaultConfig.videoSeconds,
        vquality: node?.metadata?.vquality || config.vquality || defaultConfig.vquality,
        videoGenerateAudio: node?.metadata?.generateAudio || config.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node?.metadata?.watermark || config.videoWatermark || defaultConfig.videoWatermark,
        videoMode: node?.metadata?.videoMode || config.videoMode || defaultConfig.videoMode,
        audioVoice: node?.metadata?.audioVoice || config.audioVoice || defaultConfig.audioVoice,
        audioFormat: node?.metadata?.audioFormat || config.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node?.metadata?.audioSpeed || config.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node?.metadata?.audioInstructions || config.audioInstructions || defaultConfig.audioInstructions,
        count: String(node?.metadata?.count || (mode === "image" ? config.canvasImageCount || config.count : config.count) || defaultConfig.count),
    };
}

export function hasResumableVideoTask(node: CanvasNodeData) {
    return node.type === CanvasNodeType.Video && Boolean(node.metadata?.videoTaskId) && !node.metadata?.content;
}

export function resetInterruptedGeneration(nodes: CanvasNodeData[], isRunning?: (id: string) => boolean) {
    return nodes.map((node) =>
        node.metadata?.status === "loading" && !isRunning?.(node.id)
            ? hasResumableVideoTask(node)
                ? node
                : restoreGenerationVersion({
                      ...node,
                      metadata: {
                          ...node.metadata,
                          status: "error" as const,
                          generationStartedAt: undefined,
                          generationStage: undefined,
                          errorDetails: i18n.t("canvas.generation.interrupted"),
                          images: node.metadata.images?.map((image) => (image.status === "loading" ? { ...image, status: "error" as const, generationStage: undefined, errorDetails: i18n.t("canvas.generation.interrupted") } : image)),
                          texts: node.metadata.texts?.map((text) => (text.status === "loading" ? { ...text, status: "error" as const, generationStage: undefined, errorDetails: i18n.t("canvas.generation.interrupted") } : text)),
                      },
                  })
            : node,
    );
}

export function isGenerationCanceled(error: unknown) {
    return error instanceof Error && (error.message === i18n.t("common.requestCanceled") || error.name === "AbortError");
}

export function findRetrySourceNode(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const queue = connections.filter((connection) => connection.toNodeId === nodeId).map((connection) => connection.fromNodeId);
    const visited = new Set<string>();
    while (queue.length) {
        const id = queue.shift()!;
        if (visited.has(id)) continue;
        visited.add(id);
        const node = nodes.find((item) => item.id === id);
        if (node?.type === CanvasNodeType.Config) return node;
        connections.filter((connection) => connection.toNodeId === id).forEach((connection) => queue.push(connection.fromNodeId));
    }
    return null;
}

export function sourceNodeReferenceImages(node: CanvasNodeData | null) {
    if (!node || node.type !== CanvasNodeType.Image || !node.metadata?.content) return [];
    return [
        {
            id: node.id,
            name: `${node.title || node.id}.png`,
            type: node.metadata.mimeType || "image/png",
            dataUrl: node.metadata.content,
            storageKey: node.metadata.storageKey,
        },
    ];
}

export function isAudioFile(file: File) {
    return file.type.startsWith("audio/") || /\.(mp3|wav)$/i.test(file.name);
}

export function buildAngleLabel(params: CanvasImageAngleParams) {
    const horizontal = params.horizontalAngle === 0 ? i18n.t("canvas.generation.front") : params.horizontalAngle > 0 ? i18n.t("canvas.generation.rotateRight", { angle: params.horizontalAngle }) : i18n.t("canvas.generation.rotateLeft", { angle: Math.abs(params.horizontalAngle) });
    const pitch = params.pitchAngle === 0 ? i18n.t("canvas.generation.level") : params.pitchAngle > 0 ? i18n.t("canvas.generation.topDown", { angle: params.pitchAngle }) : i18n.t("canvas.generation.lowAngle", { angle: Math.abs(params.pitchAngle) });
    return i18n.t("canvas.generation.angleLabel", { horizontal, pitch, distance: params.cameraDistance.toFixed(1), lens: i18n.t(params.wideAngle ? "canvas.editors.wide" : "canvas.editors.standard") });
}

export function buildAnglePrompt(params: CanvasImageAngleParams) {
    return i18n.t("canvas.generation.anglePrompt", { angle: buildAngleLabel(params) });
}
