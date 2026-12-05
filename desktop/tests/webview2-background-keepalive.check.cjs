const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, writeFileSync, copyFileSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');

// Compile the production host with a local-only WinForms driver; no app profiles or live pages.
const checks = join(__dirname, '..', '.checks');
mkdirSync(checks, { recursive: true });
const dir = mkdtempSync(join(checks, 'wv2-keepalive-'));
const host = join(__dirname, '..', 'webview2-host');
const fixture = join(dir, 'Fixture.cs');
const exe = join(dir, 'Fixture.exe');
writeFileSync(fixture, String.raw`using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;
namespace BlinkFlowWebView2Host {
    sealed class FixtureOwner : Form {
        protected override bool ShowWithoutActivation { get { return true; } }
    }
    static class KeepAliveFixture {
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint command);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
        [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
        [STAThread] static void Main(string[] args) {
            NativeMethods.SetProcessDpiAwarenessContext(NativeMethods.DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            using (var io = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true })
            using (var input = new StreamReader(Console.OpenStandardInput()))
            using (var owner = new FixtureOwner { StartPosition = FormStartPosition.Manual, Bounds = new Rectangle(SystemInformation.VirtualScreen.Left - 1600, 0, 960, 720) })
            using (var host = new HostForm(owner.Handle, args[0], args[0], args[0], io)) {
                var json = new JavaScriptSerializer();
                var loaded = new Dictionary<string, TabState>();
                var loads = new Dictionary<string, int>();
                var expectedFocus = GetForegroundWindow();
                var focusChanged = false;
                var activated = 0;
                owner.Show();
                var handle = host.Handle;
                var timer = new System.Windows.Forms.Timer { Interval = 20 };
                timer.Tick += (s, e) => { focusChanged |= GetForegroundWindow() != expectedFocus; };
                timer.Start();
                var reader = new Thread(() => {
                    string line;
                    while ((line = input.ReadLine()) != null) {
                        string command = line;
                        host.BeginInvoke((Action)(() => {
                            var msg = json.Deserialize<Dictionary<string, object>>(command);
                            string method = (string)msg["method"];
                            if (!method.StartsWith("fixture")) { host.DispatchCommand(command); return; }
                            object result = null;
                            try {
                                var p = (Dictionary<string, object>)msg["params"];
                                if (method == "fixtureLoad") {
                                    string tabId = (string)p["tabId"];
                                    var tab = host.GetTabsForTest().Single(t => t.TabId == tabId);
                                    loaded.Add(tabId, tab);
                                    loads.Add(tabId, 0);
                                    tab.Window.Activated += (o,n) => activated++;
                                    tab.Control.CoreWebView2.NavigationCompleted += (o,n) => {
                                        loads[tabId]++;
                                        io.WriteLine(json.Serialize(new { @event = "fixtureLoaded", tabId, ok = n.IsSuccess }));
                                    };
                                    tab.Control.CoreWebView2.Navigate("about:blank");
                                } else if (method == "fixtureOwner") {
                                    bool minimize = (bool)p["minimized"];
                                    owner.WindowState = minimize ? FormWindowState.Minimized : FormWindowState.Normal;
                                    // Restoring the owner explicitly represents a user action; the
                                    // OS may focus it. Watch the subsequent host transition separately.
                                    if (!minimize) { expectedFocus = GetForegroundWindow(); focusChanged = false; }
                                } else {
                                    focusChanged |= GetForegroundWindow() != expectedFocus;
                                    result = new {
                                        owner = owner.Handle.ToInt64(), minimized = owner.WindowState == FormWindowState.Minimized && NativeMethods.IsIconic(owner.Handle),
                                        foregroundUnchanged = !focusChanged, activated, virtualLeft = SystemInformation.VirtualScreen.Left,
                                        tabs = loaded.Select(entry => {
                                            var tab = entry.Value;
                                            bool disposed = tab.Window.IsDisposed;
                                            var hwnd = disposed ? IntPtr.Zero : tab.Window.Handle;
                                            var rect = new Rect();
                                            if (!disposed) GetWindowRect(hwnd, out rect);
                                            return new { id = entry.Key, hwnd = hwnd.ToInt64(), mode = tab.LayoutMode.ToString(), disposed,
                                                controlDisposed = tab.Control.IsDisposed, attached = tab.Control.Parent == tab.Window, owner = GetWindow(hwnd, 4).ToInt64(),
                                                visible = NativeMethods.IsWindowVisible(hwnd), iconic = NativeMethods.IsIconic(hwnd), focused = tab.FocusEmulated,
                                                bounds = new { x = rect.Left, y = rect.Top, width = rect.Right - rect.Left, height = rect.Bottom - rect.Top }, loads = loads[entry.Key] };
                                        }).ToArray()
                                    };
                                }
                                io.WriteLine(json.Serialize(new { id = msg["id"], ok = true, result }));
                            } catch (Exception ex) { io.WriteLine(json.Serialize(new { id = msg["id"], ok = false, error = ex.Message })); }
                        }));
                    }
                }) { IsBackground = true };
                reader.Start();
                Application.Run();
            }
        }
    }
}
`);
const dlls = ['WebView2Loader.dll', 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll'];
for (const name of dlls) copyFileSync(join(host, 'bin', name), join(dir, name));
execFileSync('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe', ['/nologo', '/target:winexe', '/platform:x64', '/main:BlinkFlowWebView2Host.KeepAliveFixture', '/out:' + exe,
    ...dlls.slice(1).map(name => '/r:' + join(dir, name)), '/r:System.Net.Http.dll', '/r:System.Web.Extensions.dll', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', join(host, 'Program.cs'), fixture], { stdio: 'inherit' });
const child = spawn(exe, [dir], { windowsHide: true });
const pending = new Map(), loads = new Map();
let id = 0;
const lines = createInterface({ input: child.stdout });
lines.on('line', line => {
    const msg = JSON.parse(line);
    if (msg.event === 'fixtureLoaded') loads.get(msg.tabId)?.(msg.ok);
    else pending.get(msg.id)?.(msg);
});
function rpc(method, params = {}) {
    return new Promise((resolve, reject) => {
        const key = String(++id);
        const timer = setTimeout(() => { pending.delete(key); reject(new Error('WebView2 fixture timed out: ' + method)); }, 20000);
        pending.set(key, msg => {
            clearTimeout(timer); pending.delete(key);
            if (msg.ok) resolve(msg.result); else reject(new Error(msg.error));
        });
        child.stdin.write(JSON.stringify({ id: key, method, params }) + '\n');
    });
}
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=';
const image = join(dir, 'fixture.png');
writeFileSync(image, Buffer.from(png, 'base64'));
const tabs = ['tabA', 'tabB', 'tabC'];
const active = (tabId, active) => rpc('setTaskActive', { tabId, active });
const evalPage = (tabId, script) => rpc('eval', { tabId, script });
const cdp = (tabId, action, args) => rpc('cdpInput', { tabId, action, ...args });
const layout = (visible, activeTabId = 'tabA', ownerMinimized = false, bounds) => rpc('setLayout', { visible, activeTabId, ownerMinimized, bounds });
const state = () => rpc('fixtureState');
const bounds = { x: 0, y: 120, width: 920, height: 680 };
let sequence = 0;
async function verifyPage(tabId) {
    const value = tabId + '-' + ++sequence;
    await evalPage(tabId, `(() => {
        document.body.innerHTML = '<button>Click</button><input id="text"><input id="file" type="file" accept="image/*">';
        window.clicks = []; window.filesChanged = [];
        document.querySelector('button').onclick = e => { clicks.push(e.isTrusted); document.getElementById('text').focus(); };
        document.getElementById('file').onchange = e => filesChanged.push([e.isTrusted,e.target.files.length]);
        return true;
    })()`);
    const activity = await evalPage(tabId, `(async () => {
        const image = new Image(); document.body.append(image); image.src = 'data:image/png;base64,${png}';
        const t = performance.now(); let raf = 0, running = true;
        requestAnimationFrame(function tick() { raf++; if (running) requestAnimationFrame(tick); });
        const [frames, average] = await Promise.all([
            new Promise(resolve => setTimeout(() => { running = false; resolve(raf); }, 500)),
            (async () => { const start = performance.now(); for (let i=0;i<5;i++) await new Promise(resolve => setTimeout(resolve,20)); return (performance.now()-start)/5; })()
        ]);
        const rect = document.querySelector('button').getBoundingClientRect();
        return { frames, average, time: performance.now()-t, visible: document.visibilityState, hidden: document.hidden, focus: document.hasFocus(), loaded: image.complete && image.naturalWidth>0, width: rect.width, height: rect.height, x: Math.round(rect.left+rect.width/2), y: Math.round(rect.top+rect.height/2) };
    })()`);
    assert.equal(activity.visible, 'visible', tabId);
    assert.equal(activity.hidden, false, tabId);
    assert.equal(activity.focus, true, tabId);
    assert.ok(activity.frames >= 5 && activity.average < 150 && activity.time < 1000, JSON.stringify({ tabId, ...activity }));
    assert.ok(activity.loaded && activity.width > 0 && activity.height > 0, tabId);
    await cdp(tabId, 'click', { x: activity.x, y: activity.y });
    await cdp(tabId, 'type', { text: value });
    await cdp(tabId, 'set-files', { targetExpr: 'document.getElementById("file")', files: [image] });
    const shot = await cdp(tabId, 'capture-rect', { x: 0, y: 0, width: 120, height: 40 });
    assert.equal(Buffer.from(shot.dataBase64, 'base64').subarray(1, 4).toString(), 'PNG');
    assert.deepEqual(await evalPage(tabId, `({ clicks, value: document.getElementById('text').value, filesChanged })`), { clicks: [true], value, filesChanged: [[true, 1]] });
}
function parked(s, names) {
    assert.ok(s.foregroundUnchanged && s.activated === 0, 'Fixture windows must not steal OS focus');
    for (const id of names) {
        const tab = s.tabs.find(t => t.id === id);
        assert.ok(tab.visible && !tab.iconic && tab.owner === 0 && tab.focused && tab.attached && tab.mode === 'BackgroundParked', JSON.stringify(tab));
        assert.ok(tab.bounds.x + tab.bounds.width < s.virtualLeft);
        assert.equal(tab.bounds.width, 1280); assert.equal(tab.bounds.height, 800);
    }
}
(async () => {
    bounds.x = (await state()).virtualLeft - 1800;
    for (const tabId of tabs) await rpc('openTab', { tabId, profileKey: 'fixture' });
    await layout(true, 'tabA', false, bounds);
    await Promise.all(['tabB', 'tabC'].map(id => active(id, true)));
    await Promise.all(tabs.map(async tabId => {
        const loaded = new Promise(resolve => loads.set(tabId, resolve));
        await rpc('fixtureLoad', { tabId });
        assert.equal(await Promise.race([loaded, delay(20000, false, { ref: false })]), true);
        loads.delete(tabId);
    }));
    const initial = await state();
    assert.ok(initial.tabs[0].visible && initial.tabs[0].owner === initial.owner && initial.tabs[0].mode === 'Foreground');
    parked(initial, ['tabB','tabC']);
    await Promise.all(['tabB','tabC'].map(verifyPage));
    console.log('PASS foreground A + concurrent parked B/C');
    await layout(false);
    const hidden = await state();
    assert.ok(!hidden.tabs[0].visible && hidden.tabs[0].mode === 'HiddenIdle');
    parked(hidden,['tabB','tabC']);
    await Promise.all(['tabB','tabC'].map(verifyPage));
    console.log('PASS closed browser panel, idle A hidden and parked B/C still live');
    await active('tabA',true);
    await layout(true, 'tabA', false, bounds);
    await rpc('fixtureOwner', { minimized: true });
    await layout(false,'tabA',true);
    await delay(1500);
    const minimized = await state();
    assert.equal(minimized.minimized,true);
    parked(minimized,tabs);
    await Promise.all(tabs.map(verifyPage));
    const after = await state();
    assert.equal(after.minimized, true); parked(after, tabs);
    console.log('PASS real minimized owner 1500 ms: all three live and no OS focus stolen');
    await rpc('fixtureOwner',{minimized:false});
    await layout(true,'tabA',false,bounds);
    await Promise.all(tabs.map(id => active(id,false)));
    const restored = await state();
    assert.equal(restored.minimized,false);
    assert.equal(restored.tabs[0].owner, restored.owner);
    assert.deepEqual(restored.tabs[0].bounds, bounds);
    assert.ok(restored.tabs[0].visible && !restored.tabs[0].focused);
    for (const [i, tab] of restored.tabs.entries()) {
        if(i) assert.ok(!tab.visible && !tab.focused && tab.mode === 'HiddenIdle');
        assert.ok(tab.attached && tab.loads === 1 && tab.hwnd === initial.tabs[i].hwnd);
    }
    assert.ok(restored.foregroundUnchanged && restored.activated === 0);
    await rpc('closeTab',{tabId:'tabA'});
    const closed = (await state()).tabs[0];
    assert.ok(closed.disposed && closed.controlDisposed);
    console.log('PASS restore geometry, no reparent/reload, release idle tabs and dispose on close');
})().catch(err => { console.error(err); process.exitCode = 1; }).finally(async () => {
    try { await rpc('shutdown'); } catch { child.kill(); }
    child.stdin.end(); lines.close();
});
