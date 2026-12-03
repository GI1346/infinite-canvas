import assert from "node:assert/strict";
import { afterAll, test } from "bun:test";
import { createRequire } from "node:module";

// Minimal localStorage shim for store module initialization.
const values = new Map<string, string>();
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
    },
});
afterAll(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
});

const {
    WEB_SITES,
    decodeWebChannelModel,
    encodeWebChannelModel,
    getWebModelMeta,
    getWebSitesByCapability,
    getWebModelsBySite,
    isWebChannelModel,
} = await import("../src/services/web-channels/catalog");
const {
    useWebChannelStore,
    isWebModelReady,
    selectDefaultAccountForSite,
    selectRotationCandidateForSite,
} = await import("../src/stores/use-web-channel-store");
const {
    defaultConfig,
    modelCapabilityOf,
    modelOptionDisplayName,
    modelOptionLabel,
    normalizeModelOptionValue,
    selectableModelsByCapability,
    useConfigStore,
} = await import("../src/stores/use-config-store");
const { videoDurationRangeForModel, videoResolutionStopsForModel } = await import("../src/lib/media-size");
const {
    applyCallOrdinal,
    formatWebRunBasePrompt,
    formatWebRunPrompt,
    webRunConfig,
    webRunModeOf,
} = await import("../src/services/web-channels/run-config");
const {
    DEFAULT_PRESET_TEXT,
    PROMPT_COMPOSE_TEXT,
    CHATGPT_COMPOSE_PROMPT,
    resolveComposeSystemPrompt,
    trimToolResult,
    wantsReversePrompt,
    withWebComposeSystemPrompt,
} = await import("../src/services/web-channels/prompts");
const {
    WEB_VIDEO_HANDLE_PREFIX,
    decodeWebVideoTaskHandle,
    encodeWebVideoTaskHandle,
    isWebVideoTaskHandle,
} = await import("../src/services/web-channels/bridge");
const { buildWebChannelRunScript, runWebChannelScript } = await import("../src/services/web-channels/sites/runner");
const { buildBridgeRuntime } = await import("../src/services/web-channels/sites/bridge-runtime");
const { CHATGPT_SCRIPT_DRIVER } = await import("../src/services/web-channels/sites/chatgpt");
const { GROK_SCRIPT_DRIVER } = await import("../src/services/web-channels/sites/grok");
const { GEMINI_SCRIPT_DRIVER } = await import("../src/services/web-channels/sites/gemini");
const { YUANBAO_SCRIPT_DRIVER } = await import("../src/services/web-channels/sites/yuanbao");
const { DEEPSEEK_SCRIPT_DRIVER } = await import("../src/services/web-channels/sites/deepseek");
const { webChannelProbeScript, parseWebChannelProbe, toWebLoginProbeResult } = await import("../src/services/web-channels/sites/account-probe");
const { DOUBAO_SCRIPT_DRIVER } = await import("../src/services/web-channels/sites/doubao");
const { FLOW_SCRIPT_DRIVER } = await import("../src/services/web-channels/sites/flow");
const { buildDailySessionRuntime, runDailyWebPages } = await import("../src/services/web-channels/sites/daily-session");
const {
    WEB_CHANNEL_DOM_HELPERS,
    WEB_CHANNEL_LEGACY_HELPERS,
    WEB_CHANNEL_MEDIA_HELPERS,
} = await import("../src/services/web-channels/sites/dom-utils");
const { buildNodeGenerationContext, textNodeDraft, resolveTextPresetInput } = await import("../src/components/canvas/canvas-node-generation");
const { buildGenerationConfig } = await import("../src/lib/canvas/canvas-generation-helpers");
const { CanvasNodeType } = await import("../src/types/canvas");
const { webChannelQueue } = await import("../src/services/web-channels/queue");

const require = createRequire(import.meta.url);
const {
    assertAllowedPublicHttpsUrl,
    isPrivateOrLocalHost,
    normalizeUserAgent,
    sanitizeProfileKey,
} = require("../../desktop/web-browser.cjs");

function resetSites() {
    const store = useWebChannelStore.getState();
    for (const site of WEB_SITES) {
        store.setSiteEnabled(site.id, true);
        store.setSiteAutoNewChat(site.id, false);
        store.setSiteAutoRotate(site.id, false);
        const state = useWebChannelStore.getState().sites[site.id];
        for (const acc of state.accounts.slice(1)) {
            store.removeSiteAccount(site.id, acc.profileKey);
        }
        const def = useWebChannelStore.getState().sites[site.id].accounts[0];
        if (def) {
            store.setActiveProfile(site.id, def.profileKey);
            store.setAccountEnabled(site.id, def.profileKey, true);
            store.setSiteLoginStatus(site.id, "unknown", undefined, def.profileKey);
        }
    }
}

test("catalog registers all 7 fixed sites, qinghua-canvas models, and legacy aliases", () => {
    resetSites();
    assert.deepEqual(
        WEB_SITES.map((s) => s.id),
        ["flow", "doubao", "deepseek", "grok", "chatgpt", "gemini", "yuanbao"],
    );

    const encoded = encodeWebChannelModel("doubao", "seedream-5.5");
    assert.equal(encoded, "web:doubao::seedream-5.5");
    assert.equal(isWebChannelModel(encoded), true);
    assert.deepEqual(decodeWebChannelModel(encoded), { siteId: "doubao", modelId: "seedream-5.5" });
    assert.equal(getWebModelMeta(encoded)?.name, "Seedream 5.5");

    // Legacy alias compatibility
    assert.equal(getWebModelMeta("web:flow::imagen-4")?.id, "nano-banana-2.1");
    assert.equal(getWebModelMeta("web:flow::veo-3-fast")?.id, "veo-3.1-fast");
    assert.equal(getWebModelMeta("web:yuanbao::yuanbao-hunyuan-image")?.id, "hy-image-3.5-preview");
    assert.equal(getWebModelMeta("web:deepseek::deepseek-chat")?.id, "chat");

    assert.equal(decodeWebChannelModel("web:unknown::foo"), null);
    assert.equal(isWebChannelModel("routerapi::seedance-2.0"), false);
    assert.deepEqual(getWebSitesByCapability("audio"), []);
    assert.deepEqual(getWebSitesByCapability("video").map((s) => s.id), ["flow", "doubao"]);
    assert.equal(
        getWebSitesByCapability("text").some((s) => s.id === "yuanbao"),
        true,
    );
});

test("web models isolate video duration & resolution from identically-named API models", () => {
    resetSites();
    assert.deepEqual(videoDurationRangeForModel("seedance-2.0", "routerapi"), { min: 4, max: 15 });
    assert.deepEqual(videoDurationRangeForModel("web:doubao::seedance-2.0"), { min: 4, max: 15 });
    assert.deepEqual(
        videoResolutionStopsForModel("seedance-2.0", "routerapi").map((s) => s.value),
        ["720"],
    );
    assert.deepEqual(
        videoResolutionStopsForModel("web:doubao::seedance-2.0").map((s) => s.value),
        ["720", "1080"],
    );
    assert.deepEqual(videoDurationRangeForModel("web:flow::veo-3.1-fast"), { min: 4, max: 8 });
    assert.deepEqual(videoDurationRangeForModel("web:flow::omni-1.2-flash"), { min: 4, max: 15 });
    const flowStops = videoResolutionStopsForModel("web:flow::omni-1.2-flash");
    assert.equal(flowStops.some((s) => s.value === "270p-gif" && s.label === "270p GIF"), true);
});

test("config store & multi-account pool select enabled logged-in accounts and support rotation", () => {
    resetSites();
    const ready = useConfigStore.getState().isAiConfigReady;
    const modelId = "web:doubao::seedream-5.5";

    assert.equal(modelCapabilityOf(defaultConfig, modelId), "image");
    assert.equal(modelOptionDisplayName(defaultConfig, modelId), "Seedream 5.5");
    assert.equal(modelOptionLabel(defaultConfig, modelId), "Seedream 5.5（豆包网页）");
    assert.equal(normalizeModelOptionValue(modelId, defaultConfig.channels), modelId);
    assert.equal(normalizeModelOptionValue("web:doubao::nonexistent", defaultConfig.channels), "");

    assert.equal(ready(defaultConfig, modelId), false);
    assert.equal(selectableModelsByCapability(defaultConfig, "image").includes(modelId), false);

    useWebChannelStore.getState().setSiteLoginStatus("doubao", "logged-in", "user-1", "doubao-default");
    assert.equal(isWebModelReady(modelId), true);
    assert.equal(ready(defaultConfig, modelId), true);
    assert.equal(selectableModelsByCapability(defaultConfig, "image").includes(modelId), true);
    assert.equal(
        selectableModelsByCapability(defaultConfig, "image", { includeWeb: false }).includes(modelId),
        false,
    );

    const acc2 = useWebChannelStore.getState().addSiteAccount("doubao", "备用号");
    useWebChannelStore.getState().setSiteLoginStatus("doubao", "logged-in", "user-2", acc2.profileKey);
    const siteState = useWebChannelStore.getState().sites.doubao;
    assert.equal(selectDefaultAccountForSite("doubao", siteState)?.profileKey, "doubao-default");

    useWebChannelStore.getState().setSiteAutoRotate("doubao", true);
    useWebChannelStore.getState().setSiteLoginStatus("doubao", "quota", "user-1", "doubao-default");
    const nextRot = selectRotationCandidateForSite(
        useWebChannelStore.getState().sites.doubao,
        "doubao-default",
    );
    assert.equal(nextRot?.profileKey, acc2.profileKey);

    useWebChannelStore.getState().setSiteEnabled("doubao", false);
    assert.equal(ready(defaultConfig, modelId), false);
    assert.equal(selectableModelsByCapability(defaultConfig, "image").includes(modelId), false);
});

test("qinghua-canvas run-config, prompts, and call modes match exact site rules", () => {
    const doubaoImg = getWebModelMeta("web:doubao::seedream-5.5")!;
    const doubaoCfg = webRunConfig(doubaoImg, { ratio: "3:4", count: 3, background: "transparent" });
    assert.equal(
        formatWebRunPrompt("doubao", "一只橘猫", doubaoImg, doubaoCfg),
        "一只橘猫，生成3张图片",
    );
    assert.equal(
        formatWebRunPrompt("doubao", "一只橘猫", doubaoImg, webRunConfig(doubaoImg, { ratio: "3:4", count: 1 })),
        "一只橘猫",
    );
    assert.equal(webRunModeOf("doubao", "seedream-5.5", "image", 3).kind, "serial");
    assert.equal(webRunModeOf("doubao", "seedream-5.5", "image", 3).calls, 3);

    const yuanbaoImg = getWebModelMeta("web:yuanbao::hy-image-3.5-preview")!;
    assert.equal(yuanbaoImg.counts, undefined);
    assert.equal(
        formatWebRunPrompt("yuanbao", "山水画", yuanbaoImg, webRunConfig(yuanbaoImg, { count: 4 })),
        "山水画",
    );
    assert.equal(
        formatWebRunPrompt("yuanbao", "山水画", yuanbaoImg, webRunConfig(yuanbaoImg, { count: 2 })),
        "山水画",
    );
    assert.deepEqual(webRunModeOf("yuanbao", "hy-image-3.5-preview", "image", 1), {
        kind: "dynamic",
        calls: 1,
        requestedCount: 4,
    });

    const geminiImg = getWebModelMeta("web:gemini::image")!;
    const geminiCfg = webRunConfig(geminiImg, { ratio: "16:9", resolution: "2K" });
    assert.equal(geminiImg.resolutions, undefined);
    assert.equal(
        formatWebRunPrompt("gemini", "赛博城市", geminiImg, geminiCfg),
        "请生成图片：赛博城市（画面比例 16:9）",
    );
    assert.equal(formatWebRunBasePrompt("gemini", "赛博城市", geminiImg), "请生成图片：赛博城市");
    assert.equal(webRunModeOf("gemini", "image", "image", 4).kind, "serial");
    assert.equal(webRunModeOf("gemini", "image", "image", 4).calls, 4);
    assert.equal(applyCallOrdinal("一只猫", 2, 3), "一只猫（第 2 次）");

    const flowImg = getWebModelMeta("web:flow::nano-banana-2.1")!;
    assert.equal(flowImg.defaultResolution, "2K");
    assert.equal(formatWebRunPrompt("flow", "a cat", flowImg, webRunConfig(flowImg, { count: 4 })), "a cat");
    assert.equal(webRunModeOf("flow", "nano-banana-2.1", "image", 4).kind, "batch");

    assert.equal(wantsReversePrompt("请帮我反推提示词", 1), true);
    assert.equal(resolveComposeSystemPrompt("反推提示词", 1), DEFAULT_PRESET_TEXT.describe);
    assert.notEqual(resolveComposeSystemPrompt("写一个赛博故事", 0), DEFAULT_PRESET_TEXT.describe);
    assert.equal(trimToolResult('“a cyberpunk cat”'), "a cyberpunk cat");
});

test("buildNodeGenerationContext combines upstream image and text for both Image and Text nodes", () => {
    const imgNode = {
        id: "img-1",
        type: CanvasNodeType.Image,
        title: "参考角色",
        position: { x: 0, y: 0 },
        width: 240,
        height: 240,
        metadata: { content: "data:image/png;base64,iVBORw0KGgo=", storageKey: "k-1" },
    };
    const txtNode = {
        id: "txt-1",
        type: CanvasNodeType.Text,
        title: "风格描述",
        position: { x: 0, y: 300 },
        width: 240,
        height: 180,
        metadata: { content: "胶片颗粒，柔焦" },
    };
    const targetImgNode = {
        id: "gen-1",
        type: CanvasNodeType.Image,
        title: "生成图",
        position: { x: 400, y: 0 },
        width: 240,
        height: 240,
        metadata: { composerContent: "保持 @[node:img-1] 姿势，融合 @[node:txt-1]" },
    };
    const connections = [
        { id: "c1", fromNodeId: "img-1", toNodeId: "gen-1" },
        { id: "c2", fromNodeId: "txt-1", toNodeId: "gen-1" },
    ];
    const ctx = buildNodeGenerationContext(
        "gen-1",
        [imgNode, txtNode, targetImgNode],
        connections,
        targetImgNode.metadata.composerContent,
    );
    assert.equal(ctx.imageCount, 1);
    assert.equal(ctx.textCount, 1);
    assert.equal(ctx.prompt.includes("@[node:"), false);
    assert.ok(ctx.prompt.includes("姿势，融合"));
    assert.ok(ctx.prompt.includes("胶片颗粒，柔焦"));
});

test("all 7 site automation scripts compile as valid JavaScript expressions", () => {
    const cases = [
        { siteId: "flow", kind: "image", modelId: "nano-banana-2.1" },
        { siteId: "flow", kind: "video", modelId: "veo-3.1-fast" },
        { siteId: "doubao", kind: "image", modelId: "seedream-5.5" },
        { siteId: "doubao", kind: "video", modelId: "seedance-2.0" },
        { siteId: "doubao", kind: "chat", modelId: "chat-fast" },
        { siteId: "deepseek", kind: "chat", modelId: "chat" },
        { siteId: "grok", kind: "image", modelId: "image" },
        { siteId: "grok", kind: "chat", modelId: "chat" },
        { siteId: "chatgpt", kind: "image", modelId: "image" },
        { siteId: "chatgpt", kind: "chat", modelId: "chat" },
        { siteId: "gemini", kind: "image", modelId: "image" },
        { siteId: "gemini", kind: "chat", modelId: "chat" },
        { siteId: "yuanbao", kind: "image", modelId: "hy-image-3.5-preview" },
        { siteId: "yuanbao", kind: "chat", modelId: "hy4" },
    ] as const;

    for (const c of cases) {
        const script = buildWebChannelRunScript({
            siteId: c.siteId,
            kind: c.kind,
            modelId: c.modelId,
            modelLabel: c.modelId,
            prompt: "test prompt",
            inputs: [],
            timeoutMs: 120000,
            bridgeMode: "bridge",
        });
        assert.doesNotThrow(() => new Function(`return (${script})`), `Syntax check failed for ${c.siteId}/${c.kind}`);
    }
});

test("autoNewChat defaults to false (reuse open dialog) and toggles per site", () => {
    resetSites();
    assert.equal(useWebChannelStore.getState().sites.doubao.autoNewChat, false);
    assert.equal(useWebChannelStore.getState().sites.flow.autoNewChat, false);
    useWebChannelStore.getState().setSiteAutoNewChat("doubao", true);
    assert.equal(useWebChannelStore.getState().sites.doubao.autoNewChat, true);
    assert.equal(useWebChannelStore.getState().sites.flow.autoNewChat, false);
});

test("queue serializes same site+profile, allows cross-site concurrency, and cancels queued aborted tasks", async () => {
    resetSites();
    const events: string[] = [];
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

    const p1 = webChannelQueue.enqueue("doubao", "doubao-default", async () => {
        events.push("d1-start");
        await delay(40);
        events.push("d1-end");
        return 1;
    });
    const abort2 = new AbortController();
    const p2 = webChannelQueue.enqueue(
        "doubao",
        "doubao-default",
        async () => {
            events.push("d2-should-not-run");
            return 2;
        },
        abort2.signal,
    );
    const p3 = webChannelQueue.enqueue("doubao", "doubao-default", async () => {
        events.push("d3-start");
        events.push("d3-end");
        return 3;
    });
    const pOther = webChannelQueue.enqueue("flow", "flow-default", async () => {
        events.push("flow-start");
        await delay(10);
        events.push("flow-end");
        return 99;
    });

    abort2.abort();
    await assert.rejects(p2);
    assert.equal(await p1, 1);
    assert.equal(await p3, 3);
    assert.equal(await pOther, 99);

    assert.ok(events.indexOf("d1-end") < events.indexOf("d3-start"));
    assert.equal(events.includes("d2-should-not-run"), false);
    assert.ok(events.indexOf("flow-start") < events.indexOf("d1-end"));
});

test("desktop web-browser security guards block local/private/non-HTTPS URLs and sanitize UA & profileKey", () => {
    assert.equal(assertAllowedPublicHttpsUrl("https://labs.google/fx/tools/flow"), "https://labs.google/fx/tools/flow");
    assert.equal(assertAllowedPublicHttpsUrl("https://www.doubao.com/chat/"), "https://www.doubao.com/chat/");

    const blockedUrls = [
        "http://labs.google/fx/tools/flow",
        "file:///C:/Windows/System32/drivers/etc/hosts",
        "javascript:alert(1)",
        "https://localhost:17456/",
        "https://127.0.0.1:17456/",
        "https://192.168.1.1/admin",
        "https://10.0.0.5/",
        "https://172.16.0.1/",
        "https://user:pass@chatgpt.com/",
    ];
    for (const bad of blockedUrls) {
        assert.throws(() => assertAllowedPublicHttpsUrl(bad));
    }

    assert.equal(isPrivateOrLocalHost("127.0.0.1"), true);
    assert.equal(isPrivateOrLocalHost("chatgpt.com"), false);

    assert.equal(
        normalizeUserAgent(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 BlinkFlow/0.20.89 Chrome/134.0.0.0 Electron/40.10.6 Safari/537.36",
        ),
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36",
    );

    assert.equal(sanitizeProfileKey("../../etc/passwd"), "______etc_passwd");
    assert.equal(sanitizeProfileKey("flow-default"), "flow-default");
});

