import assert from "node:assert/strict";
import test from "node:test";

import type { ChannelAssetItem, ChannelNodeData } from "@/types/channel-canvas";
import { getDefaultChannelSpec } from "../model-catalog";
import { computeBatchSlotPosition, layoutBatchImages, rectsOverlap } from "../batch-layout";

function makeParentNode(overrides: Partial<ChannelNodeData> = {}): ChannelNodeData {
    return {
        id: "parent_1",
        kind: "image",
        title: "Nano Banana 3 批次",
        position: { x: 100, y: 200 },
        width: 340,
        height: 360,
        prompt: "赛博朋克雨夜霓虹街景",
        spec: {
            ...getDefaultChannelSpec("flow", "image"),
            batchCount: 4,
        },
        ...overrides,
    };
}

function makeAssets(count: number): ChannelAssetItem[] {
    return Array.from({ length: count }, (_, idx) => ({
        url: `https://cdn.example.com/gen-${idx + 1}.png`,
        mimeType: "image/png",
        fileName: `gen-${idx + 1}.png`,
    }));
}

function makeDeterministicIdFactory() {
    let nodeSeq = 0;
    let edgeSeq = 0;
    return (prefix: "node" | "edge") => {
        if (prefix === "node") {
            nodeSeq += 1;
            return `child_${nodeSeq}`;
        }
        edgeSeq += 1;
        return `edge_${edgeSeq}`;
    };
}

test("mode B fans out 4 images into a 2x2 grid to the right of parent with auto-edges", () => {
    const parent = makeParentNode();
    const result = layoutBatchImages({
        parentNode: parent,
        assets: makeAssets(4),
        existingNodes: [parent],
        childWidth: 300,
        childHeight: 300,
        gapX: 32,
        gapY: 32,
        parentGapX: 96,
        idFactory: makeDeterministicIdFactory(),
    });

    assert.equal(result.shifted, false);
    assert.equal(result.nodes.length, 4);
    assert.equal(result.connections.length, 4);

    // 位于母节点右侧：parent.x (100) + parent.width (340) + parentGapX (96) = 536
    const expectedX0 = 100 + 340 + 96;
    const expectedX1 = expectedX0 + 300 + 32;
    assert.equal(result.nodes[0].position.x, expectedX0);
    assert.equal(result.nodes[1].position.x, expectedX1);
    assert.equal(result.nodes[2].position.x, expectedX0);
    assert.equal(result.nodes[3].position.x, expectedX1);

    // 2x2 纵向两行对齐
    assert.equal(result.nodes[0].position.y, result.nodes[1].position.y);
    assert.equal(result.nodes[2].position.y, result.nodes[3].position.y);
    assert.equal(result.nodes[2].position.y - result.nodes[0].position.y, 300 + 32);

    // 自动连线全部从母节点指向独立子节点
    assert.deepEqual(
        result.connections.map((c) => [c.fromNodeId, c.toNodeId]),
        [
            ["parent_1", "child_1"],
            ["parent_1", "child_2"],
            ["parent_1", "child_3"],
            ["parent_1", "child_4"],
        ],
    );

    // 子节点标题编号与 spec 继承
    assert.deepEqual(
        result.nodes.map((n) => n.title),
        ["Nano Banana 3 批次 #1", "Nano Banana 3 批次 #2", "Nano Banana 3 批次 #3", "Nano Banana 3 批次 #4"],
    );
    assert.equal(result.nodes[0].spec.site, "flow");
    assert.equal(result.nodes[0].spec.modelId, "flow-nano-banana-3");
    assert.equal(result.nodes[0].spec.batchCount, 1);
});

