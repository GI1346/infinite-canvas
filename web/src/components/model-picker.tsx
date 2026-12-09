import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Cpu, Search, Settings2 } from "lucide-react";
import { DropdownMenu, Popover } from "radix-ui";
import { useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { cn } from "@/lib/utils";
import { canvasThemes } from "@/lib/canvas-theme";
import { isWebChannelModel } from "@/services/web-channels/catalog";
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
    /** Kept for backward compatibility; node model pickers now strictly list API relays only. */
    includeWeb?: boolean;
};

type LeftSourceKey = { kind: "all" } | { kind: "channel"; channelId: string };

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
}: ModelPickerProps) {
    const { t } = useTranslation();
    const pickerId = useId();
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [apiExpanded, setApiExpanded] = useState(true);
    const [selectedSource, setSelectedSource] = useState<LeftSourceKey>({ kind: "all" });
    const menuZoom = fixedMenuZoom ?? 1;
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);

    const apiOptions = useMemo(
        () =>
            Array.from(
                new Set(
                    [
                        ...(config.channelMode === "local" && !capability && value && !isWebChannelModel(value) ? [value] : []),
                        ...selectableModelsByCapability(config, capability, { includeWeb: false }),
                    ].filter((model): model is string => Boolean(model) && !isWebChannelModel(model)),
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

    const totalApiModels = useMemo(
        () => apiChannels.reduce((sum, ch) => sum + ch.models.length, 0),
        [apiChannels],
    );

    const current = value || "";
    const pickerPlaceholder = placeholder || t("settingsPanels.model.select");

    const currentDecoded = !isWebChannelModel(current) ? decodeChannelModel(current) : null;
    const currentChannelIndex = currentDecoded
        ? config.channels.findIndex((ch) => ch.id === currentDecoded.channelId)
        : -1;
    const currentChannel = currentChannelIndex >= 0 ? config.channels[currentChannelIndex] : null;
    const currentDisplayName = current ? modelOptionDisplayName(config, current) : "";
    const triggerTooltip = current
        ? currentChannel
            ? `${currentChannel.name} · ${currentDisplayName}`
            : modelOptionLabel(config, current)
        : pickerPlaceholder;

    const resolveInitialSource = (): LeftSourceKey => {
        if (currentDecoded && apiChannels.some((c) => c.id === currentDecoded.channelId)) {
            return { kind: "channel", channelId: currentDecoded.channelId };
        }
        return { kind: "all" };
    };

    const changeOpen = (nextOpen: boolean) => {
        if (nextOpen && disabled) return;
        if (nextOpen && !apiOptions.length && config.channelMode === "local") {
            onMissingConfig?.();
        }
        if (nextOpen) {
            setQuery("");
            setApiExpanded(true);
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
        const selectedChannel = currentDecoded?.channelId;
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
                            "canvas-composer-model-picker flex h-8 min-w-0 max-w-full items-center gap-2 rounded-full border border-input bg-transparent px-3 text-sm shadow-sm outline-none focus:outline-none focus-visible:outline-none",
                            fullWidth ? "w-full" : "w-fit min-w-[9rem]",
                            className,
                        )}
                        title={triggerTooltip}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                    >
                        <ModelIcon model={current} />
                        <span className="min-w-0 flex-1 truncate text-left">
                            {current ? currentDisplayName : pickerPlaceholder}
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
                                                title={`${channel.name} · ${modelOptionDisplayName(config, model)}`}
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

    // Active source resolution for the two-column API tree picker.
    const activeSource: LeftSourceKey =
        selectedSource.kind === "channel" && apiChannels.some((c) => c.id === selectedSource.channelId)
            ? selectedSource
            : { kind: "all" };

    const isAllApiView = activeSource.kind === "all";
    const activeApiChannel =
        activeSource.kind === "channel"
            ? apiChannels.find((c) => c.id === activeSource.channelId) || null
            : null;

    const searchLower = query.trim().toLowerCase();
    const rightItems = useMemo(() => {
        const sourceChannels = activeApiChannel ? [activeApiChannel] : apiChannels;
        const rows = sourceChannels.flatMap((channel) =>
            channel.models.map((modelId) => {
                const display = modelOptionDisplayName(config, modelId);
                const raw = modelOptionName(modelId);
                return {
                    id: modelId,
                    name: display,
                    rawName: raw,
                    channelId: channel.id,
                    channelIndex: channel.index,
                    channelName: channel.name,
                };
            }),
        );
        if (!searchLower) return rows;
        return rows.filter((item) => {
            if (item.name.toLowerCase().includes(searchLower)) return true;
            if (item.rawName.toLowerCase().includes(searchLower)) return true;
            if (isAllApiView && item.channelName.toLowerCase().includes(searchLower)) return true;
            return false;
        });
    }, [activeApiChannel, apiChannels, config, isAllApiView, searchLower]);

    const isListStyle = groupByChannel === "list";
    const surface = { background: theme.node.panel, color: theme.node.text, borderColor: theme.node.stroke };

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
                            ? "canvas-composer-model-picker flex h-12 min-w-0 max-w-full items-center gap-2 rounded-2xl border px-3 text-xl shadow-sm outline-none focus:outline-none focus-visible:outline-none"
                            : "canvas-composer-model-picker flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-full border border-input bg-transparent px-3 text-sm font-normal shadow-sm outline-none transition-colors focus:outline-none focus-visible:outline-none",
                        fullWidth ? "w-full" : "w-fit min-w-[9rem]",
                        className,
                    )}
                    style={isListStyle ? surface : undefined}
                    title={triggerTooltip}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    {isListStyle && currentChannel ? (
                        <ChannelBadge name={currentChannel.name} index={currentChannelIndex} compact />
                    ) : (
                        <ModelIcon model={current} />
                    )}
                    <span className="canvas-model-picker-text min-w-0 flex-1 truncate text-left font-semibold">
                        {current ? currentDisplayName : pickerPlaceholder}
                    </span>
                    {currentChannel && (
                        <span
                            data-model-relay-tag
                            className="max-w-[72px] shrink-0 truncate rounded-md px-1.5 py-0.5 text-[10px] font-medium leading-none"
                            style={{
                                background: theme.accent.soft,
                                color: theme.accent.base,
                            }}
                        >
                            {currentChannel.name}
                        </span>
                    )}
                    <ChevronDown size={isListStyle ? 16 : 14} className="shrink-0 opacity-60" />
                </button>
            </Popover.Trigger>

            <Popover.Portal>
                <Popover.Content
                    data-canvas-overlay
                    data-canvas-no-zoom
                    data-canvas-shortcuts-ignore
                    data-channel-model-menu
                    className={cn(
                        "z-[1200] flex w-[468px] max-w-[calc(100vw-24px)] overflow-hidden rounded-2xl border shadow-2xl outline-none focus:outline-none",
                        modelMenuMotion,
                    )}
                    style={{
                        ...surface,
                        zoom: menuZoom,
                        height: 356,
                        maxHeight: "min(356px, var(--radix-popover-content-available-height))",
                    }}
                    align="start"
                    sideOffset={8 * menuZoom}
                    collisionPadding={12}
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                >
                    {/* 左栏（固定 168px）：API 根项 + 缩进中转站树 + 底部管理入口 */}
                    <div
                        className="flex w-[168px] shrink-0 flex-col border-r"
                        style={{
                            borderColor: theme.node.stroke,
                            background: colorTheme === "dark" ? "rgba(255,255,255,0.02)" : "rgba(0,0,0,0.018)",
                        }}
                    >
                        <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto p-1.5">
                            {/* 根项：▾ API（点击显示全部；再次点击已选中的 API 折叠/展开中转站） */}
                            <button
                                type="button"
                                data-source-api-root
                                aria-expanded={apiExpanded}
                                onClick={() => {
                                    if (isAllApiView) {
                                        setApiExpanded((prev) => !prev);
                                    } else {
                                        setSelectedSource({ kind: "all" });
                                        setApiExpanded(true);
                                        setQuery("");
                                    }
                                }}
                                className={cn(
                                    "flex w-full items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs transition outline-none focus:outline-none focus-visible:outline-none",
                                    isAllApiView
                                        ? "font-semibold"
                                        : "opacity-85 hover:bg-black/[0.04] hover:opacity-100 dark:hover:bg-white/[0.06]",
                                )}
                                style={
                                    isAllApiView
                                        ? { background: theme.accent.soft, color: theme.accent.base }
                                        : undefined
                                }
                                title="显示全部中转站模型（再次点击可折叠/展开中转站）"
                            >
                                <span className="flex min-w-0 flex-1 items-center gap-1">
                                    {apiExpanded ? (
                                        <ChevronDown className="size-3.5 shrink-0 opacity-75" />
                                    ) : (
                                        <ChevronRight className="size-3.5 shrink-0 opacity-75" />
                                    )}
                                    <span className="truncate">API</span>
                                </span>
                                <span className="shrink-0 font-mono text-[11px] opacity-65">
                                    {totalApiModels}
                                </span>
                            </button>

                            {/* 缩进中转站列表：1px 左侧细引导线 + 小圆点 + 名称 + 单站模型数 */}
                            {apiExpanded && (
                                <div
                                    className="mt-1 ml-3 space-y-0.5 border-l pl-2"
                                    style={{ borderColor: theme.node.stroke }}
                                >
                                    {apiChannels.length > 0 ? (
                                        apiChannels.map((channel) => {
                                            const isActive =
                                                activeSource.kind === "channel" &&
                                                activeSource.channelId === channel.id;
                                            return (
                                                <button
                                                    key={channel.id}
                                                    type="button"
                                                    data-source-api={channel.id}
                                                    onClick={() => {
                                                        setSelectedSource({ kind: "channel", channelId: channel.id });
                                                        setQuery("");
                                                    }}
                                                    className={cn(
                                                        "flex w-full items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs transition outline-none focus:outline-none focus-visible:outline-none",
                                                        isActive
                                                            ? "font-semibold"
                                                            : "opacity-80 hover:bg-black/[0.04] hover:opacity-100 dark:hover:bg-white/[0.06]",
                                                    )}
                                                    style={
                                                        isActive
                                                            ? { background: theme.accent.soft, color: theme.accent.base }
                                                            : undefined
                                                    }
                                                    title={`${channel.name}（${channel.models.length} 个模型）`}
                                                >
                                                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                                                        <span
                                                            className="size-1.5 shrink-0 rounded-full"
                                                            style={{
                                                                background: isActive
                                                                    ? theme.accent.base
                                                                    : `hsl(${(channel.index * 137.508 + 228) % 360} 70% 56%)`,
                                                            }}
                                                        />
                                                        <span className="min-w-0 flex-1 truncate whitespace-nowrap">
                                                            {channel.name}
                                                        </span>
                                                    </span>
                                                    <span className="shrink-0 font-mono text-[11px] opacity-55">
                                                        {channel.models.length}
                                                    </span>
                                                </button>
                                            );
                                        })
                                    ) : (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setOpen(false);
                                                openConfigDialog(false, "channels");
                                            }}
                                            className="w-full rounded-lg px-2 py-1.5 text-left text-[11px] opacity-60 transition outline-none hover:bg-black/5 hover:opacity-100 focus:outline-none dark:hover:bg-white/8"
                                        >
                                            + 配置中转站
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* 左栏底部快捷入口：管理模型与接口 */}
                        <div className="shrink-0 border-t p-1.5" style={{ borderColor: theme.node.stroke }}>
                            <button
                                type="button"
                                onClick={() => {
                                    setOpen(false);
                                    openConfigDialog(false, "channels");
                                }}
                                className="flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium opacity-75 transition outline-none hover:bg-black/5 hover:opacity-100 focus:outline-none focus-visible:outline-none dark:hover:bg-white/10"
                                title="跳转到模型与接口配置"
                            >
                                <Settings2 className="size-3.5 shrink-0" />
                                <span className="truncate">管理模型与接口</span>
                            </button>
                        </div>
                    </div>

                    {/* 右栏（flex: 1; min-width: 0）：顶部搜索框 + 严格单行模型列表 */}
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
                                    placeholder={
                                        activeApiChannel
                                            ? `搜索 ${activeApiChannel.name} 模型...`
                                            : "搜索模型或中转站..."
                                    }
                                    className="min-w-0 flex-1 bg-transparent text-xs outline-none focus:outline-none"
                                    style={{ color: theme.node.text }}
                                />
                            </div>
                        </div>

                        <div className="thin-scrollbar min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain p-1.5">
                            {rightItems.length > 0 ? (
                                rightItems.map((item) => {
                                    const selected = item.id === current;
                                    return (
                                        <button
                                            key={item.id}
                                            type="button"
                                            data-model-id={item.id}
                                            data-selected={selected}
                                            title={`${item.channelName} · ${item.name}`}
                                            onClick={() => {
                                                onChange(item.id);
                                                setOpen(false);
                                            }}
                                            className={cn(
                                                "flex w-full min-w-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-2 text-left transition outline-none focus:outline-none focus-visible:outline-none",
                                                selected
                                                    ? "font-semibold"
                                                    : "hover:bg-black/[0.045] dark:hover:bg-white/[0.06]",
                                            )}
                                            style={
                                                selected
                                                    ? { background: theme.accent.soft, color: theme.accent.base }
                                                    : undefined
                                            }
                                        >
                                            <ModelIcon model={item.id} />
                                            <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-xs">
                                                {item.name}
                                            </span>
                                            {isAllApiView && (
                                                <span
                                                    data-model-row-relay
                                                    className="max-w-[96px] shrink-0 overflow-hidden text-ellipsis whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10px] font-medium leading-none"
                                                    style={{
                                                        background: selected
                                                            ? "rgba(14,169,119,0.16)"
                                                            : theme.glass.inset,
                                                        color: selected ? theme.accent.base : theme.node.muted,
                                                    }}
                                                    title={item.channelName}
                                                >
                                                    {item.channelName}
                                                </span>
                                            )}
                                            {selected && <Check size={14} className="shrink-0" />}
                                        </button>
                                    );
                                })
                            ) : (
                                <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-xs opacity-60">
                                    {query.trim() ? (
                                        <span>没有匹配「{query.trim()}」的模型</span>
                                    ) : (
                                        <>
                                            <span>暂无可用 API 模型</span>
                                            <span className="text-[11px] opacity-80">
                                                请点击左下角「管理模型与接口」配置中转站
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
