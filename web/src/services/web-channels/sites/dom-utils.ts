import { imageToDataUrl } from "@/services/image-storage";
import type { ReferenceImage } from "@/types/image";
import { WebChannelError, type BlinkflowBrowserApi, type WebSiteId } from "../types";

export function requireDesktopBrowser(siteId?: WebSiteId): BlinkflowBrowserApi {
    const api = typeof window !== "undefined" ? window.blinkflowBrowser : undefined;
    if (!api) {
        throw new WebChannelError(
            "NOT_ELECTRON",
            "网页渠道内置浏览器仅在 BlinkFlow 桌面端（Electron）可用",
            siteId,
        );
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

export async function waitForPageReady(
    tabId: string,
    timeoutMs = 25000,
    signal?: AbortSignal,
): Promise<void> {
    const api = requireDesktopBrowser();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        assertNotAborted(signal);
        try {
            const state = await api.evalScript<{
                href: string;
                readyState: string;
                hasBody: boolean;
            } | string>({
                tabId,
                script: `({ href: String(location.href || ''), readyState: String(document.readyState || ''), hasBody: Boolean(document.body && (document.body.children.length > 0 || (document.body.innerText || '').trim().length > 0)) })`,
            });
            if (typeof state === "string") {
                if (state === "interactive" || state === "complete") {
                    await sleepAbortable(350, signal);
                    return;
                }
            } else if (
                state &&
                /^https?:\/\//i.test(state.href) &&
                state.readyState === "complete" &&
                state.hasBody
            ) {
                await sleepAbortable(450, signal);
                return;
            }
        } catch {
            // Document may still be navigating.
        }
        await sleepAbortable(300, signal);
    }
}

export function bytesToBase64(bytes: Uint8Array): string {
    if (typeof Buffer !== "undefined") {
        return Buffer.from(bytes).toString("base64");
    }
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
    if (typeof Buffer !== "undefined") {
        return new Uint8Array(Buffer.from(base64, "base64"));
    }
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        out[i] = binary.charCodeAt(i);
    }
    return out;
}

export function parseDataUrl(
    dataUrl: string,
): { mime: string; base64: string } | null {
    const match = /^data:([^;,]+)?(?:;charset=[^;,]+)?(;base64)?,(.*)$/i.exec(
        String(dataUrl || "").trim(),
    );
    if (!match) return null;
    const mime = match[1] || "image/png";
    const payload = match[3] || "";
    if (match[2]) {
        return { mime, base64: payload };
    }
    const encoded = new TextEncoder().encode(decodeURIComponent(payload));
    return { mime, base64: bytesToBase64(encoded) };
}

export async function resolveReferenceToBase64(
    ref: ReferenceImage,
    siteId?: WebSiteId,
): Promise<{ name: string; mime: string; base64: string }> {
    const rawUrl = ref.dataUrl?.trim() || ref.url?.trim() || "";
    const resolved = rawUrl.startsWith("data:") ? rawUrl : await imageToDataUrl(ref);
    const parsed = parseDataUrl(resolved);
    if (!parsed) {
        throw new WebChannelError(
            "SITE_ERROR",
            `无法读取画布参考图（${ref.name || ref.id}），请重新关联后再试`,
            siteId,
        );
    }
    const safeExt = parsed.mime.includes("jpeg") || parsed.mime.includes("jpg")
        ? "jpg"
        : parsed.mime.includes("webp")
          ? "webp"
          : "png";
    const cleanName = (ref.name || ref.id || "ref").replace(/[^\w.-]+/g, "_");
    const name = cleanName.includes(".") ? cleanName : `${cleanName}.${safeExt}`;
    return { name, mime: parsed.mime, base64: parsed.base64 };
}

export async function fetchMediaAsDataUrl(
    url: string,
    profileKey: string,
    fallbackMime = "image/png",
    siteId?: WebSiteId,
    tabId?: string,
): Promise<{ dataUrl: string; mimeType: string }> {
    if (!url) {
        throw new WebChannelError("SITE_ERROR", "媒体地址为空", siteId);
    }
    if (url.startsWith("data:")) {
        const mimeMatch = /^data:([^;,]+)/i.exec(url);
        return { dataUrl: url, mimeType: mimeMatch?.[1] || fallbackMime };
    }
    const api = requireDesktopBrowser(siteId);
    if (tabId && url.startsWith("blob:")) {
        const inPage = await api
            .evalScript<{ dataUrl: string; mimeType: string } | null>({
                tabId,
                script: `(async () => {
                    try {
                        const resp = await fetch(${JSON.stringify(url)});
                        if (!resp.ok) return null;
                        const blob = await resp.blob();
                        const dataUrl = await new Promise((resolve) => {
                            const r = new FileReader();
                            r.onload = () => resolve(String(r.result || ''));
                            r.onerror = () => resolve('');
                            r.readAsDataURL(blob);
                        });
                        return dataUrl ? { dataUrl, mimeType: blob.type || ${JSON.stringify(fallbackMime)} } : null;
                    } catch { return null; }
                })()`,
            })
            .catch(() => null);
        if (inPage?.dataUrl) return inPage;
    }

    const res = await api.sessionFetch({
        profileKey,
        url,
        timeoutMs: 45000,
    });
    if (!res.ok || !res.dataBase64) {
        throw new WebChannelError(
            "SITE_ERROR",
            `读取生成结果失败（HTTP ${res.status || 0}）`,
            siteId,
        );
    }
    const mimeType = res.mimeType || fallbackMime;
    return {
        dataUrl: `data:${mimeType};base64,${res.dataBase64}`,
        mimeType,
    };
}

