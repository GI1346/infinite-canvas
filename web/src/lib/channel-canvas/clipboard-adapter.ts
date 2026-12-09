import { nanoid } from "nanoid";

import {
    CanvasNodeType,
    type CanvasConnection,
    type CanvasNodeData,
    type CanvasNodeMetadata,
    type Position,
} from "@/types/canvas";
import {
    UNIVERSAL_CLIPBOARD_ENVELOPE_TYPE,
    type ChannelAssetItem,
    type ChannelConnection,
    type ChannelModelDefinition,
    type ChannelNodeData,
    type ChannelNodeKind,
    type ChannelSiteId,
    type RabbitChannelRoundtripMeta,
    type UniversalClipboardEdge,
    type UniversalClipboardEnvelopeV1,
    type UniversalClipboardNode,
} from "@/types/channel-canvas";
import {
    CHANNEL_MODEL_BASELINE,
    getDefaultChannelSpec,
    normalizeChannelSpec,
} from "./model-catalog";

const CONSECUTIVE_PASTE_STEP = 32;

function computeBounds(items: ReadonlyArray<{ position: Position; width: number; height: number }>) {
    if (!items.length) return { x: 0, y: 0, width: 0, height: 0 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const item of items) {
        minX = Math.min(minX, item.position.x);
        minY = Math.min(minY, item.position.y);
        maxX = Math.max(maxX, item.position.x + item.width);
        maxY = Math.max(maxY, item.position.y + item.height);
    }
    return {
        x: minX,
        y: minY,
        width: Math.max(0, maxX - minX),
        height: Math.max(0, maxY - minY),
    };
}

function cloneRecord<T>(value: T): T {
    if (value === undefined || value === null) return value;
    return JSON.parse(JSON.stringify(value)) as T;
}

function rabbitTypeToChannelKind(type: string): ChannelNodeKind | null {
    switch (type) {
        case CanvasNodeType.Text:
            return "text";
        case CanvasNodeType.Image:
            return "image";
        case CanvasNodeType.Video:
            return "video";
        case CanvasNodeType.Audio:
            return "audio";
        case CanvasNodeType.Group:
            return "group";
        case CanvasNodeType.Config:
            return null;
        default:
            return null;
    }
}

function channelKindToRabbitType(kind: ChannelNodeKind): CanvasNodeType {
    switch (kind) {
        case "text":
            return CanvasNodeType.Text;
        case "image":
        case "gif":
            return CanvasNodeType.Image;
        case "video":
            return CanvasNodeType.Video;
        case "audio":
            return CanvasNodeType.Audio;
        case "group":
            return CanvasNodeType.Group;
    }
}

function extractRabbitAsset(node: CanvasNodeData): ChannelAssetItem | undefined {
    const meta = node.metadata;
    if (!meta) return undefined;
    const isMedia =
        node.type === CanvasNodeType.Image ||
        node.type === CanvasNodeType.Video ||
        node.type === CanvasNodeType.Audio;
    if (!isMedia && !meta.__channelMeta?.asset) return undefined;
    const roundtripAsset = meta.__channelMeta?.asset;
    const url = meta.content || roundtripAsset?.url;
    const storageKey = meta.storageKey || roundtripAsset?.storageKey;
    const mimeType = meta.mimeType || roundtripAsset?.mimeType;
    if (!url && !storageKey && !roundtripAsset?.filePath) return undefined;
    return {
        ...(roundtripAsset ? cloneRecord(roundtripAsset) : {}),
        ...(storageKey ? { storageKey } : {}),
        ...(url ? { url } : {}),
        ...(mimeType ? { mimeType } : {}),
    };
}

/**
 * 将兔子画布中选中的节点与内部连线打包为通用剪贴板信封。
 * 自动过滤指向未选中节点的外部悬空边。
 */
