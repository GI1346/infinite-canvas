import assert from "node:assert/strict";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { ModelPicker } from "../src/components/model-picker";
import { hasResumableVideoTask } from "../src/lib/canvas/canvas-generation-helpers";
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
    // 1. Verify hasResumableVideoTask excludes "web" provider.
    const baseVid = {
        id: "v1",
        type: CanvasNodeType.Video,
        title: "v",
        position: { x: 0, y: 0 },
        width: 300,
        height: 200,
    };
    assert.equal(hasResumableVideoTask({ ...baseVid, metadata: { videoTaskId: "w1", videoTaskProvider: "web" } }), false);
    assert.equal(hasResumableVideoTask({ ...baseVid, metadata: { videoTaskId: "o1", videoTaskProvider: "openai" } }), true);
    console.log("PASS hasResumableVideoTask excludes web video tasks");

    // 2. Test Split Two-Column ModelPicker UI (Screenshot 4 + Product Decision #1).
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

    // Open picker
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

    // Clicking logged-out Doubao must close popover and open embedded canvas browser to doubao!
    await clickEl(doubaoBtn);
    assert.equal(useWebChannelStore.getState().browserOpen, true, "Clicking logged-out site must open canvas browser");
    assert.equal(useWebChannelStore.getState().pendingSiteOpen?.siteId, "doubao");

    // Mark Doubao logged in, reopen picker, select Doubao, and pick Seedream 5.5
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

    // 3. End-to-end mocked Electron browser pipeline (Text, Image, Video, Agent guard, CAPTCHA pause).
    useWebChannelStore.getState().setSiteLoginStatus("deepseek", "logged-in");
    useWebChannelStore.getState().setSiteLoginStatus("flow", "logged-in");

    // 3a. Agent mode MUST reject web models.
    await assert.rejects(
        requestImageQuestion(
            { ...apiConfig, model: "web:deepseek::deepseek-chat" },
            [{ role: "user", content: "hi" }],
            () => {},
            { agent: true },
        ),
        /中转站 API/,
    );
    console.log("PASS Canvas AI Assistant (agent: true) rejects web channel models");

    // 3b. Build a realistic mock of window.blinkflowBrowser
    const tabs: WebBrowserTabSnapshot[] = [];
    const taskToggleCalls: Array<{ tabId: string; active: boolean }> = [];
    let mockMode: "deepseek-text" | "doubao-image" | "flow-video" | "captcha" = "deepseek-text";
    let evalStep = 0;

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
        navigate: async ({ tabId, url }) => tabs.find((t) => t.tabId === tabId) || { tabId, siteId: "", profileKey: "default", url, title: "", loading: false, canGoBack: false, canGoForward: false, zoomFactor: 1, activeTasks: 0 },
        control: async ({ tabId }) => tabs.find((t) => t.tabId === tabId)!,
        setTaskActive: async ({ tabId, active }) => {
            taskToggleCalls.push({ tabId, active });
            return { ok: true, activeTasks: active ? 1 : 0 };
        },
        evalScript: async <T,>({ script }: { tabId: string; script: string }): Promise<T> => {
            if (script.includes("readyState")) {
                return { href: "https://www.doubao.com/chat/", readyState: "complete", hasBody: true } as T;
            }
            // Verification gate check
            if (script.includes("challenges.cloudflare.com")) {
                if (mockMode === "captcha") {
                    return { blocked: true, kind: "captcha", reason: "触发 Cloudflare 人机验证", url: "https://chat.deepseek.com/" } as T;
                }
                return { blocked: false, url: "https://chat.deepseek.com/" } as T;
            }
            // Login probe
            if (script.includes("hasLoginIndicator")) {
                return { hasLoginIndicator: true, hasLoggedOutIndicator: false, hasInput: true, accountHint: "tester" } as T;
            }
            // Element search
            if (script.includes("isContentEditable")) {
                return { found: true, selector: "textarea", x: 100, y: 100, tag: "textarea", isContentEditable: false, disabled: false } as T;
            }
            // Focus/fill verification
            if (script.includes("HTMLTextAreaElement.prototype")) return true as T;
            // Button by text
            if (script.includes("patterns.some")) return { found: false } as T;
            // Flow workspace check
            if (script.includes("r.width > 40 && r.height > 20")) return true as T;
            // Page media snapshot
            if (script.includes("videoUrls")) {
                evalStep++;
                if (mockMode === "doubao-image") {
                    // First call = pre-submit snapshot with old image; subsequent calls include new generated image.
                    const imgs =
                        evalStep <= 1
                            ? ["https://cdn.doubao.com/old-history.png"]
                            : ["https://cdn.doubao.com/old-history.png", "https://cdn.doubao.com/new-generated.png"];
                    return { imageUrls: imgs, videoUrls: [] } as T;
                }
                if (mockMode === "flow-video") {
                    const vids =
                        evalStep <= 1
                            ? ["https://labs.google/old-video.mp4"]
                            : ["https://labs.google/old-video.mp4", "https://labs.google/new-veo3.mp4"];
                    return { imageUrls: [], videoUrls: vids } as T;
                }
                return { imageUrls: [], videoUrls: [] } as T;
            }
            // Chat state snapshot
            if (script.includes("extractCleanText")) {
                evalStep++;
                if (evalStep === 1) {
                    return { messageCount: 1, lastText: "旧消息", generating: false, imageUrls: [] } as T;
                }
                if (evalStep === 2) {
                    return { messageCount: 2, lastText: "正在输出", generating: true, imageUrls: [] } as T;
                }
                return { messageCount: 2, lastText: "正在输出：完整回答", generating: false, imageUrls: [] } as T;
            }
            return true as T;
        },
        cdpInput: async () => ({ ok: true }),
        writeTempFiles: async () => ({ dir: "temp", paths: ["temp/1-ref.png"] }),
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

    // 3c. Streaming Text via DeepSeek web channel
    mockMode = "deepseek-text";
    evalStep = 0;
    const deltas: string[] = [];
    const textResult = await requestImageQuestion(
        { ...apiConfig, model: "web:deepseek::deepseek-chat" },
        [{ role: "user", content: "写一句诗" }],
        (d) => deltas.push(d),
    );
    assert.equal(textResult, "正在输出：完整回答");
    assert.ok(deltas.length >= 2, "Must stream deltas back to text node");
    assert.equal(taskToggleCalls[0]?.active, true);
    assert.equal(taskToggleCalls[taskToggleCalls.length - 1]?.active, false);
    console.log("PASS Text node -> DeepSeek web dialog streaming & background throttling restore");

    // 3d. Image generation via Doubao web channel (must skip old-history.png and capture new-generated.png)
    mockMode = "doubao-image";
    evalStep = 0;
    const images = await requestGeneration({ ...apiConfig, model: "web:doubao::seedream-5.5", count: "1" }, "一只戴眼镜的橘猫");
    assert.equal(images.length, 1);
    assert.ok(images[0].dataUrl.startsWith("data:image/png;base64,"));
    console.log("PASS Image node -> Doubao web dialog snapshot diff & sessionFetch capture");

    // 3e. Video generation via Google Flow web channel (returns real MP4 blob)
    mockMode = "flow-video";
    evalStep = 0;
    const video = await requestVideoGeneration({ ...apiConfig, model: "web:flow::veo-3-fast" }, "海浪拍打礁石");
    assert.ok(video.blob instanceof Blob);
    assert.equal(video.mimeType, "video/mp4");
    console.log("PASS Video node -> Google Flow web dialog & MP4 Blob capture");

    // 3f. CAPTCHA / verification gate pauses and focuses browser tab (NEVER bypasses!)
    mockMode = "captcha";
    evalStep = 0;
    useWebChannelStore.setState({ browserOpen: false, pendingSiteOpen: null });
    await assert.rejects(
        requestImageQuestion(
            { ...apiConfig, model: "web:deepseek::deepseek-chat" },
            [{ role: "user", content: "hello" }],
            () => {},
        ),
        /验证/,
    );
    assert.equal(useWebChannelStore.getState().browserOpen, true, "CAPTCHA gate must open/focus browser tab for manual verification");
    const dsAcc = useWebChannelStore.getState().sites.deepseek.accounts[0];
    assert.equal(dsAcc.status, "needs-verify");
    console.log("PASS CAPTCHA gate pauses task, marks needs-verify, and focuses browser tab");

    console.log("ALL WEB CHANNELS UI + E2E PIPELINE CHECKS PASSED");
}

main()
    .then(() => process.exit(0))
    .catch((error) => {
        console.error(error);
        process.exit(1);
    });
