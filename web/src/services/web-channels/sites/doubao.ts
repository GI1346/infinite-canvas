import { nanoid } from "nanoid";

import { getWebSiteMeta } from "../catalog";
import {
    WebChannelError,
    type WebDriverTaskEnv,
    type WebImageTaskParams,
    type WebSiteDriver,
    type WebVideoTaskParams,
} from "../types";
import { createCommonChatDriver, type ChatSiteConfig } from "./chat-common";
import {
    assertNotAborted,
    base64ToBlob,
    checkVerificationGate,
    clickButtonByText,
    clickFirstVisible,
    fetchMediaAsDataUrl,
    fetchVideoAsBlob,
    focusAndFillInput,
    requireDesktopBrowser,
    sleepAbortable,
    snapshotPageMedia,
    submitComposerPrompt,
    uploadReferenceImagesToTab,
    waitForPageReady,
} from "./dom-utils";

const DOUBAO_CHAT_CONFIG: ChatSiteConfig = {
    siteId: "doubao",
    inputSelectors: [
        'textarea[data-testid="chat_input_input"]',
        '[data-testid="chat_input_input"] [contenteditable="true"]',
        '[data-testid="chat_input_input"]',
        'div[contenteditable="true"][data-slate-editor="true"]',
        '.ProseMirror[contenteditable="true"]',
        '[contenteditable="true"][data-placeholder*="发消息"]',
        'textarea[placeholder*="发消息" i]',
        'textarea[placeholder*="输入" i]',
        'div[contenteditable="true"][data-testid*="input"]',
        'div[contenteditable="true"][role="textbox"]',
        '[contenteditable="plaintext-only"]',
        'div[contenteditable="true"]',
        "textarea",
    ],
    sendButtonSelectors: [
        'button[data-testid="chat_input_send_button"]',
        'button[data-testid*="send"]',
        'button[id="flow-end-msg-send"]',
        'button[aria-label*="发送"]',
        'button[type="submit"]',
    ],
    fileInputSelectors: [
        'input[type="file"][accept*="image"]',
        'input[type="file"]',
    ],
    attachTriggerSelectors: [
        'button[data-testid*="upload"]',
        'button[aria-label*="上传"]',
        'button[aria-label*="图片"]',
    ],
    newChatSelectors: [
        'button[data-testid="create_conversation_button"]',
        'a[href="/chat/"]',
        'button[aria-label*="新对话"]',
    ],
    newChatUrl: "https://www.doubao.com/chat/",
    stopButtonSelectors: [
        'button[data-testid="chat_input_local_break_button"]',
        '[data-testid*="break"]',
        '[data-testid*="stop"]',
        'button[aria-label*="停止"]',
    ],
    assistantMessageSelectors: [
        '[data-testid="receive_message"]',
        '[class*="message-content"][class*="receive"]',
        '[data-testid="receive_message"] [data-testid="message_text_content"]',
        'article',
    ],
    thinkingBlockSelectors: [
        '[data-testid*="think"]',
        '[data-testid*="search_reference"]',
        '[class*="think-block"]',
        '[class*="reasoning"]',
        '[class*="search-card"]',
        '[class*="search-reference"]',
        "details",
    ],
    generatedImageSelectors: [
        '[data-testid="receive_message"] img',
        'img[src*="byteimg.com"]',
        'img[src*="doubao"]',
    ],
    loginIndicators: [
        '[data-testid="sidebar_user_avatar"]',
        '[data-testid="user_avatar"]',
        'img[alt*="头像"]',
        '[class*="user-avatar"]',
    ],
    loggedOutIndicators: [
        'button[data-testid="to_login_button"]',
        '[data-testid="login_button"]',
    ],
    modelModeTexts: {
        "doubao-deep": ["深度思考"],
    },
    imagePromptPrefix: "帮我生成图片：",
};

const doubaoCommon = createCommonChatDriver(DOUBAO_CHAT_CONFIG);

