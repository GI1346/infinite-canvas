const { PassThrough, Readable } = require('node:stream');

const NON_BYTE_STRING_RE = /[^\x00-\xff]/;
const CONTROL_CHAR_RE = /[\r\n\0]+/g;

function sanitizeHeaderValue(value) {
  const cleaned = String(value ?? '').replace(CONTROL_CHAR_RE, ' ');
  if (!NON_BYTE_STRING_RE.test(cleaned)) return cleaned;
  return cleaned.replace(/[^\x00-\xff]/g, (ch) => encodeURIComponent(ch));
}

function createElectronNetFetch(netModule) {
  return (url, options = {}) => new Promise((resolve, reject) => {
    let req;
    try {
      req = netModule.request({
        method: options.method || 'GET',
        url,
        redirect: options.redirect || 'follow',
        credentials: options.credentials || 'omit',
        useSessionCookies: false,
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

// Same-origin, per-launch capability. Never log URLs, bodies or credentials.
function createNetworkProxy({ origin, token, fetch: nativeFetch, version }) {
  const prefix = '/__network/' + token + '/';
  const proxyUrl = origin + prefix.slice(0, -1);
  const hop = new Set(['host', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length']);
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
          const code = error?.cause?.code || /(?:net::)?(ERR_[A-Z_]+)/.exec(String(error?.message))?.[1] || '';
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
      const code = /(?:net::)?(ERR_[A-Z_]+)/.exec(String(error?.message))?.[1] || error?.cause?.code || 'CONNECTION_FAILED';
      const detail = /NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/.test(code) ? '域名解析失败' : /CERT|SSL|TLS/.test(code) ? '证书或 TLS 连接失败' : /PROXY|TUNNEL/.test(code) ? '系统代理连接失败' : '连接失败';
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
module.exports = { createNetworkProxy, createElectronNetFetch, sanitizeHeaderValue };