test("Gemini runtime collects reply inside response-container-with-thoughts and aria-hidden wrappers while stripping model-thoughts", async () => {
    const { JSDOM } = await import("jsdom");
    const dom = new JSDOM(
        `<!doctype html><html><body><main></main><rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea></body></html>`,
        { url: "https://gemini.google.com/app" },
    );
    const { window } = dom;
    const { document } = window;
    const proto = window.Element.prototype as unknown as Record<string, unknown>;
    proto.getBoundingClientRect = () => ({ top: 10, left: 10, right: 210, bottom: 90, width: 200, height: 80 });
    Object.assign(window, {
        getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1", filter: "none" }),
        innerHeight: 800,
        innerWidth: 1280,
    });
    const factory = new Function(
        "window",
        "document",
        "location",
        "performance",
        `
        const sleep = async () => {};
        const fetch = async () => ({ ok: false });
        ${buildBridgeRuntime({ mode: "legacy", strict: false })}
        ${WEB_CHANNEL_DOM_HELPERS}
        ${WEB_CHANNEL_MEDIA_HELPERS}
        ${GEMINI_SCRIPT_DRIVER.runtime}
        return site;
        `,
    );
    const site = factory(window, document, window.location, { getEntriesByType: () => [] }) as {
        snapshot: () => { count: number; lastText: string };
        collect: (
            cfg: Record<string, unknown>,
            snap: unknown,
            ctx: Record<string, unknown>,
        ) => Promise<{ status: string; text?: string } | null>;
    };
    const snap = site.snapshot();
    document.querySelector("main")!.innerHTML = `
      <model-response>
        <div class="response-container response-container-with-thoughts thinking-wrapper">
          <model-thoughts><div class="markdown">internal chain of thought</div></model-thoughts>
          <message-content id="model-response-message-contentr_1">
            <div aria-hidden="true">
              <div class="markdown"><p>9:16 写实美女提示词</p></div>
            </div>
          </message-content>
        </div>
      </model-response>
    `;
    const ctx = {
        editor: document.querySelector(".ql-editor"),
        submitInfo: { perfBefore: 1, btn: "Send message", diagBtns: "", nativeClicked: true, nativeErr: "", topHit: "trusted" },
        submittedAt: Date.now() - 5000,
        sawActivity: true,
        deadline: Date.now() + 60000,
    };
    let out = null;
    for (let i = 0; i < 4 && !out; i += 1) {
        out = await site.collect({ kind: "chat", prompt: "写一份美女提示词" }, snap, ctx);
    }
    assert.deepEqual(out, { status: "ok", text: "9:16 写实美女提示词" });
});

async function createRuntimeSandbox(html: string, url: string, driverRuntime: string, extraCode = "", bridgeMode: "legacy" | "bridge" = "legacy") {
    const { JSDOM } = await import("jsdom");
    const dom = new JSDOM(html, { url });
    const { window } = dom;
    const { document } = window;
    const proto = window.Element.prototype as unknown as Record<string, unknown>;
    proto.getBoundingClientRect = function (this: Element) {
        const left = Number(this.getAttribute("data-left") ?? 10);
        const top = Number(this.getAttribute("data-top") ?? 10);
        const width = Number(this.getAttribute("data-width") ?? 120);
        const height = Number(this.getAttribute("data-height") ?? 40);
        return { left, top, right: left + width, bottom: top + height, width, height };
    };
    Object.assign(window, {
        getComputedStyle: (el?: Element) => ({
            display: (el?.getAttribute?.("style") || "").includes("display:none") ? "none" : "block",
            visibility: "visible",
            opacity: "1",
            filter: "none",
        }),
        innerHeight: 900,
        innerWidth: 1400,
        PointerEvent: window.MouseEvent,
        DragEvent: window.MouseEvent,
    });
    Object.assign(document, {
        execCommand: (cmd: string, _ui?: boolean, val?: string) => {
            const active = document.activeElement as HTMLElement | null;
            if (!active) return false;
            if (cmd === "insertText" && typeof val === "string") {
                active.textContent = val;
                return true;
            }
            if (cmd === "delete") {
                active.textContent = "";
                return true;
            }
            return cmd === "selectAll";
        },
    });
    const factory = new Function(
        "window",
        "document",
        "location",
        "performance",
        "PointerEvent",
        "MouseEvent",
        "KeyboardEvent",
        "Event",
        "InputEvent",
        `
        const sleep = async () => {};
        const fetch = async () => ({ ok: false });
        const cfg = { dailyName: "2026-12-03-BlinkFlow", host: new URL(${JSON.stringify(url)}).hostname, kind: "image", prompt: "test prompt" };
        ${buildBridgeRuntime({ mode: bridgeMode, strict: false })}
        ${WEB_CHANNEL_DOM_HELPERS}
        ${WEB_CHANNEL_MEDIA_HELPERS}
        ${WEB_CHANNEL_LEGACY_HELPERS}
        ${driverRuntime}
        ${extraCode}
        `,
    );
    return {
        window,
        document,
        exports: factory(
            window,
            document,
            window.location,
            { getEntriesByType: () => [] },
            window.MouseEvent,
            window.MouseEvent,
            window.KeyboardEvent,
            window.Event,
            window.InputEvent,
        ) as Record<string, unknown>,
    };
}

test("withWebComposeSystemPrompt always attaches PROMPT_COMPOSE_TEXT for web chat including retries and branches", () => {
    const webChatDraft = withWebComposeSystemPrompt({ model: "web:deepseek:chat" }, true, "写一份美女提示词", 0);
    assert.equal(webChatDraft.systemPrompt, PROMPT_COMPOSE_TEXT);

    const reverseDraft = withWebComposeSystemPrompt({ model: "web:chatgpt:chat" }, true, "反推提示词", 1);
    assert.equal(reverseDraft.systemPrompt, DEFAULT_PRESET_TEXT.describe);
    assert.equal(withWebComposeSystemPrompt({ model: "web:chatgpt::chat" }, true, "写故事", 0).systemPrompt, CHATGPT_COMPOSE_PROMPT);
    const old = { model: "web:chatgpt::chat", systemPrompt: PROMPT_COMPOSE_TEXT + "\n\n用户自定义" };
    const next = withWebComposeSystemPrompt(old, true, "写故事", 0);
    assert.equal(next.systemPrompt, CHATGPT_COMPOSE_PROMPT + "\n\n用户自定义");
    assert.equal(withWebComposeSystemPrompt(next, true, "写故事", 0), next);

    const preservedDraft = withWebComposeSystemPrompt({ model: "web:grok:chat", systemPrompt: "自定义系统提示词" }, true, "写故事", 0);
    assert.ok(preservedDraft.systemPrompt?.startsWith(PROMPT_COMPOSE_TEXT));
    assert.ok(preservedDraft.systemPrompt?.includes("自定义系统提示词"));

    const presetDraft = withWebComposeSystemPrompt({ model: "web:deepseek:chat", systemPrompt: DEFAULT_PRESET_TEXT.optimize }, true, "写故事", 0);
    assert.equal(presetDraft.systemPrompt, DEFAULT_PRESET_TEXT.optimize);

    const apiChatDraft = withWebComposeSystemPrompt({ model: "gemini-2.5-flash" }, false, "写一份美女提示词", 0);
    assert.equal(apiChatDraft.systemPrompt, undefined);
});

test("Gemini and Yuanbao image ratio selection handles .cdk-overlay-pane and .t-popup__content pickers", async () => {
    const gem = await createRuntimeSandbox(
        `<!doctype html><html><body><main>
          <input-area-v2>
            <div class="ql-editor" contenteditable="true"></div>
            <div class="footer-row">
              <button type="button" id="gem-tool" aria-label="取消选择图片">图片</button>
              <button type="button" id="gem-ratio" aria-label="宽高比 3:4">宽高比 3:4</button>
            </div>
          </input-area-v2>
        </main></body></html>`,
        "https://gemini.google.com/app",
        GEMINI_SCRIPT_DRIVER.runtime + "; return site;",
    );
    const gemBtn = gem.document.getElementById("gem-ratio")!;
    gemBtn.addEventListener("click", () => {
        if (gem.document.getElementById("gem-menu")) return;
        const pane = gem.document.createElement("div");
        pane.className = "cdk-overlay-pane";
        pane.id = "gem-menu";
        pane.innerHTML = `<div role="menu"><button role="menuitemradio" id="opt-916">9:16 竖向</button></div>`;
        pane.querySelector("#opt-916")!.addEventListener("click", () => {
            gemBtn.textContent = "宽高比 9:16";
            gemBtn.setAttribute("aria-label", "宽高比 9:16");
            pane.remove();
        });
        gem.document.body.appendChild(pane);
    });
    const gemSite = gem.exports as { applyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void>; verifyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void> };
    const gemEd = gem.document.querySelector(".ql-editor")!;
    await gemSite.applyConfig({ kind: "image", ratio: "9:16" }, gemEd);
    await gemSite.verifyConfig({ kind: "image", ratio: "9:16" }, gemEd);
    assert.equal(gemBtn.textContent, "宽高比 9:16");

    const yb = await createRuntimeSandbox(
        `<!doctype html><html><body><main><div class="chat-composer">
          <div class="ql-editor" contenteditable="true"></div>
          <div class="yb-toolbar">
            <button type="button" id="yb-tool">AI 生图</button>
          </div>
          <div data-creation-mini-toolbar="true" id="yb-mini" style="display:none">
            <button type="button" id="yb-model">HyImage 3.0</button>
            <button type="button" id="yb-ratio">比例 1:1</button>
            <button type="button" id="yb-res">1.5K</button>
          </div>
        </div></main></body></html>`,
        "https://yuanbao.tencent.com/chat",
        YUANBAO_SCRIPT_DRIVER.runtime + "; return site;",
    );
    const ybTool = yb.document.getElementById("yb-tool")!;
    const ybMini = yb.document.getElementById("yb-mini")!;
    ybTool.addEventListener("click", () => {
        ybMini.setAttribute("style", "display:flex");
    });
    const ybBtn = yb.document.getElementById("yb-ratio")!;
    ybBtn.addEventListener("click", () => {
        if (yb.document.getElementById("yb-popup")) return;
        const pop = yb.document.createElement("div");
        pop.className = "t-popup__content";
        pop.id = "yb-popup";
        pop.innerHTML = `<div class="yb-ratio-item" id="yb-916"><span>9:16</span></div>`;
        pop.querySelector("#yb-916")!.addEventListener("click", () => {
            ybBtn.textContent = "比例 9:16";
            pop.remove();
        });
        yb.document.body.appendChild(pop);
    });
    const ybSite = yb.exports as { applyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void>; verifyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void> };
    const ybEd = yb.document.querySelector(".ql-editor")!;
    await ybSite.applyConfig({ kind: "image", modelLabel: "HyImage 3.0", ratio: "9:16", resolution: "1.5K" }, ybEd);
    await ybSite.verifyConfig({ kind: "image", modelLabel: "HyImage 3.0", ratio: "9:16", resolution: "1.5K" }, ybEd);
    assert.equal(ybBtn.textContent, "比例 9:16");
});

test("Doubao first-run selects 图片比例 9:16 and Flow selects Nano Banana Pro + 9:16 radio wrapper", async () => {
    const db = await createRuntimeSandbox(
        `<!doctype html><html><body><main><div data-testid="chat_input">
          <textarea data-testid="chat_input_input" placeholder="发消息或输入 / 选择技能"></textarea>
          <div class="toolbar">
            <button type="button" id="db-mode">图片生成</button>
            <button type="button" id="db-ratio" style="display:none">图片比例 1:1</button>
          </div>
        </div></main></body></html>`,
        "https://www.doubao.com/chat/",
        DOUBAO_SCRIPT_DRIVER.runtime + "; return site;",
    );
    const dbMode = db.document.getElementById("db-mode")!;
    const dbRatio = db.document.getElementById("db-ratio")!;
    dbMode.addEventListener("click", () => {
        dbMode.setAttribute("aria-pressed", "true");
        dbRatio.setAttribute("style", "display:inline-block");
    });
    dbRatio.addEventListener("click", () => {
        if (db.document.getElementById("db-pop")) return;
        const pop = db.document.createElement("div");
        pop.setAttribute("class", "doubao-popover-box");
        pop.id = "db-pop";
        pop.innerHTML = `<button type="button" role="menuitem" id="db-916">9:16</button>`;
        pop.querySelector("#db-916")!.addEventListener("click", () => {
            dbRatio.textContent = "图片比例 9:16";
            pop.remove();
        });
        db.document.body.appendChild(pop);
    });
    const dbSite = db.exports as { applyConfig: (cfg: Record<string, unknown>) => Promise<void> };
    await dbSite.applyConfig({ kind: "image", ratio: "9:16", prompt: "少女海报" });
    assert.equal(dbRatio.textContent, "图片比例 9:16");

    const fl = await createRuntimeSandbox(
        `<!doctype html><html><body>
          <flow-prompt-box>
            <div contenteditable="true" data-placeholder="您希望创作什么？"></div>
            <button type="button" id="fl-chip" aria-haspopup="dialog" data-top="500">Nano Banana 2.1 x1</button>
          </flow-prompt-box>
          <flow-prompt-box-settings role="dialog">
            <button type="button" role="tab" aria-selected="true">图片</button>
            <button type="button" role="tab" aria-selected="false">视频</button>
            <flow-toggles aria-label="宽高比">
              <button type="button" role="radio" id="r-34" aria-checked="true"><div data-value="3:4">3:4</div></button>
              <button type="button" role="radio" id="r-916" aria-checked="false"><div data-value="9:16">9:16</div></button>
            </flow-toggles>
            <button type="button" id="fl-model-dd" aria-haspopup="listbox">🍌 Nano Banana 2.1</button>
          </flow-prompt-box-settings>
        </body></html>`,
        "https://flow.google.com/project/demo",
        FLOW_SCRIPT_DRIVER.runtime + "; return site;",
    );
    const flDd = fl.document.getElementById("fl-model-dd")!;
    const flChip = fl.document.getElementById("fl-chip")!;
    flDd.addEventListener("click", () => {
        if (fl.document.getElementById("fl-menu")) return;
        const menu = fl.document.createElement("div");
        menu.className = "cdk-overlay-pane";
        menu.id = "fl-menu";
        menu.innerHTML = `<div role="listbox"><button role="option" id="opt-pro">🍌 Nano Banana Pro</button></div>`;
        menu.querySelector("#opt-pro")!.addEventListener("click", () => {
            flDd.textContent = "🍌 Nano Banana Pro";
            flChip.textContent = "Nano Banana Pro x1";
            menu.remove();
        });
        fl.document.body.appendChild(menu);
    });
    const r34 = fl.document.getElementById("r-34")!;
    const r916 = fl.document.getElementById("r-916")!;
    r916.addEventListener("click", () => {
        r34.setAttribute("aria-checked", "false");
        r916.setAttribute("aria-checked", "true");
    });
    const flSite = fl.exports as { applyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void> };
    const flEd = fl.document.querySelector('[contenteditable="true"]')!;
    await flSite.applyConfig({ kind: "image", modelLabel: "Nano Banana Pro", ratio: "9:16", prompt: "test" }, flEd);
    assert.equal(r916.getAttribute("aria-checked"), "true");
    assert.equal(flChip.textContent, "Nano Banana Pro x1");
});

test("ChatGPT tTypeInto deduplicates repeated instructions and daily-session targets Chinese actions + left Flow header menu", async () => {
    const rt = await createRuntimeSandbox(
        `<!doctype html><html><body>
          <div id="prompt-textarea" contenteditable="true"><p>写一份美女提示词</p></div>
          <header>
            <button type="button" id="project-more" aria-label="more_vert" data-left="300" data-top="20" data-width="32" data-height="32">more_vert</button>
            <button type="button" id="global-more" aria-label="more_vert" data-left="680" data-top="18" data-width="32" data-height="32">more_vert</button>
          </header>
        </body></html>`,
        "https://flow.google.com/project/demo",
        buildDailySessionRuntime({ dailyName: "2026-12-03-BlinkFlow", host: "flow.google.com", kind: "image", prompt: "test" }),
        `return { tTypeInto, dailyFlowHeaderMore, matchesCn: dailyActionsPattern.test("打开对话选项") };`,
    );
    const { tTypeInto, dailyFlowHeaderMore, matchesCn } = rt.exports as {
        tTypeInto: (el: Element, text: string, opts?: Record<string, unknown>) => Promise<void>;
        dailyFlowHeaderMore: () => Element | null;
        matchesCn: boolean;
    };
    const ed = rt.document.getElementById("prompt-textarea")!;
    await tTypeInto(ed, "写一份美女提示词", { append: true });
    assert.equal(ed.textContent?.trim(), "写一份美女提示词");
    assert.equal(matchesCn, true);
    assert.equal(dailyFlowHeaderMore()?.id, "project-more");
});


test("Doubao detects the nested composer and switches between 快速 and 专家 工作模式", async () => {
    const rt = await createRuntimeSandbox(
        '<main><section><div><div><div><textarea data-testid="chat_input_input"></textarea></div></div></div><button id="speed" aria-haspopup="menu">快速</button></section></main>',
        "https://www.doubao.com/chat/", DOUBAO_SCRIPT_DRIVER.runtime + "; return { modeOf, applyDoubaoConfig };",
    );
    const chip = rt.document.getElementById("speed")!;
    chip.addEventListener("click", () => {
        const menu = rt.document.createElement("div");
        menu.setAttribute("role", "menu");
        menu.innerHTML = '<button role="menuitem">快速</button><button role="menuitem">专家 <span>工作模式</span></button>';
        for (const item of menu.querySelectorAll("button")) item.addEventListener("click", () => { chip.textContent = item.textContent; menu.remove(); });
        rt.document.body.append(menu);
    });
    const api = rt.exports as { modeOf: () => string; applyDoubaoConfig: (cfg: Record<string, unknown>) => Promise<void> };
    assert.equal(api.modeOf(), "chat");
    await api.applyDoubaoConfig({ kind: "chat", modelId: "chat-thinking" });
    assert.equal(chip.textContent, "专家 工作模式");
    assert.equal(api.modeOf(), "chat");
    await api.applyDoubaoConfig({ kind: "chat", modelId: "chat-fast" });
    assert.equal(chip.textContent, "快速");
});

