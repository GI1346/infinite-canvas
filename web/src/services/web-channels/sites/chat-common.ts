import { nanoid } from "nanoid";

import { getWebSiteMeta } from "../catalog";
import {
    WebChannelError,
    type WebDriverTaskEnv,
    type WebImageTaskParams,
    type WebLoginProbeResult,
    type WebSiteDriver,
    type WebSiteId,
    type WebTextTaskParams,
} from "../types";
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

export type ChatSiteConfig = {
    siteId: WebSiteId;
    inputSelectors: string[];
    sendButtonSelectors: string[];
    fileInputSelectors: string[];
    attachTriggerSelectors?: string[];
    newChatSelectors: string[];
    newChatUrl?: string;
    stopButtonSelectors: string[];
    assistantMessageSelectors: string[];
    thinkingBlockSelectors: string[];
    generatedImageSelectors: string[];
    loginIndicators: string[];
    loggedOutIndicators: string[];
    /** Optional buttons to click for specific modelIds (e.g. R1 deep think toggle). */
    modelModeTexts?: Record<string, string[]>;
    imagePromptPrefix?: string;
    /** Prefer clicking the site's native full-resolution Download button (e.g. Gemini 1792x2400 full-size JPG vs 896x1200 preview). */
    preferNativeDownload?: boolean;
};

type ChatStateSnapshot = {
    messageCount: number;
    lastText: string;
    tailAfterPrompt?: string;
    generating: boolean;
    imageUrls: string[];
};

export async function probeGenericSiteLogin(
    config: Pick<ChatSiteConfig, "siteId" | "inputSelectors" | "loginIndicators" | "loggedOutIndicators">,
    tabId: string,
    profileKey: string,
): Promise<WebLoginProbeResult> {
    const api = requireDesktopBrowser(config.siteId);
    const meta = getWebSiteMeta(config.siteId);

    const gate = await checkVerificationGate(tabId).catch(() => null);
    if (gate?.blocked) {
        if (gate.kind === "captcha") {
            return { status: "needs-verify", detail: gate.reason };
        }
        return { status: "logged-out", detail: gate.reason };
    }

    const domProbe = await api
        .evalScript<{
            hasLoginIndicator: boolean;
            hasLoggedOutIndicator: boolean;
            hasInput: boolean;
            accountHint: string;
        }>({
            tabId,
            script: `(() => {
                const isVisible = (el) => {
                    if (!el) return false;
                    const s = getComputedStyle(el);
                    if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
                    const r = el.getBoundingClientRect();
                    return r.width > 4 && r.height > 4;
                };
                const matchAny = (sels) => {
                    for (const sel of sels) {
                        try {
                            const list = document.querySelectorAll(sel);
                            for (const el of list) {
                                if (isVisible(el)) return el;
                            }
                        } catch {}
                    }
                    return null;
                };
                const loginEl = matchAny(${JSON.stringify(config.loginIndicators)});
                const loggedOutEl = matchAny(${JSON.stringify(config.loggedOutIndicators)});
                const inputEl = matchAny(${JSON.stringify(config.inputSelectors)});
                let accountHint = '';
                if (loginEl) {
                    accountHint = (loginEl.getAttribute('alt') || loginEl.getAttribute('aria-label') || loginEl.getAttribute('title') || loginEl.textContent || '').trim().slice(0, 48);
                }
                return {
                    hasLoginIndicator: Boolean(loginEl),
                    hasLoggedOutIndicator: Boolean(loggedOutEl),
                    hasInput: Boolean(inputEl),
                    accountHint,
                };
            })()`,
        })
        .catch(() => null);

    const cookieCheck = meta
        ? await api
              .checkCookies({
                  profileKey,
                  domains: [...meta.cookieDomains],
                  authCookieNames: [...meta.authCookieNames],
              })
              .catch(() => ({ cookieCount: 0, hasAuthCookie: false }))
        : { cookieCount: 0, hasAuthCookie: false };

    if (domProbe?.hasLoggedOutIndicator && !domProbe.hasLoginIndicator) {
        return { status: "logged-out" };
    }
    if (domProbe?.hasLoginIndicator) {
        return { status: "logged-in", accountHint: domProbe.accountHint || undefined };
    }
    if (cookieCheck.hasAuthCookie && domProbe?.hasInput) {
        return { status: "logged-in" };
    }
    if (cookieCheck.hasAuthCookie) {
        return { status: "logged-in" };
    }
    return { status: "logged-out" };
}