async function tryDoubaoDownloadLatest(tabId: string, kind: "image" | "video"): Promise<{ mimeType: string; dataBase64: string } | null> {
    const api = requireDesktopBrowser("doubao");
    const target = await api.evalScript<{ found: boolean; x?: number; y?: number }>({
        tabId,
        script: `(() => {
            const candidates = Array.from(document.querySelectorAll('button, a, [role="button"]')).filter((el) => {
                const s = getComputedStyle(el);
                if (s.display === 'none' || s.visibility === 'hidden') return false;
                const r = el.getBoundingClientRect();
                if (r.width < 12 || r.height < 12) return false;
                const txt = ((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '')).toLowerCase();
                return txt.includes('下载') || txt.includes('保存原图') || txt.includes('download');
            });
            const last = candidates[candidates.length - 1];
            if (!last) return { found: false };
            const r = last.getBoundingClientRect();
            return { found: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        })()`,
    });
    if (!target.found || typeof target.x !== "number" || typeof target.y !== "number") return null;

    const { captureId } = await api.armDownload({ tabId, timeoutMs: kind === "video" ? 60000 : 25000 });
    try {
        await api.cdpInput({ tabId, action: "click", x: target.x, y: target.y });
        const result = await api.waitDownload({ captureId });
        if (result.ok && result.dataBase64) {
            return { mimeType: result.mimeType, dataBase64: result.dataBase64 };
        }
        return null;
    } catch {
        await api.cancelDownload({ captureId }).catch(() => {});
        return null;
    }
}

const DOUBAO_IMAGE_MODEL_LABELS: Record<string, string> = {
    "seedream-5.5": "Seedream 5.5",
    "seedream-5.0-pro": "Seedream 5.0 Pro",
    "seedream-5.0-flash": "Seedream 5.0 Flash",
    "seedream-4.5": "Seedream 4.5",
    "seedream-4.0": "Seedream 4.0",
};

