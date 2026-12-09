const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const CHANNEL_SITE_URLS = Object.freeze({
  gemini: 'https://gemini.google.com',
  flow: 'https://flow.google.com',
  doubao: 'https://www.doubao.com',
  libtv: 'https://www.liblib.tv/LibTV',
});

const CHANNEL_SITE_DOMAINS = Object.freeze({
  gemini: ['gemini.google.com', 'google.com'],
  flow: ['flow.google.com', 'labs.google', 'google.com'],
  doubao: ['www.doubao.com', 'doubao.com', 'bytedance.com'],
  libtv: ['www.liblib.tv', 'liblib.tv', 'liblibai.com'],
});

const CHANNEL_AUTH_COOKIE_HINTS = Object.freeze({
  gemini: ['__secure-1psid', '__secure-3psid', 'sid', 'hsid', 'ssid', 'apisid', 'sapisid'],
  flow: ['__secure-1psid', '__secure-3psid', 'sid', 'hsid', 'ssid', 'apisid', 'sapisid'],
  doubao: ['sessionid', 'sessionid_ss', 'sid_tt', 'uid_tt', 'passport_csrf_token', 'odin_tt'],
  libtv: ['token', 'session', 'satoken', 'lib_token', 'auth', 'uid', 'user_id'],
});

const MEDIA_EXT_MIME = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
});

const MAX_INLINE_PREVIEW_BYTES = 12 * 1024 * 1024;
const MAX_INLINE_MEDIA_BYTES = 64 * 1024 * 1024;
const BATCH_AGGREGATION_WINDOW_MS = 8000;

function sanitizeSegment(raw, fallback = 'default') {
  const clean = String(raw || fallback)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .slice(0, 64);
  if (!clean || clean === '.' || clean === '..') return fallback;
  return clean;
}

function normalizeChannelSite(site) {
  const key = String(site || '').trim().toLowerCase();
  if (key === 'gemini' || key === 'flow' || key === 'doubao' || key === 'libtv') return key;
  return 'gemini';
}

function getChannelAppDataRoot(app) {
  const appData = app && typeof app.getPath === 'function'
    ? app.getPath('appData')
    : process.env.APPDATA || process.cwd();
  return path.join(appData, 'BlinkFlow');
}

function getChannelProfilesRoot(app) {
  return path.join(getChannelAppDataRoot(app), 'channel-profiles');
}

function getChannelProfileDir(app, site, profileId) {
  const safeSite = normalizeChannelSite(site);
  const safeProfile = sanitizeSegment(profileId, `${safeSite}_default`);
  return path.join(getChannelProfilesRoot(app), safeSite, safeProfile);
}

function getChannelModelsOverridePath(app) {
  return path.join(getChannelAppDataRoot(app), 'channel-models.override.json');
}

function readChannelModelOverrides(app) {
  const filePath = getChannelModelsOverridePath(app);
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.models)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeChannelModelOverrides(app, data) {
  const filePath = getChannelModelsOverridePath(app);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const payload = {
    version: 1,
    updatedAt: Date.now(),
    models: Array.isArray(data?.models) ? data.models : [],
  };
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
  return { ok: true, path: filePath };
}

function guessMediaMime(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return MEDIA_EXT_MIME[ext] || '';
}

function buildUniqueDestPath(dir, rawName) {
  fs.mkdirSync(dir, { recursive: true });
  const safeName = path.basename(String(rawName || 'asset.bin')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'asset.bin';
  const parsed = path.parse(safeName);
  let dest = path.join(dir, safeName);
  let idx = 1;
  while (fs.existsSync(dest)) {
    dest = path.join(dir, `${parsed.name}-${idx++}${parsed.ext}`);
  }
  return dest;
}

/**
 * 零依赖 ZIP 解压器（支持 Store=0 与 Deflate=8），仅提取图片/GIF/视频/音频文件到独立目录且绝不覆盖。
 */
function extractMediaFromZip(zipFilePath, targetDir) {
  const extracted = [];
  if (!zipFilePath || !fs.existsSync(zipFilePath)) return extracted;
  let buf;
  try {
    buf = fs.readFileSync(zipFilePath);
  } catch {
    return extracted;
  }

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return extracted;

  const cdEntries = buf.readUInt16LE(eocdOffset + 10);
  let offset = buf.readUInt32LE(eocdOffset + 16);

  for (let i = 0; i < cdEntries && offset + 46 <= buf.length; i += 1) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const fileNameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    const entryName = buf.toString('utf8', offset + 46, offset + 46 + fileNameLen);
    offset += 46 + fileNameLen + extraLen + commentLen;

    if (!entryName || entryName.endsWith('/') || entryName.startsWith('__MACOSX/')) continue;
    const baseName = path.basename(entryName);
    const mimeType = guessMediaMime(baseName);
    if (!mimeType) continue;
    if (localHeaderOffset + 30 > buf.length) continue;
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) continue;

    try {
      const rawData = buf.subarray(dataStart, dataEnd);
      let fileBytes = null;
      if (method === 0) {
        fileBytes = rawData;
      } else if (method === 8) {
        fileBytes = zlib.inflateRawSync(rawData);
      }
      if (!fileBytes || !fileBytes.length) continue;

      const outPath = buildUniqueDestPath(targetDir, baseName);
      fs.writeFileSync(outPath, fileBytes);
      extracted.push({
        filePath: outPath,
        fileName: path.basename(outPath),
        mimeType,
      });
    } catch {
      // Skip corrupted zip entry cleanly
    }
  }

  return extracted;
}

