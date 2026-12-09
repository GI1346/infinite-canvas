const { app, BrowserWindow, WebContentsView, clipboard, ipcMain, nativeImage, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createWebView2BrowserManager } = require('./webview2-bridge.cjs');
const { buildElectronChannelProxyConfig, getChannelSiteProxyPolicy } = require('./network.cjs');
const {
  CHANNEL_SITE_URLS,
  CHANNEL_SITE_DOMAINS,
  CHANNEL_AUTH_COOKIE_HINTS,
  normalizeChannelSite,
  sanitizeSegment,
  getChannelProfilesRoot,
  getChannelProfileDir,
  getChannelModelsOverridePath,
  readChannelModelOverrides,
  writeChannelModelOverrides,
  createChannelDownloadBatcher,
  CAPTURE_VISIBLE_DROPDOWN_OPTIONS_JS,
  INSTALL_READONLY_DROPDOWN_OBSERVER_JS,
  buildCaptureLatestBatchImagesScript,
  buildFillPromptScript,
  sanitizeUploadImages,
  writeImageToSystemClipboard,
  buildUploadImagesScript,
} = require('./channel-webview-helpers.cjs');

const MAX_FETCH_BYTES = 260 * 1024 * 1024; // 260 MB ceiling for generated videos
const MAX_UPLOAD_FILE_BYTES = 40 * 1024 * 1024;
const DEFAULT_KEEPALIVE_BOUNDS = { x: 0, y: 0, width: 1280, height: 800 };

const OAUTH_ALLOWED_HOSTS = [
  'accounts.google.com',
  'accounts.youtube.com',
  'appleid.apple.com',
  'auth0.com',
  'auth.openai.com',
  'login.microsoftonline.com',
  'login.live.com',
  'github.com',
  'x.com',
  'twitter.com',
  'accounts.x.ai',
  'sso.doubao.com',
  'passport.doubao.com',
  'passport.douyin.com',
  'open.weixin.qq.com',
  'graph.qq.com',
  'oauth.bytedance.com',
  'sso.bytedance.com',
  'open.feishu.cn',
  'labs.google',
  'gemini.google.com',
  'chatgpt.com',
  'chat.deepseek.com',
  'grok.com',
  'www.doubao.com',
  'doubao.com',
  'yuanbao.tencent.com',
  'hunyuan.tencent.com',
  'qq.com',
  'ptlogin2.qq.com',
  'xui.ptlogin2.qq.com',
  'ssl.ptlogin2.qq.com',
];

function isPrivateOrLocalHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0' || host.endsWith('.local') || host.endsWith('.localhost')) {
    return true;
  }
  if (/^127\.\d+\.\d+\.\d+$/.test(host)) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(host)) return true;
  if (/^192\.168\.\d+\.\d+$/.test(host)) return true;
  if (/^169\.254\.\d+\.\d+$/.test(host)) return true;
  const m172 = host.match(/^172\.(\d+)\.\d+\.\d+$/);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  if (/^(?:fc|fd|fe80)/i.test(host) && host.includes(':')) return true;
  return false;
}

function assertAllowedPublicHttpsUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('网址格式无效，仅允许公开的 https:// 网页地址');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('内置浏览器仅允许访问 https:// 网页地址');
  }
  if (parsed.username || parsed.password) {
    throw new Error('不允许携带内嵌凭据的网址');
  }
  if (isPrivateOrLocalHost(parsed.hostname)) {
    throw new Error('安全限制：内置浏览器禁止访问本机或内网地址');
  }
  return parsed.href;
}

function isOAuthHost(rawUrl) {
  try {
    const parsed = new URL(assertAllowedPublicHttpsUrl(rawUrl));
    const host = parsed.hostname.toLowerCase();
    return OAUTH_ALLOWED_HOSTS.some((allowed) => host === allowed || host.endsWith('.' + allowed));
  } catch {
    return false;
  }
}

function sanitizeProfileKey(raw) {
  const clean = String(raw || 'default').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 64);
  if (!clean || clean === '.' || clean === '..') return 'default';
  return clean;
}

