export interface FlowCardRef {
    cardUrl: string;
    projectUrl?: string;
    fromEndIndex?: number;
    prompt?: string;
}

const FLOW_REF_STORAGE_KEY = "blinkflow.flow-card-refs.v1";
const MAX_PERSISTED_REFS = 300;
const memoryRefs = new Map<string, FlowCardRef>();

function isPersistableUrl(url: string): boolean {
    return /^https?:\/\//i.test(url);
}

function normalizeRef(raw: unknown): FlowCardRef | null {
    if (typeof raw === "string" && raw.trim()) return { cardUrl: raw.trim() };
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    const cardUrl = typeof o.cardUrl === "string" ? o.cardUrl.trim() : "";
    const fromEndIndex =
        typeof o.fromEndIndex === "number" && Number.isInteger(o.fromEndIndex) && o.fromEndIndex >= 0
            ? o.fromEndIndex
            : undefined;
    if (!cardUrl && fromEndIndex === undefined) return null;
    return {
        cardUrl,
        ...(typeof o.projectUrl === "string" && isPersistableUrl(o.projectUrl.trim())
            ? { projectUrl: o.projectUrl.trim() }
            : {}),
        ...(fromEndIndex !== undefined ? { fromEndIndex } : {}),
        ...(typeof o.prompt === "string" && o.prompt.trim()
            ? { prompt: o.prompt.trim().slice(0, 120) }
            : {}),
    };
}

function readPersistedMap(): Record<string, FlowCardRef> {
    if (typeof localStorage === "undefined") return {};
    try {
        const raw = localStorage.getItem(FLOW_REF_STORAGE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
        const out: Record<string, FlowCardRef> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
            const ref = normalizeRef(v);
            if (k && ref) out[k] = ref;
        }
        return out;
    } catch {
        return {};
    }
}

function writePersistedMap(map: Record<string, FlowCardRef>): void {
    if (typeof localStorage === "undefined") return;
    try {
        const entries = Object.entries(map);
        const trimmed =
            entries.length > MAX_PERSISTED_REFS
                ? Object.fromEntries(entries.slice(-MAX_PERSISTED_REFS))
                : map;
        localStorage.setItem(FLOW_REF_STORAGE_KEY, JSON.stringify(trimmed));
    } catch {
        // Ignore storage quota issues.
    }
}

export function rememberFlowCardRef(
    assetKey: string,
    ref: FlowCardRef | undefined,
    profile?: string,
): void {
    const norm = normalizeRef(ref);
    if (!assetKey || !norm) return;
    const key = profile ? `${profile}:${assetKey}` : assetKey;
    memoryRefs.set(key, norm);
    const persistable: FlowCardRef = {
        cardUrl: isPersistableUrl(norm.cardUrl) ? norm.cardUrl : "",
        ...(norm.projectUrl ? { projectUrl: norm.projectUrl } : {}),
        ...(norm.fromEndIndex !== undefined ? { fromEndIndex: norm.fromEndIndex } : {}),
        ...(norm.prompt ? { prompt: norm.prompt } : {}),
    };
    if (!persistable.cardUrl && persistable.fromEndIndex === undefined) return;
    const map = readPersistedMap();
    delete map[key];
    map[key] = persistable;
    writePersistedMap(map);
}

export function lookupFlowCardRef(
    assetKey: string | undefined,
    profile?: string,
): FlowCardRef | undefined {
    if (!assetKey) return undefined;
    const key = profile ? `${profile}:${assetKey}` : assetKey;
    const hit = memoryRefs.get(key);
    if (hit) return hit;
    const map = readPersistedMap();
    if (map[key]) {
        memoryRefs.set(key, map[key]);
        return map[key];
    }
    return undefined;
}