function fileToChannelAssetItem(filePath, fileName, mimeType) {
  const safeName = fileName || path.basename(filePath);
  const resolvedMime = mimeType || guessMediaMime(safeName) || 'application/octet-stream';
  const item = {
    filePath,
    fileName: safeName,
    mimeType: resolvedMime,
  };
  try {
    if (fs.existsSync(filePath)) {
      const stat = fs.statSync(filePath);
      const maxBytes = resolvedMime.startsWith('image/')
        ? MAX_INLINE_PREVIEW_BYTES
        : (resolvedMime.startsWith('video/') || resolvedMime.startsWith('audio/'))
          ? MAX_INLINE_MEDIA_BYTES
          : 0;
      if (maxBytes > 0 && stat.size > 0 && stat.size <= maxBytes) {
        const b64 = fs.readFileSync(filePath).toString('base64');
        item.url = `data:${resolvedMime};base64,${b64}`;
      }
    }
  } catch {
    // Keep filePath even if preview read fails
  }
  return item;
}

/**
 * 下载完成 0 延迟秒出推送器（保留 8 秒同批 2×2 顺位排版信息）：
 * - 单文件（图片/GIF/视频/音频）落盘瞬间 0 延迟立即回调 onBatchCompleted；
 * - 同一站点 8 秒滑动窗口内连续完成的下载复用同一个 batchId，并分配严格递增的 batchIndex（0, 1, 2, 3...）；
 * - .zip 压缩包自动解压出全部媒体文件后立即一次性推送整包（带同一 batchId 与起始 batchIndex）。
 */
function createChannelDownloadBatcher({ extractRoot, onBatchCompleted }) {
  const activeWindows = new Map();

  function clearKey(key) {
    const win = activeWindows.get(key);
    if (!win) return;
    if (win.timer) clearTimeout(win.timer);
    activeWindows.delete(key);
  }

  function ingestCompletedFile({ site, profileId, tabId, filePath, filename, mimeType }) {
    if (!filePath || !fs.existsSync(filePath)) return;
    const safeSite = normalizeChannelSite(site);
    const safeProfile = sanitizeSegment(profileId, `${safeSite}_default`);
    const ext = path.extname(filename || filePath).toLowerCase();

    const collected = [];
    if (ext === '.zip' || String(mimeType || '').toLowerCase().includes('zip')) {
      const batchDir = path.join(extractRoot, `${safeSite}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`);
      const extracted = extractMediaFromZip(filePath, batchDir);
      for (const entry of extracted) {
        collected.push(fileToChannelAssetItem(entry.filePath, entry.fileName, entry.mimeType));
      }
    } else {
      const resolvedMime = mimeType || guessMediaMime(filename || filePath);
      if (resolvedMime) {
        collected.push(fileToChannelAssetItem(filePath, filename || path.basename(filePath), resolvedMime));
      }
    }

    if (!collected.length) return;

    const now = Date.now();
    const key = `${safeSite}:${safeProfile}`;
    let win = activeWindows.get(key);
    if (!win || now > win.expiresAt) {
      if (win?.timer) clearTimeout(win.timer);
      win = {
        batchId: `chbatch_${now}_${crypto.randomBytes(3).toString('hex')}`,
        nextIndex: 0,
        expiresAt: now + BATCH_AGGREGATION_WINDOW_MS,
        timer: null,
      };
      activeWindows.set(key, win);
    }

    const batchIndex = win.nextIndex;
    win.nextIndex += collected.length;
    win.expiresAt = now + BATCH_AGGREGATION_WINDOW_MS;
    if (win.timer) clearTimeout(win.timer);
    win.timer = setTimeout(() => clearKey(key), BATCH_AGGREGATION_WINDOW_MS);

    onBatchCompleted({
      site: safeSite,
      profileId: safeProfile,
      tabId: String(tabId || ''),
      source: 'download_batch',
      batchId: win.batchId,
      batchIndex,
      items: collected,
    });
  }

  function flushKey(key) {
    clearKey(key);
  }

  function flushAll() {
    for (const key of Array.from(activeWindows.keys())) {
      clearKey(key);
    }
  }

  return { ingestCompletedFile, flushKey, flushAll };
}

