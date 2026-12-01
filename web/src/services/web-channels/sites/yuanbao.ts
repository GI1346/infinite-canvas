import { nanoid } from "nanoid";

import { getWebSiteMeta } from "../catalog";
import {
    WebChannelError,
    type WebDriverTaskEnv,
    type WebImageTaskParams,
    type WebSiteDriver,
} from "../types";
import { createCommonChatDriver, type ChatSiteConfig } from "./chat-common";
import {
    assertNotAborted,
    checkVerificationGate,
    clickButtonByText,
    clickFirstVisible,
    fetchMediaAsDataUrl,
    focusAndFillInput,
    requireDesktopBrowser,
    sleepAbortable,
    snapshotPageMedia,
    submitComposerPrompt,
    tryDownloadLatestMediaButton,
    uploadReferenceImagesToTab,
    waitForPageReady,
} from "./dom-utils";

const YUANBAO_CONFIG: ChatSiteConfig = {
    siteId: "yuanbao",
    inputSelectors: [
        'div[contenteditable="true"].ql-editor',
        'div[contenteditable="true"][role="textbox"]',
        'div[contenteditable="true"]',
        'textarea[placeholder*="输入"]',
        'textarea[placeholder*="元宝"]',
        "textarea",
    ],
    sendButtonSelectors: [
        'a[class*="send-btn"]',
        'button[class*="send-btn"]',
        'button[aria-label*="发送"]',
        '#yuanbao-send-btn',
        'button[type="submit"]',
    ],
    fileInputSelectors: ['input[type="file"][accept*="image"]', 'input[type="file"]'],
    attachTriggerSelectors: [
        'button[aria-label*="上传"]',
        'button[aria-label*="图片"]',
        '[class*="upload-btn"]',
    ],
    newChatSelectors: [
        'button[aria-label*="新对话"]',
        '[class*="new-chat"]',
        'a[href="/chat/"]',
    ],
    newChatUrl: "https://yuanbao.tencent.com/",
    stopButtonSelectors: [
        'button[aria-label*="停止"]',
        '[class*="stop-btn"]',
        '[class*="agent-chat__stop"]',
        '[class*="icon-yb-ic_stop"]',
        'a[class*="stop"]',
    ],
    assistantMessageSelectors: [
        '[class*="agent-chat__bubble--ai"]',
        '[class*="agent-chat__speech-text"]',
        '[class*="hyc-content-md"]',
        '[class*="hyc-component-text"]',
        '[class*="markdown-body"]',
        '[class*="assistant-message"]',
    ],
    thinkingBlockSelectors: [
        '.hyc-component-deepsearch-cot__think',
        '[class*="cot__think"]',
        '[class*="reason"]',
        '[class*="think"]',
        '[class*="toolbar"]',
        '[class*="footer"]',
        "details",
    ],
    generatedImageSelectors: [
        '[class*="agent-chat__bubble--ai"] img',
        'img[src*="myqcloud.com"]',
        'img[src*="qpic.cn"]',
    ],
    loginIndicators: [
        '[class*="avatar"]',
        'img[alt*="头像"]',
        'div[contenteditable="true"]',
    ],
    loggedOutIndicators: [
        'button[class*="login"]',
        '[class*="login-btn"]',
    ],
    modelModeTexts: {
        "yuanbao-t1": ["深度思考"],
        "yuanbao-deepseek-r1": ["深度思考"],
    },
    imagePromptPrefix: "请用AI画图功能生成图片：",
};

const yuanbaoCommon = createCommonChatDriver(YUANBAO_CONFIG);

function readDataUrlDimensions(dataUrl: string): Promise<{ width: number; height: number } | null> {
    if (typeof Image === "undefined") return Promise.resolve(null);
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve({ width: img.naturalWidth || 0, height: img.naturalHeight || 0 });
        img.onerror = () => resolve(null);
        img.src = dataUrl;
    });
}