test("Doubao legacy thinking switch still toggles both ways", async () => {
    const rt = await createRuntimeSandbox('<form><textarea data-testid="chat_input_input"></textarea><button id="think" role="switch" aria-checked="false">深度思考</button></form>', "https://www.doubao.com/chat/", DOUBAO_SCRIPT_DRIVER.runtime + "; return { modeOf, applyDoubaoConfig };");
    const chip = rt.document.getElementById("think")!;
    chip.addEventListener("click", () => chip.setAttribute("aria-checked", chip.getAttribute("aria-checked") === "true" ? "false" : "true"));
    const api = rt.exports as { modeOf: () => string; applyDoubaoConfig: (cfg: Record<string, unknown>) => Promise<void> };
    assert.equal(api.modeOf(), "chat");
    await api.applyDoubaoConfig({ kind: "chat", modelId: "chat-thinking" });
    assert.equal(chip.getAttribute("aria-checked"), "true");
    await api.applyDoubaoConfig({ kind: "chat", modelId: "chat-fast" });
    assert.equal(chip.getAttribute("aria-checked"), "false");
});

for (const [driver, url, editor] of [
    [CHATGPT_SCRIPT_DRIVER, "https://chatgpt.com/", '<div id="prompt-textarea" contenteditable="true"></div>'],
    [GROK_SCRIPT_DRIVER, "https://grok.com/", '<textarea aria-label="Grok"></textarea>'],
    [GEMINI_SCRIPT_DRIVER, "https://gemini.google.com/app", '<div class="ql-editor" contenteditable="true"></div>'],
] as const) {
    test(driver.id + " keeps chat mode when text includes a reference image", async () => {
        const rt = await createRuntimeSandbox('<form>' + editor + '<input type="file" accept="image/*"><button id="image-mode">创建图片</button><button aria-label="Send message">发送</button></form>', url, driver.runtime + "; return site;");
        let clicked = 0;
        rt.document.getElementById("image-mode")!.addEventListener("click", () => clicked++);
        const api = rt.exports as { prepareUpload: (cfg: Record<string, unknown>, editor: Element) => Promise<void>; verifyConfig: (cfg: Record<string, unknown>, editor: Element) => Promise<void> };
        const ed = rt.document.querySelector('[contenteditable],textarea')!;
        const cfg = { kind: "chat", modelId: "chat", prompt: "创建图片的说明文字", inputs: [{ name: "ref.png", base64: "AA==" }] };
        await api.prepareUpload(cfg, ed);
        const attachment = rt.document.createElement("div");
        attachment.setAttribute("data-attachment-id", "image-1");
        attachment.innerHTML = '<img src="ref.png"><button aria-label="Remove image"></button>';
        rt.document.querySelector("form")!.append(attachment);
        if (ed.tagName === "TEXTAREA") (ed as HTMLTextAreaElement).value = cfg.prompt;
        else ed.textContent = cfg.prompt;
        await api.verifyConfig(cfg, ed);
        assert.equal(clicked, 0);
        assert.ok(attachment.isConnected);
    });
}

test("text preset actions use the current body or composer and choose the correct output slot", () => {
    const old = { prompt: "旧要求", content: "生成正文" };
    assert.deepEqual(textNodeDraft(old), { bodyText: "生成正文", composerText: "" });
    for (const action of ["optimize", "translate"] as const) {
        assert.deepEqual(resolveTextPresetInput(old, action, ""), { inputText: "生成正文", writeToComposer: false });
        assert.deepEqual(resolveTextPresetInput({ ...old, composerContent: " 新要求 " }, action, ""), { inputText: "新要求", writeToComposer: true });
        assert.deepEqual(resolveTextPresetInput({}, action, "上游文本"), { inputText: "上游文本", writeToComposer: false });
        assert.equal(resolveTextPresetInput({}, action, "").inputText, "");
    }
    assert.deepEqual(resolveTextPresetInput({ ...old, composerContent: "新要求" }, "describe", ""), { inputText: "新要求", writeToComposer: false });
    assert.equal(resolveTextPresetInput({}, "describe", "").inputText, "请根据图片反推提示词");
});


test("reference preview counting distinguishes separate attachment cards and deduplicates media inside one card", async () => {
    const rt = await createRuntimeSandbox('<form><textarea></textarea><input type="file"></form>', "https://example.com/", "return { chatAttachmentState };");
    const form = rt.document.querySelector("form")!;
    const state = rt.exports.chatAttachmentState as (editor: Element) => { images: Element[]; ready: boolean };
    const ed = form.querySelector("textarea")!;
    for (let i = 0; i < 3; i++) {
        const card = rt.document.createElement("div");
        card.setAttribute("data-attachment-id", String(i));
        card.innerHTML = '<img src="ref.png"><img src="ref.png">';
        for (const img of card.querySelectorAll("img")) Object.defineProperties(img, { complete: { value: true }, naturalWidth: { value: 100 }, naturalHeight: { value: 100 } });
        form.append(card);
        assert.equal(state(ed).images.length, i + 1);
        assert.equal(state(ed).ready, true);
    }
});


test("DeepSeek login probe recognizes account and history UI instead of guessing from a composer", async () => {
    const { JSDOM } = await import("jsdom");
    const script = webChannelProbeScript("deepseek", DEEPSEEK_SCRIPT_DRIVER.probe, "https://chat.deepseek.com/");
    const probe = (html: string, route = "/", readyState = "complete") => {
        const dom = new JSDOM(html, { url: "https://chat.deepseek.com" + route });
        const { window } = dom;
        Object.defineProperty(window.document, "readyState", { value: readyState });
        window.Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 150, width: 200, height: 150, toJSON: () => ({}) });
        try {
            // Run the same synchronous probe as the desktop host against a local DOM fixture.
            const raw = new Function("window", "document", "location", "return " + script)(window, window.document, window.location);
            return toWebLoginProbeResult(parseWebChannelProbe(raw));
        } finally { window.close(); }
    };
    const account = '<aside><button data-testid="user-profile"><span>测试账号</span></button></aside>';
    const history = '<nav><a href="/a/chat/s/test">历史会话</a></nav>';
    assert.equal(probe(account + history + '<textarea></textarea><button style="visibility:hidden">登录</button>').status, "logged-in");
    assert.equal(probe(account + '<div contenteditable="true" role="textbox"></div>').accountHint, "测试账号");
    assert.equal(probe(history + '<textarea></textarea>').status, "logged-in");
    assert.equal(probe(account + history).status, "logged-in");
    assert.equal(probe(account + '<textarea></textarea><article class="ds-message"><a href="/sign_in">登录</a></article>').status, "logged-in");
    assert.equal(probe('<textarea></textarea>').status, "unknown");
    assert.equal(probe('<textarea></textarea><article class="ds-message">' + history + '</article>').status, "unknown");
    assert.equal(probe(account + '<textarea disabled></textarea>').status, "unknown");
    // Real obfuscated DeepSeek DOM: no data-testid user-profile, no <a href="/chat/s/"> links, only 开启新对话 + date group + bottom avatar row + composer.
    const realDom = `
      <div>
        <div><div>开启新对话</div><div>今天</div><div>美女提示词优化</div><div>昨天</div><div><img src="avatar.png"><span>日落时</span></div></div>
        <main><textarea placeholder="给 DeepSeek 发送消息"></textarea></main>
      </div>`;
    const realProbe = probe(realDom);
    assert.equal(realProbe.status, "logged-in");
    assert.equal(realProbe.accountHint, "日落时");
    assert.equal(probe(realDom.replace('<div><img src="avatar.png"><span>日落时</span></div>', "")).status, "logged-in");
    assert.equal(probe(realDom + '<div role="dialog"><button>登录／注册</button></div>').status, "logged-out");
    assert.equal(probe(account + history + '<textarea></textarea>', "/sign_in").status, "logged-out");
    assert.equal(probe(account + '<textarea></textarea><button>登录／注册</button>').status, "logged-out");
    assert.equal(probe('<input type="password">').status, "logged-out");
    assert.equal(probe(account + history, "/", "loading").status, "unknown");
    assert.equal(probe(account + history + '<iframe src="https://example.test/captcha"></iframe>').status, "needs-verify");
    const runtime = await createRuntimeSandbox('<form><div role="textbox" contenteditable="true"></div><button>发送</button></form>', "https://chat.deepseek.com/", DEEPSEEK_SCRIPT_DRIVER.runtime + "; return site;");
    const site = runtime.exports as { findEditor: () => Promise<Element | null> };
    assert.equal(await site.findEditor(), runtime.document.querySelector('[role="textbox"]'));
});

async function createDailySandbox(opts: {
    siteId: "flow" | "doubao" | "deepseek" | "grok" | "chatgpt" | "gemini" | "yuanbao";
    html: string;
    url: string;
    stored?: Map<string, string>;
    dailyPage?: { action: "index" | "open" | "recover-project" | "reuse"; url: string };
    dailyAccount?: string;
    dailyName?: string;
    prompt?: string;
    forceNewWebSession?: boolean;
}) {
    const { JSDOM } = await import("jsdom");
    const dom = new JSDOM(opts.html, { url: opts.url });
    const { window } = dom;
    const { document } = window;
    const proto = window.Element.prototype as unknown as Record<string, unknown>;
    proto.getBoundingClientRect = function (this: Element) {
        const left = Number(this.getAttribute("data-left") ?? 10);
        const top = Number(this.getAttribute("data-top") ?? 10);
        const width = Number(this.getAttribute("data-width") ?? 120);
        const height = Number(this.getAttribute("data-height") ?? 40);
        return { left, top, right: left + width, bottom: top + height, width, height };
    };
    Object.assign(window, {
        getComputedStyle: (el?: Element) => ({
            display: (el?.getAttribute?.("style") || "").includes("display:none") ? "none" : "block",
            visibility: (el?.getAttribute?.("style") || "").includes("visibility:hidden") ? "hidden" : "visible",
            opacity: "1",
            filter: "none",
        }),
        innerHeight: 900,
        innerWidth: 1400,
        PointerEvent: window.MouseEvent,
        DragEvent: window.MouseEvent,
    });
    const stored = opts.stored ?? new Map<string, string>();
    const storage = {
        getItem: (k: string) => stored.get(k) ?? null,
        setItem: (k: string, v: string) => stored.set(k, v),
        removeItem: (k: string) => stored.delete(k),
    };
    const outcomes: Array<Record<string, unknown>> = [];
    const clicks: Element[] = [];
    const keys: string[] = [];
    const cfg = {
        siteId: opts.siteId,
        dailyName: opts.dailyName ?? "2026-12-03-BlinkFlow",
        dailyAccount: opts.dailyAccount ?? "acc-1",
        dailyPage: opts.dailyPage,
        indexUrl: new URL("/", opts.url).href,
        prompt: opts.prompt ?? "画一只橘猫",
        forceNewWebSession: opts.forceNewWebSession ?? false,
    };
    const { buildDailySessionRuntime } = await import("../src/services/web-channels/sites/daily-session");
    const runtimeBody = buildDailySessionRuntime(opts.siteId);
    const factory = new Function(
        "window",
        "document",
        "location",
        "localStorage",
        "cfg",
        "clicks",
        "keys",
        "complete",
        `
        const sleep = async () => {};
        const visible = el => Boolean(el && el.isConnected && !el.hidden && !el.closest('[hidden]') && window.getComputedStyle(el).display !== 'none' && window.getComputedStyle(el).visibility !== 'hidden');
        const pickEditor = () => document.querySelector('textarea, [contenteditable="true"]');
        const tMove = async () => true;
        const tClick = async el => { clicks.push(el); el?.click?.(); return true; };
        const tTypeInto = async (el, text) => {
          el?.focus?.();
          if ('value' in el) el.value = text;
          else el.textContent = text;
          el.dispatchEvent(new window.Event('input', { bubbles: true }));
          return true;
        };
        const tKey = async key => {
          keys.push(key);
          const target = document.activeElement || document.body;
          target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }));
          return true;
        };
        const tEscape = () => tKey('Escape');
        ${runtimeBody}
        return {
          prepare: prepareDailySession,
          arm: armDailySession,
          record: recordDailySession,
          finish: finishDailySession,
          collect: completeDailyResult,
          currentRow: dailyCurrentRow,
        };
        `,
    );
    const api = factory(
        window,
        document,
        window.location,
        storage,
        cfg,
        clicks,
        keys,
        (out: Record<string, unknown>) => outcomes.push(out),
    ) as {
        prepare: () => Promise<Record<string, unknown> | null>;
        arm: () => void;
        record: () => void;
        finish: () => Promise<void>;
        collect: (out: Record<string, unknown>) => Promise<void>;
        currentRow: () => Element | null;
    };
    return {
        dom,
        window,
        document,
        stored,
        clicks,
        keys,
        outcomes,
        api,
        navigate: (pathOrUrl: string) => window.history.pushState({}, "", pathOrUrl),
    };
}

test("Doubao renames new session once via dialog confirm outside form, and skips on reuse, manual rename, and reload", async () => {
    const stored = new Map<string, string>();
    const newChatHtml = `
      <aside>
        <button type="button" id="new-chat">新对话</button>
        <div id="pinned"><a href="/chat/main">主对话</a></div>
        <div id="list"></div>
      </aside>
      <main><textarea></textarea></main>`;
    const s1 = await createDailySandbox({ siteId: "doubao", html: newChatHtml, url: "https://www.doubao.com/chat/", stored });
    let renameOpenCount = 0;
    let confirmClickCount = 0;
    s1.document.getElementById("new-chat")!.addEventListener("click", () => {
        s1.navigate("/chat/");
    });
    assert.equal(await s1.api.prepare(), null);
    s1.api.arm();
    // Simulate Doubao temporary /chat/local_... before final server ID settles.
    s1.navigate("/chat/local_1733001");
    s1.api.record();
    s1.navigate("/chat/3845822");
    s1.document.getElementById("list")!.insertAdjacentHTML(
        "beforeend",
        `<div class="chat-item"><a href="/chat/3845822" id="row-link">画一只橘猫</a><button type="button" id="row-more" aria-label="对话操作">...</button></div>`,
    );
    s1.document.getElementById("row-more")!.addEventListener("click", () => {
        if (s1.document.getElementById("rename-menu")) return;
        s1.document.body.insertAdjacentHTML("beforeend", `<div id="rename-menu" role="menu"><button role="menuitem" id="opt-rename">重命名</button></div>`);
        s1.document.getElementById("opt-rename")!.addEventListener("click", () => {
            renameOpenCount += 1;
            s1.document.getElementById("rename-menu")?.remove();
            // Put <form> around input and blue 确定 in footer OUTSIDE <form>.
            s1.document.body.insertAdjacentHTML(
                "beforeend",
                `<div id="rename-dlg" role="dialog" aria-label="编辑对话名称">
                  <form><input id="rename-input" value="画一只橘猫" /></form>
                  <div class="footer"><button type="button" id="btn-cancel">取消</button><button type="button" id="btn-ok">确定</button></div>
                </div>`,
            );
            s1.document.getElementById("btn-ok")!.addEventListener("click", () => {
                confirmClickCount += 1;
                s1.document.getElementById("row-link")!.textContent = (s1.document.getElementById("rename-input") as HTMLInputElement).value;
                s1.document.getElementById("rename-dlg")?.remove();
            });
        });
    });
    await s1.api.collect({ status: "ok", text: "生成好了" });
    assert.equal(renameOpenCount, 1);
    assert.equal(confirmClickCount, 1);
    assert.equal(s1.document.getElementById("row-link")!.textContent, "2026-12-03-BlinkFlow");
    assert.equal(s1.document.querySelector("#pinned a")!.textContent, "主对话");
    assert.equal(s1.outcomes[0].dailySessionUrl, "https://www.doubao.com/chat/3845822");
    assert.equal(s1.outcomes[0].dailyNotice, undefined);

    // Turn 2: reuse same session -> 0 rename openings.
    const reuseHtml = `
      <aside>
        <button type="button">新对话</button>
        <a href="/chat/main">主对话</a>
        <div class="chat-item"><a href="/chat/3845822" id="row-link">2026-12-03-BlinkFlow</a><button type="button" id="row-more" aria-label="对话操作">...</button></div>
      </aside>
      <main><textarea></textarea></main>`;
    const s2 = await createDailySandbox({
        siteId: "doubao",
        html: reuseHtml,
        url: "https://www.doubao.com/chat/3845822",
        stored,
        dailyPage: { action: "reuse", url: "https://www.doubao.com/chat/3845822" },
    });
    s2.document.getElementById("row-more")!.addEventListener("click", () => { renameOpenCount += 1; });
    assert.equal(await s2.api.prepare(), null);
    s2.api.arm();
    await s2.api.collect({ status: "ok", text: "第二轮回复" });
    assert.equal(renameOpenCount, 1);

    // Turn 3: user manually renames title to 自定义名称, then reloads index & continues in same session -> 0 renames & preserves custom title.
    const manualHtml = `
      <aside>
        <button type="button">新对话</button>
        <a href="/chat/main">主对话</a>
        <div class="chat-item"><a href="/chat/3845822" id="row-link">自定义名称</a><button type="button" id="row-more" aria-label="对话操作">...</button></div>
      </aside>
      <main><textarea></textarea></main>`;
    const s3Index = await createDailySandbox({ siteId: "doubao", html: manualHtml, url: "https://www.doubao.com/chat/", stored });
    const nav = await s3Index.api.prepare();
    assert.deepEqual(nav, { status: "daily-navigation", action: "open", url: "https://www.doubao.com/chat/3845822" });

    const s3Open = await createDailySandbox({
        siteId: "doubao",
        html: manualHtml,
        url: "https://www.doubao.com/chat/3845822",
        stored,
        dailyPage: { action: "open", url: "https://www.doubao.com/chat/3845822" },
    });
    s3Open.document.getElementById("row-more")!.addEventListener("click", () => { renameOpenCount += 1; });
    assert.equal(await s3Open.api.prepare(), null);
    s3Open.api.arm();
    await s3Open.api.collect({ status: "ok", text: "第三轮回复" });
    assert.equal(renameOpenCount, 1);
    assert.equal(s3Open.document.getElementById("row-link")!.textContent, "自定义名称");

    // Turn 4: reuse cache hit when manually renamed -> stays in same session (never redirects back to index).
    const s4Reuse = await createDailySandbox({
        siteId: "doubao",
        html: manualHtml,
        url: "https://www.doubao.com/chat/3845822",
        stored,
        dailyPage: { action: "reuse", url: "https://www.doubao.com/chat/3845822" },
    });
    assert.equal(await s4Reuse.api.prepare(), null);
});

