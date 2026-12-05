const { app, ipcMain, screen, powerSaveBlocker } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_FETCH_BYTES = 260 * 1024 * 1024;
const MAX_UPLOAD_FILE_BYTES = 40 * 1024 * 1024;

function resolveWebView2HostExe() {
  if (process.platform !== 'win32') return null;
  const candidates = [];
  if (app && app.isPackaged && process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'webview2-host', 'BlinkFlowWebView2.exe'));
  }
  candidates.push(path.join(__dirname, 'webview2-host', 'bin', 'BlinkFlowWebView2.exe'));
  for (const candidate of candidates) {
    const dir = path.dirname(candidate);
    const pending = path.join(dir, 'BlinkFlowWebView2.new.exe');
    if (fs.existsSync(pending)) {
      try {
        fs.renameSync(pending, candidate);
      } catch {}
    }
    if (fs.existsSync(candidate)) {
      const loader = path.join(dir, 'WebView2Loader.dll');
      if (fs.existsSync(loader)) return candidate;
    }
  }
  return null;
}

function createWebView2BrowserManager({
  win,
  dataDirectory,
  trusted,
  logError,
  assertAllowedPublicHttpsUrl,
  sanitizeProfileKey,
  sanitizeFilename,
  sanitizeBounds,
  guessMimeFromFilename,
}) {
  const exePath = resolveWebView2HostExe();
  if (!exePath) return null;

  const webBrowserRoot = path.join(dataDirectory, 'WebBrowser');
  const tempUploadRoot = path.join(dataDirectory, 'Temp', 'web-uploads');
  const tempDownloadRoot = path.join(dataDirectory, 'Temp', 'web-downloads');
  const userDownloadsRoot = path.join(dataDirectory, 'Downloads');

  fs.mkdirSync(webBrowserRoot, { recursive: true });
  fs.mkdirSync(tempUploadRoot, { recursive: true });
  fs.mkdirSync(tempDownloadRoot, { recursive: true });
  fs.mkdirSync(userDownloadsRoot, { recursive: true });

  let child = null;
  let readyPromise = null;
  let stdoutBuffer = '';
  let rpcSeq = 0;
  const pendingRpc = new Map();
  const downloadCaptures = new Map();
  let lastDipBounds = { x: 0, y: 0, width: 1280, height: 800 };
  let lastValidPhysicalBounds = { ...lastDipBounds };
  const layoutState = { visible: false, activeTabId: '' };
  const isOwnerMinimized = () => !win.isDestroyed() && win.isMinimized();
  const isOwnerVisible = () => !win.isDestroyed() && win.isVisible() && !isOwnerMinimized();
  const activeTasksByTab = new Map();
  let powerBlockerId = null;
  let layoutTimer = null;

  function syncPowerSaveBlocker() {
    if (activeTasksByTab.size && powerBlockerId === null) {
      powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
    } else if (!activeTasksByTab.size && powerBlockerId !== null) {
      if (powerSaveBlocker.isStarted(powerBlockerId)) powerSaveBlocker.stop(powerBlockerId);
      powerBlockerId = null;
    }
  }

  function clearHostTasks() {
    activeTasksByTab.clear();
    syncPowerSaveBlocker();
  }

  function emitTabEvent(payload) {
    try {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('browser:tab-event', payload);
      }
    } catch {}
  }

  function getScaleFactor() {
    try {
      if (!win.isDestroyed()) {
        const display = screen.getDisplayMatching(win.getBounds());
        if (display && Number.isFinite(display.scaleFactor) && display.scaleFactor > 0) {
          return display.scaleFactor;
        }
      }
    } catch {}
    return 1;
  }

  function dipToPhysicalBounds(bounds) {
    if (!isOwnerVisible()) return lastValidPhysicalBounds;
    const clean = sanitizeBounds(bounds) || lastDipBounds;
    try {
      const content = win.getContentBounds();
      if (!(content.x > -10000 && content.y > -10000 && content.width >= 80 && content.height >= 80)) return lastValidPhysicalBounds;
      const dip = { x: content.x + clean.x, y: content.y + clean.y, width: clean.width, height: clean.height };
      const scale = typeof screen.dipToScreenRect === 'function' ? 1 : getScaleFactor();
      const phys = typeof screen.dipToScreenRect === 'function' ? screen.dipToScreenRect(win, dip) : dip;
      if ([phys.x, phys.y, phys.width, phys.height].every(Number.isFinite)) {
        lastValidPhysicalBounds = {
          x: Math.round(phys.x * scale), y: Math.round(phys.y * scale),
          width: Math.max(80, Math.round(phys.width * scale)), height: Math.max(80, Math.round(phys.height * scale)),
        };
      }
    } catch {}
    return lastValidPhysicalBounds;
  }

  const layoutPayload = () => ({
    visible: layoutState.visible && isOwnerVisible(),
    ownerMinimized: isOwnerMinimized(),
    activeTabId: layoutState.activeTabId,
    bounds: dipToPhysicalBounds(lastDipBounds),
  });

  function pushCurrentLayout() {
    if (child && !win.isDestroyed()) void rpc('setLayout', layoutPayload()).catch(() => {});
  }

  const onWinGeometryChange = () => { if (layoutState.visible) pushCurrentLayout(); };
  const onWinHidden = () => { clearTimeout(layoutTimer); pushCurrentLayout(); };
  const onWinShown = () => {
    pushCurrentLayout();
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(pushCurrentLayout, 80);
  };
  win.on('move', onWinGeometryChange);
  win.on('resize', onWinGeometryChange);
  win.on('maximize', onWinGeometryChange);
  win.on('unmaximize', onWinGeometryChange);
  win.on('minimize', onWinHidden);
  win.on('restore', onWinShown);
  win.on('show', onWinShown);
  win.on('hide', onWinHidden);

  function getParentHwndString() {
    try {
      const buf = win.getNativeWindowHandle();
      if (buf.length >= 8) return buf.readBigUInt64LE(0).toString();
      if (buf.length >= 4) return String(buf.readUInt32LE(0));
    } catch {}
    return '0';
  }

  function failAllPending(reason) {
    for (const [id, entry] of pendingRpc.entries()) {
      clearTimeout(entry.timer);
      pendingRpc.delete(id);
      entry.reject(new Error(reason));
    }
  }

  function handleHostLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.event === 'tab-event') {
      emitTabEvent(msg.payload);
      return;
    }

    if (msg.event === 'download-done') {
      const payload = msg.payload || {};
      const entry = downloadCaptures.get(String(payload.captureId || ''));
      if (!entry || entry.settled) {
        if (payload.filePath) { try { fs.rmSync(payload.filePath, { force: true }); } catch {} }
        return;
      }
      clearTimeout(entry.timer);
      entry.settled = true;
      downloadCaptures.delete(entry.captureId);
      if (!payload.ok || !payload.filePath || !fs.existsSync(payload.filePath)) {
        if (payload.filePath) { try { fs.rmSync(payload.filePath, { force: true }); } catch {} }
        entry.reject(new Error(payload.error || '网页文件下载未完成'));
        return;
      }
      try {
        const stat = fs.statSync(payload.filePath);
        if (stat.size > MAX_FETCH_BYTES) {
          fs.rmSync(payload.filePath, { force: true });
          entry.reject(new Error('下载文件超过大小限制'));
          return;
        }
        const buf = fs.readFileSync(payload.filePath);
        fs.rmSync(payload.filePath, { force: true });
        const filename = sanitizeFilename(payload.filename || 'web-download.bin', 'web-download.bin');
        entry.resolve({
          ok: true,
          filename,
          mimeType: payload.mimeType || guessMimeFromFilename(filename),
          dataBase64: buf.toString('base64'),
          bytes: buf.byteLength,
        });
      } catch (err) {
        try { fs.rmSync(payload.filePath, { force: true }); } catch {}
        entry.reject(err);
      }
      return;
    }

    if (msg.id) {
      const pending = pendingRpc.get(String(msg.id));
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingRpc.delete(String(msg.id));
      if (msg.ok) pending.resolve(msg.result);
      else pending.reject(new Error(msg.error || 'WebView2 操作失败'));
    }
  }

  function ensureHost() {
    if (child && !child.killed && child.exitCode === null && readyPromise) {
      return readyPromise;
    }
    readyPromise = new Promise((resolve, reject) => {
      const args = [
        '--parent-hwnd', getParentHwndString(),
        '--parent-pid', String(process.pid),
        '--data-dir', webBrowserRoot,
        '--temp-download-dir', tempDownloadRoot,
        '--downloads-dir', userDownloadsRoot,
      ];
      const proc = spawn(exePath, args, {
        cwd: path.dirname(exePath),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      child = proc;
      stdoutBuffer = '';

      let settledReady = false;
      const readyTimer = setTimeout(() => {
        if (settledReady) return;
        settledReady = true;
        reject(new Error('WebView2 内置浏览器宿主启动超时'));
      }, 15000);

      proc.stdout.on('data', (chunk) => {
        stdoutBuffer += chunk.toString('utf8');
        let idx;
        while ((idx = stdoutBuffer.indexOf('\n')) >= 0) {
          const line = stdoutBuffer.slice(0, idx).trim();
          stdoutBuffer = stdoutBuffer.slice(idx + 1);
          if (!line) continue;
          if (!settledReady) {
            try {
              const parsed = JSON.parse(line);
              if (parsed && parsed.event === 'ready') {
                settledReady = true;
                clearTimeout(readyTimer);
                resolve(proc);
                continue;
              }
            } catch {}
          }
          handleHostLine(line);
        }
      });

      proc.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8').trim();
        if (text) logError?.('webview2-host-stderr', text);
      });

      proc.on('error', (err) => {
        logError?.('webview2-host-error', err);
        if (!settledReady) {
          settledReady = true;
          clearTimeout(readyTimer);
          reject(err);
        }
        failAllPending('WebView2 宿主进程异常退出');
        if (child === proc) { child = null; readyPromise = null; clearHostTasks(); }
      });

      proc.on('exit', () => {
        if (!settledReady) {
          settledReady = true;
          clearTimeout(readyTimer);
          reject(new Error('WebView2 宿主进程已提前退出'));
        }
        failAllPending('WebView2 宿主进程已退出');
        if (child === proc) { child = null; readyPromise = null; clearHostTasks(); }
      });
    });
    return readyPromise;
  }

  async function rpc(method, params = {}, timeoutMs = 45000) {
    const proc = await ensureHost();
    const id = `wv2-${++rpcSeq}`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRpc.delete(id);
        reject(new Error(`WebView2 操作超时：${method}`));
      }, timeoutMs);
      pendingRpc.set(id, { resolve, reject, timer });
      try {
        proc.stdin.write(JSON.stringify({ id, method, params }) + '\n', 'utf8');
      } catch (err) {
        clearTimeout(timer);
        pendingRpc.delete(id);
        reject(err);
      }
    });
  }

  // Register identical IPC surface as the Electron WebContentsView backend.
  ipcMain.handle('browser:open-tab', async (event, payload) => {
    trusted(event);
    const p = payload || {};
    const safeUrl = p.url ? assertAllowedPublicHttpsUrl(p.url) : '';
    if (p.bounds) {
      const parsed = sanitizeBounds(p.bounds);
      if (parsed) lastDipBounds = parsed;
    }
    if (p.activate) {
      layoutState.visible = true;
      layoutState.activeTabId = String(p.tabId || '');
    }
    return await rpc('openTab', {
      tabId: String(p.tabId || ''),
      url: safeUrl,
      siteId: String(p.siteId || ''),
      profileKey: sanitizeProfileKey(p.profileKey || (p.siteId ? `${p.siteId}-default` : 'default')),
      activate: Boolean(p.activate && isOwnerVisible()),
      bounds: dipToPhysicalBounds(p.bounds),
    }, 60000);
  });

  ipcMain.handle('browser:close-tab', async (event, payload) => {
    trusted(event);
    const tabId = String(payload?.tabId || '');
    if (layoutState.activeTabId === tabId) layoutState.activeTabId = '';
    activeTasksByTab.delete(tabId);
    syncPowerSaveBlocker();
    if (!child) return { ok: true };
    return await rpc('closeTab', { tabId });
  });

  ipcMain.handle('browser:list-tabs', async (event) => {
    trusted(event);
    if (!child) return [];
    return await rpc('listTabs', {});
  });

  ipcMain.handle('browser:set-layout', async (event, payload) => {
    trusted(event);
    if (typeof payload?.visible === 'boolean') layoutState.visible = payload.visible;
    if (typeof payload?.activeTabId === 'string') layoutState.activeTabId = payload.activeTabId;
    if (payload?.bounds) {
      const parsed = sanitizeBounds(payload.bounds);
      if (parsed) lastDipBounds = parsed;
    }
    if (!child && !layoutState.visible) return { ok: true };
    return await rpc('setLayout', layoutPayload());
  });

  ipcMain.handle('browser:navigate', async (event, payload) => {
    trusted(event);
    const safeUrl = assertAllowedPublicHttpsUrl(payload?.url);
    return await rpc('navigate', { tabId: String(payload?.tabId || ''), url: safeUrl });
  });

  ipcMain.handle('browser:control', async (event, payload) => {
    trusted(event);
    const action = String(payload?.action || '');
    const tabId = String(payload?.tabId || '');
    if (action === 'focus' && !isOwnerVisible()) return { ok: false };
    if (action === 'zoom') {
      return await rpc('setZoom', { tabId, zoomFactor: Number(payload?.zoomFactor) || 1 });
    }
    return await rpc('navAction', { tabId, action });
  });

  ipcMain.handle('browser:set-task-active', async (event, payload) => {
    trusted(event);
    const tabId = String(payload?.tabId || '');
    const active = Boolean(payload?.active);
    if (!child || !tabId) return { ok: false, activeTasks: 0 };
    const count = Math.max(0, (activeTasksByTab.get(tabId) || 0) + (active ? 1 : -1));
    if (count) activeTasksByTab.set(tabId, count);
    else activeTasksByTab.delete(tabId);
    syncPowerSaveBlocker();
    const result = await rpc('setTaskActive', { tabId, active }, 15000);
    if (!result.ok) {
      activeTasksByTab.delete(tabId);
      syncPowerSaveBlocker();
    }
    return result;
  });

  ipcMain.handle('browser:eval', async (event, payload) => {
    trusted(event);
    const script = String(payload?.script || '');
    if (!script) return null;
    return await rpc('eval', { tabId: String(payload?.tabId || ''), script }, 60000);
  });

  ipcMain.handle('browser:cdp-input', async (event, payload) => {
    trusted(event);
    return await rpc('cdpInput', payload || {}, 75000);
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

  ipcMain.handle('browser:arm-download', async (event, payload) => {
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
    promise.catch(() => {});
    const entry = {
      captureId,
      tabId,
      promise,
      resolve: resolveFn,
      reject: rejectFn,
      settled: false,
      timer: setTimeout(() => {
        if (entry.settled) return;
        entry.settled = true;
        downloadCaptures.delete(captureId);
        void rpc('cancelDownload', { captureId }).catch(() => {});
        rejectFn(new Error('等待网页文件下载超时'));
      }, timeoutMs),
    };
    downloadCaptures.set(captureId, entry);
    await rpc('armDownload', { captureId, tabId });
    return { captureId };
  });

  ipcMain.handle('browser:wait-download', async (event, payload) => {
    trusted(event);
    const captureId = String(payload?.captureId || '');
    const entry = downloadCaptures.get(captureId);
    if (!entry) throw new Error('下载接管任务不存在或已过期');
    return await entry.promise;
  });

  ipcMain.handle('browser:cancel-download', async (event, payload) => {
    trusted(event);
    const captureId = String(payload?.captureId || '');
    const entry = downloadCaptures.get(captureId);
    if (entry && !entry.settled) {
      clearTimeout(entry.timer);
      entry.settled = true;
      downloadCaptures.delete(captureId);
      entry.reject(new Error('下载已取消'));
      if (child) void rpc('cancelDownload', { captureId }).catch(() => {});
    }
    return { ok: true };
  });

  ipcMain.handle('browser:session-fetch', async (event, payload) => {
    trusted(event);
    const safeUrl = assertAllowedPublicHttpsUrl(payload?.url);
    const safeProfile = sanitizeProfileKey(payload?.profileKey || 'default');
    const timeoutMs = Math.max(5000, Math.min(180000, Number(payload?.timeoutMs) || 60000));
    const headers = {};
    if (payload?.headers && typeof payload.headers === 'object') {
      for (const [k, v] of Object.entries(payload.headers)) {
        if (typeof v === 'string' && /^(?:accept|referer|origin)$/i.test(k)) {
          headers[k] = v;
        }
      }
    }
    const res = await rpc('sessionFetch', { url: safeUrl, profileKey: safeProfile, headers, timeoutMs }, timeoutMs + 15000);
    if (!res || !res.ok || !res.filePath || !fs.existsSync(res.filePath)) {
      throw new Error('拉取网页生成资源失败');
    }
    try {
      const buf = fs.readFileSync(res.filePath);
      const mimeType = String(res.mimeType || '').split(';')[0].trim() || guessMimeFromFilename(new URL(safeUrl).pathname);
      return {
        ok: true,
        status: res.status || 200,
        mimeType,
        dataBase64: buf.toString('base64'),
        bytes: buf.byteLength,
      };
    } finally {
      try { fs.rmSync(res.filePath, { force: true }); } catch {}
    }
  });

  ipcMain.handle('browser:check-cookies', async (event, payload) => {
    trusted(event);
    const safeProfile = sanitizeProfileKey(payload?.profileKey || 'default');
    const domains = Array.isArray(payload?.domains) ? payload.domains.map(String).filter(Boolean) : [];
    const authCookieNames = Array.isArray(payload?.authCookieNames) ? payload.authCookieNames.map((n) => String(n).toLowerCase()) : [];
    // Fast-path: if host isn't spawned yet AND no WebView2 profile folder exists on disk, return empty without spawning.
    const storageProfile = safeProfile === 'default' || safeProfile.endsWith('-default') ? 'default' : safeProfile;
    const profileDir = path.join(webBrowserRoot, `wv2-${storageProfile}`, 'EBWebView');
    const legacyDir = path.join(webBrowserRoot, `wv2-${safeProfile}`, 'EBWebView');
    if (!child && !fs.existsSync(profileDir) && !fs.existsSync(legacyDir)) {
      return { cookieCount: 0, hasAuthCookie: false };
    }
    return await rpc('checkCookies', { profileKey: safeProfile, domains, authCookieNames }, 20000);
  });

  function hideAll() {
    layoutState.visible = false;
    pushCurrentLayout();
  }

  function destroyAll() {
    clearTimeout(layoutTimer);
    clearHostTasks();
    try {
      if (!win.isDestroyed()) {
        win.removeListener('move', onWinGeometryChange);
        win.removeListener('resize', onWinGeometryChange);
        win.removeListener('maximize', onWinGeometryChange);
        win.removeListener('unmaximize', onWinGeometryChange);
        win.removeListener('minimize', onWinHidden);
        win.removeListener('restore', onWinShown);
        win.removeListener('show', onWinShown);
        win.removeListener('hide', onWinHidden);
      }
    } catch {}
    for (const [captureId, entry] of downloadCaptures.entries()) {
      clearTimeout(entry.timer);
      entry.settled = true;
      downloadCaptures.delete(captureId);
      entry.reject(new Error('应用正在退出'));
    }
    if (child) {
      const proc = child;
      child = null;
      readyPromise = null;
      try { proc.stdin.write(JSON.stringify({ id: 'shutdown', method: 'shutdown', params: {} }) + '\n'); } catch {}
      setTimeout(() => { try { if (!proc.killed) proc.kill(); } catch {} }, 600);
    }
    try { fs.rmSync(tempUploadRoot, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(tempDownloadRoot, { recursive: true, force: true }); } catch {}
  }

  return { hideAll, destroyAll, engine: 'webview2' };
}

module.exports = { createWebView2BrowserManager, resolveWebView2HostExe };