function sanitizeFilename(name, fallback = 'file.bin') {
  const base = path.basename(String(name || fallback)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  if (!base || base === '.' || base === '..') return fallback;
  return base.slice(0, 140);
}

function normalizeUserAgent(ua) {
  const raw = String(ua || '');
  return raw
    .replace(/\s*Electron\/[^\s]+/gi, '')
    .replace(/\s*BlinkFlow\/[^\s]+/gi, '')
    .replace(/\s*infinite-canvas\/[^\s]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function sanitizeBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') return null;
  const x = Math.round(Number(bounds.x));
  const y = Math.round(Number(bounds.y));
  const width = Math.round(Number(bounds.width));
  const height = Math.round(Number(bounds.height));
  if (![x, y, width, height].every(Number.isFinite) || width < 80 || height < 80) return null;
  return { x: Math.max(0, x), y: Math.max(0, y), width: Math.min(8192, width), height: Math.min(8192, height) };
}

function guessMimeFromFilename(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  const map = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.json': 'application/json',
    '.txt': 'text/plain',
  };
  return map[ext] || 'application/octet-stream';
}

function createWebBrowserManager({ win, dataDirectory, trusted, logError }) {
  // Prefer official Windows Microsoft Edge WebView2 host when available (same native runtime as Tauri WebView2).
  try {
    const wv2 = createWebView2BrowserManager({
      win,
      dataDirectory,
      trusted,
      logError,
      assertAllowedPublicHttpsUrl,
      sanitizeProfileKey,
      sanitizeFilename,
      sanitizeBounds,
      guessMimeFromFilename,
    });
    if (wv2) return wv2;
  } catch (err) {
    logError?.('webview2-init-fallback', err);
  }

  const webBrowserRoot = path.join(dataDirectory, 'WebBrowser');
  const tempUploadRoot = path.join(dataDirectory, 'Temp', 'web-uploads');
  const tempDownloadRoot = path.join(dataDirectory, 'Temp', 'web-downloads');
  const userDownloadsRoot = path.join(dataDirectory, 'Downloads');
  const channelProfilesRoot = getChannelProfilesRoot(app);
  const channelDownloadsRoot = path.join(dataDirectory, 'Temp', 'channel-downloads');
  const channelExtractRoot = path.join(dataDirectory, 'Temp', 'channel-extract');

  fs.mkdirSync(webBrowserRoot, { recursive: true });
  fs.mkdirSync(tempUploadRoot, { recursive: true });
  fs.mkdirSync(tempDownloadRoot, { recursive: true });
  fs.mkdirSync(channelProfilesRoot, { recursive: true });
  fs.mkdirSync(channelDownloadsRoot, { recursive: true });
  fs.mkdirSync(channelExtractRoot, { recursive: true });

  function emitChannelEvent(channelName, payload) {
    try {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(channelName, payload);
      }
    } catch {}
  }

  const channelBatcher = createChannelDownloadBatcher({
    extractRoot: channelExtractRoot,
    onBatchCompleted: (batch) => emitChannelEvent('channel:download-batch-completed', batch),
  });

  /** @type {Map<string, Electron.Session>} */
  const channelSessions = new Map();

  function channelTabId(site, profileId) {
    const safeSite = normalizeChannelSite(site);
    const safeProfile = sanitizeSegment(profileId, `${safeSite}_default`);
    return `channel:${safeSite}:${safeProfile}`;
  }

  function getOrCreateChannelSession(site, profileId) {
    const safeSite = normalizeChannelSite(site);
    const safeProfile = sanitizeSegment(profileId, `${safeSite}_default`);
    const key = `${safeSite}:${safeProfile}`;
    const existing = channelSessions.get(key);
    if (existing) return existing;

    const storagePath = getChannelProfileDir(app, safeSite, safeProfile);
    fs.mkdirSync(storagePath, { recursive: true });
    const ses = session.fromPath(storagePath);

    try {
      const cleanUa = normalizeUserAgent(ses.getUserAgent());
      if (cleanUa) ses.setUserAgent(cleanUa);
    } catch {}

    void ses.setProxy(buildElectronChannelProxyConfig(safeSite)).catch(() => {});

    ses.on('will-download', (_event, item, wc) => {
      const tabId = wc ? webContentsIdToTabId.get(wc.id) : channelTabId(safeSite, safeProfile);
      const rawName = sanitizeFilename(item.getFilename(), 'channel-download.bin');
      fs.mkdirSync(channelDownloadsRoot, { recursive: true });
      const parsed = path.parse(rawName);
      let dest = path.join(channelDownloadsRoot, `${Date.now()}-${rawName}`);
      let idx = 1;
      while (fs.existsSync(dest)) {
        dest = path.join(channelDownloadsRoot, `${Date.now()}-${parsed.name}-${idx++}${parsed.ext}`);
      }
      item.setSavePath(dest);
      item.once('done', (_doneEvent, state) => {
        if (state !== 'completed') {
          try { fs.rmSync(dest, { force: true }); } catch {}
          return;
        }
        channelBatcher.ingestCompletedFile({
          site: safeSite,
          profileId: safeProfile,
          tabId,
          filePath: dest,
          filename: rawName,
          mimeType: item.getMimeType() || guessMimeFromFilename(rawName),
        });
      });
    });

    channelSessions.set(key, ses);
    return ses;
  }

  /** @type {Map<string, any>} */
  const tabs = new Map();
  /** @type {Map<string, Electron.Session>} */
  const sessions = new Map();
  /** @type {Set<BrowserWindow>} */
  const oauthPopups = new Set();
  /** @type {Map<string, { tabId: string, createdAt: number, promise: Promise<any>, resolve: Function, reject: Function, timer: any, settled: boolean }>} */
  const downloadCaptures = new Map();
  /** @type {Map<number, string>} */
  const webContentsIdToTabId = new Map();

  let layoutState = {
    visible: false,
    activeTabId: '',
    bounds: DEFAULT_KEEPALIVE_BOUNDS,
  };

  function emitTabEvent(payload) {
    try {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('browser:tab-event', payload);
      }
    } catch {
      // Renderer may be unloading.
    }
  }

  function getOrCreateSession(profileKey) {
    const rawSafe = sanitizeProfileKey(profileKey);
    const safeKey = rawSafe === 'default' || rawSafe.endsWith('-default') ? 'default' : rawSafe;
    const existing = sessions.get(safeKey);
    if (existing) return existing;

    const storagePath = path.join(webBrowserRoot, safeKey);
    fs.mkdirSync(storagePath, { recursive: true });
    const ses = session.fromPath(storagePath);

    try {
      const cleanUa = normalizeUserAgent(ses.getUserAgent());
      if (cleanUa) ses.setUserAgent(cleanUa);
    } catch {
      // Ignore UA normalization error.
    }

    // Hook downloads once per persistent session.
    ses.on('will-download', (_event, item, wc) => {
      const tabId = wc ? webContentsIdToTabId.get(wc.id) : undefined;
      const armed = findPendingCaptureForTab(tabId);
      const rawName = sanitizeFilename(item.getFilename(), 'web-download.bin');

      if (armed) {
        armed.claimed = true;
        const dest = path.join(tempDownloadRoot, `${crypto.randomUUID()}-${rawName}`);
        item.setSavePath(dest);
        item.once('done', (_doneEvent, state) => {
          if (armed.settled) {
            fs.rmSync(dest, { force: true });
            return;
          }
          clearTimeout(armed.timer);
          armed.settled = true;
          downloadCaptures.delete(armed.captureId);
          if (state !== 'completed') {
            fs.rmSync(dest, { force: true });
            armed.reject(new Error(`网页文件下载未完成（状态：${state}）`));
            return;
          }
          try {
            const stat = fs.statSync(dest);
            if (stat.size > MAX_FETCH_BYTES) {
              fs.rmSync(dest, { force: true });
              armed.reject(new Error('下载文件超过大小限制'));
              return;
            }
            const buf = fs.readFileSync(dest);
            fs.rmSync(dest, { force: true });
            armed.resolve({
              ok: true,
              filename: rawName,
              mimeType: item.getMimeType() || guessMimeFromFilename(rawName),
              dataBase64: buf.toString('base64'),
              bytes: buf.byteLength,
            });
          } catch (error) {
            fs.rmSync(dest, { force: true });
            armed.reject(error);
          }
        });
        return;
      }

      // Manual user download in the embedded browser: save to BlinkFlowData/Downloads.
      fs.mkdirSync(userDownloadsRoot, { recursive: true });
      const parsed = path.parse(rawName);
      let destination = path.join(userDownloadsRoot, rawName);
      let index = 1;
      while (fs.existsSync(destination)) {
        destination = path.join(userDownloadsRoot, `${parsed.name} (${index++})${parsed.ext}`);
      }
      item.setSavePath(destination);
    });

    sessions.set(safeKey, ses);
    return ses;
  }

  function findPendingCaptureForTab(tabId) {
    let best = null;
    for (const entry of downloadCaptures.values()) {
      if (entry.settled || entry.claimed) continue;
      if (tabId && entry.tabId !== tabId) continue;
      if (!best || entry.createdAt < best.createdAt) {
        best = entry;
      }
    }
    return best;
  }

  function snapshotTab(tab) {
    const wc = tab.view.webContents;
    const destroyed = wc.isDestroyed();
    return {
      tabId: tab.tabId,
      siteId: tab.siteId || '',
      profileKey: tab.profileKey,
      url: destroyed ? tab.lastUrl : wc.getURL() || tab.lastUrl,
      title: destroyed ? tab.lastTitle : wc.getTitle() || tab.lastTitle,
      loading: destroyed ? false : wc.isLoading(),
      canGoBack: destroyed ? false : wc.navigationHistory.canGoBack(),
      canGoForward: destroyed ? false : wc.navigationHistory.canGoForward(),
      zoomFactor: destroyed ? 1 : wc.getZoomFactor(),
      activeTasks: tab.activeTasks,
      visible: layoutState.visible && isOwnerVisible() && layoutState.activeTabId === tab.tabId,
    };
  }

  const isOwnerVisible = () => !win.isDestroyed() && win.isVisible() && !win.isMinimized();
  const ownerEvents = ['minimize', 'restore', 'show', 'hide'];
  for (const event of ownerEvents) win.on(event, applyLayout);

  function applyLayout() {
    if (win.isDestroyed()) return;
    const validBounds = sanitizeBounds(layoutState.bounds) || DEFAULT_KEEPALIVE_BOUNDS;
    const keepAliveBounds = {
      x: validBounds.x,
      y: validBounds.y,
      width: Math.max(validBounds.width, DEFAULT_KEEPALIVE_BOUNDS.width),
      height: Math.max(validBounds.height, DEFAULT_KEEPALIVE_BOUNDS.height),
    };

    const show = layoutState.visible && isOwnerVisible();
    for (const tab of tabs.values()) {
      if (tab.view.webContents.isDestroyed()) continue;
      const shouldShow = show && layoutState.activeTabId === tab.tabId;
      const parked = !shouldShow && tab.activeTasks > 0;
      try {
        if (shouldShow) {
          tab.view.setBounds(validBounds);
          tab.view.setVisible(true);
        } else if (parked) {
          tab.view.setBounds({ x: -1281, y: 0, width: 1280, height: 800 });
          tab.view.setVisible(true);
        } else {
          // Hide without destroying: retain a valid non-zero viewport so SPAs keep running cleanly.
          tab.view.setVisible(false);
          tab.view.setBounds(keepAliveBounds);
        }
      } catch {
        // Ignore transient view layout errors.
      }
    }
  }

  function openOAuthPopup(parentSession, url) {
    const safeUrl = assertAllowedPublicHttpsUrl(url);
    const popup = new BrowserWindow({
      parent: win.isDestroyed() ? undefined : win,
      width: 540,
      height: 720,
      autoHideMenuBar: true,
      title: '账号登录授权',
      webPreferences: {
        session: parentSession,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        spellcheck: false,
      },
    });
    const cleanUa = normalizeUserAgent(popup.webContents.getUserAgent());
    if (cleanUa) popup.webContents.setUserAgent(cleanUa);

    popup.webContents.on('will-navigate', (event, targetUrl) => {
      try {
        assertAllowedPublicHttpsUrl(targetUrl);
      } catch {
        event.preventDefault();
      }
    });
    popup.webContents.setWindowOpenHandler(({ url: nestedUrl }) => {
      try {
        const cleanNested = assertAllowedPublicHttpsUrl(nestedUrl);
        popup.loadURL(cleanNested).catch(() => {});
      } catch {
        // Blocked non-HTTPS or local URL.
      }
      return { action: 'deny' };
    });

    oauthPopups.add(popup);
    popup.on('closed', () => oauthPopups.delete(popup));
    popup.loadURL(safeUrl).catch(() => {});
    return popup;
  }

  function createOrReuseTab({ tabId, url, profileKey, siteId, activate, bounds }) {
    const cleanTabId = String(tabId || '').trim();
    if (!cleanTabId) throw new Error('缺少标签页 ID');
    const safeUrl = url ? assertAllowedPublicHttpsUrl(url) : '';
    const safeProfile = sanitizeProfileKey(profileKey || (siteId ? `${siteId}-default` : 'default'));

    let tab = tabs.get(cleanTabId);
    if (!tab || tab.view.webContents.isDestroyed()) {
      const ses = getOrCreateSession(safeProfile);
      const view = new WebContentsView({
        webPreferences: {
          session: ses,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          spellcheck: false,
          backgroundThrottling: false,
        },
      });
      const wc = view.webContents;
      const cleanUa = normalizeUserAgent(wc.getUserAgent());
      if (cleanUa) wc.setUserAgent(cleanUa);

      tab = {
        tabId: cleanTabId,
        siteId: String(siteId || ''),
        profileKey: safeProfile,
        view,
        session: ses,
        lastUrl: safeUrl,
        lastTitle: String(siteId || '新标签页'),
        activeTasks: 0,
        debuggerAttached: false,
      };
      tabs.set(cleanTabId, tab);
      webContentsIdToTabId.set(wc.id, cleanTabId);

      // Security: allow only public HTTPS navigations.
      wc.on('will-navigate', (event, targetUrl) => {
        try {
          assertAllowedPublicHttpsUrl(targetUrl);
        } catch {
          event.preventDefault();
        }
      });

      // Allow OAuth popups (keeping window.opener intact with same session), redirect regular links into current tab.
      wc.setWindowOpenHandler(({ url: targetUrl }) => {
        try {
          const cleanTarget = assertAllowedPublicHttpsUrl(targetUrl);
          if (isOAuthHost(cleanTarget)) {
            return {
              action: 'allow',
              overrideBrowserWindowOptions: {
                parent: win.isDestroyed() ? undefined : win,
                width: 540,
                height: 720,
                autoHideMenuBar: true,
                title: '账号登录授权',
                webPreferences: {
                  session: ses,
                  nodeIntegration: false,
                  contextIsolation: true,
                  sandbox: true,
                  spellcheck: false,
                },
              },
            };
          }
          wc.loadURL(cleanTarget).catch(() => {});
        } catch {
          // Block unsafe targets.
        }
        return { action: 'deny' };
      });

      wc.on('did-create-window', (childWindow) => {
        try {
          const ua = normalizeUserAgent(childWindow.webContents.getUserAgent());
          if (ua) childWindow.webContents.setUserAgent(ua);
          childWindow.webContents.on('will-navigate', (event, targetUrl) => {
            try { assertAllowedPublicHttpsUrl(targetUrl); } catch { event.preventDefault(); }
          });
          childWindow.webContents.setWindowOpenHandler(({ url: nestedUrl }) => {
            try {
              const cleanNested = assertAllowedPublicHttpsUrl(nestedUrl);
              childWindow.loadURL(cleanNested).catch(() => {});
            } catch {
              // Blocked non-HTTPS or local URL.
            }
            return { action: 'deny' };
          });
          oauthPopups.add(childWindow);
          childWindow.on('closed', () => oauthPopups.delete(childWindow));
        } catch {
          // Ignore popup cleanup failure.
        }
      });

      wc.on('did-start-loading', () => {
        emitTabEvent({ tabId: cleanTabId, type: 'loading', loading: true, snapshot: snapshotTab(tab) });
      });
      wc.on('did-stop-loading', () => {
        tab.lastUrl = wc.getURL() || tab.lastUrl;
        tab.lastTitle = wc.getTitle() || tab.lastTitle;
        emitTabEvent({ tabId: cleanTabId, type: 'loading', loading: false, snapshot: snapshotTab(tab) });
      });
      wc.on('did-finish-load', () => {
        tab.lastUrl = wc.getURL() || tab.lastUrl;
        tab.lastTitle = wc.getTitle() || tab.lastTitle;
        emitTabEvent({ tabId: cleanTabId, type: 'loaded', snapshot: snapshotTab(tab) });
      });
      wc.on('did-navigate', (_e, navUrl) => {
        tab.lastUrl = navUrl;
        emitTabEvent({ tabId: cleanTabId, type: 'navigated', url: navUrl, snapshot: snapshotTab(tab) });
      });
      wc.on('did-navigate-in-page', (_e, navUrl) => {
        tab.lastUrl = navUrl;
        emitTabEvent({ tabId: cleanTabId, type: 'navigated', url: navUrl, snapshot: snapshotTab(tab) });
      });
      wc.on('page-title-updated', (_e, title) => {
        tab.lastTitle = title;
        emitTabEvent({ tabId: cleanTabId, type: 'title', title, snapshot: snapshotTab(tab) });
      });
      wc.on('render-process-gone', (_e, details) => {
        emitTabEvent({ tabId: cleanTabId, type: 'crashed', reason: details?.reason || 'crashed' });
      });
      wc.debugger.on('detach', () => {
        tab.debuggerAttached = false;
      });

      win.contentView.addChildView(view);
      view.setVisible(false);
      view.setBounds(DEFAULT_KEEPALIVE_BOUNDS);
      if (safeUrl) {
        wc.loadURL(safeUrl).catch((error) => {
          logError?.('web-browser:loadURL', error);
        });
      }
    } else if (safeUrl && !tab.view.webContents.getURL()) {
      tab.view.webContents.loadURL(safeUrl).catch(() => {});
    }

    if (bounds) {
      const parsed = sanitizeBounds(bounds);
      if (parsed) layoutState.bounds = parsed;
    }
    if (activate) {
      layoutState.activeTabId = cleanTabId;
      layoutState.visible = true;
    }
    applyLayout();
    return snapshotTab(tab);
  }

  function closeTab(tabId) {
    const tab = tabs.get(tabId);
    if (!tab) return false;
    tabs.delete(tabId);
    if (layoutState.activeTabId === tabId) {
      layoutState.activeTabId = '';
    }
    try {
      const wc = tab.view.webContents;
      webContentsIdToTabId.delete(wc.id);
      if (!wc.isDestroyed()) {
        if (wc.debugger.isAttached()) {
          try { wc.debugger.detach(); } catch {}
        }
        try { win.contentView.removeChildView(tab.view); } catch {}
        wc.close({ waitForBeforeUnload: false });
      }
    } catch (error) {
      logError?.('web-browser:closeTab', error);
    }
    // Reject any armed download captures for this tab.
    for (const [captureId, entry] of downloadCaptures.entries()) {
      if (entry.tabId === tabId && !entry.settled) {
        clearTimeout(entry.timer);
        entry.settled = true;
        downloadCaptures.delete(captureId);
        entry.reject(new Error('标签页已关闭，下载取消'));
      }
    }
    applyLayout();
    return true;
  }

  async function ensureDebugger(tab) {
    const wc = tab.view.webContents;
    if (wc.isDestroyed()) throw new Error('目标浏览器标签页已关闭');
    if (!wc.debugger.isAttached()) {
      wc.debugger.attach('1.3');
      tab.debuggerAttached = true;
    }
    return wc.debugger;
  }

  const KEY_SPECS = {
    Enter: { key: 'Enter', code: 'Enter', vk: 13, charText: '\r' },
    Escape: { key: 'Escape', code: 'Escape', vk: 27 },
    Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
    Tab: { key: 'Tab', code: 'Tab', vk: 9 },
    Delete: { key: 'Delete', code: 'Delete', vk: 46 },
    ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
    ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
    ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
    ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
    a: { key: 'a', code: 'KeyA', vk: 65, charText: 'a' },
    A: { key: 'a', code: 'KeyA', vk: 65, charText: 'a' },
  };

  async function dispatchKey(dbg, rawKey, modifiers = 0) {
    const spec = KEY_SPECS[rawKey] || { key: String(rawKey || 'Enter'), code: String(rawKey || 'Enter'), vk: rawKey === 'Enter' ? 13 : 0, charText: rawKey === 'Enter' ? '\r' : undefined };
    const down = {
      type: 'rawKeyDown',
      key: spec.key,
      code: spec.code,
      modifiers,
      windowsVirtualKeyCode: spec.vk,
      nativeVirtualKeyCode: spec.vk,
    };
    if (spec.key === 'a' && (modifiers & 2) !== 0) {
      down.commands = ['selectAll'];
    }
    await dbg.sendCommand('Input.dispatchKeyEvent', down);
    if (spec.charText && modifiers === 0) {
      await dbg.sendCommand('Input.dispatchKeyEvent', {
        type: 'char',
        text: spec.charText,
        unmodifiedText: spec.charText,
        key: spec.key,
        code: spec.code,
        windowsVirtualKeyCode: spec.vk,
      });
    }
    await dbg.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: spec.key,
      code: spec.code,
      modifiers,
      windowsVirtualKeyCode: spec.vk,
      nativeVirtualKeyCode: spec.vk,
    });
  }

  function validateUploadPaths(rawFiles) {
    const files = Array.isArray(rawFiles) ? rawFiles.map(String).filter(Boolean) : [];
    if (!files.length) throw new Error('缺少待上传的文件路径');
    const resolvedUploadRoot = path.resolve(tempUploadRoot);
    for (const file of files) {
      const resolved = path.resolve(file);
      if (!resolved.startsWith(resolvedUploadRoot + path.sep) || !fs.existsSync(resolved)) {
        throw new Error('仅允许上传画布生成的临时参考文件');
      }
    }
    return files;
  }

  async function runCdpInput(tab, payload) {
    const dbg = await ensureDebugger(tab);
    const action = String(payload?.action || '');
    if (action === 'move') {
      const x = Math.round(Number(payload.x));
      const y = Math.round(Number(payload.y));
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('无效的悬停坐标');
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers: 0, pointerType: 'mouse' });
      return { ok: true };
    }
    if (action === 'click') {
      const x = Math.round(Number(payload.x));
      const y = Math.round(Number(payload.y));
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('无效的点击坐标');
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers: 0, pointerType: 'mouse' });
      await new Promise((r) => setTimeout(r, 40));
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, modifiers: 0, pointerType: 'mouse', button: 'left', buttons: 1, clickCount: 1 });
      await new Promise((r) => setTimeout(r, 55));
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, modifiers: 0, pointerType: 'mouse', button: 'left', buttons: 0, clickCount: 1 });
      return { ok: true };
    }
    if (action === 'type') {
      const text = String(payload.text || '');
      await dbg.sendCommand('Input.insertText', { text });
      return { ok: true };
    }
    if (action === 'key') {
      await dispatchKey(dbg, String(payload.key || 'Enter'), Number(payload.modifiers || 0));
      return { ok: true };
    }
    if (action === 'clear') {
      await dispatchKey(dbg, 'a', 2);
      await new Promise((r) => setTimeout(r, 30));
      await dispatchKey(dbg, 'Backspace', 0);
      return { ok: true };
    }
    if (action === 'set-files') {
      const files = validateUploadPaths(payload.files);
      const selector = String(payload.selector || 'input[type="file"]');
      const targetExpr = typeof payload.targetExpr === 'string' && payload.targetExpr.trim() ? payload.targetExpr.trim() : '';
      await dbg.sendCommand('DOM.enable');
      const expr = targetExpr || `(() => {
        const list = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
        if (!list.length) return null;
        const preferred = list.find((el) => /image|video|\*/i.test(el.getAttribute('accept') || '')) || list[list.length - 1];
        return preferred;
      })()`;
      const evalRes = await dbg.sendCommand('Runtime.evaluate', { expression: expr, returnByValue: false });
      const objectId = evalRes?.result?.objectId;
      if (!objectId) throw new Error(`未找到文件上传控件（${selector}）`);
      try {
        await dbg.sendCommand('DOM.setFileInputFiles', { files, objectId });
        // Dispatch change/input events in case the site relies on synthetic listeners.
        await dbg.sendCommand('Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: `function() {
            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.dispatchEvent(new Event('change', { bubbles: true }));
          }`,
        });
      } finally {
        await dbg.sendCommand('Runtime.releaseObject', { objectId }).catch(() => {});
      }
      return { ok: true, count: files.length };
    }
    if (action === 'choose-files') {
      const x = Math.round(Number(payload.x));
      const y = Math.round(Number(payload.y));
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('无效的点击坐标');
      const files = validateUploadPaths(payload.files);
      let resolveChooser;
      const chooserPromise = new Promise((resolve) => { resolveChooser = resolve; });
      const onMessage = (_event, method, params) => {
        if (method === 'Page.fileChooserOpened') resolveChooser?.(params?.backendNodeId || 0);
      };
      dbg.on('message', onMessage);
      try {
        await dbg.sendCommand('Page.enable');
        await dbg.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
        await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers: 0, pointerType: 'mouse' });
        await new Promise((r) => setTimeout(r, 30));
        await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, modifiers: 0, pointerType: 'mouse', button: 'left', buttons: 1, clickCount: 1 });
        await new Promise((r) => setTimeout(r, 45));
        await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, modifiers: 0, pointerType: 'mouse', button: 'left', buttons: 0, clickCount: 1 });
        const backendNodeId = await Promise.race([
          chooserPromise,
          new Promise((_, reject) => setTimeout(() => reject(new Error('上传按钮未打开文件选择器')), 4000)),
        ]);
        if (!backendNodeId) throw new Error('上传入口未返回文件输入框');
        await dbg.sendCommand('DOM.setFileInputFiles', { files, backendNodeId });
        return { ok: true, count: files.length };
      } finally {
        dbg.removeListener('message', onMessage);
        await dbg.sendCommand('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
      }
    }
    if (action === 'drop-files') {
      const x = Math.round(Number(payload.x));
      const y = Math.round(Number(payload.y));
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('无效的拖拽坐标');
      const files = validateUploadPaths(payload.files);
      const dragData = { items: [], files, dragOperationsMask: 1 };
      for (const type of ['dragEnter', 'dragOver', 'drop']) {
        await dbg.sendCommand('Input.dispatchDragEvent', { type, x, y, data: dragData });
      }
      return { ok: true, count: files.length };
    }
    throw new Error(`不支持的 CDP 输入动作：${action}`);
  }

  // Register IPC handlers (all gated by trusted(event)).
  ipcMain.handle('browser:open-tab', (event, payload) => {
    trusted(event);
    return createOrReuseTab(payload || {});
  });

  ipcMain.handle('browser:close-tab', (event, payload) => {
    trusted(event);
    return closeTab(String(payload?.tabId || ''));
  });

  ipcMain.handle('browser:list-tabs', (event) => {
    trusted(event);
    return Array.from(tabs.values()).map(snapshotTab);
  });

  ipcMain.handle('browser:set-layout', (event, payload) => {
    trusted(event);
    if (typeof payload?.visible === 'boolean') layoutState.visible = payload.visible;
    if (typeof payload?.activeTabId === 'string') layoutState.activeTabId = payload.activeTabId;
    if (payload?.bounds) {
      const parsed = sanitizeBounds(payload.bounds);
      if (parsed) layoutState.bounds = parsed;
    }
    applyLayout();
    return { ok: true };
  });

  ipcMain.handle('browser:navigate', async (event, payload) => {
    trusted(event);
    const tab = tabs.get(String(payload?.tabId || ''));
    if (!tab || tab.view.webContents.isDestroyed()) throw new Error('标签页不存在');
    const safeUrl = assertAllowedPublicHttpsUrl(payload?.url);
    await tab.view.webContents.loadURL(safeUrl);
    return snapshotTab(tab);
  });

  ipcMain.handle('browser:control', (event, payload) => {
    trusted(event);
    const tab = tabs.get(String(payload?.tabId || ''));
    if (!tab || tab.view.webContents.isDestroyed()) throw new Error('标签页不存在');
    const wc = tab.view.webContents;
    const action = String(payload?.action || '');
    if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    else if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    else if (action === 'reload') wc.reload();
    else if (action === 'reload-hard') wc.reloadIgnoringCache();
    else if (action === 'stop') wc.stop();
    else if (action === 'focus' && isOwnerVisible() && layoutState.visible && layoutState.activeTabId === tab.tabId) wc.focus();
    else if (action === 'zoom') {
      const factor = Math.max(0.5, Math.min(2.0, Number(payload?.zoomFactor) || 1));
      wc.setZoomFactor(factor);
    } else if (action === 'oauth-popup' && payload?.url) {
      openOAuthPopup(tab.session, payload.url);
    }
    return snapshotTab(tab);
  });

  ipcMain.handle('browser:set-task-active', (event, payload) => {
    trusted(event);
    const tab = tabs.get(String(payload?.tabId || ''));
    if (!tab || tab.view.webContents.isDestroyed()) return { ok: false };
    const active = Boolean(payload?.active);
    tab.activeTasks = Math.max(0, tab.activeTasks + (active ? 1 : -1));
    applyLayout();
    return { ok: true, activeTasks: tab.activeTasks };
  });

  ipcMain.handle('browser:eval', async (event, payload) => {
    trusted(event);
    const tab = tabs.get(String(payload?.tabId || ''));
    if (!tab || tab.view.webContents.isDestroyed()) throw new Error('标签页不存在或已关闭');
    const script = String(payload?.script || '');
    if (!script) return null;
    return await tab.view.webContents.executeJavaScript(script, true);
  });

  ipcMain.handle('browser:cdp-input', async (event, payload) => {
    trusted(event);
    const tab = tabs.get(String(payload?.tabId || ''));
    if (!tab || tab.view.webContents.isDestroyed()) throw new Error('标签页不存在或已关闭');
    return await runCdpInput(tab, payload);
  });

  ipcMain.handle('browser:write-temp-files', async (event, payload) => {
    trusted(event);
    const files = Array.isArray(payload?.files) ? payload.files : [];
    if (!files.length) throw new Error('没有可写入的参考文件');
    const dir = path.join(tempUploadRoot, crypto.randomUUID());
    fs.mkdirSync(dir, { recursive: true });
    const paths = [];
    for (let i = 0; i < files.length; i++) {
      const item = files[i];
      if (!item || typeof item.base64 !== 'string') throw new Error('无效的文件数据');
      const buf = Buffer.from(item.base64, 'base64');
      if (buf.byteLength > MAX_UPLOAD_FILE_BYTES) throw new Error('单个参考图超过 40MB 限制');
      const safeName = sanitizeFilename(item.name || `ref-${i + 1}.png`, `ref-${i + 1}.png`);
      const target = path.join(dir, `${i + 1}-${safeName}`);
      await fs.promises.writeFile(target, buf);
      paths.push(target);
    }
    return { dir, paths };
  });

  ipcMain.handle('browser:cleanup-temp-files', async (event, payload) => {
    trusted(event);
    const dir = String(payload?.dir || '');
    if (!dir) return { ok: true };
    const resolvedRoot = path.resolve(tempUploadRoot);
    const resolvedDir = path.resolve(dir);
    if (!resolvedDir.startsWith(resolvedRoot + path.sep)) return { ok: false };
    fs.rmSync(resolvedDir, { recursive: true, force: true });
    return { ok: true };
  });

  ipcMain.handle('browser:arm-download', (event, payload) => {
    trusted(event);
    const tabId = String(payload?.tabId || '');
    const timeoutMs = Math.max(5000, Math.min(180000, Number(payload?.timeoutMs) || 45000));
    const captureId = crypto.randomUUID();
    let resolveFn;
    let rejectFn;
    const promise = new Promise((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    // Prevent unhandled rejection if caller never awaits or aborts.
    promise.catch(() => {});
    const entry = {
      captureId,
      tabId,
      createdAt: Date.now(),
      promise,
      resolve: resolveFn,
      reject: rejectFn,
      claimed: false,
      settled: false,
      timer: setTimeout(() => {
        if (entry.settled) return;
        entry.settled = true;
        downloadCaptures.delete(captureId);
        rejectFn(new Error('等待网页文件下载超时'));
      }, timeoutMs),
    };
    downloadCaptures.set(captureId, entry);
    return { captureId };
  });

  ipcMain.handle('browser:wait-download', async (event, payload) => {
    trusted(event);
    const captureId = String(payload?.captureId || '');
    const entry = downloadCaptures.get(captureId);
    if (!entry) throw new Error('下载接管任务不存在或已过期');
    return await entry.promise;
  });

  ipcMain.handle('browser:cancel-download', (event, payload) => {
    trusted(event);
    const captureId = String(payload?.captureId || '');
    const entry = downloadCaptures.get(captureId);
    if (entry && !entry.settled) {
      clearTimeout(entry.timer);
      entry.settled = true;
      downloadCaptures.delete(captureId);
      entry.reject(new Error('下载已取消'));
    }
    return { ok: true };
  });

  ipcMain.handle('browser:session-fetch', async (event, payload) => {
    trusted(event);
    const safeUrl = assertAllowedPublicHttpsUrl(payload?.url);
    const safeProfile = sanitizeProfileKey(payload?.profileKey || 'default');
    const ses = getOrCreateSession(safeProfile);
    const timeoutMs = Math.max(5000, Math.min(180000, Number(payload?.timeoutMs) || 60000));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = {};
      if (payload?.headers && typeof payload.headers === 'object') {
        for (const [k, v] of Object.entries(payload.headers)) {
          if (typeof v === 'string' && /^(?:accept|referer|origin)$/i.test(k)) {
            headers[k] = v;
          }
        }
      }
      const response = await ses.fetch(safeUrl, {
        method: 'GET',
        redirect: 'follow',
        headers,
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`拉取网页生成资源失败（HTTP ${response.status}）`);
      }
      const contentLength = Number(response.headers.get('content-length') || 0);
      if (contentLength > MAX_FETCH_BYTES) {
        throw new Error('生成资源体积超过 260MB 限制');
      }
      const arrayBuffer = await response.arrayBuffer();
      if (arrayBuffer.byteLength > MAX_FETCH_BYTES) {
        throw new Error('生成资源体积超过 260MB 限制');
      }
      const buf = Buffer.from(arrayBuffer);
      const mimeType = (response.headers.get('content-type') || '').split(';')[0].trim() || guessMimeFromFilename(new URL(safeUrl).pathname);
      return {
        ok: true,
        status: response.status,
        mimeType,
        dataBase64: buf.toString('base64'),
        bytes: buf.byteLength,
      };
    } finally {
      clearTimeout(timer);
    }
  });

  ipcMain.handle('browser:check-cookies', async (event, payload) => {
    trusted(event);
    const safeProfile = sanitizeProfileKey(payload?.profileKey || 'default');
    const domains = Array.isArray(payload?.domains) ? payload.domains.map(String).filter(Boolean) : [];
    const authCookieNames = Array.isArray(payload?.authCookieNames) ? payload.authCookieNames.map((n) => String(n).toLowerCase()) : [];
    const ses = getOrCreateSession(safeProfile);
    let cookieCount = 0;
    let hasAuthCookie = false;
    for (const domain of domains) {
      try {
        const list = await ses.cookies.get({ domain });
        cookieCount += list.length;
        if (
          authCookieNames.length &&
          list.some((cookie) => authCookieNames.some((pattern) => cookie.name.toLowerCase().includes(pattern)) && Boolean(cookie.value))
        ) {
          hasAuthCookie = true;
        }
      } catch {
        // Ignore single-domain query error.
      }
    }
    return { cookieCount, hasAuthCookie };
  });

  // ======================== Channel Canvas Electron Fallback Bridge ========================
  ipcMain.handle('channel:engine-info', async (event) => {
    trusted(event);
    return {
      engine: 'electron',
      profilesRoot: channelProfilesRoot,
      overridePath: getChannelModelsOverridePath(app),
    };
  });

  ipcMain.handle('channel:open-site', async (event, payload) => {
    trusted(event);
    const site = normalizeChannelSite(payload?.site);
    const profileId = sanitizeSegment(payload?.profileId, `${site}_default`);
    const tabId = channelTabId(site, profileId);
    const safeUrl = payload?.url ? assertAllowedPublicHttpsUrl(payload.url) : CHANNEL_SITE_URLS[site];
    const proxyPolicy = getChannelSiteProxyPolicy(site);

    let tab = tabs.get(tabId);
    if (!tab || tab.view.webContents.isDestroyed()) {
      const ses = getOrCreateChannelSession(site, profileId);
      const view = new WebContentsView({
        webPreferences: {
          session: ses,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          spellcheck: false,
          backgroundThrottling: false,
        },
      });
      const wc = view.webContents;
      const cleanUa = normalizeUserAgent(wc.getUserAgent());
      if (cleanUa) wc.setUserAgent(cleanUa);

      wc.on('dom-ready', () => {
        void wc
          .executeJavaScript(
            `try { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); } catch {} ${INSTALL_READONLY_DROPDOWN_OBSERVER_JS}`,
          )
          .catch(() => {});
      });

      tab = {
        tabId,
        siteId: site,
        profileKey: `${site}_${profileId}`,
        view,
        session: ses,
        lastUrl: safeUrl,
        lastTitle: site,
        activeTasks: 0,
        debuggerAttached: false,
      };
      tabs.set(tabId, tab);
      webContentsIdToTabId.set(wc.id, tabId);
      void wc.loadURL(safeUrl).catch(() => {});
    }

    if (payload?.bounds) {
      const parsed = sanitizeBounds(payload.bounds);
      if (parsed) layoutState.bounds = parsed;
    }
    const visible = payload?.visible !== false;
    layoutState.activeTabId = tabId;
    layoutState.visible = visible;
    applyLayout();
    return { ok: true, tabId, engine: 'electron', proxyPolicy };
  });

  ipcMain.handle('channel:set-layout', async (event, payload) => {
    trusted(event);
    if (typeof payload?.visible === 'boolean') layoutState.visible = payload.visible;
    if (payload?.site && payload?.profileId) {
      layoutState.activeTabId = channelTabId(payload.site, payload.profileId);
    }
    if (payload?.bounds) {
      const parsed = sanitizeBounds(payload.bounds);
      if (parsed) layoutState.bounds = parsed;
    }
    applyLayout();
    return { ok: true };
  });

  ipcMain.handle('channel:navigate', async (event, payload) => {
    trusted(event);
    const tab = tabs.get(channelTabId(payload?.site, payload?.profileId));
    if (!tab || tab.view.webContents.isDestroyed()) return { ok: false };
    const safeUrl = assertAllowedPublicHttpsUrl(payload?.url);
    await tab.view.webContents.loadURL(safeUrl);
    return { ok: true };
  });

  ipcMain.handle('channel:reload', async (event, payload) => {
    trusted(event);
    const tab = tabs.get(channelTabId(payload?.site, payload?.profileId));
    if (!tab || tab.view.webContents.isDestroyed()) return { ok: false };
    tab.view.webContents.reload();
    return { ok: true };
  });

  ipcMain.handle('channel:check-health', async (event, payload) => {
    trusted(event);
    const site = normalizeChannelSite(payload?.site);
    const profileId = sanitizeSegment(payload?.profileId, `${site}_default`);
    const ses = getOrCreateChannelSession(site, profileId);
    const domains = CHANNEL_SITE_DOMAINS[site] || [];
    const hints = CHANNEL_AUTH_COOKIE_HINTS[site] || [];
    let hasAuthCookie = false;
    for (const domain of domains) {
      try {
        const list = await ses.cookies.get({ domain });
        if (list.some((c) => hints.some((h) => c.name.toLowerCase().includes(h)) && Boolean(c.value))) {
          hasAuthCookie = true;
          break;
        }
      } catch {}
    }
    const result = { site, profileId, health: hasAuthCookie ? 'logged_in' : 'login_required' };
    emitChannelEvent('channel:health-changed', result);
    return result;
  });

  ipcMain.handle('channel:capture-dropdowns', async (event, payload) => {
    trusted(event);
    const site = normalizeChannelSite(payload?.site);
    const profileId = sanitizeSegment(payload?.profileId, `${site}_default`);
    const tab = tabs.get(channelTabId(site, profileId));
    if (!tab || tab.view.webContents.isDestroyed()) return { site, labels: [] };
    try {
      const res = await tab.view.webContents.executeJavaScript(CAPTURE_VISIBLE_DROPDOWN_OPTIONS_JS);
      const labels = Array.isArray(res?.labels) ? res.labels : [];
      if (labels.length) emitChannelEvent('channel:dropdown-detected', { site, profileId, labels });
      return { site, labels };
    } catch {
      return { site, labels: [] };
    }
  });

  ipcMain.handle('channel:capture-latest-images', async (event, payload) => {
    trusted(event);
    const site = normalizeChannelSite(payload?.site);
    const profileId = sanitizeSegment(payload?.profileId, `${site}_default`);
    const tab = tabs.get(channelTabId(site, profileId));
    if (!tab || tab.view.webContents.isDestroyed()) return { ok: false, items: [] };
    const maxCount = Number(payload?.maxCount) || 4;
    const res = await tab.view.webContents.executeJavaScript(buildCaptureLatestBatchImagesScript(maxCount));
    return { ok: Boolean(res?.ok), items: Array.isArray(res?.items) ? res.items : [] };
  });

  ipcMain.handle('channel:fill-prompt', async (event, payload) => {
    trusted(event);
    const site = normalizeChannelSite(payload?.site);
    const profileId = sanitizeSegment(payload?.profileId, `${site}_default`);
    const tab = tabs.get(channelTabId(site, profileId));
    if (!tab || tab.view.webContents.isDestroyed()) {
      return { ok: false, filled: false, submitted: false, reason: 'webview_not_ready' };
    }
    const prompt = String(payload?.prompt || '');
    const autoSubmit = payload?.autoSubmit !== false;
    try {
      const res = await tab.view.webContents.executeJavaScript(buildFillPromptScript(prompt, autoSubmit));
      return {
        ok: Boolean(res?.ok),
        filled: Boolean(res?.filled),
        submitted: Boolean(res?.submitted),
        ...(res?.reason ? { reason: String(res.reason) } : {}),
      };
    } catch (err) {
      return { ok: false, filled: false, submitted: false, reason: String(err?.message || err) };
    }
  });

  ipcMain.handle('channel:upload-images', async (event, payload) => {
    trusted(event);
    const site = normalizeChannelSite(payload?.site);
    const profileId = sanitizeSegment(payload?.profileId, `${site}_default`);
    const tab = tabs.get(channelTabId(site, profileId));
    const cleanImages = sanitizeUploadImages(payload?.images);
    if (!cleanImages.length) {
      return { ok: false, uploaded: false, count: 0, reason: 'empty_images' };
    }
    if (!tab || tab.view.webContents.isDestroyed()) {
      const copied = writeImageToSystemClipboard({ clipboard, nativeImage }, cleanImages);
      return {
        ok: false,
        uploaded: false,
        method: 'clipboard_fallback',
        count: cleanImages.length,
        copiedToClipboard: copied,
        reason: 'webview_not_ready',
      };
    }
    try {
      const res = await tab.view.webContents.executeJavaScript(buildUploadImagesScript(cleanImages));
      if (res && res.uploaded) {
        return {
          ok: true,
          uploaded: true,
          method: res.method,
          count: Number(res.count) || cleanImages.length,
        };
      }
      const copied = writeImageToSystemClipboard({ clipboard, nativeImage }, cleanImages);
      return {
        ok: false,
        uploaded: false,
        method: 'clipboard_fallback',
        count: cleanImages.length,
        copiedToClipboard: copied,
        reason: String(res?.reason || 'no_upload_target'),
      };
    } catch (err) {
      const copied = writeImageToSystemClipboard({ clipboard, nativeImage }, cleanImages);
      return {
        ok: false,
        uploaded: false,
        method: 'clipboard_fallback',
        count: cleanImages.length,
        copiedToClipboard: copied,
        reason: String(err?.message || err),
      };
    }
  });

  ipcMain.handle('channel:read-model-overrides', async (event) => {
    trusted(event);
    return readChannelModelOverrides(app);
  });

  ipcMain.handle('channel:write-model-overrides', async (event, data) => {
    trusted(event);
    return writeChannelModelOverrides(app, data);
  });

  async function flushProfiles() {
    channelBatcher.flushAll();
    const allSessions = new Set([...sessions.values(), ...channelSessions.values()]);
    for (const ses of allSessions) {
      try { await ses.cookies.flushStore(); } catch {}
      try { ses.flushStorageData(); } catch {}
    }
    return { ok: true };
  }

  ipcMain.handle('channel:flush-profiles', async (event) => {
    trusted(event);
    return await flushProfiles();
  });

  function hideAll() {
    layoutState.visible = false;
    applyLayout();
  }

  function destroyAll() {
    channelBatcher.flushAll();
    for (const event of ownerEvents) win.removeListener(event, applyLayout);
    for (const [captureId, entry] of downloadCaptures.entries()) {
      clearTimeout(entry.timer);
      entry.settled = true;
      downloadCaptures.delete(captureId);
      entry.reject(new Error('应用正在退出'));
    }
    for (const popup of Array.from(oauthPopups)) {
      try { if (!popup.isDestroyed()) popup.destroy(); } catch {}
    }
    oauthPopups.clear();
    for (const tabId of Array.from(tabs.keys())) {
      closeTab(tabId);
    }
    try { fs.rmSync(tempUploadRoot, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(tempDownloadRoot, { recursive: true, force: true }); } catch {}
  }

  return { hideAll, destroyAll, flushProfiles, engine: 'electron' };
}

module.exports = {
  createWebBrowserManager,
  assertAllowedPublicHttpsUrl,
  isPrivateOrLocalHost,
  sanitizeProfileKey,
  normalizeUserAgent,
};