async function tryYuanbaoLightboxOriginal(
    tabId: string,
    profileKey: string,
    thumbUrl: string,
    referer: string | undefined,
    signal?: AbortSignal,
): Promise<string | null> {
    const api = requireDesktopBrowser("yuanbao");
    const beforeAll = await snapshotPageMedia(tabId).catch(() => ({ imageUrls: [], videoUrls: [] }));
    const beforeSet = new Set(beforeAll.imageUrls);

    const clicked = await api
        .evalScript<boolean>({
            tabId,
            script: `(() => {
                const target = ${JSON.stringify(thumbUrl)};
                const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
                    const s = img.currentSrc || img.src || '';
                    const r = img.getBoundingClientRect();
                    return s === target && r.width >= 60 && r.height >= 60;
                });
                const pick = imgs[imgs.length - 1];
                if (!pick) return false;
                pick.scrollIntoView({ block: 'center', inline: 'center' });
                pick.click();
                return true;
            })()`,
        })
        .catch(() => false);
    if (!clicked) return null;

    try {
        await sleepAbortable(1100, signal);

        // 1. Prefer Yuanbao's native download button inside the fullscreen preview lightbox (gets full 2K original).
        const nativeDl = await tryDownloadLatestMediaButton(tabId, "image").catch(() => null);
        if (nativeDl?.dataBase64) {
            const mime = nativeDl.mimeType.startsWith("image/") ? nativeDl.mimeType : "image/png";
            return `data:${mime};base64,${nativeDl.dataBase64}`;
        }

        // 2. Otherwise inspect the fullscreen lightbox's newly mounted full-size <img>.
        const hdUrl = await api
            .evalScript<string>({
                tabId,
                script: `(() => {
                    const before = new Set(${JSON.stringify(Array.from(beforeSet))});
                    const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
                        if (!img.complete) return false;
                        const nw = img.naturalWidth || 0;
                        const nh = img.naturalHeight || 0;
                        if (Math.max(nw, nh) < 600) return false;
                        const r = img.getBoundingClientRect();
                        if (r.width < 220 || r.height < 220) return false;
                        const s = img.currentSrc || img.src || '';
                        return Boolean(s) && !before.has(s);
                    });
                    imgs.sort((a, b) => (b.naturalWidth * b.naturalHeight) - (a.naturalWidth * a.naturalHeight));
                    return imgs[0] ? (imgs[0].currentSrc || imgs[0].src || '') : '';
                })()`,
            })
            .catch(() => "");

        if (hdUrl) {
            return await fetchMediaAsDataUrl(tabId, profileKey, hdUrl, referer).catch(() => null);
        }
        return null;
    } finally {
        await api
            .evalScript({
                tabId,
                script: `(() => {
                    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                    const closeBtn = Array.from(document.querySelectorAll('button, [role="button"], [class*="close" i]')).find((el) => {
                        const r = el.getBoundingClientRect();
                        if (r.width < 16 || r.height < 16 || r.width > 64 || r.height > 64) return false;
                        const t = ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '') + ' ' + String(el.className || '')).toLowerCase();
                        return r.top < 120 && r.right > window.innerWidth - 160 && (t.includes('close') || t.includes('关闭'));
                    });
                    if (closeBtn) closeBtn.click();
                })()`,
            })
            .catch(() => {});
    }
}

