const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, writeFileSync, copyFileSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');

// Compile the production host with a test-only entry point that loads a local fixture.
// This leaves the production HTTPS navigation allowlist and real browser profiles untouched.
const checks = join(__dirname, '..', '..', 'web', '.checks');
mkdirSync(checks, { recursive: true });
const dir = mkdtempSync(join(checks, 'wv2-uploads-'));
const host = join(__dirname, '..', 'webview2-host');
const entry = join(dir, 'Fixture.cs');
const exe = join(dir, 'Fixture.exe');
writeFileSync(entry, String.raw`using System;
using System.IO;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;
namespace BlinkFlowWebView2Host {
    static class Fixture {
        [STAThread] static void Main(string[] args) {
            var io = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true };
            var input = new StreamReader(Console.OpenStandardInput());
            var form = new HostForm(IntPtr.Zero, args[0], args[0], args[0], io);
            var handle = form.Handle;
            var timer = new System.Windows.Forms.Timer { Interval = 30 };
            timer.Tick += (s, e) => {
                foreach (Control control in form.Controls) {
                    var web = control as WebView2;
                    if (web == null || web.CoreWebView2 == null) continue;
                    timer.Stop();
                    web.CoreWebView2.NavigationCompleted += (o, n) => io.WriteLine("{\"event\":\"fixture-loaded\"}");
                    web.CoreWebView2.Navigate("about:blank");
                    break;
                }
            };
            timer.Start();
            var reader = new Thread(() => {
                string line;
                while ((line = input.ReadLine()) != null) form.BeginInvoke((Action<string>)form.DispatchCommand, line);
            }) { IsBackground = true };
            reader.Start();
            Application.Run(form);
        }
    }
}
`);
for (const name of ['WebView2Loader.dll', 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll']) copyFileSync(join(host, 'bin', name), join(dir, name));
execFileSync('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe', ['/nologo', '/target:winexe', '/platform:x64', '/main:BlinkFlowWebView2Host.Fixture', '/out:' + exe,
    ...['Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll'].map(name => '/r:' + join(dir, name)),
    '/r:System.Net.Http.dll', '/r:System.Web.Extensions.dll', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', join(host, 'Program.cs'), entry], { stdio: 'inherit' });
const child = spawn(exe, [dir], { windowsHide: true });
let loaded;
const fixtureLoaded = new Promise(resolve => { loaded = resolve; });
let id = 0;
const pending = new Map();
const lines = createInterface({ input: child.stdout });
lines.on('line', line => {
    const msg = JSON.parse(line);
    if (msg.event === 'fixture-loaded') loaded();
    pending.get(msg.id)?.(msg);
});
function rpc(method, params = {}) {
    return new Promise((resolve, reject) => {
        const key = String(++id);
        const timer = setTimeout(() => { pending.delete(key); reject(new Error('WebView2 fixture timed out: ' + method)); }, 20000);
        pending.set(key, msg => {
            clearTimeout(timer);
            pending.delete(key);
            if (msg.ok) resolve(msg.result); else reject(new Error(msg.error));
        });
        child.stdin.write(JSON.stringify({ id: key, method, params }) + '\n');
    });
}
const files = [1, 2, 3].map(i => {
    const path = join(dir, `ref-${i}.png`);
    writeFileSync(path, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=', 'base64'));
    return path;
});
(async () => {
    const tabId = 'local-upload-fixture';
    await rpc('openTab', { tabId, profileKey: 'fixture' });
    await rpc('setTaskActive', { tabId, active: true });
    const timer = AbortSignal.timeout(20000);
    await Promise.race([fixtureLoaded, new Promise((_, reject) => timer.addEventListener('abort', () => reject(new Error('WebView2 fixture did not load'))))]);
    const evaluate = script => rpc('eval', { tabId, script });
    for (const target of [{ targetExpr: 'document.querySelector("#file")' }, { targetExpr: 'null', selector: '#file' }]) {
      for (const count of [1, 3]) {
        await evaluate(`(() => {
            document.body.innerHTML = '<input id="file" type="file" multiple accept="image/*">';
            window.events = [];
            const el = document.getElementById('file');
            for (const type of ['input', 'change']) el.addEventListener(type, ev => events.push([type, ev.isTrusted, el.files.length]));
            return true;
        })()`);
        await rpc('cdpInput', { tabId, action: 'set-files', files: files.slice(0, count), ...target });
        const events = await evaluate('window.events');
        console.log(target.targetExpr, JSON.stringify(events));
        assert.deepEqual(events, [['input', true, count], ['change', true, count]]);
      }
    }
    const p = await evaluate(`(() => {
        document.body.innerHTML = '<textarea>local draft</textarea><button type="button" data-testid="chat-submit">Send</button>';
        const b = document.querySelector('button'); window.clicks = [];
        b.addEventListener('click', e => clicks.push(e.isTrusted));
        const r = b.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`);
    await rpc('cdpInput', { tabId, action: 'click', ...p });
    assert.deepEqual(await evaluate('window.clicks'), [true]);
    console.log('WebView2 dispatched exactly one trusted Send click');
})().catch(err => { console.error(err); process.exitCode = 1; }).finally(async () => {
    try { await rpc('shutdown'); } catch { child.kill(); }
    child.stdin.end();
    lines.close();
});
