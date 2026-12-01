import { imageToDataUrl } from "@/services/image-storage";
import type { ReferenceImage } from "@/types/image";
import { WebChannelError, type BlinkflowBrowserApi, type WebSiteId } from "../types";

export function requireDesktopBrowser(siteId?: WebSiteId): BlinkflowBrowserApi {
    const api = typeof window !== "undefined" ? window.blinkflowBrowser : undefined;
    if (!api) {
        throw new WebChannelError("NOT_ELECTRON", "网页渠道内置浏览器仅在 BlinkFlow 桌面端（Electron）可用", siteId);
    }
    return api;
}

export function assertNotAborted(signal?: AbortSignal) {
    if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
    }
}

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

export type VerificationGateResult = {
    blocked: boolean;
    kind?: "captcha" | "login-redirect" | "rate-limit";
    reason?: string;
    url: string;
};

/**
 * Strictly detects CAPTCHAs, human verification challenges, login redirects, or rate-limit walls.
 * NEVER attempts to solve or bypass any verification — callers pause and focus the browser tab for the user.
 */
export async function checkVerificationGate(tabId: string): Promise<VerificationGateResult> {
    const api = requireDesktopBrowser();
    return await api.evalScript<VerificationGateResult>({
        tabId,
        script: `(() => {
            const url = String(location.href || '');
            const lowerUrl = url.toLowerCase();
            if (
                lowerUrl.includes('accounts.google.com/') ||
                lowerUrl.includes('auth.openai.com/') ||
                lowerUrl.includes('/auth/login') ||
                lowerUrl.includes('/sign-in') ||
                lowerUrl.includes('/signin') ||
                lowerUrl.includes('passport.doubao.com') ||
                lowerUrl.includes('sso.doubao.com')
            ) {
                return { blocked: true, kind: 'login-redirect', reason: '页面已跳转到登录页，请在浏览器中完成登录', url };
            }
            const captchaSelectors = [
                'iframe[src*="challenges.cloudflare.com"]',
                'iframe[src*="turnstile"]',
                // Only match visible interactive reCAPTCHA challenge popups (bframe), NOT Google's permanent invisible reCAPTCHA v3 badge/anchor on Flow.
                'iframe[src*="recaptcha"][src*="bframe"]',
                'iframe[src*="hcaptcha"]',
                'iframe[src*="arkoselabs"]',
                '#cf-challenge-running',
                '.cf-turnstile',
                '[class*="captcha-verify"]',
                '[class*="secsdk-captcha"]',
                '[id*="captcha_container"]',
            ];
            const isActuallyVisibleChallenge = (el) => {
                if (!el) return false;
                let cur = el;
                while (cur && cur.nodeType === 1) {
                    const s = getComputedStyle(cur);
                    if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
                    cur = cur.parentElement;
                }
                const rect = el.getBoundingClientRect();
                if (rect.width < 80 || rect.height < 50) return false;
                // Exclude offscreen invisible badges (e.g. left: -9999px or pushed outside viewport).
                if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= window.innerWidth || rect.top >= window.innerHeight) return false;
                return true;
            };
            for (const sel of captchaSelectors) {
                const list = Array.from(document.querySelectorAll(sel));
                for (const el of list) {
                    if (isActuallyVisibleChallenge(el)) {
                        return { blocked: true, kind: 'captcha', reason: '目标网站触发了人机验证 / 验证码，请在内置浏览器中手动完成验证后重试', url };
                    }
                }
            }
            const title = (document.title || '').toLowerCase();
            const bodyText = (document.body?.innerText || '').slice(0, 1200).toLowerCase();
            if (
                title.includes('just a moment') ||
                title.includes('attention required') ||
                bodyText.includes('verify you are human') ||
                bodyText.includes('请完成安全验证') ||
                bodyText.includes('请完成人机验证') ||
                bodyText.includes('滑动拼图')
            ) {
                return { blocked: true, kind: 'captcha', reason: '目标网站需要人工安全验证，请在内置浏览器中手动完成后重试', url };
            }
            return { blocked: false, url };
        })()`,
    });
}

export async function waitForPageReady(tabId: string, timeoutMs = 25000, signal?: AbortSignal): Promise<void> {
    const api = requireDesktopBrowser();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        assertNotAborted(signal);
        try {
            const state = await api.evalScript<{ href: string; readyState: string; hasBody: boolean } | string>({
                tabId,
                script: `({ href: String(location.href || ''), readyState: String(document.readyState || ''), hasBody: Boolean(document.body && (document.body.children.length > 0 || (document.body.innerText || '').trim().length > 0)) })`,
            });
            if (typeof state === "string") {
                if (state === "interactive" || state === "complete") {
                    await sleepAbortable(450, signal);
                    return;
                }
            } else if (state && /^https?:\/\//i.test(state.href) && state.readyState === "complete" && state.hasBody) {
                await sleepAbortable(600, signal);
                return;
            }
        } catch {
            // Page may still be navigating or switching document context.
        }
        await sleepAbortable(350, signal);
    }
}

export type FoundElement = {
    found: boolean;
    selector?: string;
    x?: number;
    y?: number;
    tag?: string;
    isContentEditable?: boolean;
    disabled?: boolean;
};

