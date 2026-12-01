'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const { Readable } = require('node:stream');
const {
  createNetworkProxy,
  createSmartElectronFetch,
  isLoopbackOrPrivateHost,
  extractNetworkErrorCode,
  isSafeFallbackError,
} = require('../../desktop/network.cjs');

function jsonResponse(status, data, extraHeaders = []) {
  const buf = Buffer.from(JSON.stringify(data), 'utf8');
  return {
    status,
    headers: [['content-type', 'application/json; charset=utf-8'], ...extraHeaders],
    nodeBody: Readable.from([buf]),
  };
}

function createFakeSessionModule(initialProxy = 'DIRECT') {
  let currentProxy = initialProxy;
  let proxyAfterReload = null;
  let forceReloadCount = 0;
  let clearDnsCount = 0;
  let closeConnCount = 0;
  let directSetProxyArg = null;

  const defaultSession = {
    async resolveProxy() { return currentProxy; },
    async forceReloadProxyConfig() {
      forceReloadCount += 1;
      if (proxyAfterReload !== null) {
        currentProxy = proxyAfterReload;
        proxyAfterReload = null;
      }
    },
    async clearHostResolverCache() { clearDnsCount += 1; },
    async closeAllConnections() { closeConnCount += 1; },
  };

  const directSession = {
    async setProxy(cfg) { directSetProxyArg = cfg; },
    async clearHostResolverCache() { clearDnsCount += 1; },
    async closeAllConnections() { closeConnCount += 1; },
  };

  return {
    session: {
      defaultSession,
      fromPartition(name) {
        assert.equal(name, 'blinkflow-net-direct');
        return directSession;
      },
    },
    setProxy(value) { currentProxy = value; },
    setProxyAfterReload(value) { proxyAfterReload = value; },
    stats: () => ({ forceReloadCount, clearDnsCount, closeConnCount, directSetProxyArg }),
  };
}

