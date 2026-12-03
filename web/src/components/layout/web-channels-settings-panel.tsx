import { useState } from "react";
import { App, Button, Switch, Tooltip } from "antd";
import { ExternalLink, Globe, LoaderCircle, Plus, RefreshCw, Star, Trash2 } from "lucide-react";

import { isDesktopBrowserAvailable, probeSiteLogin } from "@/services/web-channels/bridge";
import { WEB_SITES, webCapabilityLabel } from "@/services/web-channels/catalog";
import type { WebSiteId } from "@/services/web-channels/types";
import { useConfigStore } from "@/stores/use-config-store";
import {
    useWebChannelStore,
    WEB_ACCOUNT_STATUS_LABEL,
} from "@/stores/use-web-channel-store";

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
    const setSiteAutoRotate = useWebChannelStore((state) => state.setSiteAutoRotate);
    const addSiteAccount = useWebChannelStore((state) => state.addSiteAccount);
    const removeSiteAccount = useWebChannelStore((state) => state.removeSiteAccount);
    const setActiveProfile = useWebChannelStore((state) => state.setActiveProfile);
    const setAccountEnabled = useWebChannelStore((state) => state.setAccountEnabled);
    const openBrowser = useWebChannelStore((state) => state.openBrowser);
    const setConfigDialogOpen = useConfigStore((state) => state.setConfigDialogOpen);
    const [checkingKey, setCheckingKey] = useState<string | null>(null);
    const desktopAvailable = isDesktopBrowserAvailable();

    const handleOpenAccount = (siteId?: WebSiteId, profileKey?: string) => {
        if (!desktopAvailable) {
            message.warning("内置浏览器登录仅在 BlinkFlow 桌面端可用");
            return;
        }
        setConfigDialogOpen(false);
        openBrowser(siteId, profileKey);
    };

    const handleProbe = async (siteId: WebSiteId, siteName: string, profileKey: string, label: string) => {
        if (!desktopAvailable) {
            message.warning("仅在桌面端支持检测登录状态");
            return;
        }
        const key = `${siteId}:${profileKey}`;
        setCheckingKey(key);
        try {
            const res = await probeSiteLogin(siteId, undefined, profileKey);
            if (res.status === "logged-in") {
                message.success(`${siteName} · ${label} 登录有效`);
            } else if (res.status === "needs-verify") {
                message.warning(res.detail || `${siteName} · ${label} 需要人工安全验证`);
            } else {
                message.info(`${siteName} · ${label} 尚未登录，点击「登录」前往内置浏览器`);
            }
        } finally {
            setCheckingKey(null);
        }
    };

    const handleAddAccount = (siteId: WebSiteId, siteName: string) => {
        const created = addSiteAccount(siteId);
        if (desktopAvailable) {
            setConfigDialogOpen(false);
            openBrowser(siteId, created.profileKey);
            message.success(`已为 ${siteName} 新建「${created.label}」，请在打开的独立标签页登录`);
        } else {
            message.success(`已为 ${siteName} 添加「${created.label}」`);
        }
    };

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-muted/20 px-4 py-3">
                <div>
                    <div className="text-sm font-semibold">网页渠道（内置保活浏览器 · 多账号轮换）</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                        在内置保活浏览器中登录 7 大 AI 网页账号。同一天自动复用「YYYY-MM-DD-BlinkFlow」会话并在侧栏自动命名；支持添加多个隔离账号并开启额度/验证失败自动换号。
                    </div>
                </div>
                <Button type="primary" icon={<Globe className="size-4" />} onClick={() => handleOpenAccount()}>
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
                    const accounts = siteState?.accounts || [];
                    const isAlive = tabs.some((t) => t.siteId === site.id);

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

                                <div className="flex flex-wrap items-center gap-4">
                                    <Tooltip title="关闭时按天自动复用同一个会话并重命名（满 20 轮自动新开）；开启后每次任务强制新建空白对话">
                                        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                                            <span>每次新建对话</span>
                                            <Switch
                                                size="small"
                                                checked={Boolean(siteState?.autoNewChat)}
                                                onChange={(checked) => setSiteAutoNewChat(site.id, checked)}
                                            />
                                        </label>
                                    </Tooltip>
                                    <Tooltip title="默认账号触发额度用完、未登录或人机验证时，自动轮换下一个已启用且已登录的账号重试">
                                        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                                            <span>自动换号</span>
                                            <Switch
                                                size="small"
                                                checked={Boolean(siteState?.autoRotate)}
                                                onChange={(checked) => setSiteAutoRotate(site.id, checked)}
                                            />
                                        </label>
                                    </Tooltip>
                                    <Switch
                                        checked={Boolean(siteState?.enabled)}
                                        onChange={(checked) => setSiteEnabled(site.id, checked)}
                                    />
                                </div>
                            </div>

                            <div className="mt-3 space-y-2 border-t border-border/60 pt-3">
                                {accounts.map((acc) => {
                                    const isDefault = acc.profileKey === siteState?.activeProfileKey;
                                    const isLoggedIn = acc.status === "logged-in";
                                    const warnStatus =
                                        acc.status === "needs-verify" ||
                                        acc.status === "quota" ||
                                        acc.status === "logged-out";
                                    const checking = checkingKey === `${site.id}:${acc.profileKey}`;
                                    const accDisabled = acc.enabled === false;

                                    return (
                                        <div
                                            key={acc.profileKey}
                                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/50 bg-background/40 px-3 py-2"
                                        >
                                            <div className="flex flex-wrap items-center gap-2 text-xs">
                                                <span
                                                    className={`size-2 rounded-full ${
                                                        isLoggedIn
                                                            ? "bg-emerald-500"
                                                            : warnStatus
                                                              ? "bg-amber-500"
                                                              : "bg-stone-400/60"
                                                    }`}
                                                />
                                                <span className="font-medium">
                                                    {acc.accountHint ? `${acc.label} (${acc.accountHint})` : acc.label}
                                                </span>
                                                {isDefault && (
                                                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                                        默认
                                                    </span>
                                                )}
                                                <span
                                                    className={
                                                        isLoggedIn
                                                            ? "text-emerald-600 dark:text-emerald-400"
                                                            : warnStatus
                                                              ? "text-amber-600 dark:text-amber-400"
                                                              : "text-muted-foreground"
                                                    }
                                                >
                                                    {WEB_ACCOUNT_STATUS_LABEL[acc.status] || "未知"}
                                                </span>
                                                {accDisabled && (
                                                    <span className="rounded bg-rose-500/12 px-1.5 py-0.5 text-[10px] text-rose-500">
                                                        已停用
                                                    </span>
                                                )}
                                                {acc.lastUsedAt && (
                                                    <span className="text-[11px] text-muted-foreground">
                                                        · 上次使用 {formatShortTime(acc.lastUsedAt)}
                                                    </span>
                                                )}
                                            </div>

                                            <div className="flex flex-wrap items-center gap-1.5">
                                                {!isDefault && (
                                                    <Button
                                                        size="small"
                                                        icon={<Star className="size-3" />}
                                                        onClick={() => setActiveProfile(site.id, acc.profileKey)}
                                                    >
                                                        设为默认
                                                    </Button>
                                                )}
                                                <Button
                                                    size="small"
                                                    icon={
                                                        checking ? (
                                                            <LoaderCircle className="size-3.5 animate-spin" />
                                                        ) : (
                                                            <RefreshCw className="size-3.5" />
                                                        )
                                                    }
                                                    disabled={checking}
                                                    onClick={() =>
                                                        void handleProbe(site.id, site.name, acc.profileKey, acc.label)
                                                    }
                                                >
                                                    检测
                                                </Button>
                                                <Button
                                                    size="small"
                                                    type={isLoggedIn ? "default" : "primary"}
                                                    icon={<ExternalLink className="size-3.5" />}
                                                    onClick={() => handleOpenAccount(site.id, acc.profileKey)}
                                                >
                                                    {isLoggedIn ? "打开" : "登录"}
                                                </Button>
                                                <Switch
                                                    size="small"
                                                    checked={acc.enabled !== false}
                                                    onChange={(checked) =>
                                                        setAccountEnabled(site.id, acc.profileKey, checked)
                                                    }
                                                />
                                                {accounts.length > 1 && (
                                                    <Button
                                                        size="small"
                                                        type="text"
                                                        danger
                                                        icon={<Trash2 className="size-3.5" />}
                                                        onClick={() => removeSiteAccount(site.id, acc.profileKey)}
                                                    />
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}

                                <div className="flex items-center justify-between pt-0.5">
                                    <span className="text-[11px] text-muted-foreground">
                                        {accounts.length} 个账号配置 · 每个新增账号隔离独立的浏览器登录态
                                    </span>
                                    <Button
                                        size="small"
                                        type="dashed"
                                        icon={<Plus className="size-3.5" />}
                                        onClick={() => handleAddAccount(site.id, site.name)}
                                    >
                                        添加账号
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