export async function findVisibleElement(
    tabId: string,
    selectors: string[],
    options?: { smartEditableFallback?: boolean },
): Promise<FoundElement> {
    const api = requireDesktopBrowser();
    return await api.evalScript<FoundElement>({
        tabId,
        script: `(() => {
            const selectors = ${JSON.stringify(selectors)};
            const smartEditableFallback = ${JSON.stringify(Boolean(options?.smartEditableFallback))};
            const queryAllDeep = (root, sel) => {
                const out = [];
                const walk = (node) => {
                    if (!node || typeof node.querySelectorAll !== 'function') return;
                    try {
                        const matched = node.querySelectorAll(sel);
                        for (const m of matched) out.push(m);
                    } catch {}
                    const all = node.querySelectorAll('*');
                    for (const child of all) {
                        if (child.shadowRoot) walk(child.shadowRoot);
                    }
                };
                walk(root);
                return out;
            };
            const isVisible = (el) => {
                if (!el) return false;
                const style = getComputedStyle(el);
                if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
                const rect = el.getBoundingClientRect();
                return rect.width >= 6 && rect.height >= 6;
            };
            const isSearchLike = (el) => {
                const ph = (el.getAttribute?.('placeholder') || el.getAttribute?.('aria-label') || '').toLowerCase();
                const type = (el.getAttribute?.('type') || '').toLowerCase();
                return type === 'search' || ph.includes('搜索') || ph.includes('search');
            };
            const pack = (el, sel) => {
                window.__bfLastTargetEl = el;
                const rect = el.getBoundingClientRect();
                const disabled = Boolean(el.disabled || el.getAttribute?.('aria-disabled') === 'true');
                const ceAttr = (el.getAttribute?.('contenteditable') || '').toLowerCase();
                return {
                    found: true,
                    selector: sel,
                    x: Math.round(rect.left + rect.width / 2),
                    y: Math.round(rect.top + rect.height / 2),
                    tag: el.tagName.toLowerCase(),
                    isContentEditable: Boolean(el.isContentEditable || ceAttr === 'true' || ceAttr === 'plaintext-only'),
                    disabled,
                };
            };
            for (const sel of selectors) {
                const nodes = queryAllDeep(document, sel);
                const visible = nodes.filter((el) => isVisible(el) && !isSearchLike(el));
                if (visible.length) {
                    // Prefer the largest/lowest visible composer input when multiple exist.
                    visible.sort((a, b) => {
                        const ra = a.getBoundingClientRect();
                        const rb = b.getBoundingClientRect();
                        const scoreA = ra.width * Math.min(ra.height, 260) + ra.top * 40;
                        const scoreB = rb.width * Math.min(rb.height, 260) + rb.top * 40;
                        return scoreB - scoreA;
                    });
                    return pack(visible[0], sel);
                }
            }
            if (smartEditableFallback) {
                const fallbackSel = 'textarea, [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], [data-slate-editor="true"], .ProseMirror';
                const nodes = queryAllDeep(document, fallbackSel).filter((el) => {
                    if (!isVisible(el) || isSearchLike(el)) return false;
                    const r = el.getBoundingClientRect();
                    return r.width >= 120 && r.height >= 18;
                });
                if (nodes.length) {
                    nodes.sort((a, b) => {
                        const ra = a.getBoundingClientRect();
                        const rb = b.getBoundingClientRect();
                        const mainBiasA = ra.left >= 180 ? 50000 : 0;
                        const mainBiasB = rb.left >= 180 ? 50000 : 0;
                        const scoreA = mainBiasA + ra.width * Math.min(ra.height, 260) + ra.top * 80;
                        const scoreB = mainBiasB + rb.width * Math.min(rb.height, 260) + rb.top * 80;
                        return scoreB - scoreA;
                    });
                    return pack(nodes[0], '__SMART_EDITABLE__');
                }
            }
            return { found: false };
        })()`,
    });
}