test("mode B handles 2 images (1x2 row) and 5 images (3 rows x 2 cols) cleanly", () => {
    const parent = makeParentNode();

    const twoRes = layoutBatchImages({
        parentNode: parent,
        assets: makeAssets(2),
        existingNodes: [parent],
        childWidth: 280,
        childHeight: 280,
        gapX: 24,
        gapY: 24,
        idFactory: makeDeterministicIdFactory(),
    });
    assert.equal(twoRes.nodes.length, 2);
    assert.equal(twoRes.nodes[0].position.y, twoRes.nodes[1].position.y);
    assert.equal(twoRes.nodes[1].position.x - twoRes.nodes[0].position.x, 280 + 24);
    assert.equal(twoRes.connections.length, 2);

    const fiveRes = layoutBatchImages({
        parentNode: parent,
        assets: makeAssets(5),
        existingNodes: [parent],
        childWidth: 280,
        childHeight: 280,
        gapX: 24,
        gapY: 24,
        idFactory: makeDeterministicIdFactory(),
    });
    assert.equal(fiveRes.nodes.length, 5);
    assert.equal(fiveRes.connections.length, 5);
    // 第 5 张落在第 3 行第 1 列
    assert.equal(fiveRes.nodes[4].position.x, fiveRes.nodes[0].position.x);
    assert.equal(fiveRes.nodes[4].position.y, fiveRes.nodes[0].position.y + 2 * (280 + 24));
});

test("anti-overlap shifts the 2x2 batch away from existing obstacles with required padding", () => {
    const parent = makeParentNode();
    // 在默认右侧落点区域放两个占位节点制造碰撞
    const obstacle1 = makeParentNode({
        id: "obs_1",
        position: { x: 520, y: 120 },
        width: 340,
        height: 320,
    });
    const obstacle2 = makeParentNode({
        id: "obs_2",
        position: { x: 560, y: 480 },
        width: 320,
        height: 300,
    });
    const existing = [parent, obstacle1, obstacle2];

    const result = layoutBatchImages({
        parentNode: parent,
        assets: makeAssets(4),
        existingNodes: existing,
        childWidth: 300,
        childHeight: 300,
        gapX: 32,
        gapY: 32,
        avoidancePadding: 24,
        idFactory: makeDeterministicIdFactory(),
    });

    assert.equal(result.shifted, true);
    assert.equal(result.nodes.length, 4);

    // 任意新子节点与任意已有节点之间均满足无重叠（含 24px 间距）
    for (const child of result.nodes) {
        const childRect = {
            x: child.position.x,
            y: child.position.y,
            width: child.width,
            height: child.height,
        };
        for (const existingNode of existing) {
            const existingRect = {
                x: existingNode.position.x,
                y: existingNode.position.y,
                width: existingNode.width,
                height: existingNode.height,
            };
            assert.equal(
                rectsOverlap(childRect, existingRect, 24),
                false,
                `child ${child.id} overlaps existing ${existingNode.id}`,
            );
        }
    }

    // 任意两个新子节点之间也不重叠
    for (let i = 0; i < result.nodes.length; i += 1) {
        for (let j = i + 1; j < result.nodes.length; j += 1) {
            const a = result.nodes[i];
            const b = result.nodes[j];
            assert.equal(
                rectsOverlap(
                    { x: a.position.x, y: a.position.y, width: a.width, height: a.height },
                    { x: b.position.x, y: b.position.y, width: b.width, height: b.height },
                    0,
                ),
                false,
            );
        }
    }
});

test("single_gallery mode collapses multiple assets into a single child node with one edge", () => {
    const parent = makeParentNode();
    const result = layoutBatchImages({
        parentNode: parent,
        assets: makeAssets(4),
        existingNodes: [parent],
        mode: "single_gallery",
        idFactory: makeDeterministicIdFactory(),
    });

    assert.equal(result.nodes.length, 1);
    assert.equal(result.connections.length, 1);
    assert.equal(result.nodes[0].asset?.url, "https://cdn.example.com/gen-1.png");
});

test("computeBatchSlotPosition places sequential 0-latency downloads (batchIndex 0..3) into a 2x2 grid without overlap", () => {
    const basePosition = { x: 500, y: 200 };
    const placed: Array<{ x: number; y: number; width: number; height: number }> = [];

    for (let slotIndex = 0; slotIndex < 4; slotIndex += 1) {
        const pos = computeBatchSlotPosition({
            basePosition,
            slotIndex,
            cellWidth: 300,
            cellHeight: 300,
            columns: 2,
            gapX: 36,
            gapY: 36,
            obstacles: placed,
            avoidancePadding: 24,
        });
        assert.equal(pos.shifted, false);
        placed.push({ x: pos.x, y: pos.y, width: 300, height: 300 });
    }

    assert.deepEqual(
        placed.map((r) => [r.x, r.y]),
        [
            [500, 200],
            [836, 200],
            [500, 536],
            [836, 536],
        ],
    );
});