export function packRabbitNodesToEnvelope(
    nodes: readonly CanvasNodeData[],
    connections: readonly CanvasConnection[],
    selectedIds: ReadonlySet<string> | readonly string[],
    copiedAt = Date.now(),
): UniversalClipboardEnvelopeV1 {
    const selectedSet = selectedIds instanceof Set ? selectedIds : new Set(selectedIds);
    const picked = nodes.filter((node) => selectedSet.has(node.id));
    const bounds = computeBounds(picked);

    const packedNodes: UniversalClipboardNode[] = picked.map((node) => {
        const channelMeta = node.metadata?.__channelMeta;
        const asset = extractRabbitAsset(node);
        const prompt =
            node.type === CanvasNodeType.Text
                ? node.metadata?.prompt ?? node.metadata?.content ?? ""
                : node.metadata?.prompt ?? "";
        const content = node.metadata?.content;
        return {
            sourceId: node.id,
            sourceType: String(node.type),
            ...(channelMeta?.kind ? { channelKind: channelMeta.kind } : {}),
            title: node.title,
            relPos: {
                x: node.position.x - bounds.x,
                y: node.position.y - bounds.y,
            },
            width: node.width,
            height: node.height,
            ...(prompt ? { prompt } : {}),
            ...(content !== undefined ? { content } : {}),
            ...(asset ? { asset } : {}),
            ...(channelMeta?.spec ? { channelSpec: cloneRecord(channelMeta.spec) } : {}),
            ...(node.metadata ? { rabbitMeta: cloneRecord(node.metadata) as Record<string, unknown> } : {}),
        };
    });

    const packedEdges: UniversalClipboardEdge[] = connections
        .filter((edge) => selectedSet.has(edge.fromNodeId) && selectedSet.has(edge.toNodeId))
        .map((edge) => ({
            sourceId: edge.id,
            fromNodeId: edge.fromNodeId,
            toNodeId: edge.toNodeId,
            ...(edge.toPort ? { toPort: edge.toPort } : {}),
        }));

    return {
        type: UNIVERSAL_CLIPBOARD_ENVELOPE_TYPE,
        version: 1,
        sourceCanvas: "rabbit",
        copiedAt,
        bounds,
        nodes: packedNodes,
        edges: packedEdges,
    };
}

/**
 * 将渠道画布中选中的节点与内部连线打包为通用剪贴板信封。
 * 自动过滤指向未选中节点的外部悬空边。
 */
export function packChannelNodesToEnvelope(
    nodes: readonly ChannelNodeData[],
    connections: readonly ChannelConnection[],
    selectedIds: ReadonlySet<string> | readonly string[],
    copiedAt = Date.now(),
): UniversalClipboardEnvelopeV1 {
    const selectedSet = selectedIds instanceof Set ? selectedIds : new Set(selectedIds);
    const picked = nodes.filter((node) => selectedSet.has(node.id));
    const bounds = computeBounds(picked);

    const packedNodes: UniversalClipboardNode[] = picked.map((node) => ({
        sourceId: node.id,
        sourceType: node.kind,
        channelKind: node.kind,
        title: node.title,
        relPos: {
            x: node.position.x - bounds.x,
            y: node.position.y - bounds.y,
        },
        width: node.width,
        height: node.height,
        prompt: node.prompt,
        ...(node.content !== undefined ? { content: node.content } : {}),
        ...(node.asset ? { asset: cloneRecord(node.asset) } : {}),
        channelSpec: cloneRecord(node.spec),
        ...(node.rabbitMeta ? { rabbitMeta: cloneRecord(node.rabbitMeta) } : {}),
    }));

    const packedEdges: UniversalClipboardEdge[] = connections
        .filter((edge) => selectedSet.has(edge.fromNodeId) && selectedSet.has(edge.toNodeId))
        .map((edge) => ({
            sourceId: edge.id,
            fromNodeId: edge.fromNodeId,
            toNodeId: edge.toNodeId,
            ...(edge.toPort ? { toPort: edge.toPort } : {}),
        }));

    return {
        type: UNIVERSAL_CLIPBOARD_ENVELOPE_TYPE,
        version: 1,
        sourceCanvas: "channel",
        copiedAt,
        bounds,
        nodes: packedNodes,
        edges: packedEdges,
    };
}

export interface RabbitToChannelOptions {
    viewportCenter: Position;
    pasteIndex?: number;
    defaultSite?: ChannelSiteId;
    catalog?: readonly ChannelModelDefinition[];
    idFactory?: (prefix: "node" | "edge") => string;
}

