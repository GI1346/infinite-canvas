import React, { useCallback, useEffect, useRef, useState } from "react";
import { App } from "antd";
import {
    CheckCircle2,
    ExternalLink,
    Globe,
    MoveHorizontal,
    PanelRightClose,
    RefreshCw,
    ShieldAlert,
    WifiOff,
} from "lucide-react";

import { canvasGlass, canvasThemes } from "@/lib/canvas-theme";
import { CHANNEL_SITE_IDS, CHANNEL_SITES } from "@/lib/channel-canvas/model-catalog";
import {
    clampChannelDockWidth,
    getDesktopChannelBridge,
    useChannelCanvasStore,
} from "@/stores/use-channel-canvas-store";
import { useThemeStore } from "@/stores/use-theme-store";
import type {
    ChannelAssetItem,
    ChannelSiteId,
    ChannelWebviewBounds,
    SessionHealthStatus,
} from "@/types/channel-canvas";

const HEALTH_META: Record<
    SessionHealthStatus,
    { label: string; dotClass: string; textClass: string }
> = {
    unknown: {
        label: "未检测",
        dotClass: "bg-slate-400",
        textClass: "text-slate-500 dark:text-slate-400",
    },
    logged_in: {
        label: "已登录",
        dotClass: "bg-emerald-500",
        textClass: "text-emerald-600 dark:text-emerald-400",
    },
    login_required: {
        label: "需登录",
        dotClass: "bg-amber-500",
        textClass: "text-amber-600 dark:text-amber-400",
    },
    proxy_error: {
        label: "代理异常",
        dotClass: "bg-red-500",
        textClass: "text-red-600 dark:text-red-400",
    },
};

function hasBlockingOverlayOpen(): boolean {
    if (typeof document === "undefined") return false;
    const modals = document.querySelectorAll<HTMLElement>(".ant-modal-wrap, .ant-drawer-open");
    for (const el of modals) {
        if (window.getComputedStyle(el).display !== "none") return true;
    }
    return false;
}

export interface ChannelWebviewDockProps {
    onBatchAssetsReceived?: (payload: {
        site: ChannelSiteId;
        items: ChannelAssetItem[];
        source: string;
        batchId?: string;
        batchIndex?: number;
    }) => void | Promise<void>;
}

