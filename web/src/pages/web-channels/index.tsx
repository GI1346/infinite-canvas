import { useState } from "react";
import { App, Button, Switch, Tooltip } from "antd";
import { BookmarkPlus, ExternalLink, Globe, LoaderCircle, Plus, RefreshCw, Search, Trash2 } from "lucide-react";

import { canvasGlass, canvasThemes } from "@/lib/canvas-theme";
import {
    isDesktopBrowserAvailable,
    probeSiteLogin,
    syncAllWebSiteCookieStates,
} from "@/services/web-channels/bridge";
import {
    resolveBrowserInputUrl,
    SEARCH_ENGINES,
    WEB_SITES,
    webCapabilityLabel,
} from "@/services/web-channels/catalog";
import type { WebSiteId } from "@/services/web-channels/types";
import { useThemeStore } from "@/stores/use-theme-store";
import {
    getActiveAccount,
    isWebSiteLoggedIn,
    useWebChannelStore,
    WEB_ACCOUNT_STATUS_LABEL,
} from "@/stores/use-web-channel-store";

export default function WebChannelsPage() {
    const { message } = App.useApp();
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const dark = colorTheme === "dark";

    const sites = useWebChannelStore((state) => state.sites);
    const tabs = useWebChannelStore((state) => state.tabs);
    const searchEngine = useWebChannelStore((state) => state.searchEngine);
    const customBookmarks = useWebChannelStore((state) => state.customBookmarks);
    const setSiteEnabled = useWebChannelStore((state) => state.setSiteEnabled);
    const setSiteAutoNewChat = useWebChannelStore((state) => state.setSiteAutoNewChat);
    const setSiteAutoRotate = useWebChannelStore((state) => state.setSiteAutoRotate);
    const addSiteAccount = useWebChannelStore((state) => state.addSiteAccount);
    const setActiveProfile = useWebChannelStore((state) => state.setActiveProfile);
    const setSearchEngine = useWebChannelStore((state) => state.setSearchEngine);
    const addCustomBookmark = useWebChannelStore((state) => state.addCustomBookmark);
    const removeCustomBookmark = useWebChannelStore((state) => state.removeCustomBookmark);
    const openBrowser = useWebChannelStore((state) => state.openBrowser);
    const openBrowserUrl = useWebChannelStore((state) => state.openBrowserUrl);

    const [searchInput, setSearchInput] = useState("");
    const [checkingSite, setCheckingSite] = useState<WebSiteId | null>(null);
    const [probingAll, setProbingAll] = useState(false);
    const [addingBookmark, setAddingBookmark] = useState(false);
    const [bmTitle, setBmTitle] = useState("");
    const [bmUrl, setBmUrl] = useState("");

    const desktopAvailable = isDesktopBrowserAvailable();
    const loggedInCount = WEB_SITES.filter((site) => isWebSiteLoggedIn(site.id, sites)).length;
    const surface = canvasGlass(theme);

    const handleOpenSite = (siteId?: WebSiteId, profileKey?: string) => {
        if (!desktopAvailable) {
            message.info("内置保活浏览器窗口已展开（完整网页加载需在 Electron 桌面端运行）");
        }
        openBrowser(siteId, profileKey);
    };

    const handleSearchSubmit = (event: React.FormEvent) => {
        event.preventDefault();
        const url = resolveBrowserInputUrl(searchInput, searchEngine);
        if (!url) return;
        openBrowserUrl(url, searchInput.trim());
    };

    const handleProbe = async (siteId: WebSiteId, siteName: string) => {
        if (!desktopAvailable) {
            message.warning("仅在桌面端支持实时检测登录状态");
            return;
        }
        setCheckingSite(siteId);
        try {
            const res = await probeSiteLogin(siteId);
            if (res.status === "logged-in") {
                message.success(`${siteName} 登录有效`);
            } else if (res.status === "needs-verify") {
                message.warning(res.detail || `${siteName} 需要先完成安全验证`);
            } else {
                message.info(`${siteName} 尚未登录，点击「去登录」在浏览器中登录`);
            }
        } finally {
            setCheckingSite(null);
        }
    };

    const handleProbeAll = async () => {
        if (!desktopAvailable) {
            message.warning("仅在桌面端支持检测 Cookie 登录态");
            return;
        }
        setProbingAll(true);
        try {
            await syncAllWebSiteCookieStates();
            message.success("已刷新 7 个网页渠道登录状态");
        } finally {
            setProbingAll(false);
        }
    };

    const handleAddBookmark = (event: React.FormEvent) => {
        event.preventDefault();
        const resolved = resolveBrowserInputUrl(bmUrl, searchEngine);
        if (!resolved) return;
        addCustomBookmark(bmTitle, resolved);
        setBmTitle("");
        setBmUrl("");
        setAddingBookmark(false);
    };

    return (
        <main className="h-full overflow-y-auto bg-background">
            <div className="mx-auto max-w-[1440px] space-y-6 px-6 py-8 lg:px-10">
                {/* Header */}
                <header className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                        <div className="flex flex-wrap items-center gap-3">
                            <h1 className="text-2xl font-semibold tracking-tight">浏览器网页渠道</h1>
                            <span
                                className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium"
                                style={{
                                    background: theme.accent.soft,
                                    borderColor: `${theme.accent.base}40`,
                                    color: theme.accent.base,
                                }}
                            >
                                <span className="size-1.5 rounded-full bg-current" />
                                已登录 {loggedInCount} / {WEB_SITES.length}
                            </span>
                            {tabs.length > 0 && (
                                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                                    后台保活 {tabs.length} 个标签页
                                </span>
                            )}
                        </div>
                        <p className="mt-2 text-sm text-muted-foreground">
                            固定 7 大 AI 网页端账号入口与自由检索工作台。登录一次独立持久保存、切出窗口自动后台保活，画布中可直接选用并把结果回传到节点。
                        </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                        <Button
                            icon={probingAll ? <LoaderCircle className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                            disabled={probingAll}
                            onClick={() => void handleProbeAll()}
                        >
                            刷新登录态
                        </Button>
                        <Button
                            type="primary"
                            icon={<Globe className="size-4" />}
                            onClick={() => handleOpenSite()}
                        >
                            打开内置浏览器
                        </Button>
                    </div>
                </header>

                {/* BlinkFlow Omni Search & Direct URL Bar */}
                <section className="rounded-2xl border p-4 shadow-sm" style={surface}>
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold">
                            <Search className="size-4" style={{ color: theme.accent.base }} />
                            <span>全网搜索与任意网址直达</span>
                        </div>
                        <div className="inline-flex items-center gap-1 rounded-xl border p-0.5 text-xs" style={{ borderColor: theme.node.stroke }}>
                            {SEARCH_ENGINES.map((engine) => {
                                const active = searchEngine === engine.id;
                                return (
                                    <button
                                        key={engine.id}
                                        type="button"
                                        onClick={() => setSearchEngine(engine.id)}
                                        className="rounded-lg px-2.5 py-1 font-medium transition"
                                        style={
                                            active
                                                ? { background: theme.accent.soft, color: theme.accent.base }
                                                : { color: theme.node.muted }
                                        }
                                    >
                                        {engine.label}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <form onSubmit={handleSearchSubmit} className="flex flex-wrap gap-2.5">
                        <div
                            className="flex min-w-[260px] flex-1 items-center gap-2.5 rounded-xl border px-3.5 py-2.5 transition focus-within:border-[#0ea977]/60"
                            style={{
                                borderColor: theme.node.stroke,
                                background: dark ? "rgba(0,0,0,0.22)" : "rgba(255,255,255,0.7)",
                            }}
                        >
                            <Globe className="size-4 shrink-0 opacity-50" />
                            <input
                                type="text"
                                value={searchInput}
                                onChange={(event) => setSearchInput(event.target.value)}
                                placeholder={`使用 ${SEARCH_ENGINES.find((e) => e.id === searchEngine)?.label || "Bing"} 搜索关键词，或直接输入 https:// 网址...`}
                                className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                                style={{ color: theme.node.text }}
                            />
                        </div>
                        <Button type="primary" htmlType="submit" className="!h-11 !rounded-xl !px-5 font-medium">
                            搜索 / 打开网页
                        </Button>
                    </form>
                </section>

                {/* 7 Fixed AI Web Channels */}
                <section className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-sm font-semibold">固定网页渠道（{WEB_SITES.length} 站）</h2>
                        <span className="text-xs text-muted-foreground">
                            进入任意画布后，点击顶栏「浏览器」同样内置这 7 站并延续同一套登录态
                        </span>
                    </div>

                    <div className="grid gap-3.5 md:grid-cols-2 xl:grid-cols-3">
                        {WEB_SITES.map((site) => {
                            const siteState = sites[site.id];
                            const acc = getActiveAccount(siteState);
                            const isLoggedIn = acc?.status === "logged-in";
                            const needsVerify = acc?.status === "needs-verify";
                            const isAlive = tabs.some((tab) => tab.siteId === site.id);
                            const checking = checkingSite === site.id;

                            return (
                                <div
                                    key={site.id}
                                    className="flex flex-col justify-between rounded-2xl border p-4 transition hover:border-[#0ea977]/45"
                                    style={{
                                        ...surface,
                                        borderColor: isLoggedIn ? `${theme.accent.base}55` : theme.glass.border,
                                    }}
                                >
                                    <div>
                                        <div className="flex items-start justify-between gap-3">
                                            <div className="flex min-w-0 items-center gap-3">
                                                <div
                                                    className="grid size-11 shrink-0 place-items-center rounded-xl border"
                                                    style={{
                                                        borderColor: theme.node.stroke,
                                                        background: dark ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.03)",
                                                    }}
                                                >
                                                    <img
                                                        src={site.icon}
                                                        alt={site.name}
                                                        className={`size-6 ${site.invertInDark ? "dark:invert" : ""}`}
                                                    />
                                                </div>
                                                <div className="min-w-0">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        <span className="truncate text-base font-semibold">{site.name}</span>
                                                        <span
                                                            className={`size-2 rounded-full ${
                                                                isLoggedIn
                                                                    ? "bg-emerald-500"
                                                                    : needsVerify
                                                                      ? "bg-amber-500"
                                                                      : "bg-stone-400/60"
                                                            }`}
                                                        />
                                                    </div>
                                                    <div className="mt-0.5 truncate text-xs text-muted-foreground">
                                                        {site.domain}
                                                    </div>
                                                </div>
                                            </div>

                                            <Switch
                                                size="small"
                                                aria-label={`启用 ${site.name}`}
                                                checked={Boolean(siteState?.enabled)}
                                                onChange={(checked) => setSiteEnabled(site.id, checked)}
                                            />
                                        </div>

                                        <div className="mt-3 flex flex-wrap items-center gap-1.5">
                                            {site.capabilities.map((cap) => (
                                                <span
                                                    key={cap}
                                                    className="rounded-md bg-black/5 px-2 py-0.5 text-[11px] font-medium opacity-80 dark:bg-white/10"
                                                >
                                                    {webCapabilityLabel(cap)}
                                                </span>
                                            ))}
                                            <span
                                                className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                                                    isLoggedIn
                                                        ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                                                        : needsVerify
                                                          ? "bg-amber-500/12 text-amber-600 dark:text-amber-400"
                                                          : "bg-black/5 text-muted-foreground dark:bg-white/8"
                                                }`}
                                            >
                                                {acc?.accountHint
                                                    ? `${WEB_ACCOUNT_STATUS_LABEL[acc.status]} · ${acc.accountHint}`
                                                    : WEB_ACCOUNT_STATUS_LABEL[acc?.status || "unknown"]}
                                            </span>
                                            {isAlive && (
                                                <span className="rounded-md bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                                                    保活中
                                                </span>
                                            )}
                                        </div>

                                        {(siteState?.accounts.length || 0) > 0 && (
                                            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                                                {siteState.accounts.map((item) => {
                                                    const activeAcc = item.profileKey === siteState.activeProfileKey;
                                                    return (
                                                        <button
                                                            key={item.profileKey}
                                                            type="button"
                                                            onClick={() => setActiveProfile(site.id, item.profileKey)}
                                                            className="inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] transition"
                                                            style={{
                                                                borderColor: activeAcc ? theme.accent.base : theme.node.stroke,
                                                                background: activeAcc ? theme.accent.soft : "transparent",
                                                                color: activeAcc ? theme.accent.base : theme.node.muted,
                                                            }}
                                                        >
                                                            <span
                                                                className={`size-1.5 rounded-full ${
                                                                    item.status === "logged-in"
                                                                        ? "bg-emerald-500"
                                                                        : item.status === "logged-out" ||
                                                                            item.status === "needs-verify" ||
                                                                            item.status === "quota"
                                                                          ? "bg-amber-500"
                                                                          : "bg-stone-400/60"
                                                                }`}
                                                            />
                                                            <span>{item.accountHint || item.label}</span>
                                                        </button>
                                                    );
                                                })}
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        const created = addSiteAccount(site.id);
                                                        handleOpenSite(site.id, created.profileKey);
                                                    }}
                                                    className="inline-flex items-center gap-0.5 rounded-lg border border-dashed px-2 py-0.5 text-[11px] opacity-75 transition hover:opacity-100"
                                                    style={{ borderColor: theme.node.stroke }}
                                                >
                                                    <Plus className="size-3" />
                                                    添加账号
                                                </button>
                                            </div>
                                        )}
                                    </div>

                                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-3" style={{ borderColor: theme.node.stroke }}>
                                        <div className="flex flex-wrap items-center gap-3">
                                            <Tooltip title="关闭时按天复用会话；开启后每次画布任务强制新建对话">
                                                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                                                    <Switch
                                                        size="small"
                                                        checked={Boolean(siteState?.autoNewChat)}
                                                        onChange={(checked) => setSiteAutoNewChat(site.id, checked)}
                                                    />
                                                    <span>新对话</span>
                                                </label>
                                            </Tooltip>
                                            <Tooltip title="额度用完或需验证时自动轮换下一个已登录账号重试">
                                                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                                                    <Switch
                                                        size="small"
                                                        checked={Boolean(siteState?.autoRotate)}
                                                        onChange={(checked) => setSiteAutoRotate(site.id, checked)}
                                                    />
                                                    <span>自动换号</span>
                                                </label>
                                            </Tooltip>
                                        </div>

                                        <div className="flex items-center gap-1.5">
                                            <Button
                                                size="small"
                                                icon={checking ? <LoaderCircle className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
                                                disabled={checking}
                                                onClick={() => void handleProbe(site.id, site.name)}
                                            >
                                                检测
                                            </Button>
                                            <Button
                                                size="small"
                                                type={isLoggedIn ? "default" : "primary"}
                                                icon={<ExternalLink className="size-3.5" />}
                                                onClick={() => handleOpenSite(site.id, acc?.profileKey)}
                                            >
                                                {isLoggedIn ? "打开" : "去登录"}
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </section>

                {/* User's Own Saved / Custom Sites */}
                <section className="rounded-2xl border p-4" style={surface}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h2 className="text-sm font-semibold">自定义收藏网页</h2>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                                添加你常用的素材站、提示词库或参考网页，随画布浏览器一并保留。
                            </p>
                        </div>
                        <Button
                            size="small"
                            icon={<BookmarkPlus className="size-3.5" />}
                            onClick={() => setAddingBookmark((prev) => !prev)}
                        >
                            {addingBookmark ? "取消添加" : "添加网页"}
                        </Button>
                    </div>

                    {addingBookmark && (
                        <form onSubmit={handleAddBookmark} className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3" style={{ borderColor: theme.node.stroke }}>
                            <input
                                type="text"
                                value={bmTitle}
                                onChange={(e) => setBmTitle(e.target.value)}
                                placeholder="名称（如：花瓣网）"
                                className="h-9 w-44 rounded-lg border bg-transparent px-3 text-xs outline-none"
                                style={{ borderColor: theme.node.stroke }}
                            />
                            <input
                                type="text"
                                value={bmUrl}
                                onChange={(e) => setBmUrl(e.target.value)}
                                placeholder="网址（如：https://huaban.com）"
                                className="h-9 min-w-[220px] flex-1 rounded-lg border bg-transparent px-3 text-xs outline-none"
                                style={{ borderColor: theme.node.stroke }}
                            />
                            <Button type="primary" size="small" htmlType="submit" className="!h-9 !px-4">
                                保存
                            </Button>
                        </form>
                    )}

                    <div className="mt-3 flex flex-wrap gap-2">
                        {customBookmarks.length > 0 ? (
                            customBookmarks.map((bm) => (
                                <div
                                    key={bm.id}
                                    className="group inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs transition hover:border-[#0ea977]/50"
                                    style={{ borderColor: theme.node.stroke }}
                                >
                                    <button
                                        type="button"
                                        onClick={() => openBrowserUrl(bm.url, bm.title)}
                                        className="flex items-center gap-1.5 font-medium hover:underline"
                                    >
                                        <Globe className="size-3.5 opacity-60" />
                                        <span>{bm.title}</span>
                                    </button>
                                    <button
                                        type="button"
                                        aria-label={`移除 ${bm.title}`}
                                        onClick={() => removeCustomBookmark(bm.id)}
                                        className="opacity-45 transition hover:text-rose-500 hover:opacity-100"
                                    >
                                        <Trash2 className="size-3" />
                                    </button>
                                </div>
                            ))
                        ) : (
                            <span className="text-xs text-muted-foreground">
                                暂未添加自定义网页，可点击右上角「添加网页」收藏任意站点，或直接使用上方搜索框浏览全网。
                            </span>
                        )}
                    </div>
                </section>
            </div>
        </main>
    );
}