async function readChatState(tabId: string, config: ChatSiteConfig, submittedPrompt = ""): Promise<ChatStateSnapshot> {
    const api = requireDesktopBrowser(config.siteId);
    return await api.evalScript<ChatStateSnapshot>({
        tabId,
        script: `(() => {
            const isVisible = (el) => {
                if (!el) return false;
                const s = getComputedStyle(el);
                if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
                const r = el.getBoundingClientRect();
                return r.width > 4 && r.height > 4;
            };
            const msgSelectors = ${JSON.stringify(config.assistantMessageSelectors)};
            const thinkSelectors = ${JSON.stringify(config.thinkingBlockSelectors)};
            const stopSelectors = ${JSON.stringify(config.stopButtonSelectors)};
            const imgSelectors = ${JSON.stringify(config.generatedImageSelectors)};
            const submittedPrompt = ${JSON.stringify(submittedPrompt.trim())};

            const isInsideSidebarOrChrome = (el) => {
                let cur = el?.parentElement;
                while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement) {
                    const tag = cur.tagName;
                    if (tag === 'NAV' || tag === 'ASIDE' || tag === 'HEADER') return true;
                    const role = (cur.getAttribute('role') || '').toLowerCase();
                    if (role === 'navigation') return true;
                    const cr = cur.getBoundingClientRect();
                    const tid = (cur.getAttribute('data-testid') || '').toLowerCase();
                    const cls = typeof cur.className === 'string' ? cur.className.toLowerCase() : '';
                    // Match only true narrow sidebars/nav panels or tiny avatar containers — never match <body class="...sidebar..."> or <main>.
                    if ((cls.includes('sidebar') || tid.includes('sidebar') || cls.includes('yb-nav') || cls.includes('conv-list')) && cr.width > 0 && cr.width <= 420 && cr.right <= 460) {
                        return true;
                    }
                    if ((cls.includes('avatar') || tid.includes('avatar')) && cr.width > 0 && cr.width <= 120 && cr.height <= 120) {
                        return true;
                    }
                    cur = cur.parentElement;
                }
                return false;
            };

            let messages = [];
            for (const sel of msgSelectors) {
                try {
                    const found = Array.from(document.querySelectorAll(sel)).filter((el) => {
                        if (!isVisible(el)) return false;
                        if (isInsideSidebarOrChrome(el)) return false;
                        // Skip pure user-turn containers when using broad article/turn selectors.
                        if (el.querySelector('[data-message-author-role="user"]') && !el.querySelector('[data-message-author-role="assistant"]')) {
                            return false;
                        }
                        if (submittedPrompt && (el.innerText || '').trim() === submittedPrompt) {
                            return false;
                        }
                        return true;
                    });
                    if (found.length) {
                        messages = found;
                        break;
                    }
                } catch {}
            }
            // Universal fallback if a site (e.g. Grok / ChatGPT canvas card) changed class names:
            // scan main content area for visible non-sidebar markdown/prose/message/card blocks.
            if (!messages.length) {
                const root = document.querySelector('main') || document.body;
                if (root) {
                    const fallback = Array.from(
                        root.querySelectorAll('[data-testid="chatgpt-writing-block"], [class*="writing-block" i], [role="article"], [class*="markdown" i], [class*="prose" i], [class*="response" i], [class*="message" i], [class*="bubble" i], article'),
                    ).filter((el) => {
                        if (!isVisible(el) || isInsideSidebarOrChrome(el)) return false;
                        const r = el.getBoundingClientRect();
                        if (window.innerWidth > 700 && r.left < 240) return false;
                        if (r.width < 120 || r.height < 20) return false;
                        const isWritingCard = el.matches('[data-testid="chatgpt-writing-block"], [class*="writing-block" i]') || Boolean(el.closest('[data-testid="chatgpt-writing-block"], [class*="writing-block" i]'));
                        if (!isWritingCard && el.querySelector('textarea, #prompt-textarea, [contenteditable="true"]')) return false;
                        if (el.closest('nav, aside, header, form')) return false;
                        const txt = (el.innerText || '').trim();
                        if (!txt || txt.length < 12) return false;
                        if (submittedPrompt && txt === submittedPrompt) return false;
                        return true;
                    });
                    const pruned = fallback.filter((el) => el.getBoundingClientRect().height < window.innerHeight * 4);
                    if (pruned.length) messages = pruned;
                }
            }

            const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'BLOCKQUOTE', 'TR', 'SECTION', 'ARTICLE']);
            const serializeNode = (el) => {
                if (!el) return '';
                if (el.nodeType === 3) return el.nodeValue || '';
                if (el.nodeType !== 1) return '';
                const tag = el.tagName;
                if (tag === 'BR') return '\\n';
                let out = '';
                for (const child of el.childNodes) out += serializeNode(child);
                if (BLOCK_TAGS.has(tag)) return out + '\\n';
                return out;
            };
            const stripNoiseChrome = (rootClone) => {
                const noiseSelectors = [
                    ...thinkSelectors,
                    '[data-bf-skip="1"]',
                    '#onetrust-consent-sdk',
                    '#onetrust-pc-sdk',
                    '[id*="onetrust" i]',
                    '[class*="onetrust" i]',
                    '[class*="cookie-banner" i]',
                    '[class*="cookie-consent" i]',
                    '[role="status"]',
                    '[role="alert"]',
                    '[role="dialog"]',
                    '[role="alertdialog"]',
                    '[aria-live]',
                    '.cdk-visually-hidden',
                    '[class*="visually-hidden" i]',
                    '[class*="sr-only" i]',
                    '.code-block-decoration',
                    '.hyc-common-markdown__code__hd',
                    '[data-testid*="action"]',
                    '[data-testid*="feedback"]',
                    '[data-testid*="suggest"]',
                    '[data-testid*="upsell"]',
                    '[class*="message-action" i]',
                    '[class*="action-bar" i]',
                    '[class*="feedback" i]',
                    '[class*="suggest" i]',
                    'svg',
                    'style',
                    'script',
                ];
                for (const sel of noiseSelectors) {
                    try {
                        rootClone.querySelectorAll(sel).forEach((el) => el.remove());
                    } catch {}
                }
                // Strip short action buttons and single-line follow-up suggestion chips (<= 72 chars without newlines)
                // while NEVER deleting ChatGPT "写作" canvas cards or multi-line response cards!
                try {
                    rootClone.querySelectorAll('button, [role="button"]').forEach((el) => {
                        if (el.closest('[data-testid="chatgpt-writing-block"], [class*="writing-block" i]')) return;
                        const txt = (el.textContent || '').trim();
                        if (txt.length <= 32 || (txt.length <= 72 && !txt.includes('\\n'))) el.remove();
                    });
                } catch {}
            };
            const cleanTrailingChrome = (text) => {
                return String(text || '')
                    .trim()
                    .replace(/^(?:ChatGPT\\s*说[：:]?|Gemini\\s*说[：:]?|Grok\\s*说[：:]?|Grok|写作|文本|回复)\\s*\\n+/i, '')
                    .replace(/(?:\\n|^)\\s*(?:Grok\\s*已完成回复|Grok\\s*has\\s*finished|隐私偏好中心|Privacy\\s*Preference\\s*Center)[\\s\\S]*$/i, '')
                    .replace(/(?:\\n|^)\\s*(?:ChatGPT\\s*可能会出错[^\\n]*|最新一条回复|思考|Gemini\\s*是一款[^\\n]*|内容由\\s*AI\\s*生成[^\\n]*|Ask,\\s*create\\s*images[^\\n]*|询问\\s*ChatGPT|问问\\s*Gemini|有问题，尽管问[^\\n]*)\\s*$/gi, '')
                    .trim();
            };
            const extractCleanText = (node) => {
                if (!node) return '';
                const clone = node.cloneNode(true);
                stripNoiseChrome(clone);
                return cleanTrailingChrome(serializeNode(clone).replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n'));
            };

            const lastEl = messages[messages.length - 1];
            const lastText = extractCleanText(lastEl);

            // Universal selector-independent fallback (handles ChatGPT "写作" canvas cards, Grok cards, etc.):
            // mark live sidebars before cloning so left history lists (e.g. Yuanbao/Grok) NEVER leak into tailAfterPrompt!
            let tailAfterPrompt = '';
            if (submittedPrompt && submittedPrompt.length >= 2) {
                const markedSkip = [];
                const markSkip = (el) => {
                    if (!el || el === document.body || el === document.documentElement) return;
                    el.setAttribute('data-bf-skip', '1');
                    markedSkip.push(el);
                };
                try {
                    const mainRoot = document.querySelector('main') || document.body;
                    if (mainRoot) {
                        document
                            .querySelectorAll('nav, aside, header, footer, form, [role="navigation"], [role="status"], [role="alert"], [role="dialog"], [role="alertdialog"], [aria-live], [aria-hidden="true"], #onetrust-consent-sdk, #onetrust-pc-sdk, [id*="onetrust" i], .yb-nav__content-wrapper, .yb-recent-conv-list, .yb-nav-fixed')
                            .forEach(markSkip);
                        // Also skip display:none / visibility:hidden overlays (such as hidden cookie/privacy preference panels in document.body).
                        document.querySelectorAll('div, section, aside').forEach((el) => {
                            if (el === mainRoot || (mainRoot !== document.body && el.contains(mainRoot))) return;
                            const s = getComputedStyle(el);
                            if (s.display === 'none' || s.visibility === 'hidden') {
                                markSkip(el);
                                return;
                            }
                            const r = el.getBoundingClientRect();
                            if (r.width >= 100 && r.width <= 420 && r.left < 60 && r.right <= 460 && r.height >= window.innerHeight * 0.4) {
                                if (!el.querySelector('textarea, #prompt-textarea, [data-testid="chatgpt-writing-block"]')) {
                                    markSkip(el);
                                }
                            }
                        });
                        const clone = mainRoot.cloneNode(true);
                        stripNoiseChrome(clone);
                        const extraDrop = ['nav', 'aside', 'header', 'footer', 'form', 'textarea', '#prompt-textarea', '[class*="input-box" i]', '[class*="composer" i]'];
                        for (const sel of extraDrop) {
                            try { clone.querySelectorAll(sel).forEach((el) => el.remove()); } catch {}
                        }
                        // Only drop composer contenteditables — NEVER drop ChatGPT "写作" canvas cards ([data-testid="chatgpt-writing-block"]).
                        try {
                            clone.querySelectorAll('[contenteditable="true"], [contenteditable="plaintext-only"]').forEach((el) => {
                                if (!el.closest('[data-testid="chatgpt-writing-block"], [class*="writing-block" i], model-response, [class*="agent-chat__bubble--ai"], [role="article"]')) {
                                    el.remove();
                                }
                            });
                        } catch {}
                        const fullMain = serializeNode(clone).replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
                        const anchor = submittedPrompt.slice(0, 60);
                        const idx = fullMain.lastIndexOf(anchor);
                        if (idx >= 0) {
                            tailAfterPrompt = cleanTrailingChrome(fullMain.slice(idx + anchor.length));
                        }
                    }
                } catch {
                } finally {
                    markedSkip.forEach((el) => el.removeAttribute('data-bf-skip'));
                }
            }

            let generating = false;
            for (const sel of stopSelectors) {
                try {
                    const list = Array.from(document.querySelectorAll(sel));
                    if (list.some(isVisible)) {
                        generating = true;
                        break;
                    }
                } catch {}
            }

            const badImgPattern = /(?:avatar|favicon|emoji|sticker|spinner|loading|placeholder|badge|\\.svg(?:\\?|$)|data:image\\/svg)/i;
            const badAltPattern = /(?:头像|avatar|logo|icon|图标)/i;
            const isHiddenDisplayOrVis = (el) => {
                let cur = el;
                for (let depth = 0; depth < 5 && cur && cur.nodeType === 1; depth++) {
                    const s = getComputedStyle(cur);
                    if (s.display === 'none' || s.visibility === 'hidden') return true;
                    cur = cur.parentElement;
                }
                return false;
            };
            const isRealGeneratedImg = (img) => {
                if (!img || !img.complete) return false;
                const nw = img.naturalWidth || 0;
                const nh = img.naturalHeight || 0;
                if (Math.max(nw, nh) < 360 || Math.min(nw, nh) < 220) return false;
                if (isHiddenDisplayOrVis(img)) return false;
                const rect = img.getBoundingClientRect();
                if (rect.width < 96 || rect.height < 96) return false;
                if (window.innerWidth > 700 && rect.right < 240) return false;
                if (isInsideSidebarOrChrome(img)) return false;
                const src = String(img.currentSrc || img.src || '');
                const alt = String(img.alt || '');
                const cls = typeof img.className === 'string' ? img.className : '';
                if (!src || badImgPattern.test(src) || badAltPattern.test(alt) || /avatar|logo/i.test(cls)) return false;
                return true;
            };
            const walkImgsDeep = (root, out) => {
                if (!root || typeof root.querySelectorAll !== 'function') return;
                for (const el of root.querySelectorAll('img')) out.push(el);
                for (const child of root.querySelectorAll('*')) {
                    if (child.shadowRoot) walkImgsDeep(child.shadowRoot, out);
                }
            };
            const imgSet = new Set();
            for (const sel of imgSelectors) {
                try {
                    for (const img of document.querySelectorAll(sel)) {
                        if (isRealGeneratedImg(img)) imgSet.add(img.currentSrc || img.src);
                    }
                } catch {}
            }
            // Fallback broad deep scan (piercing Shadow DOM) for large newly generated images.
            const deepImgs = [];
            walkImgsDeep(document, deepImgs);
            for (const img of deepImgs) {
                if (isRealGeneratedImg(img)) imgSet.add(img.currentSrc || img.src);
            }

            return {
                messageCount: messages.length,
                lastText,
                tailAfterPrompt,
                generating,
                imageUrls: Array.from(imgSet),
            };
        })()`,
    });
}

