import assert from "node:assert/strict";
import test from "node:test";

import {
    parseUniversalClipboardEnvelope,
    serializeUniversalClipboardEnvelope,
    UNIVERSAL_CLIPBOARD_ENVELOPE_TYPE,
} from "@/lib/clipboard";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import type { ChannelConnection, ChannelNodeData } from "@/types/channel-canvas";
import {
    channelToRabbit,
    packChannelNodesToEnvelope,
    packRabbitNodesToEnvelope,
    rabbitToChannel,
} from "../clipboard-adapter";

function makeSeqIdFactory(tag: string) {
    let seq = 0;
    return (prefix: "node" | "edge") => `${tag}_${prefix}_${++seq}`;
}

test("universal clipboard envelope round-trips JSON cleanly and ignores plain text / malformed payloads", () => {
    const rabbitNodes: CanvasNodeData[] = [
        {
            id: "r1",
            type: CanvasNodeType.Text,
            title: "分镜提示词",
            position: { x: 100, y: 200 },
            width: 240,
            height: 160,
            metadata: { content: "赛博朋克雨夜街道" },
        },
    ];
    const env = packRabbitNodesToEnvelope(rabbitNodes, [], ["r1"], 1796800000000);
    const json = serializeUniversalClipboardEnvelope(env);
    const parsed = parseUniversalClipboardEnvelope(json);
    assert.ok(parsed);
    assert.equal(parsed.type, UNIVERSAL_CLIPBOARD_ENVELOPE_TYPE);
    assert.equal(parsed.version, 1);
    assert.equal(parsed.sourceCanvas, "rabbit");
    assert.equal(parsed.nodes.length, 1);

    assert.equal(parseUniversalClipboardEnvelope("普通剪贴板文本"), null);
    assert.equal(parseUniversalClipboardEnvelope("{not valid json"), null);
    assert.equal(parseUniversalClipboardEnvelope(JSON.stringify({ type: "other", version: 1 })), null);
});

test("rabbitToChannel preserves internal topology, prunes dangling external edges, skips Config nodes, and remaps all IDs", () => {
    const rabbitNodes: CanvasNodeData[] = [
        {
            id: "r_prompt",
            type: CanvasNodeType.Text,
            title: "提示词",
            position: { x: 100, y: 100 },
            width: 240,
            height: 160,
            metadata: { content: "夕阳下的海边灯塔" },
        },
        {
            id: "r_cfg",
            type: CanvasNodeType.Config,
            title: "旧配置节点",
            position: { x: 400, y: 100 },
            width: 240,
            height: 200,
            metadata: { prompt: "config prompt" },
        },
        {
            id: "r_img",
            type: CanvasNodeType.Image,
            title: "参考图",
            position: { x: 700, y: 100 },
            width: 240,
            height: 240,
            metadata: {
                status: "success",
                content: "https://example.test/lighthouse.png",
                storageKey: "img-key-1",
                mimeType: "image/png",
                naturalWidth: 2048,
                naturalHeight: 2048,
            },
        },
        {
            id: "r_outside",
            type: CanvasNodeType.Image,
            title: "未选中节点",
            position: { x: 1200, y: 100 },
            width: 240,
            height: 240,
        },
    ];

    const rabbitConnections: CanvasConnection[] = [
        { id: "e_internal", fromNodeId: "r_prompt", toNodeId: "r_img" },
        { id: "e_to_config", fromNodeId: "r_prompt", toNodeId: "r_cfg" },
        { id: "e_from_config", fromNodeId: "r_cfg", toNodeId: "r_img" },
        { id: "e_dangling_out", fromNodeId: "r_img", toNodeId: "r_outside" },
        { id: "e_dangling_in", fromNodeId: "r_outside", toNodeId: "r_prompt" },
    ];

    const envelope = packRabbitNodesToEnvelope(
        rabbitNodes,
        rabbitConnections,
        ["r_prompt", "r_cfg", "r_img"],
    );
    // Dangling edges to r_outside are pruned at pack time
    assert.equal(envelope.edges.length, 3);

    const pasted = rabbitToChannel(envelope, {
        viewportCenter: { x: 1000, y: 500 },
        pasteIndex: 0,
        defaultSite: "flow",
        idFactory: makeSeqIdFactory("ch"),
    });

    assert.equal(pasted.skippedCount, 1);
    assert.equal(pasted.nodes.length, 2);
    // Only r_prompt -> r_img survives (edges touching skipped r_cfg are dropped)
    assert.equal(pasted.connections.length, 1);

    const newPrompt = pasted.nodes.find((n) => n.kind === "text")!;
    const newImg = pasted.nodes.find((n) => n.kind === "image")!;
    assert.notEqual(newPrompt.id, "r_prompt");
    assert.notEqual(newImg.id, "r_img");
    assert.equal(pasted.connections[0].fromNodeId, newPrompt.id);
    assert.equal(pasted.connections[0].toNodeId, newImg.id);
    assert.notEqual(pasted.connections[0].id, "e_internal");
    assert.equal(newImg.asset?.storageKey, "img-key-1");
    assert.equal(newImg.spec.site, "flow");
    assert.equal(newImg.spec.modelId, "flow-nano-banana-3");

    // Consecutive paste applies (+32, +32) offset
    const pastedSecond = rabbitToChannel(envelope, {
        viewportCenter: { x: 1000, y: 500 },
        pasteIndex: 1,
        defaultSite: "flow",
        idFactory: makeSeqIdFactory("ch2"),
    });
    assert.equal(pastedSecond.nodes[0].position.x, pasted.nodes[0].position.x + 32);
    assert.equal(pastedSecond.nodes[0].position.y, pasted.nodes[0].position.y + 32);
});