export interface RabbitToChannelResult {
    nodes: ChannelNodeData[];
    connections: ChannelConnection[];
    skippedCount: number;
    idMap: Map<string, string>;
}

/**
 * 将通用剪贴板信封转换为渠道画布节点与连线：
 * - 跳过兔子 Config 节点并计数 skippedCount；
 * - 含 __channelMeta 时无损恢复原 kind（含 gif）与 channelSpec；
 * - 全部节点与连线重新生成 ID，过滤悬空边与指向已跳过节点的边；
 * - 居中落到目标视口中心，并按 pasteIndex 叠加 (+32, +32) 偏移防重叠。
 */
export function rabbitToChannel(
    envelope: UniversalClipboardEnvelopeV1,
    options: RabbitToChannelOptions,
): RabbitToChannelResult {
    const pasteIndex = Math.max(0, options.pasteIndex ?? 0);
    const defaultSite: ChannelSiteId = options.defaultSite ?? "gemini";
    const catalog = options.catalog ?? CHANNEL_MODEL_BASELINE;
    const makeId = options.idFactory ?? ((prefix: "node" | "edge") => `${prefix}_${nanoid(10)}`);

    const originX = Math.round(options.viewportCenter.x - envelope.bounds.width / 2 + pasteIndex * CONSECUTIVE_PASTE_STEP);
    const originY = Math.round(options.viewportCenter.y - envelope.bounds.height / 2 + pasteIndex * CONSECUTIVE_PASTE_STEP);

    const idMap = new Map<string, string>();
    const nodes: ChannelNodeData[] = [];
    let skippedCount = 0;

    for (const item of envelope.nodes) {
        const roundtripMeta = (item.rabbitMeta as CanvasNodeMetadata | undefined)?.__channelMeta;
        const resolvedKind: ChannelNodeKind | null =
            item.channelKind ??
            roundtripMeta?.kind ??
            rabbitTypeToChannelKind(item.sourceType);

        if (!resolvedKind) {
            skippedCount += 1;
            continue;
        }

        const newId = makeId("node");
        idMap.set(item.sourceId, newId);

        const rawSpec = item.channelSpec ?? roundtripMeta?.spec;
        const spec = rawSpec
            ? normalizeChannelSpec(cloneRecord(rawSpec), resolvedKind, catalog)
            : getDefaultChannelSpec(defaultSite, resolvedKind, undefined, catalog);

        const asset = item.asset
            ? cloneRecord(item.asset)
            : roundtripMeta?.asset
              ? cloneRecord(roundtripMeta.asset)
              : undefined;

        const prompt =
            item.prompt ??
            (resolvedKind === "text" ? item.content ?? "" : "");

        nodes.push({
            id: newId,
            kind: resolvedKind,
            title: item.title,
            position: {
                x: originX + item.relPos.x,
                y: originY + item.relPos.y,
            },
            width: item.width,
            height: item.height,
            prompt,
            ...(item.content !== undefined ? { content: item.content } : {}),
            ...(asset ? { asset } : {}),
            spec,
            ...(item.rabbitMeta ? { rabbitMeta: cloneRecord(item.rabbitMeta) } : {}),
        });
    }

    const connections: ChannelConnection[] = [];
    for (const edge of envelope.edges) {
        const fromNodeId = idMap.get(edge.fromNodeId);
        const toNodeId = idMap.get(edge.toNodeId);
        if (!fromNodeId || !toNodeId) continue;
        connections.push({
            id: makeId("edge"),
            fromNodeId,
            toNodeId,
            ...(edge.toPort ? { toPort: edge.toPort } : {}),
        });
    }

    return { nodes, connections, skippedCount, idMap };
}

export interface ChannelToRabbitOptions {
    viewportCenter: Position;
    pasteIndex?: number;
    idFactory?: (prefix: "node" | "edge") => string;
}

export interface ChannelToRabbitResult {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    skippedCount: number;
    idMap: Map<string, string>;
}

