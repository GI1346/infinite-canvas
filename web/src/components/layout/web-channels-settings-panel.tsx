import { useState } from "react";
import { App, Button, Switch, Tooltip } from "antd";
import { ExternalLink, Globe, LoaderCircle, RefreshCw } from "lucide-react";

import { isDesktopBrowserAvailable, probeSiteLogin } from "@/services/web-channels/bridge";
import { WEB_SITES, webCapabilityLabel } from "@/services/web-channels/catalog";
import type { WebSiteId } from "@/services/web-channels/types";
import { useConfigStore } from "@/stores/use-config-store";
import { getActiveAccount, useWebChannelStore } from "@/stores/use-web-channel-store";

function formatShortTime(ts?: number): string {
    if (!ts) return "";
    const d = new Date(ts);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function WebChannelsSettingsPanel() {
    const { message } = App.useApp();
    const sites = useWebChannelStore((state) => state.sites);
    const tabs = useWebChannelStore((state) => state.tabs);
    const setSiteEnabled = useWebChannelStore((state) => state.setSiteEnabled);
    const setSiteAutoNewChat = useWebChannelStore((state) => state.setSiteAutoNewChat);
    const openBrowser = useWebChannelStore((state) => state.openBrowser);
    const setConfigDialogOpen = useConfigStore((state) => state.setConfigDialogOpen);
    const [checkingSite, setCheckingSite] = useState<WebSiteId | null>(null);
    const desktopAvailable = isDesktopBrowserAvailable();

    const handleOpenSite = (siteId?: WebSiteId) => {
        if (!desktopAvailable) {
            message.warning("内置浏览器登录仅在 BlinkFlow 桌面端可用");
            return;
        }
        setConfigDialogOpen(false);
        openBrowser(siteId);
    };

    const handleProbe = async (siteId: WebSiteId, siteName: string) => {
        if (!desktopAvailable) {
            message.warning("仅在桌面端支持检测登录状态");
            return;
        }
        setCheckingSite(siteId);
        try {
            const res = await probeSiteLogin(siteId);
            if (res.status === "logged-in") {
                message.success(`${siteName} 登录有效`);
            } else if (res.status === "needs-verify") {
                message.warning(res.detail || `${siteName} 需要人工安全验证`);
            } else {
                message.info(`${siteName} 尚未登录，点击「登录」前往内置浏览器`);
            }
        } finally {
            setCheckingSite(null);
        }
    };

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-muted/20 px-4 py-3">
                <div>
                    <div className="text-sm font-semibold">网页渠道（内置保活浏览器）</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                        在内置保活浏览器中登录 7 大 AI 网页账号，节点生成时自动将提示词与参考图发到对应对话框并回传结果。登录态独立持久保存，不受「清除本地数据」影响。
                    </div>
                </div>
                <Button type="primary" icon={<Globe className="size-4" />} onClick={() => handleOpenSite()}>
                    打开内置浏览器
                </Button>
            </div>

            {!desktopAvailable && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-600 dark:text-amber-400">
                    当前运行在普通浏览器环境。请使用 BlinkFlow Electron 桌面端以启用原生内置保活浏览器和网页渠道模型调用。
                </div>
            )}

            <div className="grid gap-3">
                {WEB_SITES.map((site) => {
                    const siteState = sites[site.id];
                    const acc = getActiveAccount(siteState);
                    const isLoggedIn = acc?.status === "logged-in";
                    const needsVerify = acc?.status === "needs-verify";
                    const isAlive = tabs.some((t) => t.siteId === site.id);
                    const checking = checkingSite === site.id;

                    return (
                        <div
                            key={site.id}
                            className="rounded-2xl border border-border bg-card/60 p-4 transition hover:border-border/90"
                        >
                            <div className="flex flex-wrap items-center justify-between gap-3">
                                <div className="flex min-w-0 items-center gap-3">
                                    <div className="grid size-9 shrink-0 place-items-center rounded-xl border border-border bg-muted/40">
                                        <img
                                            src={site.icon}
                                            alt={site.name}
                                            className={`size-5 ${site.invertInDark ? "dark:invert" : ""}`}
                                        />
                                    </div>
                                    <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="text-sm font-semibold">{site.name}</span>
                                            <span className="text-xs text-muted-foreground">
                                                {site.capabilities.map(webCapabilityLabel).join(" · ")}
                                            </span>
                                            {isAlive && (
                                                <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                                                    后台保活中
                                                </span>
                                            )}
                                        </div>
                                        <div className="mt-0.5 text-[11px] text-muted-foreground">{site.url}</div>
                                    </div>
                                </div>

                                <div className="flex items-center gap-4">
                                    <Tooltip title="关闭时默认直接发送到该站点当前已打开的对话框（只采集本次新增结果）；开启后每次任务自动新建空白对话">
                                        <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                                            <span>每次任务自动新建对话</span>
                                            <Switch
                                                size="small"
                                                checked={Boolean(siteState?.autoNewChat)}
                                                onChange={(checked) => setSiteAutoNewChat(site.id, checked)}
                                            />
                                        </label>
                                    </Tooltip>
                                    <Switch
                                        checked={Boolean(siteState?.enabled)}
                                        onChange={(checked) => setSiteEnabled(site.id, checked)}
                                    />
                                </div>
                            </div>

                            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-3">
                                <div className="flex flex-wrap items-center gap-2 text-xs">
                                    <span
                                        className={`size-2 rounded-full ${
                                            isLoggedIn
                                                ? "bg-emerald-500"
                                                : needsVerify
                                                  ? "bg-amber-500"
                                                  : "bg-stone-400/60"
                                        }`}
                                    />
                                    <span className="font-medium">
                                        {acc?.accountHint || acc?.label || "账号 1"}
                                    </span>
                                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                        默认
                                    </span>
                                    <span className="text-muted-foreground">
                                        {isLoggedIn ? "已登录" : needsVerify ? "需人工验证" : "未登录"}
                                    </span>
                                    {acc?.lastUsedAt && (
                                        <span className="text-[11px] text-muted-foreground">
                                            · 上次使用 {formatShortTime(acc.lastUsedAt)}
                                        </span>
                                    )}
                                </div>

                                <div className="flex items-center gap-2">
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
                                        onClick={() => handleOpenSite(site.id)}
                                    >
                                        {isLoggedIn ? "打开" : "登录"}
                                    </Button>
                                </div>
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
