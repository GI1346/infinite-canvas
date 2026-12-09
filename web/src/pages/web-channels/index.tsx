import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { App, Button } from "antd";
import { BookmarkPlus, ExternalLink, Globe, LoaderCircle, Plus, RefreshCw, Search, Trash2 } from "lucide-react";

import { canvasGlass, canvasThemes } from "@/lib/canvas-theme";
import { CHANNEL_SITES } from "@/lib/channel-canvas/model-catalog";
import { resolveBrowserInputUrl, SEARCH_ENGINES } from "@/services/web-channels/catalog";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import {
    getDesktopChannelBridge,
    useChannelCanvasStore,
} from "@/stores/use-channel-canvas-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { useWebChannelStore } from "@/stores/use-web-channel-store";
import type { ChannelSiteId, SessionHealthStatus } from "@/types/channel-canvas";

interface FixedChannelSiteCard {
    id: ChannelSiteId;
    name: string;
    domain: string;
    url: string;
    icon?: string;
    invertInDark?: boolean;
    capabilities: string[];
}

const FIXED_CHANNEL_SITES: readonly FixedChannelSiteCard[] = [
    {
        id: "gemini",
        name: "Gemini",
        domain: "gemini.google.com",
        url: CHANNEL_SITES.gemini.url,
        icon: "/icons/gemini.svg",
        capabilities: ["对话", "图片", "GIF", "视频", "音频"],
    },
    {
        id: "flow",
        name: "Google Flow",
        domain: "flow.google.com",
        url: CHANNEL_SITES.flow.url,
        icon: "/icons/flow.svg",
        capabilities: ["图片", "视频"],
    },
    {
        id: "doubao",
        name: "豆包",
        domain: "www.doubao.com",
        url: CHANNEL_SITES.doubao.url,
        icon: "/icons/doubao.svg",
        capabilities: ["对话", "图片", "视频"],
    },
    {
        id: "libtv",
        name: "LibTV",
        domain: "www.liblib.tv/LibTV",
        url: CHANNEL_SITES.libtv.url,
        capabilities: ["图片", "视频"],
    },
];

const HEALTH_LABEL: Record<SessionHealthStatus, string> = {
    unknown: "未检测",
    logged_in: "已登录",
    login_required: "未登录",
    proxy_error: "代理异常",
};

