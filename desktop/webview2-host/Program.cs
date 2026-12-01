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
        public const uint SWP_NOACTIVATE = 0x0010;
        public const uint SWP_SHOWWINDOW = 0x0040;
        public const uint SWP_NOZORDER = 0x0004;
        public static readonly IntPtr HWND_TOP = IntPtr.Zero;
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
    }

    sealed class TabState
    {
        public string TabId;
        public string SiteId;
        public string ProfileKey;
        public WebView2 Control;
        public CoreWebView2Environment Env;
        public bool Ready;
        public Task ReadyTask;
        public string LastUrl = "";
        public string LastTitle = "";
        public bool IsLoading;
        public bool CanGoBack;
        public bool CanGoForward;
        public double ZoomFactor = 1.0;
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

        public HostForm(IntPtr parentHwnd, string webBrowserRoot, string tempDownloadRoot, string userDownloadsRoot, StreamWriter stdout)
        {
            _parentHwnd = parentHwnd;
            _webBrowserRoot = webBrowserRoot;
            _tempDownloadRoot = tempDownloadRoot;
            _userDownloadsRoot = userDownloadsRoot;
            _stdout = stdout;

            Directory.CreateDirectory(_webBrowserRoot);
            Directory.CreateDirectory(_tempDownloadRoot);
            Directory.CreateDirectory(_userDownloadsRoot);

            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.FromArgb(20, 23, 28);
            Bounds = new Rectangle(0, 0, 1280, 800);
        }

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

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            if (_parentHwnd != IntPtr.Zero)
            {
                NativeMethods.SetWindowLongPtr(Handle, NativeMethods.GWLP_HWNDPARENT, _parentHwnd);
            }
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
                { "visible", _layoutVisible && string.Equals(_activeTabId, tab.TabId, StringComparison.Ordinal) }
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

        private Task<CoreWebView2Environment> GetOrCreateEnvAsync(string profileKey)
        {
            string safe = SanitizeProfileKey(profileKey);
            Task<CoreWebView2Environment> existing;
            if (_envTasks.TryGetValue(safe, out existing)) return existing;

            string userDataDir = Path.Combine(_webBrowserRoot, "wv2-" + safe);
            Directory.CreateDirectory(userDataDir);
            CoreWebView2EnvironmentOptions opts = new CoreWebView2EnvironmentOptions("--disable-quic");
            Task<CoreWebView2Environment> task = CoreWebView2Environment.CreateAsync(null, userDataDir, opts);
            _envTasks[safe] = task;
            return task;
        }

        private void SyncLayout()
        {
            int w = Math.Max(80, _layoutBounds.Width);
            int h = Math.Max(80, _layoutBounds.Height);
            int x = _layoutBounds.X;
            int y = _layoutBounds.Y;

            if (_layoutVisible && !string.IsNullOrEmpty(_activeTabId) && _tabs.ContainsKey(_activeTabId))
            {
                if (_parentHwnd != IntPtr.Zero)
                {
                    NativeMethods.SetWindowLongPtr(Handle, NativeMethods.GWLP_HWNDPARENT, _parentHwnd);
                }
                NativeMethods.SetWindowPos(Handle, NativeMethods.HWND_TOP, x, y, w, h, NativeMethods.SWP_NOACTIVATE | NativeMethods.SWP_SHOWWINDOW);
                NativeMethods.ShowWindow(Handle, NativeMethods.SW_SHOWNA);
            }
            else
            {
                NativeMethods.ShowWindow(Handle, NativeMethods.SW_HIDE);
            }

            foreach (KeyValuePair<string, TabState> kv in _tabs)
            {
                TabState tab = kv.Value;
                if (tab.Control == null || tab.Control.IsDisposed) continue;
                bool active = string.Equals(tab.TabId, _activeTabId, StringComparison.Ordinal);
                if (_layoutVisible)
                {
                    tab.Control.Bounds = new Rectangle(0, 0, w, h);
                    tab.Control.Visible = active;
                    if (active) tab.Control.BringToFront();
                }
                else
                {
                    // Keep non-zero bounds inside the hidden popup so keep-alive SPAs keep valid layout rects.
                    tab.Control.Bounds = new Rectangle(0, 0, Math.Max(1024, w), Math.Max(720, h));
                    tab.Control.Visible = true;
                }
            }
        }

        private async Task<TabState> EnsureTabAsync(Dictionary<string, object> p)
        {
            string tabId = GetString(p, "tabId", "").Trim();
            if (string.IsNullOrEmpty(tabId)) throw new Exception("缺少标签页 ID");
            string url = GetString(p, "url", "").Trim();
            string siteId = GetString(p, "siteId", "").Trim();
            string profileKey = SanitizeProfileKey(GetString(p, "profileKey", string.IsNullOrEmpty(siteId) ? "default" : (siteId + "-default")));
            bool activate = GetBool(p, "activate", false);

            ApplyBoundsFromDict(p);

            TabState tab;
            if (!_tabs.TryGetValue(tabId, out tab) || tab.Control == null || tab.Control.IsDisposed)
            {
                CoreWebView2Environment env = await GetOrCreateEnvAsync(profileKey);
                WebView2 wv = new WebView2();
                wv.Bounds = new Rectangle(0, 0, Math.Max(1024, _layoutBounds.Width), Math.Max(720, _layoutBounds.Height));
                wv.DefaultBackgroundColor = Color.FromArgb(20, 23, 28);
                Controls.Add(wv);

                tab = new TabState
                {
                    TabId = tabId,
                    SiteId = siteId,
                    ProfileKey = profileKey,
                    Control = wv,
                    Env = env,
                    LastUrl = url
                };
                _tabs[tabId] = tab;

                TaskCompletionSource<bool> tcs = new TaskCompletionSource<bool>();
                tab.ReadyTask = tcs.Task;

                try
                {
                    await wv.EnsureCoreWebView2Async(env);
                    WireTabEvents(tab);
                    tab.Ready = true;
                    tcs.TrySetResult(true);
                }
                catch (Exception ex)
                {
                    tcs.TrySetException(ex);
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

            if (activate)
            {
                _activeTabId = tab.TabId;
                _layoutVisible = true;
            }
            SyncLayout();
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
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = true;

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

        private async Task<object> HandleCdpInputAsync(Dictionary<string, object> p)
        {
            string tabId = GetString(p, "tabId", "");
            string action = GetString(p, "action", "");
            TabState tab = await RequireTabReadyAsync(tabId);
            CoreWebView2 core = tab.Control.CoreWebView2;

            if (action == "click")
            {
                int x = GetInt(p, "x", 0);
                int y = GetInt(p, "y", 0);
                string button = GetString(p, "button", "left");
                int clickCount = Math.Max(1, GetInt(p, "clickCount", 1));
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", _json.Serialize(new Dictionary<string, object>
                {
                    { "type", "mouseMoved" }, { "x", x }, { "y", y }, { "button", button }, { "clickCount", 0 }
                }));
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", _json.Serialize(new Dictionary<string, object>
                {
                    { "type", "mousePressed" }, { "x", x }, { "y", y }, { "button", button }, { "clickCount", clickCount }
                }));
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", _json.Serialize(new Dictionary<string, object>
                {
                    { "type", "mouseReleased" }, { "x", x }, { "y", y }, { "button", button }, { "clickCount", clickCount }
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
                string code = GetString(p, "code", key);
                int keyCode = GetInt(p, "keyCode", key == "Enter" ? 13 : 0);
                int modifiers = GetInt(p, "modifiers", 0);
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", _json.Serialize(new Dictionary<string, object>
                {
                    { "type", "keyDown" },
                    { "key", key },
                    { "code", code },
                    { "windowsVirtualKeyCode", keyCode },
                    { "nativeVirtualKeyCode", keyCode },
                    { "modifiers", modifiers },
                    { "text", key == "Enter" ? "\r" : "" }
                }));
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", _json.Serialize(new Dictionary<string, object>
                {
                    { "type", "keyUp" },
                    { "key", key },
                    { "code", code },
                    { "windowsVirtualKeyCode", keyCode },
                    { "nativeVirtualKeyCode", keyCode },
                    { "modifiers", modifiers }
                }));
                return new Dictionary<string, object> { { "ok", true } };
            }

            if (action == "set-files")
            {
                string selector = GetString(p, "selector", "");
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
                try
                {
                    await core.CallDevToolsProtocolMethodAsync("Runtime.evaluate", _json.Serialize(new Dictionary<string, object>
                    {
                        { "expression", "(() => { const el = document.querySelector(" + _json.Serialize(selector) + "); if (el) { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } })()" },
                        { "returnByValue", true }
                    }));
                }
                catch { }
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
            string safe = SanitizeProfileKey(profileKey);
            foreach (KeyValuePair<string, TabState> kv in _tabs)
            {
                TabState t = kv.Value;
                if (t.Ready && t.Control != null && !t.Control.IsDisposed && t.Control.CoreWebView2 != null
                    && string.Equals(t.ProfileKey, safe, StringComparison.Ordinal))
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
            if (!Directory.Exists(existingDir)) return null;

            CoreWebView2Environment env = await GetOrCreateEnvAsync(safe);
            WebView2 wv = new WebView2();
            wv.Bounds = new Rectangle(0, 0, 100, 100);
            wv.Visible = false;
            Controls.Add(wv);
            await wv.EnsureCoreWebView2Async(env);
            _cookieProbes[safe] = wv;
            return wv.CoreWebView2.CookieManager;
        }

        private async Task<object> HandleCheckCookiesAsync(Dictionary<string, object> p)
        {
            string profileKey = SanitizeProfileKey(GetString(p, "profileKey", "default"));
            CoreWebView2CookieManager cm = await GetCookieManagerForProfileAsync(profileKey, true);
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
                            Controls.Remove(tab.Control);
                            tab.Control.Dispose();
                        }
                        catch { }
                        SyncLayout();
                        EmitEvent("tab-event", new Dictionary<string, object> { { "type", "closed" }, { "tabId", tabId } });
                    }
                    result = new Dictionary<string, object> { { "ok", true } };
                }
                else if (method == "setLayout")
                {
                    _layoutVisible = GetBool(p, "visible", false);
                    string nextActive = GetString(p, "activeTabId", null);
                    if (nextActive != null) _activeTabId = nextActive;
                    ApplyBoundsFromDict(p);
                    SyncLayout();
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
                    else if (action == "stop") core.Stop();
                    else if (action == "focus") tab.Control.Focus();
                    result = SnapshotTab(tab);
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

        public void CloseAllAndExit()
        {
            try
            {
                for (int i = 0; i < _popups.Count; i++)
                {
                    try { _popups[i].Close(); } catch { }
                }
                _popups.Clear();
                foreach (KeyValuePair<string, TabState> kv in _tabs)
                {
                    try { kv.Value.Control.Dispose(); } catch { }
                }
                _tabs.Clear();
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
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            HostForm form = new HostForm(parentHwnd, dataDir, tempDownloadDir, downloadsDir, stdoutWriter);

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
