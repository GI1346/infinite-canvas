using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace BlinkFlowWebView2Host
{
    static class NativeMethods
    {
        public const int WS_CLIPCHILDREN = 0x02000000;
        public const int WS_CLIPSIBLINGS = 0x04000000;
        public const int WS_POPUP = unchecked((int)0x80000000);
        public const int WS_CAPTION = 0x00C00000;
        public const int WS_THICKFRAME = 0x00040000;
        public const int WS_EX_TOOLWINDOW = 0x00000080;
        public const int GWLP_HWNDPARENT = -8;
        public const int SW_HIDE = 0;
        public const int SW_SHOWNA = 8;
        public const int SW_SHOWNOACTIVATE = 4;
        public const uint SWP_NOACTIVATE = 0x0010;
        public const uint SWP_SHOWWINDOW = 0x0040;
        public const uint SWP_NOZORDER = 0x0004;
        public static readonly IntPtr HWND_TOP = IntPtr.Zero;
        public static readonly IntPtr HWND_BOTTOM = new IntPtr(1);
        public static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);

        [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)]
        public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr hWnd);
    }

    sealed class TabHostForm : Form
    {
        public TabHostForm()
        {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            MinimizeBox = MaximizeBox = ControlBox = false;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.FromArgb(20, 23, 28);
            Bounds = new Rectangle(0, 0, 1280, 800);
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                // Borderless owned tool popup: stays strictly above Electron's DirectComposition GPU surface,
                // tracks owner Z-order on Alt+Tab/minimize, and never shows a duplicate taskbar icon.
                cp.Style = (cp.Style | NativeMethods.WS_POPUP | NativeMethods.WS_CLIPCHILDREN | NativeMethods.WS_CLIPSIBLINGS)
                    & ~(NativeMethods.WS_CAPTION | NativeMethods.WS_THICKFRAME);
                cp.ExStyle |= NativeMethods.WS_EX_TOOLWINDOW;
                return cp;
            }
        }

    }

    enum TabLayoutMode { HiddenIdle, Foreground, BackgroundParked }

    sealed class TabState
    {
        public string TabId;
        public string SiteId;
        public string ProfileKey;
        public string ChannelSite = "";
        public string ChannelProfileId = "";
        public WebView2 Control;
        public TabHostForm Window;
        public TabLayoutMode LayoutMode;
        public IntPtr AppliedOwner;
        public Rectangle LastAppliedRect;
        public bool FocusEmulated;
        public Task FocusUpdate = Task.FromResult(true);
        public CoreWebView2Environment Env;
        public bool Ready;
        public Task ReadyTask;
        public string LastUrl = "";
        public string LastTitle = "";
        public bool IsLoading;
        public bool CanGoBack;
        public bool CanGoForward;
        public double ZoomFactor = 1.0;
        public int ActiveTasks;
    }

    sealed class PendingDownload
    {
        public string CaptureId;
        public string TabId;
        public bool Claimed;
    }

    sealed class CachedMedia
    {
        public string MimeType;
        public byte[] Bytes;
    }

    sealed class HostForm : Form
    {
        private readonly IntPtr _parentHwnd;
        private readonly string _webBrowserRoot;
        private readonly string _tempDownloadRoot;
        private readonly string _userDownloadsRoot;
        private readonly string _channelProfilesRoot;
        private readonly string _channelDownloadsRoot;
        private readonly StreamWriter _stdout;
        private readonly object _stdoutLock = new object();
        private readonly object _mediaCacheLock = new object();
        private readonly Dictionary<string, CachedMedia> _mediaCache = new Dictionary<string, CachedMedia>(StringComparer.Ordinal);
        private readonly LinkedList<string> _mediaCacheOrder = new LinkedList<string>();
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        private readonly Dictionary<string, TabState> _tabs = new Dictionary<string, TabState>(StringComparer.Ordinal);
        private readonly Dictionary<string, WebView2> _cookieProbes = new Dictionary<string, WebView2>(StringComparer.Ordinal);
        private readonly Dictionary<string, Task<CoreWebView2Environment>> _envTasks = new Dictionary<string, Task<CoreWebView2Environment>>(StringComparer.Ordinal);
        private readonly List<Form> _popups = new List<Form>();
        private readonly List<PendingDownload> _pendingDownloads = new List<PendingDownload>();

        private bool _layoutVisible;
        private bool _ownerMinimized;
        private const string WebView2BrowserArgs = "--disable-quic --disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,ThrottleDisplayNoneAndVisibilityNoneCrossOriginIframes";
        private string _activeTabId = "";
        private Rectangle _layoutBounds = new Rectangle(0, 0, 1280, 800);

        private static readonly string[] OAuthHosts = new string[]
        {
            "accounts.google.com",
            "accounts.youtube.com",
            "appleid.apple.com",
            "auth0.com",
            "auth.openai.com",
            "login.microsoftonline.com",
            "login.live.com",
            "github.com",
            "x.com",
            "twitter.com",
            "accounts.x.ai",
            "sso.doubao.com",
            "passport.doubao.com",
            "passport.douyin.com",
            "open.weixin.qq.com",
            "graph.qq.com",
            "oauth.bytedance.com",
            "sso.bytedance.com",
            "open.feishu.cn",
            "ptlogin2.qq.com",
            "xui.ptlogin2.qq.com",
            "ssl.ptlogin2.qq.com"
        };

        public HostForm(IntPtr parentHwnd, string webBrowserRoot, string tempDownloadRoot, string userDownloadsRoot, string channelProfilesRoot, string channelDownloadsRoot, StreamWriter stdout)
        {
            _parentHwnd = parentHwnd;
            _webBrowserRoot = webBrowserRoot;
            _tempDownloadRoot = tempDownloadRoot;
            _userDownloadsRoot = userDownloadsRoot;
            _channelProfilesRoot = channelProfilesRoot;
            _channelDownloadsRoot = channelDownloadsRoot;
            _stdout = stdout;

            Directory.CreateDirectory(_webBrowserRoot);
            Directory.CreateDirectory(_tempDownloadRoot);
            Directory.CreateDirectory(_userDownloadsRoot);
            Directory.CreateDirectory(_channelProfilesRoot);
            Directory.CreateDirectory(_channelDownloadsRoot);

            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.FromArgb(20, 23, 28);
            Bounds = new Rectangle(0, 0, 1280, 800);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            NativeMethods.ShowWindow(Handle, NativeMethods.SW_HIDE);
            EmitEvent("ready", new Dictionary<string, object> { { "engine", "webview2" } });
        }

        public void WriteJsonLine(object payload)
        {
            string line = _json.Serialize(payload);
            lock (_stdoutLock)
            {
                _stdout.WriteLine(line);
                _stdout.Flush();
            }
        }

        private void EmitEvent(string name, object payload)
        {
            WriteJsonLine(new Dictionary<string, object>
            {
                { "event", name },
                { "payload", payload }
            });
        }

        private void EmitTabEvent(TabState tab, string type)
        {
            EmitEvent("tab-event", new Dictionary<string, object>
            {
                { "type", type },
                { "tab", SnapshotTab(tab) }
            });
        }

        private Dictionary<string, object> SnapshotTab(TabState tab)
        {
            return new Dictionary<string, object>
            {
                { "tabId", tab.TabId },
                { "siteId", tab.SiteId ?? "" },
                { "profileKey", tab.ProfileKey },
                { "url", tab.LastUrl ?? "" },
                { "title", tab.LastTitle ?? "" },
                { "isLoading", tab.IsLoading },
                { "canGoBack", tab.CanGoBack },
                { "canGoForward", tab.CanGoForward },
                { "zoomFactor", tab.ZoomFactor },
                { "activeTasks", tab.ActiveTasks },
                { "visible", tab.LayoutMode == TabLayoutMode.Foreground && NativeMethods.IsWindowVisible(tab.Window.Handle) }
            };
        }

        private static string GetString(Dictionary<string, object> dict, string key, string fallback)
        {
            object val;
            if (dict != null && dict.TryGetValue(key, out val) && val != null)
            {
                return Convert.ToString(val);
            }
            return fallback;
        }

        private static bool GetBool(Dictionary<string, object> dict, string key, bool fallback)
        {
            object val;
            if (dict != null && dict.TryGetValue(key, out val) && val != null)
            {
                try { return Convert.ToBoolean(val); } catch { }
            }
            return fallback;
        }

        private static int GetInt(Dictionary<string, object> dict, string key, int fallback)
        {
            object val;
            if (dict != null && dict.TryGetValue(key, out val) && val != null)
            {
                try { return Convert.ToInt32(val); } catch { }
            }
            return fallback;
        }

        private static double GetDouble(Dictionary<string, object> dict, string key, double fallback)
        {
            object val;
            if (dict != null && dict.TryGetValue(key, out val) && val != null)
            {
                try { return Convert.ToDouble(val); } catch { }
            }
            return fallback;
        }

        private static string SanitizeProfileKey(string raw)
        {
            string input = (raw ?? "default").Trim().ToLowerInvariant();
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < input.Length && sb.Length < 64; i++)
            {
                char ch = input[i];
                if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-')
                {
                    sb.Append(ch);
                }
                else
                {
                    sb.Append('_');
                }
            }
            string clean = sb.ToString();
            if (string.IsNullOrEmpty(clean) || clean == "." || clean == "..") return "default";
            return clean;
        }

        private static string SanitizeFilename(string name, string fallback)
        {
            string baseName = Path.GetFileName(string.IsNullOrEmpty(name) ? fallback : name);
            if (string.IsNullOrEmpty(baseName)) baseName = fallback;
            char[] invalid = Path.GetInvalidFileNameChars();
            for (int i = 0; i < invalid.Length; i++)
            {
                baseName = baseName.Replace(invalid[i], '_');
            }
            baseName = baseName.Trim();
            if (string.IsNullOrEmpty(baseName) || baseName == "." || baseName == "..") return fallback;
            return baseName.Length > 140 ? baseName.Substring(0, 140) : baseName;
        }

        private static bool IsAllowedPublicHttpsUrl(string rawUrl)
        {
            Uri uri;
            if (!Uri.TryCreate((rawUrl ?? "").Trim(), UriKind.Absolute, out uri)) return false;
            if (!string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase)) return false;
            if (!string.IsNullOrEmpty(uri.UserInfo)) return false;
            string host = (uri.Host ?? "").Trim().ToLowerInvariant();
            if (string.IsNullOrEmpty(host) || host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "0.0.0.0"
                || host.EndsWith(".local") || host.EndsWith(".localhost"))
            {
                return false;
            }
            IPAddress ip;
            if (IPAddress.TryParse(host, out ip))
            {
                byte[] b = ip.GetAddressBytes();
                if (b.Length == 4)
                {
                    if (b[0] == 127 || b[0] == 10 || (b[0] == 192 && b[1] == 168) || (b[0] == 169 && b[1] == 254)
                        || (b[0] == 172 && b[1] >= 16 && b[1] <= 31))
                    {
                        return false;
                    }
                }
            }
            return true;
        }

        private static bool IsOAuthUrl(string rawUrl)
        {
            Uri uri;
            if (!Uri.TryCreate((rawUrl ?? "").Trim(), UriKind.Absolute, out uri)) return false;
            string host = (uri.Host ?? "").Trim().ToLowerInvariant();
            for (int i = 0; i < OAuthHosts.Length; i++)
            {
                string allowed = OAuthHosts[i];
                if (host == allowed || host.EndsWith("." + allowed)) return true;
            }
            return false;
        }

        private static string ResolveStorageProfileKey(string raw)
        {
            string safe = SanitizeProfileKey(raw);
            if (safe == "default" || safe.EndsWith("-default", StringComparison.Ordinal))
            {
                return "default";
            }
            return safe;
        }

        private bool _defaultCookiesMigrated;
        private Task _defaultCookiesMigrationTask;

        private async Task MigrateLegacyDefaultCookiesIfNeededAsync(CoreWebView2 targetCore)
        {
            if (_defaultCookiesMigrated || targetCore == null) return;
            if (_defaultCookiesMigrationTask != null)
            {
                await _defaultCookiesMigrationTask;
                return;
            }
            _defaultCookiesMigrationTask = MigrateLegacyDefaultCookiesCoreAsync(targetCore.CookieManager);
            await _defaultCookiesMigrationTask;
        }

        private async Task MigrateLegacyDefaultCookiesCoreAsync(CoreWebView2CookieManager targetCm)
        {
            try
            {
                string[] dirs = Directory.GetDirectories(_webBrowserRoot, "wv2-*-default");
                foreach (string legacyDir in dirs)
                {
                    string marker = Path.Combine(legacyDir, ".migrated-to-default");
                    string ebWebView = Path.Combine(legacyDir, "EBWebView");
                    if (File.Exists(marker) || !Directory.Exists(ebWebView)) continue;

                    WebView2 probeWv = null;
                    try
                    {
                        CoreWebView2EnvironmentOptions opts = new CoreWebView2EnvironmentOptions(WebView2BrowserArgs);
                        CoreWebView2Environment legacyEnv = await CoreWebView2Environment.CreateAsync(null, legacyDir, opts);
                        probeWv = new WebView2();
                        probeWv.Bounds = new Rectangle(0, 0, 80, 80);
                        probeWv.Visible = false;
                        Controls.Add(probeWv);
                        await probeWv.EnsureCoreWebView2Async(legacyEnv);
                        IList<CoreWebView2Cookie> oldCookies = await probeWv.CoreWebView2.CookieManager.GetCookiesAsync("");
                        if (oldCookies != null)
                        {
                            for (int i = 0; i < oldCookies.Count; i++)
                            {
                                CoreWebView2Cookie c = oldCookies[i];
                                if (string.IsNullOrEmpty(c.Name) || string.IsNullOrEmpty(c.Domain)) continue;
                                try
                                {
                                    CoreWebView2Cookie clone = targetCm.CreateCookie(c.Name, c.Value ?? "", c.Domain, string.IsNullOrEmpty(c.Path) ? "/" : c.Path);
                                    clone.IsHttpOnly = c.IsHttpOnly;
                                    clone.IsSecure = c.IsSecure;
                                    clone.SameSite = c.SameSite;
                                    if (!c.IsSession && c.Expires > DateTime.UtcNow)
                                    {
                                        clone.Expires = c.Expires;
                                    }
                                    targetCm.AddOrUpdateCookie(clone);
                                }
                                catch { }
                            }
                        }
                        try { File.WriteAllText(marker, "ok"); } catch { }
                    }
                    catch { }
                    finally
                    {
                        if (probeWv != null)
                        {
                            try { Controls.Remove(probeWv); } catch { }
                            try { probeWv.Dispose(); } catch { }
                        }
                    }
                }
            }
            catch { }
            finally
            {
                _defaultCookiesMigrated = true;
            }
        }

        private Task<CoreWebView2Environment> GetOrCreateChannelEnvAsync(string channelSite, string channelProfileId, string proxyPolicy)
        {
            string safeSite = SanitizeProfileKey(channelSite);
            string safeProfile = SanitizeProfileKey(channelProfileId);
            string envKey = "channel:" + safeSite + ":" + safeProfile;
            Task<CoreWebView2Environment> existing;
            if (_envTasks.TryGetValue(envKey, out existing)) return existing;

            string userDataDir = Path.Combine(_channelProfilesRoot, safeSite, safeProfile);
            Directory.CreateDirectory(userDataDir);
            string extraArgs = WebView2BrowserArgs
                + " --disable-blink-features=AutomationControlled"
                + " --disable-background-timer-throttling"
                + " --disable-renderer-backgrounding"
                + " --disable-backgrounding-occluded-windows"
                + " --disable-features=TrackingProtection3pcd,ThirdPartyStoragePartitioning";
            if (string.Equals(proxyPolicy, "direct", StringComparison.OrdinalIgnoreCase))
            {
                extraArgs += " --no-proxy-server";
            }
            else
            {
                // 海外代理站点（gemini / flow）关闭 QUIC，避免本地代理不转发 UDP 导致 Google 图片/视频 CDN 挂起
                extraArgs += " --disable-quic";
            }
            CoreWebView2EnvironmentOptions opts = new CoreWebView2EnvironmentOptions(extraArgs);
            Task<CoreWebView2Environment> task = CoreWebView2Environment.CreateAsync(null, userDataDir, opts);
            _envTasks[envKey] = task;
            return task;
        }

        private Task<CoreWebView2Environment> GetOrCreateEnvAsync(string profileKey)
        {
            string safe = ResolveStorageProfileKey(profileKey);
            Task<CoreWebView2Environment> existing;
            if (_envTasks.TryGetValue(safe, out existing)) return existing;

            string userDataDir = Path.Combine(_webBrowserRoot, "wv2-" + safe);
            Directory.CreateDirectory(userDataDir);
            CoreWebView2EnvironmentOptions opts = new CoreWebView2EnvironmentOptions(WebView2BrowserArgs);
            Task<CoreWebView2Environment> task = CoreWebView2Environment.CreateAsync(null, userDataDir, opts);
            _envTasks[safe] = task;
            return task;
        }

        // Test entry points are compiled in-process; no test-only RPC is exposed in production.
        internal IEnumerable<TabState> GetTabsForTest() { return _tabs.Values; }
        internal IEnumerable<WebView2> GetTabWebViews()
        {
            foreach (TabState tab in _tabs.Values) yield return tab.Control;
        }

        private static Point ComputeOffscreenOrigin(int slot)
        {
            Rectangle screen = SystemInformation.VirtualScreen;
            return new Point(screen.Left - 3200, screen.Top + (slot % 8) * 48);
        }

        private static async Task SyncTabFocusAsync(TabState tab, Task previous)
        {
            await previous;
            if (!tab.Ready || tab.Control.IsDisposed) return;
            bool enabled = tab.LayoutMode == TabLayoutMode.BackgroundParked;
            if (tab.FocusEmulated == enabled) return;
            try
            {
                await tab.Control.CoreWebView2.CallDevToolsProtocolMethodAsync("Emulation.setFocusEmulationEnabled", enabled ? "{\"enabled\":true}" : "{\"enabled\":false}");
                tab.FocusEmulated = enabled;
            }
            catch { }
        }

        private Task SyncLayoutAsync()
        {
            bool ownerAvailable = !_ownerMinimized && (_parentHwnd == IntPtr.Zero ||
                (NativeMethods.IsWindowVisible(_parentHwnd) && !NativeMethods.IsIconic(_parentHwnd)));
            var focusUpdates = new List<Task>();
            int parkSlot = 0;
            foreach (TabState tab in _tabs.Values)
            {
                if (tab.Window.IsDisposed) continue;
                bool foreground = ownerAvailable && _layoutVisible && tab.TabId == _activeTabId;
                bool parked = !foreground && tab.ActiveTasks > 0;
                var mode = foreground ? TabLayoutMode.Foreground : parked ? TabLayoutMode.BackgroundParked : TabLayoutMode.HiddenIdle;
                IntPtr hwnd = tab.Window.Handle;
                IntPtr owner = foreground ? _parentHwnd : IntPtr.Zero;
                if (owner != tab.AppliedOwner)
                {
                    NativeMethods.SetWindowLongPtr(hwnd, NativeMethods.GWLP_HWNDPARENT, owner);
                    tab.AppliedOwner = owner;
                }
                bool visible = NativeMethods.IsWindowVisible(hwnd);
                if (mode == TabLayoutMode.HiddenIdle)
                {
                    if (tab.Window.Visible) tab.Window.Hide();
                    if (visible) NativeMethods.ShowWindow(hwnd, NativeMethods.SW_HIDE);
                }
                else
                {
                    Rectangle rect = foreground ? _layoutBounds : new Rectangle(ComputeOffscreenOrigin(parkSlot++), new Size(1280, 800));
                    bool iconic = NativeMethods.IsIconic(hwnd);
                    if (!visible || iconic || rect != tab.LastAppliedRect || mode != tab.LayoutMode)
                    {
                        if (iconic) NativeMethods.ShowWindow(hwnd, NativeMethods.SW_SHOWNOACTIVATE);
                        NativeMethods.SetWindowPos(hwnd, foreground ? NativeMethods.HWND_TOP : NativeMethods.HWND_BOTTOM,
                            rect.X, rect.Y, rect.Width, rect.Height, NativeMethods.SWP_NOACTIVATE | NativeMethods.SWP_SHOWWINDOW);
                        if (!tab.Window.Visible)
                        {
                            tab.Window.Show();
                            // WinForms assigns a hidden owner on Show() for non-taskbar forms.
                            NativeMethods.SetWindowLongPtr(hwnd, NativeMethods.GWLP_HWNDPARENT, owner);
                        }
                        NativeMethods.ShowWindow(hwnd, foreground ? NativeMethods.SW_SHOWNA : NativeMethods.SW_SHOWNOACTIVATE);
                        tab.LastAppliedRect = rect;
                    }
                }
                tab.LayoutMode = mode;
                if (tab.Ready && (!tab.FocusUpdate.IsCompleted || tab.FocusEmulated != parked))
                {
                    tab.FocusUpdate = SyncTabFocusAsync(tab, tab.FocusUpdate);
                    focusUpdates.Add(tab.FocusUpdate);
                }
            }
            return Task.WhenAll(focusUpdates);
        }

        private static async Task DisposeTabAsync(TabState tab)
        {
            tab.LayoutMode = TabLayoutMode.HiddenIdle;
            tab.Window.Hide();
            await SyncTabFocusAsync(tab, tab.FocusUpdate);
            tab.Window.Dispose(); // The WebView2 belongs to this form for its whole lifetime.
        }

        private async Task<TabState> EnsureTabAsync(Dictionary<string, object> p)
        {
            string tabId = GetString(p, "tabId", "").Trim();
            if (string.IsNullOrEmpty(tabId)) throw new Exception("缺少标签页 ID");
            string url = GetString(p, "url", "").Trim();
            string siteId = GetString(p, "siteId", "").Trim();
            string profileKey = SanitizeProfileKey(GetString(p, "profileKey", string.IsNullOrEmpty(siteId) ? "default" : (siteId + "-default")));
            string channelSite = GetString(p, "channelSite", "").Trim().ToLowerInvariant();
            string channelProfileId = GetString(p, "channelProfileId", "").Trim();
            string proxyPolicy = GetString(p, "proxyPolicy", "overseas_proxy").Trim().ToLowerInvariant();
            bool activate = GetBool(p, "activate", false);

            ApplyBoundsFromDict(p);

            TabState tab;
            if (!_tabs.TryGetValue(tabId, out tab) || tab.Control == null || tab.Control.IsDisposed)
            {
                CoreWebView2Environment env = !string.IsNullOrEmpty(channelSite)
                    ? await GetOrCreateChannelEnvAsync(channelSite, string.IsNullOrEmpty(channelProfileId) ? (channelSite + "_default") : channelProfileId, proxyPolicy)
                    : await GetOrCreateEnvAsync(profileKey);
                TabHostForm window = new TabHostForm();
                NativeMethods.SetWindowLongPtr(window.Handle, NativeMethods.GWLP_HWNDPARENT, IntPtr.Zero);
                NativeMethods.ShowWindow(window.Handle, NativeMethods.SW_HIDE);
                WebView2 wv = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(20, 23, 28) };
                window.Controls.Add(wv);

                tab = new TabState
                {
                    TabId = tabId,
                    SiteId = siteId,
                    ProfileKey = profileKey,
                    ChannelSite = channelSite,
                    ChannelProfileId = string.IsNullOrEmpty(channelProfileId) ? (channelSite + "_default") : SanitizeProfileKey(channelProfileId),
                    Control = wv,
                    Window = window,
                    Env = env,
                    LastUrl = url
                };
                _tabs[tabId] = tab;

                TaskCompletionSource<bool> tcs = new TaskCompletionSource<bool>();
                tab.ReadyTask = tcs.Task;

                try
                {
                    await wv.EnsureCoreWebView2Async(env);
                    try
                    {
                        // 关闭跟踪防护，放行跨站第三方 Cookie（解决 gemini/flow/豆包/LibTV 跨 CDN 私密图/视频卡模糊占位）
                        if (wv.CoreWebView2 != null && wv.CoreWebView2.Profile != null)
                        {
                            wv.CoreWebView2.Profile.PreferredTrackingPreventionLevel = CoreWebView2TrackingPreventionLevel.None;
                        }
                    }
                    catch { }
                    if (string.Equals(ResolveStorageProfileKey(profileKey), "default", StringComparison.Ordinal))
                    {
                        await MigrateLegacyDefaultCookiesIfNeededAsync(wv.CoreWebView2);
                    }
                    WireTabEvents(tab);
                    tab.Ready = true;
                    await SyncLayoutAsync();
                    tcs.TrySetResult(true);
                }
                catch (Exception ex)
                {
                    tcs.TrySetException(ex);
                    _tabs.Remove(tabId);
                    window.Dispose();
                    throw;
                }

                if (!string.IsNullOrEmpty(url) && IsAllowedPublicHttpsUrl(url))
                {
                    wv.CoreWebView2.Navigate(url);
                }
            }
            else
            {
                if (tab.ReadyTask != null) await tab.ReadyTask;
                if (!string.IsNullOrEmpty(url) && IsAllowedPublicHttpsUrl(url) && string.IsNullOrEmpty(tab.LastUrl))
                {
                    tab.Control.CoreWebView2.Navigate(url);
                }
            }

            if (activate && !_ownerMinimized && (_parentHwnd == IntPtr.Zero || !NativeMethods.IsIconic(_parentHwnd)))
            {
                _activeTabId = tab.TabId;
                _layoutVisible = true;
            }
            await SyncLayoutAsync();
            return tab;
        }

        private void CacheImageBytes(string uri, string mimeType, byte[] data)
        {
            if (string.IsNullOrEmpty(uri) || data == null || data.Length < 4000 || data.Length > 40 * 1024 * 1024) return;
            lock (_mediaCacheLock)
            {
                if (_mediaCache.ContainsKey(uri))
                {
                    _mediaCache[uri] = new CachedMedia { MimeType = mimeType, Bytes = data };
                    return;
                }
                _mediaCache[uri] = new CachedMedia { MimeType = mimeType, Bytes = data };
                _mediaCacheOrder.AddLast(uri);
                while (_mediaCacheOrder.Count > 64)
                {
                    string oldest = _mediaCacheOrder.First.Value;
                    _mediaCacheOrder.RemoveFirst();
                    _mediaCache.Remove(oldest);
                }
            }
        }

        private CachedMedia TryGetCachedImage(string uri)
        {
            if (string.IsNullOrEmpty(uri)) return null;
            lock (_mediaCacheLock)
            {
                CachedMedia item;
                return _mediaCache.TryGetValue(uri, out item) ? item : null;
            }
        }

        private void WireTabEvents(TabState tab)
        {
            CoreWebView2 core = tab.Control.CoreWebView2;
            try { core.MemoryUsageTargetLevel = CoreWebView2MemoryUsageTargetLevel.Normal; } catch { }
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = true;

            if (string.Equals(tab.SiteId, "yuanbao", StringComparison.OrdinalIgnoreCase)
                || (tab.LastUrl ?? "").IndexOf("yuanbao.tencent.com", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                try
                {
                    core.Settings.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";
                    core.AddWebResourceRequestedFilter("https://yuanbao.tencent.com/*", CoreWebView2WebResourceContext.All);
                    core.WebResourceRequested += delegate (object sender, CoreWebView2WebResourceRequestedEventArgs args)
                    {
                        try
                        {
                            if (args == null || args.Request == null || args.Request.Headers == null) return;
                            CoreWebView2HttpRequestHeaders headers = args.Request.Headers;
                            string inst = "";
                            try { inst = headers.GetHeader("X-Instance-ID") ?? ""; } catch { }
                            inst = inst.Trim();
                            if (inst == "1" || inst == "2") headers.SetHeader("X-Instance-ID", "5");
                            string uri = args.Request.Uri ?? "";
                            if (uri.IndexOf("/api/", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                string appVer = "";
                                try { appVer = headers.GetHeader("X-AppVersion") ?? ""; } catch { }
                                if (string.IsNullOrWhiteSpace(appVer))
                                {
                                    string webVer = "";
                                    try { webVer = headers.GetHeader("X-WebVersion") ?? ""; } catch { }
                                    headers.SetHeader("X-AppVersion", string.IsNullOrWhiteSpace(webVer) ? "2.95.1" : webVer.Trim());
                                }
                            }
                        }
                        catch { }
                    };
                }
                catch { }
            }

            // Capture rendered image responses directly from WebView2's own network stack
            // (eliminates CORS / cookie-domain / signed-URL failures on Gemini, ChatGPT, Flow, Grok, Doubao, Yuanbao).
            core.WebResourceResponseReceived += async delegate (object sender, CoreWebView2WebResourceResponseReceivedEventArgs args)
            {
                try
                {
                    if (args == null || args.Request == null || args.Response == null) return;
                    int status = args.Response.StatusCode;
                    if (status < 200 || status >= 300) return;
                    string ct = "";
                    try { ct = args.Response.Headers.GetHeader("Content-Type") ?? ""; } catch { }
                    string mime = ct.Split(';')[0].Trim().ToLowerInvariant();
                    if (!mime.StartsWith("image/") || mime.Contains("svg") || mime.Contains("icon")) return;
                    string reqUri = args.Request.Uri ?? "";
                    if (!reqUri.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) return;
                    using (Stream content = await args.Response.GetContentAsync())
                    {
                        if (content == null) return;
                        using (MemoryStream ms = new MemoryStream())
                        {
                            await content.CopyToAsync(ms);
                            CacheImageBytes(reqUri, mime, ms.ToArray());
                        }
                    }
                }
                catch { }
            };

            core.NavigationStarting += delegate (object sender, CoreWebView2NavigationStartingEventArgs args)
            {
                if (!string.IsNullOrEmpty(args.Uri) && !args.Uri.StartsWith("about:", StringComparison.OrdinalIgnoreCase) && !IsAllowedPublicHttpsUrl(args.Uri))
                {
                    args.Cancel = true;
                    return;
                }
                tab.IsLoading = true;
                tab.LastUrl = args.Uri ?? tab.LastUrl;
                EmitTabEvent(tab, "loading");
            };

            core.NavigationCompleted += delegate (object sender, CoreWebView2NavigationCompletedEventArgs args)
            {
                tab.IsLoading = false;
                tab.LastUrl = core.Source ?? tab.LastUrl;
                tab.LastTitle = core.DocumentTitle ?? tab.LastTitle;
                tab.CanGoBack = core.CanGoBack;
                tab.CanGoForward = core.CanGoForward;
                EmitTabEvent(tab, "navigated");
            };

            core.SourceChanged += delegate (object sender, CoreWebView2SourceChangedEventArgs args)
            {
                tab.LastUrl = core.Source ?? tab.LastUrl;
                tab.CanGoBack = core.CanGoBack;
                tab.CanGoForward = core.CanGoForward;
                EmitTabEvent(tab, "navigated");
            };

            core.DocumentTitleChanged += delegate (object sender, object args)
            {
                tab.LastTitle = core.DocumentTitle ?? tab.LastTitle;
                EmitTabEvent(tab, "title-updated");
            };

            core.HistoryChanged += delegate (object sender, object args)
            {
                tab.CanGoBack = core.CanGoBack;
                tab.CanGoForward = core.CanGoForward;
                EmitTabEvent(tab, "navigated");
            };

            core.NewWindowRequested += async delegate (object sender, CoreWebView2NewWindowRequestedEventArgs args)
            {
                string targetUri = args.Uri ?? "";
                if (!string.IsNullOrEmpty(targetUri) && !targetUri.StartsWith("about:", StringComparison.OrdinalIgnoreCase) && !IsAllowedPublicHttpsUrl(targetUri))
                {
                    args.Handled = true;
                    return;
                }

                if (string.IsNullOrEmpty(targetUri) || targetUri.StartsWith("about:", StringComparison.OrdinalIgnoreCase) || IsOAuthUrl(targetUri))
                {
                    CoreWebView2Deferral deferral = args.GetDeferral();
                    try
                    {
                        Form popup = new Form();
                        popup.Text = "账号登录授权";
                        popup.Width = 560;
                        popup.Height = 740;
                        popup.StartPosition = FormStartPosition.CenterScreen;
                        WebView2 popupWv = new WebView2();
                        popupWv.Dock = DockStyle.Fill;
                        popup.Controls.Add(popupWv);
                        _popups.Add(popup);
                        popup.FormClosed += delegate
                        {
                            _popups.Remove(popup);
                            try { popupWv.Dispose(); } catch { }
                        };
                        popup.Show();
                        await popupWv.EnsureCoreWebView2Async(tab.Env);
                        popupWv.CoreWebView2.WindowCloseRequested += delegate
                        {
                            try { popup.Close(); } catch { }
                        };
                        args.NewWindow = popupWv.CoreWebView2;
                        args.Handled = true;
                    }
                    catch
                    {
                        args.Handled = true;
                    }
                    finally
                    {
                        deferral.Complete();
                    }
                }
                else
                {
                    args.Handled = true;
                    try { core.Navigate(targetUri); } catch { }
                }
            };

            core.DownloadStarting += delegate (object sender, CoreWebView2DownloadStartingEventArgs args)
            {
                string rawName = SanitizeFilename(Path.GetFileName(args.ResultFilePath ?? ""), "web-download.bin");
                PendingDownload pending = ClaimPendingDownload(tab.TabId);
                if (pending != null)
                {
                    string dest = Path.Combine(_tempDownloadRoot, Guid.NewGuid().ToString("N") + "-" + rawName);
                    args.ResultFilePath = dest;
                    args.Handled = true;
                    CoreWebView2DownloadOperation op = args.DownloadOperation;
                    op.StateChanged += delegate
                    {
                        if (op.State == CoreWebView2DownloadState.Completed)
                        {
                            EmitEvent("download-done", new Dictionary<string, object>
                            {
                                { "captureId", pending.CaptureId },
                                { "ok", true },
                                { "filePath", dest },
                                { "filename", rawName },
                                { "mimeType", op.MimeType ?? "" }
                            });
                        }
                        else if (op.State == CoreWebView2DownloadState.Interrupted)
                        {
                            try { if (File.Exists(dest)) File.Delete(dest); } catch { }
                            EmitEvent("download-done", new Dictionary<string, object>
                            {
                                { "captureId", pending.CaptureId },
                                { "ok", false },
                                { "error", "下载中断：" + op.InterruptReason.ToString() }
                            });
                        }
                    };
                    return;
                }

                // Channel Canvas tab download: save with unique filename (never overwrite) and notify batch aggregator.
                if (!string.IsNullOrEmpty(tab.ChannelSite))
                {
                    Directory.CreateDirectory(_channelDownloadsRoot);
                    string chNameOnly = Path.GetFileNameWithoutExtension(rawName);
                    string chExt = Path.GetExtension(rawName);
                    string chDest = Path.Combine(_channelDownloadsRoot, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + "-" + rawName);
                    int chIdx = 1;
                    while (File.Exists(chDest))
                    {
                        chDest = Path.Combine(_channelDownloadsRoot, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + "-" + chNameOnly + "-" + (chIdx++) + chExt);
                    }
                    args.ResultFilePath = chDest;
                    args.Handled = true;
                    CoreWebView2DownloadOperation chOp = args.DownloadOperation;
                    chOp.StateChanged += delegate
                    {
                        if (chOp.State == CoreWebView2DownloadState.Completed)
                        {
                            EmitEvent("channel-download-completed", new Dictionary<string, object>
                            {
                                { "tabId", tab.TabId },
                                { "site", tab.ChannelSite },
                                { "profileId", tab.ChannelProfileId },
                                { "filePath", chDest },
                                { "filename", rawName },
                                { "mimeType", chOp.MimeType ?? "" }
                            });
                        }
                    };
                    return;
                }

                // Manual user download -> BlinkFlowData/Downloads
                Directory.CreateDirectory(_userDownloadsRoot);
                string nameOnly = Path.GetFileNameWithoutExtension(rawName);
                string ext = Path.GetExtension(rawName);
                string finalDest = Path.Combine(_userDownloadsRoot, rawName);
                int idx = 1;
                while (File.Exists(finalDest))
                {
                    finalDest = Path.Combine(_userDownloadsRoot, nameOnly + " (" + (idx++) + ")" + ext);
                }
                args.ResultFilePath = finalDest;
            };
        }

        private PendingDownload ClaimPendingDownload(string tabId)
        {
            for (int i = 0; i < _pendingDownloads.Count; i++)
            {
                PendingDownload item = _pendingDownloads[i];
                if (!item.Claimed && (string.IsNullOrEmpty(item.TabId) || string.Equals(item.TabId, tabId, StringComparison.Ordinal)))
                {
                    item.Claimed = true;
                    _pendingDownloads.RemoveAt(i);
                    return item;
                }
            }
            return null;
        }

        private void ApplyBoundsFromDict(Dictionary<string, object> p)
        {
            object boundsObj;
            if (p == null || !p.TryGetValue("bounds", out boundsObj)) return;
            Dictionary<string, object> b = boundsObj as Dictionary<string, object>;
            if (b == null) return;
            int x = GetInt(b, "x", _layoutBounds.X);
            int y = GetInt(b, "y", _layoutBounds.Y);
            int w = GetInt(b, "width", _layoutBounds.Width);
            int h = GetInt(b, "height", _layoutBounds.Height);
            if (w >= 80 && h >= 80)
            {
                _layoutBounds = new Rectangle(x, y, w, h);
            }
        }

        private async Task<TabState> RequireTabReadyAsync(string tabId)
        {
            TabState tab;
            if (!_tabs.TryGetValue(tabId, out tab) || tab.Control == null || tab.Control.IsDisposed)
            {
                throw new Exception("标签页不存在或已关闭");
            }
            if (tab.ReadyTask != null) await tab.ReadyTask;
            if (tab.Control.CoreWebView2 == null) throw new Exception("WebView2 尚未就绪");
            return tab;
        }

        private async Task<object> HandleEvalAsync(Dictionary<string, object> p)
        {
            string tabId = GetString(p, "tabId", "");
            string script = GetString(p, "script", "");
            TabState tab = await RequireTabReadyAsync(tabId);
            string wrapped = "(async () => { return (" + script + "); })()";
            string cdpParams = _json.Serialize(new Dictionary<string, object>
            {
                { "expression", wrapped },
                { "awaitPromise", true },
                { "returnByValue", true },
                { "userGesture", true }
            });
            string raw = await tab.Control.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.evaluate", cdpParams);
            Dictionary<string, object> parsed = _json.Deserialize<Dictionary<string, object>>(raw);
            if (parsed != null && parsed.ContainsKey("exceptionDetails") && parsed["exceptionDetails"] != null)
            {
                string msg = "脚本执行异常";
                Dictionary<string, object> details = parsed["exceptionDetails"] as Dictionary<string, object>;
                if (details != null)
                {
                    Dictionary<string, object> exc = details.ContainsKey("exception") ? details["exception"] as Dictionary<string, object> : null;
                    if (exc != null && exc.ContainsKey("description") && exc["description"] != null) msg = Convert.ToString(exc["description"]);
                    else if (details.ContainsKey("text") && details["text"] != null) msg = Convert.ToString(details["text"]);
                }
                throw new Exception(msg);
            }
            if (parsed != null && parsed.ContainsKey("result"))
            {
                Dictionary<string, object> res = parsed["result"] as Dictionary<string, object>;
                if (res != null && res.ContainsKey("value")) return res["value"];
            }
            return null;
        }

        private static bool TryGetKeySpec(string rawKey, out string key, out string code, out int vk, out string charText)
        {
            key = "";
            code = "";
            vk = 0;
            charText = null;
            if (rawKey == "Enter") { key = "Enter"; code = "Enter"; vk = 13; charText = "\r"; return true; }
            if (rawKey == "Escape") { key = "Escape"; code = "Escape"; vk = 27; return true; }
            if (rawKey == "Backspace") { key = "Backspace"; code = "Backspace"; vk = 8; return true; }
            if (rawKey == "Tab") { key = "Tab"; code = "Tab"; vk = 9; return true; }
            if (rawKey == "Delete") { key = "Delete"; code = "Delete"; vk = 46; return true; }
            if (rawKey == "ArrowDown") { key = "ArrowDown"; code = "ArrowDown"; vk = 40; return true; }
            if (rawKey == "ArrowUp") { key = "ArrowUp"; code = "ArrowUp"; vk = 38; return true; }
            if (rawKey == "ArrowLeft") { key = "ArrowLeft"; code = "ArrowLeft"; vk = 37; return true; }
            if (rawKey == "ArrowRight") { key = "ArrowRight"; code = "ArrowRight"; vk = 39; return true; }
            if (rawKey == "a" || rawKey == "A") { key = "a"; code = "KeyA"; vk = 65; charText = "a"; return true; }
            return false;
        }

        private async Task DispatchKeyAsync(CoreWebView2 core, string rawKey, int modifiers)
        {
            string key;
            string code;
            int vk;
            string charText;
            if (!TryGetKeySpec(rawKey, out key, out code, out vk, out charText))
            {
                key = string.IsNullOrEmpty(rawKey) ? "Enter" : rawKey;
                code = key;
                vk = key == "Enter" ? 13 : 0;
                charText = key == "Enter" ? "\r" : null;
            }
            Dictionary<string, object> down = new Dictionary<string, object>
            {
                { "type", "rawKeyDown" },
                { "key", key },
                { "code", code },
                { "windowsVirtualKeyCode", vk },
                { "nativeVirtualKeyCode", vk },
                { "modifiers", modifiers }
            };
            if (key == "a" && (modifiers & 2) != 0)
            {
                down["commands"] = new string[] { "selectAll" };
            }
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", _json.Serialize(down));
            if (!string.IsNullOrEmpty(charText) && modifiers == 0)
            {
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", _json.Serialize(new Dictionary<string, object>
                {
                    { "type", "char" },
                    { "key", key },
                    { "code", code },
                    { "text", charText },
                    { "unmodifiedText", charText },
                    { "modifiers", 0 }
                }));
            }
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", _json.Serialize(new Dictionary<string, object>
            {
                { "type", "keyUp" },
                { "key", key },
                { "code", code },
                { "windowsVirtualKeyCode", vk },
                { "nativeVirtualKeyCode", vk },
                { "modifiers", modifiers }
            }));
        }

        private List<string> ParseFileList(Dictionary<string, object> p)
        {
            object filesObj;
            if (!p.TryGetValue("files", out filesObj)) throw new Exception("缺少待上传文件路径");
            System.Collections.ArrayList arr = filesObj as System.Collections.ArrayList;
            List<string> files = new List<string>();
            if (arr != null)
            {
                for (int i = 0; i < arr.Count; i++)
                {
                    string f = Convert.ToString(arr[i]);
                    if (!string.IsNullOrEmpty(f)) files.Add(f);
                }
            }
            if (files.Count == 0) throw new Exception("缺少待上传文件路径");
            return files;
        }

        private async Task<object> HandleCdpInputAsync(Dictionary<string, object> p)
        {
            string tabId = GetString(p, "tabId", "");
            string action = GetString(p, "action", "");
            TabState tab = await RequireTabReadyAsync(tabId);
            CoreWebView2 core = tab.Control.CoreWebView2;

            if (action == "move")
            {
                int x = GetInt(p, "x", 0);
                int y = GetInt(p, "y", 0);
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", _json.Serialize(new Dictionary<string, object>
                {
                    { "type", "mouseMoved" }, { "x", x }, { "y", y }, { "modifiers", 0 }, { "pointerType", "mouse" }
                }));
                return new Dictionary<string, object> { { "ok", true } };
            }

            if (action == "click")
            {
                int x = GetInt(p, "x", 0);
                int y = GetInt(p, "y", 0);
                string button = GetString(p, "button", "left");
                int clickCount = Math.Max(1, GetInt(p, "clickCount", 1));
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", _json.Serialize(new Dictionary<string, object>
                {
                    { "type", "mouseMoved" }, { "x", x }, { "y", y }, { "modifiers", 0 }, { "pointerType", "mouse" }
                }));
                await Task.Delay(40);
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", _json.Serialize(new Dictionary<string, object>
                {
                    { "type", "mousePressed" }, { "x", x }, { "y", y }, { "modifiers", 0 }, { "pointerType", "mouse" }, { "button", button }, { "buttons", 1 }, { "clickCount", clickCount }
                }));
                await Task.Delay(55);
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", _json.Serialize(new Dictionary<string, object>
                {
                    { "type", "mouseReleased" }, { "x", x }, { "y", y }, { "modifiers", 0 }, { "pointerType", "mouse" }, { "button", button }, { "buttons", 0 }, { "clickCount", clickCount }
                }));
                return new Dictionary<string, object> { { "ok", true } };
            }

            if (action == "type")
            {
                string text = GetString(p, "text", "");
                await core.CallDevToolsProtocolMethodAsync("Input.insertText", _json.Serialize(new Dictionary<string, object>
                {
                    { "text", text }
                }));
                return new Dictionary<string, object> { { "ok", true } };
            }

            if (action == "key")
            {
                string key = GetString(p, "key", "Enter");
                int modifiers = GetInt(p, "modifiers", 0);
                await DispatchKeyAsync(core, key, modifiers);
                return new Dictionary<string, object> { { "ok", true } };
            }

            if (action == "clear")
            {
                await DispatchKeyAsync(core, "a", 2);
                await Task.Delay(30);
                await DispatchKeyAsync(core, "Backspace", 0);
                return new Dictionary<string, object> { { "ok", true } };
            }

            if (action == "set-files")
            {
                string selector = GetString(p, "selector", "");
                string targetExpr = GetString(p, "targetExpr", "");
                List<string> files = ParseFileList(p);

                // DOM.setFileInputFiles already emits input and change; dispatching them again re-uploads the batch.
                await core.CallDevToolsProtocolMethodAsync("DOM.enable", "{}");
                string objectId = "";
                string evalExpr = !string.IsNullOrEmpty(targetExpr)
                    ? targetExpr
                    : ("(() => { const list = Array.from(document.querySelectorAll(" + _json.Serialize(selector) + ")); if (!list.length) return null; return list.find((el) => /image|video|\\*/i.test(el.getAttribute('accept') || '')) || list[list.length - 1]; })()");
                if (!string.IsNullOrEmpty(evalExpr))
                {
                    string evalRaw = await core.CallDevToolsProtocolMethodAsync("Runtime.evaluate", _json.Serialize(new Dictionary<string, object>
                    {
                        { "expression", evalExpr },
                        { "returnByValue", false }
                    }));
                    Dictionary<string, object> evalDict = _json.Deserialize<Dictionary<string, object>>(evalRaw);
                    Dictionary<string, object> resDict = evalDict != null && evalDict.ContainsKey("result") ? evalDict["result"] as Dictionary<string, object> : null;
                    if (resDict != null && Convert.ToString(resDict.ContainsKey("subtype") ? resDict["subtype"] : "") == "node" && resDict.ContainsKey("objectId"))
                    {
                        objectId = Convert.ToString(resDict["objectId"]);
                    }
                }

                if (!string.IsNullOrEmpty(objectId))
                {
                    Exception setErr = null;
                    try
                    {
                        await core.CallDevToolsProtocolMethodAsync("DOM.setFileInputFiles", _json.Serialize(new Dictionary<string, object>
                        {
                            { "objectId", objectId },
                            { "files", files }
                        }));
                    }
                    catch (Exception ex) { setErr = ex; }
                    try { await core.CallDevToolsProtocolMethodAsync("Runtime.releaseObject", _json.Serialize(new Dictionary<string, object> { { "objectId", objectId } })); } catch { }
                    if (setErr != null) throw setErr;
                    return new Dictionary<string, object> { { "ok", true }, { "count", files.Count } };
                }

                if (string.IsNullOrEmpty(selector)) throw new Exception("页面没有给出要上传的文件输入框");
                string docRaw = await core.CallDevToolsProtocolMethodAsync("DOM.getDocument", "{\"depth\":-1,\"pierce\":true}");
                Dictionary<string, object> doc = _json.Deserialize<Dictionary<string, object>>(docRaw);
                Dictionary<string, object> root = doc["root"] as Dictionary<string, object>;
                int rootNodeId = Convert.ToInt32(root["nodeId"]);
                string qRaw = await core.CallDevToolsProtocolMethodAsync("DOM.querySelector", _json.Serialize(new Dictionary<string, object>
                {
                    { "nodeId", rootNodeId },
                    { "selector", selector }
                }));
                Dictionary<string, object> q = _json.Deserialize<Dictionary<string, object>>(qRaw);
                int nodeId = q != null && q.ContainsKey("nodeId") ? Convert.ToInt32(q["nodeId"]) : 0;
                if (nodeId <= 0) throw new Exception("未在页面找到文件上传控件：" + selector);

                await core.CallDevToolsProtocolMethodAsync("DOM.setFileInputFiles", _json.Serialize(new Dictionary<string, object>
                {
                    { "nodeId", nodeId },
                    { "files", files }
                }));
                return new Dictionary<string, object> { { "ok", true }, { "count", files.Count } };
            }

            if (action == "choose-files")
            {
                int x = GetInt(p, "x", 0);
                int y = GetInt(p, "y", 0);
                List<string> files = ParseFileList(p);
                TaskCompletionSource<int> tcs = new TaskCompletionSource<int>();
                CoreWebView2DevToolsProtocolEventReceiver receiver = core.GetDevToolsProtocolEventReceiver("Page.fileChooserOpened");
                EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs> handler = delegate (object sender, CoreWebView2DevToolsProtocolEventReceivedEventArgs args)
                {
                    try
                    {
                        if (args != null && !string.IsNullOrEmpty(args.ParameterObjectAsJson))
                        {
                            Dictionary<string, object> ev = _json.Deserialize<Dictionary<string, object>>(args.ParameterObjectAsJson);
                            if (ev != null && ev.ContainsKey("backendNodeId"))
                            {
                                tcs.TrySetResult(Convert.ToInt32(ev["backendNodeId"]));
                                return;
                            }
                        }
                    }
                    catch { }
                    tcs.TrySetResult(0);
                };
                receiver.DevToolsProtocolEventReceived += handler;
                Exception chooserErr = null;
                Dictionary<string, object> chooserRes = null;
                try
                {
                    await core.CallDevToolsProtocolMethodAsync("Page.enable", "{}");
                    await core.CallDevToolsProtocolMethodAsync("Page.setInterceptFileChooserDialog", "{\"enabled\":true}");
                    await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", _json.Serialize(new Dictionary<string, object>
                    {
                        { "type", "mouseMoved" }, { "x", x }, { "y", y }, { "modifiers", 0 }, { "pointerType", "mouse" }
                    }));
                    await Task.Delay(30);
                    await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", _json.Serialize(new Dictionary<string, object>
                    {
                        { "type", "mousePressed" }, { "x", x }, { "y", y }, { "modifiers", 0 }, { "pointerType", "mouse" }, { "button", "left" }, { "buttons", 1 }, { "clickCount", 1 }
                    }));
                    await Task.Delay(45);
                    await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", _json.Serialize(new Dictionary<string, object>
                    {
                        { "type", "mouseReleased" }, { "x", x }, { "y", y }, { "modifiers", 0 }, { "pointerType", "mouse" }, { "button", "left" }, { "buttons", 0 }, { "clickCount", 1 }
                    }));
                    Task finished = await Task.WhenAny(tcs.Task, Task.Delay(4000));
                    if (finished != tcs.Task) throw new Exception("上传按钮未打开文件选择器");
                    int backendNodeId = await tcs.Task;
                    if (backendNodeId <= 0) throw new Exception("上传入口未返回文件输入框");
                    await core.CallDevToolsProtocolMethodAsync("DOM.setFileInputFiles", _json.Serialize(new Dictionary<string, object>
                    {
                        { "backendNodeId", backendNodeId },
                        { "files", files }
                    }));
                    chooserRes = new Dictionary<string, object> { { "ok", true }, { "count", files.Count } };
                }
                catch (Exception ex) { chooserErr = ex; }
                try { await core.CallDevToolsProtocolMethodAsync("Page.setInterceptFileChooserDialog", "{\"enabled\":false}"); } catch { }
                try { receiver.DevToolsProtocolEventReceived -= handler; } catch { }
                if (chooserErr != null) throw chooserErr;
                return chooserRes;
            }

            if (action == "drop-files")
            {
                int x = GetInt(p, "x", 0);
                int y = GetInt(p, "y", 0);
                List<string> files = ParseFileList(p);
                Dictionary<string, object> dragData = new Dictionary<string, object>
                {
                    { "items", new object[0] },
                    { "files", files },
                    { "dragOperationsMask", 1 }
                };
                string[] events = new string[] { "dragEnter", "dragOver", "drop" };
                for (int i = 0; i < events.Length; i++)
                {
                    await core.CallDevToolsProtocolMethodAsync("Input.dispatchDragEvent", _json.Serialize(new Dictionary<string, object>
                    {
                        { "type", events[i] },
                        { "x", x },
                        { "y", y },
                        { "data", dragData }
                    }));
                    if (i < events.Length - 1) await Task.Delay(25);
                }
                return new Dictionary<string, object> { { "ok", true }, { "count", files.Count } };
            }

            if (action == "capture-rect")
            {
                int x = Math.Max(0, GetInt(p, "x", 0));
                int y = Math.Max(0, GetInt(p, "y", 0));
                int w = Math.Max(16, GetInt(p, "width", 256));
                int h = Math.Max(16, GetInt(p, "height", 256));
                string shotRaw = await core.CallDevToolsProtocolMethodAsync("Page.captureScreenshot", _json.Serialize(new Dictionary<string, object>
                {
                    { "format", "png" },
                    { "fromSurface", true },
                    { "clip", new Dictionary<string, object> { { "x", x }, { "y", y }, { "width", w }, { "height", h }, { "scale", 2 } } }
                }));
                Dictionary<string, object> shot = _json.Deserialize<Dictionary<string, object>>(shotRaw);
                string b64 = shot != null && shot.ContainsKey("data") ? Convert.ToString(shot["data"]) : "";
                if (string.IsNullOrEmpty(b64)) throw new Exception("页面截图返回为空");
                return new Dictionary<string, object> { { "ok", true }, { "dataBase64", b64 } };
            }

            throw new Exception("不支持的 CDP 操作：" + action);
        }

        private async Task<CoreWebView2CookieManager> GetCookieManagerForProfileAsync(string profileKey, bool allowLazyProbe)
        {
            string safe = ResolveStorageProfileKey(profileKey);
            foreach (KeyValuePair<string, TabState> kv in _tabs)
            {
                TabState t = kv.Value;
                if (t.Ready && t.Control != null && !t.Control.IsDisposed && t.Control.CoreWebView2 != null
                    && string.Equals(ResolveStorageProfileKey(t.ProfileKey), safe, StringComparison.Ordinal))
                {
                    return t.Control.CoreWebView2.CookieManager;
                }
            }
            WebView2 probe;
            if (_cookieProbes.TryGetValue(safe, out probe) && !probe.IsDisposed && probe.CoreWebView2 != null)
            {
                return probe.CoreWebView2.CookieManager;
            }
            if (!allowLazyProbe) return null;
            string existingDir = Path.Combine(_webBrowserRoot, "wv2-" + safe, "EBWebView");
            bool hasLegacyDefault = string.Equals(safe, "default", StringComparison.Ordinal)
                && Directory.GetDirectories(_webBrowserRoot, "wv2-*-default").Length > 0;
            if (!Directory.Exists(existingDir) && !hasLegacyDefault) return null;

            CoreWebView2Environment env = await GetOrCreateEnvAsync(safe);
            WebView2 wv = new WebView2();
            wv.Bounds = new Rectangle(0, 0, 100, 100);
            wv.Visible = false;
            Controls.Add(wv);
            await wv.EnsureCoreWebView2Async(env);
            if (string.Equals(safe, "default", StringComparison.Ordinal))
            {
                await MigrateLegacyDefaultCookiesIfNeededAsync(wv.CoreWebView2);
            }
            _cookieProbes[safe] = wv;
            return wv.CoreWebView2.CookieManager;
        }

        private async Task<CoreWebView2CookieManager> GetCookieManagerForChannelAsync(string channelSite, string channelProfileId)
        {
            string safeSite = SanitizeProfileKey(channelSite);
            string safeProfile = SanitizeProfileKey(string.IsNullOrEmpty(channelProfileId) ? (safeSite + "_default") : channelProfileId);
            string probeKey = "channel:" + safeSite + ":" + safeProfile;
            foreach (KeyValuePair<string, TabState> kv in _tabs)
            {
                TabState t = kv.Value;
                if (t.Ready && t.Control != null && !t.Control.IsDisposed && t.Control.CoreWebView2 != null
                    && string.Equals(t.ChannelSite, safeSite, StringComparison.OrdinalIgnoreCase)
                    && string.Equals(t.ChannelProfileId, safeProfile, StringComparison.OrdinalIgnoreCase))
                {
                    return t.Control.CoreWebView2.CookieManager;
                }
            }
            WebView2 probe;
            if (_cookieProbes.TryGetValue(probeKey, out probe) && !probe.IsDisposed && probe.CoreWebView2 != null)
            {
                return probe.CoreWebView2.CookieManager;
            }
            string existingDir = Path.Combine(_channelProfilesRoot, safeSite, safeProfile, "EBWebView");
            if (!Directory.Exists(existingDir)) return null;
            string policy = (safeSite == "doubao" || safeSite == "libtv") ? "direct" : "overseas_proxy";
            CoreWebView2Environment env = await GetOrCreateChannelEnvAsync(safeSite, safeProfile, policy);
            WebView2 wv = new WebView2();
            wv.Bounds = new Rectangle(0, 0, 100, 100);
            wv.Visible = false;
            Controls.Add(wv);
            await wv.EnsureCoreWebView2Async(env);
            try
            {
                if (wv.CoreWebView2 != null && wv.CoreWebView2.Profile != null)
                {
                    wv.CoreWebView2.Profile.PreferredTrackingPreventionLevel = CoreWebView2TrackingPreventionLevel.None;
                }
            }
            catch { }
            _cookieProbes[probeKey] = wv;
            return wv.CoreWebView2.CookieManager;
        }

        private async Task<object> HandleCheckCookiesAsync(Dictionary<string, object> p)
        {
            string channelSite = GetString(p, "channelSite", "").Trim().ToLowerInvariant();
            string channelProfileId = GetString(p, "channelProfileId", "").Trim();
            string profileKey = SanitizeProfileKey(GetString(p, "profileKey", "default"));
            CoreWebView2CookieManager cm = !string.IsNullOrEmpty(channelSite)
                ? await GetCookieManagerForChannelAsync(channelSite, channelProfileId)
                : await GetCookieManagerForProfileAsync(profileKey, true);
            if (cm == null)
            {
                return new Dictionary<string, object> { { "cookieCount", 0 }, { "hasAuthCookie", false } };
            }

            List<string> domains = new List<string>();
            if (p.ContainsKey("domains") && p["domains"] is System.Collections.ArrayList)
            {
                System.Collections.ArrayList arr = (System.Collections.ArrayList)p["domains"];
                for (int i = 0; i < arr.Count; i++)
                {
                    string d = Convert.ToString(arr[i] ?? "").Trim().TrimStart('.');
                    if (!string.IsNullOrEmpty(d)) domains.Add(d);
                }
            }
            List<string> authNames = new List<string>();
            if (p.ContainsKey("authCookieNames") && p["authCookieNames"] is System.Collections.ArrayList)
            {
                System.Collections.ArrayList arr = (System.Collections.ArrayList)p["authCookieNames"];
                for (int i = 0; i < arr.Count; i++)
                {
                    string n = Convert.ToString(arr[i] ?? "").Trim().ToLowerInvariant();
                    if (!string.IsNullOrEmpty(n)) authNames.Add(n);
                }
            }

            int cookieCount = 0;
            bool hasAuthCookie = false;
            try
            {
                // Passing empty string returns ALL cookies in this profile across all paths & subdomains,
                // matching Electron session.cookies.get({ domain }) semantics (e.g. __Secure-next-auth.session-token on /fx).
                IList<CoreWebView2Cookie> allCookies = await cm.GetCookiesAsync("");
                if (allCookies != null)
                {
                    for (int j = 0; j < allCookies.Count; j++)
                    {
                        CoreWebView2Cookie c = allCookies[j];
                        string cDomain = (c.Domain ?? "").Trim().TrimStart('.').ToLowerInvariant();
                        bool domainMatch = domains.Count == 0;
                        if (!domainMatch)
                        {
                            for (int i = 0; i < domains.Count; i++)
                            {
                                string target = domains[i].ToLowerInvariant();
                                if (cDomain == target || cDomain.EndsWith("." + target) || target.EndsWith("." + cDomain))
                                {
                                    domainMatch = true;
                                    break;
                                }
                            }
                        }
                        if (!domainMatch) continue;
                        cookieCount++;
                        if (!hasAuthCookie && authNames.Count > 0)
                        {
                            string name = (c.Name ?? "").ToLowerInvariant();
                            string val = c.Value ?? "";
                            if (val.Length == 0) continue;
                            for (int k = 0; k < authNames.Count; k++)
                            {
                                if (name.Contains(authNames[k])) { hasAuthCookie = true; break; }
                            }
                        }
                    }
                }
            }
            catch { }

            return new Dictionary<string, object>
            {
                { "cookieCount", cookieCount },
                { "hasAuthCookie", hasAuthCookie }
            };
        }

        private async Task<object> HandleSessionFetchAsync(Dictionary<string, object> p)
        {
            string url = GetString(p, "url", "");
            if (!IsAllowedPublicHttpsUrl(url)) throw new Exception("无效的抓取地址");
            string profileKey = SanitizeProfileKey(GetString(p, "profileKey", "default"));
            int timeoutMs = Math.Max(5000, Math.Min(180000, GetInt(p, "timeoutMs", 60000)));

            // Fast-path: return the exact full-resolution image bytes WebView2 already received from the network!
            CachedMedia cached = TryGetCachedImage(url);
            if (cached != null && cached.Bytes != null && cached.Bytes.Length > 0)
            {
                string cachedDest = Path.Combine(_tempDownloadRoot, "sf-" + Guid.NewGuid().ToString("N") + ".bin");
                File.WriteAllBytes(cachedDest, cached.Bytes);
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "status", 200 },
                    { "mimeType", cached.MimeType ?? "image/png" },
                    { "filePath", cachedDest },
                    { "bytes", cached.Bytes.Length }
                };
            }

            // Collect cookies from this profile's WebView2 CookieManager (including parent Google cookies for lh3.googleusercontent.com).
            string cookieHeader = "";
            CoreWebView2CookieManager cm = await GetCookieManagerForProfileAsync(profileKey, true);
            if (cm != null)
            {
                try
                {
                    IList<CoreWebView2Cookie> all = await cm.GetCookiesAsync("");
                    Uri targetUri = new Uri(url);
                    string targetHost = targetUri.Host.ToLowerInvariant();
                    bool isGoogleMedia = targetHost.EndsWith("googleusercontent.com") || targetHost.EndsWith("google.com");
                    List<string> parts = new List<string>();
                    HashSet<string> seen = new HashSet<string>(StringComparer.Ordinal);
                    if (all != null)
                    {
                        for (int i = 0; i < all.Count; i++)
                        {
                            CoreWebView2Cookie c = all[i];
                            string cd = (c.Domain ?? "").Trim().TrimStart('.').ToLowerInvariant();
                            bool match = targetHost == cd || targetHost.EndsWith("." + cd)
                                || (isGoogleMedia && (cd == "google.com" || cd.EndsWith(".google.com") || cd.EndsWith("googleusercontent.com")));
                            if (match && !string.IsNullOrEmpty(c.Value) && seen.Add(c.Name))
                            {
                                parts.Add(c.Name + "=" + c.Value);
                            }
                        }
                    }
                    if (parts.Count > 0) cookieHeader = string.Join("; ", parts.ToArray());
                }
                catch { }
            }

            Dictionary<string, object> reqHeaders = p.ContainsKey("headers") ? p["headers"] as Dictionary<string, object> : null;
            return await Task.Run(async delegate
            {
                Exception lastErr = null;
                Uri parsedForProxy = new Uri(url);
                string fetchHost = parsedForProxy.Host.ToLowerInvariant();
                bool isDomesticCnHost =
                    fetchHost.EndsWith("tencent.com") || fetchHost.EndsWith("myqcloud.com") || fetchHost.EndsWith("qpic.cn") || fetchHost.EndsWith("gtimg.com")
                    || fetchHost.EndsWith("doubao.com") || fetchHost.EndsWith("byteimg.com") || fetchHost.EndsWith("bytedance.com") || fetchHost.EndsWith("volccdn.com")
                    || fetchHost.EndsWith("deepseek.com") || fetchHost.EndsWith("alicdn.com") || fetchHost.EndsWith("bdstatic.com");
                // Domestic CN CDNs (Yuanbao / Doubao / DeepSeek) should try DIRECT first so VPN proxy never stalls them;
                // overseas CDNs (Google / OpenAI / xAI) try system proxy first, then direct fallback.
                bool[] proxyModes = isDomesticCnHost ? new bool[] { false, true } : new bool[] { true, false };
                for (int modeIdx = 0; modeIdx < proxyModes.Length; modeIdx++)
                {
                    try
                    {
                        HttpClientHandler handler = new HttpClientHandler();
                        handler.UseCookies = false;
                        handler.AllowAutoRedirect = true;
                        handler.UseProxy = proxyModes[modeIdx];
                        handler.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
                        using (HttpClient client = new HttpClient(handler))
                        {
                            // Cap the first route attempt so a blocked proxy/direct route fails fast and switches immediately.
                            int attemptTimeout = (modeIdx == 0 && proxyModes.Length > 1) ? Math.Min(timeoutMs, 12000) : timeoutMs;
                            client.Timeout = TimeSpan.FromMilliseconds(attemptTimeout);
                            using (HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Get, url))
                            {
                                req.Headers.TryAddWithoutValidation("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36 Edg/135.0.0.0");
                                req.Headers.TryAddWithoutValidation("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8");
                                if (!string.IsNullOrEmpty(cookieHeader))
                                {
                                    req.Headers.TryAddWithoutValidation("Cookie", cookieHeader);
                                }
                                if (reqHeaders != null)
                                {
                                    foreach (KeyValuePair<string, object> h in reqHeaders)
                                    {
                                        if (h.Value != null) req.Headers.TryAddWithoutValidation(h.Key, Convert.ToString(h.Value));
                                    }
                                }
                                using (HttpResponseMessage resp = await client.SendAsync(req, HttpCompletionOption.ResponseHeadersRead))
                                {
                                    if (!resp.IsSuccessStatusCode)
                                    {
                                        throw new Exception("拉取网页生成资源失败（HTTP " + ((int)resp.StatusCode) + "）");
                                    }
                                    string dest = Path.Combine(_tempDownloadRoot, "sf-" + Guid.NewGuid().ToString("N") + ".bin");
                                    long total = 0;
                                    const long maxBytes = 260L * 1024L * 1024L;
                                    using (Stream input = await resp.Content.ReadAsStreamAsync())
                                    using (FileStream output = new FileStream(dest, FileMode.Create, FileAccess.Write, FileShare.None))
                                    {
                                        byte[] buffer = new byte[65536];
                                        int read;
                                        while ((read = await input.ReadAsync(buffer, 0, buffer.Length)) > 0)
                                        {
                                            total += read;
                                            if (total > maxBytes)
                                            {
                                                output.Close();
                                                try { File.Delete(dest); } catch { }
                                                throw new Exception("生成资源体积超过 260MB 限制");
                                            }
                                            await output.WriteAsync(buffer, 0, read);
                                        }
                                    }
                                    string mime = resp.Content.Headers.ContentType != null ? resp.Content.Headers.ContentType.MediaType : "application/octet-stream";
                                    return (object)new Dictionary<string, object>
                                    {
                                        { "ok", true },
                                        { "status", (int)resp.StatusCode },
                                        { "mimeType", mime },
                                        { "filePath", dest },
                                        { "bytes", total }
                                    };
                                }
                            }
                        }
                    }
                    catch (Exception ex)
                    {
                        lastErr = ex;
                    }
                }
                throw lastErr ?? new Exception("拉取网页资源失败");
            });
        }

        public async void DispatchCommand(string line)
        {
            string id = null;
            try
            {
                Dictionary<string, object> msg = _json.Deserialize<Dictionary<string, object>>(line);
                if (msg == null) return;
                id = GetString(msg, "id", null);
                string method = GetString(msg, "method", "");
                Dictionary<string, object> p = msg.ContainsKey("params") ? (msg["params"] as Dictionary<string, object>) : new Dictionary<string, object>();
                if (p == null) p = new Dictionary<string, object>();

                object result = null;
                if (method == "openTab")
                {
                    TabState tab = await EnsureTabAsync(p);
                    result = SnapshotTab(tab);
                }
                else if (method == "closeTab")
                {
                    string tabId = GetString(p, "tabId", "");
                    TabState tab;
                    if (_tabs.TryGetValue(tabId, out tab))
                    {
                        _tabs.Remove(tabId);
                        if (string.Equals(_activeTabId, tabId, StringComparison.Ordinal)) _activeTabId = "";
                        try
                        {
                            await DisposeTabAsync(tab);
                        }
                        catch { }
                        await SyncLayoutAsync();
                        EmitEvent("tab-event", new Dictionary<string, object> { { "type", "closed" }, { "tabId", tabId } });
                    }
                    result = new Dictionary<string, object> { { "ok", true } };
                }
                else if (method == "setLayout")
                {
                    _layoutVisible = GetBool(p, "visible", false);
                    _ownerMinimized = GetBool(p, "ownerMinimized", _ownerMinimized);
                    string nextActive = GetString(p, "activeTabId", null);
                    if (nextActive != null) _activeTabId = nextActive;
                    ApplyBoundsFromDict(p);
                    await SyncLayoutAsync();
                    result = new Dictionary<string, object> { { "ok", true } };
                }
                else if (method == "navigate")
                {
                    string tabId = GetString(p, "tabId", "");
                    string url = GetString(p, "url", "");
                    if (!IsAllowedPublicHttpsUrl(url)) throw new Exception("仅允许访问公开 https:// 网页地址");
                    TabState tab = await RequireTabReadyAsync(tabId);
                    tab.Control.CoreWebView2.Navigate(url);
                    result = SnapshotTab(tab);
                }
                else if (method == "navAction")
                {
                    string tabId = GetString(p, "tabId", "");
                    string action = GetString(p, "action", "");
                    TabState tab = await RequireTabReadyAsync(tabId);
                    CoreWebView2 core = tab.Control.CoreWebView2;
                    if (action == "back" && core.CanGoBack) core.GoBack();
                    else if (action == "forward" && core.CanGoForward) core.GoForward();
                    else if (action == "reload") core.Reload();
                    else if (action == "reload-hard") await core.CallDevToolsProtocolMethodAsync("Page.reload", "{\"ignoreCache\":true}");
                    else if (action == "stop") core.Stop();
                    else if (action == "focus" && tab.LayoutMode == TabLayoutMode.Foreground) tab.Control.Focus();
                    result = SnapshotTab(tab);
                }
                else if (method == "setTaskActive")
                {
                    string tabId = GetString(p, "tabId", "");
                    bool active = GetBool(p, "active", false);
                    TabState tab;
                    if (_tabs.TryGetValue(tabId, out tab) && tab.Control != null && !tab.Control.IsDisposed)
                    {
                        tab.ActiveTasks = Math.Max(0, tab.ActiveTasks + (active ? 1 : -1));
                        await SyncLayoutAsync();
                        result = new Dictionary<string, object> { { "ok", true }, { "activeTasks", tab.ActiveTasks } };
                    }
                    else
                    {
                        result = new Dictionary<string, object> { { "ok", false }, { "activeTasks", 0 } };
                    }
                }
                else if (method == "setZoom")
                {
                    string tabId = GetString(p, "tabId", "");
                    double z = Math.Max(0.5, Math.Min(2.0, GetDouble(p, "zoomFactor", 1.0)));
                    TabState tab = await RequireTabReadyAsync(tabId);
                    tab.Control.ZoomFactor = z;
                    tab.ZoomFactor = z;
                    result = SnapshotTab(tab);
                }
                else if (method == "listTabs")
                {
                    List<object> list = new List<object>();
                    foreach (KeyValuePair<string, TabState> kv in _tabs) list.Add(SnapshotTab(kv.Value));
                    result = list;
                }
                else if (method == "eval")
                {
                    result = await HandleEvalAsync(p);
                }
                else if (method == "cdpInput")
                {
                    result = await HandleCdpInputAsync(p);
                }
                else if (method == "armDownload")
                {
                    _pendingDownloads.Add(new PendingDownload
                    {
                        CaptureId = GetString(p, "captureId", ""),
                        TabId = GetString(p, "tabId", ""),
                        Claimed = false
                    });
                    result = new Dictionary<string, object> { { "ok", true } };
                }
                else if (method == "cancelDownload")
                {
                    string captureId = GetString(p, "captureId", "");
                    for (int i = _pendingDownloads.Count - 1; i >= 0; i--)
                    {
                        if (string.Equals(_pendingDownloads[i].CaptureId, captureId, StringComparison.Ordinal))
                        {
                            _pendingDownloads.RemoveAt(i);
                        }
                    }
                    result = new Dictionary<string, object> { { "ok", true } };
                }
                else if (method == "sessionFetch")
                {
                    result = await HandleSessionFetchAsync(p);
                }
                else if (method == "checkCookies")
                {
                    result = await HandleCheckCookiesAsync(p);
                }
                else if (method == "flushProfiles")
                {
                    // Allow in-flight cookie/storage writes to settle without suspending any tab.
                    await Task.Delay(150);
                    result = true;
                }
                else if (method == "shutdown")
                {
                    if (!string.IsNullOrEmpty(id))
                    {
                        WriteJsonLine(new Dictionary<string, object> { { "id", id }, { "ok", true }, { "result", true } });
                    }
                    CloseAllAndExit();
                    return;
                }
                else
                {
                    throw new Exception("未知命令：" + method);
                }

                if (!string.IsNullOrEmpty(id))
                {
                    WriteJsonLine(new Dictionary<string, object>
                    {
                        { "id", id },
                        { "ok", true },
                        { "result", result }
                    });
                }
            }
            catch (Exception ex)
            {
                if (!string.IsNullOrEmpty(id))
                {
                    WriteJsonLine(new Dictionary<string, object>
                    {
                        { "id", id },
                        { "ok", false },
                        { "error", ex.Message }
                    });
                }
            }
        }

        public async void CloseAllAndExit()
        {
            try
            {
                for (int i = 0; i < _popups.Count; i++)
                {
                    try { _popups[i].Close(); } catch { }
                }
                _popups.Clear();
                var tabs = new List<TabState>(_tabs.Values);
                _tabs.Clear();
                foreach (TabState tab in tabs)
                {
                    try { await DisposeTabAsync(tab); } catch { }
                }
                foreach (KeyValuePair<string, WebView2> kv in _cookieProbes)
                {
                    try { kv.Value.Dispose(); } catch { }
                }
                _cookieProbes.Clear();
            }
            catch { }
            try { Application.Exit(); } catch { }
        }
    }

    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | (SecurityProtocolType)3072 | (SecurityProtocolType)12288;
            try { NativeMethods.SetProcessDpiAwarenessContext(NativeMethods.DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2); }
            catch { try { NativeMethods.SetProcessDPIAware(); } catch { } }

            StreamReader stdinReader = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            StreamWriter stdoutWriter = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
            stdoutWriter.AutoFlush = true;

            IntPtr parentHwnd = IntPtr.Zero;
            int parentPid = 0;
            string dataDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "WebBrowser");
            string tempDownloadDir = Path.Combine(Path.GetTempPath(), "blinkflow-web-downloads");
            string downloadsDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
            string channelProfilesDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "BlinkFlow", "channel-profiles");
            string channelDownloadsDir = Path.Combine(Path.GetTempPath(), "blinkflow-channel-downloads");

            for (int i = 0; i < args.Length - 1; i++)
            {
                if (args[i] == "--parent-hwnd")
                {
                    long val;
                    if (long.TryParse(args[i + 1], out val)) parentHwnd = new IntPtr(val);
                    i++;
                }
                else if (args[i] == "--parent-pid")
                {
                    int.TryParse(args[i + 1], out parentPid);
                    i++;
                }
                else if (args[i] == "--data-dir") { dataDir = args[i + 1]; i++; }
                else if (args[i] == "--temp-download-dir") { tempDownloadDir = args[i + 1]; i++; }
                else if (args[i] == "--downloads-dir") { downloadsDir = args[i + 1]; i++; }
                else if (args[i] == "--channel-profiles-dir") { channelProfilesDir = args[i + 1]; i++; }
                else if (args[i] == "--channel-downloads-dir") { channelDownloadsDir = args[i + 1]; i++; }
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            HostForm form = new HostForm(parentHwnd, dataDir, tempDownloadDir, downloadsDir, channelProfilesDir, channelDownloadsDir, stdoutWriter);

            // Force handle creation immediately so ready event fires and BeginInvoke works.
            IntPtr _ = form.Handle;

            // Watch parent Electron PID so we never leak an orphan process.
            if (parentPid > 0)
            {
                Thread watchdog = new Thread(delegate ()
                {
                    try
                    {
                        using (Process parent = Process.GetProcessById(parentPid))
                        {
                            parent.WaitForExit();
                        }
                    }
                    catch { }
                    try
                    {
                        if (!form.IsDisposed) form.BeginInvoke((Action)form.CloseAllAndExit);
                    }
                    catch { Environment.Exit(0); }
                });
                watchdog.IsBackground = true;
                watchdog.Start();
            }

            Thread reader = new Thread(delegate ()
            {
                try
                {
                    string line;
                    while ((line = stdinReader.ReadLine()) != null)
                    {
                        string captured = line.Trim();
                        if (captured.Length == 0) continue;
                        if (form.IsDisposed) break;
                        form.BeginInvoke((Action<string>)form.DispatchCommand, captured);
                    }
                }
                catch { }
                try
                {
                    if (!form.IsDisposed) form.BeginInvoke((Action)form.CloseAllAndExit);
                }
                catch { Environment.Exit(0); }
            });
            reader.IsBackground = true;
            reader.Start();

            Application.Run();
        }
    }
}