/** 所有驱动在实际发送前共用的发送前校验与附件检查。 */
export const WEB_SUBMIT_GATE = String.raw`
  const normalizePrompt = value => String(value ?? '').normalize('NFC').replace(/\u200B/g, '').replace(/\s+/g, ' ').trim();
  const samePrompt = (left, right) => normalizePrompt(left) === normalizePrompt(right);
  const promptState = (actual, expected) => {
    const normalizedActual = normalizePrompt(actual);
    const normalizedExpected = normalizePrompt(expected);
    const core = normalizePrompt(String(expected || '').split('\n\n生成要求：')[0]);
    return { exact: normalizedActual === normalizedExpected, core: Boolean(core) && normalizedActual.includes(core), actual: normalizedActual };
  };
  const canSend = el => Boolean(el && el.isConnected && visible(el) && !el.matches(':disabled,[disabled],[aria-disabled="true"],[data-disabled="true"]') &&
    !/(?:^|\s)SendButton_(?:disabled|sendNot)_/.test(el.className || ''));
  const clearAtCenter = el => {
    if (typeof document.elementFromPoint !== 'function') return true;
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(Math.max(0, Math.round(rect.left + rect.width / 2)),
      Math.max(0, Math.round(rect.top + rect.height / 2)));
    return !hit || el.contains(hit) || hit.contains(el);
  };
  const verifyWebSubmission = async (getEditor, prompt, getSend, verifyConfig, verifyInputs) => {
    let sawPromptMismatch = false;
    let sawConfigChange = false;
    let lastActual = '';
    let lastBlocker = '';
    const warnings = [];
    for (let i = 0; i < 160; i++) {
      const ed = getEditor();
      if (!ed || !ed.isConnected) { lastBlocker = '未定位到网页输入框'; await sleep(250); continue; }
      const initial = promptState(editorText(ed), prompt);
      lastActual = initial.actual;
      if (!initial.core) { sawPromptMismatch = true; await sleep(250); continue; }
      if (!initial.exact) {
        const warning = '网页正文与最终提示词存在非核心差异，已使用可见文本继续';
        if (!warnings.includes(warning)) warnings.push(warning);
      }
      if (verifyInputs) {
        const inputCheck = await verifyInputs(ed);
        const inputOk = typeof inputCheck === 'object' ? Boolean(inputCheck?.ok) : Boolean(inputCheck);
        if (!inputOk) {
          if (typeof inputCheck === 'object' && inputCheck?.fatal) throw new Error(inputCheck.reason || '参考图上传失败');
          lastBlocker = (typeof inputCheck === 'object' && inputCheck?.reason) || '参考图仍在上传或预览未完成';
          await sleep(250);
          continue;
        }
      }
      const send = getSend(ed);
      const sendReady = canSend(send);
      const sendClear = sendReady && clearAtCenter(send);
      if (sendReady && sendClear) {
        if (verifyConfig) await verifyConfig();
        const current = getEditor();
        if (!current?.isConnected) {
          sawConfigChange = true;
          lastBlocker = '参数确认后输入框重绘';
          await sleep(250);
          continue;
        }
        const currentPrompt = promptState(editorText(current), prompt);
        lastActual = currentPrompt.actual;
        if (!currentPrompt.core) {
          sawPromptMismatch = true;
          sawConfigChange = true;
          await sleep(250);
          continue;
        }
        const inputCheck = verifyInputs ? await verifyInputs(current) : true;
        const inputsOk = typeof inputCheck === 'object' ? Boolean(inputCheck?.ok) : Boolean(inputCheck);
        const stillSameSend = send === getSend(current) && canSend(send) && clearAtCenter(send);
        if (!inputsOk || !stillSameSend) {
          lastBlocker = !inputsOk ? ((typeof inputCheck === 'object' && inputCheck?.reason) || '参数确认后参考图状态未就绪') : '参数确认后发送按钮发生变化';
          await sleep(250);
          continue;
        }
        if (typeof armDailySession === 'function') armDailySession();
        return { send, warnings };
      }
      lastBlocker = !send ? '未找到发送按钮' : !sendReady ? '发送按钮仍处于禁用状态' : '发送按钮被浮层遮挡';
      await sleep(250);
    }
    if (sawConfigChange) throw new Error('发送前校验失败：提示词在参数确认期间发生变化');
    if (sawPromptMismatch) throw new Error(
      '发送前校验失败：网页输入框不含核心提示词。期望「' + normalizePrompt(prompt).slice(0, 120)
      + '」实际「' + lastActual.slice(0, 120) + '」',
    );
    throw new Error('发送前校验超时：' + (lastBlocker || '参考图预览、上传状态或发送按钮尚未就绪'));
  };
  const chatMsgScope = '[data-message-author-role],[data-testid="assistant-message"],[data-testid="receive_message"],model-response,.agent-chat__list__item--ai';
  const chatAttachScope = 'form,input-area-v2,input-container,[data-creation-input-area],.agent-chat__input-box,[data-testid="composer"],[data-testid="dropzone"],[data-testid="chat_input"]';
  const hasAttachMedia = el => Boolean(el && [...el.querySelectorAll('img,input[type="file"],[data-file-id],[data-attachment-id],[data-testid*="attachment" i],[data-testid*="file-preview" i],[data-testid*="image-preview" i]')].some(n => {
    if (n.tagName === 'INPUT') return true;
    if (!visible(n)) return false;
    if (n.tagName === 'IMG') return !/^data:image\/svg|\.svg(?:$|\?)/i.test(n.currentSrc || n.getAttribute('src') || '');
    return true;
  }));
  const chatComposer = ed => {
    // Gemini can render uploaded previews next to the nested form, under the same composer.
    const inputArea = ed.closest('input-area-v2,input-container');
    if (inputArea && !inputArea.querySelector(chatMsgScope)) return inputArea;
    const form = ed.closest('form');
    if (form && form.getBoundingClientRect().height <= 620 && !form.querySelector(chatMsgScope) && hasAttachMedia(form)) return form;
    const direct = ed.closest(chatAttachScope);
    if (direct && !direct.querySelector(chatMsgScope)) {
      if (hasAttachMedia(direct)) return direct;
      let cur = direct.parentElement;
      for (let i = 0; i < 4 && cur && !cur.matches('body,main,article,[role="main"]'); i++, cur = cur.parentElement) {
        if (cur.getBoundingClientRect().height > 560 || cur.querySelector(chatMsgScope)) break;
        if (hasAttachMedia(cur)) return cur;
      }
      return direct;
    }
    let cur = ed.parentElement;
    for (let i = 0; i < 6 && cur && !cur.matches('body,main,article,[role="main"]'); i++, cur = cur.parentElement) {
      if (cur.getBoundingClientRect().height > 560 || cur.querySelector(chatMsgScope)) break;
      if (hasAttachMedia(cur)) return cur;
    }
    return ed.closest('[data-testid="chat-input"],[class*="composer" i],[class*="input-box" i]') || ed.parentElement?.parentElement;
  };
  const chatAttachmentContainer = 'uploader-file-preview,gem-media-attachment,[data-file-id],[data-attachment-id],[data-creation-reference-tile],[data-creation-reference-image],[data-testid*="attachment" i],[data-testid*="file-preview" i],[data-testid*="image-preview" i],[class*="attachment" i],[class*="preview-image" i],[class*="thumbnail" i]';
  const isChatAttachmentControl = el => Boolean(el.closest(chatAttachmentContainer));
  const physicalAttachment = 'uploader-file-preview,gem-media-attachment,[data-creation-reference-tile],[data-creation-reference-image],[data-testid="attachment-image-card"],[data-testid="attachment-item"],[data-testid="upload-item"],[data-file-id],[data-attachment-id]';
  const attachmentCardOf = (scope, node) => {
    let card = null;
    for (let el = node; el && el !== scope; el = el.parentElement) if (el.matches(physicalAttachment)) card = el;
    return card;
  };
  const chatAttachmentState = ed => {
    const scope = chatComposer(ed);
    if (!scope) return { ready: false, images: [], sig: '' };
    const mediaMap = new Map();
    const isSvg = src => /^data:image\/svg|\.svg(?:$|\?)/i.test(String(src || ''));
    const attachContainer = chatAttachmentContainer;
    const withinScope = (el, sel) => {
      const m = el.closest(sel);
      return Boolean(m && m !== scope && scope.contains(m));
    };
    const skipOverlay = (el, inAttach) => Boolean(
      withinScope(el, 'nav,aside,[class*="avatar" i],[data-testid*="avatar" i]') ||
      (!inAttach && !el.closest('uploader-file-preview,gem-media-attachment,mat-chip-listbox') && withinScope(el, '[role="menu"],[role="listbox"]'))
    );
    const recordMedia = (card, src, decoded) => {
      const key = card.matches(attachContainer) ? card : src || card;
      const prev = mediaMap.get(key);
      if (prev) prev.ready = prev.ready && decoded;
      else mediaMap.set(key, { el: card, src: src || '', ready: decoded });
    };
    for (const img of scope.querySelectorAll('img')) {
      if (!visible(img)) continue;
      const inAttach = Boolean(img.closest(attachContainer));
      if (skipOverlay(img, inAttach)) continue;
      const src = img.currentSrc || img.getAttribute('src') || '';
      if (isSvg(src)) continue;
      const box = img.getBoundingClientRect();
      if (!inAttach && (box.width < 24 || box.height < 24)) continue;
      const card = attachmentCardOf(scope, img) || img.closest(attachContainer) || img.closest('button') || img;
      recordMedia(card, src, Boolean(img.complete && img.naturalWidth > 0 && img.naturalHeight > 0));
    }
    for (const mediaEl of scope.querySelectorAll('video, audio')) {
      if (!visible(mediaEl) && !mediaEl.closest(attachContainer)) continue;
      const inAttach = Boolean(mediaEl.closest(attachContainer));
      if (skipOverlay(mediaEl, inAttach)) continue;
      const src = mediaEl.currentSrc || mediaEl.getAttribute('src') || 'media';
      const card = attachmentCardOf(scope, mediaEl) || mediaEl.closest(attachContainer) || mediaEl;
      recordMedia(card, src, Boolean(mediaEl.readyState >= 1 || mediaEl.closest(attachContainer)));
    }
    for (const node of scope.querySelectorAll(physicalAttachment)) {
      const cardEl = attachmentCardOf(scope, node) || node;
      if (!visible(cardEl) || mediaMap.has(cardEl)) continue;
      if (skipOverlay(cardEl, true)) continue;
      const uploadingInside = cardEl.matches('[data-status="uploading"],[data-state="uploading"],[aria-busy="true"]') ||
        Boolean(cardEl.querySelector('[role="progressbar"],[data-status="uploading"],[data-state="uploading"],[class*="uploading" i],[class*="spinner" i]'));
      recordMedia(cardEl, normText(cardEl) || 'file', !uploadingInside);
    }
    for (const tile of scope.querySelectorAll('div, span, button, figure, a, li')) {
      if (!visible(tile) || tile.querySelector('img')) continue;
      const inAttach = tile.matches(attachContainer) || Boolean(tile.closest(attachContainer));
      if (skipOverlay(tile, inAttach)) continue;
      const bg = tile.style?.backgroundImage || window.getComputedStyle?.(tile)?.backgroundImage || '';
      const bgMatch = String(bg).match(/url\(["']?(.*?)["']?\)/i);
      const bgUrl = bgMatch?.[1] || '';
      if (!bgUrl || isSvg(bgUrl)) continue;
      const box = tile.getBoundingClientRect();
      if (!inAttach && (box.width < 32 || box.height < 32)) continue;
      const card = attachmentCardOf(scope, tile) || tile.closest(attachContainer) || tile.closest('button') || tile;
      recordMedia(card, bgUrl, true);
    }
    const entries = [...mediaMap.values()];
    const busySel = '[aria-busy="true"], [role="progressbar"], [data-status="uploading"], [data-state="uploading"], [class*="uploading" i], [class*="spinner" i]';
    const busyEls = [scope, ...scope.querySelectorAll(busySel)].filter(el => {
      if (el === scope) return el.getAttribute('aria-busy') === 'true';
      if (!visible(el)) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 6 || r.height < 6) return false;
      if (el.closest('button[aria-label*="发送" i], [data-testid*="send" i], [contenteditable="true"], textarea')) return false;
      const parentCard = el.closest(attachContainer);
      if (parentCard) {
        const cardImg = parentCard.querySelector('img');
        if (cardImg && cardImg.complete && cardImg.naturalWidth > 0 && !el.matches('[role="progressbar"], [data-status="uploading"], [data-state="uploading"]')) {
          return false;
        }
      }
      return true;
    });
    const busy = busyEls.length > 0;
    const progressSig = busyEls.map(el => (el.getAttribute('aria-valuenow') || '') + ':' + normText(el)).join(',');
    const sig = entries.length + '|' + entries.map(e => (e.ready ? '1' : '0') + ':' + e.src.slice(0, 32)).join('|') + '|' + (busy ? 'B:' + progressSig : '0');
    const errRe = /上传未成功|上传失败|目前处理上传内容时遇到问题|upload failed|failed to upload|trouble processing/i;
    const alertHit = [...document.querySelectorAll('[role="alert"],[class*="toast" i]')].find(el => visible(el) && errRe.test(normalizePrompt(el.textContent || '')));
    const scopeErrEl = [...scope.querySelectorAll('div,span,p,button')].find(el =>
      visible(el) && !el.closest('[contenteditable="true"],textarea') && errRe.test(normalizePrompt(el.textContent || '')));
    const uploadError = (alertHit && normalizePrompt(alertHit.textContent || '')) || (scopeErrEl && normalizePrompt(scopeErrEl.textContent || '')) || '';
    return { ready: !busy && entries.every(v => v.ready), images: entries.map(v => v.el), uploadError: uploadError.slice(0, 80), sig };
  };
  const clearStalledAttachments = async (cards, readState) => {
    const removeSel = 'button,[role="button"],[aria-label],[title],[class*="close" i],[class*="remove" i],[class*="delete" i]';
    const targets = new Set();
    for (const card of cards) {
      const rm = [...card.querySelectorAll(removeSel)].find(b => visible(b) &&
        /删除|移除|取消|关闭|remove|delete|close|cancel|clear/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + String(b.className || '') + ' ' + normText(b)));
      if (rm) targets.add(rm);
    }
    for (const rm of targets) if (rm.isConnected && visible(rm)) { await tClick(rm); await sleep(120); }
    // Never append a replacement onto a draft whose previous uploads could still mount.
    const empty = readState();
    return empty.ready && empty.images.length === 0;
  };
`;

