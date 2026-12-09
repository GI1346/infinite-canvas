const { PassThrough, Readable } = require('node:stream');

const NON_BYTE_STRING_RE = /[^\x00-\xff]/;
const CONTROL_CHAR_RE = /[\r\n\0]+/g;

// Pre-response errors where zero HTTP bytes were processed by the target server
// (proxy/tunnel/DNS/connect/TLS/protocol handshake failures). Always safe to try
// an alternate route (system proxy <-> direct <-> Node OS-DNS HTTP/1.1).
const ALWAYS_SAFE_FALLBACK_CODES = new Set([
  'ERR_PROXY_CONNECTION_FAILED',
  'ERR_TUNNEL_CONNECTION_FAILED',
  'ERR_SOCKS_CONNECTION_FAILED',
  'ERR_SOCKS_CONNECTION_HOST_UNREACHABLE',
  'ERR_MANDATORY_PROXY_CONFIGURATION_FAILED',
  'ERR_PROXY_AUTH_REQUESTED',
  'ERR_PROXY_CERTIFICATE_INVALID',
  'ERR_PAC_SCRIPT_FAILED',
  'ERR_UNEXPECTED_PROXY_AUTH',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_NAME_RESOLUTION_FAILED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ERR_CONNECTION_REFUSED',
  'ECONNREFUSED',
  'ERR_CONNECTION_TIMED_OUT',
  'ERR_TIMED_OUT',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'ERR_ADDRESS_UNREACHABLE',
  'ERR_INTERNET_DISCONNECTED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ERR_NETWORK_CHANGED',
  'ERR_NETWORK_IO_SUSPENDED',
  'ERR_CONNECTION_FAILED',
  'ERR_CONNECTION_ABORTED',
  'ECONNABORTED',
  'ERR_FAILED',
  'ERR_SSL_PROTOCOL_ERROR',
  'ERR_SSL_VERSION_OR_CIPHER_MISMATCH',
  'ERR_SSL_HANDSHAKE_NOT_COMPLETED',
  'ERR_SSL_OBSOLETE_VERSION',
  'ERR_SSL_BAD_RECORD_MAC_ALERT',
  'ERR_CERT_AUTHORITY_INVALID',
  'ERR_CERT_COMMON_NAME_INVALID',
  'ERR_CERT_DATE_INVALID',
  'ERR_CERT_INVALID',
  'ERR_QUIC_PROTOCOL_ERROR',
  'ERR_HTTP2_PROTOCOL_ERROR',
  'ERR_SPDY_PROTOCOL_ERROR',
  'EPROTO',
]);

// Reset/close errors can happen during VPN proxy TLS/handshake OR after a slow
// upstream server drops a request. Safe for idempotent methods, or when a proxy
// cut the connection quickly before upstream execution.
const CONDITIONAL_RESET_CODES = new Set([
  'ERR_CONNECTION_RESET',
  'ECONNRESET',
  'ERR_CONNECTION_CLOSED',
  'ERR_EMPTY_RESPONSE',
  'EPIPE',
  'UND_ERR_SOCKET',
]);

const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const ROUTE_CACHE_TTL_MS = 5 * 60 * 1000;
const REFRESH_THROTTLE_MS = 1500;
const FAST_PROXY_RESET_MS = 8000;

function sanitizeHeaderValue(value) {
  const cleaned = String(value ?? '').replace(CONTROL_CHAR_RE, ' ');
  if (!NON_BYTE_STRING_RE.test(cleaned)) return cleaned;
  return cleaned.replace(/[^\x00-\xff]/g, (ch) => encodeURIComponent(ch));
}

function isLoopbackOrPrivateHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return true;
  }
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function extractNetworkErrorCode(error) {
  const msg = String(error?.message || '');
  const causeMsg = String(error?.cause?.message || '');
  const netMatch = /(?:net::)?(ERR_[A-Z0-9_]+)/.exec(msg) || /(?:net::)?(ERR_[A-Z0-9_]+)/.exec(causeMsg);
  if (netMatch) return netMatch[1];
  if (typeof error?.cause?.code === 'string' && error.cause.code) return error.cause.code;
  if (typeof error?.code === 'string' && error.code) return error.code;
  return 'CONNECTION_FAILED';
}