export function ChannelWebviewDock({ onBatchAssetsReceived }: ChannelWebviewDockProps) {
    const { message } = App.useApp();
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];

    const dockOpen = useChannelCanvasStore((state) => state.dockOpen);
    const dockWidth = useChannelCanvasStore((state) => state.dockWidth);
    const activeSite = useChannelCanvasStore((state) => state.activeSite);
    const profiles = useChannelCanvasStore((state) => state.profiles);
    const activeProfileBySite = useChannelCanvasStore((state) => state.activeProfileBySite);

    const setDockOpen = useChannelCanvasStore((state) => state.setDockOpen);
    const setDockWidth = useChannelCanvasStore((state) => state.setDockWidth);
    const setActiveSite = useChannelCanvasStore((state) => state.setActiveSite);
    const selectProfileForSite = useChannelCanvasStore((state) => state.selectProfileForSite);
    const setProfileHealth = useChannelCanvasStore((state) => state.setProfileHealth);

    const webviewHostRef = useRef<HTMLDivElement>(null);
    const lastLayoutSigRef = useRef<string>("");
    const onBatchRef = useRef(onBatchAssetsReceived);
    onBatchRef.current = onBatchAssetsReceived;

    const resizeDragRef = useRef<{
        pointerId: number;
        startX: number;
        startWidth: number;
    } | null>(null);

    const [isResizing, setIsResizing] = useState(false);
    const [engineLabel, setEngineLabel] = useState<string>("");

    const bridge = getDesktopChannelBridge();
    const bridgeReady = Boolean(bridge);
    const siteInfo = CHANNEL_SITES[activeSite];
    const activeProfileId = activeProfileBySite[activeSite];
    const siteProfiles = profiles.filter((p) => p.site === activeSite);
    const activeProfile =
        siteProfiles.find((p) => p.profileId === activeProfileId) ||
        siteProfiles[0];
    const resolvedProfileId = activeProfile?.profileId ?? "";
    const healthMeta = HEALTH_META[activeProfile?.health ?? "unknown"];

    const measureHostBounds = useCallback((): ChannelWebviewBounds | undefined => {
        const el = webviewHostRef.current;
        if (!el) return undefined;
        const rect = el.getBoundingClientRect();
        if (rect.width < 80 || rect.height < 80) return undefined;
        return {
            x: Math.round(rect.left),
            y: Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
        };
    }, []);

    // 订阅桌面端健康灯与批量下载回传事件（单张、8 秒多图聚合、.zip 自动解压）
    useEffect(() => {
        if (!bridge) return;
        void bridge
            .getEngineInfo()
            .then((info) => setEngineLabel(info.engine === "webview2" ? "Edge WebView2" : "Electron"))
            .catch(() => {});

        const offHealth = bridge.onHealthChanged((payload) => {
            setProfileHealth(payload.profileId, payload.health);
        });
        const offBatch = bridge.onDownloadBatchCompleted((batch) => {
            if (!batch.items?.length) return;
            void onBatchRef.current?.({
                site: batch.site,
                items: batch.items,
                source: batch.source || "download_batch",
                batchId: batch.batchId,
                batchIndex: batch.batchIndex,
            });
        });

        return () => {
            offHealth();
            offBatch();
        };
    }, [bridge, setProfileHealth]);

    // 同步原生 WebView2 显隐与位置（收起/弹窗/拖拽调宽时仅 Visible = false，绝不挂起；严格去重防闪屏）
    useEffect(() => {
        if (!bridge) return;
        const shouldShow = dockOpen && !isResizing && Boolean(resolvedProfileId);

        const pushLayout = (visible: boolean, bounds?: ChannelWebviewBounds) => {
            const sig = visible
                ? `1:${activeSite}:${resolvedProfileId}:${bounds?.x ?? 0},${bounds?.y ?? 0},${bounds?.width ?? 0},${bounds?.height ?? 0}`
                : "0";
            if (lastLayoutSigRef.current === sig) return;
            lastLayoutSigRef.current = sig;
            void bridge
                .setLayout(
                    visible
                        ? { visible: true, site: activeSite, profileId: resolvedProfileId, bounds }
                        : { visible: false },
                )
                .catch(() => {});
        };

        if (!shouldShow) {
            pushLayout(false);
            return;
        }

        const initialBlocked = hasBlockingOverlayOpen();
        const initialBounds = measureHostBounds();
        const initialVisible = !initialBlocked && Boolean(initialBounds);
        lastLayoutSigRef.current = initialVisible
            ? `1:${activeSite}:${resolvedProfileId}:${initialBounds?.x ?? 0},${initialBounds?.y ?? 0},${initialBounds?.width ?? 0},${initialBounds?.height ?? 0}`
            : "0";

        void bridge
            .openSite({
                site: activeSite,
                profileId: resolvedProfileId,
                url: siteInfo.url,
                bounds: initialBounds,
                visible: initialVisible,
            })
            .then(() => bridge.checkHealth({ site: activeSite, profileId: resolvedProfileId }))
            .catch(() => {});

        const syncBounds = () => {
            if (resizeDragRef.current) return;
            const blocked = hasBlockingOverlayOpen();
            const nextBounds = measureHostBounds();
            pushLayout(!blocked && Boolean(nextBounds), nextBounds);
        };

        const resizeObserver =
            typeof ResizeObserver !== "undefined" && webviewHostRef.current
                ? new ResizeObserver(syncBounds)
                : null;
        if (resizeObserver && webviewHostRef.current) {
            resizeObserver.observe(webviewHostRef.current);
        }

        const modalObserver =
            typeof MutationObserver !== "undefined" ? new MutationObserver(syncBounds) : null;
        if (modalObserver && document.body) {
            modalObserver.observe(document.body, { childList: true, subtree: false });
        }

        const onWindowResize = () => {
            const clamped = clampChannelDockWidth(useChannelCanvasStore.getState().dockWidth);
            if (clamped !== useChannelCanvasStore.getState().dockWidth) {
                setDockWidth(clamped);
            }
            syncBounds();
        };

        window.addEventListener("resize", onWindowResize);
        return () => {
            resizeObserver?.disconnect();
            modalObserver?.disconnect();
            window.removeEventListener("resize", onWindowResize);
        };
    }, [bridge, dockOpen, isResizing, activeSite, resolvedProfileId, siteInfo.url, measureHostBounds, setDockWidth]);

    // 卸载时确保隐藏原生 WebView2
    useEffect(() => {
        if (!bridge) return;
        return () => {
            lastLayoutSigRef.current = "0";
            void bridge.setLayout({ visible: false }).catch(() => {});
        };
    }, [bridge]);

    // 左边缘拖拽调宽（setPointerCapture + 暂时隐藏 WebView2 防抢焦点卡顿）
    const handleResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        resizeDragRef.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startWidth: dockWidth,
        };
        setIsResizing(true);
        if (bridge) {
            lastLayoutSigRef.current = "0";
            void bridge.setLayout({ visible: false }).catch(() => {});
        }
    };

    const handleResizePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
        const drag = resizeDragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        const delta = drag.startX - event.clientX;
        setDockWidth(clampChannelDockWidth(drag.startWidth + delta));
    };

    const finishResize = (event: React.PointerEvent<HTMLDivElement>) => {
        const drag = resizeDragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        resizeDragRef.current = null;
        try {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
            }
        } catch {}
        setIsResizing(false);
        // 下一帧以新几何矩形立即恢复显示 WebView2
        requestAnimationFrame(() => {
            if (!bridge || !useChannelCanvasStore.getState().dockOpen) return;
            const blocked = hasBlockingOverlayOpen();
            const nextBounds = measureHostBounds();
            if (!blocked && nextBounds && resolvedProfileId) {
                lastLayoutSigRef.current = `1:${activeSite}:${resolvedProfileId}:${nextBounds.x},${nextBounds.y},${nextBounds.width},${nextBounds.height}`;
                void bridge
                    .setLayout({
                        visible: true,
                        site: activeSite,
                        profileId: resolvedProfileId,
                        bounds: nextBounds,
                    })
                    .catch(() => {});
            }
        });
    };

    if (!dockOpen) return null;

    const handleCheckHealth = async () => {
        if (!activeProfile) return;
        if (bridge) {
            const res = await bridge.checkHealth({ site: activeSite, profileId: activeProfile.profileId });
            setProfileHealth(activeProfile.profileId, res.health);
            message.info(`${siteInfo.label} 会话状态：${HEALTH_META[res.health].label}`);
            return;
        }
        const order: SessionHealthStatus[] = ["unknown", "logged_in", "login_required", "proxy_error"];
        const next = order[(order.indexOf(activeProfile.health) + 1) % order.length];
        setProfileHealth(activeProfile.profileId, next);
    };

    return (
        <aside
            data-canvas-overlay
            data-canvas-no-zoom
            data-channel-webview-dock
            className="relative z-40 flex h-full shrink-0 flex-col border-l"
            style={{
                width: `${dockWidth}px`,
                background: colorTheme === "dark" ? "#14161a" : "#f8fafc",
                borderColor: theme.node.stroke,
                color: theme.node.text,
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
        >
            {/* 左边缘可视拖拽调宽手柄（hover 高亮翡翠绿提示条） */}
            <div
                role="separator"
                aria-orientation="vertical"
                aria-label="拖动调整网页渠道窗口宽度"
                title="拖动调整右侧网页渠道宽度"
                data-channel-dock-resize-handle
                onPointerDown={handleResizePointerDown}
                onPointerMove={handleResizePointerMove}
                onPointerUp={finishResize}
                onPointerCancel={finishResize}
                className="group absolute inset-y-0 -left-1.5 z-50 flex w-3 cursor-col-resize items-center justify-center touch-none select-none"
            >
                <div
                    className={`h-full w-[3px] rounded-full transition-colors ${
                        isResizing
                            ? "bg-[#0ea977] dark:bg-[#37d39b]"
                            : "bg-transparent group-hover:bg-[#0ea977]/80 dark:group-hover:bg-[#37d39b]/80"
                    }`}
                />
            </div>

            {/* 顶部 4 站点标签 + 收起 */}
            <div
                className="flex items-center justify-between gap-2 border-b px-3 pt-16 pb-2"
                style={{ borderColor: theme.node.stroke }}
            >
                <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                    {CHANNEL_SITE_IDS.map((siteId) => {
                        const info = CHANNEL_SITES[siteId];
                        const isActive = siteId === activeSite;
                        return (
                            <button
                                key={siteId}
                                type="button"
                                onClick={() => setActiveSite(siteId)}
                                className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium transition"
                                style={
                                    isActive
                                        ? { background: theme.accent.soft, color: theme.accent.base }
                                        : { color: theme.node.muted }
                                }
                            >
                                {info.label}
                            </button>
                        );
                    })}
                </div>
                <button
                    type="button"
                    aria-label="收起网页渠道"
                    title="收起网页渠道"
                    onClick={() => setDockOpen(false)}
                    className="grid size-7 shrink-0 place-items-center rounded-lg transition hover:bg-black/5 dark:hover:bg-white/10"
                    style={{ color: theme.node.muted }}
                >
                    <PanelRightClose className="size-4" />
                </button>
            </div>

            {/* 精简工具条：账号槽位/健康灯 + 刷新 */}
            {activeProfile && (
                <div
                    className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-xs"
                    style={{ borderColor: theme.node.stroke }}
                >
                    <div className="flex min-w-0 items-center gap-2">
                        {siteProfiles.length > 1 ? (
                            <select
                                data-canvas-shortcuts-ignore
                                aria-label="切换账号槽位"
                                value={activeProfile.profileId}
                                onChange={(e) => selectProfileForSite(activeSite, e.target.value)}
                                className="h-6 max-w-[140px] truncate rounded-md border px-1.5 text-[11px] font-medium outline-none"
                                style={{
                                    borderColor: theme.node.stroke,
                                    background: colorTheme === "dark" ? "#1e2127" : "#ffffff",
                                    color: theme.node.text,
                                }}
                            >
                                {siteProfiles.map((slot) => (
                                    <option key={slot.profileId} value={slot.profileId}>
                                        {slot.label}
                                    </option>
                                ))}
                            </select>
                        ) : (
                            <span className="truncate font-medium">{activeProfile.label}</span>
                        )}
                        <button
                            type="button"
                            onClick={() => void handleCheckHealth()}
                            title={bridgeReady ? "点击检测真实 Cookie 登录态" : "点击切换模拟会话状态"}
                            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition hover:opacity-80 ${healthMeta.textClass}`}
                            style={{ background: theme.glass.inset }}
                        >
                            <span className={`size-1.5 rounded-full ${healthMeta.dotClass}`} />
                            {healthMeta.label}
                        </button>
                    </div>
                    {bridgeReady && (
                        <button
                            type="button"
                            onClick={() => void bridge?.reload({ site: activeSite, profileId: activeProfile.profileId })}
                            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-[11px] font-medium transition hover:bg-black/5 dark:hover:bg-white/10"
                            title="刷新当前网页"
                        >
                            <RefreshCw className="size-3" />
                            刷新
                        </button>
                    )}
                </div>
            )}

            {/* 主体区域：拖拽调宽骨架 / 桌面端原生 WebView2 挂载区 / 网页模式兜底 */}
            {bridgeReady ? (
                <div className="relative flex min-h-0 flex-1 flex-col">
                    <div
                        ref={webviewHostRef}
                        data-channel-webview-host
                        className="relative min-h-[260px] flex-1 bg-black/5 dark:bg-black/30"
                    >
                        {isResizing ? (
                            <div
                                className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 p-6 text-center"
                                style={{ background: colorTheme === "dark" ? "#14161a" : "#f8fafc" }}
                            >
                                <div
                                    className="inline-flex items-center gap-2 rounded-2xl border px-4 py-2.5 text-sm font-semibold shadow-sm"
                                    style={{
                                        borderColor: theme.accent.base,
                                        background: theme.accent.soft,
                                        color: theme.accent.base,
                                    }}
                                >
                                    <MoveHorizontal className="size-4" />
                                    正在调整宽度：{dockWidth}px
                                </div>
                                <div className="text-xs" style={{ color: theme.node.muted }}>
                                    松开鼠标后自动恢复 {siteInfo.label} 视图
                                </div>
                            </div>
                        ) : (
                            <div
                                className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-xs"
                                style={{ color: theme.node.muted }}
                            >
                                <CheckCircle2 className="size-5 text-emerald-500" />
                                <div className="font-medium">
                                    {siteInfo.label}（{engineLabel || "原生 WebView"} 持久会话）
                                </div>
                                <div className="font-mono text-[10px] opacity-75">{siteInfo.url}</div>
                            </div>
                        )}
                    </div>
                </div>
            ) : (
                <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
                    <div
                        className="flex flex-col gap-3 rounded-2xl border p-4"
                        style={{ ...canvasGlass(theme), borderColor: theme.node.stroke }}
                    >
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <Globe className="size-4" style={{ color: theme.accent.base }} />
                                <span className="text-sm font-semibold">{siteInfo.label}</span>
                            </div>
                            <span
                                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium"
                                style={{ background: "rgba(245,158,11,0.14)", color: "#d97706" }}
                            >
                                <WifiOff className="size-3" />
                                网页预览模式
                            </span>
                        </div>
                        <div className="truncate font-mono text-[11px]" style={{ color: theme.node.muted }}>
                            {siteInfo.url}
                        </div>
                        <div
                            className="flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs leading-relaxed"
                            style={{
                                background: colorTheme === "dark" ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.035)",
                                color: theme.node.muted,
                            }}
                        >
                            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-500" />
                            <span>
                                当前为浏览器预览模式。在 BlinkFlow 桌面端打开后将自动挂载独立持久 WebView2（支持选中画布图片一键上传与下载结果自动回画布）。
                            </span>
                        </div>
                        <button
                            type="button"
                            onClick={() => window.open(siteInfo.url, "_blank", "noopener,noreferrer")}
                            className="inline-flex w-fit items-center gap-1.5 rounded-xl bg-[#0ea977] px-3 py-1.5 text-xs font-medium text-white transition hover:brightness-110"
                        >
                            <ExternalLink className="size-3.5" />
                            外部打开 {siteInfo.label}
                        </button>
                    </div>
                </div>
            )}
        </aside>
    );
}