async function prepareChatDialog(env: WebDriverTaskEnv, config: ChatSiteConfig, modelId: string): Promise<void> {
    const api = requireDesktopBrowser(env.siteId);
    await waitForPageReady(env.tabId, 18000, env.signal);

    const gate = await checkVerificationGate(env.tabId);
    if (gate.blocked) {
        throw new WebChannelError(
            gate.kind === "captcha" ? "NEEDS_VERIFICATION" : "NOT_LOGGED_IN",
            gate.reason || "请先在内置浏览器中完成登录或验证",
            env.siteId,
        );
    }

    // On cold-started background tabs, wait briefly for the SPA chat composer to finish hydrating.
    const hydrateDeadline = Date.now() + 9000;
    while (Date.now() < hydrateDeadline) {
        assertNotAborted(env.signal);
        const readyInput = await api
            .evalScript<boolean>({
                tabId: env.tabId,
                script: `Boolean(document.querySelector('textarea, [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]'))`,
            })
            .catch(() => false);
        if (readyInput) break;
        await sleepAbortable(350, env.signal);
    }

    // Per product decision #3: default reuses current dialog; only start new chat if autoNewChat is toggled on.
    if (env.autoNewChat) {
        const clickedNew = await clickFirstVisible(env.tabId, config.newChatSelectors).catch(() => false);
        if (!clickedNew && config.newChatUrl) {
            await api.navigate({ tabId: env.tabId, url: config.newChatUrl });
            await waitForPageReady(env.tabId, 15000, env.signal);
        } else if (clickedNew) {
            await sleepAbortable(700, env.signal);
        }
    }

    const modeHints = config.modelModeTexts?.[modelId];
    if (modeHints?.length) {
        await clickButtonByText(env.tabId, modeHints, undefined, { minX: 200, minYRatio: 0.55 }).catch(() => {});
        await sleepAbortable(300, env.signal);
    }
}