export const FLOW_REFERENCE_READINESS = `
  const flowReferencesBusy = (scope) => Boolean(scope && (
    scope.querySelector('flow-ingredient-chip [aria-busy="true"], flow-ingredient-chip[aria-busy="true"], flow-ingredient-chip flow-soupy-overlay') ||
    [...scope.querySelectorAll('[role="progressbar"], mat-spinner, mat-progress-spinner')].some(visible)
  ));
  const flowImageChipsReady = (scope, expected) => {
    if (!scope) return false;
    const chips = [...scope.querySelectorAll('flow-ingredient-chip')];
    if (chips.some((chip) => chip.querySelector('.disabled-error-icon, .disabled-cancel-icon')))
      throw new Error('Flow 报告参考图加载失败，已停止提交');
    return chips.length === expected && chips.every((chip) => {
      const img = chip.querySelector('img.chip-image, img');
      if (!img || !visible(img) || !img.complete || !img.naturalWidth) return false;
      const style = window.getComputedStyle(img);
      return style.visibility !== 'hidden' && style.opacity !== '0' && !chip.querySelector('.chip-placeholder, .chip-container-disabled');
    });
  };
  const waitForFlowReferenceSubmit = async (editor, cfg) => {
    let stable = 0, previousButton = null, previousMedia = '';
    for (let n = 0; n < 360; n++) {
      const current = editor.isConnected ? editor : flowPickEditor();
      const scope = current && flowComposerScope(current);
      const modern = current?.closest('flow-base-prompt-box, flow-prompt-box');
      const button = scope && [...scope.querySelectorAll('button')].find((el) => visible(el) && (
        el.matches('button.generate-icon-button, button.submit-label-button, button[type="submit"]') ||
        /^(arrow_forward|开始生成|生成|generate|create)$/i.test(el.getAttribute('aria-label') || normText(el))
      ));
      const media = scope ? [...scope.querySelectorAll('flow-ingredient-chip img')].map(attachmentSrc).join('|') : '';
      if (button && !button.disabled && !button.hasAttribute('disabled') && button.getAttribute('aria-disabled') !== 'true' &&
          !flowReferencesBusy(scope) && (!modern || cfg.kind !== 'image' || flowImageChipsReady(scope, cfg.inputs.length))) {
        await bringIntoView(button);
        const point = centerOf(button);
        const hit = document.elementFromPoint(point.x, point.y);
        if (hit && button.contains(hit)) {
          stable = button === previousButton && media === previousMedia ? stable + 1 : 1;
          if (stable >= 3) return button;
          previousButton = button;
          previousMedia = media;
        } else stable = 0;
      } else stable = 0;
      await sleep(250);
    }
    throw new Error('Flow 参考图仍未加载完成或生成按钮不可用，已停止提交');
  };
`;