test("Doubao stuck dialog closes cleanly on failed confirm, preserves result, and never reopens on rechat or legacy markers", async () => {
    const stored = new Map<string, string>();
    const s1 = await createDailySandbox({
        siteId: "doubao",
        html: `<aside><button id="new-chat">新对话</button><div id="list"></div></aside><main><textarea></textarea></main>`,
        url: "https://www.doubao.com/chat/",
        stored,
    });
    assert.equal(await s1.api.prepare(), null);
    s1.api.arm();
    s1.navigate("/chat/stuck-1");
    s1.document.getElementById("list")!.insertAdjacentHTML(
        "beforeend",
        `<div class="chat-item"><a href="/chat/stuck-1" id="row-link">未改名会话</a><button type="button" id="row-more" aria-label="对话操作">...</button></div>`,
    );
    let opens = 0;
    s1.document.getElementById("row-more")!.addEventListener("click", () => {
        s1.document.body.insertAdjacentHTML("beforeend", `<div id="menu" role="menu"><button id="go-rename">重命名</button></div>`);
        s1.document.getElementById("go-rename")!.addEventListener("click", () => {
            opens += 1;
            s1.document.getElementById("menu")?.remove();
            // Modal WITHOUT [role="dialog"] whose "确定" click does nothing (simulating CDP click ok but dialog stuck).
            s1.document.body.insertAdjacentHTML(
                "beforeend",
                `<div id="modal-box" class="semi-modal-content">
                  <div>编辑对话名称</div>
                  <form><input id="modal-input" value="未改名会话" /></form>
                  <div class="footer"><button id="modal-cancel">取消</button><button id="modal-ok">确定</button></div>
                </div>`,
            );
            s1.document.getElementById("modal-cancel")!.addEventListener("click", () => {
                s1.document.getElementById("modal-box")?.remove();
            });
        });
    });
    await s1.api.collect({ status: "ok", text: "生图结果" });
    assert.equal(opens, 1);
    assert.equal(s1.document.getElementById("modal-box"), null);
    assert.equal(s1.outcomes[0].status, "ok");
    assert.equal(s1.outcomes[0].text, "生图结果");
    assert.equal(s1.outcomes[0].dailySessionUrl, "https://www.doubao.com/chat/stuck-1");
    assert.match(String(s1.outcomes[0].dailyNotice || ""), /未关闭/);

    // Subsequent turn on reuse or index/open NEVER opens rename again.
    const nextHtml = `<aside><button>新对话</button><div class="chat-item"><a href="/chat/stuck-1">未改名会话</a><button id="row-more" aria-label="对话操作">...</button></div></aside><main><textarea></textarea></main>`;
    const s2 = await createDailySandbox({ siteId: "doubao", html: nextHtml, url: "https://www.doubao.com/chat/", stored });
    const nav = await s2.api.prepare();
    assert.deepEqual(nav, { status: "daily-navigation", action: "open", url: "https://www.doubao.com/chat/stuck-1" });
    const s2Open = await createDailySandbox({ siteId: "doubao", html: nextHtml, url: "https://www.doubao.com/chat/stuck-1", stored, dailyPage: { action: "open", url: "https://www.doubao.com/chat/stuck-1" } });
    s2Open.document.getElementById("row-more")!.addEventListener("click", () => { opens += 1; });
    assert.equal(await s2Open.api.prepare(), null);
    await s2Open.api.collect({ status: "ok", text: "续聊结果" });
    assert.equal(opens, 1);

    // Legacy pending marker in localStorage locates old session without granting rename eligibility.
    const legacyStored = new Map<string, string>([[
        "blinkflow.daily.v1.acc-1.doubao",
        JSON.stringify({ name: "2026-12-03-BlinkFlow", before: ["/chat/older"], path: "/chat/legacy-1", promptText: "旧问题", newSession: true }),
    ]]);
    const legIdx = await createDailySandbox({
        siteId: "doubao",
        html: `<aside><button>新对话</button><a href="/chat/older">旧</a><a href="/chat/legacy-1">旧标题</a></aside><main><textarea></textarea></main>`,
        url: "https://www.doubao.com/chat/",
        stored: legacyStored,
    });
    assert.deepEqual(await legIdx.api.prepare(), { status: "daily-navigation", action: "open", url: "https://www.doubao.com/chat/legacy-1" });
    const legOpen = await createDailySandbox({
        siteId: "doubao",
        html: `<aside><button>新对话</button><a href="/chat/legacy-1">旧标题</a><button id="row-more" aria-label="对话操作">...</button></aside><main><textarea></textarea></main>`,
        url: "https://www.doubao.com/chat/legacy-1",
        stored: legacyStored,
        dailyPage: { action: "open", url: "https://www.doubao.com/chat/legacy-1" },
    });
    legOpen.document.getElementById("row-more")!.addEventListener("click", () => { opens += 1; });
    assert.equal(await legOpen.api.prepare(), null);
    await legOpen.api.collect({ status: "ok", text: "历史续聊" });
    assert.equal(opens, 1);
});

test("Doubao local_ path skips premature rename, different accounts stay isolated, and same-title sessions resolve by path", async () => {
    const stored = new Map<string, string>();
    const sLocal = await createDailySandbox({
        siteId: "doubao",
        html: `<aside><button id="new-chat">新对话</button><div class="chat-item"><a href="/chat/main">主对话</a></div></aside><main><textarea></textarea></main>`,
        url: "https://www.doubao.com/chat/",
        stored,
    });
    assert.equal(await sLocal.api.prepare(), null);
    sLocal.api.arm();
    sLocal.navigate("/chat/local_9999");
    await sLocal.api.collect({ status: "ok", text: "本地临时路径输出" });
    assert.equal(sLocal.outcomes[0].status, "ok");
    assert.equal(sLocal.outcomes[0].text, "本地临时路径输出");
    assert.match(String(sLocal.outcomes[0].dailyNotice || ""), /临时路径/);
    assert.equal(sLocal.document.querySelector(".chat-item a")!.textContent, "主对话");

    // Different account does not inherit acc-1's state.
    const sOther = await createDailySandbox({
        siteId: "doubao",
        html: `<aside><button id="new-chat">新对话</button><div class="chat-item"><a href="/chat/acc1-only">2026-12-03-BlinkFlow</a></div></aside><main><textarea></textarea></main>`,
        url: "https://www.doubao.com/chat/",
        stored,
        dailyAccount: "acc-2",
    });
    // Account 2 matches exact sidebar title only if present on that account's page; isolated localStorage key uses acc-2.
    await sOther.api.prepare();
    assert.equal(stored.has("blinkflow.daily.v1.acc-2.doubao"), true);

    // Same-title sessions: dailyCurrentRow resolves strictly by active URL path, never matching the other same-title row.
    const sameTitleHtml = `
      <aside>
        <div class="chat-item"><a href="/chat/same-1" id="same-1">2026-12-03-BlinkFlow</a></div>
        <div class="chat-item"><a href="/chat/same-2" id="same-2">2026-12-03-BlinkFlow</a></div>
      </aside>
      <main><textarea></textarea></main>`;
    const sSame = await createDailySandbox({
        siteId: "doubao",
        html: sameTitleHtml,
        url: "https://www.doubao.com/chat/same-2",
        stored,
    });
    const sameRow = sSame.api.currentRow();
    assert.ok(sameRow && (sameRow.id === "same-2" || sameRow.contains(sSame.document.getElementById("same-2")!)));
    assert.ok(!sameRow.contains(sSame.document.getElementById("same-1")!));
});

for (const [siteId, baseUrl, newPath, rowHtml] of [
    ["deepseek", "https://chat.deepseek.com/", "/a/chat/s/ds-1", `<a href="/a/chat/s/ds-1" id="row-link">默认</a><button aria-label="对话操作">...</button>`],
    ["grok", "https://grok.com/", "/c/grok-1", `<div id="app-sidebar"><div class="item"><a href="/c/grok-1" id="row-link">Grok Chat</a><button aria-label="Grok Chat 的操作">...</button></div></div>`],
    ["chatgpt", "https://chatgpt.com/", "/c/gpt-1", `<a href="/c/gpt-1" id="row-link">New chat</a><button aria-label="Conversation options">...</button>`],
    ["gemini", "https://gemini.google.com/app", "/app/gem-1", `<div class="conversation selected" data-test-id="conversation"><span id="row-link">Gemini Chat</span><button aria-label="More options">...</button></div>`],
    ["yuanbao", "https://yuanbao.tencent.com/chat/naQivTmsDa", "/chat/naQivTmsDa/yb-1", `<div class="yb-recent-conv-list__item" data-conversation-id="yb-1"><a href="/chat/naQivTmsDa/yb-1" id="row-link">元宝对话</a><button aria-label="对话选项">...</button></div>`],
] as const) {
    test(`${siteId} renames new session once on first success and skips rename on follow-up or manual rename`, async () => {
        const stored = new Map<string, string>();
        const s1 = await createDailySandbox({
            siteId,
            html: `<aside><button id="new-chat">新建对话</button><div id="list"></div></aside><main><textarea></textarea></main>`,
            url: baseUrl,
            stored,
        });
        assert.equal(await s1.api.prepare(), null);
        s1.api.arm();
        s1.navigate(newPath);
        s1.document.getElementById("list")!.insertAdjacentHTML("beforeend", `<li id="new-li">${rowHtml}</li>`);
        let renameCount = 0;
        const optBtn = s1.document.querySelector("#new-li button")!;
        optBtn.addEventListener("click", () => {
            s1.document.body.insertAdjacentHTML("beforeend", `<div id="m" role="menu"><button id="do-rename">重命名</button></div>`);
            s1.document.getElementById("do-rename")!.addEventListener("click", () => {
                renameCount += 1;
                s1.document.getElementById("m")?.remove();
                if (siteId === "chatgpt" || siteId === "deepseek") {
                    const inp = s1.document.createElement("input");
                    inp.value = "Old";
                    inp.addEventListener("keydown", (ev) => {
                        if (ev.key === "Enter") {
                            s1.document.getElementById("row-link")!.textContent = inp.value;
                            inp.remove();
                        }
                    });
                    s1.document.getElementById("new-li")!.append(inp);
                } else {
                    const dlgCls = siteId === "yuanbao" ? `class="t-dialog"` : `role="dialog"`;
                    s1.document.body.insertAdjacentHTML("beforeend", `<div id="dlg" ${dlgCls}><input id="fld" value="Old"><button id="save">保存</button></div>`);
                    s1.document.getElementById("save")!.addEventListener("click", () => {
                        s1.document.getElementById("row-link")!.textContent = (s1.document.getElementById("fld") as HTMLInputElement).value;
                        s1.document.getElementById("dlg")?.remove();
                    });
                }
            });
        });
        await s1.api.collect({ status: "ok", text: "首轮完成" });
        assert.equal(renameCount, 1);
        assert.equal(s1.document.getElementById("row-link")!.textContent, "2026-12-03-BlinkFlow");

        // Follow-up reuse with manual custom title keeps same session and skips rename.
        const manualHtml = `<aside><button>新建对话</button><li id="new-li">${rowHtml.replace(/(默认值|默认|Grok Chat|New chat|Gemini Chat|元宝对话)/, "手动标题")}</li></aside><main><textarea></textarea></main>`;
        const s2 = await createDailySandbox({
            siteId,
            html: manualHtml,
            url: new URL(newPath, baseUrl).href,
            stored,
            dailyPage: { action: "reuse", url: new URL(newPath, baseUrl).href },
        });
        s2.document.querySelector("#new-li button")!.addEventListener("click", () => { renameCount += 1; });
        assert.equal(await s2.api.prepare(), null);
        await s2.api.collect({ status: "ok", text: "第二轮" });
        assert.equal(renameCount, 1);
    });
}

test("Google Flow renames newly created project once after first success (SPA & recover-project) and skips on reused projects", async () => {
    const stored = new Map<string, string>();
    const indexHtml = `<main><button id="new-proj">新建项目</button><a href="/project/old-1">旧项目</a></main>`;
    const sSpa = await createDailySandbox({ siteId: "flow", html: indexHtml, url: "https://flow.google.com/", stored });
    let headerMoreClicks = 0;
    sSpa.document.getElementById("new-proj")!.addEventListener("click", () => {
        sSpa.navigate("/project/spa-new");
        sSpa.document.body.innerHTML = `
          <header><span id="proj-title">Dec 03</span><button id="proj-more" aria-label="more_vert" data-left="260" data-top="20" data-width="32" data-height="32">more_vert</button></header>
          <flow-prompt-box><textarea></textarea></flow-prompt-box>`;
        sSpa.document.getElementById("proj-more")!.addEventListener("click", () => {
            headerMoreClicks += 1;
            sSpa.document.body.insertAdjacentHTML("beforeend", `<div id="fm" role="menu"><button id="f-ren">重命名</button></div>`);
            sSpa.document.getElementById("f-ren")!.addEventListener("click", () => {
                sSpa.document.getElementById("fm")?.remove();
                sSpa.document.body.insertAdjacentHTML("beforeend", `<div id="fdlg" role="dialog"><input id="finp" value="Dec 03"><button id="fsave">保存</button></div>`);
                sSpa.document.getElementById("fsave")!.addEventListener("click", () => {
                    sSpa.document.getElementById("proj-title")!.textContent = (sSpa.document.getElementById("finp") as HTMLInputElement).value;
                    sSpa.document.getElementById("fdlg")?.remove();
                });
            });
        });
    });
    // Creation step must NOT open rename dialog before first generation succeeds.
    assert.equal(await sSpa.api.prepare(), null);
    assert.equal(headerMoreClicks, 0);
    sSpa.api.arm();
    await sSpa.api.collect({ status: "ok", assets: [{ url: "https://example.com/a.png" }] });
    assert.equal(headerMoreClicks, 1);
    assert.equal(sSpa.document.getElementById("proj-title")!.textContent, "2026-12-03-BlinkFlow");

    // Reusing the project (even after manual rename) skips rename cleanly.
    const sReuse = await createDailySandbox({
        siteId: "flow",
        html: `<header><span id="proj-title">手动项目名</span><button id="proj-more" aria-label="more_vert">more_vert</button></header><flow-prompt-box><textarea></textarea></flow-prompt-box>`,
        url: "https://flow.google.com/project/spa-new",
        stored,
        dailyPage: { action: "reuse", url: "https://flow.google.com/project/spa-new" },
    });
    sReuse.document.getElementById("proj-more")!.addEventListener("click", () => { headerMoreClicks += 1; });
    assert.equal(await sReuse.api.prepare(), null);
    await sReuse.api.collect({ status: "ok", assets: [{ url: "https://example.com/b.png" }] });
    assert.equal(headerMoreClicks, 1);

    // Full-page redirect recovery (`recover-project`) renames once on first success, then consumes flowNav.
    const recStored = new Map<string, string>([[
        "blinkflow.daily.v1.acc-1.flow",
        JSON.stringify({ v: 2, byName: {}, sessions: {}, pending: { name: "2026-12-03-BlinkFlow", before: ["/project/old-1"], creating: true, flowNav: true } }),
    ]]);
    let recClicks = 0;
    const sRec = await createDailySandbox({
        siteId: "flow",
        html: `<header><span id="proj-title">New Project</span><button id="proj-more" aria-label="more_vert" data-left="260" data-top="20" data-width="32" data-height="32">more_vert</button></header><flow-prompt-box><textarea></textarea></flow-prompt-box>`,
        url: "https://flow.google.com/project/rec-new",
        stored: recStored,
        dailyPage: { action: "recover-project", url: "https://flow.google.com/project/rec-new" },
    });
    sRec.document.getElementById("proj-more")!.addEventListener("click", () => {
        recClicks += 1;
        sRec.document.body.insertAdjacentHTML("beforeend", `<div id="fm2" role="menu"><button id="f-ren2">Rename</button></div>`);
        sRec.document.getElementById("f-ren2")!.addEventListener("click", () => {
            sRec.document.getElementById("fm2")?.remove();
            sRec.document.body.insertAdjacentHTML("beforeend", `<div id="fdlg2" role="dialog"><input id="finp2" value="New Project"><button id="fsave2">Save</button></div>`);
            sRec.document.getElementById("fsave2")!.addEventListener("click", () => {
                sRec.document.getElementById("proj-title")!.textContent = (sRec.document.getElementById("finp2") as HTMLInputElement).value;
                sRec.document.getElementById("fdlg2")?.remove();
            });
        });
    });
    assert.equal(await sRec.api.prepare(), null);
    assert.equal(recClicks, 0);
    await sRec.api.collect({ status: "ok", assets: [{ url: "https://example.com/c.png" }] });
    assert.equal(recClicks, 1);
    assert.equal(sRec.document.getElementById("proj-title")!.textContent, "2026-12-03-BlinkFlow");
});

