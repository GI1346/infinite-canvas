import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
    ArrowLeft,
    ArrowRight,
    BookmarkPlus,
    CheckCircle2,
    Globe,
    LoaderCircle,
    Maximize2,
    Minimize2,
    Minus,
    Plus,
    RefreshCw,
    RotateCw,
    Search,
    ShieldAlert,
    Trash2,
    X,
} from "lucide-react";
import { App } from "antd";

import { canvasGlass, canvasThemes } from "@/lib/canvas-theme";
import {
    ensureSiteTab,
    isDesktopBrowserAvailable,
    probeSiteLogin,
    syncAllWebSiteCookieStates,
} from "@/services/web-channels/bridge";
import {
    getWebSiteMeta,
    resolveBrowserInputUrl,
    SEARCH_ENGINES,
    WEB_SITES,
    webCapabilityLabel,
} from "@/services/web-channels/catalog";
import type { WebSiteId } from "@/services/web-channels/types";
import { useConfigStore } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import {
    BROWSER_START_TAB_ID,
    getActiveAccount,
    useWebChannelStore,
} from "@/stores/use-web-channel-store";

const MIN_WIDTH = 640;
const MIN_HEIGHT = 440;

const DEFAULT_VERTICAL_GAP = 52;

function defaultWidthForViewport(vw: number) {
    return Math.round(Math.max(MIN_WIDTH, Math.min(vw - 96, vw * 0.8)));
}

function hasCoveringOverlayOnPage(): boolean {
    if (typeof document === "undefined") return false;
    const modalWraps = document.querySelectorAll<HTMLElement>(
        '.ant-modal-wrap, .ant-drawer-open, [data-generation-expanded], [role="dialog"]:not([data-canvas-browser-layer])',
    );
    for (const el of modalWraps) {
        if (el.closest("[data-canvas-browser-layer]")) continue;
        const style = getComputedStyle(el);
        if (style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0) {
            return true;
        }
    }
    const poppers = document.querySelectorAll<HTMLElement>(
        ".ant-popover:not(.ant-popover-hidden), .ant-dropdown:not(.ant-dropdown-hidden), [data-radix-popper-content-wrapper], [data-node-create-goo-menu], [data-config-mention-menu], [data-canvas-resource-mention-menu]",
    );
    for (const el of poppers) {
        const style = getComputedStyle(el);
        if (style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0) {
            const rect = el.getBoundingClientRect();
            if (rect.width > 10 && rect.height > 10) return true;
        }
    }
    return false;
}