async function run() {
  let passed = 0;
  const check = (cond, msg) => {
    assert.ok(cond, msg);
    passed += 1;
  };

  // 1. Helper unit checks
  check(isLoopbackOrPrivateHost('127.0.0.1'), '127.0.0.1 is loopback');
  check(isLoopbackOrPrivateHost('localhost'), 'localhost is loopback');
  check(isLoopbackOrPrivateHost('[::1]'), '[::1] is loopback');
  check(isLoopbackOrPrivateHost('192.168.1.10'), '192.168.x is private');
  check(isLoopbackOrPrivateHost('172.20.0.5'), '172.20.x is private');
  check(!isLoopbackOrPrivateHost('172.32.0.1'), '172.32.x is public');
  check(!isLoopbackOrPrivateHost('api.openai.com'), 'api.openai.com is public');
  check(extractNetworkErrorCode(new Error('net::ERR_TUNNEL_CONNECTION_FAILED')) === 'ERR_TUNNEL_CONNECTION_FAILED', 'extract ERR_TUNNEL');
  check(extractNetworkErrorCode({ message: 'fetch failed', cause: { code: 'ENOTFOUND' } }) === 'ENOTFOUND', 'extract cause code');
  check(isSafeFallbackError(new Error('net::ERR_TUNNEL_CONNECTION_FAILED'), { method: 'POST', elapsedMs: 12000, viaProxy: true }), 'tunnel error always safe');
  check(isSafeFallbackError(new Error('net::ERR_CONNECTION_RESET'), { method: 'POST', elapsedMs: 500, viaProxy: true }), 'fast proxy reset safe');
  check(!isSafeFallbackError(new Error('net::ERR_CONNECTION_CLOSED'), { method: 'POST', elapsedMs: 25000, viaProxy: true }), 'slow POST close NOT retried');
  check(!isSafeFallbackError(new Error('net::ERR_CONNECTION_CLOSED'), { method: 'POST', elapsedMs: 500, viaProxy: false }), 'direct POST close NOT retried');
  check(isSafeFallbackError(new Error('net::ERR_CONNECTION_CLOSED'), { method: 'GET', elapsedMs: 25000, viaProxy: false }), 'GET close is safe');

  // 2. VPN System Proxy ON + domestic relay fails via proxy -> falls back to direct and caches direct
  {
    const fake = createFakeSessionModule('PROXY 127.0.0.1:7897');
    const calls = [];
    let clock = 1000;
    const smart = createSmartElectronFetch({
      session: fake.session,
      now: () => clock,
      systemFetch: async (url) => {
        calls.push(['system', url]);
        throw new Error('net::ERR_TUNNEL_CONNECTION_FAILED');
      },
      directFetch: async (url) => {
        calls.push(['direct', url]);
        return jsonResponse(200, { ok: true, via: 'direct' });
      },
      nodeFetch: async (url) => {
        calls.push(['node', url]);
        return jsonResponse(200, { ok: true, via: 'node' });
      },
    });

    const r1 = await smart('https://relay.domestic.example/v1/images/generations', { method: 'POST', body: Buffer.from('{}') });
    check(r1.status === 200, 'domestic POST succeeds via direct fallback under VPN');
    check(calls.map((c) => c[0]).join(',') === 'system,direct', 'tried system then direct');
    check(fake.stats().forceReloadCount === 1, 'refreshed sessions once after first failure');

    calls.length = 0;
    clock += 1000;
    const r2 = await smart('https://relay.domestic.example/v1/images/generations', { method: 'POST', body: Buffer.from('{}') });
    check(r2.status === 200, 'cached domestic POST succeeds immediately');
    check(calls.map((c) => c[0]).join(',') === 'direct', 'second call used cached direct route directly');
  }

  // 3. VPN System Proxy ON + overseas host works via system -> stays on system, never hits direct
  {
    const fake = createFakeSessionModule('PROXY 127.0.0.1:7897');
    const calls = [];
    const smart = createSmartElectronFetch({
      session: fake.session,
      systemFetch: async () => { calls.push('system'); return jsonResponse(200, { via: 'system' }); },
      directFetch: async () => { calls.push('direct'); throw new Error('net::ERR_CONNECTION_TIMED_OUT'); },
      nodeFetch: async () => { calls.push('node'); throw new Error('ETIMEDOUT'); },
    });
    const r = await smart('https://generativelanguage.googleapis.com/v1beta/models', { method: 'GET' });
    check(r.status === 200 && calls.join(',') === 'system', 'overseas API stays on system VPN proxy');
  }

  // 4. VPN toggled OFF live -> proxySig changes -> invalidates route cache & refreshes sessions
  {
    const fake = createFakeSessionModule('PROXY 127.0.0.1:7897');
    const calls = [];
    let systemWorks = true;
    const smart = createSmartElectronFetch({
      session: fake.session,
      systemFetch: async () => {
        calls.push('system');
        if (!systemWorks) throw new Error('net::ERR_PROXY_CONNECTION_FAILED');
        return jsonResponse(200, { ok: 1 });
      },
      directFetch: async () => { calls.push('direct'); return jsonResponse(200, { ok: 2 }); },
      nodeFetch: async () => { calls.push('node'); return jsonResponse(200, { ok: 3 }); },
    });
    await smart('https://api.example.com/v1/models', { method: 'GET' });
    check(calls.join(',') === 'system', 'initial VPN ON used system');

    // User turns VPN OFF
    calls.length = 0;
    fake.setProxy('DIRECT');
    await smart('https://api.example.com/v1/models', { method: 'GET' });
    check(fake.stats().forceReloadCount === 1 && fake.stats().clearDnsCount >= 1, 'VPN toggle OFF flushed DNS and sockets');
    check(calls.join(',') === 'system', 'VPN OFF uses system (which is now DIRECT)');
  }

  // 5. VPN toggled ON live while Chromium still cached DIRECT -> forceReloadProxyConfig discovers new proxy & retries system
  {
    const fake = createFakeSessionModule('DIRECT');
    fake.setProxyAfterReload('PROXY 127.0.0.1:7897');
    let systemAttempts = 0;
    const smart = createSmartElectronFetch({
      session: fake.session,
      systemFetch: async () => {
        systemAttempts += 1;
        if (systemAttempts === 1) throw new Error('net::ERR_CONNECTION_RESET');
        return jsonResponse(200, { ok: 'via-new-vpn' });
      },
      directFetch: async () => { throw new Error('net::ERR_CONNECTION_TIMED_OUT'); },
      nodeFetch: async () => { throw new Error('ETIMEDOUT'); },
    });
    const r = await smart('https://api.openai.com/v1/models', { method: 'GET' });
    check(r.status === 200 && systemAttempts === 2, 'newly enabled VPN proxy discovered via forceReloadProxyConfig');
  }

  // 6. Clash TUN mode (DIRECT + Chromium DNS/Fake-IP/TLS error) -> falls back to Node fetch (OS DNS + HTTP/1.1)
  {
    const fake = createFakeSessionModule('DIRECT');
    const calls = [];
    const smart = createSmartElectronFetch({
      session: fake.session,
      systemFetch: async () => { calls.push('system'); throw new Error('net::ERR_QUIC_PROTOCOL_ERROR'); },
      directFetch: async () => { calls.push('direct'); throw new Error('net::ERR_QUIC_PROTOCOL_ERROR'); },
      nodeFetch: async () => { calls.push('node'); return jsonResponse(200, { via: 'node-os-dns' }); },
    });
    const r = await smart('https://tun-target.example/v1/chat/completions', { method: 'POST', body: Buffer.from('{}') });
    check(r.status === 200 && calls.join(',') === 'system,node', 'TUN QUIC/DNS error recovered via Node fetch');
  }

  // 7. Loopback address under VPN -> always direct, never touches system proxy, preserves exact error
  {
    const fake = createFakeSessionModule('PROXY 127.0.0.1:7897');
    const calls = [];
    const smart = createSmartElectronFetch({
      session: fake.session,
      systemFetch: async () => { calls.push('system'); return jsonResponse(200, {}); },
      directFetch: async () => { calls.push('direct'); throw new Error('net::ERR_CONNECTION_CLOSED'); },
      nodeFetch: async () => { calls.push('node'); return jsonResponse(200, {}); },
    });
    let errMsg = '';
    try {
      await smart('http://127.0.0.1:19999/closed-model', { method: 'GET' });
    } catch (err) {
      errMsg = err.message;
    }
    check(calls.join(',') === 'direct', 'loopback bypassed system proxy and did not mask with nodeFetch');
    check(errMsg.includes('ERR_CONNECTION_CLOSED'), 'loopback preserved ERR_CONNECTION_CLOSED');
  }

  // 8. Paid POST safety: HTTP 401/429/500 never retried; slow POST drop (>8s) never retried
  {
    const fake = createFakeSessionModule('PROXY 127.0.0.1:7897');
    let clock = 1000;
    let systemCalls = 0;
    let directCalls = 0;
    const smart = createSmartElectronFetch({
      session: fake.session,
      now: () => clock,
      systemFetch: async (url) => {
        systemCalls += 1;
        if (url.includes('/status-500')) return jsonResponse(500, { error: 'upstream' });
        clock += 12000; // simulate slow generation that already reached upstream
        throw new Error('net::ERR_CONNECTION_CLOSED');
      },
      directFetch: async () => { directCalls += 1; return jsonResponse(200, {}); },
      nodeFetch: async () => { directCalls += 1; return jsonResponse(200, {}); },
    });
    const r500 = await smart('https://paid.example/status-500', { method: 'POST', body: Buffer.from('{}') });
    check(r500.status === 500 && systemCalls === 1 && directCalls === 0, 'HTTP 500 never retried');

    let threw = false;
    try {
      await smart('https://paid.example/slow-gen', { method: 'POST', body: Buffer.from('{}') });
    } catch {
      threw = true;
    }
    check(threw && directCalls === 0, 'slow POST connection drop (>8s) never retried to avoid duplicate billing');
  }

  // 9. End-to-end createNetworkProxy integration: VPN failure -> direct success AND total failure -> 502 desktop_network_error
  {
    const fake = createFakeSessionModule('PROXY 127.0.0.1:7897');
    const smart = createSmartElectronFetch({
      session: fake.session,
      systemFetch: async (url) => {
        if (url.includes('dead.example')) throw new Error('net::ERR_TUNNEL_CONNECTION_FAILED');
        throw new Error('net::ERR_PROXY_CONNECTION_FAILED');
      },
      directFetch: async (url) => {
        if (url.includes('dead.example')) throw new Error('net::ERR_CONNECTION_REFUSED');
        return jsonResponse(200, { ok: true, recovered: true });
      },
      nodeFetch: async () => {
        throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      },
    });
    const token = 'test-token-vpn';
    let port = 0;
    let proxy;
    const server = http.createServer((req, res) => {
      if (!proxy.handle(req, res)) { res.writeHead(404); res.end(); }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
    const origin = `http://127.0.0.1:${port}`;
    proxy = createNetworkProxy({ origin, token, fetch: smart, version: '0.20.90' });

    try {
      const okRes = await fetch(`${proxy.proxyUrl}/https://relay.example/v1/models`, {
        headers: { origin },
      });
      const okJson = await okRes.json();
      check(okRes.status === 200 && okJson.recovered === true, 'E2E proxy recovered from VPN proxy failure via direct');

      const failRes = await fetch(`${proxy.proxyUrl}/https://dead.example/v1/models`, {
        headers: { origin },
      });
      const failJson = await failRes.json();
      check(failRes.status === 502 && failJson.error.type === 'desktop_network_error', 'E2E total failure returns 502 desktop_network_error');
      check(failJson.error.code === 'ERR_TUNNEL_CONNECTION_FAILED', 'preserves clearest ERR_* code when all routes fail');
    } finally {
      server.close();
    }
  }

  console.log(`ALL ${passed} DESKTOP VPN NETWORK ASSERTIONS PASSED!`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