export default function WebChannelsPage() {
    const navigate = useNavigate();
    const { message } = App.useApp();
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const dark = colorTheme === "dark";

    const profiles = useChannelCanvasStore((state) => state.profiles);
    const activeProfileBySite = useChannelCanvasStore((state) => state.activeProfileBySite);
    const setActiveSite = useChannelCanvasStore((state) => state.setActiveSite);
    const setDockOpen = useChannelCanvasStore((state) => state.setDockOpen);
    const selectProfileForSite = useChannelCanvasStore((state) => state.selectProfileForSite);
    const addProfileSlot = useChannelCanvasStore((state) => state.addProfileSlot);
    const setProfileHealth = useChannelCanvasStore((state) => state.setProfileHealth);

    const searchEngine = useWebChannelStore((state) => state.searchEngine);
    const customBookmarks = useWebChannelStore((state) => state.customBookmarks);
    const setSearchEngine = useWebChannelStore((state) => state.setSearchEngine);
    const addCustomBookmark = useWebChannelStore((state) => state.addCustomBookmark);
    const removeCustomBookmark = useWebChannelStore((state) => state.removeCustomBookmark);
    const openBrowserUrl = useWebChannelStore((state) => state.openBrowserUrl);

    const [searchInput, setSearchInput] = useState("");
    const [checkingSite, setCheckingSite] = useState<ChannelSiteId | null>(null);
    const [probingAll, setProbingAll] = useState(false);
    const [addingBookmark, setAddingBookmark] = useState(false);
    const [bmTitle, setBmTitle] = useState("");
    const [bmUrl, setBmUrl] = useState("");

    const bridge = getDesktopChannelBridge();
    const surface = canvasGlass(theme);

    const getActiveProfile = (siteId: ChannelSiteId) => {
        const activeId = activeProfileBySite[siteId];
        return (
            profiles.find((p) => p.site === siteId && p.profileId === activeId) ||
            profiles.find((p) => p.site === siteId)
        );
    };

    const loggedInCount = FIXED_CHANNEL_SITES.filter(
        (site) => getActiveProfile(site.id)?.health === "logged_in",
    ).length;

    const handleOpenInCanvasDock = (siteId: ChannelSiteId, profileId?: string) => {
        if (profileId) selectProfileForSite(siteId, profileId);
        setActiveSite(siteId);
        setDockOpen(true);

        const canvasState = useCanvasStore.getState();
        const latestProject = canvasState.projects[0];
        const targetProjectId = latestProject?.id || canvasState.createProject();
        navigate(`/canvas/${encodeURIComponent(targetProjectId)}`);
    };

    const handleSearchSubmit = (event: React.FormEvent) => {
        event.preventDefault();
        const url = resolveBrowserInputUrl(searchInput, searchEngine);
        if (!url) return;
        openBrowserUrl(url, searchInput.trim());
    };

    const handleProbe = async (siteId: ChannelSiteId, siteName: string) => {
        const profile = getActiveProfile(siteId);
        if (!profile) return;
        if (!bridge) {
            message.warning("仅在桌面端支持实时检测持久化登录状态");
            return;
        }
        setCheckingSite(siteId);
        try {
            const res = await bridge.checkHealth({ site: siteId, profileId: profile.profileId });
            setProfileHealth(profile.profileId, res.health);
            if (res.health === "logged_in") {
                message.success(`${siteName} 登录有效`);
            } else if (res.health === "proxy_error") {
                message.warning(`${siteName} 代理连接异常，请检查网络或代理设置`);
            } else {
                message.info(`${siteName} 尚未登录，点击「打开」在右侧网页渠道中登录`);
            }
        } catch {
            message.error(`检测 ${siteName} 登录状态失败`);
        } finally {
            setCheckingSite(null);
        }
    };

    const handleProbeAll = async () => {
        if (!bridge) {
            message.warning("仅在桌面端支持检测 Cookie 登录态");
            return;
        }
        setProbingAll(true);
        try {
            for (const site of FIXED_CHANNEL_SITES) {
                const profile = getActiveProfile(site.id);
                if (!profile) continue;
                try {
                    const res = await bridge.checkHealth({ site: site.id, profileId: profile.profileId });
                    setProfileHealth(profile.profileId, res.health);
                } catch {}
            }
            message.success("已刷新 4 个网页渠道登录状态");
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
                                已登录 {loggedInCount} / {FIXED_CHANNEL_SITES.length}
                            </span>
                        </div>
                        <p className="mt-2 text-sm text-muted-foreground">
                            统一管理 4 大持久化网页渠道账号与自由检索工作台，与画布右侧「网页渠道」侧栏共用同一套独立持久登录态。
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
                            onClick={() => handleOpenInCanvasDock("gemini")}
                        >
                            前往画布打开网页渠道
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

                {/* 4 Fixed AI Web Channels */}
                <section className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-sm font-semibold">固定网页渠道 (4 站)</h2>
                        <span className="text-xs text-muted-foreground">
                            进入任意画布后，点击顶栏「网页渠道」将在右侧打开这 4 站并延续同一套登录态
                        </span>
                    </div>

                    <div className="grid gap-3.5 md:grid-cols-2">
                        {FIXED_CHANNEL_SITES.map((site) => {
                            const siteProfiles = profiles.filter((p) => p.site === site.id);
                            const activeProfile = getActiveProfile(site.id);
                            const health = activeProfile?.health ?? "unknown";
                            const isLoggedIn = health === "logged_in";
                            const isError = health === "proxy_error";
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
                                                    {site.icon ? (
                                                        <img
                                                            src={site.icon}
                                                            alt={site.name}
                                                            className={`size-6 ${site.invertInDark ? "dark:invert" : ""}`}
                                                        />
                                                    ) : (
                                                        <span className="text-sm font-bold" style={{ color: theme.accent.base }}>
                                                            LT
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="min-w-0">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        <span className="truncate text-base font-semibold">{site.name}</span>
                                                        <span
                                                            className={`size-2 rounded-full ${
                                                                isLoggedIn
                                                                    ? "bg-emerald-500"
                                                                    : isError
                                                                      ? "bg-red-500"
                                                                      : "bg-stone-400/60"
                                                            }`}
                                                        />
                                                    </div>
                                                    <div className="mt-0.5 truncate text-xs text-muted-foreground">
                                                        {site.domain}
                                                    </div>
                                                </div>
                                            </div>

                                            <span
                                                className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium ${
                                                    isLoggedIn
                                                        ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                                                        : isError
                                                          ? "bg-red-500/12 text-red-600 dark:text-red-400"
                                                          : "bg-black/5 text-muted-foreground dark:bg-white/8"
                                                }`}
                                            >
                                                {HEALTH_LABEL[health]}
                                            </span>
                                        </div>

                                        <div className="mt-3 flex flex-wrap items-center gap-1.5">
                                            {site.capabilities.map((cap) => (
                                                <span
                                                    key={cap}
                                                    className="rounded-md bg-black/5 px-2 py-0.5 text-[11px] font-medium opacity-80 dark:bg-white/10"
                                                >
                                                    {cap}
                                                </span>
                                            ))}
                                        </div>

                                        {/* 多账号槽位切换 + 添加账号（与画布右侧网页渠道共用持久 Profile） */}
                                        <div className="mt-3 flex flex-wrap items-center gap-1.5">
                                            {siteProfiles.map((slot) => {
                                                const isActiveSlot = slot.profileId === activeProfile?.profileId;
                                                return (
                                                    <button
                                                        key={slot.profileId}
                                                        type="button"
                                                        onClick={() => selectProfileForSite(site.id, slot.profileId)}
                                                        className="inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] transition outline-none"
                                                        style={{
                                                            borderColor: isActiveSlot ? theme.accent.base : theme.node.stroke,
                                                            background: isActiveSlot ? theme.accent.soft : "transparent",
                                                            color: isActiveSlot ? theme.accent.base : theme.node.muted,
                                                        }}
                                                    >
                                                        <span
                                                            className={`size-1.5 rounded-full ${
                                                                slot.health === "logged_in"
                                                                    ? "bg-emerald-500"
                                                                    : slot.health === "proxy_error"
                                                                      ? "bg-red-500"
                                                                      : "bg-stone-400/60"
                                                            }`}
                                                        />
                                                        <span>{slot.label}</span>
                                                    </button>
                                                );
                                            })}
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const created = addProfileSlot(site.id);
                                                    handleOpenInCanvasDock(site.id, created.profileId);
                                                }}
                                                className="inline-flex items-center gap-0.5 rounded-lg border border-dashed px-2 py-0.5 text-[11px] opacity-75 transition hover:opacity-100"
                                                style={{ borderColor: theme.node.stroke }}
                                            >
                                                <Plus className="size-3" />
                                                添加账号
                                            </button>
                                        </div>
                                    </div>

                                    <div
                                        className="mt-4 flex items-center justify-end gap-1.5 border-t pt-3"
                                        style={{ borderColor: theme.node.stroke }}
                                    >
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
                                            onClick={() => handleOpenInCanvasDock(site.id, activeProfile?.profileId)}
                                        >
                                            打开
                                        </Button>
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