function isSafeFallbackError(error, { method = 'GET', elapsedMs = 0, viaProxy = false } = {}) {
  const code = extractNetworkErrorCode(error);
  if (ALWAYS_SAFE_FALLBACK_CODES.has(code)) return true;
  if (CONDITIONAL_RESET_CODES.has(code)) {
    const upper = String(method || 'GET').toUpperCase();
    if (IDEMPOTENT_METHODS.has(upper)) return true;
    if (viaProxy && elapsedMs < FAST_PROXY_RESET_MS) return true;
  }
  return false;
}

function pickClearestError(errors) {
  if (!errors.length) return new Error('CONNECTION_FAILED');
  for (const err of errors) {
    const code = extractNetworkErrorCode(err);
    if (/^ERR_/.test(code)) return err;
  }
  for (const err of errors) {
    const code = extractNetworkErrorCode(err);
    if (code && code !== 'CONNECTION_FAILED' && code !== 'UND_ERR_SOCKET') return err;
  }
  return errors[0];
}

function createElectronNetFetch(netModule, { session: targetSession } = {}) {
  return (url, options = {}) => new Promise((resolve, reject) => {
    let req;
    try {
      req = netModule.request({
        method: options.method || 'GET',
        url,
        redirect: options.redirect || 'follow',
        credentials: options.credentials || 'omit',
        useSessionCookies: false,
        ...(targetSession ? { session: targetSession } : {}),
      });
    } catch (error) {
      reject(error);
      return;
    }
    let settled = false;
    const finishError = (err) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', onAbort);
      reject(err);
    };
    const onAbort = () => {
      try { req.abort(); } catch {}
      finishError(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    if (options.signal?.aborted) return onAbort();
    options.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      for (const [k, v] of Object.entries(options.headers || {})) {
        if (v === undefined || v === null) continue;
        const val = Array.isArray(v) ? v.map(sanitizeHeaderValue).join(', ') : sanitizeHeaderValue(v);
        req.setHeader(k, val);
      }
    } catch (error) {
      try { req.abort(); } catch {}
      return finishError(error);
    }

    req.on('response', (response) => {
      if (settled) {
        try { response.destroy?.(); } catch {}
        return;
      }
      settled = true;
      const headerEntries = [];
      for (const [key, value] of Object.entries(response.headers || {})) {
        if (value === undefined) continue;
        const lower = key.toLowerCase();
        if (Array.isArray(value)) {
          for (const item of value) headerEntries.push([lower, String(item)]);
        } else {
          headerEntries.push([lower, String(value)]);
        }
      }
      const stream = new PassThrough();
      let ended = false;
      response.on('data', (chunk) => { if (!stream.destroyed) stream.write(chunk); });
      response.on('end', () => {
        ended = true;
        options.signal?.removeEventListener('abort', onAbort);
        if (!stream.destroyed) stream.end();
      });
      response.on('aborted', () => {
        ended = true;
        options.signal?.removeEventListener('abort', onAbort);
        if (!stream.destroyed) stream.destroy(new Error('Response aborted'));
      });
      response.on('error', (err) => {
        ended = true;
        options.signal?.removeEventListener('abort', onAbort);
        if (!stream.destroyed) stream.destroy(err);
      });
      stream.on('close', () => {
        options.signal?.removeEventListener('abort', onAbort);
        if (!ended) { try { req.abort(); } catch {} }
      });
      resolve({
        status: response.statusCode || 200,
        headers: headerEntries,
        nodeBody: stream,
      });
    });

    req.on('error', (err) => finishError(err));
    req.on('abort', () => finishError(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
    if (options.body && options.body.length) req.write(options.body);
    req.end();
  });
}

function createDirectSessionHelper(sessionModule) {
  let directSession = null;
  let readyPromise = null;
  return async function ensureDirectSession() {
    if (!sessionModule || typeof sessionModule.fromPartition !== 'function') return null;
    if (!directSession) {
      directSession = sessionModule.fromPartition('blinkflow-net-direct', { cache: false });
    }
    if (!readyPromise) {
      readyPromise = Promise.resolve(
        typeof directSession.setProxy === 'function'
          ? directSession.setProxy({ mode: 'direct' })
          : undefined
      ).catch(() => {});
    }
    await readyPromise;
    return directSession;
  };
}

function getHeaderValue(headers, name) {
  const lower = name.toLowerCase();
  if (!headers) return '';
  if (typeof headers.get === 'function') return String(headers.get(lower) || '');
  if (Array.isArray(headers)) {
    for (const [k, v] of headers) {
      if (String(k).toLowerCase() === lower) return String(v || '');
    }
  }
  return '';
}

function disposeResponseBody(response) {
  try {
    if (response?.nodeBody) response.nodeBody.destroy();
    else void response?.body?.cancel?.();
  } catch {}
}

/**
 * VPN-resilient fetch layer for Electron desktop:
 * - Loopback / private LAN addresses always go direct (never hijacked by VPN).
 * - Public addresses resolve current system proxy; if system proxy fails before
 *   a target response arrives (tunnel/proxy/TLS/DNS/QUIC/reset), automatically
 *   falls back to a dedicated direct Electron session (bypassing system proxy)
 *   and then Node's native fetch (fresh OS DNS + HTTP/1.1, bypassing Chromium
 *   Fake-IP / AsyncDNS caches).
 * - If the user toggles VPN ON or OFF while the app is open, reloads proxy
 *   config, clears stale host resolver cache & sockets, and invalidates cached
 *   per-origin route preferences.
 */
function createSmartElectronFetch({
  net: netModule,
  session: sessionModule,
  nodeFetch = globalThis.fetch,
  systemFetch: customSystemFetch,
  directFetch: customDirectFetch,
  now = () => Date.now(),
} = {}) {
  const defaultSession = sessionModule?.defaultSession || null;
  const ensureDirectSession = createDirectSessionHelper(sessionModule);
  const systemTransport = customSystemFetch || createElectronNetFetch(netModule, { session: defaultSession || undefined });
  let directTransport = customDirectFetch || null;

  const originRouteCache = new Map();
  let lastGlobalProxySig = null;
  let lastRefreshAt = -Infinity;

  async function getDirectTransport() {
    if (directTransport) return directTransport;
    const ses = await ensureDirectSession();
    directTransport = ses
      ? createElectronNetFetch(netModule, { session: ses })
      : null;
    return directTransport;
  }

  async function resolveProxySig(url) {
    if (!defaultSession || typeof defaultSession.resolveProxy !== 'function') return 'DIRECT';
    try {
      const value = await defaultSession.resolveProxy(url);
      return String(value || 'DIRECT').trim() || 'DIRECT';
    } catch {
      return 'DIRECT';
    }
  }

  async function refreshSessions(force = false) {
    const ts = now();
    if (!force && ts - lastRefreshAt < REFRESH_THROTTLE_MS) return;
    lastRefreshAt = ts;
    const tasks = [];
    if (defaultSession) {
      if (typeof defaultSession.forceReloadProxyConfig === 'function') tasks.push(defaultSession.forceReloadProxyConfig());
      if (typeof defaultSession.clearHostResolverCache === 'function') tasks.push(defaultSession.clearHostResolverCache());
      if (typeof defaultSession.closeAllConnections === 'function') tasks.push(defaultSession.closeAllConnections());
    }
    const directSes = await ensureDirectSession().catch(() => null);
    if (directSes) {
      if (typeof directSes.clearHostResolverCache === 'function') tasks.push(directSes.clearHostResolverCache());
      if (typeof directSes.closeAllConnections === 'function') tasks.push(directSes.closeAllConnections());
    }
    await Promise.allSettled(tasks);
  }

  async function invokeRoute(route, url, options) {
    if (route === 'system') return systemTransport(url, options);
    if (route === 'direct') {
      const transport = await getDirectTransport();
      if (!transport) throw new Error('ERR_DIRECT_TRANSPORT_UNAVAILABLE');
      return transport(url, options);
    }
    if (route === 'node') {
      if (typeof nodeFetch !== 'function') throw new Error('ERR_NODE_FETCH_UNAVAILABLE');
      const fetchOptions = {
        method: options.method || 'GET',
        headers: options.headers,
        signal: options.signal,
        redirect: options.redirect || 'follow',
        credentials: 'omit',
        cache: 'no-store',
      };
      if (options.body && options.body.length && !['GET', 'HEAD'].includes(String(fetchOptions.method).toUpperCase())) {
        fetchOptions.body = options.body;
      }
      return nodeFetch(url, fetchOptions);
    }
    throw new Error('ERR_UNKNOWN_ROUTE');
  }

  const smartFetch = async (url, options = {}) => {
    const target = new URL(url);
    const method = String(options.method || 'GET').toUpperCase();

    // Localhost / LAN targets must always bypass VPN/system proxy and preserve
    // exact local socket errors without extra fallback masking.
    if (isLoopbackOrPrivateHost(target.hostname)) {
      const direct = await getDirectTransport();
      return direct ? direct(url, options) : systemTransport(url, options);
    }

    let proxySig = await resolveProxySig(url);
    if (lastGlobalProxySig !== null && lastGlobalProxySig !== proxySig) {
      originRouteCache.clear();
      await refreshSessions(true);
      proxySig = await resolveProxySig(url);
    }
    lastGlobalProxySig = proxySig;

    const hasSystemProxy = !/^DIRECT$/i.test(proxySig);
    const cached = originRouteCache.get(target.origin);
    const cachedRoute =
      cached && cached.proxySig === proxySig && cached.expiresAt > now()
        ? cached.route
        : null;

    const plan = [];
    const pushUnique = (route) => {
      if (route && !plan.includes(route)) plan.push(route);
    };
    if (cachedRoute) pushUnique(cachedRoute);
    if (hasSystemProxy) {
      pushUnique('system');
      pushUnique('direct');
      if (typeof nodeFetch === 'function') pushUnique('node');
    } else {
      pushUnique('system');
      if (typeof nodeFetch === 'function') pushUnique('node');
    }

    const errors = [];
    let refreshedAfterFailure = false;

    for (let index = 0; index < plan.length; index += 1) {
      if (options.signal?.aborted) {
        throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      }
      const route = plan[index];
      const viaProxy = route === 'system' && hasSystemProxy;
      const startedAt = now();
      try {
        const response = await invokeRoute(route, url, options);
        // Plain HTTP through a broken VPN proxy can yield a synthetic 502/503/504
        // non-JSON proxy page; for idempotent GET/HEAD/OPTIONS, allow direct fallback.
        if (
          viaProxy &&
          target.protocol === 'http:' &&
          IDEMPOTENT_METHODS.has(method) &&
          (response.status === 502 || response.status === 503 || response.status === 504) &&
          !/application\/json/i.test(getHeaderValue(response.headers, 'content-type')) &&
          index < plan.length - 1
        ) {
          disposeResponseBody(response);
          errors.push(new Error('net::ERR_TUNNEL_CONNECTION_FAILED'));
          continue;
        }
        originRouteCache.set(target.origin, {
          route,
          proxySig,
          expiresAt: now() + ROUTE_CACHE_TTL_MS,
        });
        return response;
      } catch (error) {
        if (options.signal?.aborted || error?.name === 'AbortError') throw error;
        const elapsedMs = Math.max(0, now() - startedAt);
        errors.push(error);

        // Invalidate stale cached preference immediately on failure.
        if (originRouteCache.get(target.origin)?.route === route) {
          originRouteCache.delete(target.origin);
        }

        if (!isSafeFallbackError(error, { method, elapsedMs, viaProxy })) {
          throw error;
        }

        // First failure may be caused by VPN toggling ON/OFF while the app was open
        // (stale proxy config, stale Fake-IP DNS, or dead pooled sockets).
        if (!refreshedAfterFailure) {
          refreshedAfterFailure = true;
          await refreshSessions(false);
          const nextProxySig = await resolveProxySig(url);
          if (nextProxySig !== proxySig) {
            proxySig = nextProxySig;
            lastGlobalProxySig = nextProxySig;
            originRouteCache.clear();
            // If a newly enabled VPN proxy just appeared after a DIRECT failure,
            // give `system` a fresh attempt through the new proxy before giving up.
            if (!/^DIRECT$/i.test(nextProxySig) && route === 'system') {
              plan.splice(index + 1, 0, 'system');
            } else if (/^DIRECT$/i.test(nextProxySig)) {
              pushUnique('direct');
            }
          }
        }
      }
    }

    throw pickClearestError(errors);
  };

  smartFetch.handlesFallback = true;
  smartFetch.ensureDirectSession = ensureDirectSession;
  smartFetch.clearRouteCache = () => { originRouteCache.clear(); };
  return smartFetch;
}

// Same-origin, per-launch capability. Never log URLs, bodies or credentials.
function createNetworkProxy({ origin, token, fetch: nativeFetch, version }) {
  const prefix = '/__network/' + token + '/';
  const proxyUrl = origin + prefix.slice(0, -1);
  const hop = new Set(['host', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length']);
  const fail = (res, status, message, code) => {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) return res.destroy();
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: { message, code, type: 'desktop_network_error' } }));
  };
  async function forward(req, res) {
    if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin) || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) return fail(res, 403, '无效的桌面请求来源', 'INVALID_ORIGIN');
    const raw = req.url.slice(prefix.length);
    if (!raw) {
      if (req.method !== 'GET') return fail(res, 405, '服务检查仅支持 GET', 'INVALID_METHOD');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ proxy: 'BlinkFlow 内置网络转发', version }));
    }
    let target;
    try {
      target = new URL(raw);
      if (!/^https?:$/.test(target.protocol) || target.username || target.password || target.origin === origin) throw Error();
    } catch { return fail(res, 400, '中转地址必须是有效的 HTTP 或 HTTPS 地址', 'INVALID_URL'); }
    const controller = new AbortController();
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', cancel);
    req.once('aborted', cancel);
    try {
      const headers = {};
      const excluded = new Set([...hop, ...(String(req.headers.connection || '').toLowerCase().split(',').map(v => v.trim()))]);
      for (const [key, value] of Object.entries(req.headers)) {
        if (!excluded.has(key) && !['origin', 'referer', 'cookie', 'accept-encoding'].includes(key) && !key.startsWith('sec-') && value !== undefined) {
          const text = Array.isArray(value) ? value.join(', ') : String(value);
          if ((key === 'authorization' || key === 'x-api-key' || key === 'x-goog-api-key') && NON_BYTE_STRING_RE.test(text)) {
            return fail(res, 400, '请求鉴权头（API Key）包含中文或非法字符，请检查并重新填写', 'INVALID_HEADER');
          }
          headers[key] = sanitizeHeaderValue(text);
        }
      }
      let body;
      if (!['GET', 'HEAD'].includes(req.method)) { const chunks = []; for await (const chunk of req) chunks.push(chunk); body = Buffer.concat(chunks); }
      const send = () => nativeFetch(target.href, { method: req.method, headers, body, signal: controller.signal, redirect: 'follow', credentials: 'omit', cache: 'no-store' });
      let response;
      for (let attempt = 0; ; attempt += 1) {
        try { response = await send(); break; } catch (error) {
          // 连接根本没建立时服务端不会收到任何字节，重试一次不会被重复计费；
          // 已经连上再失败的请求一律不重试，避免重复提交。
          if (nativeFetch.handlesFallback) throw error;
          const code = extractNetworkErrorCode(error);
          const connectOnly = code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT' || code === 'EAI_AGAIN';
          if (attempt > 0 || !connectOnly || controller.signal.aborted) throw error;
        }
      }
      if (res.destroyed) {
        if (response.nodeBody) response.nodeBody.destroy();
        else await response.body?.cancel();
        return;
      }
      const output = {};
      for (const [key, value] of response.headers) {
        const lower = String(key).toLowerCase();
        if (!hop.has(lower) && !['content-encoding', 'set-cookie'].includes(lower) && !lower.startsWith('access-control-')) {
          const safe = sanitizeHeaderValue(value);
          if (output[lower] !== undefined) output[lower] = Array.isArray(output[lower]) ? [...output[lower], safe] : [output[lower], safe];
          else output[lower] = safe;
        }
      }
      // Keep HTTP errors and SSE chunks intact; never retry a possibly paid request.
      res.writeHead(response.status, output);
      if ((!response.nodeBody && !response.body) || req.method === 'HEAD') {
        if (response.nodeBody) response.nodeBody.destroy();
        return res.end();
      }
      const stream = response.nodeBody || Readable.fromWeb(response.body);
      res.once('close', () => stream.destroy());
      stream.once('error', () => { if (!res.destroyed) res.destroy(); });
      stream.pipe(res);
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = extractNetworkErrorCode(error);
      const detail = /NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/.test(code)
        ? '域名解析失败'
        : /CERT|SSL|TLS/.test(code)
          ? '证书或 TLS 连接失败'
          : /PROXY|TUNNEL|SOCKS/.test(code)
            ? '系统代理连接失败'
            : /TIMED_OUT|TIMEOUT/.test(code)
              ? '连接超时'
              : '连接失败';
      fail(res, 502, '桌面网络转发：' + detail + '（' + code + '）。请检查中转地址、系统代理和网络。', code);
    }
  }
  return { proxyUrl, handle(req, res) {
    if (!req.url.startsWith('/__network/')) return false;
    if (!req.url.startsWith(prefix)) fail(res, 403, '桌面网络会话已失效，请重新打开页面', 'INVALID_SESSION');
    else void forward(req, res);
    return true;
  } };
}