/**
 * 将通用剪贴板信封转换为兔子画布节点与连线：
 * - gif 映射为兔子 Image 节点，并在 metadata.__channelMeta 中完整保留 kind: 'gif' 与 spec；
 * - 还原从兔子画布带来的原始 rabbitMeta（若存在），并重映射内部 groupId；
 * - 全部节点与连线重新生成 ID，居中落到目标视口中心，连续粘贴叠加 (+32, +32) 偏移。
 */
export function channelToRabbit(
    envelope: UniversalClipboardEnvelopeV1,
    options: ChannelToRabbitOptions,
): ChannelToRabbitResult {
    const pasteIndex = Math.max(0, options.pasteIndex ?? 0);
    const makeId = options.idFactory ?? ((prefix: "node" | "edge") => `${prefix}_${nanoid(10)}`);

    const originX = Math.round(options.viewportCenter.x - envelope.bounds.width / 2 + pasteIndex * CONSECUTIVE_PASTE_STEP);
    const originY = Math.round(options.viewportCenter.y - envelope.bounds.height / 2 + pasteIndex * CONSECUTIVE_PASTE_STEP);

    const idMap = new Map<string, string>();
    for (const item of envelope.nodes) {
        idMap.set(item.sourceId, makeId("node"));
    }

    const nodes: CanvasNodeData[] = [];
    for (const item of envelope.nodes) {
        const newId = idMap.get(item.sourceId)!;
        const kind: ChannelNodeKind =
            item.channelKind ??
            rabbitTypeToChannelKind(item.sourceType) ??
            "image";
        const rabbitType =
            envelope.sourceCanvas === "rabbit" && item.sourceType
                ? item.sourceType
                : channelKindToRabbitType(kind);

        const baseMeta: CanvasNodeMetadata = item.rabbitMeta
            ? (cloneRecord(item.rabbitMeta) as CanvasNodeMetadata)
            : {};

        if (baseMeta.groupId) {
            const remappedGroupId = idMap.get(baseMeta.groupId);
            if (remappedGroupId) baseMeta.groupId = remappedGroupId;
            else delete baseMeta.groupId;
        }

        if (item.prompt !== undefined && item.prompt !== "") {
            baseMeta.prompt = item.prompt;
        }

        if (kind === "text") {
            const textContent = item.content ?? item.prompt;
            if (textContent !== undefined) baseMeta.content = textContent;
        } else if (kind === "image" || kind === "gif" || kind === "video" || kind === "audio") {
            const mediaUrl = item.asset?.url ?? item.content;
            if (mediaUrl) {
                baseMeta.content = mediaUrl;
                if (!baseMeta.status) baseMeta.status = "success";
            }
            if (item.asset?.storageKey) baseMeta.storageKey = item.asset.storageKey;
            if (item.asset?.mimeType) {
                baseMeta.mimeType = item.asset.mimeType;
            } else if (kind === "gif" && !baseMeta.mimeType) {
                baseMeta.mimeType = "image/gif";
            }
        }

        if (item.channelSpec) {
            const channelMeta: RabbitChannelRoundtripMeta = {
                kind,
                spec: cloneRecord(item.channelSpec),
                ...(item.asset ? { asset: cloneRecord(item.asset) } : {}),
            };
            baseMeta.__channelMeta = channelMeta;
        }

        nodes.push({
            id: newId,
            type: rabbitType,
            title: item.title,
            position: {
                x: originX + item.relPos.x,
                y: originY + item.relPos.y,
            },
            width: item.width,
            height: item.height,
            metadata: Object.keys(baseMeta).length > 0 ? baseMeta : undefined,
        });
    }

    const connections: CanvasConnection[] = [];
    for (const edge of envelope.edges) {
        const fromNodeId = idMap.get(edge.fromNodeId);
        const toNodeId = idMap.get(edge.toNodeId);
        if (!fromNodeId || !toNodeId) continue;
        connections.push({
            id: makeId("edge"),
            fromNodeId,
            toNodeId,
            ...(edge.toPort ? { toPort: edge.toPort } : {}),
        });
    }

    return { nodes, connections, skippedCount: 0, idMap };
}
