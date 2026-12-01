import { nanoid } from "nanoid";

import { getWebSiteMeta } from "../catalog";
import {
    WebChannelError,
    type WebDriverTaskEnv,
    type WebImageTaskParams,
    type WebLoginProbeResult,
    type WebSiteDriver,
    type WebVideoTaskParams,
} from "../types";
import { probeGenericSiteLogin } from "./chat-common";
import {
    assertNotAborted,
    base64ToBlob,
    checkVerificationGate,
    clickButtonByText,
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

const FLOW_INPUT_SELECTORS = [
    'textarea[placeholder*="描述" i]',
    'textarea[placeholder*="prompt" i]',
    'textarea[placeholder*="describe" i]',
    'textarea[placeholder*="generate" i]',
    'textarea[aria-label*="prompt" i]',
    '[contenteditable="true"][data-placeholder*="描述"]',
    '[role="textbox"][contenteditable="true"]',
    'div[contenteditable="true"][data-slate-editor="true"]',
    '[contenteditable="plaintext-only"]',
    'div[contenteditable="true"]',
    "textarea",
];

const FLOW_SEND_SELECTORS = [
    'button[aria-label*="Generate" i]',
    'button[aria-label*="Create" i]',
    'button[aria-label*="Submit" i]',
    'button[aria-label*="Send" i]',
    'button[aria-label*="生成"]',
    'button[aria-label*="发送"]',
    'button[aria-label*="提交"]',
    'button[type="submit"]',
];

const FLOW_FILE_INPUT_SELECTORS = ['input[type="file"][accept*="image"]', 'input[type="file"]'];

const FLOW_LOGIN_CONFIG = {
    siteId: "flow" as const,
    inputSelectors: FLOW_INPUT_SELECTORS,
    loginIndicators: [
        'a[href*="/fx/tools/flow/project/"]',
        'a[href*="/project/"]',
        'img[src*="googleusercontent.com"]',
        'img[src*="storage.googleapis.com"]',
        'button[aria-label*="Google Account" i]',
        'a[aria-label*="Google Account" i]',
        'button[aria-label*="New project" i]',
        'textarea[placeholder*="prompt" i]',
        'textarea[placeholder*="generate" i]',
    ],
    loggedOutIndicators: [
        'a[href*="accounts.google.com/ServiceLogin"]',
        'a[href*="accounts.google.com/v3/signin"]',
        'button[aria-label*="Sign in" i]',
    ],
};

async function ensureFlowWorkspace(env: WebDriverTaskEnv): Promise<void> {
    await waitForPageReady(env.tabId, 20000, env.signal);
    const gate = await checkVerificationGate(env.tabId);
    if (gate.blocked) {
        throw new WebChannelError(
            gate.kind === "captcha" ? "NEEDS_VERIFICATION" : "NOT_LOGGED_IN",
            gate.reason || "请先在内置浏览器中登录 Google Flow 账号",
            "flow",
        );
    }

    // Wait briefly on cold-started tabs for Flow's SPA workspace or "New project" button to hydrate.
    let hasPromptInput = false;
    const hydrateDeadline = Date.now() + 8000;
    while (Date.now() < hydrateDeadline) {
        assertNotAborted(env.signal);
        hasPromptInput = await requireDesktopBrowser("flow").evalScript<boolean>({
            tabId: env.tabId,
            script: `(() => {
                const sels = ${JSON.stringify(FLOW_INPUT_SELECTORS)};
                return sels.some((s) => {
                    try {
                        const el = document.querySelector(s);
                        if (!el) return false;
                        const r = el.getBoundingClientRect();
                        return r.width > 40 && r.height > 20;
                    } catch { return false; }
                });
            })()`,
        }).catch(() => false);
        if (hasPromptInput) break;
        const hasProjectBtn = await requireDesktopBrowser("flow").evalScript<boolean>({
            tabId: env.tabId,
            script: `(() => {
                const txt = (document.body?.innerText || '').toLowerCase();
                return txt.includes('new project') || txt.includes('create with flow') || txt.includes('新建项目');
            })()`,
        }).catch(() => false);
        if (hasProjectBtn) break;
        await sleepAbortable(350, env.signal);
    }

    if (env.autoNewChat || !hasPromptInput) {
        const entered = await clickButtonByText(env.tabId, ["new project", "create with flow", "新建项目", "开始创作"]);
        if (entered) {
            await sleepAbortable(1800, env.signal);
            await waitForPageReady(env.tabId, 15000, env.signal);
        }
    }
}

async function selectFlowModeAndModel(env: WebDriverTaskEnv, kind: "image" | "video", modelId: string, hasRefs: boolean): Promise<void> {
    if (kind === "image") {
        await clickButtonByText(env.tabId, ["images", "文生图"], undefined, { minYRatio: 0.45 }).catch(() => {});
        await sleepAbortable(350, env.signal);
        const modelLabels: Record<string, string[]> = {
            "imagen-4": ["imagen 4"],
            "nano-banana-pro": ["nano banana pro"],
            "nano-banana-2": ["nano banana 2"],
        };
        if (modelLabels[modelId]) {
            await clickButtonByText(env.tabId, modelLabels[modelId], undefined, { minYRatio: 0.35 }).catch(() => {});
            await sleepAbortable(250, env.signal);
        }
    } else {
        if (hasRefs) {
            await clickButtonByText(env.tabId, ["frames to video", "ingredients to video", "图生视频", "首尾帧"], undefined, { minYRatio: 0.45 }).catch(() => {});
        } else {
            await clickButtonByText(env.tabId, ["text to video", "文生视频"], undefined, { minYRatio: 0.45 }).catch(() => {});
        }
        await sleepAbortable(350, env.signal);
        const modelLabels: Record<string, string[]> = {
            "veo-3-fast": ["veo 3 - fast", "veo 3 fast", "veo 3.1 - fast"],
            "veo-3-quality": ["veo 3 - quality", "veo 3 quality", "veo 3.1 - quality"],
            "veo-2-fast": ["veo 2 - fast", "veo 2 fast"],
        };
        if (modelLabels[modelId]) {
            await clickButtonByText(env.tabId, modelLabels[modelId], undefined, { minYRatio: 0.35 }).catch(() => {});
            await sleepAbortable(250, env.signal);
        }
    }
}

async function tryFlowAspectRatio(tabId: string, ratio: string | undefined, signal?: AbortSignal) {
    if (!ratio || ratio === "auto") return;
    const patterns =
        ratio === "9:16" || ratio === "3:4" || ratio === "2:3"
            ? ["portrait", "9:16", "竖屏"]
            : ratio === "16:9" || ratio === "4:3" || ratio === "3:2"
              ? ["landscape", "16:9", "横屏"]
              : ratio === "1:1"
                ? ["square", "1:1", "方形"]
                : [ratio];
    await clickButtonByText(tabId, patterns).catch(() => {});
    await sleepAbortable(200, signal);
}

async function tryFlowContextMenuDownload(
    tabId: string,
    targetImgUrl: string,
    mode: "2k" | "1k",
    signal?: AbortSignal,
): Promise<{ mimeType: string; dataBase64: string } | null> {
    const api = requireDesktopBrowser("flow");
    // Step 1: Open the context menu on the newly generated image card.
    const openedMenu = await api.evalScript<boolean>({
        tabId,
        script: `(() => {
            const targetUrl = ${JSON.stringify(targetImgUrl)};
            const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
                const s = img.currentSrc || img.src || '';
                const r = img.getBoundingClientRect();
                return s === targetUrl && r.width >= 60 && r.height >= 60;
            });
            imgs.sort((a, b) => {
                const ra = a.getBoundingClientRect();
                const rb = b.getBoundingClientRect();
                const rowDiff = Math.round(ra.top / 40) - Math.round(rb.top / 40);
                if (rowDiff !== 0) return rowDiff;
                return ra.left - rb.left;
            });
            const img = imgs[0];
            if (!img) return false;
            img.scrollIntoView({ block: 'center', inline: 'center' });
            const r = img.getBoundingClientRect();
            const cx = Math.round(r.left + r.width / 2);
            const cy = Math.round(r.top + r.height / 2);
            img.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, button: 2, buttons: 2, clientX: cx, clientY: cy }));
            return true;
        })()`,
    }).catch(() => false);
    if (!openedMenu) return null;

    await sleepAbortable(420, signal);

    // Step 2: Hover & click the "下载" / "Download" item in Flow's context menu to reveal the 1K / 2K / 4K submenu.
    const openedSubmenu = await api.evalScript<boolean>({
        tabId,
        script: `(() => {
            const items = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], button, li, div')).filter((el) => {
                const s = getComputedStyle(el);
                if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
                const r = el.getBoundingClientRect();
                if (r.width < 40 || r.height < 20 || r.width > 340 || r.height > 72) return false;
                const txt = (el.innerText || el.textContent || '').trim().toLowerCase();
                return txt === '下载' || txt === 'download' || (txt.startsWith('下载') && txt.length <= 8) || (txt.startsWith('download') && txt.length <= 14);
            });
            const pick = items[items.length - 1];
            if (!pick) return false;
            const r = pick.getBoundingClientRect();
            const cx = Math.round(r.left + r.width / 2);
            const cy = Math.round(r.top + r.height / 2);
            try { pick.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true, clientX: cx, clientY: cy })); } catch {}
            try { pick.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, clientX: cx, clientY: cy })); } catch {}
            try { pick.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, clientX: cx, clientY: cy })); } catch {}
            try { pick.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: cx, clientY: cy })); } catch {}
            pick.click();
            return true;
        })()`,
    }).catch(() => false);
    if (!openedSubmenu) {
        await api.evalScript({ tabId, script: `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))` }).catch(() => {});
        return null;
    }

    await sleepAbortable(450, signal);

    // Step 3: Arm download capture and click strictly the requested resolution ("2k" or "1k").
    const downloadTimeoutMs = mode === "2k" ? 24000 : 18000;
    const { captureId } = await api.armDownload({ tabId, timeoutMs: downloadTimeoutMs });
    try {
        const pickedResolution = await api.evalScript<string>({
            tabId,
            script: `(() => {
                const wantMode = ${JSON.stringify(mode)};
                const candidates = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], button, li, div')).filter((el) => {
                    const s = getComputedStyle(el);
                    if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
                    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
                    const r = el.getBoundingClientRect();
                    if (r.width < 40 || r.height < 24 || r.width > 340 || r.height > 96) return false;
                    const txt = (el.innerText || el.textContent || '').trim().toLowerCase();
                    if (!txt || txt.length > 48) return false;
                    return txt.includes('2k') || txt.includes('1k') || txt.includes('原始尺寸') || txt.includes('original');
                });
                const isUpgradeLocked = (el) => {
                    const txt = (el.innerText || el.textContent || '').toLowerCase();
                    return txt.includes('升级') || txt.includes('upgrade');
                };
                const pickBest = (predicate) => {
                    const matched = candidates.filter((el) => predicate(el) && !isUpgradeLocked(el));
                    if (!matched.length) return null;
                    matched.sort((a, b) => {
                        const ra = a.getBoundingClientRect();
                        const rb = b.getBoundingClientRect();
                        return ra.width * ra.height - rb.width * rb.height;
                    });
                    return matched[0];
                };
                const chosen = wantMode === '2k'
                    ? pickBest((el) => (el.innerText || el.textContent || '').toLowerCase().includes('2k'))
                    : pickBest((el) => {
                        const t = (el.innerText || el.textContent || '').toLowerCase();
                        return t.includes('1k') || t.includes('原始尺寸') || t.includes('original');
                    });
                if (!chosen) return '';
                chosen.click();
                return wantMode;
            })()`,
        }).catch(() => "");

        if (!pickedResolution) {
            await api.cancelDownload({ captureId }).catch(() => {});
            await api.evalScript({ tabId, script: `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))` }).catch(() => {});
            return null;
        }

        // Race waitDownload against a fast toast watcher so Flow's "高清重塑失败！" error aborts 2K immediately
        // instead of stalling for 24-55s, allowing instant fallback to 1K original download.
        let stopWatching = false;
        const downloadPromise = api
            .waitDownload({ captureId })
            .then((res) => ({ kind: "download" as const, res }))
            .catch(() => ({ kind: "download" as const, res: null }));

        const toastWatchPromise = (async () => {
            if (mode !== "2k") {
                return await new Promise<{ kind: "toast-error" }>(() => {});
            }
            const deadline = Date.now() + downloadTimeoutMs;
            while (!stopWatching && Date.now() < deadline) {
                await sleepAbortable(650, signal).catch(() => {});
                if (stopWatching) break;
                const failed = await api.evalScript<boolean>({
                    tabId,
                    script: `(() => {
                        const txt = (document.body?.innerText || '').toLowerCase();
                        const hasFail = txt.includes('高清重塑失败') || txt.includes('upscale failed') || txt.includes('failed to upscale') || txt.includes('放大失败');
                        if (hasFail) {
                            const closeBtns = Array.from(document.querySelectorAll('button, [role="button"]')).filter((b) => {
                                const t = (b.innerText || b.textContent || '').trim().toLowerCase();
                                return t === '关闭' || t === 'close' || t === 'dismiss';
                            });
                            closeBtns.forEach((b) => { try { b.click(); } catch {} });
                        }
                        return hasFail;
                    })()`,
                }).catch(() => false);
                if (failed) return { kind: "toast-error" as const };
            }
            return { kind: "toast-error" as const };
        })();

        const outcome = await Promise.race([downloadPromise, toastWatchPromise]);
        stopWatching = true;

        if (outcome.kind === "download" && outcome.res?.ok && outcome.res.dataBase64) {
            return { mimeType: outcome.res.mimeType, dataBase64: outcome.res.dataBase64 };
        }
        await api.cancelDownload({ captureId }).catch(() => {});
        await api.evalScript({ tabId, script: `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))` }).catch(() => {});
        return null;
    } catch {
        await api.cancelDownload({ captureId }).catch(() => {});
        await api.evalScript({ tabId, script: `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))` }).catch(() => {});
        return null;
    }
}

async function tryDownloadNewestMedia(tabId: string, kind: "image" | "video"): Promise<{ mimeType: string; dataBase64: string } | null> {
    const api = requireDesktopBrowser("flow");
    const hasDownloadBtn = await api.evalScript<{ found: boolean; x?: number; y?: number }>({
        tabId,
        script: `(() => {
            const buttons = Array.from(document.querySelectorAll('button, a, [role="button"]')).filter((el) => {
                const s = getComputedStyle(el);
                if (s.display === 'none' || s.visibility === 'hidden') return false;
                const r = el.getBoundingClientRect();
                if (r.width < 12 || r.height < 12) return false;
                const txt = ((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '')).toLowerCase();
                return txt.includes('download') || txt.includes('下载') || txt.includes('original');
            });
            const pick = buttons[buttons.length - 1];
            if (!pick) return { found: false };
            const r = pick.getBoundingClientRect();
            return { found: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        })()`,
    });
    if (!hasDownloadBtn.found || typeof hasDownloadBtn.x !== "number" || typeof hasDownloadBtn.y !== "number") {
        return null;
    }

    const { captureId } = await api.armDownload({ tabId, timeoutMs: kind === "video" ? 60000 : 25000 });
    try {
        await api.cdpInput({ tabId, action: "click", x: hasDownloadBtn.x, y: hasDownloadBtn.y });
        const downloaded = await api.waitDownload({ captureId });
        if (downloaded.ok && downloaded.dataBase64) {
            return { mimeType: downloaded.mimeType, dataBase64: downloaded.dataBase64 };
        }
        return null;
    } catch {
        await api.cancelDownload({ captureId }).catch(() => {});
        return null;
    }
}

export const flowDriver: WebSiteDriver = {
    siteId: "flow",

    checkLogin: async (tabId: string, profileKey: string): Promise<WebLoginProbeResult> => {
        return probeGenericSiteLogin(FLOW_LOGIN_CONFIG, tabId, profileKey);
    },

    runImage: async (env: WebDriverTaskEnv, params: WebImageTaskParams) => {
        const siteMeta = getWebSiteMeta("flow");
        env.onStageChange?.("submitting");
        await ensureFlowWorkspace(env);
        await selectFlowModeAndModel(env, "image", params.modelId, params.references.length > 0);
        await tryFlowAspectRatio(env.tabId, params.aspectRatio, env.signal);

        const before = await snapshotPageMedia(env.tabId);
        const knownImages = new Set(before.imageUrls);

        if (params.references.length) {
            await uploadReferenceImagesToTab(env.tabId, FLOW_FILE_INPUT_SELECTORS, params.references, {
                signal: env.signal,
            });
            const afterUpload = await snapshotPageMedia(env.tabId);
            afterUpload.imageUrls.forEach((u) => knownImages.add(u));
        }

        const filled = await focusAndFillInput(env.tabId, FLOW_INPUT_SELECTORS, params.prompt, env.signal);
        if (!filled) {
            throw new WebChannelError("SITE_ERROR", "未在 Google Flow 页面找到提示词输入框，请打开内置浏览器进入项目页后重试", "flow");
        }
        await submitComposerPrompt(env.tabId, FLOW_SEND_SELECTORS, env.signal, ["generate", "create", "生成"]);

        env.onStageChange?.("generating");
        const startedAt = Date.now();
        const timeoutMs = 4 * 60 * 1000;

        while (Date.now() - startedAt < timeoutMs) {
            assertNotAborted(env.signal);
            await sleepAbortable(1500, env.signal);

            const gate = await checkVerificationGate(env.tabId);
            if (gate.blocked) {
                throw new WebChannelError(
                    gate.kind === "captcha" ? "NEEDS_VERIFICATION" : "NOT_LOGGED_IN",
                    gate.reason || "Google Flow 需要登录或人工验证",
                    "flow",
                );
            }

            const nowMedia = await snapshotPageMedia(env.tabId);
            const newImages = nowMedia.imageUrls.filter((u) => !knownImages.has(u));
            if (newImages.length > 0) {
                // Allow Flow grid to finish rendering the newest top-left card.
                await sleepAbortable(2000, env.signal);
                env.onStageChange?.("fetching");
                // Google Flow prepends newest outputs at the TOP-LEFT of the media grid (visual index 0),
                // pushing older generations to the right. Pick strictly top-leftmost new image(s).
                const orderedFresh = await requireDesktopBrowser("flow").evalScript<string[]>({
                    tabId: env.tabId,
                    script: `(() => {
                        const known = new Set(${JSON.stringify(Array.from(knownImages))});
                        const badPattern = /(?:avatar|favicon|emoji|sticker|spinner|loading|placeholder|badge|\\.svg(?:\\?|$)|data:image\\/svg)/i;
                        const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
                            if (!img.complete) return false;
                            if ((img.naturalWidth || 0) < 300 || (img.naturalHeight || 0) < 300) return false;
                            const r = img.getBoundingClientRect();
                            if (r.width < 96 || r.height < 96) return false;
                            if (window.innerWidth > 700 && r.left < 200) return false;
                            const src = String(img.currentSrc || img.src || '');
                            if (!src || known.has(src) || badPattern.test(src)) return false;
                            return true;
                        });
                        imgs.sort((a, b) => {
                            const ra = a.getBoundingClientRect();
                            const rb = b.getBoundingClientRect();
                            const rowDiff = Math.round(ra.top / 40) - Math.round(rb.top / 40);
                            if (rowDiff !== 0) return rowDiff;
                            return ra.left - rb.left;
                        });
                        return Array.from(new Set(imgs.map((img) => img.currentSrc || img.src || '').filter(Boolean)));
                    })()`,
                }).catch(() => []);
                const latestMedia = await snapshotPageMedia(env.tabId);
                const fresh = orderedFresh.length ? orderedFresh : latestMedia.imageUrls.filter((u) => !knownImages.has(u));
                const picked = (fresh.length ? fresh : newImages).slice(0, Math.max(1, params.count));

                const results: Array<{ id: string; dataUrl: string }> = [];
                for (const url of picked) {
                    assertNotAborted(env.signal);
                    // Try 2K first (aborting immediately if Flow pops "高清重塑失败！"), then fall back to 1K original size!
                    const hd2k = await tryFlowContextMenuDownload(env.tabId, url, "2k", env.signal).catch(() => null);
                    if (hd2k?.dataBase64) {
                        const mime = hd2k.mimeType.startsWith("image/") ? hd2k.mimeType : "image/png";
                        results.push({ id: nanoid(), dataUrl: `data:${mime};base64,${hd2k.dataBase64}` });
                        continue;
                    }
                    const hd1k = await tryFlowContextMenuDownload(env.tabId, url, "1k", env.signal).catch(() => null);
                    if (hd1k?.dataBase64) {
                        const mime = hd1k.mimeType.startsWith("image/") ? hd1k.mimeType : "image/png";
                        results.push({ id: nanoid(), dataUrl: `data:${mime};base64,${hd1k.dataBase64}` });
                        continue;
                    }
                    try {
                        const dataUrl = await fetchMediaAsDataUrl(env.tabId, env.profileKey, url, siteMeta?.url);
                        results.push({ id: nanoid(), dataUrl });
                    } catch {
                        // Fallback to download button interception if direct fetch fails.
                    }
                }
                if (!results.length) {
                    const dl = await tryDownloadNewestMedia(env.tabId, "image");
                    if (dl) {
                        const mime = dl.mimeType.startsWith("image/") ? dl.mimeType : "image/png";
                        results.push({ id: nanoid(), dataUrl: `data:${mime};base64,${dl.dataBase64}` });
                    }
                }
                if (results.length) return results;
            }
        }

        throw new WebChannelError("TIMEOUT", "Google Flow 生图超时，请打开内置浏览器查看生成状态", "flow");
    },

    runVideo: async (env: WebDriverTaskEnv, params: WebVideoTaskParams) => {
        const siteMeta = getWebSiteMeta("flow");
        env.onStageChange?.("submitting");
        await ensureFlowWorkspace(env);
        await selectFlowModeAndModel(env, "video", params.modelId, params.references.length > 0);
        await tryFlowAspectRatio(env.tabId, params.aspectRatio, env.signal);

        const before = await snapshotPageMedia(env.tabId);
        const knownVideos = new Set(before.videoUrls);

        if (params.references.length) {
            await uploadReferenceImagesToTab(env.tabId, FLOW_FILE_INPUT_SELECTORS, params.references.slice(0, 2), {
                signal: env.signal,
            });
        }

        const filled = await focusAndFillInput(env.tabId, FLOW_INPUT_SELECTORS, params.prompt, env.signal);
        if (!filled) {
            throw new WebChannelError("SITE_ERROR", "未在 Google Flow 页面找到视频提示词输入框，请打开内置浏览器进入项目页后重试", "flow");
        }
        await submitComposerPrompt(env.tabId, FLOW_SEND_SELECTORS, env.signal, ["generate", "create", "生成"]);

        env.onStageChange?.("generating");
        const startedAt = Date.now();
        const timeoutMs = 10 * 60 * 1000;

        while (Date.now() - startedAt < timeoutMs) {
            assertNotAborted(env.signal);
            await sleepAbortable(2500, env.signal);

            const gate = await checkVerificationGate(env.tabId);
            if (gate.blocked) {
                throw new WebChannelError(
                    gate.kind === "captcha" ? "NEEDS_VERIFICATION" : "NOT_LOGGED_IN",
                    gate.reason || "Google Flow 需要登录或人工验证",
                    "flow",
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
                    const dl = await tryDownloadNewestMedia(env.tabId, "video");
                    if (dl) {
                        const mimeType = dl.mimeType.startsWith("video/") ? dl.mimeType : "video/mp4";
                        return { blob: base64ToBlob(dl.dataBase64, mimeType), mimeType };
                    }
                }
            }
        }

        throw new WebChannelError("TIMEOUT", "Google Flow 视频生成超时，请打开内置浏览器查看进度", "flow");
    },
};
