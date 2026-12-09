import assert from "node:assert/strict";
import test from "node:test";

import {
    CHANNEL_MODEL_BASELINE,
    CHANNEL_SITE_IDS,
    CHANNEL_SITES,
    diffDetectedDropdownOptions,
    evaluateTierEligibility,
    findChannelModel,
    formatDownloadModeBadge,
    getDefaultChannelSpec,
    listModelsForSiteAndKind,
    mergeModelCatalog,
    normalizeChannelSpec,
} from "../model-catalog";
import type { ChannelModelOverrideFile } from "@/types/channel-canvas";

test("strictly restricts baseline catalog to the 4 required sites (gemini, flow, doubao, libtv)", () => {
    assert.deepEqual([...CHANNEL_SITE_IDS], ["gemini", "flow", "doubao", "libtv"]);
    assert.equal(CHANNEL_SITES.gemini.url, "https://gemini.google.com");
    assert.equal(CHANNEL_SITES.flow.url, "https://flow.google.com");
    assert.equal(CHANNEL_SITES.doubao.url, "https://www.doubao.com");
    assert.equal(CHANNEL_SITES.libtv.url, "https://www.liblib.tv/LibTV");

    const sitesInCatalog = new Set(CHANNEL_MODEL_BASELINE.map((m) => m.site));
    assert.deepEqual([...sitesInCatalog].sort(), ["doubao", "flow", "gemini", "libtv"]);
});

test("baseline catalog covers all required models, defaults, and download modes across 4 sites", () => {
    // Gemini
    const geminiImg = getDefaultChannelSpec("gemini", "image", "free");
    assert.equal(geminiImg.modelId, "nano-banana-3");
    assert.equal(geminiImg.downloadMode, "native_2k");
    assert.equal(geminiImg.resolution, "2K");
    assert.equal(geminiImg.maxRefImages, 4);
    assert.equal(getDefaultChannelSpec("gemini", "image", "ai_pro").maxRefImages, 10);
    assert.equal(getDefaultChannelSpec("gemini", "gif").modelId, "gemini-omni-gif");
    assert.equal(getDefaultChannelSpec("gemini", "gif").durationSec, 3);
    assert.equal(getDefaultChannelSpec("gemini", "video").modelId, "gemini-omni-1.2-flash");
    assert.equal(getDefaultChannelSpec("gemini", "audio").modelId, "lyria-3.5");
    assert.deepEqual(
        listModelsForSiteAndKind("gemini", "text").map((m) => m.modelId),
        ["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon"],
    );

    // Google Flow: explicit native 2K vs upscale 2K distinction
    const flowBanana3 = getDefaultChannelSpec("flow", "image");
    assert.equal(flowBanana3.modelId, "flow-nano-banana-3");
    assert.equal(flowBanana3.downloadMode, "native_2k");
    assert.equal(formatDownloadModeBadge(flowBanana3.downloadMode), "原生 2K");

    const flowBanana21 = normalizeChannelSpec(
        { site: "flow", modelId: "flow-nano-banana-2.1", resolution: "2K" },
        "image",
    );
    assert.equal(flowBanana21.downloadMode, "upscale_2k");
    assert.equal(formatDownloadModeBadge(flowBanana21.downloadMode), "重塑 2K");

    // Doubao
    const doubaoVid = getDefaultChannelSpec("doubao", "video");
    assert.equal(doubaoVid.modelId, "seedance-2.5");
    assert.equal(doubaoVid.maxRefImages, 50);
    const doubaoVid4k = normalizeChannelSpec(
        { site: "doubao", modelId: "seedance-2.5", resolution: "4K", durationSec: 30 },
        "video",
    );
    assert.equal(doubaoVid4k.pixelSize, "3840x2160");
    assert.equal(doubaoVid4k.durationSec, 30);

    // LibTV
    const libtvImgModels = listModelsForSiteAndKind("libtv", "image").map((m) => m.modelId);
    for (const id of [
        "general-image-3",
        "seedream-5.5",
        "lib-image-2.6-pro",
        "kling-image-4.0",
        "lib-image-2.5-pro",
        "lib-image",
        "general-image-pro",
    ]) {
        assert.ok(libtvImgModels.includes(id), `Missing LibTV image model: ${id}`);
    }
    const happyWan = getDefaultChannelSpec("libtv", "video");
    assert.equal(happyWan.modelId, "happywan");
    assert.equal(happyWan.durationSec, -1); // smart duration
    assert.equal(happyWan.maxRefImages, 70);
    assert.equal(findChannelModel("libtv", "image", "kling-image-4.0")?.resolutions?.includes("8K"), true);
});

test("mergeModelCatalog deep-merges local channel-models.override.json (override, add, remove)", () => {
    const overrideFile: ChannelModelOverrideFile = {
        version: 1,
        updatedAt: 1796800000000,
        models: [
            // Override existing model resolutions
            {
                site: "doubao",
                kind: "image",
                modelId: "seedream-5.0-pro",
                resolutions: ["1K", "2K", "4K"],
                downloadModes: ["native_1k", "native_2k", "native_4k"],
            },
            // Add newly released model discovered from webpage dropdown
            {
                site: "libtv",
                kind: "video",
                modelId: "happywan-2.0",
                label: "HappyWan 2.0",
                resolutions: ["720p", "1080p", "4K"],
                defaultResolution: "1080p",
                durationRange: { min: 2, max: 60, step: 1 },
                supportsSmartDuration: true,
                minTier: "free",
            },
            // Remove deprecated model
            {
                site: "flow",
                kind: "image",
                modelId: "flow-nano-banana-2",
                removed: true,
            },
        ],
    };

    const merged = mergeModelCatalog(CHANNEL_MODEL_BASELINE, overrideFile);
    assert.deepEqual(findChannelModel("doubao", "image", "seedream-5.0-pro", merged)?.resolutions, ["1K", "2K", "4K"]);
    assert.equal(findChannelModel("libtv", "video", "happywan-2.0", merged)?.label, "HappyWan 2.0");
    assert.equal(findChannelModel("flow", "image", "flow-nano-banana-2", merged), undefined);
    // Original baseline remains immutable
    assert.ok(findChannelModel("flow", "image", "flow-nano-banana-2", CHANNEL_MODEL_BASELINE));
});