export async function focusAndFillInput(
    tabId: string,
    selectors: string[],
    text: string,
    signal?: AbortSignal,
): Promise<boolean> {
    const api = requireDesktopBrowser();
    assertNotAborted(signal);

    // Poll in case a cold-started SPA or mode switch (e.g. Doubao "图片生成") is still mounting its composer.
    let target: FoundElement = { found: false };
    const deadline = Date.now() + 12000;
    let triedPlaceholderWake = false;
    while (Date.now() < deadline) {
        assertNotAborted(signal);
        target = await findVisibleElement(tabId, selectors, { smartEditableFallback: true });
        if (target.found && target.selector) break;

        if (!triedPlaceholderWake && deadline - Date.now() <= 9000) {
            triedPlaceholderWake = true;
            const woke = await api.evalScript<{ found: boolean; x?: number; y?: number }>({
                tabId,
                script: `(() => {
                    const hints = ['发消息', '按住空格', '请输入', '有什么可以帮', 'ask anything', 'message'];
                    const els = Array.from(document.querySelectorAll('div, span, p')).filter((el) => {
                        if (el.children.length > 2) return false;
                        const txt = (el.textContent || '').trim().toLowerCase();
                        if (!txt || txt.length > 48) return false;
                        if (!hints.some((h) => txt.includes(h))) return false;
                        const r = el.getBoundingClientRect();
                        return r.width >= 60 && r.height >= 14 && r.top >= window.innerHeight * 0.35;
                    });
                    if (!els.length) return { found: false };
                    const r = els[els.length - 1].getBoundingClientRect();
                    return { found: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
                })()`,
            }).catch((): { found: boolean; x?: number; y?: number } => ({ found: false }));
            if (woke.found && typeof woke.x === "number" && typeof woke.y === "number") {
                await api.cdpInput({ tabId, action: "click", x: woke.x, y: woke.y }).catch(() => {});
            }
        }
        await sleepAbortable(260, signal);
    }
    if (!target.found || !target.selector) return false;

    // Focus and clear any existing draft inside the input box.
    await api.evalScript({
        tabId,
        script: `(() => {
            const resolveEl = () => {
                if (window.__bfLastTargetEl && window.__bfLastTargetEl.isConnected) return window.__bfLastTargetEl;
                const sel = ${JSON.stringify(target.selector)};
                if (sel === '__SMART_EDITABLE__') return null;
                return Array.from(document.querySelectorAll(sel)).find((node) => {
                    const r = node.getBoundingClientRect();
                    return r.width >= 6 && r.height >= 6;
                }) || null;
            };
            const el = resolveEl();
            if (!el) return false;
            window.__bfLastInputEl = el;
            el.scrollIntoView({ block: 'center', inline: 'center' });
            el.focus();
            const ceAttr = (el.getAttribute?.('contenteditable') || '').toLowerCase();
            if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
                el.select?.();
                const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
                const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                if (setter) setter.call(el, '');
                else el.value = '';
                el.dispatchEvent(new Event('input', { bubbles: true }));
            } else if (el.isContentEditable || ceAttr === 'true' || ceAttr === 'plaintext-only') {
                const range = document.createRange();
                range.selectNodeContents(el);
                const sel = window.getSelection();
                sel?.removeAllRanges();
                sel?.addRange(range);
                try { document.execCommand('delete', false); } catch {}
            }
            return true;
        })()`,
    });

    if (typeof target.x === "number" && typeof target.y === "number") {
        await api.cdpInput({ tabId, action: "click", x: target.x, y: target.y }).catch(() => {});
    }
    await sleepAbortable(120, signal);

    // Clear existing content cleanly via Ctrl+A + Backspace.
    await api.cdpInput({ tabId, action: "key", key: "a", code: "KeyA", keyCode: 65, modifiers: 2 }).catch(() => {});
    await api.cdpInput({ tabId, action: "key", key: "Backspace", code: "Backspace", keyCode: 8 }).catch(() => {});
    await sleepAbortable(80, signal);

    // Primary trusted insertion via CDP Input.insertText (handles Chinese, emojis, multiline, React/ProseMirror/Slate).
    await api.cdpInput({ tabId, action: "type", text });
    await sleepAbortable(180, signal);

    // Verify content landed; if still empty, fall back to native React value setter / execCommand / synthetic paste.
    const verified = await api.evalScript<boolean>({
        tabId,
        script: `(() => {
            const resolveEl = () => {
                if (window.__bfLastTargetEl && window.__bfLastTargetEl.isConnected) return window.__bfLastTargetEl;
                const sel = ${JSON.stringify(target.selector)};
                if (sel === '__SMART_EDITABLE__') return null;
                return Array.from(document.querySelectorAll(sel)).find((node) => {
                    const r = node.getBoundingClientRect();
                    return r.width >= 6 && r.height >= 6;
                }) || null;
            };
            const el = resolveEl();
            if (!el) return false;
            const current = (el.value !== undefined ? el.value : el.innerText || el.textContent || '').trim();
            if (current.length > 0) return true;
            const text = ${JSON.stringify(text)};
            if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
                const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
                const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                if (setter) setter.call(el, text);
                else el.value = text;
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            }
            const ceAttr = (el.getAttribute?.('contenteditable') || '').toLowerCase();
            if (el.isContentEditable || ceAttr === 'true' || ceAttr === 'plaintext-only') {
                el.focus();
                document.execCommand('insertText', false, text);
                if (!((el.innerText || el.textContent || '').trim())) {
                    try {
                        const dt = new DataTransfer();
                        dt.setData('text/plain', text);
                        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
                    } catch {}
                }
                el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
                return true;
            }
            return false;
        })()`,
    });
    return Boolean(verified);
}

export async function clickFirstVisible(
    tabId: string,
    selectors: string[],
    options?: { allowDisabled?: boolean },
): Promise<boolean> {
    const api = requireDesktopBrowser();
    const target = await findVisibleElement(tabId, selectors);
    if (!target.found || !target.selector) return false;
    if (target.disabled && !options?.allowDisabled) return false;
    // Use DOM click inside Runtime.evaluate(userGesture: true) so clicks work 100% reliably
    // even when the keep-alive WebView2 tab is hidden in the background (CDP mouse events are dropped when hidden).
    const clicked = await api.evalScript<boolean>({
        tabId,
        script: `(() => {
            const el = (window.__bfLastTargetEl && window.__bfLastTargetEl.isConnected)
                ? window.__bfLastTargetEl
                : document.querySelector(${JSON.stringify(target.selector)});
            if (!el) return false;
            if (!${JSON.stringify(Boolean(options?.allowDisabled))} && (el.disabled || el.getAttribute?.('aria-disabled') === 'true')) {
                return false;
            }
            el.scrollIntoView({ block: 'center', inline: 'center' });
            const r = el.getBoundingClientRect();
            const cx = Math.round(r.left + r.width / 2);
            const cy = Math.round(r.top + r.height / 2);
            try { el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerId: 1, button: 0 })); } catch {}
            try { el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 })); } catch {}
            try { el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerId: 1, button: 0 })); } catch {}
            try { el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 })); } catch {}
            el.click();
            return true;
        })()`,
    }).catch(() => false);
    if (clicked) return true;
    if (typeof target.x === "number" && typeof target.y === "number") {
        await api.cdpInput({ tabId, action: "click", x: target.x, y: target.y }).catch(() => {});
        return true;
    }
    return false;
}

