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
    isWebChannelModel,
} = await import("../src/services/web-channels/catalog");
const { useWebChannelStore, isWebModelReady } = await import("../src/stores/use-web-channel-store");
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
        store.setSiteLoginStatus(site.id, "unknown", undefined);
    }
}

test("catalog registers all 6 fixed sites and round-trips web:<siteId>::<modelId>", () => {
    resetSites();
    assert.deepEqual(WEB_SITES.map((s) => s.id), ["flow", "doubao", "deepseek", "grok", "chatgpt", "gemini"]);
    const encoded = encodeWebChannelModel("doubao", "seedream-5.5");
    assert.equal(encoded, "web:doubao::seedream-5.5");
    assert.equal(isWebChannelModel(encoded), true);
    assert.deepEqual(decodeWebChannelModel(encoded), { siteId: "doubao", modelId: "seedream-5.5" });
    assert.equal(getWebModelMeta(encoded)?.name, "Seedream 5.5");
    assert.equal(decodeWebChannelModel("web:unknown::foo"), null);
    assert.equal(isWebChannelModel("routerapi::seedance-2.0"), false);
    assert.deepEqual(getWebSitesByCapability("audio"), []);
    assert.deepEqual(getWebSitesByCapability("video").map((s) => s.id), ["flow", "doubao"]);
});

test("web models isolate video duration & resolution from identically-named API models", () => {
    resetSites();
    assert.deepEqual(videoDurationRangeForModel("seedance-2.0", "routerapi"), { min: 4, max: 15 });
    assert.deepEqual(videoDurationRangeForModel("web:doubao::seedance-2.0"), { min: 5, max: 10 });
    assert.deepEqual(videoResolutionStopsForModel("seedance-2.0", "routerapi").map((s) => s.value), ["720"]);
    assert.deepEqual(videoResolutionStopsForModel("web:doubao::seedance-2.0").map((s) => s.value), ["720", "1080"]);
    assert.deepEqual(videoDurationRangeForModel("web:flow::veo-3-fast"), { min: 8, max: 8 });
});

test("config store honors web login state, disable switch, and includeWeb: false exclusion", () => {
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

    useWebChannelStore.getState().setSiteLoginStatus("doubao", "logged-in", "test-user");
    assert.equal(isWebModelReady(modelId), true);
    assert.equal(ready(defaultConfig, modelId), true);
    assert.equal(selectableModelsByCapability(defaultConfig, "image").includes(modelId), true);
    assert.equal(selectableModelsByCapability(defaultConfig, "image", { includeWeb: false }).includes(modelId), false);

    useWebChannelStore.getState().setSiteEnabled("doubao", false);
    assert.equal(ready(defaultConfig, modelId), false);
    assert.equal(selectableModelsByCapability(defaultConfig, "image").includes(modelId), false);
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