test("channel -> rabbit -> channel round-trip preserves Gemini Omni GIF, Nano Banana 3 spec, and 2x2 layout topology losslessly", () => {
    const channelNodes: ChannelNodeData[] = [
        {
            id: "c_prompt",
            kind: "text",
            title: "主提示词",
            position: { x: 0, y: 120 },
            width: 240,
            height: 160,
            prompt: "发光水晶小猫跳跃动画",
            content: "发光水晶小猫跳跃动画",
            spec: { site: "gemini", modelId: "gemini-4-neon" },
        },
        {
            id: "c_gif",
            kind: "gif",
            title: "Gemini GIF 结果",
            position: { x: 320, y: 0 },
            width: 240,
            height: 240,
            prompt: "发光水晶小猫跳跃动画",
            asset: {
                storageKey: "gif-asset-1",
                url: "blob:local-gif-1",
                mimeType: "image/gif",
                fileName: "cat.gif",
            },
            spec: {
                site: "gemini",
                modelId: "gemini-omni-gif",
                aspectRatio: "1:1",
                durationSec: 3,
                maxRefImages: 4,
            },
        },
        {
            id: "c_banana3",
            kind: "image",
            title: "Nano Banana 3 原生 2K",
            position: { x: 600, y: 0 },
            width: 240,
            height: 240,
            prompt: "发光水晶小猫透明贴纸",
            asset: {
                storageKey: "png-asset-2",
                url: "blob:local-png-2",
                mimeType: "image/png",
                fileName: "cat-2k.png",
            },
            spec: {
                site: "gemini",
                modelId: "nano-banana-3",
                aspectRatio: "16:9",
                resolution: "2K",
                downloadMode: "native_2k",
                transparentPng: true,
                maxRefImages: 10,
            },
        },
    ];

    const channelEdges: ChannelConnection[] = [
        { id: "ce1", fromNodeId: "c_prompt", toNodeId: "c_gif" },
        { id: "ce2", fromNodeId: "c_prompt", toNodeId: "c_banana3" },
    ];

    // Step 1: Channel -> Rabbit
    const env1 = packChannelNodesToEnvelope(channelNodes, channelEdges, ["c_prompt", "c_gif", "c_banana3"]);
    const onRabbit = channelToRabbit(env1, {
        viewportCenter: { x: 500, y: 400 },
        idFactory: makeSeqIdFactory("rb"),
    });

    assert.equal(onRabbit.nodes.length, 3);
    assert.equal(onRabbit.connections.length, 2);

    const rabbitGif = onRabbit.nodes.find((n) => n.title === "Gemini GIF 结果")!;
    const rabbitBanana = onRabbit.nodes.find((n) => n.title === "Nano Banana 3 原生 2K")!;
    assert.equal(rabbitGif.type, CanvasNodeType.Image);
    assert.equal(rabbitGif.metadata?.mimeType, "image/gif");
    assert.equal(rabbitGif.metadata?.__channelMeta?.kind, "gif");
    assert.equal(rabbitGif.metadata?.__channelMeta?.spec.modelId, "gemini-omni-gif");
    assert.equal(rabbitBanana.metadata?.__channelMeta?.spec.modelId, "nano-banana-3");
    assert.equal(rabbitBanana.metadata?.__channelMeta?.spec.downloadMode, "native_2k");
    assert.equal(rabbitBanana.metadata?.__channelMeta?.spec.transparentPng, true);

    // Relative layout preserved (c_banana3.x - c_gif.x === 280)
    assert.equal(rabbitBanana.position.x - rabbitGif.position.x, 280);

    // Step 2: Rabbit -> Channel (round-trip back!)
    const env2 = packRabbitNodesToEnvelope(
        onRabbit.nodes,
        onRabbit.connections,
        onRabbit.nodes.map((n) => n.id),
    );
    const backOnChannel = rabbitToChannel(env2, {
        viewportCenter: { x: 800, y: 600 },
        defaultSite: "doubao", // Must NOT override preserved __channelMeta site/model!
        idFactory: makeSeqIdFactory("rt"),
    });

    assert.equal(backOnChannel.skippedCount, 0);
    assert.equal(backOnChannel.nodes.length, 3);
    assert.equal(backOnChannel.connections.length, 2);

    const restoredGif = backOnChannel.nodes.find((n) => n.title === "Gemini GIF 结果")!;
    const restoredBanana = backOnChannel.nodes.find((n) => n.title === "Nano Banana 3 原生 2K")!;
    const restoredPrompt = backOnChannel.nodes.find((n) => n.title === "主提示词")!;

    assert.equal(restoredGif.kind, "gif");
    assert.equal(restoredGif.spec.site, "gemini");
    assert.equal(restoredGif.spec.modelId, "gemini-omni-gif");
    assert.equal(restoredGif.spec.durationSec, 3);
    assert.equal(restoredGif.asset?.fileName, "cat.gif");

    assert.equal(restoredBanana.kind, "image");
    assert.equal(restoredBanana.spec.site, "gemini");
    assert.equal(restoredBanana.spec.modelId, "nano-banana-3");
    assert.equal(restoredBanana.spec.downloadMode, "native_2k");
    assert.equal(restoredBanana.spec.aspectRatio, "16:9");
    assert.equal(restoredBanana.spec.transparentPng, true);
    assert.equal(restoredBanana.asset?.storageKey, "png-asset-2");

    // Edges remapped to brand-new IDs and still point from restoredPrompt -> restoredGif & restoredBanana
    const edgeTargets = backOnChannel.connections
        .filter((e) => e.fromNodeId === restoredPrompt.id)
        .map((e) => e.toNodeId)
        .sort();
    assert.deepEqual(edgeTargets, [restoredBanana.id, restoredGif.id].sort());
});