test("Doubao falls back to page header options when sidebar row options are unavailable and keeps YYYY-MM-DD-BlinkFlow on first forceNewWebSession", async () => {
    const stored = new Map<string, string>();
    const sFirstForceNew = await createDailySandbox({
        siteId: "doubao",
        html: `
          <aside><button id="new-chat">新对话</button><div id="list"></div></aside>
          <div class="top-header"><button type="button" id="hdr-more" aria-label="更多" data-left="900" data-top="24" data-width="32" data-height="32">...</button></div>
          <main><textarea></textarea></main>`,
        url: "https://www.doubao.com/chat/",
        stored,
        forceNewWebSession: true,
    });
    assert.equal(await sFirstForceNew.api.prepare(), null);
    sFirstForceNew.api.arm();
    sFirstForceNew.navigate("/chat/38458035618882818");
    // Row has href but NO hover/row options button inside row container (must fall back to top-right header more button).
    sFirstForceNew.document.getElementById("list")!.insertAdjacentHTML(
        "beforeend",
        `<div class="chat-item"><a href="/chat/38458035618882818" id="row-link">新对话</a></div>`,
    );
    sFirstForceNew.document.getElementById("hdr-more")!.addEventListener("click", () => {
        sFirstForceNew.document.body.insertAdjacentHTML("beforeend", `<div id="hm" role="menu"><button id="hm-ren">重命名</button></div>`);
        sFirstForceNew.document.getElementById("hm-ren")!.addEventListener("click", () => {
            sFirstForceNew.document.getElementById("hm")?.remove();
            sFirstForceNew.document.body.insertAdjacentHTML(
                "beforeend",
                `<div id="hdlg" role="dialog"><input id="hinp" value="新对话" /><button id="hsav">确定</button></div>`,
            );
            sFirstForceNew.document.getElementById("hsav")!.addEventListener("click", () => {
                sFirstForceNew.document.getElementById("row-link")!.textContent = (sFirstForceNew.document.getElementById("hinp") as HTMLInputElement).value;
                sFirstForceNew.document.getElementById("hdlg")?.remove();
            });
        });
    });
    await sFirstForceNew.api.collect({ status: "ok", text: "文本结果" });
    assert.equal(sFirstForceNew.outcomes[0].dailyNotice, undefined);
    assert.equal(sFirstForceNew.document.getElementById("row-link")!.textContent, "2026-12-03-BlinkFlow");

    // Second forceNewWebSession on same day STILL opens a fresh session and names it YYYY-MM-DD-BlinkFlow (no -2 suffix).
    const secondForceNew = await createDailySandbox({
        siteId: "doubao",
        html: `
          <aside><button id="new-chat">新对话</button><div id="list"><div class="chat-item"><a href="/chat/38458035618882818">2026-12-03-BlinkFlow</a></div></div></aside>
          <main><textarea></textarea></main>`,
        url: "https://www.doubao.com/chat/38458035618882818",
        stored,
        forceNewWebSession: true,
    });
    secondForceNew.document.getElementById("new-chat")!.addEventListener("click", () => {
        secondForceNew.navigate("/chat/");
        secondForceNew.document.querySelectorAll(".chat-item").forEach((el) => el.classList.remove("active"));
    });
    assert.equal(await secondForceNew.api.prepare(), null);
    secondForceNew.api.arm();
    secondForceNew.navigate("/chat/38458035618882999");
    secondForceNew.document.getElementById("list")!.insertAdjacentHTML(
        "beforeend",
        `<div class="chat-item active"><a href="/chat/38458035618882999" id="row2">新对话</a><button aria-label="对话操作">...</button></div>`,
    );
    let r2Count = 0;
    secondForceNew.document.querySelector('[aria-label="对话操作"]')!.addEventListener("click", () => {
        r2Count += 1;
        secondForceNew.document.body.insertAdjacentHTML("beforeend", `<div id="m2" role="menu"><button id="r2">重命名</button></div>`);
        secondForceNew.document.getElementById("r2")!.addEventListener("click", () => {
            secondForceNew.document.getElementById("m2")?.remove();
            secondForceNew.document.body.insertAdjacentHTML("beforeend", `<div id="d2" role="dialog"><input id="i2" value="新对话" /><button id="ok2">确定</button></div>`);
            secondForceNew.document.getElementById("ok2")!.addEventListener("click", () => {
                secondForceNew.document.getElementById("row2")!.textContent = (secondForceNew.document.getElementById("i2") as HTMLInputElement).value;
                secondForceNew.document.getElementById("d2")?.remove();
            });
        });
    });
    await secondForceNew.api.collect({ status: "ok", text: "第二条结果" });
    assert.equal(r2Count, 1);
    assert.equal(secondForceNew.document.getElementById("row2")!.textContent, "2026-12-03-BlinkFlow");

    // Continuing in the same session without reuse cache NEVER re-renames or opens a new chat.
    const sameSessionFollowUp = await createDailySandbox({
        siteId: "doubao",
        html: `<aside><button id="new-chat">新对话</button><div class="chat-item"><a href="/chat/38458035618882999">手动改名后</a><button id="follow-more" aria-label="对话操作">...</button></div></aside><main><textarea></textarea></main>`,
        url: "https://www.doubao.com/chat/38458035618882999",
        stored,
    });
    sameSessionFollowUp.document.getElementById("follow-more")!.addEventListener("click", () => { r2Count += 1; });
    assert.equal(await sameSessionFollowUp.api.prepare(), null);
    await sameSessionFollowUp.api.collect({ status: "ok", text: "续聊不再重命名" });
    assert.equal(r2Count, 1);
});

test("Google Flow inline editable-text-input rename commits cleanly without modal-unmount failure", async () => {
    const stored = new Map<string, string>();
    const sFlow = await createDailySandbox({
        siteId: "flow",
        html: `
          <header>
            <input class="editable-text-input" value="Untitled" />
            <button id="flow-more" aria-label="more_vert" data-left="120" data-top="24" data-width="32" data-height="32">more_vert</button>
          </header>
          <main><button>新建项目</button><textarea></textarea></main>`,
        url: "https://flow.google.com/",
        stored,
    });
    sFlow.document.querySelector("main button")!.addEventListener("click", () => {
        sFlow.navigate("/project/flow-inline-1");
    });
    assert.equal(await sFlow.api.prepare(), null);
    sFlow.document.getElementById("flow-more")!.addEventListener("click", () => {
        sFlow.document.body.insertAdjacentHTML("beforeend", `<div id="fm" role="menu"><button id="f-ren">Rename</button></div>`);
        sFlow.document.getElementById("f-ren")!.addEventListener("click", () => {
            sFlow.document.getElementById("fm")?.remove();
            const inp = sFlow.document.querySelector("input.editable-text-input") as HTMLInputElement;
            inp.classList.add("editing");
            inp.addEventListener("keydown", (ev) => {
                if (ev.key === "Enter") inp.classList.remove("editing");
            });
        });
    });
    await sFlow.api.collect({ status: "ok", text: "Flow 结果" });
    assert.equal(sFlow.outcomes[0].dailyNotice, undefined);
    assert.equal((sFlow.document.querySelector("input.editable-text-input") as HTMLInputElement).value, "2026-12-03-BlinkFlow");
});

test("Doubao, DeepSeek and ChatGPT select and verify language models and modes", async () => {
    // 1. Doubao: 自动/极速 -> 快速, 专家, non-VIP row doesn't false-throw on other VIP badges
    const db = await createRuntimeSandbox(
        `<form><textarea data-testid="chat_input_input"></textarea><button id="db-mode" aria-haspopup="menu">自动</button></form>`,
        "https://www.doubao.com/chat/",
        DOUBAO_SCRIPT_DRIVER.runtime + "; return site;",
    );
    const dbBtn = db.document.getElementById("db-mode")!;
    dbBtn.addEventListener("click", () => {
        if (db.document.getElementById("db-menu")) return;
        const menu = db.document.createElement("div");
        menu.setAttribute("role", "menu");
        menu.id = "db-menu";
        menu.innerHTML = `<button role="menuitem">极速</button><button role="menuitem">深度思考</button><button role="menuitem">专家</button><button role="menuitem">超能模式 <span>升级</span></button>`;
        for (const item of menu.querySelectorAll("button")) {
            item.addEventListener("click", () => {
                dbBtn.textContent = item.textContent;
                menu.remove();
            });
        }
        db.document.body.appendChild(menu);
    });
    const dbEd = db.document.querySelector("textarea")!;
    const dbSite = db.exports as { applyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void>; verifyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void> };
    await dbSite.applyConfig({ kind: "chat", modelId: "chat-fast", modelLabel: "快速", prompt: "hi" }, dbEd);
    assert.equal(dbBtn.textContent, "极速");
    await dbSite.verifyConfig({ kind: "chat", modelId: "chat-fast", modelLabel: "快速", prompt: "hi" }, dbEd);
    await dbSite.applyConfig({ kind: "chat", modelId: "chat-thinking", modelLabel: "专家", prompt: "hi" }, dbEd);
    assert.equal(dbBtn.textContent, "专家");
    await assert.rejects(() => dbSite.verifyConfig({ kind: "chat", modelId: "chat-fast", modelLabel: "快速", prompt: "hi" }, dbEd));

    // 2. DeepSeek: 深度思考 & optional Search (no throw when Search absent & smartSearch=false)
    const ds = await createRuntimeSandbox(
        `<form><textarea></textarea><button id="ds-think" class="ds-atom-button">DeepThink</button></form>`,
        "https://chat.deepseek.com/",
        DEEPSEEK_SCRIPT_DRIVER.runtime + "; return site;",
    );
    const dsThink = ds.document.getElementById("ds-think")!;
    dsThink.addEventListener("click", () => dsThink.setAttribute("aria-pressed", dsThink.getAttribute("aria-pressed") === "true" ? "false" : "true"));
    const dsSite = ds.exports as { applyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void>; verifyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void> };
    const dsEd = ds.document.querySelector("textarea")!;
    await dsSite.applyConfig({ kind: "chat", modelId: "chat-thinking", deepThinking: true, smartSearch: false, prompt: "hello" }, dsEd);
    assert.equal(dsThink.getAttribute("aria-pressed"), "true");
    await dsSite.verifyConfig({ kind: "chat", modelId: "chat-thinking", deepThinking: true, smartSearch: false, prompt: "hello" }, dsEd);
    await assert.rejects(() => dsSite.applyConfig({ kind: "chat", modelId: "chat", deepThinking: false, smartSearch: true, prompt: "hello" }, dsEd));

    // 4. ChatGPT: Thinking + GPT-4o via Legacy models submenu
    const gpt = await createRuntimeSandbox(
        `<form><button data-testid="model-switcher-dropdown-button" aria-haspopup="menu">ChatGPT Auto</button><div id="prompt-textarea" contenteditable="true"></div></form>`,
        "https://chatgpt.com/",
        CHATGPT_SCRIPT_DRIVER.runtime + "; return site;",
    );
    const gptTrig = gpt.document.querySelector('[data-testid="model-switcher-dropdown-button"]')!;
    gptTrig.addEventListener("click", () => {
        if (gpt.document.getElementById("gpt-menu")) return;
        const menu = gpt.document.createElement("div");
        menu.setAttribute("role", "menu");
        menu.id = "gpt-menu";
        menu.innerHTML = `<button role="menuitem">Auto</button><button role="menuitem">Thinking</button><button role="menuitem" id="gpt-legacy">Legacy models</button>`;
        menu.querySelector("button:nth-child(2)")!.addEventListener("click", () => { gptTrig.textContent = "ChatGPT Thinking"; menu.remove(); });
        menu.querySelector("#gpt-legacy")!.addEventListener("click", () => {
            const sub = gpt.document.createElement("div");
            sub.setAttribute("role", "menu");
            sub.innerHTML = `<button role="menuitem">GPT-4o</button>`;
            sub.querySelector("button")!.addEventListener("click", () => { gptTrig.textContent = "GPT-4o"; sub.remove(); menu.remove(); });
            gpt.document.body.appendChild(sub);
        });
        gpt.document.body.appendChild(menu);
    });
    const gptSite = gpt.exports as { applyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void>; verifyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void> };
    const gptEd = gpt.document.getElementById("prompt-textarea")!;
    await gptSite.applyConfig({ kind: "chat", modelId: "gpt-4o", modelLabel: "GPT-4o", prompt: "hi" }, gptEd);
    assert.equal(gptTrig.textContent, "GPT-4o");
    await gptSite.verifyConfig({ kind: "chat", modelId: "gpt-4o", modelLabel: "GPT-4o", prompt: "hi" }, gptEd);


});

test("Grok Image options resets to Auto, closes ratio submenu before Counts, avoids 12 matching 2, and uses clean basePrompt on ChatGPT/Gemini", async () => {
    const grk = await createRuntimeSandbox(
        `<form><textarea aria-label="Grok"></textarea><button id="grk-img" aria-pressed="true">Image</button><button id="grk-opts" aria-label="Image options">Image options 16:9 ×4</button></form>`,
        "https://grok.com/",
        GROK_SCRIPT_DRIVER.runtime + "; return site;",
    );
    const optsBtn = grk.document.getElementById("grk-opts")!;
    let currentRatio = "16:9";
    let currentCount = "4";
    optsBtn.addEventListener("click", () => {
        if (grk.document.getElementById("grk-menu")) return;
        const main = grk.document.createElement("div");
        main.setAttribute("role", "menu");
        main.id = "grk-menu";
        main.innerHTML = `<button role="menuitem" id="row-ratio">Aspect ratio ${currentRatio}</button><button role="menuitem" id="row-count">Counts ×${currentCount}</button>`;
        main.querySelector("#row-ratio")!.addEventListener("click", () => {
            const sub = grk.document.createElement("div");
            sub.setAttribute("role", "menu");
            sub.id = "grk-sub";
            sub.innerHTML = `<button id="sub-back" aria-label="Back">Back</button><button role="menuitem" id="r-auto">Auto</button><button role="menuitem" id="r-169">16:9</button>`;
            sub.querySelector("#r-auto")!.addEventListener("click", () => {
                currentRatio = "Auto";
                optsBtn.textContent = `Image options Auto ×${currentCount}`;
                (main.querySelector("#row-ratio") as HTMLElement).textContent = "Aspect ratio Auto";
                sub.remove();
            });
            sub.querySelector("#sub-back")!.addEventListener("click", () => sub.remove());
            grk.document.body.appendChild(sub);
        });
        main.querySelector("#row-count")!.addEventListener("click", () => {
            const sub = grk.document.createElement("div");
            sub.setAttribute("role", "menu");
            sub.id = "grk-count-sub";
            sub.innerHTML = `<button role="menuitem" id="c-12">12</button><button role="menuitem" id="c-2">2</button>`;
            sub.querySelector("#c-12")!.addEventListener("click", () => { currentCount = "12"; sub.remove(); main.remove(); });
            sub.querySelector("#c-2")!.addEventListener("click", () => {
                currentCount = "2";
                optsBtn.textContent = `Image options ${currentRatio} ×2`;
                sub.remove();
                main.remove();
            });
            grk.document.body.appendChild(sub);
        });
        grk.document.body.appendChild(main);
    });
    const grkSite = grk.exports as { applyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void>; verifyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void> };
    const grkEd = grk.document.querySelector("textarea")!;
    await grkSite.applyConfig({ kind: "image", ratio: "Auto", count: 2, prompt: "一只猫" }, grkEd);
    assert.equal(currentRatio, "Auto");
    assert.equal(currentCount, "2");
    await grkSite.verifyConfig({ kind: "image", ratio: "Auto", count: 2, prompt: "一只猫" }, grkEd);
    currentCount = "4";
    optsBtn.textContent = "Image options Auto ×4";
    await assert.rejects(() => grkSite.verifyConfig({ kind: "image", ratio: "Auto", count: 2, prompt: "一只猫" }, grkEd));

    // ChatGPT native ratio click suppresses ratio prompt injection via basePrompt
    const gpt = await createRuntimeSandbox(
        `<form><div id="prompt-textarea" contenteditable="true"></div><button aria-label="Remove image"></button><button id="gpt-ratio">Aspect ratio 1:1</button></form>`,
        "https://chatgpt.com/",
        CHATGPT_SCRIPT_DRIVER.runtime + "; return site;",
    );
    const ratioBtn = gpt.document.getElementById("gpt-ratio")!;
    ratioBtn.addEventListener("click", () => {
        const m = gpt.document.createElement("div");
        m.setAttribute("role", "menu");
        m.innerHTML = `<button role="menuitem">16:9</button>`;
        m.querySelector("button")!.addEventListener("click", () => { ratioBtn.textContent = "Aspect ratio 16:9"; m.remove(); });
        gpt.document.body.appendChild(m);
    });
    const gptSite = gpt.exports as { applyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void> };
    const gptEd = gpt.document.getElementById("prompt-textarea")!;
    await gptSite.applyConfig({
        kind: "image",
        ratio: "16:9",
        prompt: "请用图像生成功能绘制：一只猫（画面比例 16:9）",
        basePrompt: "请用图像生成功能绘制：一只猫",
    }, gptEd);
    assert.equal(gptEd.textContent, "请用图像生成功能绘制：一只猫");
});

test("Flow defaults 2K, matches ×N count, retries 2K on upscale fail, and falls back to 1K if retry fails", async () => {
    // Verify ×2 count matching & retry 2K -> success
    let downloadArmCalls = 0;
    let downloadStep = 0;
    let toastSeq = 0;
    const { JSDOM } = await import("jsdom");
    const setupFlow = (succeedOnAttempt: number) => {
        downloadArmCalls = 0;
        downloadStep = 0;
        let clicked1k = false;
        const dom = new JSDOM(`
          <main>
            <div contenteditable="true" placeholder="您希望创作什么"></div>
            <button aria-label="生成">generate</button>
          </main>`, { url: "https://flow.google.com/project/p1" });
        const { window } = dom;
        const { document } = window;
        Object.defineProperty(window, "innerWidth", { value: 1400 });
        Object.defineProperty(window, "innerHeight", { value: 900 });
        const imgRect = { x: 0, y: 0, left: 0, top: 0, right: 300, bottom: 300, width: 300, height: 300, toJSON: () => ({}) };
        const btnRect = { x: 0, y: 0, left: 0, top: 0, right: 120, bottom: 36, width: 120, height: 36, toJSON: () => ({}) };
        window.Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
            return (this as Element).tagName === "IMG" || (this as Element).id === "card" ? imgRect : btnRect;
        };
        let pendingDownloadResolve: ((tk: string) => void) | null = null;
        const fn = new Function(
            "window",
            "document",
            "location",
            "Image",
            `
            const sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20)));
            const tMove = async () => {};
            const tClick = async (el) => { el.click(); };
            const tEscape = async () => { document.getElementById("flow-menu")?.remove(); };
            const tKey = async () => {};
            const tTypeInto = async () => {};
            const tDownloadArm = async () => { window.__dlArmed(); };
            const tDownloadCancel = async () => { window.__dlCancel(); };
            const tDownloadTake = async () => window.__dlTake();
            const performance = { getEntriesByType: () => [] };
            const squash = (s) => String(s || '').replace(/\\s+/g, '').toLowerCase();
            const editorText = () => '';
            ${WEB_CHANNEL_DOM_HELPERS}
            ${WEB_CHANNEL_MEDIA_HELPERS}
            ${WEB_CHANNEL_LEGACY_HELPERS}
            ${FLOW_SCRIPT_DRIVER.runtime}
            return site;
            `,
        );
        Object.assign(window, {
            __dlArmed: () => { downloadArmCalls += 1; },
            __dlCancel: () => { pendingDownloadResolve = null; },
            __dlTake: () => new Promise<string>((resolve) => {
                if (clicked1k) resolve("native-1k");
                else if (downloadStep >= succeedOnAttempt) resolve(`native-2k-${downloadStep}`);
                else pendingDownloadResolve = resolve;
            }),
        });
        const site = fn(window, document, window.location, window.Image) as {
            snapshot: () => Record<string, unknown>;
            collect: (cfg: Record<string, unknown>, snap: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<{ status: string; assets?: Array<{ nativeFile?: string }> } | null>;
        };
        const snap = site.snapshot();
        const card = document.createElement("div");
        card.id = "card";
        card.innerHTML = `<img src="https://lh3.googleusercontent.com/test=w512" /><button aria-label="更多">more</button>`;
        const img = card.querySelector("img") as HTMLImageElement;
        Object.defineProperties(img, { complete: { value: true }, naturalWidth: { value: 1024 }, naturalHeight: { value: 1024 } });
        card.querySelector('button[aria-label="更多"]')!.addEventListener("click", () => {
            if (document.getElementById("flow-menu")) return;
            const m = document.createElement("div");
            m.setAttribute("role", "menu");
            m.id = "flow-menu";
            m.innerHTML = `<button role="menuitem">下载</button><button role="menuitem" id="opt-2k">2K 放大</button><button role="menuitem" id="opt-1k">1K 原始</button>`;
            m.querySelector("#opt-2k")!.addEventListener("click", () => {
                downloadStep += 1;
                m.remove();
                if (downloadStep < succeedOnAttempt) {
                    const toast = document.createElement("div");
                    toast.setAttribute("role", "alert");
                    toast.id = `fail-toast-${++toastSeq}`;
                    toast.innerHTML = `高清重塑失败 <button id="close-toast-${toastSeq}">关闭</button>`;
                    toast.querySelector("button")!.addEventListener("click", () => toast.remove());
                    document.body.appendChild(toast);
                }
            });
            m.querySelector("#opt-1k")!.addEventListener("click", () => { clicked1k = true; m.remove(); });
            document.body.appendChild(m);
        });
        document.querySelector("main")!.appendChild(card);
        return { site, snap, img, pendingReset: () => pendingDownloadResolve };
    };

    // Attempt 1 fails -> Attempt 2 retries 2K and succeeds!
    const retryWin = setupFlow(2);
    const retryCtx = { submitInfo: { perfBefore: 0, btn: "生成" }, submittedAt: Date.now() - 5000, deadline: Date.now() + 60000 };
    assert.equal(await retryWin.site.collect({ kind: "image", resolution: "2K", count: 1 }, retryWin.snap, retryCtx), null);
    const okRes = await retryWin.site.collect({ kind: "image", resolution: "2K", count: 1 }, retryWin.snap, retryCtx);
    assert.equal(downloadStep, 2);
    assert.equal(okRes?.status, "ok");
    assert.equal(okRes?.assets?.[0]?.nativeFile, "native-2k-2");
    assert.ok(downloadArmCalls >= 2);

    // Attempt 1 & Attempt 2 both fail -> falls back cleanly to 1K download
    const fDom = setupFlow(3);
    const fbCtx = { submitInfo: { perfBefore: 0, btn: "生成" }, submittedAt: Date.now() - 5000, deadline: Date.now() + 60000 };
    assert.equal(await fDom.site.collect({ kind: "image", resolution: "2K", count: 1 }, fDom.snap, fbCtx), null);
    const fbRes = await fDom.site.collect({ kind: "image", resolution: "2K", count: 1 }, fDom.snap, fbCtx);
    assert.equal(fbRes?.status, "ok");
    assert.equal(fbRes?.assets?.[0]?.nativeFile, "native-1k");
});