export const WEB_CAPTCHA_CHECK = `
  const hasVisibleCaptchaChallenge = () => {
    const els = document.querySelectorAll('iframe[src*="captcha"], iframe[src*="turnstile"], iframe[src*="recaptcha"], iframe[src*="hcaptcha"], [id*="captcha"]');
    for (const el of els) {
      if (el.closest('.grecaptcha-badge, [class*="grecaptcha-badge"]')) continue;
      const src = (el.getAttribute('src') || '').toLowerCase();
      if (src.includes('recaptcha') && !src.includes('bframe')) continue;
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') < 0.5) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 180 && r.height >= 120) return true;
    }
    return false;
  };
`;

export const WEB_CHANNEL_DOM_HELPERS = `
  ${WEB_SUBMIT_GATE}
  const perfLen = () => (performance && performance.getEntriesByType) ? performance.getEntriesByType('resource').length : 0;
  const countPerfReqsSince = (since) => (performance && performance.getEntriesByType)
    ? performance.getEntriesByType('resource').slice(since || 0).filter((e) => e.initiatorType === 'fetch' || e.initiatorType === 'xmlhttprequest').length
    : 0;
  const blobToDataUrl = (blob) => new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => resolve('');
    r.readAsDataURL(blob);
  });

  const fetchAsDataUrl = async (url, credentials) => {
    try {
      const resp = credentials ? await fetch(url, { credentials }) : await fetch(url);
      if (!resp.ok) return null;
      const blob = await resp.blob();
      if (blob.type === 'image/svg+xml' || (blob.size > 0 && blob.size < 6000 && !blob.type.includes('gif') && !blob.type.startsWith('video/'))) return null;
      const dataUrl = await blobToDataUrl(blob);
      return dataUrl ? { dataUrl, mime: blob.type || '' } : null;
    } catch { return null; }
  };

  const isCanvasBlank = (imgEl) => {
    try {
      const c = document.createElement('canvas'); c.width = 32; c.height = 32;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return false;
      ctx.drawImage(imgEl, 0, 0, 32, 32);
      const { data } = ctx.getImageData(0, 0, 32, 32);
      let firstR = -1, firstG = -1, firstB = -1, opaque = 0, varied = false;
      for (let i = 0; i < data.length; i += 16) {
        if (data[i + 3] < 10) continue;
        opaque += 1;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (firstR < 0) { firstR = r; firstG = g; firstB = b; }
        else if (Math.abs(r - firstR) > 3 || Math.abs(g - firstG) > 3 || Math.abs(b - firstB) > 3) { varied = true; break; }
      }
      return opaque === 0 || !varied;
    } catch { return false; }
  };

  ${WEB_CAPTCHA_CHECK}

  const isFinishedResultImage = (img, seenImgs, flowGallery) => {
    if (!img || img.closest('nav, header, aside, footer, [role="dialog"], [role="tooltip"], [class*="modal"], [class*="popover"], [class*="banner"], [class*="guide"], [class*="drag"]')) return false;
    const u = img.currentSrc || img.src || '';
    if (!u || seenImgs.has(u)) return false;
    if (/^data:image[/]svg|[.]svg([?]|#|$)/i.test(u)) return false;
    if (u.startsWith('data:image/') && u.length < 4096) return false;
    if (!u.startsWith('data:') && !u.startsWith('blob:')) {
      const pathOnly = u.split('?')[0] || u;
      if (/(?:^|[/._-])(avatar|favicon|placeholder|skeleton|loading|icon|logo|banner|guide|empty|onboarding|download|upload)(?:[/._-]|$)|web-cdn|[/]static[/]/i.test(pathOnly)) return false;
    }
    if (!img.complete) return false;
    if (flowGallery) {
      if (img.closest('[contenteditable], [role="menu"]')) return false;
      if (Math.max(img.naturalWidth, img.naturalHeight) < 512 || Math.min(img.naturalWidth, img.naturalHeight) < 240) return false;
    } else if (img.naturalWidth < 512 || img.naturalHeight < 512) return false;
    const r = img.getBoundingClientRect();
    const minDisplay = flowGallery ? 80 : 120;
    if (r.width < minDisplay || r.height < minDisplay) return false;
    const st = window.getComputedStyle(img);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') < 0.85) return false;
    if (st.filter && st.filter !== 'none' && /blur/i.test(st.filter)) return false;
    let p = img.parentElement;
    for (let i = 0; i < 4 && p; i += 1) {
      const pr = p.getBoundingClientRect();
      if (pr.height > 0 && pr.height < 950 && /生成中|绘制中|创作中|排队中|正在生成|Generating|Creating/i.test(p.innerText || '')) {
        return false;
      }
      p = p.parentElement;
    }
    return !isCanvasBlank(img);
  };

  const toDataUrl = async (url, imgEl) => {
    try {
      if (!url) return null;
      if (imgEl && typeof imgEl.decode === 'function') await imgEl.decode().catch(() => {});
      if (url.startsWith('data:')) {
        if (/^data:image[/]svg/i.test(url) || url.length < 4096) return null;
        return { dataUrl: url, mime: '' };
      }
      const withCreds = await fetchAsDataUrl(url, 'include');
      if (withCreds) return withCreds;
      const noCreds = await fetchAsDataUrl(url, '');
      if (noCreds) return noCreds;
      if (imgEl && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0 && !isCanvasBlank(imgEl)) {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = imgEl.naturalWidth;
          canvas.height = imgEl.naturalHeight;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(imgEl, 0, 0);
            const dataUrl = canvas.toDataURL('image/png');
            if (dataUrl && dataUrl.startsWith('data:image/') && dataUrl.length >= 4096) return { dataUrl, mime: 'image/png' };
          }
        } catch {}
      }
      return null;
    } catch { return null; }
  };

  const normText = (el) => ((el && el.textContent) || '').replace(/\\s+/g, ' ').trim();
  const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const escRe = (s) => String(s).replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
  const findText = (selector, patterns, minTop = 0, root = document) => {
    const list = [...root.querySelectorAll(selector)].filter((el) => visible(el) && el.getBoundingClientRect().top >= minTop);
    for (const pat of patterns) {
      const re = pat instanceof RegExp ? pat : new RegExp('^' + escRe(pat) + '$', 'i');
      const hit = list.find((el) => re.test(normText(el)));
      if (hit) return hit;
    }
    for (const pat of patterns) {
      const re = pat instanceof RegExp ? pat : new RegExp(escRe(pat), 'i');
      const hit = list.find((el) => re.test(normText(el)));
      if (hit) return hit;
    }
    return null;
  };
  const tClickText = async (selector, patterns, minTop = 0, root = document) => {
    const hit = findText(selector, patterns, minTop, root);
    if (hit) await tClick(hit);
    return hit;
  };
  const isVideoOrAudioRef = file => file.mediaKind === 'video' || file.mediaKind === 'audio' || /^(?:video|audio)[/]/i.test(file.mime || '');
  const acceptsRef = (input, file) => {
    const accept = (input.accept || '').toLowerCase().split(',').map(value => value.trim()).filter(Boolean);
    const mime = (file.mime || (file.mediaKind || 'image') + '/').toLowerCase().split(';')[0];
    const name = (file.name || '').toLowerCase();
    return !accept.length || accept.some(value => value === '*' || value === '*/*' || value === mime ||
      (value.startsWith('.') && name.endsWith(value)) || (value.endsWith('/*') && mime.startsWith(value.slice(0, -1))));
  };
  const pickFileInput = (root, files) => {
    const matches = [...(root?.querySelectorAll('input[type="file"]') || [])].filter(input => !input.disabled &&
      (files.length <= 1 || input.multiple) && files.every(file => acceptsRef(input, file)));
    return matches.find(input => input.accept.trim()) || matches[0] || null;
  };
  const isOn = (el) => Boolean(el) && (el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-selected') === 'true' || el.getAttribute('data-state') === 'on' || el.getAttribute('data-state') === 'active' || el.getAttribute('data-state') === 'checked');
  const pickEditor = () => [...document.querySelectorAll('textarea, div[contenteditable="true"], [role="textbox"][contenteditable="true"]')].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 80 && r.height > 18;
  }).sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top)[0] || null;

  const findSendButtonNear = (editor, extraIgnore) => {
    const edRect = editor.getBoundingClientRect();
    let container = editor.parentElement;
    for (let i = 0; i < 8 && container && container.parentElement; i += 1) {
      if (container.parentElement.getBoundingClientRect().height > 320) break;
      container = container.parentElement;
    }
    const isClickableBtn = (b) => visible(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true';
    const metaOf = (b) => ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.getAttribute('data-testid') || '') + ' ' + normText(b)).trim();
    const isIgnoredBtn = (b) => {
      if (b.getAttribute('role') === 'switch' || b.hasAttribute('aria-checked')) return true;
      const t = normText(b); const m = metaOf(b);
      if (extraIgnore && extraIgnore.test(m)) return true;
      return /^(模型|比例|图片生成|视频生成|深度思考|对话|快速|专家|[+]|×|x|add|close|clear)$/i.test(t)
        || /upload|attach|voice|mic|clear|close|remove|delete|settings|tune|filter|enhance|magic|expand|fullscreen|新建项目|创建工具|语音|上传|清除|关闭|设置|优化|展开|放大|收起|全屏|Nano Banana|Omni|Veo/i.test(m);
    };
    const byRightDesc = (a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right;
    const scopeBtns = [...(container || document).querySelectorAll('button, [role="button"], input[type="submit"]')];
    const rowBtns = [...document.querySelectorAll('button, [role="button"], input[type="submit"]')].filter((b) => {
      if (!visible(b)) return false;
      const r = b.getBoundingClientRect();
      return r.left >= edRect.left - 40 && r.right <= edRect.right + 460 && r.top >= edRect.top - 70 && r.bottom <= edRect.bottom + 90;
    });
    const pickSubmit = (list) => {
      const ok = list.filter((b) => isClickableBtn(b) && !isIgnoredBtn(b));
      const exact = ok.filter((b) => /chat_input_send_button|flow-end-msg-send|arrow_forward|arrow_upward|^(send|submit|generate|create|发送|生成|创作|创建|提交)$/i.test(metaOf(b))).sort(byRightDesc);
      return exact[0] || ok.sort(byRightDesc)[0] || null;
    };
    const allNear = [...new Set([...scopeBtns, ...rowBtns])];
    const diagBtns = allNear.slice(-8).map((b) => (metaOf(b) || b.tagName) + (b.disabled ? '[dis]' : '') + (b.getAttribute('role') === 'switch' ? '[sw]' : '')).join(' | ');
    return { sendBtn: pickSubmit(scopeBtns) || pickSubmit(rowBtns), diagBtns, metaOf };
  };
`;