export async function clickButtonByText(
    tabId: string,
    patterns: string[],
    scopeSelector = 'button, [role="button"], [role="tab"], [role="menuitem"], [role="option"]',
    options?: { minX?: number; minYRatio?: number },
): Promise<boolean> {
    const api = requireDesktopBrowser();
    const minX = options?.minX ?? 0;
    const minYRatio = options?.minYRatio ?? 0;
    const found = await api.evalScript<{ found: boolean; clicked?: boolean; x?: number; y?: number }>({
        tabId,
        script: `(() => {
            const patterns = ${JSON.stringify(patterns.map((p) => p.toLowerCase()))};
            const minX = ${JSON.stringify(minX)};
            const minY = window.innerHeight * ${JSON.stringify(minYRatio)};
            const list = Array.from(document.querySelectorAll(${JSON.stringify(scopeSelector)}));
            for (const el of list) {
                const style = getComputedStyle(el);
                if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
                const rect = el.getBoundingClientRect();
                if (rect.width < 8 || rect.height < 8) continue;
                if (rect.left < minX || rect.top < minY) continue;
                if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
                const label = ((el.innerText || el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '')).trim().toLowerCase();
                if (!label || label.length > 40) continue;
                if (patterns.some((p) => label === p || label.includes(p))) {
                    const cx = Math.round(rect.left + rect.width / 2);
                    const cy = Math.round(rect.top + rect.height / 2);
                    try { el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerId: 1, button: 0 })); } catch {}
                    try { el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 })); } catch {}
                    try { el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerId: 1, button: 0 })); } catch {}
                    try { el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 })); } catch {}
                    el.click();
                    return { found: true, clicked: true, x: cx, y: cy };
                }
            }
            return { found: false };
        })()`,
    });
    if (!found.found) return false;
    if (found.clicked) return true;
    if (typeof found.x === "number" && typeof found.y === "number") {
        await api.cdpInput({ tabId, action: "click", x: found.x, y: found.y }).catch(() => {});
        return true;
    }
    return false;
}

/**
 * Reliably submits a filled composer prompt in both visible and hidden keep-alive WebView2 tabs:
 * 1. Click explicit send button selectors via DOM click (works even while hidden).
 * 2. Verify whether the prompt input cleared; if not, locate the rightmost enabled button
 *    inside the composer container (covers icon-only send arrows on ChatGPT/Flow/DeepSeek/Grok/Gemini/Yuanbao).
 * 3. If still not cleared, dispatch form.requestSubmit + synthetic Enter keydown + CDP Enter.
 */
export async function submitComposerPrompt(
    tabId: string,
    sendButtonSelectors: string[],
    signal?: AbortSignal,
    fallbackTextPatterns?: string[],
): Promise<boolean> {
    const api = requireDesktopBrowser();

    const isInputCleared = async (): Promise<boolean> => {
        return await api.evalScript<boolean>({
            tabId,
            script: `(() => {
                const el = window.__bfLastInputEl;
                if (!el || !el.isConnected) return true;
                const val = (el.value !== undefined ? el.value : el.innerText || el.textContent || '').trim();
                return val.length === 0;
            })()`,
        }).catch(() => false);
    };

    // Wait briefly so React/ProseMirror enables the Send button after Input.insertText.
    await sleepAbortable(280, signal);

    // Attempt 1: Explicit send button selectors.
    const clickedExplicit =
        (await clickFirstVisible(tabId, sendButtonSelectors).catch(() => false)) ||
        (fallbackTextPatterns?.length
            ? await clickButtonByText(tabId, fallbackTextPatterns, undefined, { minYRatio: 0.45 }).catch(() => false)
            : false);
    if (clickedExplicit) {
        await sleepAbortable(450, signal);
        if (await isInputCleared()) return true;
    }

    // Attempt 2: Find the rightmost enabled icon/submit button inside the same composer container as the input.
    const clickedProximity = await api.evalScript<boolean>({
        tabId,
        script: `(() => {
            const input = window.__bfLastInputEl;
            if (!input || !input.isConnected) return false;
            const ir = input.getBoundingClientRect();
            const isVisible = (el) => {
                const s = getComputedStyle(el);
                if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
                const r = el.getBoundingClientRect();
                return r.width >= 20 && r.height >= 20 && r.width <= 140 && r.height <= 80;
            };
            const badHint = /(?:上传|附件|attach|upload|voice|语音|麦克风|mic|record|设置|setting|清空|clear|close|关闭|停止|stop|思考|think|联网|search|工具|tool|技能|skill|新对话|new|plus|加号)/i;
            let container = input.parentElement;
            for (let depth = 0; depth < 6 && container && container !== document.body; depth++) {
                const cr = container.getBoundingClientRect();
                if (cr.height > window.innerHeight * 0.6) break;
                const btns = Array.from(container.querySelectorAll('button, [role="button"], a[class*="send"]')).filter((btn) => {
                    if (btn.contains(input) || input.contains(btn)) return false;
                    if (!isVisible(btn)) return false;
                    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
                    const meta = ((btn.innerText || '') + ' ' + (btn.getAttribute('aria-label') || '') + ' ' + (btn.getAttribute('title') || '') + ' ' + (btn.getAttribute('data-testid') || '')).trim();
                    if (badHint.test(meta)) return false;
                    const br = btn.getBoundingClientRect();
                    // Submit button sits to the right of the input's left edge and near/below the input row.
                    return br.left >= ir.left + Math.min(80, ir.width * 0.35) && br.top >= ir.top - 30 && br.bottom <= ir.bottom + 110;
                });
                if (btns.length) {
                    // Rightmost button in the composer bar is universally the Send/Submit arrow.
                    btns.sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right);
                    const pick = btns[0];
                    const r = pick.getBoundingClientRect();
                    const cx = Math.round(r.left + r.width / 2);
                    const cy = Math.round(r.top + r.height / 2);
                    try { pick.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerId: 1, button: 0 })); } catch {}
                    try { pick.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 })); } catch {}
                    try { pick.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerId: 1, button: 0 })); } catch {}
                    try { pick.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 })); } catch {}
                    pick.click();
                    return true;
                }
                container = container.parentElement;
            }
            return false;
        })()`,
    }).catch(() => false);
    if (clickedProximity) {
        await sleepAbortable(450, signal);
        if (await isInputCleared()) return true;
    }

    // Attempt 3: Form requestSubmit + synthetic Enter KeyboardEvent + CDP Enter fallback.
    await api.evalScript<boolean>({
        tabId,
        script: `(() => {
            const input = window.__bfLastInputEl;
            if (!input || !input.isConnected) return false;
            input.focus();
            const form = input.closest('form');
            if (form && typeof form.requestSubmit === 'function') {
                try { form.requestSubmit(); return true; } catch {}
            }
            const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
            input.dispatchEvent(new KeyboardEvent('keydown', opts));
            input.dispatchEvent(new KeyboardEvent('keypress', opts));
            input.dispatchEvent(new KeyboardEvent('keyup', opts));
            return true;
        })()`,
    }).catch(() => false);
    await api.cdpInput({ tabId, action: "key", key: "Enter", code: "Enter", keyCode: 13 }).catch(() => {});
    await sleepAbortable(450, signal);
    if (await isInputCleared()) return true;

    // Attempt 4: Ctrl+Enter fallback (some sites configure Ctrl+Enter to send).
    await api.evalScript<boolean>({
        tabId,
        script: `(() => {
            const input = window.__bfLastInputEl;
            if (!input || !input.isConnected) return false;
            input.focus();
            const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, ctrlKey: true, bubbles: true, cancelable: true, composed: true };
            input.dispatchEvent(new KeyboardEvent('keydown', opts));
            input.dispatchEvent(new KeyboardEvent('keyup', opts));
            return true;
        })()`,
    }).catch(() => false);
    return true;
}

