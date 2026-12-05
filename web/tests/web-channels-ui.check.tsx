import assert from "node:assert/strict";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { App } from "antd";
import { ModelPicker } from "../src/components/model-picker";
import { CanvasNode } from "../src/components/canvas/canvas-node";
import { CanvasGroupColorToolbar } from "../src/components/canvas/canvas-node-hover-toolbar";
import { appendGenerationVersion, beginGenerationHistory, selectGenerationVersion } from "../src/lib/canvas/canvas-generation-history";
import { CanvasBrowserLayer } from "../src/components/canvas/canvas-browser-layer";
import { TextPresetToolBar, WebChannelChatControls, WebChannelUnifiedImageControls } from "../src/components/canvas/web-channel-param-controls";
import { getWebModelMeta } from "../src/services/web-channels/catalog";
import { CanvasConfigNodePanel } from "../src/components/canvas/canvas-config-node-panel";
import { CanvasVideoNodePanel } from "../src/components/canvas/canvas-video-node-panel";
import { characterRecipeNodeDefinition } from "../src/components/canvas/nodes/character-recipe-node";
import { dxosNodeDefinitions } from "../src/components/canvas/nodes/dxos-workflow-nodes";
import { canvasThemes } from "../src/lib/canvas-theme";
import { CONCURRENT_TYPE } from "../src/lib/canvas/dxos-table";
import { hasResumableVideoTask } from "../src/lib/canvas/canvas-generation-helpers";
import { probeSiteLogin } from "../src/services/web-channels/bridge";
import { CHATGPT_COMPOSE_PROMPT, DEFAULT_PRESET_TEXT, PROMPT_COMPOSE_TEXT } from "../src/services/web-channels/prompts";
import { requestGeneration, requestImageQuestion } from "../src/services/api/image";
import { requestVideoGeneration } from "../src/services/api/video";
import type { BlinkflowBrowserApi, WebBrowserTabSnapshot } from "../src/services/web-channels/types";
import { defaultConfig, type AiConfig } from "../src/stores/use-config-store";
import { useWebChannelStore } from "../src/stores/use-web-channel-store";
import { CanvasNodeType } from "../src/types/canvas";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
if (typeof window !== "undefined") {
    globalThis.Event = window.Event;
    globalThis.CustomEvent = window.CustomEvent;
    globalThis.MutationObserver = window.MutationObserver;
    if (!globalThis.ResizeObserver) {
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        } as typeof ResizeObserver;
    }
    if (!window.PointerEvent) {
        (window as unknown as { PointerEvent?: typeof MouseEvent }).PointerEvent = window.MouseEvent;
    }
    (globalThis as Record<string, unknown>).NodeFilter = window.NodeFilter;
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 25));

async function clickEl(el: Element) {
    await act(async () => {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
        await tick();
    });
}

