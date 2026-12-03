export const WEB_CHANNEL_BRIDGE_NAME = "__qhBridge";

export type WebChannelBridgeMode = "bridge" | "legacy";

export interface WebChannelBridgeOptions {
    mode: WebChannelBridgeMode;
    strict: boolean;
}

export type NativeInputRequest =
    | { kind: "move" | "click"; x: number; y: number }
    | {
          kind: "key";
          key:
              | "Enter"
              | "Escape"
              | "Backspace"
              | "Tab"
              | "Delete"
              | "ArrowDown"
              | "ArrowUp"
              | "ArrowLeft"
              | "ArrowRight"
              | "a";
          modifiers?: number;
      }
    | { kind: "type"; text: string }
    | { kind: "clear" }
    | {
          kind: "files";
          fileRefs?: number[];
          compact?: boolean;
          files?: Array<{ name: string; mime?: string; base64: string }>;
      }
    | {
          kind: "chooseFiles" | "dropFiles";
          x: number;
          y: number;
          fileRefs?: number[];
          compact?: boolean;
          files?: Array<{ name: string; mime?: string; base64: string }>;
      }
    | { kind: "downloadArm"; timeoutMs?: number }
    | { kind: "downloadTake"; timeoutMs: number; poll?: boolean }
    | { kind: "downloadCancel" };

export function serializeNativeRequest(req: NativeInputRequest): string {
    if (
        "x" in req &&
        (!Number.isFinite(req.x) || !Number.isFinite(req.y) || req.x < 0 || req.y < 0)
    ) {
        throw new Error("原生点击坐标无效");
    }
    if (req.kind === "type" && !req.text) throw new Error("原生输入文字为空");
    if ("files" in req && req.files && (req.files.length === 0 || req.files.length > 8)) {
        throw new Error("参考图数量无效（1–8 张）");
    }
    if ("fileRefs" in req && req.fileRefs && (req.fileRefs.length === 0 || req.fileRefs.length > 8)) {
        throw new Error("参考图数量无效（1–8 张）");
    }
    return JSON.stringify(req);
}