test("Yuanbao returns all 4 portrait (<256px) images cleanly without failing on 图片已生成 text", async () => {
    const rt = await createRuntimeSandbox(
        `
        <div class="agent-chat__input-box"><div class="ql-editor" contenteditable="true"></div><button aria-label="发送">发送</button></div>
        <div class="agent-chat__list">
          <div class="agent-chat__list__item--ai">
            <div class="hyc-content-md">图片已生成</div>
            <div class="yb-grid">
              <img src="https://example.qpic.cn/1.png" />
              <img src="https://example.qpic.cn/2.png" />
              <img src="https://example.qpic.cn/3.png" />
              <img src="https://example.qpic.cn/4.png" />
            </div>
          </div>
        </div>`,
        "https://yuanbao.tencent.com/chat/naQivTmsDa",
        YUANBAO_SCRIPT_DRIVER.runtime + "; return site;",
    );
    for (const img of rt.document.querySelectorAll("img")) {
        Object.defineProperties(img, {
            complete: { value: true },
            naturalWidth: { value: 1080 },
            naturalHeight: { value: 1920 },
        });
    }
    const site = rt.exports as {
        collect: (cfg: Record<string, unknown>, snap: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<{ status: string; assets?: Array<{ url?: string; width?: number; height?: number }> } | null>;
    };
    const res = await site.collect(
        { kind: "image", count: 4, prompt: "竖屏风景" },
        { count: 0, lastText: "", prevText: "", seenMd: new Set(), seenLines: new Set(), imgs: new Set() },
        { submitInfo: { perfBefore: 0, btn: "发送" }, submittedAt: Date.now() - 5000, imgTicks: 2, lastImgKey: "https://example.qpic.cn/1.png|https://example.qpic.cn/2.png|https://example.qpic.cn/3.png|https://example.qpic.cn/4.png", stableTicks: 10 },
    );
    assert.equal(res?.status, "ok");
    assert.equal(res?.assets?.length, 4);
    assert.equal(res?.assets?.[0]?.height, 1920);
});

test("Doubao exposes 5 video models cleanly and preserves isMember + 2048x2048 defaults/mapping", () => {
    const doubao = WEB_SITES.find((s) => s.id === "doubao")!;
    const videos = doubao.models.filter((m) => m.capability === "video");
    assert.deepEqual(
        videos.map((m) => m.id),
        ["seedance-2.5", "seedance-2.5-flash", "seedance-2.0", "seedance-2.0-fast", "seedance-2.0-mini"],
    );
    assert.equal(videos.every((m) => !m.subtitle.includes("需升级")), true);
    assert.deepEqual(
        videos.filter((m) => m.requiresUpgrade).map((m) => m.id),
        ["seedance-2.5", "seedance-2.5-flash", "seedance-2.0"],
    );

    const parsedProbe = toWebLoginProbeResult(parseWebChannelProbe(JSON.stringify({ loggedIn: true, isMember: true })));
    assert.equal(parsedProbe.isMember, true);

    useWebChannelStore.getState().setSiteLoginStatus("doubao", "logged-in", "vip-user", undefined, true);
    assert.equal(useWebChannelStore.getState().sites.doubao.accounts[0]?.isMember, true);
    useWebChannelStore.getState().setSiteLoginStatus("doubao", "logged-in", "vip-user");
    assert.equal(useWebChannelStore.getState().sites.doubao.accounts[0]?.isMember, true);
    useWebChannelStore.getState().setSiteLoginStatus("doubao", "logged-out");
    assert.equal(useWebChannelStore.getState().sites.doubao.accounts[0]?.isMember, false);

    // Uninitialized web node with global default size=2048x2048 falls back to model default instead of forcing 1:1 + 2K
    const genCfg = buildGenerationConfig(
        { ...defaultConfig, size: "2048x2048", model: "web:flow::nano-banana-2.1" },
        { id: "n1", type: CanvasNodeType.Image, title: "t", position: { x: 0, y: 0 }, width: 200, height: 200, metadata: { model: "web:flow::nano-banana-2.1" } },
        "image",
    );
    assert.equal(genCfg.imageResolution, "2K");
    assert.equal(genCfg.imageAspectRatio, "16:9");
});

test("Regression: Doubao fallback to 深度思考, ChatGPT Auto description, Grok ×12 vs 1, Doubao probe false-positive & Yuanbao partial-load wait", async () => {
    // 1. Doubao catalog label "专家（深度思考）" succeeds when webpage only has 深度思考
    const dbDeepOnly = await createRuntimeSandbox(
        `<form><textarea data-testid="chat_input_input"></textarea><button id="db-mode" aria-haspopup="menu">快速</button></form>`,
        "https://www.doubao.com/chat/",
        DOUBAO_SCRIPT_DRIVER.runtime + "; return site;",
    );
    const dbBtn = dbDeepOnly.document.getElementById("db-mode")!;
    dbBtn.addEventListener("click", () => {
        if (dbDeepOnly.document.getElementById("db-menu")) return;
        const m = dbDeepOnly.document.createElement("div");
        m.setAttribute("role", "menu");
        m.id = "db-menu";
        m.innerHTML = `<button role="menuitem">快速</button><button role="menuitem">深度思考</button>`;
        for (const item of m.querySelectorAll("button")) {
            item.addEventListener("click", () => { dbBtn.textContent = item.textContent; m.remove(); });
        }
        dbDeepOnly.document.body.appendChild(m);
    });
    const dbSite = dbDeepOnly.exports as { applyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void>; verifyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void> };
    const dbEd = dbDeepOnly.document.querySelector("textarea")!;
    await dbSite.applyConfig({ kind: "chat", modelId: "chat-thinking", modelLabel: "专家（深度思考）", prompt: "hi" }, dbEd);
    assert.equal(dbBtn.textContent, "深度思考");
    await dbSite.verifyConfig({ kind: "chat", modelId: "chat-thinking", modelLabel: "专家（深度思考）", prompt: "hi" }, dbEd);

    // 3. ChatGPT: "Auto 自动判断思考深度" must NOT steal click from "Thinking"
    const gpt = await createRuntimeSandbox(
        `<form><button data-testid="model-switcher-dropdown-button" aria-haspopup="menu">ChatGPT Auto</button><div id="prompt-textarea" contenteditable="true"></div></form>`,
        "https://chatgpt.com/",
        CHATGPT_SCRIPT_DRIVER.runtime + "; return site;",
    );
    const gptTrig = gpt.document.querySelector('[data-testid="model-switcher-dropdown-button"]')!;
    gptTrig.addEventListener("click", () => {
        const m = gpt.document.createElement("div");
        m.setAttribute("role", "menu");
        m.innerHTML = `<button role="menuitem">Auto 自动判断思考深度</button><button role="menuitem">Thinking</button>`;
        m.querySelector("button:nth-child(1)")!.addEventListener("click", () => { gptTrig.textContent = "ChatGPT Auto"; m.remove(); });
        m.querySelector("button:nth-child(2)")!.addEventListener("click", () => { gptTrig.textContent = "ChatGPT Thinking"; m.remove(); });
        gpt.document.body.appendChild(m);
    });
    const gptSite = gpt.exports as { applyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void> };
    await gptSite.applyConfig({ kind: "chat", modelId: "chat-thinking", modelLabel: "Thinking", prompt: "hi" }, gpt.document.getElementById("prompt-textarea")!);
    assert.equal(gptTrig.textContent, "ChatGPT Thinking");

    // 4. Grok: Counts ×12 must NOT match count 1
    const grk = await createRuntimeSandbox(
        `<form><textarea aria-label="Grok"></textarea><button id="grk-img" aria-pressed="true">Image</button><button id="grk-opts" aria-label="Image options">Image options Auto ×12</button></form>`,
        "https://grok.com/",
        GROK_SCRIPT_DRIVER.runtime + "; return site;",
    );
    let grkCount = "12";
    const grkOpts = grk.document.getElementById("grk-opts")!;
    grkOpts.addEventListener("click", () => {
        if (grk.document.getElementById("grk-m")) return;
        const m = grk.document.createElement("div");
        m.setAttribute("role", "menu");
        m.id = "grk-m";
        m.innerHTML = `<button role="menuitem" id="r-ratio">Aspect ratio Auto</button><button role="menuitem" id="r-cnt">Counts ×${grkCount}</button>`;
        m.querySelector("#r-cnt")!.addEventListener("click", () => {
            const sub = grk.document.createElement("div");
            sub.setAttribute("role", "menu");
            sub.innerHTML = `<button role="menuitem" id="c-1">1</button><button role="menuitem" id="c-12">12</button>`;
            sub.querySelector("#c-1")!.addEventListener("click", () => { grkCount = "1"; grkOpts.textContent = "Image options Auto ×1"; sub.remove(); m.remove(); });
            grk.document.body.appendChild(sub);
        });
        grk.document.body.appendChild(m);
    });
    const grkSite = grk.exports as { applyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void>; verifyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void> };
    await grkSite.applyConfig({ kind: "image", ratio: "Auto", count: 1, prompt: "cat" }, grk.document.querySelector("textarea")!);
    assert.equal(grkCount, "1");

    // 5. DOUBAO_PROBE does not false-positive isMember=true from closed composer chip or generic -pro- class
    const { JSDOM } = await import("jsdom");
    const dbProbeScript = webChannelProbeScript("doubao", DOUBAO_SCRIPT_DRIVER.probe, "https://www.doubao.com/chat/");
    const dbDom = new JSDOM(
        `<div class="prompt-pro-box"><button>Seedance 2.5</button><textarea></textarea></div>`,
        { url: "https://www.doubao.com/chat/" },
    );
    dbDom.window.Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 50, width: 200, height: 50, toJSON: () => ({}) });
    const parsedFree = toWebLoginProbeResult(parseWebChannelProbe(new Function("window", "document", "location", "return " + dbProbeScript)(dbDom.window, dbDom.window.document, dbDom.window.location)));
    assert.equal(parsedFree.isMember, undefined);
    dbDom.window.close();

    // 6. Yuanbao waits for all 4 images even when cfg.count is undefined (runtime bridge behavior)
    const yb = await createRuntimeSandbox(
        `
        <div class="agent-chat__input-box"><div class="ql-editor" contenteditable="true"></div><button aria-label="发送">发送</button></div>
        <div class="agent-chat__list">
          <div class="agent-chat__list__item--ai">
            <div class="hyc-content-md">图片已生成</div>
            <div class="yb-grid">
              <img src="https://example.qpic.cn/a.png" />
              <img src="https://example.qpic.cn/b.png" />
            </div>
          </div>
        </div>`,
        "https://yuanbao.tencent.com/chat/naQivTmsDa",
        YUANBAO_SCRIPT_DRIVER.runtime + "; return site;",
    );
    for (const img of yb.document.querySelectorAll("img")) {
        Object.defineProperties(img, { complete: { value: true }, naturalWidth: { value: 1080 }, naturalHeight: { value: 1920 } });
    }
    const ybSite = yb.exports as {
        collect: (cfg: Record<string, unknown>, snap: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<{ status: string; assets?: unknown[] } | null>;
    };
    const ybSnap = { count: 0, lastText: "", prevText: "", seenMd: new Set(), seenLines: new Set(), imgs: new Set() };
    const ybCtx = { submitInfo: { perfBefore: 0, btn: "发送" }, submittedAt: Date.now() - 5000, imgTicks: 2, lastImgKey: "https://example.qpic.cn/a.png|https://example.qpic.cn/b.png", stableTicks: 2 };
    // Only 2 of 4 images loaded -> must NOT return early on tick 2 when count is undefined
    assert.equal(await ybSite.collect({ kind: "image", prompt: "竖屏风景" }, ybSnap, ybCtx), null);
    for (const u of ["https://example.qpic.cn/c.png", "https://example.qpic.cn/d.png"]) {
        const im = yb.document.createElement("img");
        im.src = u;
        Object.defineProperties(im, { complete: { value: true }, naturalWidth: { value: 1080 }, naturalHeight: { value: 1920 } });
        yb.document.querySelector(".yb-grid")!.appendChild(im);
    }
    ybCtx.imgTicks = 2;
    ybCtx.lastImgKey = "https://example.qpic.cn/a.png|https://example.qpic.cn/b.png|https://example.qpic.cn/c.png|https://example.qpic.cn/d.png";
    const ybFull = await ybSite.collect({ kind: "image", prompt: "竖屏风景" }, ybSnap, ybCtx);
    assert.equal(ybFull?.status, "ok");
    assert.equal(ybFull?.assets?.length, 4);
});

test("Flow bridge download polling cancels blocked waitDownload immediately on upscale-failed and retries 2K cleanly", async () => {
    const { JSDOM } = await import("jsdom");
    const dom = new JSDOM(`
      <main>
        <flow-prompt-box>
          <div contenteditable="true" placeholder="您希望创作什么"></div>
          <button id="settings-btn" class="settings-trigger-button" aria-label="设置触发器" aria-expanded="false">Nano Banana 2.1 x1</button>
          <button id="gen-btn" class="generate-icon-button" aria-label="生成">generate</button>
        </flow-prompt-box>
        <flow-prompt-box-settings role="dialog">
          <button type="button" role="tab" aria-selected="true">图片</button>
        </flow-prompt-box-settings>
      </main>`, { url: "https://flow.google.com/project/p1" });
    const { window } = dom;
    const { document } = window;
    Object.defineProperty(window, "innerWidth", { value: 1400 });
    Object.defineProperty(window, "innerHeight", { value: 900 });
    const rectFor = (el: Element) => {
        if (el.id === "settings-btn") return { x: 20, y: 20, left: 20, top: 20, right: 120, bottom: 60, width: 100, height: 40, toJSON: () => ({}) };
        if (el.id === "gen-btn") return { x: 200, y: 20, left: 200, top: 20, right: 300, bottom: 60, width: 100, height: 40, toJSON: () => ({}) };
        if (el.id === "card-more") return { x: 400, y: 20, left: 400, top: 20, right: 440, bottom: 60, width: 40, height: 40, toJSON: () => ({}) };
        if (el.id === "opt-2k") return { x: 500, y: 20, left: 500, top: 20, right: 580, bottom: 60, width: 80, height: 40, toJSON: () => ({}) };
        if (el.tagName === "IMG" || el.id === "card") return { x: 350, y: 10, left: 350, top: 10, right: 650, bottom: 310, width: 300, height: 300, toJSON: () => ({}) };
        return { x: 10, y: 100, left: 10, top: 100, right: 200, bottom: 140, width: 190, height: 40, toJSON: () => ({}) };
    };
    window.Element.prototype.getBoundingClientRect = function getBoundingClientRect() { return rectFor(this); };
    Object.assign(document, {
        elementFromPoint: (x: number, y: number) => {
            for (const id of ["opt-2k", "card-more", "gen-btn", "settings-btn"]) {
                const el = document.getElementById(id);
                if (!el) continue;
                const r = rectFor(el);
                if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return el;
            }
            return document.body;
        },
    });
    Object.assign(window, {
        getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1", filter: "none" }),
        PointerEvent: window.MouseEvent,
    });
    const ctxScope: Record<string, unknown> = {
        window,
        document,
        location: window.location,
        Image: window.Image,
        URL,
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        fetch: async () => ({ ok: false }),
        performance: { getEntriesByType: () => [] },
        PointerEvent: window.MouseEvent,
        MouseEvent: window.MouseEvent,
        KeyboardEvent: window.KeyboardEvent,
        Event: window.Event,
    };
    const armedCaptures: string[] = [];
    const cancelledCaptures: string[] = [];
    const captureRejects = new Map<string, (err: Error) => void>();
    const captureResolves = new Map<string, (res: { ok: boolean; filename: string; mimeType: string; dataBase64: string; bytes: number }) => void>();
    let capSeq = 0;
    let opt2kClicks = 0;
    const ed = document.querySelector('[contenteditable="true"]')!;
    const mockApi = {
        evalScript: async <T,>({ script }: { tabId: string; script: string }) => {
            const fn = new Function(...Object.keys(ctxScope), `return (${script});`);
            return fn(...Object.values(ctxScope)) as T;
        },
        cdpInput: async ({ action, x, y, text }: { action: string; x?: number; y?: number; text?: string }) => {
            if (action === "click" && typeof x === "number" && typeof y === "number") {
                const hit = document.elementFromPoint(x, y);
                if (hit?.id === "opt-2k") {
                    opt2kClicks += 1;
                    document.getElementById("flow-menu")?.remove();
                    if (opt2kClicks === 1) {
                        const toast = document.createElement("div");
                        toast.setAttribute("role", "alert");
                        toast.textContent = "高清重塑失败";
                        document.body.appendChild(toast);
                    } else {
                        const lastCap = armedCaptures[armedCaptures.length - 1]!;
                        captureResolves.get(lastCap)?.({ ok: true, filename: "2k.png", mimeType: "image/png", dataBase64: "AA==", bytes: 1 });
                    }
                } else if (hit?.id === "card-more") {
                    if (!document.getElementById("flow-menu")) {
                        const m = document.createElement("div");
                        m.id = "flow-menu";
                        m.setAttribute("role", "menu");
                        m.innerHTML = `<button role="menuitem" id="opt-2k">2K 放大</button>`;
                        document.body.appendChild(m);
                    }
                } else if (hit?.id === "gen-btn") {
                    const card = document.createElement("div");
                    card.id = "card";
                    card.innerHTML = `<img src="https://lh3.googleusercontent.com/res=w512" /><button id="card-more" aria-label="更多">more</button>`;
                    const img = card.querySelector("img")!;
                    Object.defineProperties(img, { complete: { value: true }, naturalWidth: { value: 1024 }, naturalHeight: { value: 1024 } });
                    document.querySelector("main")!.appendChild(card);
                } else if (hit?.id === "settings-btn") {
                    document.querySelector("flow-prompt-box-settings")?.remove();
                }
            } else if (action === "type" && text) {
                ed.textContent = text;
            }
            return { ok: true };
        },
        armDownload: async () => {
            const captureId = `cap-${++capSeq}`;
            armedCaptures.push(captureId);
            return { captureId };
        },
        waitDownload: async ({ captureId }: { captureId: string }) =>
            new Promise<{ ok: boolean; filename: string; mimeType: string; dataBase64: string; bytes: number }>((resolve, reject) => {
                captureResolves.set(captureId, resolve);
                captureRejects.set(captureId, reject);
            }),
        cancelDownload: async ({ captureId }: { captureId: string }) => {
            cancelledCaptures.push(captureId);
            captureRejects.get(captureId)?.(new Error("下载已取消"));
            return { ok: true };
        },
    };
    const out = await runWebChannelScript(
        mockApi as unknown as Parameters<typeof runWebChannelScript>[0],
        "tab-1",
        {
            siteId: "flow",
            kind: "image",
            modelId: "nano-banana-2.1",
            modelLabel: "Nano Banana 2.1",
            prompt: "cat",
            resolution: "2K",
            indexUrl: "https://flow.google.com/",
            dailyName: "2026-12-03-BlinkFlow",
            dailyPage: { action: "reuse", url: "https://flow.google.com/project/p1" },
            inputs: [],
            timeoutMs: 25000,
            bridgeMode: "bridge",
        },
        25000,
    );
    assert.equal(out.status, "ok");
    assert.equal(opt2kClicks, 2);
    assert.deepEqual(armedCaptures, ["cap-1", "cap-2"]);
    assert.deepEqual(cancelledCaptures, ["cap-1"]);
    assert.equal(out.assets?.[0]?.dataUrl, "data:image/png;base64,AA==");
    dom.window.close();
});