export const FLOW_REFERENCE_PICKER = `
  const flowFileInput = (editor, file) => pickFileInput(flowComposerScope(editor), [file]) || pickFileInput(flowPicker(), [file]) ||
    (document.querySelectorAll('input[type="file"]').length === 1 ? pickFileInput(document, [file]) : null);
  const flowPicker = () => [...document.querySelectorAll('flow-add-menu-popover-content')].find(visible)
    || [...document.querySelectorAll('.cdk-overlay-pane')].find((pane) => visible(pane) && pane.querySelector('button.asset-item'));
  const flowUploadButton = (picker) => picker && [...picker.querySelectorAll('button.upload-button, flow-add-menu-side-nav button')]
    .find((button) => {
      if (!visible(button) || button.disabled) return false;
      if (button.matches('.sidebar-upload-btn, .upload-button')) return true;
      const label = button.getAttribute('aria-label') || normText(button.querySelector('.upload-text'));
      return /^(上传媒体|上传文件|upload media|upload files?)$/i.test(label);
    });
  const flowAddButton = (editor) => [...flowComposerScope(editor).querySelectorAll('button.add-ingredient-button')].find(visible) || flowComposerButtons(editor).find((b) =>
    /^([+]|add|add_2|add_circle|添加)$/i.test(normText(b)) ||
    /添加|Add|上传|Upload|attach/i.test([b.getAttribute('aria-label'), b.title].join(' ')));
  const uploadThroughFlowPicker = async (editor, addBtn, file, opts) => {
    if (!flowFileInput(editor, file) && !flowPicker() && addBtn) await tClick(addBtn);
    let input, upload;
    for (let n = 0; n < 12; n++) {
      input = flowFileInput(editor, file);
      upload = flowUploadButton(flowPicker());
      if (input || upload) break;
      await sleep(200);
    }
    if (!input && !upload) throw new Error('Google Flow 素材选择器未显示这张参考图或上传按钮，已停止提交');
    if (input) return tSetFiles(input, [file], opts);
    return tChooseFiles(upload, [file], opts);
  };
  const selectFlowOption = async (editor, picker, option, ref) => {
    const selected = '[role="option"][aria-selected="true"], button.asset-item-active';
    if (!option.matches(selected)) await tClick(option);
    if (picker) {
      for (let n = 0; n < 32 && visible(picker) && picker.isConnected; n++) {
        if (hasFlowRef(flowAttachments(editor), ref)) break;
        const detail = picker.querySelector('flow-add-menu-detail-pane') || picker;
        const confirm = detail?.querySelector('button.detail-add-to-prompt-btn');
        const checked = [...picker.querySelectorAll(selected)];
        if (checked.some((el) => el !== option)) throw new Error('Flow 选择器同时选中了其他素材，已停止提交');
        const preview = ref && detail !== picker && matchFlowImage([...detail.querySelectorAll('img')], ref);
        if (confirm && visible(confirm) && !confirm.disabled && (checked.includes(option) || preview)) {
          await tClick(confirm);
          break;
        }
        await sleep(200);
      }
    }
  };
  const pickKnownFlowImage = async (editor, addBtn, ref) => {
    const existing = new Set(document.querySelectorAll('img'));
    if (!flowPicker()) await tClick(addBtn);
    for (let n = 0; n < 12; n++) {
      await sleep(200);
      const picker = flowPicker();
      const layer = picker || flowOpenLayer();
      const list = layer?.querySelector('flow-add-menu-asset-list') || layer;
      const candidates = [...(list || document).querySelectorAll('img')].filter((img) => visible(img) && (layer || !existing.has(img)));
      const hit = matchFlowImage(candidates, ref);
      if (hit) {
        await selectFlowOption(editor, picker, hit.closest('button, [role="option"], [role="button"]') || hit, ref);
        return true;
      }
    }
    return false;
  };
  const uploadedOption = (picker, name = 'ref.png') => {
    const stem = name.replace(/\\.[^.]+$/, '');
    const titles = [name, stem, '0-' + name, '0-' + stem];
    const matches = [...picker.querySelectorAll('flow-add-menu-asset-list [role="option"], button.asset-item')].filter((el) => {
      const title = el.querySelector('.asset-title');
      const lines = title ? [normText(title)] : (el.innerText || '').split('\\n').map((line) => line.trim());
      return visible(el) && !el.disabled && lines.some((line) => titles.includes(line));
    });
    return matches.length === 1 ? matches[0] : null;
  };
`;

