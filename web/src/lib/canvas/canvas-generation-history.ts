import { nanoid } from "nanoid";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata, type NodeGenerationVersion } from "@/types/canvas";
import { generatedImageNodeSize } from "./canvas-node-size";

function snapshot(meta: CanvasNodeMetadata): NodeGenerationVersion | undefined {
    if (!meta.content) return;
    const { content, storageKey, naturalWidth, naturalHeight, bytes, mimeType, durationMs, generationDurationMs, prompt, model, cropContext, size, imageAspectRatio, imageResolution, quality, seconds, vquality, videoMode, generateAudio, watermark, background, audioVoice, audioFormat, audioSpeed, audioInstructions } = meta;
    return { id: nanoid(), content, storageKey, naturalWidth, naturalHeight, bytes, mimeType, durationMs, generationDurationMs, prompt, model, cropContext, createdAt: Date.now(), paramsSnapshot: { size, imageAspectRatio, imageResolution, quality, seconds, vquality, videoMode, generateAudio, watermark, background, audioVoice, audioFormat, audioSpeed, audioInstructions } };
}

export function beginGenerationHistory(meta: CanvasNodeMetadata = {}): Partial<CanvasNodeMetadata> {
    if (meta.generationHistory?.length) return { generationHistory: meta.generationHistory, activeHistoryIndex: meta.activeHistoryIndex ?? meta.generationHistory.length - 1 };
    const initial = snapshot(meta);
    return { generationHistory: initial ? [initial] : [], activeHistoryIndex: initial ? 0 : undefined };
}

export const MAX_GENERATION_HISTORY = 10;

export function appendGenerationVersion(node: CanvasNodeData): CanvasNodeData {
    const meta = node.metadata;
    if (!meta?.generationHistory || meta.status !== "success") return node;
    const version = snapshot(meta);
    if (!version) return node;
    const generationHistory = [...meta.generationHistory, version].slice(-MAX_GENERATION_HISTORY);
    return { ...node, metadata: { ...meta, generationHistory, activeHistoryIndex: generationHistory.length - 1 } };
}

export function selectGenerationVersion(node: CanvasNodeData, index: number): CanvasNodeData {
    const meta = node.metadata;
    const version = meta?.generationHistory?.[index];
    if (!version || !meta) return node;
    const { content, storageKey, naturalWidth, naturalHeight, bytes, mimeType, durationMs, generationDurationMs, cropContext } = version;
    const size = node.type === CanvasNodeType.Image && naturalWidth && naturalHeight ? generatedImageNodeSize(naturalWidth, naturalHeight, node, true) : {};
    const image = node.type === CanvasNodeType.Image ? { images: [{ id: version.id, status: "success" as const, content, storageKey, naturalWidth: naturalWidth ?? 0, naturalHeight: naturalHeight ?? 0, bytes: bytes ?? 0, mimeType: mimeType ?? "" }], primaryImageId: version.id } : {};
    const text = node.type === CanvasNodeType.Text ? { texts: [{ id: version.id, status: "success" as const, content }], primaryTextId: version.id } : {};
    return { ...node, ...size, metadata: { ...meta, content, storageKey, naturalWidth, naturalHeight, bytes, mimeType, durationMs, generationDurationMs, cropContext, ...image, ...text, activeHistoryIndex: index } };
}

export function restoreGenerationVersion(node: CanvasNodeData): CanvasNodeData {
    return node.metadata?.activeHistoryIndex === undefined ? node : selectGenerationVersion(node, node.metadata.activeHistoryIndex);
}