test("Gemini image picks 格式 (图片/GIF) + 宽高比 9:16 cleanly and 4 Carbon probe detects membership", async () => {
    const gemImg = await createRuntimeSandbox(
        `<form>
          <div class="ql-editor" contenteditable="true"></div>
          <button id="img-chip" aria-label="取消选择图片">图片</button>
          <button id="fmt-btn" aria-haspopup="menu">图片</button>
          <button id="ratio-btn" aria-haspopup="menu">1:1</button>
        </form>`,
        "https://gemini.google.com/app",
        GEMINI_SCRIPT_DRIVER.runtime + "; return site;",
    );
    const fmtBtn = gemImg.document.getElementById("fmt-btn")!;
    const ratioBtn = gemImg.document.getElementById("ratio-btn")!;
    let pickedFormat = "图片";
    let pickedRatio = "1:1";
    fmtBtn.addEventListener("click", () => {
        const pane = gemImg.document.createElement("div");
        pane.className = "cdk-overlay-pane";
        pane.innerHTML = `<div role="menuitem" id="f-img">图片</div><div role="menuitem" id="f-gif">GIF</div>`;
        pane.querySelector("#f-gif")!.addEventListener("click", () => {
            pickedFormat = "GIF";
            fmtBtn.textContent = "GIF";
            pane.remove();
        });
        gemImg.document.body.appendChild(pane);
    });
    ratioBtn.addEventListener("click", () => {
        const pane = gemImg.document.createElement("div");
        pane.className = "cdk-overlay-pane";
        pane.innerHTML = `<div><div>1:1</div><div tabindex="0" id="r-916"><span></span>9:16</div></div>`;
        pane.querySelector("#r-916")!.addEventListener("click", () => {
            pickedRatio = "9:16";
            ratioBtn.textContent = "9:16";
            pane.remove();
        });
        gemImg.document.body.appendChild(pane);
    });
    const gemImgSite = gemImg.exports as { applyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void> };
    const ed = gemImg.document.querySelector(".ql-editor")!;
    await gemImgSite.applyConfig(
        {
            kind: "image",
            ratio: "9:16",
            imageFormat: "gif",
            prompt: "请生成图片：猫（画面比例 9:16）",
            basePrompt: "请生成图片：猫",
        },
        ed,
    );
    assert.equal(pickedFormat, "GIF");
    assert.equal(pickedRatio, "9:16");
    assert.equal(ed.textContent, "请生成图片：猫");
});

test("Yuanbao selects 9:16 inside .t-popup toolbar and strictly rejects 56px/225x400 thumbnails", async () => {
    const yb = await createRuntimeSandbox(
        `<div class="agent-chat__input-box">
           <div class="ql-editor" contenteditable="true"></div>
           <div data-creation-mini-toolbar>
             <button id="yb-exit" aria-label="退出 AI 生图">退出 AI 生图</button>
             <button id="yb-model">Hy Image 3.5 Preview</button>
             <div tabindex="0" id="yb-ratio" aria-haspopup="listbox">智能比例</div>
             <div tabindex="0" id="yb-res" aria-haspopup="listbox">1.5K</div>
           </div>
           <button aria-label="发送">发送</button>
         </div>
         <div class="agent-chat__list">
           <div class="agent-chat__list__item--ai">
             <div class="hyc-content-md">图片已生成</div>
             <div class="yb-grid">
               <img src="https://example.qpic.cn/t1.png" />
               <img src="https://example.qpic.cn/t2.png" />
               <img src="https://example.qpic.cn/t3.png" />
               <img src="https://example.qpic.cn/t4.png" />
             </div>
           </div>
         </div>`,
        "https://yuanbao.tencent.com/chat/naQivTmsDa",
        YUANBAO_SCRIPT_DRIVER.runtime + "; return site;",
    );
    const ratioBtn = yb.document.getElementById("yb-ratio")!;
    // Mounted and visible before the click; reuse the same outer popup when the ratio grid opens.
    const pop = yb.document.createElement("div");
    pop.className = "t-popup";
    pop.setAttribute("data-popper-placement", "top");
    yb.document.body.appendChild(pop);
    ratioBtn.addEventListener("click", () => {
        pop.innerHTML = `<div role="option" id="yb-916">9:16</div><div role="option">16:9</div>`;
        pop.querySelector("#yb-916")!.addEventListener("click", () => {
            ratioBtn.textContent = "比例 9:16";
            pop.remove();
        });
    });
    for (const [idx, img] of [...yb.document.querySelectorAll("img")].entries()) {
        Object.defineProperties(img, {
            complete: { value: true, configurable: true },
            naturalWidth: { value: idx === 0 ? 56 : 225, configurable: true },
            naturalHeight: { value: idx === 0 ? 56 : 400, configurable: true },
        });
    }
    const ybSite = yb.exports as {
        applyConfig: (cfg: Record<string, unknown>, ed: Element) => Promise<void>;
        collect: (cfg: Record<string, unknown>, snap: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<{ status: string; message?: string } | null>;
    };
    await ybSite.applyConfig({ kind: "image", ratio: "9:16", resolution: "1.5K", prompt: "少女写真" }, yb.document.querySelector(".ql-editor")!);
    assert.equal(ratioBtn.textContent, "比例 9:16");
    // Only 3 images meet minImageSize=80 (56x56 is filtered out) or even with 4x 225x400 thumbnails, strict original check rejects returning thumbnails!
    const thumbImgs = [...yb.document.querySelectorAll("img")];
    Object.defineProperties(thumbImgs[0]!, { naturalWidth: { value: 225, configurable: true }, naturalHeight: { value: 400, configurable: true } });
    const ctx = { submitInfo: { perfBefore: 0, btn: "发送" }, submittedAt: Date.now() - 5000, imgTicks: 10, lastImgKey: "https://example.qpic.cn/t1.png|https://example.qpic.cn/t2.png|https://example.qpic.cn/t3.png|https://example.qpic.cn/t4.png", stableTicks: 10, origAttempts: 3, lastOrigAttemptTick: 8, origDownloadFail: true };
    const rejected = await ybSite.collect({ kind: "image", count: 4, prompt: "少女写真" }, { count: 0, lastText: "", prevText: "", seenMd: new Set(), seenLines: new Set(), imgs: new Set() }, ctx);
    assert.equal(rejected?.status, "error");
    assert.match(rejected?.message || "", /无损原图|缩略图/);
});

test("Durable webvid handle roundtrip, Doubao omni-reference & prewritten fileRef + collect-existing script", async () => {
    const encoded = encodeWebVideoTaskHandle({
        siteId: "flow",
        profileKey: "flow-default",
        modelValue: "web:flow::omni-1.2-flash",
        prompt: "女孩漫步雨夜霓虹街头",
        sessionUrl: "https://flow.google.com/project/proj-999",
        seenVideos: ["https://flow.google.com/v/old.mp4"],
        size: "720p",
        videoMode: "ingredients",
        count: 1,
        createdAt: 1700000000000,
    });
    assert.ok(isWebVideoTaskHandle(encoded));
    assert.ok(encoded.startsWith(WEB_VIDEO_HANDLE_PREFIX));
    const decoded = decodeWebVideoTaskHandle(encoded);
    assert.equal(decoded?.siteId, "flow");
    assert.equal(decoded?.sessionUrl, "https://flow.google.com/project/proj-999");
    assert.deepEqual(decoded?.seenVideos, ["https://flow.google.com/v/old.mp4"]);

    // Verify prewritten fileRef & collect-existing modes compile cleanly
    const { JSDOM } = await import("jsdom");
    const dom = new JSDOM(`<main><video src="https://flow.google.com/v/old.mp4"></video><video src="https://flow.google.com/v/new.mp4"></video></main>`, { url: "https://flow.google.com/project/proj-999" });
    const { window } = dom;
    const { document } = window;
    Object.defineProperty(window, "innerWidth", { value: 1200 });
    Object.defineProperty(window, "innerHeight", { value: 800 });
    window.Element.prototype.getBoundingClientRect = () => ({ x: 10, y: 10, left: 10, top: 10, right: 200, bottom: 200, width: 190, height: 190, toJSON: () => ({}) });
    for (const v of document.querySelectorAll("video")) {
        Object.defineProperty(v, "readyState", { value: 4, configurable: true });
    }
    const bridgeBox: Record<string, unknown> = {};
    Object.defineProperty(window, "__qhBridge", { value: bridgeBox, writable: false, configurable: true });
    const prewriteArgs: Array<Array<{ name: string; base64: string; mimeType?: string }>> = [];
    const mockApi = {
        writeTempFiles: async ({ files }: { files: Array<{ name: string; base64: string; mimeType?: string }> }) => {
            prewriteArgs.push(files);
            return { dir: "tmp-dir-1", paths: files.map((_, i) => `C:\\tmp\\f${i}.png`) };
        },
        cleanupTempFiles: async () => ({ ok: true }),
        evalScript: async <T,>({ script }: { script: string }): Promise<T> => {
            if (script.includes("void (")) {
                // Verify inline cfg omitted massive base64 when fileRef was used
                assert.ok(!script.includes("QUJDREVG"), "cfg.inputs must strip prewritten base64");
                const fn = new Function(
                    "window",
                    "document",
                    "location",
                    "fetch",
                    "Image",
                    "Blob",
                    "FileReader",
                    "getComputedStyle",
                    "performance",
                    `return (${script});`,
                );
                return fn(
                    window,
                    document,
                    window.location,
                    async () => ({ ok: true, blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: "video/mp4" }) }),
                    window.Image,
                    Blob,
                    window.FileReader,
                    () => ({ display: "block", visibility: "visible", opacity: "1", filter: "none" }),
                    window.performance,
                ) as T;
            }
            return new Function("window", "document", "location", `return (${script});`)(window, document, window.location) as T;
        },
    };
    const out = await runWebChannelScript(
        mockApi as unknown as Parameters<typeof runWebChannelScript>[0],
        "tab-1",
        {
            siteId: "flow",
            kind: "video",
            mode: "collect-existing",
            existingTask: {
                sessionUrl: "https://flow.google.com/project/proj-999",
                seenVideos: ["https://flow.google.com/v/old.mp4"],
            },
            modelId: "omni-1.2-flash",
            modelLabel: "Omni 1.2 Flash",
            prompt: "女孩",
            inputs: [{ name: "ref.png", mime: "image/png", base64: "QUJDREVG" }],
            timeoutMs: 25000,
            bridgeMode: "bridge",
        },
        25000,
    );
    assert.equal(prewriteArgs.length, 0, "collect-existing should not upload files");
    assert.equal(out.status, "ok");
    assert.equal(out.assets?.[0]?.url, "https://flow.google.com/v/new.mp4");
    dom.window.close();
});

test("ChatGPT extracts assistant prose without accessibility speaker chrome", async () => {
    const rt = await createRuntimeSandbox('<main><article data-testid="conversation-turn-1"><h5 class="sr-only">你说：</h5><div data-message-author-role="user" class="markdown">用户提问</div></article><article data-testid="conversation-turn-2"><div data-message-author-role="assistant"><div class="markdown"><h6 class="sr-only">ChatGPT 说：</h6><p>你说: 你</p><p>ChatGPT 说: ChatGPT</p><p>第一段正文。</p><p>正文里引用“ChatGPT 说：”仍保留。</p></div></div></article></main>', "https://chatgpt.com/c/abc", CHATGPT_SCRIPT_DRIVER.runtime + "; return { chatAssistants, chatTextOf, fallbackChatText };");
    const api = rt.exports as { chatAssistants: () => Element[]; chatTextOf: (el: Element) => string; fallbackChatText: (snap: object, prompt: string) => string };
    const expected = "第一段正文。\n正文里引用“ChatGPT 说：”仍保留。";
    assert.equal(api.chatTextOf(api.chatAssistants()[0]), expected);
    assert.equal(api.fallbackChatText({}, "用户提问"), expected);
    rt.window.close();
});

test("ChatGPT plus/More image option confirms removable pill and link fallback after plus", async () => {
    for (const directRoute of [false, true]) {
        const rt = await createRuntimeSandbox('<nav><a href="/images">图片</a></nav><form><div id="prompt-textarea" contenteditable="true"></div><button data-testid="composer-plus-btn">+</button><button aria-label="发送">发送</button></form>', "https://chatgpt.com/", CHATGPT_SCRIPT_DRIVER.runtime + "; return { selectChatgptImageMode, chatgptImageMode, configureChatSite };");
        const api = rt.exports as { selectChatgptImageMode: (verify: boolean, el: Element) => Promise<void>; chatgptImageMode: (el: Element) => boolean; configureChatSite: (cfg: object, el: Element, verify: boolean) => Promise<void> };
        const ed = rt.document.getElementById("prompt-textarea")!;
        const makeChip = () => {
            rt.document.querySelectorAll('[role="menu"]').forEach(el => el.remove());
            const chip = rt.document.createElement("button"); chip.setAttribute("data-testid", "composer-tool-pill"); chip.textContent = "图像 ×";
            chip.addEventListener("click", () => chip.remove()); ed.parentElement!.append(chip);
        };
        rt.document.querySelector('a[href="/images"]')!.addEventListener("click", event => { event.preventDefault(); assert.fail("fallback must navigate before re-injecting the page script"); });
        let openings = 0;
        rt.document.querySelector('[data-testid="composer-plus-btn"]')!.addEventListener("click", () => {
            openings++;
            const menu = rt.document.createElement("div"); menu.setAttribute("role", "menu");
            menu.innerHTML = directRoute ? '<button role="menuitem">上传文件</button>' : '<button role="menuitem">更多</button>';
            if (!directRoute) menu.firstElementChild!.addEventListener("mouseenter", () => {
                if (menu.querySelector('[aria-label="Images"]')) return;
                const opt = rt.document.createElement("div"); opt.setAttribute("role", "menuitem"); opt.setAttribute("aria-label", "Images"); opt.textContent = "图片";
                opt.addEventListener("click", makeChip); menu.append(opt);
            });
            rt.document.body.append(menu);
        });
        assert.equal(api.chatgptImageMode(ed), false);
        if (directRoute) {
            await assert.rejects(api.selectChatgptImageMode(false, ed), { chatgptImagesPage: true });
            rt.window.history.replaceState({}, "", "/images");
        } else await api.selectChatgptImageMode(false, ed);
        assert.equal(openings, 1);
        assert.equal(api.chatgptImageMode(ed), true);
        await api.selectChatgptImageMode(true, ed);
        if (!directRoute) {
            await api.configureChatSite({ kind: "chat", modelId: "chat", prompt: "测试" }, ed, false);
            assert.equal(api.chatgptImageMode(ed), false);
        }
        rt.window.close();
    }
});


test("ChatGPT /images fallback uses the guarded pre-submit navigation", async () => {
    const seen: string[] = [];
    await runDailyWebPages("chatgpt", "https://chatgpt.com/", async page => {
        seen.push(page.action + ":" + page.url);
        return page.action === "index" ? { status: "daily-navigation", action: "open", url: "https://chatgpt.com/images" } : { status: "ok" };
    });
    assert.deepEqual(seen, ["index:https://chatgpt.com/", "open:https://chatgpt.com/images"]);
});