export const WEB_CHANNEL_MEDIA_HELPERS = `
  const baseSnapshot = () => ({
    seenImgs: new Set([...document.querySelectorAll('img')].map((i) => i.currentSrc || i.src).filter(Boolean)),
    seenVideos: new Set([...document.querySelectorAll('video, video source')].map((v) => v.currentSrc || v.src).filter(Boolean)),
  });

  const checkSubmitted = (cfg, ctx, observedSubmission) => {
    const newReqCount = countPerfReqsSince(ctx.submitInfo.perfBefore);
    const genericActivity = () => newReqCount > 0 || !squash(editorText(ctx.editor)).includes(squash(cfg.prompt).slice(0, 6));
    if (observedSubmission === undefined ? genericActivity() : observedSubmission) ctx.sawActivity = true;
    if (!ctx.sawActivity && Date.now() - ctx.submittedAt > 12000) {
      const s = ctx.submitInfo;
      return {
        status: 'error',
        message: '网页未触发提交（vis=' + document.visibilityState + '，native=' + s.nativeClicked + (s.nativeErr ? '[' + s.nativeErr + ']' : '') + '，top=' + s.topHit + '，已点：' + s.btn + '，RES=' + newReqCount + '，候选：' + (s.diagBtns || '无') + '）',
      };
    }
    return null;
  };

  const videoUrlOf = (v) => v.currentSrc || v.src || (v.getAttribute && v.getAttribute('src')) || (v.querySelector('source') && (v.querySelector('source').src || v.querySelector('source').getAttribute('src'))) || '';
  const collectNewVideo = (snap) => {
    const vids = [...document.querySelectorAll('video')].filter((v) => { const u = videoUrlOf(v); return u && !snap.seenVideos.has(u); });
    return vids.length > 0 ? vids[vids.length - 1] : null;
  };
  const collectStableVideos = (cfg, snap, ctx) => {
    const wantCount = Math.max(1, Math.min(4, Number(cfg.count) || 1));
    if (!ctx.videoStableTicks) ctx.videoStableTicks = new Map();
    const ready = [...document.querySelectorAll('video')].filter((video) => {
      const url = videoUrlOf(video);
      return url && !snap.seenVideos.has(url) && video.readyState >= 1;
    });
    const readyKeys = new Set();
    const stable = [];
    for (const video of ready) {
      const key = videoUrlOf(video);
      readyKeys.add(key);
      const ticks = (ctx.videoStableTicks.get(key) || 0) + 1;
      ctx.videoStableTicks.set(key, ticks);
      if (ticks >= 2) stable.push(video);
    }
    for (const key of [...ctx.videoStableTicks.keys()]) if (!readyKeys.has(key)) ctx.videoStableTicks.delete(key);
    if (stable.length > 0 && !ctx.firstVideoAt) ctx.firstVideoAt = Date.now();
    const settled = stable.length > 0 && ctx.firstVideoAt > 0
      && (Date.now() - ctx.firstVideoAt >= 8000 || Date.now() > ctx.deadline - 15000);
    if (stable.length < wantCount && !settled) return null;
    return stable.slice(0, wantCount);
  };

  const collectStableImages = (cfg, snap, ctx) => {
    const wantCount = Math.max(1, Math.min(4, Number(cfg.count) || 1));
    if (!ctx.imgStableTicks) ctx.imgStableTicks = new Map();
    const readFinished = () => [...document.querySelectorAll('img')].filter((img) => isFinishedResultImage(img, snap.seenImgs, cfg.siteId === 'flow'));
    const readyImgs = readFinished();
    const readyKeys = new Set();
    const stableImgs = [];
    for (const img of readyImgs) {
      const key = img.currentSrc || img.src || '';
      readyKeys.add(key);
      const ticks = (ctx.imgStableTicks.get(key) || 0) + 1;
      ctx.imgStableTicks.set(key, ticks);
      if (ticks >= 2) stableImgs.push(img);
    }
    for (const k of [...ctx.imgStableTicks.keys()]) if (!readyKeys.has(k)) ctx.imgStableTicks.delete(k);
    if (stableImgs.length > 0 && !ctx.firstImgAt) ctx.firstImgAt = Date.now();
    const settledMulti = stableImgs.length > 0 && ctx.firstImgAt > 0 && (Date.now() - ctx.firstImgAt >= 6000 || Date.now() > ctx.deadline - 12000);
    if (stableImgs.length < wantCount && !settledMulti) return null;
    const finalImgs = readFinished();
    return (finalImgs.length >= stableImgs.length ? finalImgs : stableImgs).slice(-wantCount);
  };
`;

