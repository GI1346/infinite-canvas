import { nanoid } from "nanoid";

import type {
    ChannelAssetItem,
    ChannelConnection,
    ChannelNodeData,
    ChannelNodeKind,
    MultiImageDropMode,
} from "@/types/channel-canvas";

export interface RectBox {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface BatchLayoutOptions {
    parentNode: ChannelNodeData;
    assets: readonly ChannelAssetItem[];
    existingNodes?: readonly Pick<ChannelNodeData, "id" | "position" | "width" | "height">[];
    mode?: MultiImageDropMode;
    columns?: number;
    gapX?: number;
    gapY?: number;
    parentGapX?: number;
    avoidancePadding?: number;
    childWidth?: number;
    childHeight?: number;
    childKind?: Exclude<ChannelNodeKind, "group">;
    idFactory?: (prefix: "node" | "edge") => string;
}

export interface BatchLayoutResult {
    nodes: ChannelNodeData[];
    connections: ChannelConnection[];
    bounds: RectBox;
    shifted: boolean;
}

const DEFAULT_COLUMNS = 2;
const DEFAULT_GAP_X = 32;
const DEFAULT_GAP_Y = 32;
const DEFAULT_PARENT_GAP_X = 96;
const DEFAULT_AVOIDANCE_PADDING = 24;
const DEFAULT_CHILD_SIZE = 320;
const MAX_AVOIDANCE_ITERATIONS = 128;

export function rectsOverlap(a: RectBox, b: RectBox, padding = 0): boolean {
    return (
        a.x < b.x + b.width + padding &&
        a.x + a.width + padding > b.x &&
        a.y < b.y + b.height + padding &&
        a.y + a.height + padding > b.y
    );
}

/**
 * 为整批子节点外接框寻找一个不与画布现有节点重叠的落点。
 * 优先保持在母节点右侧的同一列顺延下移；若纵向过深或受阻，则继续向右列搜索。
 */
export function findNonOverlappingOrigin(
    idealOrigin: { x: number; y: number },
    groupSize: { width: number; height: number },
    obstacles: readonly RectBox[],
    padding = DEFAULT_AVOIDANCE_PADDING,
): { x: number; y: number; shifted: boolean } {
    if (!obstacles.length) {
        return { x: Math.round(idealOrigin.x), y: Math.round(idealOrigin.y), shifted: false };
    }

    const baseX = Math.round(idealOrigin.x);
    const baseY = Math.round(idealOrigin.y);

    const hasCollision = (x: number, y: number): RectBox | null => {
        const candidate: RectBox = { x, y, width: groupSize.width, height: groupSize.height };
        for (const obstacle of obstacles) {
            if (rectsOverlap(candidate, obstacle, padding)) {
                return obstacle;
            }
        }
        return null;
    };

    if (!hasCollision(baseX, baseY)) {
        return { x: baseX, y: baseY, shifted: false };
    }

    // 策略 1：先沿母节点右侧同列向下避让（跳过每个碰撞障碍物底边 + padding）
    let candidateY = baseY;
    for (let step = 0; step < MAX_AVOIDANCE_ITERATIONS; step += 1) {
        const blocker = hasCollision(baseX, candidateY);
        if (!blocker) {
            return { x: baseX, y: candidateY, shifted: true };
        }
        const nextY = Math.round(blocker.y + blocker.height + padding);
        candidateY = nextY > candidateY ? nextY : candidateY + Math.max(padding, 32);
    }

    // 策略 2：极端情况下向右挪出新列再从 baseY 向下寻找
    let candidateX = baseX + groupSize.width + padding;
    for (let colStep = 0; colStep < 16; colStep += 1) {
        let y = baseY;
        for (let rowStep = 0; rowStep < 16; rowStep += 1) {
            const blocker = hasCollision(candidateX, y);
            if (!blocker) {
                return { x: candidateX, y, shifted: true };
            }
            const nextY = Math.round(blocker.y + blocker.height + padding);
            y = nextY > y ? nextY : y + Math.max(padding, 32);
        }
        candidateX += groupSize.width + padding;
    }

    return { x: candidateX, y: baseY, shifted: true };
}

/**
 * 模式 B（默认 `fan_out_nodes`）：将多张生成结果图在母节点右侧按 2×2 网格自动散开为独立节点，
 * 自动建立母节点 -> 各子节点的连线，并避开画布上已有节点防止重叠。
 * 模式 A（`single_gallery`）：收口为单个结果节点落在母节点右侧并连线。
 */
export function layoutBatchImages(options: BatchLayoutOptions): BatchLayoutResult {
    const {
        parentNode,
        assets,
        existingNodes = [],
        mode = "fan_out_nodes",
        columns = DEFAULT_COLUMNS,
        gapX = DEFAULT_GAP_X,
        gapY = DEFAULT_GAP_Y,
        parentGapX = DEFAULT_PARENT_GAP_X,
        avoidancePadding = DEFAULT_AVOIDANCE_PADDING,
        idFactory,
    } = options;

    if (!assets.length) {
        return {
            nodes: [],
            connections: [],
            bounds: { x: 0, y: 0, width: 0, height: 0 },
            shifted: false,
        };
    }

    const makeId = idFactory ?? ((prefix: "node" | "edge") => `${prefix}_${nanoid(10)}`);
    const childWidth = Math.max(160, Math.round(options.childWidth ?? DEFAULT_CHILD_SIZE));
    const childHeight = Math.max(160, Math.round(options.childHeight ?? DEFAULT_CHILD_SIZE));
    const childKind: Exclude<ChannelNodeKind, "group"> =
        options.childKind ?? (parentNode.kind === "gif" ? "gif" : "image");

    const effectiveAssets = mode === "single_gallery" ? [assets[0]] : [...assets];
    const cols = effectiveAssets.length === 1 ? 1 : Math.max(1, Math.min(columns, effectiveAssets.length));
    const rows = Math.ceil(effectiveAssets.length / cols);

    const gridWidth = cols * childWidth + (cols - 1) * gapX;
    const gridHeight = rows * childHeight + (rows - 1) * gapY;

    const idealOrigin = {
        x: Math.round(parentNode.position.x + parentNode.width + parentGapX),
        y: Math.round(parentNode.position.y + (parentNode.height - gridHeight) / 2),
    };

    const obstacles: RectBox[] = existingNodes.map((node) => ({
        x: node.position.x,
        y: node.position.y,
        width: node.width,
        height: node.height,
    }));
    if (!existingNodes.some((n) => n.id === parentNode.id)) {
        obstacles.push({
            x: parentNode.position.x,
            y: parentNode.position.y,
            width: parentNode.width,
            height: parentNode.height,
        });
    }

    const origin = findNonOverlappingOrigin(
        idealOrigin,
        { width: gridWidth, height: gridHeight },
        obstacles,
        avoidancePadding,
    );

    const nodes: ChannelNodeData[] = [];
    const connections: ChannelConnection[] = [];

    effectiveAssets.forEach((asset, index) => {
        const col = index % cols;
        const row = Math.floor(index / cols);
        const nodeId = makeId("node");
        const childSpec = {
            ...parentNode.spec,
            ...(typeof parentNode.spec.batchCount === "number" ? { batchCount: 1 } : {}),
        };

        nodes.push({
            id: nodeId,
            kind: childKind,
            title:
                effectiveAssets.length > 1
                    ? `${parentNode.title} #${index + 1}`
                    : `${parentNode.title} 结果`,
            position: {
                x: origin.x + col * (childWidth + gapX),
                y: origin.y + row * (childHeight + gapY),
            },
            width: childWidth,
            height: childHeight,
            prompt: parentNode.prompt,
            asset: { ...asset },
            spec: childSpec,
        });

        connections.push({
            id: makeId("edge"),
            fromNodeId: parentNode.id,
            toNodeId: nodeId,
        });
    });

    return {
        nodes,
        connections,
        bounds: {
            x: origin.x,
            y: origin.y,
            width: gridWidth,
            height: gridHeight,
        },
        shifted: origin.shifted,
    };
}

export interface BatchSlotPositionOptions {
    basePosition: { x: number; y: number };
    slotIndex: number;
    cellWidth: number;
    cellHeight: number;
    columns?: number;
    gapX?: number;
    gapY?: number;
    obstacles?: readonly RectBox[];
    avoidancePadding?: number;
}

/**
 * 计算同批次（8 秒窗口内相同 batchId）顺位第 slotIndex（0, 1, 2, 3...）张图在 2×2 网格中的精确坐标，
 * 并对已有画布节点执行碰撞避让，确保 0 延迟逐张落图时既整齐排布又绝不重叠。
 */
export function computeBatchSlotPosition(
    options: BatchSlotPositionOptions,
): { x: number; y: number; shifted: boolean } {
    const {
        basePosition,
        slotIndex,
        cellWidth,
        cellHeight,
        columns = DEFAULT_COLUMNS,
        gapX = DEFAULT_GAP_X,
        gapY = DEFAULT_GAP_Y,
        obstacles = [],
        avoidancePadding = DEFAULT_AVOIDANCE_PADDING,
    } = options;
    const safeCols = Math.max(1, columns);
    const safeIndex = Math.max(0, Math.floor(slotIndex));
    const col = safeIndex % safeCols;
    const row = Math.floor(safeIndex / safeCols);
    const ideal = {
        x: Math.round(basePosition.x + col * (cellWidth + gapX)),
        y: Math.round(basePosition.y + row * (cellHeight + gapY)),
    };
    return findNonOverlappingOrigin(
        ideal,
        { width: cellWidth, height: cellHeight },
        obstacles,
        avoidancePadding,
    );
}