export const yuanbaoDriver: WebSiteDriver = {
    siteId: "yuanbao",
    checkLogin: yuanbaoCommon.checkLogin,
    runText: yuanbaoCommon.runText,

    runImage: async (env: WebDriverTaskEnv, params: WebImageTaskParams) => {
        const siteMeta = getWebSiteMeta("yuanbao");
        const api = requireDesktopBrowser("yuanbao");
        env.onStageChange?.("submitting");
        await waitForPageReady(env.tabId, 18000, env.signal);

        const gate = await checkVerificationGate(env.tabId);
        if (gate.blocked) {
            throw new WebChannelError(
                gate.kind === "captcha" ? "NEEDS_VERIFICATION" : "NOT_LOGGED_IN",
                gate.reason || "请先在内置浏览器中登录腾讯元宝账号",
                "yuanbao",
            );
        }

        const hydrateDeadline = Date.now() + 9000;
        while (Date.now() < hydrateDeadline) {
            assertNotAborted(env.signal);
            const readyInput = await api
                .evalScript<boolean>({
                    tabId: env.tabId,
                    script: `Boolean(document.querySelector('textarea, [contenteditable="true"], [role="textbox"]'))`,
                })
                .catch(() => false);
            if (readyInput) break;
            await sleepAbortable(350, env.signal);
        }

        if (env.autoNewChat) {
            const clicked = await clickFirstVisible(env.tabId, YUANBAO_CONFIG.newChatSelectors).catch(() => false);
            if (!clicked) {
                await api.navigate({ tabId: env.tabId, url: YUANBAO_CONFIG.newChatUrl! });
                await waitForPageReady(env.tabId, 15000, env.signal);
            } else {
                await sleepAbortable(650, env.signal);
            }
        }

        // Ensure Yuanbao "AI 生图" mode is enabled (skip clicking if already active in bottom toolbar).
        const alreadyInImageMode = await api
            .evalScript<boolean>({
                tabId: env.tabId,
                script: `(() => {
                    return Array.from(document.querySelectorAll('div, button, span')).some((el) => {
                        const r = el.getBoundingClientRect();
                        if (r.top < window.innerHeight * 0.55 || r.left < 220 || r.width > 240 || r.height > 48) return false;
                        const t = (el.innerText || '').trim();
                        return t.includes('Hy Image') || t.includes('Image3') || t.includes('2K');
                    });
                })()`,
            })
            .catch(() => false);

        const switchedImageMode =
            alreadyInImageMode ||
            (await clickButtonByText(env.tabId, ["AI 生图", "AI生图", "画图"], 'button, [role="button"], div, span', {
                minX: 220,
                minYRatio: 0.55,
            }).catch(() => false));
        if (switchedImageMode && !alreadyInImageMode) {
            await sleepAbortable(550, env.signal);
        }

        // Select requested aspect ratio in Yuanbao's bottom bar if available.
        if (params.aspectRatio && params.aspectRatio !== "auto") {
            const openedRatio = await api
                .evalScript<boolean>({
                    tabId: env.tabId,
                    script: `(() => {
                        const want = ${JSON.stringify(params.aspectRatio)};
                        const candidates = Array.from(document.querySelectorAll('button, [role="button"], div, span')).filter((el) => {
                            const s = getComputedStyle(el);
                            if (s.display === 'none' || s.visibility === 'hidden') return false;
                            const r = el.getBoundingClientRect();
                            if (r.top < window.innerHeight * 0.55 || r.left < 240 || r.width < 28 || r.width > 120 || r.height < 18 || r.height > 48) return false;
                            const t = (el.innerText || '').trim();
                            return /^\\d+:\\d+$/.test(t) || t.includes('比例');
                        });
                        if (!candidates.length) return false;
                        candidates.sort((a, b) => a.getBoundingClientRect().width * a.getBoundingClientRect().height - b.getBoundingClientRect().width * b.getBoundingClientRect().height);
                        if ((candidates[0].innerText || '').trim() === want) return false;
                        candidates[0].click();
                        return true;
                    })()`,
                })
                .catch(() => false);
            if (openedRatio) {
                await sleepAbortable(320, env.signal);
                await clickButtonByText(env.tabId, [params.aspectRatio], 'button, [role="button"], [role="option"], li, div', {
                    minX: 220,
                    minYRatio: 0.25,
                }).catch(() => {});
                await sleepAbortable(220, env.signal);
            }
        }

        const before = await snapshotPageMedia(env.tabId);
        const knownImages = new Set(before.imageUrls);

        if (params.references.length) {
            await uploadReferenceImagesToTab(env.tabId, YUANBAO_CONFIG.fileInputSelectors, params.references, {
                triggerUploadButtonSelectors: YUANBAO_CONFIG.attachTriggerSelectors,
                signal: env.signal,
            });
            const afterUpload = await snapshotPageMedia(env.tabId);
            afterUpload.imageUrls.forEach((u) => knownImages.add(u));
        }

        const ratioHint = params.aspectRatio && params.aspectRatio !== "auto" ? `，画幅比例 ${params.aspectRatio}` : "";
        const cleanPrompt = params.prompt.trim();
        const needsPrefix = !switchedImageMode && !/^(?:请|帮我)?(?:用.{0,10})?(?:生成|画|draw|create|generate)/i.test(cleanPrompt);
        const finalPrompt = `${needsPrefix ? YUANBAO_CONFIG.imagePromptPrefix : ""}${cleanPrompt}${ratioHint}`;

        const filled = await focusAndFillInput(env.tabId, YUANBAO_CONFIG.inputSelectors, finalPrompt, env.signal);
        if (!filled) {
            throw new WebChannelError("SITE_ERROR", "未在腾讯元宝页面找到对话框输入框，请打开内置浏览器确认页面正常", "yuanbao");
        }
        await submitComposerPrompt(env.tabId, YUANBAO_CONFIG.sendButtonSelectors, env.signal);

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
                    midGate.reason || "腾讯元宝需要登录或人工验证",
                    "yuanbao",
                );
            }

            const nowMedia = await snapshotPageMedia(env.tabId);
            const newImages = nowMedia.imageUrls.filter((u) => !knownImages.has(u));
            if (newImages.length > 0) {
                await sleepAbortable(2200, env.signal);
                env.onStageChange?.("fetching");
                const refreshed = await snapshotPageMedia(env.tabId);
                const fresh = refreshed.imageUrls.filter((u) => !knownImages.has(u));
                const picked = (fresh.length ? fresh : newImages).slice(-Math.max(1, params.count));

                const results: Array<{ id: string; dataUrl: string }> = [];
                for (const url of picked) {
                    assertNotAborted(env.signal);
                    // Step 1: Try CDN-upgraded original URL (strips Tencent COS ?imageMogr2 / ?imageView2 crop params).
                    let dataUrl: string | null = null;
                    try {
                        dataUrl = await fetchMediaAsDataUrl(env.tabId, env.profileKey, url, siteMeta?.url);
                    } catch {
                        dataUrl = null;
                    }
                    // Step 2: If the fetched result is still a small square thumbnail (e.g. 400x400),
                    // open Yuanbao's fullscreen lightbox to capture the true 2K full-resolution original!
                    const dims = dataUrl ? await readDataUrlDimensions(dataUrl) : null;
                    const looksLikeThumb = !dataUrl || (dims && Math.max(dims.width, dims.height) <= 520);
                    if (looksLikeThumb) {
                        const lightboxDataUrl = await tryYuanbaoLightboxOriginal(
                            env.tabId,
                            env.profileKey,
                            url,
                            siteMeta?.url,
                            env.signal,
                        ).catch(() => null);
                        if (lightboxDataUrl) {
                            dataUrl = lightboxDataUrl;
                        }
                    }
                    if (dataUrl) {
                        results.push({ id: nanoid(), dataUrl });
                    }
                }
                if (results.length) return results;
            }
        }

        throw new WebChannelError("TIMEOUT", "腾讯元宝网页端生图超时，请打开内置浏览器查看对话框状态", "yuanbao");
    },
};