async function selectDoubaoImageModelAndRatio(
    tabId: string,
    modelId: string,
    aspectRatio: string | undefined,
    signal?: AbortSignal,
): Promise<boolean> {
    const api = requireDesktopBrowser("doubao");

    // Step 1: Check whether Doubao's composer is ALREADY in "图片生成" mode (has a "模型" / "Seedream" pill).
    let hasModelPill = await api
        .evalScript<boolean>({
            tabId,
            script: `(() => {
                const els = Array.from(document.querySelectorAll('button, [role="button"], div, span'));
                return els.some((el) => {
                    const r = el.getBoundingClientRect();
                    if (r.width < 40 || r.height < 18 || r.width > 260 || r.height > 54) return false;
                    if (r.left < 200 || r.top < window.innerHeight * 0.55) return false;
                    const txt = (el.innerText || el.textContent || '').trim();
                    return txt.length <= 36 && (txt.includes('Seedream') || (txt.includes('模型') && txt.length >= 4));
                });
            })()`,
        })
        .catch(() => false);

    if (!hasModelPill) {
        const clickedSkill = await clickButtonByText(
            tabId,
            ["图片生成", "图像生成", "帮我画"],
            'button, [role="button"], [role="tab"], [data-testid*="skill"]',
            { minX: 200, minYRatio: 0.55 },
        ).catch(() => false);
        if (clickedSkill) {
            await sleepAbortable(650, signal);
            hasModelPill = true;
        }
    }

    // Step 2: Select the exact Seedream model chosen in the canvas node.
    const targetModelLabel = DOUBAO_IMAGE_MODEL_LABELS[modelId];
    if (targetModelLabel) {
        const triggerState = await api
            .evalScript<{ found: boolean; alreadySelected?: boolean; opened?: boolean }>({
                tabId,
                script: `(() => {
                    const targetLower = ${JSON.stringify(targetModelLabel.toLowerCase())};
                    const candidates = Array.from(document.querySelectorAll('button, [role="button"], div, span')).filter((el) => {
                        const s = getComputedStyle(el);
                        if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
                        const r = el.getBoundingClientRect();
                        if (r.width < 44 || r.height < 20 || r.width > 260 || r.height > 54) return false;
                        if (r.left < 200 || r.top < window.innerHeight * 0.55) return false;
                        const txt = (el.innerText || el.textContent || '').trim();
                        if (!txt || txt.length > 40) return false;
                        return txt.includes('模型') || txt.toLowerCase().includes('seedream');
                    });
                    if (!candidates.length) return { found: false };
                    candidates.sort((a, b) => {
                        const ra = a.getBoundingClientRect();
                        const rb = b.getBoundingClientRect();
                        return ra.width * ra.height - rb.width * rb.height;
                    });
                    const trigger = candidates[0];
                    const curTxt = (trigger.innerText || trigger.textContent || '').trim().toLowerCase();
                    if (curTxt.includes(targetLower)) {
                        return { found: true, alreadySelected: true };
                    }
                    const r = trigger.getBoundingClientRect();
                    const cx = Math.round(r.left + r.width / 2);
                    const cy = Math.round(r.top + r.height / 2);
                    try { trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerId: 1, button: 0 })); } catch {}
                    try { trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 })); } catch {}
                    try { trigger.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerId: 1, button: 0 })); } catch {}
                    try { trigger.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 })); } catch {}
                    trigger.click();
                    return { found: true, opened: true };
                })()`,
            })
            .catch((): { found: boolean; alreadySelected?: boolean; opened?: boolean } => ({ found: false }));

        if (triggerState.opened) {
            await sleepAbortable(420, signal);
            const pickRes = await api
                .evalScript<{ found: boolean; lockedUpgrade?: boolean; clicked?: boolean }>({
                    tabId,
                    script: `(() => {
                        const targetLower = ${JSON.stringify(targetModelLabel.toLowerCase())};
                        const items = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], li, button, div')).filter((el) => {
                            const s = getComputedStyle(el);
                            if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
                            const r = el.getBoundingClientRect();
                            if (r.width < 90 || r.height < 28 || r.width > 360 || r.height > 110) return false;
                            // Exclude the bottom trigger button itself (popover sits above the composer).
                            if (r.top > window.innerHeight * 0.85) return false;
                            const txt = (el.innerText || el.textContent || '').trim();
                            if (!txt || txt.length > 80) return false;
                            return txt.toLowerCase().includes(targetLower);
                        });
                        if (!items.length) return { found: false };
                        // Smallest box containing the full option row (title + optional "升级" badge + subtitle).
                        items.sort((a, b) => {
                            const ra = a.getBoundingClientRect();
                            const rb = b.getBoundingClientRect();
                            return ra.width * ra.height - rb.width * rb.height;
                        });
                        // Walk up 1 level if the smallest match is just the title <span> so we inspect sibling "升级" badges.
                        let option = items[0];
                        if (option.parentElement) {
                            const pr = option.parentElement.getBoundingClientRect();
                            if (pr.width <= 340 && pr.height <= 96 && (option.parentElement.innerText || '').trim().length <= 80) {
                                option = option.parentElement;
                            }
                        }
                        const optTxt = (option.innerText || option.textContent || '').trim();
                        if (optTxt.includes('升级') || optTxt.includes('开通') || optTxt.toLowerCase().includes('upgrade')) {
                            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                            return { found: true, lockedUpgrade: true };
                        }
                        const r = option.getBoundingClientRect();
                        const cx = Math.round(r.left + r.width / 2);
                        const cy = Math.round(r.top + r.height / 2);
                        try { option.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerId: 1, button: 0 })); } catch {}
                        try { option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 })); } catch {}
                        try { option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerId: 1, button: 0 })); } catch {}
                        try { option.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 })); } catch {}
                        option.click();
                        return { found: true, clicked: true };
                    })()`,
                })
                .catch((): { found: boolean; lockedUpgrade?: boolean; clicked?: boolean } => ({ found: false }));

            if (pickRes.lockedUpgrade) {
                throw new WebChannelError(
                    "SITE_ERROR",
                    `豆包模型「${targetModelLabel}」需要升级会员后使用，请在内置浏览器中升级豆包会员，或改选 Seedream 5.5 / 5.0 Flash / 4.5 / 4.0`,
                    "doubao",
                );
            }
            if (pickRes.clicked) {
                await sleepAbortable(320, signal);
            } else {
                await api.evalScript({ tabId, script: `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))` }).catch(() => {});
            }
        }
    }

    // Step 3: Select the requested aspect ratio inside Doubao's "自动比例" / ratio dropdown if present.
    if (aspectRatio && aspectRatio !== "auto") {
        const openedRatio = await api
            .evalScript<boolean>({
                tabId,
                script: `(() => {
                    const want = ${JSON.stringify(aspectRatio)};
                    const candidates = Array.from(document.querySelectorAll('button, [role="button"], div, span')).filter((el) => {
                        const s = getComputedStyle(el);
                        if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
                        const r = el.getBoundingClientRect();
                        if (r.width < 36 || r.height < 20 || r.width > 180 || r.height > 54) return false;
                        if (r.left < 200 || r.top < window.innerHeight * 0.55) return false;
                        const txt = (el.innerText || el.textContent || '').trim();
                        if (!txt || txt.length > 20) return false;
                        return txt.includes('比例') || /^\\d+:\\d+$/.test(txt);
                    });
                    if (!candidates.length) return false;
                    candidates.sort((a, b) => a.getBoundingClientRect().width * a.getBoundingClientRect().height - b.getBoundingClientRect().width * b.getBoundingClientRect().height);
                    const trigger = candidates[0];
                    if ((trigger.innerText || '').trim().includes(want)) return false;
                    trigger.click();
                    return true;
                })()`,
            })
            .catch(() => false);
        if (openedRatio) {
            await sleepAbortable(350, signal);
            await api
                .evalScript<boolean>({
                    tabId,
                    script: `(() => {
                        const want = ${JSON.stringify(aspectRatio)};
                        const items = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], li, button, div')).filter((el) => {
                            const s = getComputedStyle(el);
                            if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
                            const r = el.getBoundingClientRect();
                            if (r.width < 28 || r.height < 22 || r.width > 220 || r.height > 80) return false;
                            if (r.top > window.innerHeight * 0.85) return false;
                            const txt = (el.innerText || el.textContent || '').trim();
                            return txt === want || (txt.includes(want) && txt.length <= 16);
                        });
                        if (!items.length) {
                            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                            return false;
                        }
                        items.sort((a, b) => a.getBoundingClientRect().width * a.getBoundingClientRect().height - b.getBoundingClientRect().width * b.getBoundingClientRect().height);
                        items[0].click();
                        return true;
                    })()`,
                })
                .catch(() => false);
            await sleepAbortable(250, signal);
        }
    }

    return hasModelPill;
}