/**
 * 4 站点只读可见下拉选项扫描脚本（绝不点击、绝不篡改 DOM、绝不调用私域 RPC）。
 */
const CAPTURE_VISIBLE_DROPDOWN_OPTIONS_JS = `(() => {
  try {
    const selectors = [
      '[role="option"]',
      '[role="menuitem"]',
      '[role="menuitemradio"]',
      '[role="listbox"] button',
      '.cdk-overlay-pane [role="menuitem"]',
      '.cdk-overlay-pane [role="option"]',
      '.cdk-overlay-pane button',
      '[data-radix-popper-content-wrapper] [role="option"]',
      '[data-radix-popper-content-wrapper] [role="menuitem"]',
      'select option'
    ];
    const seen = new Set();
    const labels = [];
    const nodes = document.querySelectorAll(selectors.join(','));
    for (const el of nodes) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.tagName !== 'OPTION') {
        const rect = el.getBoundingClientRect();
        if (rect.width < 8 || rect.height < 8) continue;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
      }
      const raw = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!raw || raw.length > 64) continue;
      if (!seen.has(raw)) {
        seen.add(raw);
        labels.push(raw);
        if (labels.length >= 80) break;
      }
    }
    return { ok: true, labels };
  } catch (err) {
    return { ok: false, labels: [], error: String(err && err.message ? err.message : err) };
  }
})()`;

/**
 * 4 站点被动只读 MutationObserver 安装脚本：仅在页面弹出菜单/下拉面板时缓存最新可见文本标签。
 */
const INSTALL_READONLY_DROPDOWN_OBSERVER_JS = `(() => {
  try {
    if (window.__bfChannelDropdownObserverInstalled) return true;
    window.__bfChannelDropdownObserverInstalled = true;
    window.__bfChannelLastDropdownLabels = [];
    let timer = null;
    const scan = () => {
      timer = null;
      const res = ${CAPTURE_VISIBLE_DROPDOWN_OPTIONS_JS};
      if (res && res.ok && Array.isArray(res.labels) && res.labels.length) {
        window.__bfChannelLastDropdownLabels = res.labels;
      }
    };
    const obs = new MutationObserver(() => {
      if (!timer) timer = setTimeout(scan, 450);
    });
    if (document.body) {
      obs.observe(document.body, { childList: true, subtree: true });
    }
    return true;
  } catch {
    return false;
  }
})()`;

/**
 * 一键采集当前页面最新可见结果图（只读 DOM 扫描，绝不调用私域 RPC，按页面最新生成顺序取最多 maxCount 张）。
 */
function buildCaptureLatestBatchImagesScript(maxCount = 4) {
  const limit = Math.max(1, Math.min(8, Number(maxCount) || 4));
  return `(async () => {
    try {
      const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
        if (!(img instanceof HTMLImageElement)) return false;
        const src = img.currentSrc || img.src || '';
        if (!src || src.startsWith('data:image/svg')) return false;
        if (/avatar|icon|logo|favicon|emoji/i.test(src + ' ' + (img.alt || '') + ' ' + (img.className || ''))) return false;
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        if (w < 256 || h < 256) return false;
        const rect = img.getBoundingClientRect();
        if (rect.width < 96 || rect.height < 96) return false;
        return true;
      });
      const picked = imgs.slice(-${limit});
      const items = [];
      for (let i = 0; i < picked.length; i += 1) {
        const img = picked[i];
        const src = img.currentSrc || img.src || '';
        let dataUrl = '';
        let mimeType = 'image/png';
        try {
          if (src.startsWith('data:image/')) {
            dataUrl = src;
            const m = /^data:([^;]+);/.exec(src);
            if (m) mimeType = m[1];
          } else {
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth || img.width;
            canvas.height = img.naturalHeight || img.height;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(img, 0, 0);
              dataUrl = canvas.toDataURL('image/png');
            }
          }
        } catch {}
        items.push({
          url: dataUrl || src,
          sourceUrl: src,
          mimeType,
          fileName: 'channel-capture-' + (i + 1) + '.png',
        });
      }
      return { ok: true, items };
    } catch (err) {
      return { ok: false, items: [], error: String(err && err.message ? err.message : err) };
    }
  })()`;
}