export async function uploadReferenceImagesToTab(
    tabId: string,
    fileInputSelectors: string[],
    references: ReferenceImage[],
    options?: { triggerUploadButtonSelectors?: string[]; signal?: AbortSignal },
): Promise<boolean> {
    if (!references.length) return true;
    const api = requireDesktopBrowser();
    assertNotAborted(options?.signal);

    // Prepare base64 payloads from canvas reference images.
    const filePayloads: Array<{ name: string; base64: string; mimeType: string }> = [];
    for (let i = 0; i < references.length; i++) {
        assertNotAborted(options?.signal);
        const ref = references[i];
        const dataUrl = await imageToDataUrl(ref, { signal: options?.signal });
        const match = dataUrl.match(/^data:([^;,]+);base64,(.+)$/);
        if (!match) continue;
        const mimeType = match[1] || "image/png";
        const ext = mimeType.includes("jpeg") || mimeType.includes("jpg") ? "jpg" : mimeType.includes("webp") ? "webp" : "png";
        filePayloads.push({
            name: ref.name?.replace(/\.[^.]+$/, "") ? `${ref.name.replace(/\.[^.]+$/, "")}.${ext}` : `ref-${i + 1}.${ext}`,
            base64: match[2],
            mimeType,
        });
    }
    if (!filePayloads.length) return true;

    const { dir, paths } = await api.writeTempFiles({ files: filePayloads });
    try {
        const trySelectors = async (): Promise<boolean> => {
            for (const selector of fileInputSelectors) {
                try {
                    const res = await api.cdpInput({ tabId, action: "set-files", selector, files: paths });
                    if (res.ok) return true;
                } catch {
                    // Try next selector.
                }
            }
            return false;
        };

        let uploaded = await trySelectors();
        if (!uploaded && options?.triggerUploadButtonSelectors?.length) {
            // Some sites lazily mount <input type="file"> when clicking the attach icon (note: CDP handles files without OS dialog if input exists).
            await clickFirstVisible(tabId, options.triggerUploadButtonSelectors).catch(() => {});
            await sleepAbortable(500, options?.signal);
            uploaded = await trySelectors();
        }
        if (uploaded) {
            // Allow site UI to process and upload attachment thumbnails.
            await sleepAbortable(Math.min(4500, 1200 + paths.length * 600), options?.signal);
        }
        return uploaded;
    } finally {
        await api.cleanupTempFiles({ dir }).catch(() => {});
    }
}

export type MediaSnapshot = {
    imageUrls: string[];
    videoUrls: string[];
};