async function main() {
    // 1. Verify hasResumableVideoTask supports both relay API and persisted "web" video tasks.
    const baseVid = {
        id: "v1",
        type: CanvasNodeType.Video,
        title: "v",
        position: { x: 0, y: 0 },
        width: 300,
        height: 200,
    };
    assert.equal(hasResumableVideoTask({ ...baseVid, metadata: { videoTaskId: "w1", videoTaskProvider: "web" } }), true);
    assert.equal(hasResumableVideoTask({ ...baseVid, metadata: { videoTaskId: "o1", videoTaskProvider: "openai" } }), true);
    console.log("PASS hasResumableVideoTask includes web & relay video tasks");

    // 2. Test Split Two-Column ModelPicker UI.
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    const apiConfig: AiConfig = {
        ...defaultConfig,
        channels: [
            {
                id: "relay-a",
                name: "中转站A",
                baseUrl: "https://relay-a.example.com",
                apiKey: "sk-test",
                apiFormat: "openai",
                models: [
                    { name: "gpt-image-1", capability: "image" },
                    { name: "gpt-5", capability: "text" },
                ],
            },
        ],
    };

    let selectedModel = "relay-a::gpt-image-1";
    await act(async () => {
        root.render(
            <ModelPicker
                groupByChannel="list"
                config={apiConfig}
                capability="image"
                value={selectedModel}
                onChange={(next) => {
                    selectedModel = next;
                }}
            />,
        );
        await tick();
    });

    const trigger = host.querySelector("button.canvas-composer-model-picker")!;
    assert.ok(trigger, "ModelPicker trigger must exist");
    await clickEl(trigger);

    const menu = document.querySelector("[data-channel-model-menu]")!;
    assert.ok(menu, "Split ModelPicker popover must open");
    assert.ok(menu.querySelector('[data-source-api="relay-a"]'), "Upper section must show configured API relay");
    const doubaoBtn = menu.querySelector<HTMLElement>('[data-source-web="doubao"]')!;
    assert.ok(doubaoBtn, "Lower section must fixedly show capability-matching web site Doubao");
    assert.equal(doubaoBtn.getAttribute("data-logged-in"), "false");
    assert.equal(menu.querySelector('[data-source-web="deepseek"]'), null, "DeepSeek does not support image so must be filtered out");

    await clickEl(doubaoBtn);
    assert.equal(useWebChannelStore.getState().browserOpen, true, "Clicking logged-out site must open canvas browser");
    assert.equal(useWebChannelStore.getState().pendingSiteOpen?.siteId, "doubao");

    useWebChannelStore.setState({ browserOpen: false, pendingSiteOpen: null });
    useWebChannelStore.getState().setSiteLoginStatus("doubao", "logged-in", "demo-account");
    await act(async () => {
        await tick();
    });

    await clickEl(trigger);
    const menu2 = document.querySelector("[data-channel-model-menu]")!;
    const doubaoLoggedBtn = menu2.querySelector<HTMLElement>('[data-source-web="doubao"]')!;
    assert.equal(doubaoLoggedBtn.getAttribute("data-logged-in"), "true");
    await clickEl(doubaoLoggedBtn);

    const seedreamItem = menu2.querySelector<HTMLElement>('[data-model-id="web:doubao::seedream-5.5"]')!;
    assert.ok(seedreamItem, "Selecting logged-in Doubao must expand Seedream 5.5 in right pane");
    assert.equal(menu2.querySelector('[data-model-id="relay-a::gpt-image-1"]'), null, "Right pane must show ONLY the selected source models");
    await clickEl(seedreamItem);
    assert.equal(selectedModel, "web:doubao::seedream-5.5");

    await act(async () => {
        root.unmount();
    });
    host.remove();
    console.log("PASS Split two-column ModelPicker (API/Web separation, logged-out click -> browser, logged-in -> right models)");

    // 3. End-to-end mocked Electron browser __qhBridge pipeline (Text, Image, Video, Agent guard, CAPTCHA pause, AutoRotate).
    useWebChannelStore.getState().setSiteLoginStatus("deepseek", "logged-in");
    useWebChannelStore.getState().setSiteLoginStatus("flow", "logged-in");

    // 3a. Agent mode MUST reject web models.
    await assert.rejects(
        requestImageQuestion(
            { ...apiConfig, model: "web:deepseek::chat" },
            [{ role: "user", content: "hi" }],
            () => {},
            { agent: true },
        ),
        /中转站 API/,
    );
    console.log("PASS Canvas AI Assistant (agent: true) rejects web channel models");

    const tabs: WebBrowserTabSnapshot[] = [];
    const taskToggleCalls: Array<{ tabId: string; active: boolean }> = [];
    const cdpCalls: Array<{ tabId: string; action: string; text?: string }> = [];
    let expectedTextRun: { siteId: string; system: string; prompt: string; count: number } | undefined;
    let mockMode: "preset-text" | "deepseek-text" | "doubao-image" | "flow-video" | "captcha" | "autorotate" = "deepseek-text";
    let pollStep = 0;

    const mockApi: BlinkflowBrowserApi = {
        openTab: async (payload) => {
            const snap: WebBrowserTabSnapshot = {
                tabId: payload.tabId,
                siteId: payload.siteId || "",
                profileKey: payload.profileKey || "default",
                url: payload.url || "https://example.com",
                title: payload.siteId || "tab",
                loading: false,
                canGoBack: false,
                canGoForward: false,
                zoomFactor: 1,
                activeTasks: 0,
            };
            tabs.push(snap);
            return snap;
        },
        closeTab: async () => true,
        listTabs: async () => [...tabs],
        setLayout: async () => ({ ok: true }),
        navigate: async ({ tabId, url }) =>
            tabs.find((t) => t.tabId === tabId) || {
                tabId,
                siteId: "",
                profileKey: "default",
                url,
                title: "",
                loading: false,
                canGoBack: false,
                canGoForward: false,
                zoomFactor: 1,
                activeTasks: 0,
            },
        control: async ({ tabId }) => tabs.find((t) => t.tabId === tabId)!,
        setTaskActive: async ({ tabId, active }) => {
            taskToggleCalls.push({ tabId, active });
            return { ok: true, activeTasks: active ? 1 : 0 };
        },
        evalScript: async <T,>({ tabId, script }: { tabId: string; script: string }): Promise<T> => {
            if (script.includes("readyState") && script.includes("hasBody")) {
                assert.equal(taskToggleCalls.findLast(call => call.tabId === tabId)?.active, true, "Cold-start layout must stay live before the first readiness check");
                return { href: "https://www.doubao.com/chat/", readyState: "complete", hasBody: true } as T;
            }
            if (script.includes("discover = (pats)")) {
                return JSON.stringify({ loggedIn: true, status: "logged-in", identity: "tester" }) as T;
            }
            if (script.includes("__qhRunToken =")) {
                pollStep = 0;
                if (mockMode === "preset-text" && expectedTextRun) {
                    const cfg = JSON.parse(script.match(/const cfg = (\{[^\n]*\});/)![1]);
                    assert.equal(cfg.siteId, expectedTextRun.siteId);
                    assert.equal(cfg.kind, "chat");
                    assert.equal(cfg.inputs.length, expectedTextRun.count);
                    assert.ok(cfg.prompt.includes(expectedTextRun.system));
                    assert.ok(cfg.prompt.includes(expectedTextRun.prompt));
                }
                if (mockMode === "deepseek-text") {
                    assert.ok(script.includes('"kind":"chat"'), "Text capability must map to 'chat' in injected site script payload");
                }
                return { ok: true } as T;
            }
            if (script.includes("const d = Object.getOwnPropertyDescriptor(window, '__qhBridge')")) {
                pollStep += 1;
                if (pollStep === 1 && (mockMode === "deepseek-text" || mockMode === "doubao-image")) {
                    return {
                        state: "need",
                        need: JSON.stringify({ kind: "type", text: mockMode === "deepseek-text" ? "写一句诗" : "一只戴眼镜的橘猫" }),
                    } as T;
                }
                if (mockMode === "preset-text" && expectedTextRun) {
                    if (pollStep === 1 && expectedTextRun.count) return { state: "need", need: JSON.stringify({ kind: "files", files: Array.from({ length: expectedTextRun.count }, (_, i) => ({ name: i + ".png", mime: "image/png", base64: "iVBORw0KGgo=" })) }) } as T;
                    return { state: "result", result: JSON.stringify({ status: "ok", text: "测试正文" }) } as T;
                }
                if (mockMode === "deepseek-text") {
                    return {
                        state: "result",
                        result: JSON.stringify({
                            status: "ok",
                            text: "正在输出：完整回答",
                            dailySessionUrl: "https://chat.deepseek.com/a/chat/s/day-1",
                        }),
                    } as T;
                }
                if (mockMode === "doubao-image") {
                    return {
                        state: "result",
                        result: JSON.stringify({
                            status: "ok",
                            assets: [{ url: "https://cdn.doubao.com/new-generated.png", mime: "image/png" }],
                        }),
                    } as T;
                }
                if (mockMode === "flow-video") {
                    return {
                        state: "result",
                        result: JSON.stringify({
                            status: "ok",
                            assets: [{ url: "https://labs.google/new-veo3.mp4", mime: "video/mp4" }],
                        }),
                    } as T;
                }
                if (mockMode === "captcha") {
                    return {
                        state: "result",
                        result: JSON.stringify({
                            status: "needs-verify",
                            message: "触发 Cloudflare 人机验证",
                        }),
                    } as T;
                }
                if (mockMode === "autorotate") {
                    const tab = tabs.find((t) => t.tabId === tabId);
                    if (tab?.profileKey === "flow-default") {
                        return {
                            state: "result",
                            result: JSON.stringify({
                                status: "error",
                                message: "积分不足（quota exceeded）",
                            }),
                        } as T;
                    }
                    return {
                        state: "result",
                        result: JSON.stringify({
                            status: "ok",
                            assets: [{ url: "https://labs.google/rotated-image.png", mime: "image/png" }],
                        }),
                    } as T;
                }
            }
            return true as T;
        },
        cdpInput: async (payload) => {
            cdpCalls.push({ tabId: payload.tabId, action: payload.action, text: payload.text });
            return { ok: true };
        },
        writeTempFiles: async ({ files }) => ({ dir: "temp", paths: files.map((_, i) => `temp/${i + 1}-ref.png`) }),
        cleanupTempFiles: async () => ({ ok: true }),
        armDownload: async () => ({ captureId: "cap-1" }),
        waitDownload: async () => ({ ok: true, filename: "out.png", mimeType: "image/png", dataBase64: "iVBORw0KGgo=", bytes: 8 }),
        cancelDownload: async () => ({ ok: true }),
        sessionFetch: async ({ url }) => {
            if (url.endsWith(".mp4")) {
                return { ok: true, status: 200, mimeType: "video/mp4", dataBase64: "AAAAIGZ0eXBpc29t", bytes: 12 };
            }
            return { ok: true, status: 200, mimeType: "image/png", dataBase64: "iVBORw0KGgo=", bytes: 8 };
        },
        checkCookies: async () => ({ cookieCount: 3, hasAuthCookie: true }),
        onTabEvent: () => () => {},
    };
    window.blinkflowBrowser = mockApi;

    // 3c. Streaming Text via DeepSeek web channel (__qhBridge + CDP type)
    mockMode = "deepseek-text";
    const deltas: string[] = [];
    const textResult = await requestImageQuestion(
        { ...apiConfig, model: "web:deepseek::chat" },
        [{ role: "user", content: "写一句诗" }],
        (d) => deltas.push(d),
    );
    assert.equal(textResult, "正在输出：完整回答");
    assert.ok(deltas.includes("正在输出：完整回答"));
    assert.ok(cdpCalls.some((c) => c.action === "type" && c.text === "写一句诗"), "Must deliver native CDP type via __qhBridge");
    assert.equal(taskToggleCalls[0]?.active, true);
    assert.equal(taskToggleCalls[taskToggleCalls.length - 1]?.active, false);
    console.log("PASS Text node -> DeepSeek __qhBridge CDP pipeline & throttling restore");

    mockMode = "preset-text";
    for (const [siteId, modelId] of [["doubao", "chat-fast"], ["deepseek", "chat"], ["grok", "chat"], ["chatgpt", "chat"], ["gemini", "chat"], ["yuanbao", "hy4"]] as const) {
        useWebChannelStore.getState().setSiteLoginStatus(siteId, "logged-in");
        for (const [system, count] of [[DEFAULT_PRESET_TEXT.optimize, 0], [DEFAULT_PRESET_TEXT.translate, 0], [DEFAULT_PRESET_TEXT.describe, 1], [PROMPT_COMPOSE_TEXT, 3]] as const) {
            expectedTextRun = { siteId, system: siteId === "chatgpt" && system === PROMPT_COMPOSE_TEXT ? CHATGPT_COMPOSE_PROMPT : system, prompt: "测试参考内容", count };
            const callsBefore = cdpCalls.filter((c) => c.action === "set-files").length;
            const answer = await requestImageQuestion({ ...apiConfig, model: "web:" + siteId + "::" + modelId, systemPrompt: system }, [{ role: "user", content: [{ type: "text", text: expectedTextRun.prompt }, ...Array.from({ length: count }, () => ({ type: "image_url" as const, image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }))] }], () => {});
            assert.equal(answer, "测试正文");
            assert.equal(cdpCalls.filter((c) => c.action === "set-files").length - callsBefore, count ? 1 : 0);
        }
    }
    expectedTextRun = undefined;
    console.log("PASS Six text-capable channels: preset system prompts, 0/1/3 references and chat-mode native bridge payloads");

    // 3d. Image generation via Doubao web channel
    mockMode = "doubao-image";
    const images = await requestGeneration({ ...apiConfig, model: "web:doubao::seedream-5.5", count: "1" }, "一只戴眼镜的橘猫");
    assert.equal(images.length, 1);
    assert.ok(images[0].dataUrl.startsWith("data:image/png;base64,"));
    console.log("PASS Image node -> Doubao __qhBridge capture & sessionFetch");

    // 3e. Video generation via Google Flow web channel (returns real MP4 blob)
    mockMode = "flow-video";
    const video = await requestVideoGeneration({ ...apiConfig, model: "web:flow::veo-3.1-fast" }, "海浪拍打礁石");
    assert.ok(video.blob instanceof Blob);
    assert.equal(video.mimeType, "video/mp4");
    console.log("PASS Video node -> Google Flow __qhBridge & MP4 Blob capture");

    // 3f. Multi-account autoRotate rotates from quota-exhausted account to backup account
    const flowAcc2 = useWebChannelStore.getState().addSiteAccount("flow", "备用号");
    useWebChannelStore.getState().setSiteLoginStatus("flow", "logged-in", "backup@example.com", flowAcc2.profileKey);
    useWebChannelStore.getState().setSiteAutoRotate("flow", true);
    mockMode = "autorotate";
    const rotatedImages = await requestGeneration({ ...apiConfig, model: "web:flow::nano-banana-2.1", count: "1" }, "sunset");
    assert.equal(rotatedImages.length, 1);
    assert.equal(useWebChannelStore.getState().sites.flow.accounts[0].status, "quota");
    assert.equal(useWebChannelStore.getState().sites.flow.accounts[1].status, "logged-in");
    useWebChannelStore.getState().setSiteAutoRotate("flow", false);
    useWebChannelStore.getState().removeSiteAccount("flow", flowAcc2.profileKey);
    console.log("PASS Multi-account autoRotate recovers seamlessly from quota failure");

    // 3g. CAPTCHA / verification gate pauses and focuses browser tab (NEVER bypasses!)
    mockMode = "captcha";
    useWebChannelStore.setState({ browserOpen: false, pendingSiteOpen: null });
    await assert.rejects(
        requestImageQuestion(
            { ...apiConfig, model: "web:deepseek::chat" },
            [{ role: "user", content: "hello" }],
            () => {},
        ),
        /验证/,
    );
    assert.equal(useWebChannelStore.getState().browserOpen, true, "CAPTCHA gate must open/focus browser tab for manual verification");
    const dsAcc = useWebChannelStore.getState().sites.deepseek.accounts[0];
    assert.equal(dsAcc.status, "needs-verify");
    console.log("PASS CAPTCHA gate pauses task, marks needs-verify, and focuses browser tab");

    // 4. Check the floating frame and the measured content bounds sent to the desktop bridge.
    Object.assign(window, { innerWidth: 1600, innerHeight: 1000 });
    const browserStore = useWebChannelStore.getState();
    const testTab = tabs.find((tab) => tab.siteId === "deepseek")!;
    browserStore.patchTabFromSnapshot(testTab);
    useWebChannelStore.setState({ browserOpen: true, browserMaximized: false, browserBoundsCustomized: false, activeTabId: testTab.tabId, pendingSiteOpen: null });
    const layoutCalls: Parameters<BlinkflowBrowserApi["setLayout"]>[0][] = [];
    window.blinkflowBrowser = { ...mockApi, setLayout: async (layout) => { layoutCalls.push(layout); return { ok: true }; } };
    const originalMeasure = HTMLElement.prototype.getBoundingClientRect;
    let toolbarHeight = 80;
    // jsdom has no layout engine. Measure the viewport fixture from the committed frame geometry.
    HTMLElement.prototype.getBoundingClientRect = function () {
        if (!this.hasAttribute("data-canvas-browser-viewport")) return originalMeasure.call(this);
        const style = this.parentElement!.style;
        const x = parseFloat(style.left) + 1;
        const y = parseFloat(style.top) + toolbarHeight + 1;
        const width = (parseFloat(style.width) || window.innerWidth - parseFloat(style.left) - parseFloat(style.right)) - 2;
        const height = (parseFloat(style.height) || window.innerHeight - parseFloat(style.top) - parseFloat(style.bottom)) - toolbarHeight - 2;
        return { x, y, left: x, top: y, right: x + width, bottom: y + height, width, height, toJSON: () => ({}) };
    };
    const OriginalResizeObserver = globalThis.ResizeObserver;
    let notifyContentResize: (() => void) | undefined;
    globalThis.ResizeObserver = class {
        constructor(private readonly callback: () => void) {}
        observe(el: Element) { if (el.hasAttribute("data-canvas-browser-viewport")) notifyContentResize = this.callback; }
        unobserve() {}
        disconnect() { if (notifyContentResize === this.callback) notifyContentResize = undefined; }
    };
    const browserHost = document.createElement("div");
    document.body.appendChild(browserHost);
    const browserRoot = createRoot(browserHost);
    await act(async () => {
        browserRoot.render(
            React.createElement(App, null, React.createElement(CanvasBrowserLayer)),
        );
        await tick();
    });
    const backdrop = document.querySelector<HTMLElement>("[data-canvas-browser-backdrop]");
    assert.ok(backdrop, "Browser overlay must render full-screen blurred backdrop");
    assert.ok(backdrop.style.backdropFilter.includes("blur("), "Backdrop must apply blur filter");
    const modalFrame = backdrop.firstElementChild as HTMLElement;
    assert.ok(modalFrame, "Browser modal frame must exist inside backdrop");
    const frame = () => ["left", "top", "width", "height"].map((property) => modalFrame.style.getPropertyValue(property));
    const assertNative = (bounds: { x: number; y: number; width: number; height: number }) =>
        assert.deepEqual(layoutCalls.at(-1), { visible: true, activeTabId: testTab.tabId, bounds });
    assert.deepEqual(frame(), ["160px", "52px", "1280px", "896px"]);
    assertNative({ x: 161, y: 133, width: 1278, height: 814 });
    await clickEl(modalFrame.querySelector('[aria-label="最大化窗口"]')!);
    assert.deepEqual(frame(), ["16px", "64px", "", ""]);
    assert.equal(modalFrame.style.right, "16px");
    assert.equal(modalFrame.style.bottom, "16px");
    assertNative({ x: 17, y: 145, width: 1566, height: 838 });
    await clickEl(modalFrame.querySelector('[aria-label="还原窗口"]')!);
    assert.deepEqual(frame(), ["160px", "52px", "1280px", "896px"]);
    assertNative({ x: 161, y: 133, width: 1278, height: 814 });
    const resizeWindow = async (width: number, height: number) => {
        await act(async () => {
            Object.assign(window, { innerWidth: width, innerHeight: height });
            window.dispatchEvent(new window.Event("resize"));
        });
    };
    const callsBeforeResize = layoutCalls.length;
    await resizeWindow(1200, 720);
    assert.deepEqual(frame(), ["120px", "52px", "960px", "616px"]);
    assertNative({ x: 121, y: 133, width: 958, height: 534 });
    assert.ok(layoutCalls.slice(callsBeforeResize).every((call) => call.bounds?.height === 534), "Do not send pre-resize bounds");
    toolbarHeight = 100;
    assert.ok(notifyContentResize);
    notifyContentResize();
    assertNative({ x: 121, y: 153, width: 958, height: 514 });
    await resizeWindow(900, 520);
    assert.deepEqual(frame(), ["90px", "52px", "720px", "416px"], "Old minimum height must not override default margins");
    assertNative({ x: 91, y: 153, width: 718, height: 314 });
    await act(async () => { browserStore.setBrowserBounds({ x: 30, y: 80, width: 700, height: 440 }); });
    assert.deepEqual(frame(), ["100px", "52px", "700px", "416px"], "Keep saved width while centering the default frame");
    assertNative({ x: 101, y: 153, width: 698, height: 314 });
    const pointer = (type: string, x: number, y: number) => new window.PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
    await act(async () => {
        modalFrame.firstElementChild!.dispatchEvent(pointer("pointerdown", 100, 52));
        window.dispatchEvent(pointer("pointermove", 130, 75));
        window.dispatchEvent(pointer("pointerup", 130, 75));
    });
    assert.deepEqual(frame(), ["130px", "75px", "700px", "416px"]);
    assertNative({ x: 131, y: 176, width: 698, height: 314 });
    await clickEl(modalFrame.querySelector('[aria-label="最大化窗口"]')!);
    await clickEl(modalFrame.querySelector('[aria-label="还原窗口"]')!);
    assert.deepEqual(frame(), ["100px", "52px", "700px", "416px"]);

    // Clicking inside the browser card keeps it open; clicking the blurred backdrop closes it.
    await clickEl(modalFrame);
    assert.equal(useWebChannelStore.getState().browserOpen, true, "Click inside browser frame must not close it");
    await act(async () => {
        const PointerCtor = window.PointerEvent || window.MouseEvent;
        backdrop.dispatchEvent(new PointerCtor("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
        backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
        await tick();
    });
    assert.equal(useWebChannelStore.getState().browserOpen, false, "Click on blurred backdrop must close browser");
    await act(async () => {
        browserRoot.unmount();
        await tick();
    });
    browserHost.remove();
    window.blinkflowBrowser = mockApi;
    HTMLElement.prototype.getBoundingClientRect = originalMeasure;
    globalThis.ResizeObserver = OriginalResizeObserver;
    console.log("PASS CanvasBrowserLayer centered bounds, resize, maximize/restore, native viewport sync and backdrop click-to-close");

    // 5. Verify unified OptionGridPicker / AspectRatioPicker popovers across generation, video, recipe & concurrent nodes.
    const nodeUiHost = document.createElement("div");
    document.body.appendChild(nodeUiHost);
    const nodeUiRoot = createRoot(nodeUiHost);
    const theme = canvasThemes.light;
    const noop = () => {};
    let configPatch: Record<string, unknown> | null = null;
    let recipePatch: Record<string, unknown> | null = null;
    const RecipeContent = characterRecipeNodeDefinition.Content;
    const ConcurrentDef = dxosNodeDefinitions.find((d) => d.type === CONCURRENT_TYPE)!;
    const ConcurrentContent = ConcurrentDef.Content;
    await act(async () => {
        nodeUiRoot.render(
            React.createElement(
                App,
                null,
                React.createElement(CanvasConfigNodePanel, {
                    node: { id: "g1", type: CanvasNodeType.Text, title: "gen", position: { x: 0, y: 0 }, width: 420, height: 240, metadata: { model: "gpt-image-1" } },
                    nodes: [],
                    inputs: [],
                    connectedNodes: [],
                    isRunning: false,
                    onConfigChange: (_id, patch) => { configPatch = patch; },
                    onGenerate: noop,
                    onStop: noop,
                    onDisconnectReference: noop,
                    onStartReferenceSelection: noop,
                    onAddImageReference: async () => ({ nodeId: "x", title: "x", type: "image", url: "" }),
                }),
                React.createElement(CanvasVideoNodePanel, {
                    node: { id: "v1", type: CanvasNodeType.Video, title: "vid", position: { x: 0, y: 0 }, width: 420, height: 240, metadata: { model: "veo-3" } },
                    nodes: [],
                    isRunning: false,
                    onConfigChange: noop,
                    onGenerate: noop,
                    onStop: noop,
                }),
                React.createElement(RecipeContent, {
                    ctx: {
                        node: { id: "r1", type: characterRecipeNodeDefinition.type, title: "recipe", position: { x: 0, y: 0 }, width: 440, height: 460, metadata: { imageAspectRatio: "1:1", imageResolution: "1k" } },
                        theme,
                        updateMetadata: (patch) => { recipePatch = patch; },
                        getNode: () => undefined,
                        getNodes: () => [],
                        getConnections: () => [],
                        applyOps: noop,
                        on: () => noop,
                        ai: { listModels: () => [], defaultModel: () => apiConfig.model, generateImage: async () => [] } as never,
                        getConfig: () => apiConfig,
                        isActive: () => true,
                    } as never,
                }),
                React.createElement(ConcurrentContent, {
                    ctx: {
                        node: { id: "c1", type: CONCURRENT_TYPE, title: "concurrent", position: { x: 0, y: 0 }, width: 340, height: 450, metadata: { tableBatchConcurrency: 1, tableBatchStartRow: 1 } },
                        theme,
                        updateMetadata: noop,
                        getNode: () => undefined,
                        getNodes: () => [],
                        getConnections: () => [],
                        applyOps: noop,
                        on: () => noop,
                        ai: { listModels: () => [], defaultModel: () => apiConfig.model, generateImage: async () => [] } as never,
                        getConfig: () => apiConfig,
                        isActive: () => true,
                    } as never,
                }),
            ),
        );
        await tick();
    });

    // Generation node: single unified parameter box renders 宽高比 + 清晰度 + 质量 + 输出数量 (zero sliders)
    const genParamsBtn = document.querySelector<HTMLButtonElement>('button[aria-label="生成参数"]')!;
    assert.ok(genParamsBtn, "Expected unified 生成参数 button on CanvasConfigNodePanel");
    await clickEl(genParamsBtn);
    const genBox = document.querySelector('[data-unified-params-box][aria-label="生成参数"]')!;
    assert.ok(genBox, "Expected unified parameter popover for generation node");
    assert.equal(genBox.querySelectorAll('input[type="range"][aria-label*="滑块"]').length, 0, "Unified param box must not render slider");
    const fourKBtn = Array.from(genBox.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === "4K");
    assert.ok(fourKBtn, "Unified param box must show 4K option");
    await clickEl(fourKBtn);
    assert.equal(configPatch?.imageResolution, "4k");
    const fourImgBtn = Array.from(genBox.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === "4 张");
    assert.ok(fourImgBtn, "Unified param box must show 4 张 option");
    await clickEl(fourImgBtn);
    assert.equal(configPatch?.count, 4);

    // Character Recipe node: single unified parameter box (画面比例 + 分辨率)
    assert.equal(document.querySelector('select[aria-label="角色合成画面比例"]'), null, "Character recipe ratio must not use native <select>");
    assert.equal(document.querySelector('select[aria-label="角色合成分辨率"]'), null, "Character recipe resolution must not use native <select>");
    const recipeParamsBtn = document.querySelector<HTMLButtonElement>('button[aria-label="角色合成参数"]')!;
    assert.ok(recipeParamsBtn);
    await clickEl(recipeParamsBtn);
    const recipeBox = document.querySelector('[data-unified-params-box][aria-label="角色合成参数"]')!;
    assert.ok(recipeBox, "Expected unified parameter popover for CharacterRecipeNode");
    const recipe2k = Array.from(recipeBox.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === "2K");
    assert.ok(recipe2k, "Character recipe unified box must show 2K option");
    await clickEl(recipe2k);
    assert.equal(recipePatch?.imageResolution, "2k");

    // Video node & Concurrent node: single unified parameter triggers (keep sr-only select compatibility on Concurrent)
    const videoParamsBtn = document.querySelector<HTMLButtonElement>('button[aria-label="视频生成参数"]')!;
    assert.ok(videoParamsBtn);
    await clickEl(videoParamsBtn);
    const videoBox = document.querySelector('[data-unified-params-box][aria-label="视频生成参数"]')!;
    assert.ok(videoBox && videoBox.textContent?.includes("视频比例") && videoBox.textContent?.includes("音频选项"));
    const concurrentParamsBtn = document.querySelector<HTMLButtonElement>('button[aria-label="并发生成参数"]')!;
    assert.ok(concurrentParamsBtn);
    await clickEl(concurrentParamsBtn);
    const concurrentBox = document.querySelector('[data-unified-params-box][aria-label="并发生成参数"]')!;
    assert.ok(concurrentBox && concurrentBox.textContent?.includes("画幅比例") && concurrentBox.textContent?.includes("清晰度"));
    assert.ok(document.querySelector('select[aria-label="生成比例"].sr-only'));

    await act(async () => {
        nodeUiRoot.unmount();
        await tick();
    });
    nodeUiHost.remove();
    console.log("PASS Unified grouped parameter popover across generation, video, recipe & concurrent nodes");

    const toolHost = document.createElement("div");
    document.body.append(toolHost);
    const toolRoot = createRoot(toolHost);
    const actions: string[] = [];
    for (const [hasText, hasImage] of [[false, false], [true, false], [false, true], [true, true]]) {
        await act(async () => { toolRoot.render(<TextPresetToolBar hasText={hasText} hasImage={hasImage} onRunTool={(action) => actions.push(action)} />); });
        const buttons = [...toolHost.querySelectorAll("button")];
        assert.deepEqual(buttons.map((b) => b.disabled), [!hasText, !hasText, !hasImage]);
        for (const button of buttons.filter((b) => !b.disabled)) await clickEl(button);
    }
    assert.deepEqual(actions, ["optimize", "translate", "describe", "optimize", "translate", "describe"]);
    await act(async () => toolRoot.unmount());
    toolHost.remove();
    console.log("PASS Text preset tool guard and dispatch for text-only, image-only, and mixed references");

    // Login state follows the actual browser profile, even when a different account is selected.
    const dsStore = useWebChannelStore.getState();
    const first = dsStore.sites.deepseek.accounts[0].profileKey;
    const second = dsStore.addSiteAccount("deepseek", "测试第二账号").profileKey;
    dsStore.setActiveProfile("deepseek", first);
    dsStore.setSiteLoginStatus("deepseek", "logged-out", undefined, first);
    dsStore.setSiteLoginStatus("deepseek", "unknown", undefined, second);
    const dsTabs: WebBrowserTabSnapshot[] = [first, second].map((profileKey, i) => ({ tabId: "test-deepseek-" + i, siteId: "deepseek", profileKey, url: "https://chat.deepseek.com/", title: "DeepSeek", loading: false, canGoBack: false, canGoForward: false, zoomFactor: 1, activeTasks: 0 }));
    let activeDsTabs = dsTabs;
    let secondLoggedIn = true;
    let nextProbe: Promise<string> | undefined;
    const checkedProfiles: string[] = [];
    window.blinkflowBrowser = {
        ...mockApi,
        listTabs: async () => activeDsTabs,
        checkCookies: async ({ profileKey }) => { checkedProfiles.push(profileKey); return { cookieCount: 1, hasAuthCookie: true }; },
        evalScript: async <T,>({ tabId }: { tabId: string; script: string }) => {
            if (nextProbe) { const pending = nextProbe; nextProbe = undefined; return await pending as T; }
            const loggedIn = tabId === dsTabs[1].tabId && secondLoggedIn;
            return JSON.stringify({ loggedIn, status: loggedIn ? "logged-in" : "logged-out" }) as T;
        },
    };
    const loginHost = document.createElement("div");
    document.body.append(loginHost);
    const loginRoot = createRoot(loginHost);
    useWebChannelStore.setState({ browserOpen: true, tabs: [], activeTabId: dsTabs[1].tabId, pendingSiteOpen: null });
    await act(async () => {
        loginRoot.render(<App><CanvasBrowserLayer /><ModelPicker groupByChannel="list" config={apiConfig} capability="text" value="relay-a::gpt-5" onChange={() => {}} /></App>);
        await tick();
    });
    const accountStatus = (profile: string) => useWebChannelStore.getState().sites.deepseek.accounts.find((a) => a.profileKey === profile)?.status;
    assert.equal(accountStatus(first), "logged-out");
    assert.equal(accountStatus(second), "logged-in");
    assert.ok(!checkedProfiles.includes(first) && !checkedProfiles.includes(second), "DeepSeek must not infer login from cookies alone");
    for (const site of ["flow", "doubao", "grok", "chatgpt", "gemini", "yuanbao"] as const) {
        assert.ok(checkedProfiles.includes(site + "-default"));
        assert.equal(useWebChannelStore.getState().sites[site].accounts[0].status, "logged-in");
    }
    const dsTab = (selected: boolean) => [...document.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.includes("DeepSeek") && el.getAttribute("aria-selected") === String(selected));
    assert.ok(dsTab(true)?.querySelector('[title="已登录"]'), "Correct profile shows the green point");
    assert.ok(!dsTab(false)?.querySelector('[title="已登录"]'), "Other profile stays logged out");
    await clickEl(loginHost.querySelector("button.canvas-composer-model-picker")!);
    const dsModel = () => document.querySelector('[data-source-web="deepseek"]');
    assert.equal(dsModel()?.getAttribute("data-logged-in"), "true");
    await clickEl(dsModel()!);
    assert.ok(document.querySelector('[data-model-id="web:deepseek::chat"]'), "DeepSeek text model is selectable");
    let resolveOld!: (result: string) => void;
    nextProbe = new Promise((resolve) => { resolveOld = resolve; });
    await act(async () => {
        const oldProbe = probeSiteLogin("deepseek", dsTabs[1].tabId, second);
        await probeSiteLogin("deepseek", dsTabs[1].tabId, second);
        resolveOld(JSON.stringify({ loggedIn: false, status: "logged-out" }));
        assert.equal((await oldProbe).status, "logged-in");
    });
    assert.equal(accountStatus(second), "logged-in", "Older probe must not override newer status");
    secondLoggedIn = false;
    await clickEl(document.querySelector('[title="立即检测当前页面的账号登录状态"]')!);
    assert.equal(accountStatus(second), "logged-out");
    assert.equal(accountStatus(first), "logged-out");
    assert.ok(!dsTab(true)?.querySelector('[title="已登录"]'));
    assert.equal(dsModel()?.getAttribute("data-logged-in"), "false");
    activeDsTabs = [];
    await act(async () => { assert.equal((await probeSiteLogin("deepseek", undefined, second)).status, "unknown"); });
    await act(async () => {
        useWebChannelStore.getState().setSiteLoginStatus("deepseek", "logged-in", "已确认账号", second);
        assert.equal((await probeSiteLogin("deepseek", undefined, second)).status, "logged-in");
        assert.equal(useWebChannelStore.getState().sites.deepseek.accounts.find(a => a.profileKey === first)?.status, "logged-out");
    });
    assert.ok(!checkedProfiles.includes(second));
    await act(async () => { await loginRoot.unmount(); });
    loginHost.remove();
    dsStore.removeSiteAccount("deepseek", second);
    console.log("PASS DeepSeek live-tab detection, multi-account status, manual logout, stale probe guard and model picker synchronization");

    const versionHost = document.createElement("div");
    document.body.append(versionHost);
    const versionRoot = createRoot(versionHost);
    const firstVersion = { content: "https://example.test/old.png", model: "mock", status: "success" as const, naturalWidth: 512, naturalHeight: 512 };
    const imageNode = appendGenerationVersion({ id: "version-node", type: CanvasNodeType.Image, title: "历史测试", position: { x: 0, y: 0 }, width: 240, height: 240, metadata: { ...firstVersion, ...beginGenerationHistory(firstVersion), content: "https://example.test/new.png" } });
    let dragStarts = 0, batchStarts = 0;
    function VersionHarness() {
        const [node, setNode] = React.useState(imageNode);
        const [running, setRunning] = React.useState(false);
        return <App><CanvasNode data={node} scale={1} isSelected={true} isConnectionTarget={false} isConnecting={false} showPanel={false} showImageInfo={false} onMouseDown={() => dragStarts++} onSelectCapture={() => dragStarts++} onConnectStart={noop} onResizeStart={noop} onResize={noop} onResizeEnd={noop} onContentChange={noop} onTitleChange={noop} onContextMenu={noop} onSelectGenerationVersion={(_id, index) => setNode(current => selectGenerationVersion(current, index))} /><CanvasGroupColorToolbar node={{ ...node, id: "group-check", type: CanvasNodeType.Group }} viewport={{ x: 0, y: 0, k: 1 }} onColorChange={noop} running={running} onBatchGenerate={() => { batchStarts++; setRunning(true); }} /></App>;
    }
    await act(async () => { versionRoot.render(<VersionHarness />); await tick(); });
    const historyTrigger = versionHost.querySelector('[data-generation-history] button[aria-label="节点历史"]')!;
    assert.ok(historyTrigger, "expected top-right history trigger button");
    await act(async () => {
        historyTrigger.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0 }));
        historyTrigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
        historyTrigger.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
        historyTrigger.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
        await tick();
    });
    const historyPanel = document.body.querySelector('[role="dialog"][data-generation-history]') || document.body.querySelector('[aria-label="节点历史"][data-canvas-overlay]');
    assert.ok(historyPanel, "expected right-side node history popover");
    assert.ok(historyPanel.textContent?.includes("节点历史"));
    assert.ok(historyPanel.textContent?.includes("2/10"));
    assert.ok(historyPanel.textContent?.includes("当前"));
    const oldItem = historyPanel.querySelector('[data-history-index="0"]')!;
    assert.ok(oldItem);
    await clickEl(oldItem);
    assert.equal(dragStarts, 0);
    assert.ok(versionHost.querySelector('img[src="https://example.test/old.png"]'));
    await clickEl(historyPanel.querySelector('[data-history-index="1"]')!);
    assert.ok(versionHost.querySelector('img[src="https://example.test/new.png"]'));
    const loadingImageNode: CanvasNodeData = { ...imageNode, metadata: { ...imageNode.metadata, status: "loading", generationStage: "generating", generationStartedAt: Date.now() } };
    await act(async () => {
        versionRoot.render(<App><CanvasNode data={loadingImageNode} scale={1} isSelected={false} isConnectionTarget={false} isConnecting={false} showPanel={false} showImageInfo={false} onMouseDown={noop} onConnectStart={noop} onResizeStart={noop} onResize={noop} onResizeEnd={noop} onContentChange={noop} onTitleChange={noop} onContextMenu={noop} onSelectGenerationVersion={noop} /></App>);
        await tick();
    });
    const blurredImg = versionHost.querySelector('img[src="https://example.test/new.png"]') as HTMLImageElement | null;
    assert.ok(blurredImg, "expected existing image to stay rendered while regenerating");
    assert.ok(blurredImg.style.filter.includes("blur("), `expected blur filter during regeneration, got ${blurredImg.style.filter}`);
    assert.ok(versionHost.querySelector('[data-generation-stage]')?.textContent?.includes("正在远端生成"));
    const loadingVideoNode: CanvasNodeData = {
        id: "video-blur-node",
        type: CanvasNodeType.Video,
        title: "视频重绘",
        position: { x: 0, y: 0 },
        width: 320,
        height: 200,
        metadata: { content: "https://example.test/old.mp4", status: "loading", generationStage: "generating", generationStartedAt: Date.now(), model: "mock" },
    };
    await act(async () => {
        versionRoot.render(<App><CanvasNode data={loadingVideoNode} scale={1} isSelected={false} isConnectionTarget={false} isConnecting={false} showPanel={false} showImageInfo={false} onMouseDown={noop} onConnectStart={noop} onResizeStart={noop} onResize={noop} onResizeEnd={noop} onContentChange={noop} onTitleChange={noop} onContextMenu={noop} onSelectGenerationVersion={noop} /></App>);
        await tick();
    });
    const blurredVideo = versionHost.querySelector('video[src="https://example.test/old.mp4"]') as HTMLVideoElement | null;
    assert.ok(blurredVideo && blurredVideo.style.filter.includes("blur("), "expected existing video to stay blurred while regenerating");
    // Remount harness briefly to verify batch running button cleanly
    await act(async () => { versionRoot.render(<VersionHarness />); await tick(); });
    await clickEl([...versionHost.querySelectorAll("button")].find(b => b.textContent?.includes("批量生成"))!);
    assert.equal(batchStarts, 1);
    assert.ok([...versionHost.querySelectorAll("button")].find(b => b.textContent?.includes("批量生成中"))?.disabled);
    await act(async () => versionRoot.unmount());
    versionHost.remove();
    console.log("PASS CanvasNode blurred regeneration, top-right history popover and group batch running button");

    // Verify Doubao membership upgrade badge visibility & Yuanbao count suppression & Chat controls
    const badgeHost = document.createElement("div");
    document.body.append(badgeHost);
    const badgeRoot = createRoot(badgeHost);
    const dbStore = useWebChannelStore.getState();
    const dbDefaultKey = dbStore.sites.doubao.accounts[0].profileKey;
    dbStore.setSiteLoginStatus("doubao", "logged-in", "free-user", dbDefaultKey, false);
    const dbPickerCfg: AiConfig = { ...defaultConfig, channels: [], model: "web:doubao::seedance-2.5", videoModel: "web:doubao::seedance-2.5" };
    await act(async () => {
        badgeRoot.render(
            <App>
                <ModelPicker config={dbPickerCfg} value={dbPickerCfg.videoModel} capability="video" onChange={noop} />
                <WebChannelUnifiedImageControls meta={getWebModelMeta("web:yuanbao::hy-image-3.5-preview")!} onChange={noop} />
                <WebChannelChatControls meta={getWebModelMeta("web:deepseek::chat-thinking")!} deepThinking={true} smartSearch={false} onChange={noop} />
            </App>,
        );
        await tick();
    });
    await clickEl(badgeHost.querySelector('button.canvas-composer-model-picker')!);
    const pickerMenuNonMember = document.body.querySelector('[data-channel-model-menu]')!;
    assert.ok(pickerMenuNonMember, "Expected ModelPicker menu for Doubao video");
    assert.ok(pickerMenuNonMember.querySelectorAll('[data-upgrade-badge]').length >= 3, "Expected upgrade badges for non-member Doubao video models");
    // Now mark user as Doubao VIP member -> upgrade badges disappear!
    await act(async () => {
        dbStore.setSiteLoginStatus("doubao", "logged-in", "vip-user", dbDefaultKey, true);
        await tick();
    });
    assert.equal(document.body.querySelectorAll('[data-channel-model-menu] [data-upgrade-badge]').length, 0, "Expected zero upgrade badges when Doubao account is VIP member");
    // Yuanbao unified params popover hides count selector
    const ybParamsBtn = badgeHost.querySelector<HTMLButtonElement>('button[aria-label="生成参数"]')!;
    assert.ok(ybParamsBtn);
    await clickEl(ybParamsBtn);
    const ybBox = document.body.querySelector('[data-unified-params-box]')!;
    assert.ok(ybBox && !ybBox.textContent?.includes("输出数量"), "Yuanbao image params must hide count picker");
    // DeepSeek chat controls render toggle buttons
    assert.ok(badgeHost.querySelector('button[aria-label="深度思考"]') && badgeHost.querySelector('button[aria-label="联网搜索"]'));

    // Gemini text follows the webpage; image options are separate.
    const gemAutoMeta = getWebModelMeta("web:gemini::chat")!;
    const gemImageMeta = getWebModelMeta("web:gemini::image")!;
    assert.equal(gemAutoMeta.name, "默认模型");
    assert.equal(gemAutoMeta.thinkingLevels, undefined);
    assert.deepEqual([...(gemImageMeta.ratios || [])], ["1:1", "9:16", "3:4", "4:3", "16:9"]);
    assert.deepEqual(
        (gemImageMeta.imageFormats || []).map((f) => f.label),
        ["图片", "GIF"],
    );
    await act(async () => {
        badgeRoot.render(
            <App>
                <WebChannelChatControls meta={gemAutoMeta} onChange={noop} />
                <WebChannelUnifiedImageControls meta={gemImageMeta} ratio="9:16" imageFormat="gif" onChange={noop} />
            </App>,
        );
        await tick();
    });
    assert.equal(badgeHost.querySelector('button[aria-label="Gemini 思考等级"]'), null);
    assert.ok(badgeHost.textContent?.includes("9:16"));
    assert.ok(badgeHost.textContent?.includes("GIF"));
    // Verify Flow & Doubao video modes include 全能参考
    assert.ok(getWebModelMeta("web:flow::omni-1.2-flash")?.videoModes?.some((m) => m.label === "全能参考"));
    assert.ok(getWebModelMeta("web:doubao::seedance-2.0")?.videoModes?.some((m) => m.value === "omni-reference" && m.label === "全能参考"));

    await act(async () => badgeRoot.unmount());
    badgeHost.remove();
    console.log("PASS Membership upgrade badge suppression, Gemini default text/format/ratios, Flow/Doubao omni & WebChannelChatControls");

    console.log("ALL WEB CHANNELS UI + E2E PIPELINE CHECKS PASSED");
}

main()
    .then(() => process.exit(0))
    .catch((error) => {
        console.error(error);
        process.exit(1);
    });