export const FLOW_REFERENCE_INPUTS = `
  const flowMediaKey = (src) => {
    try {
      const u = new URL(src, location.href);
      if (u.hostname === 'flow.google.com' && u.pathname.startsWith('/asb/')) {
        u.pathname = u.pathname.replace(/=s[0-9]+(?:-[a-z0-9-]+)?$/i, '');
        for (const param of ['w', 'h', 'width', 'height', 'sz']) u.searchParams.delete(param);
        u.searchParams.sort();
        return u.origin + u.pathname + u.search;
      }
      if (u.hostname === 'storage.googleapis.com') return u.origin + u.pathname;
    } catch {}
    return src;
  };
  const matchFlowImage = (images, ref) => {
    if (!ref.cardUrl) return null;
    const key = flowMediaKey(ref.cardUrl);
    return images.find((img) => flowMediaKey(img.currentSrc || img.src) === key) || null;
  };
  const findFlowCardMedia = (ref) => {
    if (!ref || (ref.projectUrl && new URL(ref.projectUrl).pathname !== location.pathname)) return null;
    const imgs = listFlowGalleryImages();
    if (ref.cardUrl) return matchFlowImage(imgs, ref);
    return null;
  };
  const flowComposerScope = (editor) => {
    const box = editor.closest('flow-base-prompt-box, flow-prompt-box');
    if (box) return box;
    let composer = editor.parentElement;
    while (composer && composer.parentElement) {
      const parent = composer.parentElement;
      if (parent.matches('body, html, main, [role="main"]') || parent.getBoundingClientRect().height > 320) break;
      composer = parent;
    }
    return composer;
  };
  const flowAttachments = (editor) => {
    const current = editor.isConnected ? editor : flowPickEditor();
    const scope = current && flowComposerScope(current);
    if (!scope) return [];
    const selector = 'img, canvas, [style*="background-image"]';
    return [...scope.querySelectorAll(selector)].filter((el) => {
      const layer = el.closest('flow-add-menu-popover-content, .cdk-overlay-pane, [role="dialog"], [role="listbox"], [role="menu"], [data-radix-popper-content-wrapper]');
      return visible(el) && (!layer || layer.contains(current));
    });
  };
  const attachmentSrc = (el) => el.currentSrc || el.src || (el.style?.backgroundImage || '').match(/^url\\(["']?(.*?)["']?\\)$/)?.[1] || '';
  const hasFlowRef = (attachments, ref) => Boolean(ref?.cardUrl && attachments.some((el) => {
    const src = attachmentSrc(el);
    return src && flowMediaKey(src) === flowMediaKey(ref.cardUrl);
  }));
  const mountedFlowImage = (editor, before, ref) => {
    const attachments = flowAttachments(editor);
    if (hasFlowRef(attachments, ref)) return { src: ref.cardUrl };
    const added = attachments.map(attachmentSrc).filter((src) => !before.includes(src));
    if (attachments.length > before.length && added.length === 1 &&
        (!ref?.cardUrl || !added[0].includes('flow.google.com/asb/'))) return { src: added[0] };
    return null;
  };
  const waitForFlowAttachment = async (editor, before, ref) => {
    for (let i = 0; i < 32; i++) {
      const hit = mountedFlowImage(editor, before, ref);
      if (hit) return hit.src;
      await sleep(250);
    }
    throw new Error('参考图未能挂入 Google Flow 输入框，已中止本次生成以防漏带参考图');
  };
  const attachFlowCardToPrompt = async (editor, ref) => {
    const mediaEl = findFlowCardMedia(ref);
    if (!mediaEl || !(await openFlowCardMenu(mediaEl, true))) return false;
    const item = [...(flowOpenLayer() || document).querySelectorAll('[role="menuitem"], [role="option"], button, li, div[tabindex]')]
      .filter((el) => visible(el) && /(?:添加|加入|添加为).{0,5}(?:提示|参考|素材)|add to prompt|use as (?:an? )?(?:ingredient|reference)/i.test([normText(el), el.getAttribute('aria-label'), el.title].join(' ')))
      .sort((a, b) => normText(a).length - normText(b).length)[0];
    if (!item) { await tEscape(); await sleep(180); return false; }
    const before = flowAttachments(editor).map(attachmentSrc);
    await tClick(item);
    await waitForFlowAttachment(editor, before, ref);
    return true;
  };
${FLOW_REFERENCE_READINESS}
${FLOW_REFERENCE_PICKER}
  const uploadFlowReference = async (editor, addBtn, before, item, cfg) => {
    const dropTarget = editor.closest('flow-base-prompt-box, flow-prompt-box');
    const existingChips = dropTarget?.querySelectorAll('flow-ingredient-chip').length;
    const chipCount = cfg?.kind === 'video' ? undefined : existingChips;
    const isMediaNonImg = isVideoOrAudioRef(item);
    const file = {
      name: item.name,
      mime: item.mime || 'image/png',
      base64: item.base64,
      ...(typeof item.fileRef === 'number' ? { fileRef: item.fileRef } : {}),
    };
    const clearStuckChip = async () => {
      const cur = editor.isConnected ? editor : flowPickEditor();
      const sc = cur && flowComposerScope(cur);
      if (!sc) return;
      for (const chip of [...sc.querySelectorAll('flow-ingredient-chip')].slice(chipCount || 0)) {
        const rm = chip.querySelector('button[aria-label*="删除"], button[aria-label*="移除"], button[aria-label*="remove" i], button[aria-label*="close" i], button');
        if (rm && visible(rm)) { await tClick(rm).catch(() => {}); await sleep(120); }
      }
    };
    const tryOnce = async (useDrop, compactFallback) => {
      let pickerOpened = false;
      let result;
      if (useDrop && dropTarget) {
        await flowCloseLayers(null);
        await bringIntoView(editor);
        const point = centerOf(editor);
        const hit = document.elementFromPoint(point.x, point.y);
        if (!hit || !dropTarget.contains(hit)) throw new Error('Flow 提示框被遮挡，无法拖入参考图');
        result = typeof tDropFiles === 'function'
          ? await tDropFiles(point, [file], { compact: compactFallback })
          : await nativeCall({ kind: 'dropFiles', ...point, files: [file] }, 65000);
      } else {
        result = await uploadThroughFlowPicker(editor, addBtn, file, { compact: compactFallback });
        pickerOpened = Boolean(flowPicker());
      }
      if (!result.ok) throw new Error('参考图上传失败：' + result.err);
      let selected = false;
      let selectedRef = null;
      let lastSig = '';
      let lastProgressAt = Date.now();
      for (let n = 0; n < 240; n++) {
        const mounted = mountedFlowImage(editor, before, selectedRef);
        const current = editor.isConnected ? editor : flowPickEditor();
        const scope = current && flowComposerScope(current);
        const busy = flowReferencesBusy(scope);
        const chips = scope?.querySelectorAll('flow-ingredient-chip');
        const chipReady = isMediaNonImg
          ? Boolean(chips && chips.length > (existingChips ?? 0) && !busy)
          : (chipCount === undefined || flowImageChipsReady(scope, chipCount + 1));
        const sig = (chips?.length || 0) + '|' + (busy ? '1' : '0') + '|' + (chipReady ? '1' : '0') + '|' + (mounted ? 'M' : '');
        if (sig !== lastSig) { lastSig = sig; lastProgressAt = Date.now(); }
        if (!busy && mounted && chipReady) return /^https?:[/][/]/i.test(selectedRef?.cardUrl || '') ? selectedRef.cardUrl : mounted.src;
        if (!busy && chipCount !== undefined && chipReady && !selectedRef) return '';
        if (!busy && isMediaNonImg && chipReady) return '';
        if (!compactFallback && Date.now() - lastProgressAt >= 15000) {
          return null;
        }
        const picker = flowPicker();
        if (!picker && !pickerOpened && n >= 12 && current) {
          const button = flowAddButton(current);
          if (button) { await tClick(button); pickerOpened = true; }
        }
        const option = !selected && picker && uploadedOption(picker, file.name);
        if (option) {
          const preview = option.querySelector('img');
          const url = preview && attachmentSrc(preview);
          selectedRef = url ? { cardUrl: url } : null;
          await selectFlowOption(editor, picker, option, selectedRef);
          selected = true;
        }
        await sleep(250);
      }
      return null;
    };
    const first = await tryOnce(Boolean(dropTarget), false);
    if (first !== null) return first;
    await flowCloseLayers(null).catch(() => {});
    await clearStuckChip();
    await sleep(240);
    const second = await tryOnce(false, true);
    if (second !== null) return second;
    throw new Error('Flow 未在提示框中确认本次参考图（已自动降档重试仍超时），请检查网络或网页草稿后重试');
  };
  const attachFlowInputs = async (editor, inputs, cfg, learned = []) => {
    for (const [inputIndex, item] of (inputs || []).entries()) {
      if (!editor.isConnected) editor = flowPickEditor();
      if (!editor) throw new Error('未找到 Google Flow 提示词输入框');
      const ref = item.flowRef || (item.flowCardUrl ? { cardUrl: item.flowCardUrl } : null);
      if (hasFlowRef(flowAttachments(editor), ref)) continue;
      if (ref && await attachFlowCardToPrompt(editor, ref)) continue;
      const before = flowAttachments(editor).map(attachmentSrc);
      const addBtn = flowAddButton(editor);
      if (ref && addBtn && await pickKnownFlowImage(editor, addBtn, ref)) {
        await waitForFlowAttachment(editor, before, ref);
      } else {
        if (!item.base64 && typeof item.fileRef !== 'number') throw new Error('缺少这张参考图的画布文件，已停止上传');
        const cardUrl = await uploadFlowReference(editor, addBtn, before, item, cfg);
        if (/^https?:[/][/]/i.test(cardUrl || '')) learned.push({ inputIndex, cardUrl, projectUrl: location.href });
      }
      await flowCloseLayers(null);
    }
    return learned;
  };
`;