/**
 * 将画布节点提示词填入右侧网页输入框（兼容 Gemini Quill contenteditable、Flow/豆包/LibTV textarea 与 contenteditable），
 * 可选自动点击发送按钮。绝不调用私域 RPC。
 */
function buildFillPromptScript(prompt, autoSubmit = true) {
  const safePrompt = JSON.stringify(String(prompt || ''));
  const shouldSubmit = Boolean(autoSubmit);
  return `(async () => {
    try {
      const text = ${safePrompt};
      if (!text.trim()) return { ok: false, filled: false, submitted: false, reason: 'empty_prompt' };

      const isVisible = (el) => {
        if (!(el instanceof HTMLElement)) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width < 40 || rect.height < 18) return false;
        const st = window.getComputedStyle(el);
        return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) !== 0;
      };

      const selectors = [
        'rich-textarea .ql-editor[contenteditable="true"]',
        'div.ql-editor[contenteditable="true"]',
        '[data-testid="chat_input_input"]',
        'textarea[placeholder*="问"]',
        'textarea[placeholder*="输入"]',
        'textarea[placeholder*="prompt" i]',
        'textarea[placeholder*="describe" i]',
        'textarea[placeholder*="ask" i]',
        '[role="textbox"][contenteditable="true"]',
        'div[contenteditable="true"]',
        'textarea'
      ];

      let target = null;
      let bestScore = -1;
      for (let sIdx = 0; sIdx < selectors.length; sIdx += 1) {
        const list = document.querySelectorAll(selectors[sIdx]);
        for (const el of list) {
          if (!isVisible(el)) continue;
          if (el instanceof HTMLTextAreaElement && (el.disabled || el.readOnly)) continue;
          const rect = el.getBoundingClientRect();
          const score = (selectors.length - sIdx) * 1000 + rect.width + rect.top * 0.25;
          if (score > bestScore) {
            bestScore = score;
            target = el;
          }
        }
        if (target) break;
      }

      if (!target) {
        return { ok: false, filled: false, submitted: false, reason: 'input_not_found' };
      }

      target.focus();
      if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
        const proto = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(target, text);
        else target.value = text;
        target.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
        target.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(target);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        let inserted = false;
        try {
          inserted = document.execCommand('insertText', false, text);
        } catch {}
        if (!inserted) {
          target.textContent = text;
          target.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
        }
      }

      let submitted = false;
      if (${shouldSubmit}) {
        await new Promise((r) => setTimeout(r, 180));
        const btnSelectors = [
          'button[aria-label*="发送" i]',
          'button[aria-label*="Send" i]',
          'button[aria-label*="提交" i]',
          'button[aria-label*="Submit" i]',
          'button[aria-label*="生成" i]',
          'button[data-testid*="send" i]',
          'button.send-button',
          'button[type="submit"]'
        ];
        let sendBtn = null;
        for (const sel of btnSelectors) {
          const btns = document.querySelectorAll(sel);
          for (const b of btns) {
            if (!(b instanceof HTMLButtonElement)) continue;
            if (b.disabled || b.getAttribute('aria-disabled') === 'true') continue;
            if (!isVisible(b)) continue;
            sendBtn = b;
            break;
          }
          if (sendBtn) break;
        }
        if (sendBtn) {
          sendBtn.click();
          submitted = true;
        } else {
          target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
          target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
          submitted = true;
        }
      }

      return { ok: true, filled: true, submitted };
    } catch (err) {
      return { ok: false, filled: false, submitted: false, reason: String(err && err.message ? err.message : err) };
    }
  })()`;
}