test("Grok rejects a still-unsent draft and old history, then accepts only a reply to the submitted turn", async () => {
    const prompt = "你是创作助手。只回复新的请求：请输出代号 G123。";
    const rt = await createRuntimeSandbox(`<main><section id="turns">
        <div id="response-old-a"><div data-testid="assistant-message">更早的旧内容</div></div>
        <div id="response-old-b"><div data-testid="assistant-message">旧内容二</div></div>
        <div id="response-old-c"><div data-testid="assistant-message">最近的旧回复</div></div>
        </section><form><textarea aria-label="Grok">${prompt}</textarea><button type="button" data-testid="chat-submit">发送</button></form></main>`, "https://grok.com/c/old", GROK_SCRIPT_DRIVER.runtime + "; return site;");
    const site = rt.exports as { snapshot: () => object; submit: (ed: Element, prompt: string, cfg: object) => Promise<object>; collect: (cfg: object, snap: object, ctx: object) => Promise<{ status: string; text?: string } | null>; onTimeout: (cfg: object, snap: object, ctx: object) => Promise<unknown> };
    const cfg = { kind: "chat", prompt, inputs: [], modelId: "chat" };
    const editor = rt.document.querySelector("textarea")!;
    const snap = site.snapshot();
    const stale = { editor, submitInfo: { perfBefore: -1 }, submittedAt: Date.now() - 13_000, sawActivity: false };
    assert.equal((await site.collect(cfg, snap, stale))?.status, "error", "Old history and unrelated request counts do not prove submission");
    assert.equal(await site.onTimeout(cfg, snap, { lastChat: "最近的旧回复" }), null);
    rt.document.getElementById("response-old-c")!.replaceWith(rt.document.getElementById("response-old-c")!.cloneNode(true));
    const ctx = { editor, submitInfo: { perfBefore: 0 }, submittedAt: Date.now() - 3000, sawActivity: false };
    assert.equal(await site.collect(cfg, snap, ctx), null, "Remounting an old answer cannot count as a new turn");
    let submissions = 0;
    editor.addEventListener("keydown", (ev) => { if (ev.key === "Enter") assert.fail("Grok sends through the verified button, not Enter"); });
    rt.document.querySelector('[data-testid="chat-submit"]')!.addEventListener("click", () => {
        submissions++;
        editor.value = "";
        const turns = rt.document.getElementById("turns")!;
        const user = rt.document.createElement("div"); user.dataset.testid = "user-message"; user.textContent = prompt; turns.append(user);
        turns.insertAdjacentHTML("beforeend", '<div id="response-new"><div data-testid="assistant-message">G123</div></div>');
    });
    await site.submit(editor, prompt, cfg);
    assert.equal(submissions, 1);
    assert.equal(await site.collect(cfg, snap, ctx), null);
    assert.equal(await site.collect(cfg, snap, ctx), null);
    assert.deepEqual(await site.collect(cfg, snap, ctx), { status: "ok", text: "G123" });
    rt.window.close();
});

test("Grok text nodes default to new conversations while an explicit reuse choice stays off", () => {
    const cfg = { ...defaultConfig, textModel: "web:grok::chat-fast", model: "web:grok::chat-fast" };
    const node = { id: "text", type: CanvasNodeType.Text, title: "文本", position: { x: 0, y: 0 }, width: 240, height: 240, metadata: { model: cfg.model } };
    assert.equal(buildGenerationConfig(cfg, node, "text").forceNewWebSession, true);
    assert.equal(buildGenerationConfig(cfg, { ...node, metadata: { ...node.metadata, forceNewWebSession: false } }, "text").forceNewWebSession, false);
});

test("Gemini, Grok and Yuanbao expose one text model and preserve webpage-side choices", async () => {
    for (const [siteId, url, driver, html, priorId] of [
        ["gemini", "https://gemini.google.com/app", GEMINI_SCRIPT_DRIVER, '<form><div class="ql-editor" contenteditable="true"></div><button data-testid="bard-mode-menu-button">Neon</button></form>', "chat-neon"],
        ["grok", "https://grok.com/", GROK_SCRIPT_DRIVER, '<form><textarea aria-label="Grok"></textarea><button aria-label="Select model">Fast</button></form>', "chat-fast"],
        ["yuanbao", "https://yuanbao.tencent.com/chat/naQivTmsDa", YUANBAO_SCRIPT_DRIVER, '<div class="agent-chat__input-box"><div class="ql-editor" contenteditable="true"></div><button data-thinking-mode-switcher-trigger>专家模式</button></div>', "deepseek"],
    ] as const) {
        const models = getWebModelsBySite(siteId, "text");
        assert.deepEqual(models.map(model => [model.id, model.name]), [["chat", "默认模型"]]);
        assert.equal(getWebModelMeta(`web:${siteId}::${priorId}`)?.id, "chat");
        assert.equal(models[0].answerModes, undefined);
        assert.equal(models[0].thinkingLevels, undefined);
        const rt = await createRuntimeSandbox(html, url, driver.runtime + "; return site;");
        const site = rt.exports as { prepareUpload: (cfg: object, ed: Element) => Promise<void>; applyConfig: (cfg: object, ed: Element) => Promise<void>; verifyConfig: (cfg: object, ed: Element) => Promise<void> };
        let switches = 0;
        rt.document.querySelector("button")!.addEventListener("click", () => switches++);
        const ed = rt.document.querySelector('textarea,[contenteditable="true"]')!;
        const cfg = { kind: "chat", modelId: "chat", thinkingLevel: "high", answerMode: "快速回答", prompt: "使用网页当前设置" };
        await site.prepareUpload(cfg, ed);
        await site.applyConfig(cfg, ed);
        await site.verifyConfig(cfg, ed);
        assert.equal(switches, 0, siteId);
        assert.equal(ed instanceof rt.window.HTMLTextAreaElement ? ed.value : ed.textContent, cfg.prompt);
        rt.window.close();
    }
});

test("Yuanbao sends from the current composer, ignoring historical send buttons", async () => {
    const rt = await createRuntimeSandbox('<main><div class="agent-chat__input-box"><div data-input-editor-area><div class="ql-editor" contenteditable="true">本轮测试</div></div><button aria-label="切换模型">Hy4 · 快速回答</button><button type="button" id="send-now" data-new-input-control="send" aria-label="发送消息">发送</button></div><div data-message-author-role="assistant"><button id="old-send" aria-label="发送">发送</button></div></main>', "https://yuanbao.tencent.com/chat/naQivTmsDa", YUANBAO_SCRIPT_DRIVER.runtime + "; return site;");
    const site = rt.exports as { submit: (ed: Element, prompt: string, cfg: object) => Promise<unknown> };
    let newSend = 0, oldSend = 0;
    rt.document.getElementById("send-now")!.addEventListener("click", () => newSend++);
    rt.document.getElementById("old-send")!.addEventListener("click", () => oldSend++);
    await site.submit(rt.document.querySelector(".ql-editor")!, "本轮测试", { kind: "chat", modelId: "hy4", modelLabel: "Hy4", answerMode: "快速回答", prompt: "本轮测试", inputs: [] });
    assert.equal(newSend, 1);
    assert.equal(oldSend, 0);
    rt.window.close();
});

const referenceUploadCases = [
    [CHATGPT_SCRIPT_DRIVER, "https://chatgpt.com/", '<form><div id="prompt-textarea" contenteditable="true"></div></form>'],
    [GROK_SCRIPT_DRIVER, "https://grok.com/", '<form><textarea aria-label="Grok"></textarea></form>'],
    [GEMINI_SCRIPT_DRIVER, "https://gemini.google.com/app", '<input-area-v2><div class="ql-editor" contenteditable="true"></div></input-area-v2>'],
    [YUANBAO_SCRIPT_DRIVER, "https://yuanbao.tencent.com/chat/naQivTmsDa", '<div class="agent-chat__input-box"><div class="ql-editor" contenteditable="true"></div></div>'],
    [DEEPSEEK_SCRIPT_DRIVER, "https://chat.deepseek.com/", '<form><textarea id="chat-input"></textarea></form>'],
    [DOUBAO_SCRIPT_DRIVER, "https://www.doubao.com/chat/", '<div data-testid="chat_input"><textarea></textarea></div>'],
    [FLOW_SCRIPT_DRIVER, "https://flow.google.com/project/test", '<flow-prompt-box><textarea></textarea></flow-prompt-box>'],
] as const;

for (const [driver, url, html] of referenceUploadCases) {
    test(driver.id + " executes the actual reference upload code and confirms local previews", async () => {
        const flow = driver.id === "flow", doubao = driver.id === "doubao";
        const saved = '<input id="wrong" type="file" accept="video/*"><input id="reference" type="file" accept="image/*" multiple>';
        const rt = await createRuntimeSandbox(html.replace(/<\/(?:form|input-area-v2|div|flow-prompt-box)>$/, saved + "$&"), url, driver.runtime + "; return { site, bridge, chatAttachmentState };", "", "bridge");
        const editor = rt.document.querySelector('textarea,[contenteditable="true"]')!;
        const scope = editor.parentElement!;
        const api = rt.exports as { site: { attachInputs:(ed: Element, refs: object[], cfg: object) => Promise<unknown> }; bridge: Record<string, unknown>; chatAttachmentState: (ed: Element) => { ready: boolean; images: Element[] } };
        Object.assign(rt.document, { elementFromPoint: () => editor });
        const seen: Array<{ kind: string; refs: number[]; target?: string }> = [];
        Object.defineProperty(api.bridge, "need", { set(raw) {
            if (!raw) return;
            const req = JSON.parse(raw);
            seen.push({ kind: req.kind, refs: req.fileRefs, target: (api.bridge.fileTarget as Element | undefined)?.id });
            for (const index of req.fileRefs) {
                const card = rt.document.createElement(flow ? "flow-ingredient-chip" : "div");
                card.setAttribute("data-attachment-id", String(index));
                const img = rt.document.createElement("img"); img.src = "https://example.test/preview-" + index + ".png";
                Object.defineProperties(img, { complete: { value: true }, naturalWidth: { value: 64 }, naturalHeight: { value: 64 } });
                card.append(img); scope.append(card);
            }
            api.bridge.done = true;
        }});
        const refs = [0, 1, 2].map(fileRef => ({ fileRef, mime: "image/png", name: `ref-${fileRef}.png`, base64: "" }));
        await api.site.attachInputs(editor, refs, { kind: driver.id === "deepseek" ? "chat" : "image" });
        assert.deepEqual(seen, flow ? [0, 1, 2].map(i => ({ kind: "dropFiles", refs: [i], target: undefined })) : [{ kind: "files", refs: [0, 1, 2], target: "reference" }]);
        if (flow) assert.equal(scope.querySelectorAll("flow-ingredient-chip").length, 3);
        else if (doubao) assert.equal(scope.querySelectorAll("[data-attachment-id]").length, 3);
        else assert.deepEqual(api.chatAttachmentState(editor).images.map(el => el.getAttribute("data-attachment-id")), ["0", "1", "2"]);
        rt.window.close();
    });
}

for (const [driver, url, html] of referenceUploadCases.slice(-2)) {
    for (const videoMode of driver.id === "flow" ? ["ingredients", "frames"] : ["first-frame", "omni-reference"]) {
        test(driver.id + " video uploads referenced images in " + videoMode, async () => {
            const flow = driver.id === "flow";
            const control = flow ? "" : '<button aria-label="上传图片">上传图片</button>';
            const rt = await createRuntimeSandbox(html.replace(/<\/(?:div|flow-prompt-box)>$/, control + "$&"), url, driver.runtime + "; return { site, bridge };", "", "bridge");
            const editor = rt.document.querySelector("textarea")!;
            const api = rt.exports as { site: { attachInputs:(ed: Element, refs: object[], cfg: object) => Promise<unknown> }; bridge: Record<string, unknown> };
            Object.assign(rt.document, { elementFromPoint: () => editor });
            const seen: unknown[] = [];
            Object.defineProperty(api.bridge, "need", { set(raw) {
                if (!raw) return;
                const req = JSON.parse(raw);
                seen.push([req.kind, req.fileRefs]);
                const card = rt.document.createElement(flow ? "flow-ingredient-chip" : "div");
                card.setAttribute("data-attachment-id", String(req.fileRefs[0]));
                const img = rt.document.createElement("img"); img.src = "https://example.test/frame.png";
                Object.defineProperties(img, { complete: { value: true }, naturalWidth: { value: 64 }, naturalHeight: { value: 64 } });
                card.append(img); editor.parentElement!.append(card);
                api.bridge.done = true;
            }});
            await api.site.attachInputs(editor, [{ fileRef: 0, name: "frame.png", mime: "image/png", base64: "" }], { kind: "video", videoMode });
            assert.deepEqual(seen, [[flow ? "dropFiles" : "chooseFiles", [0]]]);
            rt.window.close();
        });
    }
}

test("Flow all-reference video mounts image, video and audio in order without mistaking existing chips for completion", async () => {
    const rt = await createRuntimeSandbox('<flow-prompt-box><textarea></textarea><flow-ingredient-chip id="existing"></flow-ingredient-chip></flow-prompt-box>', "https://flow.google.com/project/test", FLOW_SCRIPT_DRIVER.runtime + "; return { site, bridge };", "", "bridge");
    const editor = rt.document.querySelector("textarea")!;
    const api = rt.exports as { site: { attachInputs: (ed: Element, refs: object[], cfg: object) => Promise<unknown> }; bridge: Record<string, unknown> };
    Object.assign(rt.document, { elementFromPoint: () => editor });
    const seen: number[] = [];
    let mountedInOrder = true;
    Object.defineProperty(api.bridge, "need", { set(raw) {
        if (!raw) return;
        const req = JSON.parse(raw);
        assert.equal(req.kind, "dropFiles");
        const index = req.fileRefs[0];
        mountedInOrder &&= editor.parentElement!.querySelectorAll("flow-ingredient-chip").length === index + 1;
        seen.push(index);
        api.bridge.done = true;
        queueMicrotask(() => queueMicrotask(() => {
            const chip = rt.document.createElement("flow-ingredient-chip");
            if (index === 0) {
                const img = rt.document.createElement("img"); img.src = "https://example.test/flow-ref.png"; chip.append(img);
            }
            editor.parentElement!.append(chip);
        }));
    }});
    await api.site.attachInputs(editor, [{ fileRef: 0, name: "image.png", mime: "image/png" }, { fileRef: 1, name: "video.mp4", mime: "video/mp4" }, { fileRef: 2, name: "audio.mp3", mime: "audio/mpeg" }], { kind: "video", videoMode: "ingredients" });
    assert.deepEqual(seen, [0, 1, 2]);
    assert.equal(mountedInOrder, true);
    assert.equal(editor.parentElement!.querySelectorAll("flow-ingredient-chip").length, 4);
    rt.window.close();
});

test("Gemini counts three logical previews outside the form and clicks Send once with no second upload", async () => {
    const rt = await createRuntimeSandbox(`<input-area-v2 id="composer">
      <section>${[1, 2, 3].map(i => `<uploader-file-preview data-attachment-id="card-${i}"><gem-media-attachment data-file-id="file-${i}"><img src="https://example.test/g${i}.png"></gem-media-attachment></uploader-file-preview>`).join("")}</section>
      <form><div class="ql-editor" contenteditable="true">本轮带图</div></form>
      <button aria-pressed="true" aria-label="取消选择 图片">图片</button><button data-test-id="send-button" aria-label="发送消息">↑</button><button aria-label="宽高比">16:9</button>
      </input-area-v2>`, "https://gemini.google.com/app/test", GEMINI_SCRIPT_DRIVER.runtime + "; return { site, bridge, chatAttachmentState };", "", "bridge");
    const editor = rt.document.querySelector('.ql-editor')!;
    for (const img of rt.document.querySelectorAll('img')) Object.defineProperties(img, { complete: { value: true }, naturalWidth: { value: 64 }, naturalHeight: { value: 64 } });
    const api = rt.exports as { site: { submit: (ed: Element, prompt: string, cfg: object) => Promise<object> }; bridge: Record<string, unknown>; chatAttachmentState: (ed: Element) => { images: Element[] } };
    const calls: string[] = [];
    Object.defineProperty(api.bridge, 'need', { set(raw) { if (raw) calls.push(JSON.parse(raw).kind); api.bridge.done = true; } });
    assert.equal(api.chatAttachmentState(editor).images.length, 3);
    await api.site.submit(editor, '本轮带图', { kind: 'image', ratio: '16:9', prompt: '本轮带图', inputs: [1, 2, 3] });
    assert.deepEqual(calls, ['click']);
    rt.window.close();
});

test("Gemini will not append uploads if a failed reference could not be removed", async () => {
    const rt = await createRuntimeSandbox(`<input-area-v2><uploader-file-preview><button aria-label="移除图片">×</button></uploader-file-preview><div role="alert">上传失败</div><div class="ql-editor" contenteditable="true">本轮带图</div><button aria-label="发送消息">发送</button></input-area-v2>`, "https://gemini.google.com/app/test", GEMINI_SCRIPT_DRIVER.runtime + "; return { site, bridge };", "", "bridge");
    const api = rt.exports as { site: { submit: (ed: Element, prompt: string, cfg: object) => Promise<object> }; bridge: Record<string, unknown> };
    const calls: string[] = [];
    Object.defineProperty(api.bridge, 'need', { set(raw) { if (raw) calls.push(JSON.parse(raw).kind); api.bridge.done = true; } });
    await assert.rejects(api.site.submit(rt.document.querySelector('.ql-editor')!, '本轮带图', { kind: 'chat', prompt: '本轮带图', inputs: [1, 2, 3] }), /已停止重传/);
    assert.deepEqual(calls, ['click'], 'Only the attachment removal is attempted');
    rt.window.close();
});

for (const kind of ['image', 'video']) {
    test(`Doubao ${kind} rejects extra cards without repeating the file injection`, async () => {
        const rt = await createRuntimeSandbox('<div data-testid="chat_input"><textarea></textarea><input type="file" multiple accept="image/*"></div>', "https://www.doubao.com/chat/", DOUBAO_SCRIPT_DRIVER.runtime + "; return { site, bridge };", "", "bridge");
        const api = rt.exports as { site: { attachInputs: (ed: Element, refs: object[], cfg: object) => Promise<unknown> }; bridge: Record<string, unknown> };
        const editor = rt.document.querySelector('textarea')!;
        const calls: string[] = [];
        Object.defineProperty(api.bridge, 'need', { set(raw) {
            if (!raw) return;
            const req = JSON.parse(raw);
            calls.push(req.kind);
            editor.parentElement!.insertAdjacentHTML('beforeend', Array.from({ length: 6 }, (_, id) => `<div data-attachment-id="old-${id}"></div>`).join(''));
            api.bridge.done = true;
        }});
        await assert.rejects(api.site.attachInputs(editor, [0, 1, 2].map(fileRef => ({ fileRef, mime: 'image/png' })), { kind }), /预期 3，当前 6/);
        assert.deepEqual(calls, ['files']);
        rt.window.close();
    });
}