export const WEB_CHANNEL_LEGACY_HELPERS = `
  const fillDoubaoPrompt = async (editor, promptText) => {
    const readVal = () => editorText(editor);
    editor.focus();
    if (editor.tagName === 'TEXTAREA') {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
      if (setter) setter.call(editor, promptText); else editor.value = promptText;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (readVal() !== promptText) {
      const sel = window.getSelection();
      if (sel) { const r = document.createRange(); r.selectNodeContents(editor); sel.removeAllRanges(); sel.addRange(r); }
      document.execCommand('selectAll', false);
      document.execCommand('delete', false);
      let ok = document.execCommand('insertText', false, promptText) && readVal().includes(promptText.slice(0, Math.min(6, promptText.length)));
      if (!ok) {
        try {
          const dt = new DataTransfer(); dt.setData('text/plain', promptText);
          editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
          await sleep(120);
          ok = readVal().includes(promptText.slice(0, Math.min(6, promptText.length)));
        } catch { ok = false; }
      }
      if (!ok) {
        editor.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: promptText, inputType: 'insertText' }));
        editor.textContent = promptText;
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: promptText, inputType: 'insertText' }));
      }
    }
    await sleep(360);
    if (squash(readVal()) !== squash(promptText)) throw new Error('豆包输入框未完整接收提示词');
  };
  const submitDoubaoPrompt = async (editor, promptText, confirmConfig, confirmInputs) => {
    const readVal = () => editorText(editor);
    if (squash(readVal()) !== squash(promptText)) await fillDoubaoPrompt(editor, promptText);

    if (!editor.isConnected || squash(readVal()) !== squash(promptText)) throw new Error('豆包输入框未完整接收提示词，已停止发送');
    const { diagBtns, metaOf } = findSendButtonNear(editor);
    const verified = await verifyWebSubmission(pickEditor, promptText, ed =>
      ed.closest('[data-testid="chat_input"], [data-testid="chat_input_container"], [data-testid="chat-input-container"], form')
        ?.querySelector('[data-testid="chat_input_send_button"], #flow-end-msg-send, [data-chat-action="send"], button[aria-label="发送"], [role="button"][aria-label="发送"]') ||
      findSendButtonNear(ed).sendBtn, confirmConfig, confirmInputs);
    const { send: sendBtn, warnings } = verified;
    sendBtn.scrollIntoView({ block: 'center', inline: 'center' });
    const r0 = sendBtn.getBoundingClientRect();
    const cx = Math.round(r0.left + r0.width / 2), cy = Math.round(r0.top + r0.height / 2);
    let hitEl = document.elementFromPoint(cx, cy);
    if (hitEl && !sendBtn.contains(hitEl) && !hitEl.contains(sendBtn)) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
      const bg = document.elementFromPoint(12, 12); if (bg) bg.click();
      await sleep(220); hitEl = document.elementFromPoint(cx, cy);
    }
    const topHit = hitEl ? (sendBtn.contains(hitEl) || hitEl.contains(sendBtn) ? 'self' : (hitEl.tagName + (hitEl.getAttribute('role') ? '[' + hitEl.getAttribute('role') + ']' : ''))) : 'none';
    const perfBefore = perfLen();
    if (topHit !== 'self') throw new Error('豆包发送按钮被遮挡，已停止提交');
    const sentBefore = document.querySelectorAll('[data-testid="send_message"]').length;
    await tClick(sendBtn);
    await sleep(700);
    if (
      editor.isConnected &&
      squash(readVal()) === squash(promptText) &&
      document.querySelectorAll('[data-testid="send_message"]').length === sentBefore &&
      ![...document.querySelectorAll('[data-testid="stop_button"], [aria-label*="停止生成"]')].some(visible)
    ) {
      sendBtn.click();
      await sleep(300);
      if (
        editor.isConnected &&
        squash(readVal()) === squash(promptText) &&
        document.querySelectorAll('[data-testid="send_message"]').length === sentBefore &&
        ![...document.querySelectorAll('[data-testid="stop_button"], [aria-label*="停止生成"]')].some(visible) &&
        typeof tKey === 'function'
      ) {
        editor.focus?.();
        await tKey('Enter');
      }
    }
    return { btn: metaOf(sendBtn) || sendBtn.tagName, diagBtns, perfBefore, nativeClicked: true, nativeErr: '', topHit, warnings };
  };
  const attachReferenceInputs = async (editor, inputs) => {
    if (!Array.isArray(inputs) || inputs.length === 0) return;
    const composerOf = (ed) => {
      const form = ed.closest('[data-testid="chat_input"], form, [data-testid="chat-input-container"], [data-testid="chat_input_container"]');
      if (form) return form;
      let root = ed.parentElement;
      while (root?.parentElement && root.parentElement !== document.body) {
        const parent = root.parentElement;
        if (parent.getBoundingClientRect().height > Math.max(400, window.innerHeight * 0.5)) break;
        root = parent;
      }
      return root;
    };
    const cardSelector = '[data-testid="attachment-image-card"], [data-testid="attachment-item"], [data-testid="upload-item"], [data-file-id], [data-attachment-id], [class*="upload-item"], [class*="attachment-item"]';
    const busySelector = '[aria-busy="true"], [role="progressbar"], [data-status="uploading"], [data-state="uploading"]';
    const backgrounds = new Map();
    const inspect = () => {
      const ed = pickEditor();
      const root = ed && composerOf(ed);
      const cards = new Map();
      if (!root) return { cards, busy: true, sig: '' };
      const editorBox = ed.getBoundingClientRect();
      const busy = [root, ...root.querySelectorAll(busySelector)].some((el) => el.matches(busySelector) && visible(el));
      for (const node of root.querySelectorAll('img, video, audio, [style*="background-image"], [data-file-id], [data-attachment-id]')) {
        if (node.closest('nav, aside, [role="menu"], [role="listbox"], [role="toolbar"], [data-testid*="avatar"], [class*="avatar" i], [data-testid="receive_message"], [data-testid="send_message"]')) continue;
        const card = attachmentCardOf(root, node) || node.closest(cardSelector);
        if (node.tagName === 'VIDEO' || node.tagName === 'AUDIO') {
          const outer = card || node;
          cards.set(outer, cards.get(outer) || Boolean(node.readyState >= 1 || card));
          continue;
        }
        if (node.hasAttribute('data-file-id') || node.hasAttribute('data-attachment-id')) {
          const outer = card || node;
          if (visible(outer) && !cards.has(outer) && !outer.querySelector('img,video,audio')) {
            const uploading = outer.matches(busySelector) || Boolean(outer.querySelector(busySelector));
            cards.set(outer, !uploading);
          }
          continue;
        }
        const box = node.getBoundingClientRect();
        if (box.width < 28 || box.height < 28) continue;
        if (!card && (box.bottom < editorBox.top - 180 || box.top > editorBox.bottom + 16 || box.right < editorBox.left - 80 || box.left > editorBox.right + 80)) continue;
        const outer = card || node.parentElement?.closest('[style*="background-image"]') || node;
        let ready = node.complete && node.naturalWidth > 0;
        if (node.tagName !== 'IMG') {
          const match = /^url[(]["']?(.*?)["']?[)]$/.exec(window.getComputedStyle(node).backgroundImage || '');
          if (!match) continue;
          let img = backgrounds.get(match[1]);
          if (!img) { img = new Image(); img.src = match[1]; backgrounds.set(match[1], img); }
          ready = img.complete && img.naturalWidth > 0;
        }
        cards.set(outer, cards.get(outer) || ready);
      }
      const sig = cards.size + '|' + [...cards.values()].map((v) => v ? '1' : '0').join('') + '|' + (busy ? 'B' : '0');
      return { cards, busy, sig };
    };
    if (inspect().cards.size) throw new Error('豆包输入框中已有图片，请清空草稿参考图后重试');
    const uploadAttempt = async (opts = {}) => {
      let input;
      for (let i = 0; i < 32; i += 1) {
        const ed = pickEditor();
        input = ed && (pickFileInput(composerOf(ed), inputs) || pickFileInput(document, inputs));
        if (input) break;
        await sleep(250);
      }
      editor = pickEditor();
      if (!editor) throw new Error('豆包页面仍在初始化，未能取得参考图输入框');
      if (BRIDGE_MODE !== 'legacy') {
        const scope = composerOf(editor);
        const upload = [...(scope?.querySelectorAll('button,[role="button"],[data-testid*="upload" i]') || [])].find(el =>
          visible(el) && !el.closest('[role="menu"],[role="listbox"]') && /^(?:上传(?:参考)?(?:图片|文件|素材|视频|音频)?|添加(?:参考图|附件|图片|文件|素材)|附件|Upload(?: files?)?|Attach(?: files?)?)$/i.test((el.getAttribute('aria-label') || normText(el)).trim()));
        if (!input && !upload) throw new Error('豆包当前模式没有可用的参考媒体上传入口');
        const result = input ? await tSetFiles(input, inputs, opts) : await tChooseFiles(upload, inputs, opts);
        if (!result.ok) throw new Error('豆包参考媒体上传失败：' + result.err);
      } else {
        const dt = new DataTransfer();
        for (const item of inputs) {
          const b64 = opts.compact && item.compactBase64 ? item.compactBase64 : item.base64;
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          dt.items.add(new File([bytes], item.name || 'ref.png', { type: item.mime || 'image/png' }));
        }
        if (input) {
          input.files = dt.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          editor.focus();
          editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
        }
      }
    };
    await uploadAttempt({});
    const isReady = () => {
      const { cards, busy } = inspect();
      return !busy && cards.size === inputs.length && [...cards.values()].every(Boolean);
    };
    const waitReady = async () => {
      let steady = 0, count = 0;
      let lastSig = '';
      let lastProgressAt = Date.now();
      let compactRetried = false;
      for (let i = 0; i < 240; i += 1) {
        const { cards, busy, sig } = inspect();
        count = cards.size;
        if (count > inputs.length) throw new Error('豆包参考媒体数量与本次请求不符（预期 ' + inputs.length + '，当前 ' + count + '），请清理网页草稿后重试');
        steady = !busy && count === inputs.length && [...cards.values()].every(Boolean) ? steady + 1 : 0;
        if (steady >= 4) return;
        if (sig !== lastSig) { lastSig = sig; lastProgressAt = Date.now(); }
        else if (!compactRetried && Date.now() - lastProgressAt >= 15000) {
          compactRetried = true;
          if (!cards.size && busy) throw new Error('豆包仍在准备上次上传，已停止以免重复添加参考媒体');
          const cleared = await clearStalledAttachments([...cards.keys()], () => {
            const draft = inspect(); return { ready: !draft.busy, images: [...draft.cards.keys()] };
          });
          if (!cleared || !cards.size) throw new Error('豆包未确认上次参考媒体已移除，已停止重传。请检查网页草稿');
          await uploadAttempt({ compact: true });
          lastSig = '';
          lastProgressAt = Date.now();
        }
        await sleep(250);
      }
      throw new Error('豆包参考图上传阶段超时：未等到全部参考图加载完成（预期 ' + inputs.length + '，当前 ' + count + '）');
    };
    await waitReady();
    return isReady;
  };
`;