export async function snapshotPageMedia(tabId: string): Promise<MediaSnapshot> {
    const api = requireDesktopBrowser();
    return await api.evalScript<MediaSnapshot>({
        tabId,
        script: `(() => {
            const badPattern = /(?:avatar|favicon|emoji|sticker|spinner|loading|placeholder|badge|\\.svg(?:\\?|$)|data:image\\/svg)/i;
            const badAltPattern = /(?:头像|avatar|logo|icon|图标)/i;
            const queryAllDeep = (root, tag) => {
                const out = [];
                const walk = (node) => {
                    if (!node || typeof node.querySelectorAll !== 'function') return;
                    for (const el of node.querySelectorAll(tag)) out.push(el);
                    for (const child of node.querySelectorAll('*')) {
                        if (child.shadowRoot) walk(child.shadowRoot);
                    }
                };
                walk(root);
                return out;
            };
            const isInsideSidebarOrChrome = (el) => {
                let cur = el.parentElement;
                while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement) {
                    const tag = cur.tagName;
                    if (tag === 'NAV' || tag === 'ASIDE' || tag === 'HEADER') return true;
                    const role = (cur.getAttribute('role') || '').toLowerCase();
                    if (role === 'navigation') return true;
                    const cr = cur.getBoundingClientRect();
                    const tid = (cur.getAttribute('data-testid') || '').toLowerCase();
                    const cls = typeof cur.className === 'string' ? cur.className.toLowerCase() : '';
                    // Only treat a sidebar container as a real sidebar when it is actually a narrow side panel,
                    // NOT a wide layout wrapper like <body class="chat-app-sidebar-open"> or <main class="[--sidebar-...]">.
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
            const isHiddenDisplayOrVis = (el) => {
                let cur = el;
                for (let depth = 0; depth < 5 && cur && cur.nodeType === 1; depth++) {
                    const s = getComputedStyle(cur);
                    if (s.display === 'none' || s.visibility === 'hidden') return true;
                    cur = cur.parentElement;
                }
                return false;
            };
            const imageUrls = queryAllDeep(document, 'img')
                .filter((img) => {
                    if (!img.complete) return false;
                    const nw = img.naturalWidth || 0;
                    const nh = img.naturalHeight || 0;
                    // Real AI generated photos/artworks have long edge >= 360px and short edge >= 220px (allows 9:16 thumbnails like 288x512 while still blocking 320x320 bot avatars).
                    // Note: Do NOT reject img for opacity === 0 because Gemini <generated-image> keeps loaded blob <img> at opacity: 0.
                    if (Math.max(nw, nh) < 360 || Math.min(nw, nh) < 220) return false;
                    if (isHiddenDisplayOrVis(img)) return false;
                    const rect = img.getBoundingClientRect();
                    if (rect.width < 96 || rect.height < 96) return false;
                    if (window.innerWidth > 700 && rect.right < 240) return false;
                    if (isInsideSidebarOrChrome(img)) return false;
                    const src = String(img.currentSrc || img.src || '');
                    const alt = String(img.alt || '');
                    const cls = typeof img.className === 'string' ? img.className : '';
                    if (!src || badPattern.test(src) || badAltPattern.test(alt) || /avatar|logo/i.test(cls)) return false;
                    return true;
                })
                .map((img) => img.currentSrc || img.src || '')
                .filter(Boolean);
            const videoUrls = queryAllDeep(document, 'video')
                .map((video) => video.currentSrc || video.src || video.querySelector('source')?.src || '')
                .filter(Boolean);
            return { imageUrls: Array.from(new Set(imageUrls)), videoUrls: Array.from(new Set(videoUrls)) };
        })()`,
    });
}