function sanitizeUploadImages(rawImages) {
  if (!Array.isArray(rawImages)) return [];
  const out = [];
  for (let i = 0; i < rawImages.length; i += 1) {
    const item = rawImages[i];
    if (!item || typeof item !== 'object') continue;
    let b64 = String(item.base64 || '').trim();
    let mimeType = String(item.mimeType || '').trim();
    const dataUrlMatch = /^data:([^;]+);base64,(.*)$/i.exec(b64);
    if (dataUrlMatch) {
      if (!mimeType) mimeType = dataUrlMatch[1];
      b64 = dataUrlMatch[2];
    }
    if (!b64) continue;
    if (!mimeType || !mimeType.startsWith('image/')) mimeType = 'image/png';
    const ext = mimeType === 'image/jpeg' ? '.jpg' : mimeType === 'image/webp' ? '.webp' : mimeType === 'image/gif' ? '.gif' : '.png';
    const rawName = path.basename(String(item.fileName || `canvas-image-${i + 1}${ext}`)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
    out.push({
      fileName: rawName || `canvas-image-${i + 1}${ext}`,
      mimeType,
      base64: b64,
    });
  }
  return out;
}

function writeImageToSystemClipboard({ clipboard, nativeImage }, images) {
  if (!clipboard || !nativeImage || !Array.isArray(images) || !images.length) return false;
  try {
    const buf = Buffer.from(images[0].base64, 'base64');
    if (!buf.byteLength) return false;
    const img = nativeImage.createFromBuffer(buf);
    if (!img || img.isEmpty()) return false;
    clipboard.writeImage(img);
    return true;
  } catch {
    return false;
  }
}

/**
 * 4 站点通用标准 DOM 传图脚本（严格只传图：绝不自动填提示词、绝不自动点击发送/生成）：
 * 构造 File + DataTransfer，依次尝试：
 * 1) 聚焦当前可见输入框派发 ClipboardEvent('paste')
 * 2) 向输入容器/输入框派发 DragEvent('drop')
 * 3) 兜底查找页面可见或隐藏的 input[type="file"] 赋值 files 并派发 input/change 事件
 */
function buildUploadImagesScript(images) {
  const payloadJson = JSON.stringify(images);
  return `(async () => {
    try {
      const items = ${payloadJson};
      if (!Array.isArray(items) || !items.length) {
        return { ok: false, uploaded: false, count: 0, reason: 'empty_images' };
      }

      const files = items.map((item, idx) => {
        const bin = atob(item.base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        return new File([bytes], item.fileName || ('canvas-image-' + (idx + 1) + '.png'), {
          type: item.mimeType || 'image/png',
          lastModified: Date.now(),
        });
      });

      const makeDataTransfer = () => {
        const dt = new DataTransfer();
        for (const f of files) dt.items.add(f);
        return dt;
      };

      const isVisible = (el) => {
        if (!(el instanceof HTMLElement)) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width < 24 || rect.height < 16) return false;
        const st = window.getComputedStyle(el);
        return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) !== 0;
      };

      const countAttachmentSignals = () => {
        const blobs = document.querySelectorAll('img[src^="blob:"], img[src^="data:image/"]').length;
        const previews = document.querySelectorAll('[class*="preview" i] img, [class*="attach" i] img, [class*="upload" i] img, [data-testid*="image" i] img').length;
        let inputFiles = 0;
        for (const inp of document.querySelectorAll('input[type="file"]')) {
          if (inp instanceof HTMLInputElement && inp.files) inputFiles += inp.files.length;
        }
        return blobs + previews + inputFiles;
      };

      const inputSelectors = [
        'rich-textarea .ql-editor[contenteditable="true"]',
        'div.ql-editor[contenteditable="true"]',
        '[data-testid="chat_input_input"]',
        'textarea[placeholder*="问"]',
        'textarea[placeholder*="输入"]',
        'textarea[placeholder*="prompt" i]',
        'textarea[placeholder*="describe" i]',
        'textarea[placeholder*="ask" i]',
        '[role="textbox"][contenteditable="true"]',
        'div[contenteditable="true"]',
        'textarea'
      ];

      let activeInput = null;
      let bestScore = -1;
      for (let sIdx = 0; sIdx < inputSelectors.length; sIdx += 1) {
        const list = document.querySelectorAll(inputSelectors[sIdx]);
        for (const el of list) {
          if (!isVisible(el)) continue;
          if (el instanceof HTMLTextAreaElement && (el.disabled || el.readOnly)) continue;
          const rect = el.getBoundingClientRect();
          const score = (inputSelectors.length - sIdx) * 1000 + rect.width + rect.top * 0.25;
          if (score > bestScore) {
            bestScore = score;
            activeInput = el;
          }
        }
        if (activeInput) break;
      }

      // 1) 优先尝试聚焦可见输入框派发 ClipboardEvent('paste')
      if (activeInput) {
        const beforeCount = countAttachmentSignals();
        activeInput.focus();
        const dt = makeDataTransfer();
        let pasteEvent;
        try {
          pasteEvent = new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dt,
          });
        } catch {
          pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
        }
        if (!pasteEvent.clipboardData || !pasteEvent.clipboardData.files || !pasteEvent.clipboardData.files.length) {
          try { Object.defineProperty(pasteEvent, 'clipboardData', { value: dt }); } catch {}
        }
        activeInput.dispatchEvent(pasteEvent);
        await new Promise((r) => setTimeout(r, 260));
        if (pasteEvent.defaultPrevented || countAttachmentSignals() > beforeCount) {
          return { ok: true, uploaded: true, method: 'paste', count: files.length };
        }

        // 2) 次选向输入容器或输入框派发 DragEvent('drop')
        const dropTarget =
          activeInput.closest('form, [data-testid*="input" i], [class*="composer" i], [class*="input" i]') ||
          activeInput;
        const dropBefore = countAttachmentSignals();
        const dropDt = makeDataTransfer();
        const fireDrag = (type) => {
          let ev;
          try {
            ev = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dropDt });
          } catch {
            ev = new Event(type, { bubbles: true, cancelable: true });
          }
          if (!ev.dataTransfer || !ev.dataTransfer.files || !ev.dataTransfer.files.length) {
            try { Object.defineProperty(ev, 'dataTransfer', { value: dropDt }); } catch {}
          }
          dropTarget.dispatchEvent(ev);
          return ev;
        };
        fireDrag('dragenter');
        fireDrag('dragover');
        const dropEv = fireDrag('drop');
        await new Promise((r) => setTimeout(r, 260));
        if (dropEv.defaultPrevented || countAttachmentSignals() > dropBefore) {
          return { ok: true, uploaded: true, method: 'drop', count: files.length };
        }
      }

      // 3) 兜底查找页面可见或隐藏的 input[type="file"] 赋值 files 并派发 input + change
      const allFileInputs = Array.from(document.querySelectorAll('input[type="file"]')).filter((el) => {
        if (!(el instanceof HTMLInputElement)) return false;
        if (el.disabled) return false;
        const accept = String(el.accept || '').toLowerCase();
        if (accept && !accept.includes('image') && !accept.includes('*') && !accept.includes('.png') && !accept.includes('.jpg') && !accept.includes('.webp')) {
          return false;
        }
        return true;
      });

      if (allFileInputs.length) {
        allFileInputs.sort((a, b) => {
          const aMul = a.multiple ? 1 : 0;
          const bMul = b.multiple ? 1 : 0;
          if (aMul !== bMul) return bMul - aMul;
          const aVis = isVisible(a) ? 1 : 0;
          const bVis = isVisible(b) ? 1 : 0;
          return bVis - aVis;
        });
        const fileInput = allFileInputs[0];
        const fileDt = makeDataTransfer();
        fileInput.files = fileDt.files;
        fileInput.dispatchEvent(new Event('input', { bubbles: true }));
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, uploaded: true, method: 'file_input', count: files.length };
      }

      return { ok: false, uploaded: false, count: 0, reason: 'no_upload_target' };
    } catch (err) {
      return { ok: false, uploaded: false, count: 0, reason: String(err && err.message ? err.message : err) };
    }
  })()`;
}

module.exports = {
  CHANNEL_SITE_URLS,
  CHANNEL_SITE_DOMAINS,
  CHANNEL_AUTH_COOKIE_HINTS,
  normalizeChannelSite,
  sanitizeSegment,
  getChannelAppDataRoot,
  getChannelProfilesRoot,
  getChannelProfileDir,
  getChannelModelsOverridePath,
  readChannelModelOverrides,
  writeChannelModelOverrides,
  extractMediaFromZip,
  fileToChannelAssetItem,
  createChannelDownloadBatcher,
  CAPTURE_VISIBLE_DROPDOWN_OPTIONS_JS,
  INSTALL_READONLY_DROPDOWN_OBSERVER_JS,
  buildCaptureLatestBatchImagesScript,
  buildFillPromptScript,
  sanitizeUploadImages,
  writeImageToSystemClipboard,
  buildUploadImagesScript,
};