const CHANNEL_SITE_PROXY_POLICY = Object.freeze({
  gemini: 'overseas_proxy',
  flow: 'overseas_proxy',
  doubao: 'direct',
  libtv: 'direct',
});

const CHANNEL_SITE_MEDIA_CDNS = Object.freeze({
  gemini: ['gemini.google.com', '*.googleusercontent.com', '*.ggpht.com', '*.gstatic.com', 'storage.googleapis.com'],
  flow: ['flow.google.com', 'labs.google', '*.googleusercontent.com', '*.ggpht.com', '*.gstatic.com', 'storage.googleapis.com'],
  doubao: ['www.doubao.com', '*.doubao.com', '*.bytedance.com', '*.byteimg.com', '*.volces.com'],
  libtv: ['www.liblib.tv', '*.liblib.tv', '*.liblibai.com', '*.liblib.art'],
});

/**
 * 渠道画布 4 站点域名级固定代理策略（绝不篡改任何 Cookie / Referer / Origin）：
 * - gemini / flow 及其图片视频 CDN（*.googleusercontent.com、*.ggpht.com、*.gstatic.com、storage.googleapis.com）：统一走海外系统代理（overseas_proxy）
 * - doubao / libtv 及其国内 CDN：统一强制 DIRECT 直连（direct），避免被 VPN 代理劫持或限速
 */
function getChannelSiteProxyPolicy(site) {
  const key = String(site || '').trim().toLowerCase();
  return CHANNEL_SITE_PROXY_POLICY[key] || 'overseas_proxy';
}

function buildElectronChannelProxyConfig(site) {
  const policy = getChannelSiteProxyPolicy(site);
  if (policy === 'direct') {
    return { mode: 'direct' };
  }
  return { mode: 'system' };
}

module.exports = {
  createNetworkProxy,
  createElectronNetFetch,
  createSmartElectronFetch,
  sanitizeHeaderValue,
  isLoopbackOrPrivateHost,
  extractNetworkErrorCode,
  isSafeFallbackError,
  CHANNEL_SITE_PROXY_POLICY,
  CHANNEL_SITE_MEDIA_CDNS,
  getChannelSiteProxyPolicy,
  buildElectronChannelProxyConfig,
};