export async function tryDownloadLatestMediaButton(
    tabId: string,
    kind: "image" | "video",
): Promise<{ mimeType: string; dataBase64: string } | null> {
    const api = requireDesktopBrowser();
    const { captureId } = await api.armDownload({ tabId, timeoutMs: kind === "video" ? 60000 : 25000 });
    try {
        const clicked = await api.evalScript<boolean>({
            tabId,
            script: `(() => {
                const walk = (root, out) => {
                    if (!root || typeof root.querySelectorAll !== 'function') return;
                    for (const el of root.querySelectorAll('button, a, [role="button"]')) out.push(el);
                    for (const child of root.querySelectorAll('*')) {
                        if (child.shadowRoot) walk(child.shadowRoot, out);
                    }
                };
                const isNotHidden = (el) => {
                    let cur = el;
                    for (let i = 0; i < 6 && cur && cur.nodeType === 1; i++) {
                        const s = getComputedStyle(cur);
                        if (s.display === 'none' || s.visibility === 'hidden') return false;
                        cur = cur.parentElement;
                    }
                    const r = el.getBoundingClientRect();
                    return r.width >= 10 && r.height >= 10;
                };
                const isDownloadControl = (el) => {
                    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
                    const tagHint = (el.parentElement?.tagName || '').toLowerCase();
                    const txt = (
                        (el.innerText || '') + ' ' +
                        (el.getAttribute('aria-label') || '') + ' ' +
                        (el.getAttribute('title') || '') + ' ' +
                        (el.getAttribute('data-test-id') || '') + ' ' +
                        (el.getAttribute('data-testid') || '') + ' ' +
                        (el.getAttribute('mattooltip') || '') + ' ' +
                        (el.getAttribute('download') !== null ? 'download' : '') + ' ' +
                        (typeof el.className === 'string' ? el.className : '') + ' ' +
                        tagHint
                    ).toLowerCase();
                    // Ignore left-sidebar "前往下载中心" or "下载电脑版" promo links.
                    if (txt.includes('电脑版') || txt.includes('下载中心') || txt.includes('桌面版') || txt.includes('app')) return false;
                    return txt.includes('download-generated-image') || txt.includes('下载原尺寸') || txt.includes('保存原图') || txt.includes('download') || txt.includes('下载');
                };
                const triggerClick = (el) => {
                    // Hover parent generated-image / overlay container first so opacity:0 hover buttons become active.
                    const hoverHost = el.closest('generated-image, single-image, .overlay-container, .image-container, [data-message-author-role="assistant"], [class*="agent-chat__bubble--ai"]') || el.parentElement;
                    if (hoverHost) {
                        const hr = hoverHost.getBoundingClientRect();
                        const hx = Math.round(hr.left + hr.width / 2);
                        const hy = Math.round(hr.top + hr.height / 2);
                        try { hoverHost.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true, clientX: hx, clientY: hy })); } catch {}
                        try { hoverHost.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, clientX: hx, clientY: hy })); } catch {}
                        try { hoverHost.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: hx, clientY: hy })); } catch {}
                    }
                    el.scrollIntoView({ block: 'center', inline: 'center' });
                    const r = el.getBoundingClientRect();
                    const cx = Math.round(r.left + r.width / 2);
                    const cy = Math.round(r.top + r.height / 2);
                    try { el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerId: 1, button: 0 })); } catch {}
                    try { el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 })); } catch {}
                    try { el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerId: 1, button: 0 })); } catch {}
                    try { el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 })); } catch {}
                    el.click();
                    return true;
                };

                // Priority 1: Explicit generated-image download button inside the latest generated media card (e.g. Gemini 1792x2400 full-res button).
                const priorityContainers = Array.from(document.querySelectorAll('generated-image, single-image, download-generated-image-button, [class*="preview" i], [class*="lightbox" i], [role="dialog"]'));
                for (let i = priorityContainers.length - 1; i >= 0; i--) {
                    const container = priorityContainers[i];
                    const inner = [];
                    walk(container, inner);
                    if (container.matches?.('button, a, [role="button"]')) inner.push(container);
                    const hit = inner.filter((el) => isNotHidden(el) && isDownloadControl(el));
                    if (hit.length) return triggerClick(hit[hit.length - 1]);
                }

                // Priority 2: General rightmost/latest download button in the main content area.
                const all = [];
                walk(document, all);
                const candidates = all.filter((el) => {
                    if (!isNotHidden(el)) return false;
                    const r = el.getBoundingClientRect();
                    if (window.innerWidth > 700 && r.left < 240) return false;
                    return isDownloadControl(el);
                });
                const pick = candidates[candidates.length - 1];
                if (!pick) return false;
                return triggerClick(pick);
            })()`,
        }).catch(() => false);
        if (!clicked) {
            await api.cancelDownload({ captureId }).catch(() => {});
            return null;
        }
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

function upgradeCdnImageUrlToOriginal(url: string): string | null {
    // 1. Google CDN thumbnails (=w512, =h512, =s512, =w382-h512-rw) -> =s0 original resolution.
    if (/(?:googleusercontent\.com|ggpht\.com)/i.test(url)) {
        if (/=[swh]\d+[^/?#]*$/i.test(url)) {
            return url.replace(/=[swh]\d+[^/?#]*$/i, "=s0");
        }
        return null;
    }
    // 2. Tencent Cloud COS / Yuanbao thumbnails (?imageMogr2/..., ?imageView2/...) -> strip crop/thumbnail transform!
    if (/(?:yuanbao\.tencent\.com|hunyuan\.tencent\.com|myqcloud\.com|qpic\.cn|gtimg\.com)/i.test(url)) {
        try {
            const parsed = new URL(url);
            const rawSearch = parsed.search;
            if (/(?:imageMogr2|imageView2)/i.test(rawSearch)) {
                // Keep auth signature params (sign, q-signature, token, etc.) while dropping imageMogr2 / imageView2 crop segments.
                const kept = rawSearch
                    .replace(/^\?/, "")
                    .split("&")
                    .filter((part) => part && !/^(?:imageMogr2|imageView2)/i.test(part));
                parsed.search = kept.length ? `?${kept.join("&")}` : "";
                const cleaned = parsed.toString();
                if (cleaned !== url) return cleaned;
            }
        } catch {
            // Ignore malformed URL.
        }
    }
    return null;
}

export async function fetchMediaAsDataUrl(
    tabId: string,
    profileKey: string,
    url: string,
    referer?: string,
): Promise<string> {
    if (!url) throw new Error("图片地址为空");
    if (url.startsWith("data:image/")) return url;
    const api = requireDesktopBrowser();
    if (url.startsWith("blob:")) {
        const dataUrl = await api.evalScript<string>({
            tabId,
            script: `(async () => {
                const targetUrl = ${JSON.stringify(url)};
                try {
                    const res = await fetch(targetUrl);
                    const blob = await res.blob();
                    if (blob && blob.size > 0) {
                        const resUrl = await new Promise((resolve, reject) => {
                            const reader = new FileReader();
                            reader.onloadend = () => resolve(String(reader.result || ''));
                            reader.onerror = () => reject(new Error('读取网页图片 blob 失败'));
                            reader.readAsDataURL(blob);
                        });
                        if (resUrl.startsWith('data:image/')) return resUrl;
                    }
                } catch {}
                const imgs = Array.from(document.querySelectorAll('img'));
                const img = imgs.find((el) => (el.currentSrc || el.src) === targetUrl && el.complete && el.naturalWidth > 0);
                if (img) {
                    const canvas = document.createElement('canvas');
                    canvas.width = img.naturalWidth;
                    canvas.height = img.naturalHeight;
                    const ctx = canvas.getContext('2d');
                    if (ctx) {
                        try {
                            ctx.drawImage(img, 0, 0);
                            return canvas.toDataURL('image/png');
                        } catch {}
                    }
                }
                return '';
            })()`,
        }).catch(() => "");
        if (dataUrl.startsWith("data:image/")) return dataUrl;
        const downloaded = await tryDownloadLatestMediaButton(tabId, "image").catch(() => null);
        if (downloaded?.dataBase64) {
            const mime = downloaded.mimeType.startsWith("image/") ? downloaded.mimeType : "image/png";
            return `data:${mime};base64,${downloaded.dataBase64}`;
        }
        throw new Error("未能读取网页生成的图片数据");
    }
    const upgradedUrl = upgradeCdnImageUrlToOriginal(url);
    if (upgradedUrl && upgradedUrl !== url) {
        try {
            const hd = await api.sessionFetch({
                profileKey,
                url: upgradedUrl,
                headers: referer ? { Referer: referer } : undefined,
                timeoutMs: 22000,
            });
            if (hd.ok && hd.dataBase64 && hd.bytes > 20000 && (!hd.mimeType || hd.mimeType.startsWith("image/") || hd.mimeType === "application/octet-stream")) {
                const mime = hd.mimeType.startsWith("image/") ? hd.mimeType : "image/png";
                return `data:${mime};base64,${hd.dataBase64}`;
            }
        } catch {
            // Fall through to exact URL & fallback pipeline.
        }
    }
    try {
        const fetched = await api.sessionFetch({
            profileKey,
            url,
            headers: referer ? { Referer: referer } : undefined,
            timeoutMs: 22000,
        });
        const mime = fetched.mimeType.startsWith("image/") ? fetched.mimeType : "image/png";
        return `data:${mime};base64,${fetched.dataBase64}`;
    } catch (sessionErr) {
        // Fallback: fetch directly inside the live WebView2 page context (carries exact browser headers/cookies)
        // or snapshot the already-rendered <img> via offscreen canvas.
        const inPage = await api.evalScript<string>({
            tabId,
            script: `(async () => {
                const targetUrl = ${JSON.stringify(url)};
                try {
                    const res = await fetch(targetUrl, { credentials: 'include' });
                    if (res.ok) {
                        const blob = await res.blob();
                        if (blob.size > 0) {
                            return await new Promise((resolve, reject) => {
                                const reader = new FileReader();
                                reader.onloadend = () => resolve(String(reader.result || ''));
                                reader.onerror = () => reject(new Error('FileReader failed'));
                                reader.readAsDataURL(blob);
                            });
                        }
                    }
                } catch {}
                const walkImgs = (root, out) => {
                    if (!root || typeof root.querySelectorAll !== 'function') return;
                    for (const el of root.querySelectorAll('img')) out.push(el);
                    for (const child of root.querySelectorAll('*')) {
                        if (child.shadowRoot) walkImgs(child.shadowRoot, out);
                    }
                };
                const allImgs = [];
                walkImgs(document, allImgs);
                const img = allImgs.find((el) => (el.currentSrc || el.src) === targetUrl && el.complete && el.naturalWidth > 0);
                if (img) {
                    const canvas = document.createElement('canvas');
                    canvas.width = img.naturalWidth;
                    canvas.height = img.naturalHeight;
                    const ctx = canvas.getContext('2d');
                    if (ctx) {
                        try {
                            ctx.drawImage(img, 0, 0);
                            return canvas.toDataURL('image/png');
                        } catch {}
                    }
                }
                return '';
            })()`,
        }).catch(() => "");
        if (inPage && inPage.startsWith("data:image/")) return inPage;

        // Layer 3: Try clicking the page's native full-res Download button (works for Gemini/ChatGPT/Flow/Doubao with zero CORS issues).
        const downloaded = await tryDownloadLatestMediaButton(tabId, "image").catch(() => null);
        if (downloaded?.dataBase64) {
            const mime = downloaded.mimeType.startsWith("image/") ? downloaded.mimeType : "image/png";
            return `data:${mime};base64,${downloaded.dataBase64}`;
        }
        throw sessionErr;
    }
}

export function base64ToBlob(base64: string, mimeType: string): Blob {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType });
}

export async function fetchVideoAsBlob(
    tabId: string,
    profileKey: string,
    url: string,
    referer?: string,
): Promise<{ blob: Blob; mimeType: string }> {
    const api = requireDesktopBrowser();
    if (url.startsWith("blob:")) {
        const dataUrl = await api.evalScript<string>({
            tabId,
            script: `(async () => {
                const res = await fetch(${JSON.stringify(url)});
                const blob = await res.blob();
                return await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onloadend = () => resolve(String(reader.result || ''));
                    reader.onerror = () => reject(new Error('读取网页视频 blob 失败'));
                    reader.readAsDataURL(blob);
                });
            })()`,
        });
        const match = dataUrl.match(/^data:([^;,]+);base64,(.+)$/);
        if (!match) throw new Error("未能读取网页生成的视频数据");
        const mimeType = match[1] || "video/mp4";
        return { blob: base64ToBlob(match[2], mimeType), mimeType };
    }
    const fetched = await api.sessionFetch({
        profileKey,
        url,
        headers: referer ? { Referer: referer } : undefined,
        timeoutMs: 180000,
    });
    const mimeType = fetched.mimeType.startsWith("video/") ? fetched.mimeType : "video/mp4";
    return { blob: base64ToBlob(fetched.dataBase64, mimeType), mimeType };
}
