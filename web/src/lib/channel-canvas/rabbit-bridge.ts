import { nanoid } from "nanoid";

import { computeBatchSlotPosition, findNonOverlappingOrigin, type RectBox } from "@/lib/channel-canvas/batch-layout";
import { CHANNEL_SITES } from "@/lib/channel-canvas/model-catalog";
import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import {
    CanvasNodeType,
    type CanvasConnection,
    type CanvasNodeData,
    type Position,
} from "@/types/canvas";
import type {
    ChannelSiteId,
    ChannelUploadImageInput,
} from "@/types/channel-canvas";

function blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const str = String(reader.result || "");
            const idx = str.indexOf(",");
            resolve(idx >= 0 ? str.slice(idx + 1) : str);
        };
        reader.onerror = () => reject(reader.error || new Error("读取图片失败"));
        reader.readAsDataURL(blob);
    });
}

async function resolveNodeImageToUploadInput(
    node: CanvasNodeData,
    index: number,
    getImageBlob: (storageKey: string) => Promise<Blob | null>,
): Promise<ChannelUploadImageInput | null> {
    const meta = node.metadata;
    if (!meta) return null;

    if (meta.storageKey) {
        const blob = await getImageBlob(meta.storageKey).catch(() => null);
        if (blob && blob.size > 0) {
            const base64 = await blobToBase64(blob);
            const mimeType = blob.type || meta.mimeType || "image/png";
            const ext = mimeType === "image/jpeg" ? ".jpg" : mimeType === "image/webp" ? ".webp" : mimeType === "image/gif" ? ".gif" : ".png";
            return {
                fileName: `${(node.title || `image-${index + 1}`).replace(/[<>:"/\\|?*]/g, "_")}${ext}`,
                mimeType,
                base64,
            };
        }
    }

    const content = String(meta.content || "").trim();
    if (!content) return null;

    const dataMatch = /^data:([^;]+);base64,(.*)$/i.exec(content);
    if (dataMatch) {
        const mimeType = dataMatch[1] || "image/png";
        const ext = mimeType === "image/jpeg" ? ".jpg" : mimeType === "image/webp" ? ".webp" : mimeType === "image/gif" ? ".gif" : ".png";
        return {
            fileName: `${(node.title || `image-${index + 1}`).replace(/[<>:"/\\|?*]/g, "_")}${ext}`,
            mimeType,
            base64: dataMatch[2],
        };
    }

    if (/^(?:https?:|blob:)/i.test(content)) {
        try {
            const resp = await fetch(content);
            if (!resp.ok) return null;
            const blob = await resp.blob();
            if (!blob.size) return null;
            const base64 = await blobToBase64(blob);
            const mimeType = blob.type || meta.mimeType || "image/png";
            const ext = mimeType === "image/jpeg" ? ".jpg" : mimeType === "image/webp" ? ".webp" : mimeType === "image/gif" ? ".gif" : ".png";
            return {
                fileName: `${(node.title || `image-${index + 1}`).replace(/[<>:"/\\|?*]/g, "_")}${ext}`,
                mimeType,
                base64,
            };
        } catch {
            return null;
        }
    }

    return null;
}

/** 从选中的兔子画布节点中提取所有图片数据，准备传给 window.channelWebview.uploadImages。 */
export async function collectUploadImagesFromRabbitNodes(
    nodeIds: readonly string[],
    nodes: readonly CanvasNodeData[],
    getImageBlob: (storageKey: string) => Promise<Blob | null>,
): Promise<ChannelUploadImageInput[]> {
    const idSet = new Set(nodeIds);
    const picked = nodes.filter(
        (node) => idSet.has(node.id) && node.type === CanvasNodeType.Image && Boolean(node.metadata?.content || node.metadata?.storageKey),
    );
    const results: ChannelUploadImageInput[] = [];
    for (let i = 0; i < picked.length; i += 1) {
        const input = await resolveNodeImageToUploadInput(picked[i], i, getImageBlob);
        if (input) results.push(input);
    }
    return results;
}

export interface StoredChannelReturnImage {
    url: string;
    storageKey?: string;
    width?: number;
    height?: number;
    mimeType?: string;
    fileName?: string;
}

export interface ChannelBatchAnchor {
    batchId: string;
    anchorNodeId: string | null;
    basePosition: Position;
    cellWidth: number;
    cellHeight: number;
}

function resolveRabbitNodeTypeFromMime(mimeType?: string): CanvasNodeType {
    const lower = String(mimeType || "").toLowerCase();
    if (lower.startsWith("video/")) return CanvasNodeType.Video;
    if (lower.startsWith("audio/")) return CanvasNodeType.Audio;
    return CanvasNodeType.Image;
}

/**
 * 将右侧网页渠道回传的 1～N 个媒体文件（图片/GIF/视频/音频）按模式 B 0 延迟秒出落入兔子画布：
 * - 新批次（batchIndex === 0 或新 batchId）：第 0 格落在选中节点右侧（或视口中心），并记录 batchId 锚点；
 * - 8 秒同批顺位（相同 batchId，batchIndex = 1, 2, 3...）：直接按 2×2 网格顺位槽计算落点（防重叠）并连向同一上游节点。
 */