async function submitChatPrompt(tabId: string, config: ChatSiteConfig, prompt: string, signal?: AbortSignal): Promise<void> {
    const filled = await focusAndFillInput(tabId, config.inputSelectors, prompt, signal);
    if (!filled) {
        throw new WebChannelError(
            "SITE_ERROR",
            `未在 ${getWebSiteMeta(config.siteId)?.name || config.siteId} 页面找到对话框输入框，请打开内置浏览器确认页面已就绪`,
            config.siteId,
        );
    }
    await submitComposerPrompt(tabId, config.sendButtonSelectors, signal);
}

export function createCommonChatDriver(config: ChatSiteConfig): WebSiteDriver {
    const siteMeta = getWebSiteMeta(config.siteId);
    return {
        siteId: config.siteId,
        checkLogin: (tabId, profileKey) => probeGenericSiteLogin(config, tabId, profileKey),

        runText: async (env: WebDriverTaskEnv, params: WebTextTaskParams): Promise<string> => {
            env.onStageChange?.("submitting");
            await prepareChatDialog(env, config, params.modelId);

            // Snapshot BEFORE submit so reusing an existing conversation captures only the new reply.
            const before = await readChatState(env.tabId, config, params.prompt);

            if (params.references.length) {
                await uploadReferenceImagesToTab(env.tabId, config.fileInputSelectors, params.references, {
                    triggerUploadButtonSelectors: config.attachTriggerSelectors,
                    signal: env.signal,
                });
            }

            await submitChatPrompt(env.tabId, config, params.prompt, env.signal);
            env.onStageChange?.("generating");

            const startedAt = Date.now();
            const timeoutMs = 4 * 60 * 1000;
            let lastEmitted = "";
            let stableTicks = 0;
            let sawNewReply = false;

            while (Date.now() - startedAt < timeoutMs) {
                assertNotAborted(env.signal);
                await sleepAbortable(700, env.signal);

                const gate = await checkVerificationGate(env.tabId);
                if (gate.blocked) {
                    throw new WebChannelError(
                        gate.kind === "captcha" ? "NEEDS_VERIFICATION" : "NOT_LOGGED_IN",
                        gate.reason || "任务暂停：请在内置浏览器中完成验证",
                        env.siteId,
                    );
                }

                const snap = await readChatState(env.tabId, config, params.prompt);
                const selectorText = (snap.lastText || "").trim();
                const tailText = (snap.tailAfterPrompt || "").trim();
                const selectorChanged =
                    Boolean(selectorText) &&
                    selectorText !== params.prompt.trim() &&
                    (snap.messageCount > before.messageCount || selectorText !== (before.lastText || "").trim());
                const tailChanged =
                    tailText.length >= 6 &&
                    tailText !== params.prompt.trim() &&
                    tailText !== (before.tailAfterPrompt || "").trim();
                const effectiveText =
                    selectorChanged && selectorText.length >= tailText.length * 0.5
                        ? selectorText
                        : tailChanged
                          ? tailText
                          : selectorChanged
                            ? selectorText
                            : "";
                const isNewMessage = Boolean(effectiveText) && effectiveText !== params.prompt.trim();

                if (isNewMessage) {
                    sawNewReply = true;
                    if (effectiveText !== lastEmitted) {
                        lastEmitted = effectiveText;
                        stableTicks = 0;
                        env.onStageChange?.("fetching");
                        params.onDelta(lastEmitted);
                    } else if (!snap.generating) {
                        stableTicks++;
                    }
                } else if (!snap.generating && sawNewReply) {
                    stableTicks++;
                }

                // Wait slightly longer (~3.5s) if only a very short heading has appeared so multi-block replies don't cut off early.
                const requiredStableTicks = lastEmitted.trim().length < 60 ? 5 : 3;
                if (sawNewReply && !snap.generating && stableTicks >= requiredStableTicks && lastEmitted.trim()) {
                    return lastEmitted.trim();
                }
            }

            if (lastEmitted.trim()) return lastEmitted.trim();
            throw new WebChannelError("TIMEOUT", `${siteMeta?.name || config.siteId} 网页端响应超时，请打开内置浏览器查看对话框状态`, env.siteId);
        },

        runImage: async (env: WebDriverTaskEnv, params: WebImageTaskParams): Promise<Array<{ id: string; dataUrl: string }>> => {
            env.onStageChange?.("submitting");
            await prepareChatDialog(env, config, params.modelId);

            // Snapshot existing images BEFORE submit.
            const beforeMedia = await snapshotPageMedia(env.tabId);
            const beforeState = await readChatState(env.tabId, config);
            const knownImages = new Set([...beforeMedia.imageUrls, ...beforeState.imageUrls]);

            if (params.references.length) {
                await uploadReferenceImagesToTab(env.tabId, config.fileInputSelectors, params.references, {
                    triggerUploadButtonSelectors: config.attachTriggerSelectors,
                    signal: env.signal,
                });
                // Also record uploaded preview thumbnails so we never return the user's own reference image!
                const afterUpload = await snapshotPageMedia(env.tabId);
                afterUpload.imageUrls.forEach((url) => knownImages.add(url));
            }

            const ratioHint = params.aspectRatio && params.aspectRatio !== "auto" ? `，画幅比例 ${params.aspectRatio}` : "";
            const prefix = config.imagePromptPrefix || "请直接生成图片：";
            const finalPrompt = /^(?:请|帮我)?(?:用.{0,10})?(?:生成|画|draw|create|generate)/i.test(params.prompt.trim())
                ? `${params.prompt.trim()}${ratioHint}`
                : `${prefix}${params.prompt.trim()}${ratioHint}`;

            await submitChatPrompt(env.tabId, config, finalPrompt, env.signal);
            env.onStageChange?.("generating");

            const startedAt = Date.now();
            const timeoutMs = 4 * 60 * 1000;
            let stableEmptyAfterStop = 0;
            let stableCandidateTicks = 0;

            while (Date.now() - startedAt < timeoutMs) {
                assertNotAborted(env.signal);
                await sleepAbortable(1200, env.signal);

                const gate = await checkVerificationGate(env.tabId);
                if (gate.blocked) {
                    throw new WebChannelError(
                        gate.kind === "captcha" ? "NEEDS_VERIFICATION" : "NOT_LOGGED_IN",
                        gate.reason || "任务暂停：请在内置浏览器中完成验证",
                        env.siteId,
                    );
                }

                const [media, state] = await Promise.all([
                    snapshotPageMedia(env.tabId),
                    readChatState(env.tabId, config),
                ]);
                const candidates = Array.from(new Set([...state.imageUrls, ...media.imageUrls])).filter(
                    (url) => !knownImages.has(url),
                );
                if (candidates.length > 0) stableCandidateTicks++;
                else stableCandidateTicks = 0;

                // Wait until generation stops (so progressive blurry previews on ChatGPT/Gemini finish sharpening),
                // or proceed after ~4.8s if a new sharp image is already visible on screen.
                if (candidates.length > 0 && (!state.generating || stableCandidateTicks >= 4)) {
                    await sleepAbortable(1800, env.signal);
                    env.onStageChange?.("fetching");
                    const [freshMedia, freshState] = await Promise.all([
                        snapshotPageMedia(env.tabId),
                        readChatState(env.tabId, config),
                    ]);
                    const freshCandidates = Array.from(new Set([...freshState.imageUrls, ...freshMedia.imageUrls])).filter(
                        (url) => !knownImages.has(url),
                    );
                    const picked = (freshCandidates.length ? freshCandidates : candidates).slice(-Math.max(1, params.count));
                    const results: Array<{ id: string; dataUrl: string }> = [];
                    if (config.preferNativeDownload && picked.length === 1) {
                        const nativeDl = await tryDownloadLatestMediaButton(env.tabId, "image").catch(() => null);
                        if (nativeDl?.dataBase64) {
                            const mime = nativeDl.mimeType.startsWith("image/") ? nativeDl.mimeType : "image/jpeg";
                            return [{ id: nanoid(), dataUrl: `data:${mime};base64,${nativeDl.dataBase64}` }];
                        }
                    }
                    for (const url of picked) {
                        assertNotAborted(env.signal);
                        try {
                            const dataUrl = await fetchMediaAsDataUrl(env.tabId, env.profileKey, url, siteMeta?.url);
                            results.push({ id: nanoid(), dataUrl });
                        } catch {
                            // Try next candidate if one URL is transient.
                        }
                    }
                    if (results.length) return results;
                }

                // Only treat as a pure-text refusal if the assistant actually produced substantial non-loading text
                // (never abort early while Gemini/ChatGPT has an empty skeleton <model-response> still painting the image!).
                const replyText = (state.lastText || "").trim();
                const hasMeaningfulText = replyText.length >= 24 && replyText !== beforeState.lastText;
                if (!state.generating && state.messageCount > beforeState.messageCount && hasMeaningfulText && candidates.length === 0) {
                    stableEmptyAfterStop++;
                    const looksInProgress = /(?:正在|生成中|绘制中|稍候|creating|generating|image|图片|已创建)/i.test(replyText);
                    if (stableEmptyAfterStop >= (looksInProgress ? 48 : 30)) {
                        const dl = await tryDownloadLatestMediaButton(env.tabId, "image").catch(() => null);
                        if (dl?.dataBase64) {
                            const mime = dl.mimeType.startsWith("image/") ? dl.mimeType : "image/png";
                            return [{ id: nanoid(), dataUrl: `data:${mime};base64,${dl.dataBase64}` }];
                        }
                        throw new WebChannelError(
                            "SITE_ERROR",
                            `${siteMeta?.name || config.siteId} 返回了文本回复但未检测到生成的图片，请打开内置浏览器查看对话框`,
                            env.siteId,
                        );
                    }
                } else {
                    stableEmptyAfterStop = 0;
                }
            }

            throw new WebChannelError("TIMEOUT", `${siteMeta?.name || config.siteId} 网页端生图超时，请打开内置浏览器查看`, env.siteId);
        },
    };
}
