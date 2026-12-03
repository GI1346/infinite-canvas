import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Cpu, Globe, Search, Settings2 } from "lucide-react";
import { DropdownMenu, Popover } from "radix-ui";
import { useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { cn } from "@/lib/utils";
import { canvasThemes } from "@/lib/canvas-theme";
import {
    decodeWebChannelModel,
    getWebModelMeta,
    getWebModelsBySite,
    getWebSiteMeta,
    getWebSitesByCapability,
    isWebChannelModel,
} from "@/services/web-channels/catalog";
import type { WebSiteId } from "@/services/web-channels/types";
import {
    decodeChannelModel,
    modelOptionDisplayName,
    modelOptionLabel,
    modelOptionName,
    selectableModelsByCapability,
    useConfigStore,
    type AiConfig,
    type ModelCapability,
} from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import {
    getActiveAccount,
    isWebSiteLoggedIn,
    selectDefaultAccountForSite,
    useWebChannelStore,
} from "@/stores/use-web-channel-store";

const modelMenuMotion =
    "origin-(--radix-popover-content-transform-origin) motion-safe:duration-150 motion-safe:ease-out motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in-0 motion-safe:data-[state=open]:zoom-in-98 motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=closed]:duration-100 data-[state=closed]:pointer-events-none";

const dropdownMotion =
    "origin-(--radix-dropdown-menu-content-transform-origin) motion-safe:duration-150 motion-safe:ease-out motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in-0 motion-safe:data-[state=open]:zoom-in-98 motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=closed]:duration-100 data-[state=closed]:pointer-events-none";

type ModelPickerProps = {
    config: AiConfig;
    value?: string;
    onChange: (model: string) => void;
    capability?: ModelCapability;
    className?: string;
    fullWidth?: boolean;
    placeholder?: string;
    onMissingConfig?: () => void;
    groupByChannel?: boolean | "list";
    menuZoom?: number;
    disabled?: boolean;
    ariaLabel?: string;
    /** Optional override: hide web channels (e.g. API-only contexts). */
    includeWeb?: boolean;
};

type LeftSourceKey = { kind: "api"; channelId: string } | { kind: "web"; siteId: WebSiteId };

/** Match the rendered scale of the fixed-size canvas panel for parameter popovers. */
export function useCanvasMenuZoom(open: boolean) {
    const triggerRef = useRef<HTMLButtonElement>(null);
    const [zoom, setZoom] = useState(1);
    useEffect(() => {
        if (!open) return;
        let frame = 0;
        const update = () => {
            const trigger = triggerRef.current;
            if (trigger && trigger.offsetWidth) {
                const inCanvasWorld = Boolean(trigger.closest("[data-canvas-world]"));
                const own = trigger.getBoundingClientRect().width / trigger.offsetWidth;
                const next = inCanvasWorld ? (trigger.closest("[data-node-panel-content]") ? own : 1) : 1;
                if (Number.isFinite(next) && next > 0) setZoom((current) => (Math.abs(current - next) > 0.001 ? next : current));
            }
            frame = requestAnimationFrame(update);
        };
        update();
        return () => cancelAnimationFrame(frame);
    }, [open]);
    return { triggerRef, zoom };
}

export function ModelPicker({
    config,
    value,
    onChange,
    capability,
    className,
    fullWidth = false,
    placeholder,
    onMissingConfig,
    groupByChannel = false,
    menuZoom: fixedMenuZoom,
    disabled = false,
    ariaLabel = "选择生成模型",
    includeWeb,
}: ModelPickerProps) {
    const { t } = useTranslation();
    const pickerId = useId();
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [selectedSource, setSelectedSource] = useState<LeftSourceKey | null>(null);
    const menuZoom = fixedMenuZoom ?? 1;
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const webSitesState = useWebChannelStore((state) => state.sites);
    const openBrowser = useWebChannelStore((state) => state.openBrowser);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);

    const allowWeb = includeWeb ?? groupByChannel !== true;

    const apiOptions = useMemo(
        () =>
            Array.from(
                new Set(
                    [
                        ...(config.channelMode === "local" && !capability && value && !isWebChannelModel(value) ? [value] : []),
                        ...selectableModelsByCapability(config, capability, { includeWeb: false }),
                    ].filter((model): model is string => Boolean(model)),
                ),
            ),
        [capability, config, value],
    );

    const apiChannels = useMemo(
        () =>
            config.channels
                .map((channel, index) => ({
                    ...channel,
                    index,
                    models: apiOptions.filter((id) => decodeChannelModel(id)?.channelId === channel.id),
                }))
                .filter((channel) => channel.models.length > 0),
        [apiOptions, config.channels],
    );

    const capabilityWebSites = useMemo(
        () => (allowWeb ? getWebSitesByCapability(capability) : []),
        [allowWeb, capability],
    );

    const loggedInWebSites = useMemo(
        () => capabilityWebSites.filter((site) => isWebSiteLoggedIn(site.id, webSitesState)),
        [capabilityWebSites, webSitesState],
    );

    const current = value || "";
    const pickerPlaceholder = placeholder || t("settingsPanels.model.select");

    const resolveInitialSource = (): LeftSourceKey | null => {
        if (isWebChannelModel(current) && allowWeb) {
            const decoded = decodeWebChannelModel(current);
            if (decoded && isWebSiteLoggedIn(decoded.siteId, webSitesState)) {
                return { kind: "web", siteId: decoded.siteId };
            }
        }
        const decodedApi = decodeChannelModel(current);
        if (decodedApi && apiChannels.some((c) => c.id === decodedApi.channelId)) {
            return { kind: "api", channelId: decodedApi.channelId };
        }
        if (apiChannels.length > 0) {
            return { kind: "api", channelId: apiChannels[0].id };
        }
        if (loggedInWebSites.length > 0) {
            return { kind: "web", siteId: loggedInWebSites[0].id };
        }
        return null;
    };

    const changeOpen = (nextOpen: boolean) => {
        if (nextOpen && disabled) return;
        // Only trigger onMissingConfig when neither API channels nor capability-matching web sites exist (e.g. audio without API).
        if (nextOpen && !apiOptions.length && !capabilityWebSites.length && config.channelMode === "local") {
            onMissingConfig?.();
        }
        if (nextOpen) {
            setQuery("");
            setSelectedSource(resolveInitialSource());
            window.dispatchEvent(new window.CustomEvent("model-picker-open", { detail: pickerId }));
        }
        setOpen(nextOpen);
    };

    useEffect(() => {
        const closeOtherPicker = (event: Event) => {
            if ((event as CustomEvent<string>).detail !== pickerId) setOpen(false);
        };
        window.addEventListener("model-picker-open", closeOtherPicker);
        return () => window.removeEventListener("model-picker-open", closeOtherPicker);
    }, [pickerId]);

    // Legacy two-level API-only dropdown preserved for Canvas Assistant (`groupByChannel={true}`).
    if (groupByChannel === true) {
        const selectedChannel = decodeChannelModel(current)?.channelId;
        const surface = { background: theme.node.panel, color: theme.node.text, borderColor: theme.node.stroke };
        const menuClass =
            "z-[1200] w-80 max-w-[calc(100vw-24px)] max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto rounded-xl border p-1 shadow-xl outline-none";
        const itemClass =
            "flex min-w-0 cursor-pointer items-start gap-2 rounded-lg px-3 py-2 text-sm outline-none data-[highlighted]:bg-black/5 dark:data-[highlighted]:bg-white/10";
        return (
            <DropdownMenu.Root open={open && !disabled} onOpenChange={changeOpen} modal={false}>
                <DropdownMenu.Trigger asChild>
                    <button
                        type="button"
                        data-canvas-no-zoom
                        aria-label={ariaLabel}
                        disabled={disabled}
                        className={cn(
                            "canvas-composer-model-picker flex h-8 min-w-0 max-w-full items-center gap-2 rounded-full border border-input bg-transparent px-3 text-sm shadow-sm",
                            fullWidth ? "w-full" : "w-fit min-w-[9rem]",
                            className,
                        )}
                        title={current ? modelOptionLabel(config, current) : pickerPlaceholder}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                    >
                        <ModelIcon model={current} />
                        <span className="min-w-0 flex-1 truncate text-left">
                            {current ? modelOptionDisplayName(config, current) : pickerPlaceholder}
                        </span>
                        <ChevronDown size={14} className="shrink-0" />
                    </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                    <DropdownMenu.Content
                        data-canvas-overlay
                        data-canvas-no-zoom
                        data-channel-model-menu
                        className={cn(menuClass, dropdownMotion)}
                        style={surface}
                        align="start"
                        sideOffset={6}
                        collisionPadding={12}
                        onPointerDown={(event) => event.stopPropagation()}
                        onMouseDown={(event) => event.stopPropagation()}
                    >
                        <DropdownMenu.Label className="px-3 py-1 text-xs opacity-60">选择中转站</DropdownMenu.Label>
                        {apiChannels.map((channel) => (
                            <DropdownMenu.Sub key={channel.id}>
                                <DropdownMenu.SubTrigger
                                    data-model-channel={channel.id}
                                    className={itemClass}
                                    style={
                                        selectedChannel === channel.id
                                            ? { background: theme.toolbar.activeBg, color: theme.node.text }
                                            : undefined
                                    }
                                    title={channel.name}
                                >
                                    <span className="min-w-0 flex-1 whitespace-normal break-all">{channel.name}</span>
                                    {selectedChannel === channel.id && <Check size={15} className="shrink-0" />}
                                    <ChevronRight size={15} className="shrink-0" />
                                </DropdownMenu.SubTrigger>
                                <DropdownMenu.Portal>
                                    <DropdownMenu.SubContent
                                        data-canvas-overlay
                                        data-canvas-no-zoom
                                        data-channel-model-options={channel.id}
                                        className={cn(menuClass, "w-[26rem]", dropdownMotion)}
                                        style={surface}
                                        sideOffset={6}
                                        collisionPadding={12}
                                        onPointerDown={(event) => event.stopPropagation()}
                                        onMouseDown={(event) => event.stopPropagation()}
                                    >
                                        <DropdownMenu.Label className="break-all px-3 py-1 text-xs opacity-60">
                                            {channel.name}
                                        </DropdownMenu.Label>
                                        {channel.models.map((model) => (
                                            <DropdownMenu.Item
                                                key={model}
                                                data-model-id={model}
                                                data-selected={model === current}
                                                className={itemClass}
                                                title={`${modelOptionLabel(config, model)} (${modelOptionName(model)})`}
                                                textValue={modelOptionDisplayName(config, model)}
                                                style={
                                                    model === current
                                                        ? { background: theme.toolbar.activeBg, color: theme.node.text }
                                                        : undefined
                                                }
                                                onSelect={() => onChange(model)}
                                            >
                                                <ModelIcon model={model} />
                                                <span className="min-w-0 flex-1 whitespace-normal break-all">
                                                    {modelOptionDisplayName(config, model)}
                                                </span>
                                                {model === current && <Check size={15} className="shrink-0" />}
                                            </DropdownMenu.Item>
                                        ))}
                                    </DropdownMenu.SubContent>
                                </DropdownMenu.Portal>
                            </DropdownMenu.Sub>
                        ))}
                        {!apiChannels.length && (
                            <DropdownMenu.Item disabled className={itemClass}>
                                {emptyModelLabel(config, capability)}
                            </DropdownMenu.Item>
                        )}
                    </DropdownMenu.Content>
                </DropdownMenu.Portal>
            </DropdownMenu.Root>
        );
    }

    // Active source resolution for the two-column split picker.
    const activeSource: LeftSourceKey | null = (() => {
        if (selectedSource?.kind === "api" && apiChannels.some((c) => c.id === selectedSource.channelId)) {
            return selectedSource;
        }
        if (selectedSource?.kind === "web" && isWebSiteLoggedIn(selectedSource.siteId, webSitesState)) {
            return selectedSource;
        }
        return resolveInitialSource();
    })();

    const activeApiChannel =
        activeSource?.kind === "api" ? apiChannels.find((c) => c.id === activeSource.channelId) || null : null;
    const activeWebSite =
        activeSource?.kind === "web" ? getWebSiteMeta(activeSource.siteId) || null : null;

    const searchLower = query.trim().toLowerCase();
    const rightItems = useMemo(() => {
        if (activeApiChannel) {
            return activeApiChannel.models
                .map((modelId) => {
                    const display = modelOptionDisplayName(config, modelId);
                    const raw = modelOptionName(modelId);
                    return {
                        id: modelId,
                        name: display,
                        subtitle: display !== raw ? raw : activeApiChannel.name,
                        iconKind: "api" as const,
                        channelIndex: activeApiChannel.index,
                        channelName: activeApiChannel.name,
                    };
                })
                .filter(
                    (item) =>
                        !searchLower ||
                        item.name.toLowerCase().includes(searchLower) ||
                        item.subtitle.toLowerCase().includes(searchLower),
                );
        }
        if (activeWebSite) {
            const activeAcc =
                selectDefaultAccountForSite(activeWebSite.id, webSitesState[activeWebSite.id]) ||
                getActiveAccount(webSitesState[activeWebSite.id]);
            const isMember = activeAcc?.isMember === true;
            return getWebModelsBySite(activeWebSite.id, capability)
                .map((m) => ({
                    id: m.encodedId,
                    name: m.name,
                    subtitle: m.subtitle,
                    badge: m.requiresUpgrade && !isMember ? (m.upgradeBadge || "需升级") : undefined,
                    iconKind: "web" as const,
                    siteIcon: activeWebSite.icon,
                    invertInDark: activeWebSite.invertInDark,
                }))
                .filter(
                    (item) =>
                        !searchLower ||
                        item.name.toLowerCase().includes(searchLower) ||
                        item.subtitle.toLowerCase().includes(searchLower) ||
                        item.id.toLowerCase().includes(searchLower),
                );
        }
        return [];
    }, [activeApiChannel, activeWebSite, capability, config, searchLower, webSitesState]);

    const activeSourceTitle = activeApiChannel?.name || activeWebSite?.shortName || "模型";
    const isListStyle = groupByChannel === "list";
    const surface = { background: theme.node.panel, color: theme.node.text, borderColor: theme.node.stroke };

    const currentWebDecoded = decodeWebChannelModel(current);
    const currentWebSite = currentWebDecoded ? getWebSiteMeta(currentWebDecoded.siteId) : undefined;
    const currentWebAcc = currentWebDecoded
        ? selectDefaultAccountForSite(currentWebDecoded.siteId, webSitesState[currentWebDecoded.siteId]) ||
          getActiveAccount(webSitesState[currentWebDecoded.siteId])
        : undefined;
    const selectedApiChannelIdx = !currentWebSite
        ? config.channels.findIndex((channel) => channel.id === decodeChannelModel(current)?.channelId)
        : -1;

    return (
        <Popover.Root open={open && !disabled} onOpenChange={changeOpen} modal={false}>
            <Popover.Trigger asChild>
                <button
                    type="button"
                    data-canvas-no-zoom
                    aria-label={ariaLabel}
                    disabled={disabled}
                    className={cn(
                        isListStyle
                            ? "canvas-composer-model-picker flex h-12 min-w-0 max-w-full items-center gap-3 rounded-2xl border px-3 text-xl shadow-sm outline-none"
                            : "canvas-composer-model-picker flex h-8 min-w-0 max-w-full items-center gap-2 rounded-full border border-input bg-transparent px-3 text-sm font-normal shadow-sm transition-colors",
                        fullWidth ? "w-full" : "w-fit min-w-[9rem]",
                        className,
                    )}
                    style={isListStyle ? surface : undefined}
                    title={current ? modelOptionLabel(config, current) : pickerPlaceholder}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    {currentWebSite ? (
                        <span className="relative inline-flex shrink-0 items-center justify-center">
                            <img
                                src={currentWebSite.icon}
                                alt=""
                                className={cn("size-4 shrink-0", currentWebSite.invertInDark && "dark:invert")}
                            />
                            <span
                                className={cn(
                                    "absolute -bottom-0.5 -right-0.5 size-1.5 rounded-full ring-1 ring-white dark:ring-black",
                                    currentWebAcc?.status === "logged-in"
                                        ? "bg-emerald-500"
                                        : currentWebAcc?.status === "needs-verify"
                                          ? "bg-amber-500"
                                          : "bg-stone-400",
                                )}
                            />
                        </span>
                    ) : isListStyle && selectedApiChannelIdx >= 0 ? (
                        <ChannelBadge name={config.channels[selectedApiChannelIdx].name} index={selectedApiChannelIdx} />
                    ) : (
                        <ModelIcon model={current} />
                    )}
                    <span className="canvas-model-picker-text min-w-0 flex-1 truncate text-left font-semibold">
                        {current ? modelOptionDisplayName(config, current) : pickerPlaceholder}
                    </span>
                    <ChevronDown size={isListStyle ? 18 : 14} className="shrink-0 opacity-60" />
                </button>
            </Popover.Trigger>

            <Popover.Portal>
                <Popover.Content
                    data-canvas-overlay
                    data-canvas-no-zoom
                    data-canvas-shortcuts-ignore
                    data-channel-model-menu
                    className={cn(
                        "z-[1200] flex w-[430px] max-w-[calc(100vw-24px)] overflow-hidden rounded-2xl border shadow-2xl outline-none",
                        modelMenuMotion,
                    )}
                    style={{
                        ...surface,
                        zoom: menuZoom,
                        height: 336,
                        maxHeight: "min(24rem, var(--radix-popover-content-available-height))",
                    }}
                    align="start"
                    sideOffset={8 * menuZoom}
                    collisionPadding={12}
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                >
                    {/* Left Rail: Upper = Configured API Relays | Divider | Lower = Fixed Web Sites */}
                    <div
                        className="flex w-[142px] shrink-0 flex-col border-r"
                        style={{
                            borderColor: theme.node.stroke,
                            background: colorTheme === "dark" ? "rgba(255,255,255,0.02)" : "rgba(0,0,0,0.018)",
                        }}
                    >
                        <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto p-1.5">
                            {/* Upper Section: API Relay Channels */}
                            <div className="px-2 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wide opacity-45">
                                中转站 API
                            </div>
                            {apiChannels.length > 0 ? (
                                <div className="space-y-0.5">
                                    {apiChannels.map((channel) => {
                                        const isActive =
                                            activeSource?.kind === "api" && activeSource.channelId === channel.id;
                                        return (
                                            <button
                                                key={channel.id}
                                                type="button"
                                                data-source-api={channel.id}
                                                onClick={() => {
                                                    setSelectedSource({ kind: "api", channelId: channel.id });
                                                    setQuery("");
                                                }}
                                                className={cn(
                                                    "flex w-full items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs transition",
                                                    isActive
                                                        ? "bg-black/[0.08] font-semibold dark:bg-white/[0.12]"
                                                        : "opacity-80 hover:bg-black/[0.04] hover:opacity-100 dark:hover:bg-white/[0.06]",
                                                )}
                                                title={channel.name}
                                            >
                                                <span className="min-w-0 flex-1 truncate">{channel.name}</span>
                                                <span className="shrink-0 font-mono text-[11px] opacity-55">
                                                    {channel.models.length}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setOpen(false);
                                        openConfigDialog(false, "channels");
                                    }}
                                    className="w-full rounded-lg px-2 py-1.5 text-left text-[11px] opacity-55 transition hover:bg-black/5 hover:opacity-90 dark:hover:bg-white/8"
                                >
                                    + 配置中转站
                                </button>
                            )}

                            {/* Horizontal Divider + Lower Section: Fixed Web Sites */}
                            {capabilityWebSites.length > 0 && (
                                <>
                                    <div className="my-2 border-t" style={{ borderColor: theme.node.stroke }} />
                                    <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wide opacity-45">
                                        网页端账号
                                    </div>
                                    <div className="space-y-0.5">
                                        {capabilityWebSites.map((site) => {
                                            const loggedIn = isWebSiteLoggedIn(site.id, webSitesState);
                                            const acc = getActiveAccount(webSitesState[site.id]);
                                            const needsVerify = acc?.status === "needs-verify";
                                            const modelCount = getWebModelsBySite(site.id, capability).length;
                                            const isActive =
                                                loggedIn &&
                                                activeSource?.kind === "web" &&
                                                activeSource.siteId === site.id;

                                            return (
                                                <button
                                                    key={site.id}
                                                    type="button"
                                                    data-source-web={site.id}
                                                    data-logged-in={loggedIn}
                                                    onClick={() => {
                                                        if (loggedIn) {
                                                            setSelectedSource({ kind: "web", siteId: site.id });
                                                            setQuery("");
                                                        } else {
                                                            setOpen(false);
                                                            openBrowser(site.id);
                                                        }
                                                    }}
                                                    title={
                                                        loggedIn
                                                            ? `${site.name}（已登录，${modelCount} 个模型）`
                                                            : `${site.name}（未登录，点击打开内置浏览器登录）`
                                                    }
                                                    className={cn(
                                                        "flex w-full items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs transition",
                                                        loggedIn
                                                            ? isActive
                                                                ? "bg-black/[0.08] font-semibold dark:bg-white/[0.12]"
                                                                : "opacity-90 hover:bg-black/[0.04] hover:opacity-100 dark:hover:bg-white/[0.06]"
                                                            : "opacity-45 hover:bg-black/[0.04] hover:opacity-80 dark:hover:bg-white/[0.06]",
                                                    )}
                                                >
                                                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                                                        <span
                                                            className={cn(
                                                                "size-1.5 shrink-0 rounded-full",
                                                                loggedIn
                                                                    ? "bg-emerald-500"
                                                                    : needsVerify
                                                                      ? "bg-amber-500"
                                                                      : "bg-stone-400/70",
                                                            )}
                                                        />
                                                        <span className="truncate">{site.shortName}</span>
                                                    </span>
                                                    {loggedIn ? (
                                                        <span className="shrink-0 font-mono text-[11px] opacity-55">
                                                            {modelCount}
                                                        </span>
                                                    ) : (
                                                        <span className="shrink-0 text-[10px] opacity-75">
                                                            {needsVerify ? "去验证" : "去登录"}
                                                        </span>
                                                    )}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </>
                            )}
                        </div>

                        {/* Footer Quick Actions */}
                        {allowWeb && (
                            <div
                                className="flex shrink-0 items-center justify-between gap-1 border-t p-1.5"
                                style={{ borderColor: theme.node.stroke }}
                            >
                                <button
                                    type="button"
                                    onClick={() => {
                                        setOpen(false);
                                        openConfigDialog(false, "web-channels");
                                    }}
                                    className="flex min-w-0 flex-1 items-center justify-center gap-1 rounded-lg px-1.5 py-1 text-[11px] opacity-70 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
                                    title="管理网页渠道"
                                >
                                    <Settings2 className="size-3 shrink-0" />
                                    <span className="truncate">管理渠道</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setOpen(false);
                                        openBrowser();
                                    }}
                                    className="grid size-6 shrink-0 place-items-center rounded-lg opacity-70 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
                                    title="打开画布内置浏览器"
                                    aria-label="打开画布内置浏览器"
                                >
                                    <Globe className="size-3.5" />
                                </button>
                            </div>
                        )}
                    </div>

                    {/* Right Pane: Search + Models of Selected Source */}
                    <div className="flex min-w-0 flex-1 flex-col">
                        <div className="shrink-0 border-b p-2" style={{ borderColor: theme.node.stroke }}>
                            <div
                                className="flex h-8 items-center gap-2 rounded-lg border px-2.5"
                                style={{
                                    borderColor: theme.node.stroke,
                                    background: colorTheme === "dark" ? "rgba(255,255,255,0.03)" : "rgba(0,0,0,0.025)",
                                }}
                            >
                                <Search className="size-3.5 shrink-0 opacity-45" />
                                <input
                                    type="text"
                                    value={query}
                                    onChange={(event) => setQuery(event.target.value)}
                                    placeholder={`搜索 ${activeSourceTitle}...`}
                                    className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                                    style={{ color: theme.node.text }}
                                />
                            </div>
                        </div>

                        <div className="thin-scrollbar min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-2">
                            {rightItems.length > 0 ? (
                                rightItems.map((item) => {
                                    const selected = item.id === current;
                                    return (
                                        <button
                                            key={item.id}
                                            type="button"
                                            data-model-id={item.id}
                                            data-selected={selected}
                                            title={`${modelOptionLabel(config, item.id)} (${item.id})`}
                                            onClick={() => {
                                                onChange(item.id);
                                                setOpen(false);
                                            }}
                                            className={cn(
                                                "flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition",
                                                selected
                                                    ? "bg-black/[0.08] dark:bg-white/[0.11]"
                                                    : "hover:bg-black/[0.045] dark:hover:bg-white/[0.06]",
                                            )}
                                        >
                                            {item.iconKind === "web" ? (
                                                <img
                                                    src={item.siteIcon}
                                                    alt=""
                                                    className={cn("size-5 shrink-0", item.invertInDark && "dark:invert")}
                                                />
                                            ) : (
                                                <ChannelBadge
                                                    name={item.channelName}
                                                    index={item.channelIndex}
                                                    compact
                                                />
                                            )}
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-center gap-1.5">
                                                    <span className="truncate text-xs font-semibold">{item.name}</span>
                                                    {"badge" in item && item.badge && (
                                                        <span
                                                            data-upgrade-badge
                                                            className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-600 dark:text-amber-300"
                                                        >
                                                            {item.badge}
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="mt-0.5 truncate text-[11px] opacity-55">
                                                    {item.subtitle}
                                                </div>
                                            </div>
                                            {selected && <Check size={15} className="shrink-0 opacity-85" />}
                                        </button>
                                    );
                                })
                            ) : (
                                <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-xs opacity-60">
                                    {activeSource ? (
                                        <span>没有匹配「{query}」的模型</span>
                                    ) : (
                                        <>
                                            <span>暂无可用模型来源</span>
                                            <span className="text-[11px] opacity-80">
                                                请在左栏配置中转站，或点击下方任意网页端登录自己的账号
                                            </span>
                                        </>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </Popover.Content>
            </Popover.Portal>
        </Popover.Root>
    );
}

function emptyModelLabel(config: AiConfig, capability?: ModelCapability) {
    const label = capability ? i18n.t(`settingsPanels.model.capabilities.${capability}`) : "";
    if (capability && config.models.length) return i18n.t("settingsPanels.model.assign", { capability: label });
    return config.models.length ? i18n.t("settingsPanels.model.noMatch", { capability: label }) : i18n.t("settingsPanels.model.addFirst");
}

function ModelIcon({ model }: { model: string }) {
    if (isWebChannelModel(model)) {
        const decoded = decodeWebChannelModel(model);
        const site = decoded ? getWebSiteMeta(decoded.siteId) : undefined;
        if (site) {
            return <img src={site.icon} alt="" className={cn("size-4 shrink-0", site.invertInDark && "dark:invert")} />;
        }
        const meta = getWebModelMeta(model);
        if (meta) {
            return <Globe className="size-4 shrink-0 opacity-75" />;
        }
    }
    const icon = resolveModelIcon(modelOptionName(model));
    return icon ? <img src={icon} alt="" className="size-4 shrink-0 dark:invert" /> : <Cpu className="size-4 shrink-0 opacity-70" />;
}

function ChannelBadge({ name, index, compact = false }: { name: string; index: number; compact?: boolean }) {
    return (
        <span
            aria-hidden="true"
            className={cn(
                "inline-flex shrink-0 items-center justify-center rounded-full font-bold text-white",
                compact ? "size-5 text-[10px]" : "size-6 text-sm",
            )}
            style={{ background: `hsl(${(index * 137.508 + 228) % 360} 78% 58%)` }}
        >
            {Array.from(name.trim())[0]?.toLocaleUpperCase() || "?"}
        </span>
    );
}

function resolveModelIcon(model: string) {
    const name = model.toLowerCase();
    if (name.includes("claude") || name.includes("anthropic")) return "/icons/claude.svg";
    if (name.includes("gemini") || name.includes("google")) return "/icons/gemini.svg";
    if (name.includes("gpt") || name.includes("openai")) return "/icons/openai.svg";
    if (name.includes("grok")) return "/icons/grok.svg";
    if (name.includes("deepseek")) return "/icons/deepseek.svg";
    if (name.includes("glm")) return "/icons/glm.svg";
    return "";
}