export function CanvasBrowserLayer() {
    const { message } = App.useApp();
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const dark = colorTheme === "dark";

    const isConfigOpen = useConfigStore((state) => state.isConfigOpen);
    const browserOpen = useWebChannelStore((state) => state.browserOpen);
    const browserMaximized = useWebChannelStore((state) => state.browserMaximized);
    const browserBounds = useWebChannelStore((state) => state.browserBounds);
    const browserBoundsCustomized = useWebChannelStore((state) => state.browserBoundsCustomized);
    const tabs = useWebChannelStore((state) => state.tabs);
    const activeTabId = useWebChannelStore((state) => state.activeTabId);
    const sites = useWebChannelStore((state) => state.sites);
    const searchEngine = useWebChannelStore((state) => state.searchEngine);
    const customBookmarks = useWebChannelStore((state) => state.customBookmarks);
    const pendingSiteOpen = useWebChannelStore((state) => state.pendingSiteOpen);
    const pendingUrlOpen = useWebChannelStore((state) => state.pendingUrlOpen);

    const closeBrowser = useWebChannelStore((state) => state.closeBrowser);
    const setBrowserMaximized = useWebChannelStore((state) => state.setBrowserMaximized);
    const setBrowserBounds = useWebChannelStore((state) => state.setBrowserBounds);
    const setActiveTabId = useWebChannelStore((state) => state.setActiveTabId);
    const setSearchEngine = useWebChannelStore((state) => state.setSearchEngine);
    const addCustomBookmark = useWebChannelStore((state) => state.addCustomBookmark);
    const removeCustomBookmark = useWebChannelStore((state) => state.removeCustomBookmark);
    const removeTab = useWebChannelStore((state) => state.removeTab);
    const patchTabFromSnapshot = useWebChannelStore((state) => state.patchTabFromSnapshot);
    const clearPendingSiteOpen = useWebChannelStore((state) => state.clearPendingSiteOpen);
    const clearPendingUrlOpen = useWebChannelStore((state) => state.clearPendingUrlOpen);

    const desktopAvailable = isDesktopBrowserAvailable();
    const viewportRef = useRef<HTMLDivElement>(null);
    const [urlDraft, setUrlDraft] = useState("");
    const [startSearchDraft, setStartSearchDraft] = useState("");
    const [addingBookmark, setAddingBookmark] = useState(false);
    const [bmTitle, setBmTitle] = useState("");
    const [bmUrl, setBmUrl] = useState("");
    const [probingSite, setProbingSite] = useState(false);
    const [occludedByModal, setOccludedByModal] = useState(false);
    const [viewportSize, setViewportSize] = useState(() => ({
        width: typeof window !== "undefined" ? window.innerWidth : 1280,
        height: typeof window !== "undefined" ? window.innerHeight : 800,
    }));
    // Reuse the saved width; manual height and position only apply until the next default layout.
    const [hasManualBounds, setHasManualBounds] = useState(false);
    const backdropDownRef = useRef(false);
    const dragRef = useRef<{
        mode: "move" | "resize";
        startX: number;
        startY: number;
        originBounds: typeof browserBounds;
    } | null>(null);

    const activeTab = useMemo(
        () => (activeTabId === BROWSER_START_TAB_ID ? null : tabs.find((item) => item.tabId === activeTabId) || null),
        [activeTabId, tabs],
    );

    useEffect(() => {
        setUrlDraft(activeTab?.url || "");
    }, [activeTab?.tabId, activeTab?.url]);

    // Sync persisted cookies & live main-process tabs once when workspace mounts.
    useEffect(() => {
        if (!desktopAvailable) return;
        void syncAllWebSiteCookieStates();
    }, [desktopAvailable]);

    // Subscribe to main-process tab navigation/title/loading events & auto-probe login on page load.
    useEffect(() => {
        if (!desktopAvailable || !window.blinkflowBrowser) return;
        const probeTimers = new Map<string, number>();
        const off = window.blinkflowBrowser.onTabEvent((event) => {
            if (event.snapshot) {
                patchTabFromSnapshot(event.snapshot);
            }
            if ((event.type === "loaded" || event.type === "navigated") && event.snapshot?.siteId) {
                const siteId = event.snapshot.siteId as WebSiteId;
                const tabId = event.tabId;
                const profileKey = event.snapshot.profileKey;
                const existingTimer = probeTimers.get(tabId);
                if (existingTimer) window.clearTimeout(existingTimer);
                probeTimers.set(
                    tabId,
                    window.setTimeout(() => {
                        probeTimers.delete(tabId);
                        void probeSiteLogin(siteId, tabId, profileKey);
                    }, 900),
                );
            }
        });
        return () => {
            off();
            probeTimers.forEach((timer) => window.clearTimeout(timer));
        };
    }, [desktopAvailable, patchTabFromSnapshot]);

    // Open a specific fixed AI site tab.
    const openSiteInTab = useCallback(
        async (siteId: WebSiteId, profileKey?: string) => {
            const siteMeta = getWebSiteMeta(siteId);
            if (!desktopAvailable) {
                message.warning("内置保活浏览器仅在 BlinkFlow 桌面端（Electron）可用");
                if (siteMeta?.url) window.open(siteMeta.url, "_blank", "noopener,noreferrer");
                return;
            }
            try {
                const { tabId } = await ensureSiteTab(siteId, { activate: true, profileKey });
                setActiveTabId(tabId);
            } catch (error) {
                message.error(error instanceof Error ? error.message : "打开网页标签失败");
            }
        },
        [desktopAvailable, message, setActiveTabId],
    );

    // Open an arbitrary URL or search result tab.
    const openUrlInTab = useCallback(
        async (rawInput: string, inCurrentTab = false) => {
            const resolved = resolveBrowserInputUrl(rawInput, searchEngine);
            if (!resolved) return;
            if (!desktopAvailable || !window.blinkflowBrowser) {
                message.warning("内置保活浏览器仅在 BlinkFlow 桌面端（Electron）可用");
                window.open(resolved, "_blank", "noopener,noreferrer");
                return;
            }
            try {
                if (inCurrentTab && activeTab) {
                    const snap = await window.blinkflowBrowser.navigate({ tabId: activeTab.tabId, url: resolved });
                    patchTabFromSnapshot(snap);
                    return;
                }
                const matchedSite = WEB_SITES.find((s) => resolved.includes(s.domain));
                if (matchedSite && !rawInput.includes("search?") && !rawInput.includes("/s?wd=")) {
                    const { tabId } = await ensureSiteTab(matchedSite.id, { activate: true, url: resolved });
                    setActiveTabId(tabId);
                    return;
                }
                const tabId = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
                const snap = await window.blinkflowBrowser.openTab({
                    tabId,
                    url: resolved,
                    profileKey: matchedSite ? `${matchedSite.id}-default` : "default",
                    siteId: matchedSite?.id,
                    activate: true,
                });
                patchTabFromSnapshot(snap);
                setActiveTabId(snap.tabId);
            } catch (error) {
                message.error(error instanceof Error ? error.message : "打开网页失败");
            }
        },
        [activeTab, desktopAvailable, message, patchTabFromSnapshot, searchEngine, setActiveTabId],
    );

    useEffect(() => {
        if (!pendingSiteOpen) return;
        const { siteId, profileKey, nonce } = pendingSiteOpen;
        clearPendingSiteOpen(nonce);
        void openSiteInTab(siteId, profileKey);
    }, [pendingSiteOpen, clearPendingSiteOpen, openSiteInTab]);

    useEffect(() => {
        if (!pendingUrlOpen) return;
        const { url, nonce } = pendingUrlOpen;
        clearPendingUrlOpen(nonce);
        void openUrlInTab(url, false);
    }, [pendingUrlOpen, clearPendingUrlOpen, openUrlInTab]);

    // Watch for modals/menus so native WebContentsView never covers app dialogs.
    useEffect(() => {
        if (!browserOpen || !desktopAvailable) {
            setOccludedByModal(false);
            return;
        }
        const check = () => {
            setOccludedByModal(isConfigOpen || hasCoveringOverlayOnPage());
        };
        check();
        const observer = new MutationObserver(check);
        observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["class", "style", "data-state"],
        });
        return () => observer.disconnect();
    }, [browserOpen, desktopAvailable, isConfigOpen]);

    // Sync native WebContentsView bounds & visibility with the browser content box.
    const syncNativeLayout = useCallback(() => {
        if (!desktopAvailable || !window.blinkflowBrowser) return;
        const shouldShowNative = Boolean(browserOpen && !occludedByModal && activeTab && activeTabId !== BROWSER_START_TAB_ID);
        if (!shouldShowNative) {
            void window.blinkflowBrowser.setLayout({
                visible: false,
                activeTabId: activeTab?.tabId || "",
            });
            return;
        }
        const rect = viewportRef.current?.getBoundingClientRect();
        if (!rect || rect.width < 80 || rect.height < 80) {
            void window.blinkflowBrowser.setLayout({ visible: false });
            return;
        }
        void window.blinkflowBrowser.setLayout({
            visible: true,
            activeTabId: activeTab!.tabId,
            bounds: {
                x: Math.round(rect.left),
                y: Math.round(rect.top),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
            },
        });
    }, [activeTab, activeTabId, browserOpen, desktopAvailable, occludedByModal]);

    useLayoutEffect(() => {
        if (!browserOpen || browserMaximized) setHasManualBounds(false);
    }, [browserOpen, browserMaximized]);

    useLayoutEffect(() => {
        if (!browserOpen) return;
        const onResize = () => {
            const { innerWidth: width, innerHeight: height } = window;
            setViewportSize((size) => size.width === width && size.height === height ? size : { width, height });
            setHasManualBounds(false);
        };
        onResize();
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, [browserOpen]);

    useLayoutEffect(() => {
        syncNativeLayout();
    }, [syncNativeLayout, browserBounds, browserBoundsCustomized, browserMaximized, hasManualBounds, viewportSize]);

    useEffect(() => {
        const el = viewportRef.current;
        if (!browserOpen || !desktopAvailable || !el) return;
        const ro = new ResizeObserver(syncNativeLayout);
        ro.observe(el);
        return () => ro.disconnect();
    }, [browserOpen, desktopAvailable, syncNativeLayout]);

    // Window drag / resize pointer handlers.
    useEffect(() => {
        const onPointerMove = (event: PointerEvent) => {
            const drag = dragRef.current;
            if (!drag) return;
            const dx = event.clientX - drag.startX;
            const dy = event.clientY - drag.startY;
            setHasManualBounds(true);
            const vw = window.innerWidth;
            const vh = window.innerHeight;
            if (drag.mode === "move") {
                const nextX = Math.max(8, Math.min(vw - 240, drag.originBounds.x + dx));
                const nextY = Math.max(52, Math.min(vh - 120, drag.originBounds.y + dy));
                setBrowserBounds({ ...drag.originBounds, x: nextX, y: nextY });
            } else {
                const nextW = Math.max(MIN_WIDTH, Math.min(vw - drag.originBounds.x - 8, drag.originBounds.width + dx));
                const nextH = Math.max(MIN_HEIGHT, Math.min(vh - drag.originBounds.y - 8, drag.originBounds.height + dy));
                setBrowserBounds({ ...drag.originBounds, width: nextW, height: nextH });
            }
        };
        const onPointerUp = () => {
            dragRef.current = null;
        };
        window.addEventListener("pointermove", onPointerMove);
        window.addEventListener("pointerup", onPointerUp);
        return () => {
            window.removeEventListener("pointermove", onPointerMove);
            window.removeEventListener("pointerup", onPointerUp);
        };
    }, [setBrowserBounds]);

    const handleCloseTab = async (tabId: string) => {
        removeTab(tabId);
        if (desktopAvailable && window.blinkflowBrowser) {
            await window.blinkflowBrowser.closeTab({ tabId }).catch(() => {});
        }
    };

    const handleControl = async (action: "back" | "forward" | "reload" | "zoom", zoomFactor?: number) => {
        if (!activeTab || !desktopAvailable || !window.blinkflowBrowser) return;
        try {
            const snap = await window.blinkflowBrowser.control({ tabId: activeTab.tabId, action, zoomFactor });
            patchTabFromSnapshot(snap);
        } catch {
            // Ignore transient control error.
        }
    };

    const handleManualLoginProbe = async () => {
        if (!activeTab?.siteId) return;
        setProbingSite(true);
        try {
            const res = await probeSiteLogin(activeTab.siteId, activeTab.tabId, activeTab.profileKey);
            const siteName = getWebSiteMeta(activeTab.siteId)?.name || activeTab.siteId;
            if (res.status === "logged-in") {
                message.success(`${siteName} 已登录，可在画布节点模型选择器中直接调用`);
            } else if (res.status === "needs-verify") {
                message.warning(res.detail || `${siteName} 需要先在页面完成安全验证`);
            } else {
                message.info((activeTab.siteId === "deepseek" && res.detail) || `${siteName} 尚未检测到登录态，请先在页面中登录账号`);
            }
        } finally {
            setProbingSite(false);
        }
    };

    const handleSaveStartBookmark = (event: React.FormEvent) => {
        event.preventDefault();
        const url = resolveBrowserInputUrl(bmUrl, searchEngine);
        if (!url) return;
        addCustomBookmark(bmTitle, url);
        setBmTitle("");
        setBmUrl("");
        setAddingBookmark(false);
    };

    if (!browserOpen) return null;

    const vw = viewportSize.width;
    const vh = viewportSize.height;
    const width = browserBoundsCustomized ? browserBounds.width : defaultWidthForViewport(vw);
    const clampedWidth = Math.min(width, Math.max(MIN_WIDTH, vw - 32));
    const clampedHeight = hasManualBounds ? Math.min(browserBounds.height, Math.max(MIN_HEIGHT, vh - 84)) : Math.max(0, vh - 2 * DEFAULT_VERTICAL_GAP);
    const clampedLeft = hasManualBounds ? Math.max(16, Math.min(browserBounds.x, Math.max(16, vw - clampedWidth - 16))) : (vw - clampedWidth) / 2;
    const clampedTop = hasManualBounds ? Math.max(DEFAULT_VERTICAL_GAP, Math.min(browserBounds.y, vh - clampedHeight - 16)) : DEFAULT_VERTICAL_GAP;

    const frameStyle: React.CSSProperties = browserMaximized
        ? { left: 16, top: 64, right: 16, bottom: 16 }
        : {
              left: clampedLeft,
              top: clampedTop,
              width: clampedWidth,
              height: clampedHeight,
          };

    const zoomPercent = Math.round((activeTab?.zoomFactor || 1) * 100);
    const activeSiteMeta = activeTab?.siteId ? getWebSiteMeta(activeTab.siteId) : undefined;
    const activeSiteAcc = activeTab?.siteId ? sites[activeTab.siteId]?.accounts.find((acc) => acc.profileKey === activeTab.profileKey) : undefined;
    const activeEngineMeta = SEARCH_ENGINES.find((e) => e.id === searchEngine) || SEARCH_ENGINES[0];

    return createPortal(
        <div
            data-canvas-browser-layer
            data-canvas-browser-backdrop
            data-canvas-overlay
            data-canvas-no-zoom
            data-canvas-shortcuts-ignore
            className="fixed inset-0 z-[85]"
            style={{
                background: dark ? "rgba(7, 10, 14, 0.42)" : "rgba(241, 245, 249, 0.36)",
                backdropFilter: "blur(10px) saturate(125%)",
                WebkitBackdropFilter: "blur(10px) saturate(125%)",
            }}
            onPointerDown={(event) => {
                event.stopPropagation();
                backdropDownRef.current = event.target === event.currentTarget && !dragRef.current;
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                const startedOnBackdrop = backdropDownRef.current;
                backdropDownRef.current = false;
                if (startedOnBackdrop && event.target === event.currentTarget && !dragRef.current) {
                    closeBrowser();
                }
            }}
        >
            <div
                className="fixed flex flex-col overflow-hidden rounded-2xl border shadow-2xl"
                style={{
                    ...frameStyle,
                    ...canvasGlass(theme),
                    background: dark ? "#14161a" : "#f8fafc",
                    borderColor: theme.node.stroke,
                    color: theme.node.text,
                }}
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
                onWheel={(event) => event.stopPropagation()}
            >
            {/* Tab Bar (Draggable) */}
            <div
                className="flex h-10 shrink-0 select-none items-center gap-1 border-b px-2"
                style={{
                    borderColor: theme.node.stroke,
                    background: dark ? "#1a1d23" : "#eef2f6",
                }}
                onPointerDown={(event) => {
                    if (browserMaximized) return;
                    if ((event.target as HTMLElement).closest("button, input")) return;
                    dragRef.current = {
                        mode: "move",
                        startX: event.clientX,
                        startY: event.clientY,
                        originBounds: {
                            x: clampedLeft,
                            y: clampedTop,
                            width: clampedWidth,
                            height: clampedHeight,
                        },
                    };
                }}
                onDoubleClick={(event) => {
                    if ((event.target as HTMLElement).closest("button, input")) return;
                    setBrowserMaximized(!browserMaximized);
                }}
            >
                <button
                    type="button"
                    onClick={() => setActiveTabId(BROWSER_START_TAB_ID)}
                    className={`flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition ${
                        activeTabId === BROWSER_START_TAB_ID
                            ? "bg-[#0ea977]/15 text-[#0ea977] dark:bg-[#37d39b]/18 dark:text-[#37d39b]"
                            : "opacity-75 hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
                    }`}
                    title="起始页（7 大 AI 网页渠道 + 搜索导航）"
                >
                    <Globe className="size-3.5" />
                    <span>起始页</span>
                </button>

                <div className="thin-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                    {tabs.map((tab) => {
                        const site = tab.siteId ? getWebSiteMeta(tab.siteId) : undefined;
                        const acc = tab.siteId ? sites[tab.siteId]?.accounts.find((account) => account.profileKey === tab.profileKey) : undefined;
                        const isActive = tab.tabId === activeTabId;
                        return (
                            <div
                                key={tab.tabId}
                                role="tab"
                                aria-selected={isActive}
                                onClick={() => setActiveTabId(tab.tabId)}
                                className={`group flex h-7 max-w-[180px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2 text-xs transition ${
                                    isActive
                                        ? "border-black/10 bg-white font-medium shadow-xs dark:border-white/15 dark:bg-[#252932]"
                                        : "border-transparent opacity-75 hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/8"
                                }`}
                            >
                                {tab.loading ? (
                                    <LoaderCircle className="size-3.5 shrink-0 animate-spin opacity-70" />
                                ) : site ? (
                                    <img
                                        src={site.icon}
                                        alt=""
                                        className={`size-3.5 shrink-0 ${site.invertInDark ? "dark:invert" : ""}`}
                                    />
                                ) : (
                                    <Globe className="size-3.5 shrink-0 opacity-65" />
                                )}
                                <span className="min-w-0 flex-1 truncate">{site?.shortName || tab.title}</span>
                                {acc?.status === "logged-in" && (
                                    <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" title="已登录" />
                                )}
                                {acc?.status === "needs-verify" && (
                                    <span className="size-1.5 shrink-0 rounded-full bg-amber-500" title="需人工验证" />
                                )}
                                <button
                                    type="button"
                                    aria-label={`关闭 ${site?.name || tab.title} 标签页`}
                                    title="关闭标签页并释放进程（登录状态仍保留）"
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        void handleCloseTab(tab.tabId);
                                    }}
                                    className="grid size-4 shrink-0 place-items-center rounded opacity-60 transition hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/15"
                                >
                                    <X className="size-3" />
                                </button>
                            </div>
                        );
                    })}
                    <button
                        type="button"
                        aria-label="打开新标签页"
                        title="返回起始页打开新网站或搜索"
                        onClick={() => setActiveTabId(BROWSER_START_TAB_ID)}
                        className="grid size-7 shrink-0 place-items-center rounded-lg opacity-70 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
                    >
                        <Plus className="size-3.5" />
                    </button>
                </div>

                {/* Window controls */}
                <div className="flex shrink-0 items-center gap-1">
                    <span
                        className="hidden items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400 md:inline-flex"
                        title="收起浮层或切换标签后，已打开的标签页会在后台自动保活"
                    >
                        <span className="size-1.5 rounded-full bg-current" />
                        后台保活 {tabs.length}
                    </span>
                    <button
                        type="button"
                        aria-label={browserMaximized ? "还原窗口" : "最大化窗口"}
                        title={browserMaximized ? "还原" : "最大化"}
                        onClick={() => setBrowserMaximized(!browserMaximized)}
                        className="grid size-7 place-items-center rounded-lg opacity-75 transition hover:bg-black/8 hover:opacity-100 dark:hover:bg-white/10"
                    >
                        {browserMaximized ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
                    </button>
                    <button
                        type="button"
                        aria-label="收起到后台保活"
                        title="收起浏览器浮层（已打开的网页标签页将继续在后台保活）"
                        onClick={closeBrowser}
                        className="grid size-7 place-items-center rounded-lg opacity-75 transition hover:bg-black/8 hover:opacity-100 dark:hover:bg-white/10"
                    >
                        <X className="size-4" />
                    </button>
                </div>
            </div>

            {/* Address & Search Toolbar */}
            <div
                className="flex h-10 shrink-0 items-center gap-1.5 border-b px-2.5 text-xs"
                style={{
                    borderColor: theme.node.stroke,
                    background: dark ? "#181b21" : "#f4f6f9",
                }}
            >
                <button
                    type="button"
                    aria-label="后退"
                    disabled={!activeTab?.canGoBack}
                    onClick={() => void handleControl("back")}
                    className="grid size-7 shrink-0 place-items-center rounded-lg transition hover:bg-black/5 disabled:opacity-30 dark:hover:bg-white/10"
                >
                    <ArrowLeft className="size-3.5" />
                </button>
                <button
                    type="button"
                    aria-label="前进"
                    disabled={!activeTab?.canGoForward}
                    onClick={() => void handleControl("forward")}
                    className="grid size-7 shrink-0 place-items-center rounded-lg transition hover:bg-black/5 disabled:opacity-30 dark:hover:bg-white/10"
                >
                    <ArrowRight className="size-3.5" />
                </button>
                <button
                    type="button"
                    aria-label="刷新"
                    disabled={!activeTab}
                    onClick={() => void handleControl("reload")}
                    className="grid size-7 shrink-0 place-items-center rounded-lg transition hover:bg-black/5 disabled:opacity-30 dark:hover:bg-white/10"
                >
                    <RotateCw className={`size-3.5 ${activeTab?.loading ? "animate-spin" : ""}`} />
                </button>

                <form
                    className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border px-2 py-1"
                    style={{
                        borderColor: theme.node.stroke,
                        background: dark ? "#101216" : "#ffffff",
                    }}
                    onSubmit={(event) => {
                        event.preventDefault();
                        void openUrlInTab(urlDraft, Boolean(activeTab));
                    }}
                >
                    <Search className="size-3.5 shrink-0 opacity-50" />
                    <input
                        type="text"
                        value={urlDraft}
                        onChange={(event) => setUrlDraft(event.target.value)}
                        placeholder={`输入 https:// 网址，或输入关键词用 ${activeEngineMeta.label} 搜索...`}
                        className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                        style={{ color: theme.node.text }}
                    />
                    <button
                        type="button"
                        onClick={() => {
                            const order = SEARCH_ENGINES.map((e) => e.id);
                            const next = order[(order.indexOf(searchEngine) + 1) % order.length];
                            setSearchEngine(next);
                        }}
                        className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium opacity-75 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
                        title="切换地址栏默认搜索引擎（Bing / Google / 百度）"
                    >
                        {activeEngineMeta.label}
                    </button>
                </form>

                {activeSiteMeta && (
                    <button
                        type="button"
                        disabled={probingSite}
                        onClick={() => void handleManualLoginProbe()}
                        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition hover:brightness-110 disabled:opacity-50"
                        style={{
                            borderColor:
                                activeSiteAcc?.status === "logged-in"
                                    ? "rgba(16, 185, 129, 0.4)"
                                    : activeSiteAcc?.status === "needs-verify"
                                      ? "rgba(245, 158, 11, 0.45)"
                                      : theme.node.stroke,
                            background:
                                activeSiteAcc?.status === "logged-in"
                                    ? "rgba(16, 185, 129, 0.12)"
                                    : activeSiteAcc?.status === "needs-verify"
                                      ? "rgba(245, 158, 11, 0.12)"
                                      : theme.glass.inset,
                            color:
                                activeSiteAcc?.status === "logged-in"
                                    ? "#10b981"
                                    : activeSiteAcc?.status === "needs-verify"
                                      ? "#f59e0b"
                                      : theme.node.text,
                        }}
                        title="立即检测当前页面的账号登录状态"
                    >
                        {probingSite ? (
                            <LoaderCircle className="size-3 animate-spin" />
                        ) : activeSiteAcc?.status === "logged-in" ? (
                            <CheckCircle2 className="size-3" />
                        ) : activeSiteAcc?.status === "needs-verify" ? (
                            <ShieldAlert className="size-3" />
                        ) : (
                            <RefreshCw className="size-3" />
                        )}
                        <span>
                            {activeSiteAcc?.status === "logged-in"
                                ? "已登录 · 重检"
                                : activeSiteAcc?.status === "needs-verify"
                                  ? "需验证 · 重检"
                                  : "检测登录"}
                        </span>
                    </button>
                )}

                {activeTab && (
                    <div
                        className="hidden h-7 shrink-0 items-center gap-0.5 rounded-lg border px-1 sm:inline-flex"
                        style={{ borderColor: theme.node.stroke }}
                    >
                        <button
                            type="button"
                            aria-label="缩小页面"
                            onClick={() => void handleControl("zoom", Math.max(0.5, (activeTab.zoomFactor || 1) - 0.1))}
                            className="grid size-5 place-items-center rounded hover:bg-black/5 dark:hover:bg-white/10"
                        >
                            <Minus className="size-3" />
                        </button>
                        <button
                            type="button"
                            onClick={() => void handleControl("zoom", 1)}
                            className="px-1 font-mono text-[11px] opacity-80 hover:opacity-100"
                            title="重置缩放到 100%"
                        >
                            {zoomPercent}%
                        </button>
                        <button
                            type="button"
                            aria-label="放大页面"
                            onClick={() => void handleControl("zoom", Math.min(2, (activeTab.zoomFactor || 1) + 0.1))}
                            className="grid size-5 place-items-center rounded hover:bg-black/5 dark:hover:bg-white/10"
                        >
                            <Plus className="size-3" />
                        </button>
                    </div>
                )}
            </div>

            {/* Browser Content Viewport */}
            <div ref={viewportRef} data-canvas-browser-viewport className="relative min-h-0 flex-1 overflow-auto">
                {activeTabId === BROWSER_START_TAB_ID || !activeTab ? (
                    <div className="mx-auto max-w-4xl space-y-6 px-7 py-7">
                        {!desktopAvailable && (
                            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-600 dark:text-amber-400">
                                当前处于普通浏览器预览，内置多标签保活与画布自动化回传需在 BlinkFlow Electron 桌面端运行；点击下方网站仍可在新标签页打开。
                            </div>
                        )}

                        {/* BlinkFlow Original Search & URL Launchpad */}
                        <div
                            className="rounded-2xl border p-4"
                            style={{
                                borderColor: theme.node.stroke,
                                background: dark ? "rgba(255,255,255,0.03)" : "#ffffff",
                            }}
                        >
                            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                    <span className="size-2 rounded-full bg-[#0ea977]" />
                                    <span className="text-sm font-semibold">BlinkFlow 内置浏览器</span>
                                    <span className="text-xs opacity-55">· 固定 AI 网页渠道 + 全网搜索直达</span>
                                </div>
                                <div className="inline-flex items-center gap-1 rounded-lg border p-0.5 text-[11px]" style={{ borderColor: theme.node.stroke }}>
                                    {SEARCH_ENGINES.map((engine) => {
                                        const active = searchEngine === engine.id;
                                        return (
                                            <button
                                                key={engine.id}
                                                type="button"
                                                onClick={() => setSearchEngine(engine.id)}
                                                className="rounded-md px-2 py-0.5 font-medium transition"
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

                            <form
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    void openUrlInTab(startSearchDraft, false);
                                    setStartSearchDraft("");
                                }}
                                className="flex gap-2"
                            >
                                <div
                                    className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border px-3 py-2"
                                    style={{
                                        borderColor: theme.node.stroke,
                                        background: dark ? "#0f1115" : "#f8fafc",
                                    }}
                                >
                                    <Search className="size-4 shrink-0 opacity-50" />
                                    <input
                                        type="text"
                                        value={startSearchDraft}
                                        onChange={(e) => setStartSearchDraft(e.target.value)}
                                        placeholder={`用 ${activeEngineMeta.label} 搜索任意关键词，或输入网址如 github.com / huaban.com`}
                                        className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                                        style={{ color: theme.node.text }}
                                    />
                                </div>
                                <button
                                    type="submit"
                                    className="shrink-0 rounded-xl px-4 text-xs font-semibold text-white transition hover:brightness-110"
                                    style={{ background: theme.accent.base }}
                                >
                                    搜索 / 前往
                                </button>
                            </form>
                        </div>

                        {/* 7 Fixed AI Web Sites */}
                        <div>
                            <div className="mb-3 flex items-center justify-between">
                                <span className="text-xs font-semibold tracking-wider opacity-70">
                                    AI 网页渠道（{WEB_SITES.length} 站固定 · 后台自动保活）
                                </span>
                                <span className="text-[11px] opacity-50">
                                    账号会话持久化保存于 BlinkFlowData/WebBrowser
                                </span>
                            </div>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                                {WEB_SITES.map((site) => {
                                    const siteState = sites[site.id];
                                    const acc = getActiveAccount(siteState);
                                    const isLoggedIn = acc?.status === "logged-in";
                                    const needsVerify = acc?.status === "needs-verify";
                                    const liveTab = tabs.find((t) => t.siteId === site.id);
                                    return (
                                        <button
                                            key={site.id}
                                            type="button"
                                            onClick={() => void openSiteInTab(site.id)}
                                            className="group flex items-center gap-3 rounded-2xl border p-3.5 text-left transition hover:border-[#0ea977]/60 hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                                            style={{
                                                borderColor: isLoggedIn ? "rgba(16, 185, 129, 0.38)" : theme.node.stroke,
                                                background: dark ? "rgba(255,255,255,0.025)" : "#ffffff",
                                            }}
                                        >
                                            <div
                                                className="grid size-10 shrink-0 place-items-center rounded-xl border"
                                                style={{
                                                    borderColor: theme.node.stroke,
                                                    background: dark ? "rgba(255,255,255,0.04)" : "#f8fafc",
                                                }}
                                            >
                                                <img
                                                    src={site.icon}
                                                    alt={site.name}
                                                    className={`size-5 ${site.invertInDark ? "dark:invert" : ""}`}
                                                />
                                            </div>
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-center gap-2">
                                                    <span className="truncate text-sm font-semibold">{site.name}</span>
                                                    <span
                                                        className={`size-2 shrink-0 rounded-full ${
                                                            isLoggedIn
                                                                ? "bg-emerald-500"
                                                                : needsVerify
                                                                  ? "bg-amber-500"
                                                                  : "bg-stone-400/50"
                                                        }`}
                                                        title={isLoggedIn ? "已登录" : needsVerify ? "需人工验证" : "未登录"}
                                                    />
                                                </div>
                                                <div className="mt-0.5 truncate text-[11px] opacity-55">{site.domain}</div>
                                                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                                                    {site.capabilities.map((cap) => (
                                                        <span
                                                            key={cap}
                                                            className="rounded-md bg-black/5 px-1.5 py-0.5 text-[10px] opacity-75 dark:bg-white/10"
                                                        >
                                                            {webCapabilityLabel(cap)}
                                                        </span>
                                                    ))}
                                                    {liveTab && (
                                                        <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                                                            保活中
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Custom Saved Websites */}
                        <div className="border-t pt-4" style={{ borderColor: theme.node.stroke }}>
                            <div className="mb-2.5 flex items-center justify-between">
                                <span className="text-xs font-semibold opacity-70">常用网址与自定义收藏</span>
                                <button
                                    type="button"
                                    onClick={() => setAddingBookmark((prev) => !prev)}
                                    className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] opacity-80 transition hover:opacity-100"
                                    style={{ borderColor: theme.node.stroke }}
                                >
                                    <BookmarkPlus className="size-3.5" />
                                    <span>{addingBookmark ? "收起" : "添加网址"}</span>
                                </button>
                            </div>

                            {addingBookmark && (
                                <form onSubmit={handleSaveStartBookmark} className="mb-3 flex flex-wrap gap-2">
                                    <input
                                        type="text"
                                        value={bmTitle}
                                        onChange={(e) => setBmTitle(e.target.value)}
                                        placeholder="站点名称"
                                        className="h-8 w-36 rounded-lg border bg-transparent px-2.5 text-xs outline-none"
                                        style={{ borderColor: theme.node.stroke }}
                                    />
                                    <input
                                        type="text"
                                        value={bmUrl}
                                        onChange={(e) => setBmUrl(e.target.value)}
                                        placeholder="输入网址，如 huaban.com"
                                        className="h-8 min-w-[200px] flex-1 rounded-lg border bg-transparent px-2.5 text-xs outline-none"
                                        style={{ borderColor: theme.node.stroke }}
                                    />
                                    <button
                                        type="submit"
                                        className="h-8 rounded-lg px-3 text-xs font-medium text-white"
                                        style={{ background: theme.accent.base }}
                                    >
                                        收藏
                                    </button>
                                </form>
                            )}

                            <div className="flex flex-wrap gap-2">
                                {customBookmarks.map((bm) => (
                                    <div
                                        key={bm.id}
                                        className="inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs"
                                        style={{
                                            borderColor: theme.node.stroke,
                                            background: dark ? "rgba(255,255,255,0.03)" : "#ffffff",
                                        }}
                                    >
                                        <button
                                            type="button"
                                            onClick={() => void openUrlInTab(bm.url, false)}
                                            className="flex items-center gap-1.5 hover:underline"
                                        >
                                            <Globe className="size-3 opacity-60" />
                                            <span>{bm.title}</span>
                                        </button>
                                        <button
                                            type="button"
                                            aria-label={`删除 ${bm.title}`}
                                            onClick={() => removeCustomBookmark(bm.id)}
                                            className="opacity-45 hover:text-rose-500 hover:opacity-100"
                                        >
                                            <Trash2 className="size-3" />
                                        </button>
                                    </div>
                                ))}
                                {!customBookmarks.length && !addingBookmark && (
                                    <span className="text-[11px] opacity-55">
                                        可点击右上角「添加网址」收藏任意灵感站或常用后台，或直接用上方搜索框浏览其他网页。
                                    </span>
                                )}
                            </div>
                        </div>
                    </div>
                ) : occludedByModal ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                        <Globe className="size-8 opacity-35" />
                        <div className="text-sm font-medium opacity-80">应用弹窗打开中，浏览器画面已临时避让</div>
                        <div className="text-xs opacity-55">
                            页面仍在后台保活，关闭当前弹窗后自动恢复显示。
                        </div>
                    </div>
                ) : (
                    // Native Electron WebContentsView renders precisely over this rect.
                    <div className="flex h-full items-center justify-center text-xs opacity-45">
                        正在加载 {activeSiteMeta?.name || activeTab.url}...
                    </div>
                )}
            </div>

            {/* Bottom-right resize grip when floating */}
            {!browserMaximized && (
                <div
                    role="presentation"
                    aria-label="调整浏览器窗口尺寸"
                    className="absolute bottom-0 right-0 z-10 size-4 cursor-nwse-resize"
                    onPointerDown={(event) => {
                        event.stopPropagation();
                        dragRef.current = {
                            mode: "resize",
                            startX: event.clientX,
                            startY: event.clientY,
                            originBounds: {
                                x: clampedLeft,
                                y: clampedTop,
                                width: clampedWidth,
                                height: clampedHeight,
                            },
                        };
                    }}
                />
            )}
            </div>
        </div>,
        document.body,
    );
}