export const FLOW_VERIFY_CONFIG = String.raw`
  const verifyFlowConfig = async (cfg, editor) => {
    const chip = flowSettingsChip(editor);
    if (!chip) throw new Error('发送前校验失败：找不到 Flow 设置按钮');
    const panel = flowPanel(chip);
    const controls = panel
      ? [...panel.querySelectorAll('button, [role="button"], [role="radio"], [role="option"], [role="tab"], [role="combobox"], [aria-pressed], [aria-selected], [aria-checked], [aria-current]')].filter(visible)
      : [];
    const on = el => isOn(el) || el.matches('.selected,.active,.mdc-tab--active,[data-selected="true"],[aria-current="true"],[data-state="active"],[data-state="on"],[data-state="checked"]');
    const label = el => [normText(el), el.getAttribute('aria-label'), el.title].filter(Boolean).join(' ').normalize('NFKC').toLowerCase();
    const selected = [label(chip), ...controls.filter(el => on(el) || el.matches('[role="combobox"],[aria-haspopup="listbox"]')).map(label)].join(' | ');
    const check = (name, pattern, extra = false) => {
      if (!extra && !pattern.test(selected)) throw new Error('发送前校验失败：Flow 未确认' + name);
    };
    const exact = value => new RegExp('(?:^|[^a-z0-9])' + escRe(String(value)) + '(?:$|[^a-z0-9])', 'i');
    check('模型 ' + cfg.modelLabel, exact(cfg.modelLabel));
    const image = cfg.kind === 'image';
    check('生成模式', image ? /图片|image|nano banana|imagen/i : /视频|video|omni|veo/i);
    if (cfg.count) check('数量 ' + cfg.count, new RegExp('(?:x|×)\\s*' + cfg.count + '(?![0-9])', 'i'));
    if (panel) {
      if (cfg.ratio) check('比例 ' + cfg.ratio, exact(cfg.ratio),
        [chip, ...controls.filter(on)].some(el => flowRatioOf(el) === cfg.ratio));
      if (cfg.thinkingLevel) check('思考等级', { low: /低|\blow\b/, medium: /中|\bmedium\b/, high: /高|\bhigh\b/ }[cfg.thinkingLevel]);
      if (!image && cfg.videoMode) check('参考模式', cfg.videoMode === 'frames' ? /帧|frames/i : /素材|全能参考|ingredients|omni/i);
      if (!image && cfg.size) check('视频基础分辨率', exact(cfg.size === '360p' ? '360p' : '720p'));
      if (!image && cfg.durationSec) check('视频时长', new RegExp('(?:^|[^0-9])' + cfg.durationSec + '\\s*(?:s|秒)', 'i'),
        [...panel.querySelectorAll('input[type="range"],[role="slider"]')].some(el => Number(el.getAttribute('aria-valuenow') ?? el.value) === cfg.durationSec));
      await flowCloseLayers(chip);
    }
  };
`;