test("normalizeChannelSpec deterministically converges invalid params when switching sites/models", () => {
    // Switching from LibTV HappyWan (45s, -1 smart) to Flow Veo 3.1 Lite (4/6/8s, 720p only)
    const converged = normalizeChannelSpec(
        {
            site: "flow",
            modelId: "flow-veo-3.1-lite",
            resolution: "4K",
            aspectRatio: "21:9",
            durationSec: 45,
        },
        "video",
    );
    assert.equal(converged.resolution, "720p");
    assert.equal(converged.aspectRatio, "16:9");
    assert.equal(converged.durationSec, 8);

    // Smart duration (-1) preserved on HappyWan, replaced with default on non-smart models
    const smartKept = normalizeChannelSpec(
        { site: "libtv", modelId: "happywan", durationSec: -1 },
        "video",
    );
    assert.equal(smartKept.durationSec, -1);

    const smartDropped = normalizeChannelSpec(
        { site: "doubao", modelId: "seedance-2.5", durationSec: -1 },
        "video",
    );
    assert.equal(smartDropped.durationSec, 5);

    // Switching from Flow Banana 3 (native_2k) to Flow Banana 2.1 updates downloadMode to upscale_2k
    const switchedTo21 = normalizeChannelSpec(
        { site: "flow", modelId: "flow-nano-banana-2.1", resolution: "2K", downloadMode: "native_2k" },
        "image",
    );
    assert.equal(switchedTo21.downloadMode, "upscale_2k");
    assert.equal(switchedTo21.resolution, "2K");
});

test("evaluateTierEligibility returns soft warnings and one-click downgrade suggestions without hard-locking", () => {
    // Gemini Carbon on free -> suggests Hydrogen
    const carbonFree = evaluateTierEligibility(
        { site: "gemini", modelId: "gemini-4-carbon" },
        "text",
        "free",
    );
    assert.equal(carbonFree.eligible, false);
    assert.equal(carbonFree.requiredTier, "ai_ultra");
    assert.equal(carbonFree.suggestedDowngrade?.modelId, "gemini-4-hydrogen");

    // Gemini Omni 15s on ai_pro -> suggests 10s
    const geminiVid15 = evaluateTierEligibility(
        { site: "gemini", modelId: "gemini-omni-1.2-flash", resolution: "1080p", durationSec: 15 },
        "video",
        "ai_pro",
    );
    assert.equal(geminiVid15.eligible, false);
    assert.equal(geminiVid15.requiredTier, "ai_ultra");
    assert.equal(geminiVid15.suggestedDowngrade?.durationSec, 10);

    // Flow Omni 4K on ai_pro -> requires ai_ultra_5x, suggests downgrade
    const flow4k = evaluateTierEligibility(
        { site: "flow", modelId: "flow-omni-1.2-flash", resolution: "4K", durationSec: 8 },
        "video",
        "ai_pro",
    );
    assert.equal(flow4k.eligible, false);
    assert.equal(flow4k.requiredTier, "ai_ultra_5x");
    assert.equal(flow4k.suggestedDowngrade?.resolution, "1080p");

    const flow4kUltra = evaluateTierEligibility(
        { site: "flow", modelId: "flow-omni-1.2-flash", resolution: "4K", durationSec: 15 },
        "video",
        "ai_ultra_5x",
    );
    assert.equal(flow4kUltra.eligible, true);

    // Doubao Seedream 5.5 4K on free -> requires pro_standard, suggests 2K native_2k
    const doubao4k = evaluateTierEligibility(
        { site: "doubao", modelId: "seedream-5.5", resolution: "4K", downloadMode: "native_4k" },
        "image",
        "free",
    );
    assert.equal(doubao4k.eligible, false);
    assert.equal(doubao4k.requiredTier, "pro_standard");
    assert.deepEqual(doubao4k.suggestedDowngrade, { resolution: "2K", downloadMode: "native_2k" });

    // Doubao Seedance 2.5 30s + 4K on free -> suggests 10s + 1080p
    const seedanceFree = evaluateTierEligibility(
        { site: "doubao", modelId: "seedance-2.5", resolution: "4K", durationSec: 30 },
        "video",
        "free",
    );
    assert.equal(seedanceFree.eligible, false);
    assert.equal(seedanceFree.requiredTier, "pro_standard");
    assert.equal(seedanceFree.suggestedDowngrade?.resolution, "1080p");
    assert.equal(seedanceFree.suggestedDowngrade?.durationSec, 10);
});

test("diffDetectedDropdownOptions detects newly added models and params from passive MutationObserver labels", () => {
    const diff = diffDetectedDropdownOptions("libtv", "image", [
        "通用图像 3",
        "Seedream 5.5",
        "Seedream 6.0 Ultra",
        "2K",
        "16K",
        "16:9",
        "32:9",
    ]);
    assert.equal(diff.hasChanges, true);
    assert.deepEqual(diff.addedModels, ["Seedream 6.0 Ultra"]);
    assert.deepEqual(diff.addedResolutions, ["16K"]);
    assert.deepEqual(diff.addedRatios, ["32:9"]);

    const noDiff = diffDetectedDropdownOptions("libtv", "image", ["通用图像 3", "2K", "16:9"]);
    assert.equal(noDiff.hasChanges, false);
});