export const doubaoDriver: WebSiteDriver = {
    siteId: "doubao",
    checkLogin: doubaoCommon.checkLogin,
    runText: doubaoCommon.runText,

    runImage: async (env: WebDriverTaskEnv, params: WebImageTaskParams) => {
        const siteMeta = getWebSiteMeta("doubao");
        const api = requireDesktopBrowser("doubao");
        env.onStageChange?.("submitting");
        await waitForPageReady(env.tabId, 18000, env.signal);

        const gate = await checkVerificationGate(env.tabId);
        if (gate.blocked) {
            throw new WebChannelError(
                gate.kind === "captcha" ? "NEEDS_VERIFICATION" : "NOT_LOGGED_IN",
                gate.reason || "请先在内置浏览器中登录豆包账号",
                "doubao",
            );
        }

        // On cold-started background tabs, wait briefly for Doubao's SPA composer to finish hydrating.
        const hydrateDeadline = Date.now() + 10000;
        while (Date.now() < hydrateDeadline) {
            assertNotAborted(env.signal);
            const readyInput = await api
                .evalScript<boolean>({
                    tabId: env.tabId,
                    script: `Boolean(document.querySelector('textarea, [contenteditable="true"], [contenteditable="plaintext-only"], [data-testid="chat_input_input"]'))`,
                })
                .catch(() => false);
            if (readyInput) break;
            await sleepAbortable(350, env.signal);
        }

        if (env.autoNewChat) {
            const clicked = await clickFirstVisible(env.tabId, DOUBAO_CHAT_CONFIG.newChatSelectors).catch(() => false);
            if (!clicked) {
                await api.navigate({ tabId: env.tabId, url: DOUBAO_CHAT_CONFIG.newChatUrl! });
                await waitForPageReady(env.tabId, 15000, env.signal);
            } else {
                await sleepAbortable(650, env.signal);
            }
        }

        // Ensure Doubao "图片生成" mode is active, switch to the exact Seedream model chosen in the canvas node
        // (raising a clear upgrade notice if the model shows "升级"), and apply the selected aspect ratio.
        const switchedImageSkill = await selectDoubaoImageModelAndRatio(env.tabId, params.modelId, params.aspectRatio, env.signal);

        const before = await snapshotPageMedia(env.tabId);
        const knownImages = new Set(before.imageUrls);

        if (params.references.length) {
            await uploadReferenceImagesToTab(env.tabId, DOUBAO_CHAT_CONFIG.fileInputSelectors, params.references, {
                triggerUploadButtonSelectors: DOUBAO_CHAT_CONFIG.attachTriggerSelectors,
                signal: env.signal,
            });
            const afterUpload = await snapshotPageMedia(env.tabId);
            afterUpload.imageUrls.forEach((u) => knownImages.add(u));
        }

        const ratioHint = params.aspectRatio && params.aspectRatio !== "auto" ? `，比例 ${params.aspectRatio}` : "";
        const countHint = params.count > 1 ? `，生成 ${params.count} 张` : "";
        const cleanPrompt = params.prompt.trim();
        const needsImagePrefix = !switchedImageSkill && !/^(?:帮我)?(?:生成图片|画一张|画一幅|生图)/.test(cleanPrompt);
        const promptText = `${needsImagePrefix ? "生成图片：" : ""}${cleanPrompt}${ratioHint}${countHint}`;

        const filled = await focusAndFillInput(env.tabId, DOUBAO_CHAT_CONFIG.inputSelectors, promptText, env.signal);
        if (!filled) {
            throw new WebChannelError("SITE_ERROR", "未在豆包页面找到对话框输入框，请打开内置浏览器确认页面正常", "doubao");
        }
        await submitComposerPrompt(env.tabId, DOUBAO_CHAT_CONFIG.sendButtonSelectors, env.signal);

        env.onStageChange?.("generating");
        const startedAt = Date.now();
        const timeoutMs = 4 * 60 * 1000;

        while (Date.now() - startedAt < timeoutMs) {
            assertNotAborted(env.signal);
            await sleepAbortable(1300, env.signal);

            const midGate = await checkVerificationGate(env.tabId);
            if (midGate.blocked) {
                throw new WebChannelError(
                    midGate.kind === "captcha" ? "NEEDS_VERIFICATION" : "NOT_LOGGED_IN",
                    midGate.reason || "豆包需要登录或人工验证",
                    "doubao",
                );
            }

            const nowMedia = await snapshotPageMedia(env.tabId);
            const newImages = nowMedia.imageUrls.filter((u) => !knownImages.has(u));
            if (newImages.length > 0) {
                // Give Doubao a moment to finish swapping progressive thumbnails / high-res URLs.
                await sleepAbortable(2400, env.signal);
                env.onStageChange?.("fetching");
                const refreshed = await snapshotPageMedia(env.tabId);
                const fresh = refreshed.imageUrls.filter((u) => !knownImages.has(u));
                const picked = (fresh.length ? fresh : newImages).slice(-Math.max(1, params.count));

                const results: Array<{ id: string; dataUrl: string }> = [];
                for (const url of picked) {
                    assertNotAborted(env.signal);
                    try {
                        const dataUrl = await fetchMediaAsDataUrl(env.tabId, env.profileKey, url, siteMeta?.url);
                        results.push({ id: nanoid(), dataUrl });
                    } catch {
                        // Fall through to download button fallback.
                    }
                }
                if (!results.length) {
                    const dl = await tryDoubaoDownloadLatest(env.tabId, "image");
                    if (dl) {
                        const mime = dl.mimeType.startsWith("image/") ? dl.mimeType : "image/png";
                        results.push({ id: nanoid(), dataUrl: `data:${mime};base64,${dl.dataBase64}` });
                    }
                }
                if (results.length) return results;
            }
        }

        throw new WebChannelError("TIMEOUT", "豆包网页端生图超时，请打开内置浏览器查看对话框状态", "doubao");
    },

    runVideo: async (env: WebDriverTaskEnv, params: WebVideoTaskParams) => {
        const siteMeta = getWebSiteMeta("doubao");
        const api = requireDesktopBrowser("doubao");
        env.onStageChange?.("submitting");
        await waitForPageReady(env.tabId, 18000, env.signal);

        const gate = await checkVerificationGate(env.tabId);
        if (gate.blocked) {
            throw new WebChannelError(
                gate.kind === "captcha" ? "NEEDS_VERIFICATION" : "NOT_LOGGED_IN",
                gate.reason || "请先在内置浏览器中登录豆包账号",
                "doubao",
            );
        }

        // On cold-started background tabs, wait briefly for Doubao's SPA composer to finish hydrating.
        const hydrateDeadline = Date.now() + 10000;
        while (Date.now() < hydrateDeadline) {
            assertNotAborted(env.signal);
            const readyInput = await api
                .evalScript<boolean>({
                    tabId: env.tabId,
                    script: `Boolean(document.querySelector('textarea, [contenteditable="true"], [contenteditable="plaintext-only"], [data-testid="chat_input_input"]'))`,
                })
                .catch(() => false);
            if (readyInput) break;
            await sleepAbortable(350, env.signal);
        }

        if (env.autoNewChat) {
            const clicked = await clickFirstVisible(env.tabId, DOUBAO_CHAT_CONFIG.newChatSelectors).catch(() => false);
            if (!clicked) {
                await api.navigate({ tabId: env.tabId, url: DOUBAO_CHAT_CONFIG.newChatUrl! });
                await waitForPageReady(env.tabId, 15000, env.signal);
            } else {
                await sleepAbortable(650, env.signal);
            }
        }

        const switchedVideoSkill = await clickButtonByText(
            env.tabId,
            ["视频生成", "生成视频", "seedance"],
            'button, [role="button"], [role="tab"], [data-testid*="skill"]',
            { minX: 220, minYRatio: 0.55 },
        ).catch(() => false);
        if (switchedVideoSkill) {
            await sleepAbortable(550, env.signal);
        }

        const before = await snapshotPageMedia(env.tabId);
        const knownVideos = new Set(before.videoUrls);

        if (params.references.length) {
            await uploadReferenceImagesToTab(env.tabId, DOUBAO_CHAT_CONFIG.fileInputSelectors, params.references.slice(0, 2), {
                triggerUploadButtonSelectors: DOUBAO_CHAT_CONFIG.attachTriggerSelectors,
                signal: env.signal,
            });
        }

        const ratioHint = params.aspectRatio && params.aspectRatio !== "auto" ? `，画幅 ${params.aspectRatio}` : "";
        const secHint = params.seconds ? `，时长 ${params.seconds} 秒` : "";
        const promptText = `生成视频：${params.prompt.trim()}${ratioHint}${secHint}`;

        const filled = await focusAndFillInput(env.tabId, DOUBAO_CHAT_CONFIG.inputSelectors, promptText, env.signal);
        if (!filled) {
            throw new WebChannelError("SITE_ERROR", "未在豆包页面找到对话框输入框，请打开内置浏览器确认页面正常", "doubao");
        }
        await submitComposerPrompt(env.tabId, DOUBAO_CHAT_CONFIG.sendButtonSelectors, env.signal);

        env.onStageChange?.("generating");
        const startedAt = Date.now();
        const timeoutMs = 10 * 60 * 1000;

        while (Date.now() - startedAt < timeoutMs) {
            assertNotAborted(env.signal);
            await sleepAbortable(2500, env.signal);

            const midGate = await checkVerificationGate(env.tabId);
            if (midGate.blocked) {
                throw new WebChannelError(
                    midGate.kind === "captcha" ? "NEEDS_VERIFICATION" : "NOT_LOGGED_IN",
                    midGate.reason || "豆包需要登录或人工验证",
                    "doubao",
                );
            }

            const nowMedia = await snapshotPageMedia(env.tabId);
            const newVideos = nowMedia.videoUrls.filter((u) => !knownVideos.has(u));
            if (newVideos.length > 0) {
                await sleepAbortable(1500, env.signal);
                env.onStageChange?.("fetching");
                const targetUrl = newVideos[newVideos.length - 1];
                try {
                    return await fetchVideoAsBlob(env.tabId, env.profileKey, targetUrl, siteMeta?.url);
                } catch {
                    const dl = await tryDoubaoDownloadLatest(env.tabId, "video");
                    if (dl) {
                        const mimeType = dl.mimeType.startsWith("video/") ? dl.mimeType : "video/mp4";
                        return { blob: base64ToBlob(dl.dataBase64, mimeType), mimeType };
                    }
                }
            }
        }

        throw new WebChannelError("TIMEOUT", "豆包网页端视频生成超时，请打开内置浏览器查看进度", "doubao");
    },
};