/** 生成注入页面的原生桥接运行时片段（依赖外层已定义的 `sleep`）。 */
export function buildBridgeRuntime(opts: WebChannelBridgeOptions): string {
    const fallback = (code: string) =>
        opts.strict ? "/* 严格模式：无合成兜底 */" : code;
    return `
  const BRIDGE_MODE = ${JSON.stringify(opts.mode)};
  const STRICT_TRUSTED = ${opts.strict ? "true" : "false"};
  const bridge = (() => {
    const d = Object.getOwnPropertyDescriptor(window, ${JSON.stringify(WEB_CHANNEL_BRIDGE_NAME)});
    let b = d && d.value;
    if (!b || typeof b !== 'object') {
      b = {};
      try { Object.defineProperty(window, ${JSON.stringify(WEB_CHANNEL_BRIDGE_NAME)}, { value: b, enumerable: false, configurable: true, writable: false }); } catch {}
    }
    return b;
  })();
  const finish = (obj) => {
    const s = JSON.stringify(obj);
    if (BRIDGE_MODE === 'legacy') window.__qhWebAsync = s; else bridge.result = s;
  };
  const nativeCall = async (req, waitMs) => {
    if (BRIDGE_MODE === 'legacy') return { ok: false, err: '当前窗口没有原生输入通道', reply: null };
    bridge.done = false; bridge.err = ''; bridge.reply = null;
    bridge.need = JSON.stringify(req);
    const end = Date.now() + (waitMs || 3500);
    while (!bridge.done && Date.now() < end) await sleep(50);
    if (!bridge.done) { bridge.need = null; return { ok: false, err: '原生输入通道无响应', reply: null }; }
    return { ok: !bridge.err, err: String(bridge.err || ''), reply: bridge.reply };
  };
  const strictFail = (what, err) => {
    throw new Error('为避免被网站判定为异常活动，' + what + '只使用原生可信输入，但原生输入失败（' + (err || '未知原因') + '）。请在 Windows 桌面版中运行，或在项目浏览器中手动操作');
  };
  const centerOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.max(0, Math.round(r.left + r.width / 2)), y: Math.max(0, Math.round(r.top + r.height / 2)) };
  };
  const bringIntoView = async (el) => {
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.left < 0 || r.bottom > window.innerHeight || r.right > window.innerWidth) {
      el.scrollIntoView({ block: 'center', inline: 'center' });
      await sleep(120);
    }
  };
  const tMove = async (el) => {
    if (!el) return false;
    await bringIntoView(el);
    const { x, y } = centerOf(el);
    const r = await nativeCall({ kind: 'move', x, y }, 8000);
    if (r.ok) return true;
    if (STRICT_TRUSTED) strictFail('悬停', r.err);
    ${fallback(`el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, clientX: x, clientY: y }));
    el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: x, clientY: y }));
    el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, clientX: x, clientY: y }));`)}
    return false;
  };
  const tClick = async (el) => {
    if (!el) return false;
    await bringIntoView(el);
    const { x, y } = centerOf(el);
    const r = await nativeCall({ kind: 'click', x, y }, 18000);
    if (r.ok) return true;
    if (STRICT_TRUSTED) strictFail('点击', r.err);
    ${fallback(`for (const [Ctor, t] of [[PointerEvent, 'pointerdown'], [MouseEvent, 'mousedown'], [PointerEvent, 'pointerup'], [MouseEvent, 'mouseup']]) {
      el.dispatchEvent(new Ctor(t, { bubbles: true, cancelable: true, pointerId: 1, clientX: x, clientY: y }));
    }
    el.click();`)}
    return false;
  };
  const tKey = async (key, modifiers) => {
    const r = await nativeCall({ kind: 'key', key, modifiers: modifiers || 0 }, 5000);
    if (r.ok) return true;
    if (STRICT_TRUSTED) strictFail('按键 ' + key, r.err);
    ${fallback(`const target = document.activeElement || document.body;
    const code = key === 'Enter' ? 13 : key === 'Escape' ? 27 : 0;
    for (const type of ['keydown', 'keyup']) target.dispatchEvent(new KeyboardEvent(type, { key, code: key, keyCode: code, which: code, bubbles: true, cancelable: true }));`)}
    return false;
  };
  const tEscape = () => tKey('Escape');
  const editorText = (ed) => (ed && (ed.tagName === 'TEXTAREA' || ed.tagName === 'INPUT') ? ed.value : ((ed && (ed.innerText || ed.textContent)) || ''));
  const squash = (s) => String(s || '').replace(/\\s+/g, '');
  const editorHas = (ed, text) => {
    const want = squash(text).slice(0, 12);
    return !want || squash(editorText(ed)).includes(want);
  };
  const legacyFill = (editor, text) => {
    ${fallback(`editor.focus();
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      const fieldType = editor.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement : window.HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(fieldType.prototype, 'value')?.set;
      if (setter) setter.call(editor, text); else editor.value = text;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    const sel = window.getSelection();
    if (sel) { const r = document.createRange(); r.selectNodeContents(editor); sel.removeAllRanges(); sel.addRange(r); }
    document.execCommand('insertText', false, text);`)}
  };
  const moveCaretToEnd = (editor) => {
    if (!editor || editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      if (editor && typeof editor.setSelectionRange === 'function') {
        const len = String(editor.value || '').length;
        editor.setSelectionRange(len, len);
      }
      return;
    }
    const sel = window.getSelection?.();
    if (!sel || typeof document.createRange !== 'function') return;
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  };
  const tTypeInto = async (editor, text, append) => {
    const targetNorm = squash(text);
    const currentNorm = squash(editorText(editor));
    const head = targetNorm.slice(0, Math.min(20, targetNorm.length));
    const tail = targetNorm.slice(-Math.min(16, targetNorm.length));
    if (
      append &&
      targetNorm &&
      ((currentNorm.includes(targetNorm) && currentNorm.indexOf(targetNorm) === currentNorm.lastIndexOf(targetNorm)) ||
        (head.length >= 12 && currentNorm.includes(head) && (!tail || currentNorm.includes(tail)) && currentNorm.indexOf(head) === currentNorm.lastIndexOf(head)))
    ) {
      return true;
    }
    await tClick(editor);
    await sleep(160);
    if (!append && squash(editorText(editor))) {
      const c = await nativeCall({ kind: 'clear' }, 5000);
      if (!c.ok && STRICT_TRUSTED) strictFail('清空输入框', c.err);
      await sleep(120);
    } else if (append) {
      moveCaretToEnd(editor);
      await sleep(40);
    }
    const r = await nativeCall({ kind: 'type', text }, 15000);
    if (!r.ok) {
      if (STRICT_TRUSTED) strictFail('输入提示词', r.err);
      legacyFill(editor, text);
    }
    let settled = false;
    for (let i = 0; i < 8; i += 1) {
      await sleep(150);
      if (editorHas(editor, text)) { settled = true; break; }
    }
    if (!settled) {
      if (STRICT_TRUSTED) throw new Error('提示词没能写入网页输入框（原生输入已发送但页面未接收），请在项目浏览器中点一下输入框后重试');
      if (!append || !squash(editorText(editor)).includes(squash(text).slice(0, 6))) {
        legacyFill(editor, text);
        await sleep(200);
      }
    }
    return true;
  };
  const buildFileBridgePayload = (files, opts) => {
    const useRefs = Array.isArray(files) && files.length > 0 && files.every((f) => typeof f.fileRef === 'number');
    if (useRefs) {
      return { fileRefs: files.map((f) => f.fileRef), ...(opts?.compact ? { compact: true } : {}) };
    }
    return {
      files: files.map((f) => ({
        name: f.name || 'ref.png',
        mime: f.mime || 'image/png',
        base64: opts?.compact && f.compactBase64 ? f.compactBase64 : f.base64,
      })),
    };
  };
  const tSetFiles = async (input, files, opts) => {
    bridge.fileTarget = input;
    try {
      return await nativeCall({ kind: 'files', ...buildFileBridgePayload(files, opts) }, 22000);
    } finally {
      bridge.fileTarget = null;
    }
  };
  const tChooseFiles = async (el, files, opts) => {
    if (!el) return { ok: false, err: '缺少上传按钮' };
    await bringIntoView(el);
    return nativeCall({ kind: 'chooseFiles', ...centerOf(el), ...buildFileBridgePayload(files, opts) }, 28000);
  };
  const tDropFiles = async (point, files, opts) => {
    return nativeCall({ kind: 'dropFiles', ...point, ...buildFileBridgePayload(files, opts) }, 65000);
  };
  const tDownloadArm = async (timeoutMs) => {
    const r = await nativeCall({ kind: 'downloadArm', ...(timeoutMs ? { timeoutMs } : {}) }, 5000);
    if (!r.ok) throw new Error('无法接管网页下载（' + r.err + '），高清下载只在 Windows 桌面版可用，请改选 1K / 720p');
  };
  const tDownloadTake = async (timeoutMs) => {
    const r = await nativeCall({ kind: 'downloadTake', timeoutMs }, timeoutMs + 8000);
    if (!r.ok || !r.reply) throw new Error('等待网页下载失败：' + (r.err || '没有收到文件'));
    return String(r.reply);
  };
  const tDownloadPoll = async () => {
    const r = await nativeCall({ kind: 'downloadTake', timeoutMs: 0, poll: true }, 5000);
    if (!r.ok) throw new Error('等待网页下载失败：' + (r.err || '没有收到文件'));
    return r.reply ? String(r.reply) : '';
  };
  const tDownloadCancel = async () => {
    await nativeCall({ kind: 'downloadCancel' }, 3000).catch(() => {});
  };
`;
}