export function buildRabbitNodesFromChannelBatch(options: {
    site: ChannelSiteId;
    images: readonly StoredChannelReturnImage[];
    existingNodes: readonly CanvasNodeData[];
    parentNode?: CanvasNodeData | null;
    viewportCenter: Position;
    batchId?: string;
    batchIndex?: number;
    activeBatchAnchor?: ChannelBatchAnchor | null;
}): {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    nextBatchAnchor: ChannelBatchAnchor | null;
} {
    const {
        site,
        images,
        existingNodes,
        parentNode,
        viewportCenter,
        batchId,
        batchIndex = 0,
        activeBatchAnchor,
    } = options;
    if (!images.length) {
        return { nodes: [], connections: [], nextBatchAnchor: activeBatchAnchor ?? null };
    }

    const siteLabel = CHANNEL_SITES[site]?.label ?? site;
    const gapX = 36;
    const gapY = 36;
    const parentGapX = 96;
    const padding = 24;

    const sizes = images.map((img) => {
        const nodeType = resolveRabbitNodeTypeFromMime(img.mimeType);
        if (nodeType === CanvasNodeType.Audio) {
            return { width: 320, height: 180 };
        }
        if (nodeType === CanvasNodeType.Video) {
            const fitted = fitNodeSize(img.width || 1280, img.height || 720);
            return {
                width: Math.max(320, Math.round(fitted.width)),
                height: Math.max(220, Math.round(fitted.height)),
            };
        }
        const fitted = fitNodeSize(img.width || 1024, img.height || 1024);
        return {
            width: Math.max(260, Math.round(fitted.width)),
            height: Math.max(260, Math.round(fitted.height)),
        };
    });

    const isContinuingBatch = Boolean(
        batchId &&
            activeBatchAnchor &&
            activeBatchAnchor.batchId === batchId &&
            batchIndex > 0,
    );

    const cellW = isContinuingBatch
        ? activeBatchAnchor!.cellWidth
        : Math.max(...sizes.map((s) => s.width));
    const cellH = isContinuingBatch
        ? activeBatchAnchor!.cellHeight
        : Math.max(...sizes.map((s) => s.height));

    const obstacles: RectBox[] = existingNodes.map((n) => ({
        x: n.position.x,
        y: n.position.y,
        width: n.width,
        height: n.height,
    }));

    let basePosition: Position;
    let resolvedAnchorNodeId: string | null;

    if (isContinuingBatch) {
        basePosition = activeBatchAnchor!.basePosition;
        resolvedAnchorNodeId = activeBatchAnchor!.anchorNodeId;
    } else {
        const cols = images.length === 1 ? 1 : 2;
        const rows = Math.ceil(images.length / cols);
        const gridW = cols * cellW + (cols - 1) * gapX;
        const gridH = rows * cellH + (rows - 1) * gapY;

        const idealOrigin = parentNode
            ? {
                  x: Math.round(parentNode.position.x + parentNode.width + parentGapX),
                  y: Math.round(parentNode.position.y + (parentNode.height - cellH) / 2),
              }
            : {
                  x: Math.round(viewportCenter.x - gridW / 2),
                  y: Math.round(viewportCenter.y - gridH / 2),
              };

        const origin = findNonOverlappingOrigin(
            idealOrigin,
            { width: gridW, height: gridH },
            obstacles,
            padding,
        );
        basePosition = { x: origin.x, y: origin.y };
        resolvedAnchorNodeId = parentNode?.id ?? null;
    }

    const createdNodes: CanvasNodeData[] = [];
    const createdConnections: CanvasConnection[] = [];
    const stamp = Date.now();
    const startSlot = isContinuingBatch ? batchIndex : 0;

    images.forEach((img, offset) => {
        const slotIndex = startSlot + offset;
        const size = sizes[offset];
        const nodeType = resolveRabbitNodeTypeFromMime(img.mimeType);
        const pos = computeBatchSlotPosition({
            basePosition,
            slotIndex,
            cellWidth: cellW,
            cellHeight: cellH,
            columns: 2,
            gapX,
            gapY,
            obstacles,
            avoidancePadding: padding,
        });
        obstacles.push({ x: pos.x, y: pos.y, width: size.width, height: size.height });

        const nodeId = `${nodeType}-${stamp}-${slotIndex}-${nanoid(6)}`;
        createdNodes.push({
            id: nodeId,
            type: nodeType,
            title:
                slotIndex > 0 || images.length > 1
                    ? `${siteLabel} #${slotIndex + 1}`
                    : `${siteLabel} 结果`,
            position: { x: pos.x, y: pos.y },
            width: size.width,
            height: size.height,
            metadata: {
                content: img.url,
                ...(img.storageKey ? { storageKey: img.storageKey } : {}),
                mimeType: img.mimeType || "image/png",
                naturalWidth: img.width || size.width,
                naturalHeight: img.height || size.height,
                status: "success",
            },
        });

        if (resolvedAnchorNodeId && existingNodes.some((n) => n.id === resolvedAnchorNodeId)) {
            createdConnections.push({
                id: `conn-${stamp}-${slotIndex}-${nanoid(6)}`,
                fromNodeId: resolvedAnchorNodeId,
                toNodeId: nodeId,
            });
        }
    });

    const nextBatchAnchor: ChannelBatchAnchor | null = batchId
        ? {
              batchId,
              anchorNodeId: resolvedAnchorNodeId,
              basePosition,
              cellWidth: cellW,
              cellHeight: cellH,
          }
        : null;

    return { nodes: createdNodes, connections: createdConnections, nextBatchAnchor };
}
