import { useState, type CSSProperties, type ReactNode } from "react";
import { LayoutGrid } from "lucide-react";
import { Popover } from "radix-ui";

import { useCanvasMenuZoom } from "@/components/model-picker";
import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { OptionGridPicker, type OptionGridItem } from "./canvas-option-grid-picker";

const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

/** 统一参数弹出框：按设计稿将比例、清晰度、质量、数量等收拢到一个悬停/弹出卡片内。 */
export function CanvasUnifiedParamsPopover({
    ariaLabel,
    title,
    summary,
    disabled,
    accent,
    menuWidth = 360,
    align = "start",
    fixedZoom,
    compact,
    fillTrigger,
    triggerClassName,
    triggerStyle,
    onOpenChange,
    children,
}: {
    ariaLabel: string;
    title?: string;
    summary: string;
    disabled?: boolean;
    accent?: boolean;
    menuWidth?: number;
    align?: "start" | "center" | "end";
    fixedZoom?: number;
    compact?: boolean;
    fillTrigger?: boolean;
    triggerClassName?: string;
    triggerStyle?: CSSProperties;
    onOpenChange?: (open: boolean) => void;
    children: (close: () => void) => ReactNode;
}) {
    const [open, setOpen] = useState(false);
    const { triggerRef, zoom } = useCanvasMenuZoom(open);
    const menuZoom = fixedZoom ?? zoom;
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const changeOpen = (next: boolean) => {
        setOpen(next);
        onOpenChange?.(next);
    };

    return (
        <Popover.Root open={open && !disabled} onOpenChange={changeOpen}>
            <Popover.Trigger asChild>
                <button
                    ref={triggerRef}
                    type="button"
                    aria-label={ariaLabel}
                    title={title ?? summary}
                    disabled={disabled}
                    data-canvas-no-zoom
                    className={
                        triggerClassName ??
                        `inline-flex min-w-0 items-center justify-center gap-1.5 rounded-xl border px-2.5 leading-none transition hover:brightness-105 focus-visible:outline disabled:cursor-not-allowed disabled:opacity-40 ${
                            fillTrigger ? "w-full justify-between" : "max-w-[240px]"
                        } ${compact ? "h-7 text-[11px]" : "h-8 text-xs"}`
                    }
                    style={{
                        background: open ? theme.accent.soft : theme.glass.inset,
                        borderColor: open ? theme.accent.base : theme.glass.insetBorder,
                        color: open || accent ? theme.accent.base : theme.node.text,
                        ...triggerStyle,
                    }}
                >
                    <span className="truncate font-mono font-medium tabular-nums">{summary}</span>
                    <LayoutGrid className="size-3.5 shrink-0 opacity-75" />
                </button>
            </Popover.Trigger>
            <Popover.Portal>
                <Popover.Content
                    aria-label={ariaLabel}
                    data-unified-params-box
                    data-canvas-overlay
                    data-canvas-no-zoom
                    data-canvas-shortcuts-ignore
                    className="bf-spring-pop z-[1250] max-h-[min(76dvh,560px)] max-w-[calc(100vw-24px)] overflow-y-auto overscroll-contain rounded-2xl border p-3.5 shadow-2xl outline-none backdrop-blur-xl"
                    style={{
                        width: menuWidth,
                        zoom: menuZoom,
                        background: theme.node.panel,
                        color: theme.node.text,
                        borderColor: theme.node.stroke,
                        boxShadow: theme.toolbar.shadow,
                    }}
                    side="top"
                    align={align}
                    sideOffset={8 * menuZoom}
                    collisionPadding={12}
                    updatePositionStrategy="always"
                    onEscapeKeyDown={(event) => {
                        if (event.target instanceof HTMLElement && event.target.hasAttribute("data-custom-ratio-input")) {
                            event.preventDefault();
                        }
                    }}
                    onPointerDown={stop}
                    onMouseDown={stop}
                    onWheel={stop}
                >
                    <div className="space-y-3">{children(() => changeOpen(false))}</div>
                </Popover.Content>
            </Popover.Portal>
        </Popover.Root>
    );
}

/** 统一框内的分段选项行（适配 2–5 个无副标题选项，对应设计稿的清晰度 / 输出数量胶囊行）。 */
export function UnifiedSegmentedRow({
    theme,
    title,
    badge,
    options,
    value,
    disabled,
    onChange,
    trailing,
}: {
    theme: CanvasTheme;
    title: string;
    badge?: string;
    options: readonly OptionGridItem[];
    value: string;
    disabled?: boolean;
    onChange: (value: string) => void;
    trailing?: ReactNode;
}) {
    if (options.some((item) => Boolean(item.hint)) || options.length > 5) {
        return (
            <OptionGridPicker
                theme={theme}
                title={title}
                badge={badge}
                options={options}
                value={value}
                onChange={onChange}
            />
        );
    }

    return (
        <div className="space-y-1.5" data-canvas-shortcuts-ignore onMouseDown={stop} onPointerDown={stop}>
            <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-[11px] font-medium" style={{ color: theme.node.muted }}>
                        {title}
                    </span>
                    {badge && (
                        <span
                            className="rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none"
                            style={{ background: theme.glass.inset, color: theme.node.faint }}
                        >
                            {badge}
                        </span>
                    )}
                </div>
                {trailing}
            </div>
            <div
                className="grid gap-1 rounded-xl border p-1"
                style={{
                    gridTemplateColumns: `repeat(${Math.max(1, options.length)}, minmax(0, 1fr))`,
                    background: theme.glass.inset,
                    borderColor: theme.glass.insetBorder,
                }}
            >
                {options.map((item) => {
                    const active = item.value === value;
                    return (
                        <button
                            key={item.value}
                            type="button"
                            aria-pressed={active}
                            disabled={disabled}
                            title={item.hint}
                            className={`flex h-8 cursor-pointer items-center justify-center gap-1 truncate rounded-lg px-2 font-mono text-[11px] font-semibold transition focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-45 ${
                                active ? "shadow-xs" : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                            }`}
                            style={
                                active
                                    ? {
                                          background: theme.node.panel,
                                          color: theme.node.text,
                                          boxShadow: `inset 0 0 0 1px ${theme.accent.base}66`,
                                      }
                                    : { color: theme.node.muted }
                            }
                            onMouseDown={stop}
                            onClick={() => onChange(item.value)}
                        >
                            <span>{item.label}</span>
                            {item.badge && (
                                <span className="shrink-0 rounded bg-amber-500/15 px-1 py-0.5 text-[9px] font-medium leading-none text-amber-600 dark:text-amber-300">
                                    {item.badge}
                                </span>
                            )}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

/** 数量行：默认展示 1–4 胶囊，支持输入自定义更大数量（最高 max）。 */
export function UnifiedCountRow({
    theme,
    title,
    unit,
    value,
    max = 15,
    presetMax = 4,
    disabled,
    onChange,
}: {
    theme: CanvasTheme;
    title: string;
    unit: string;
    value: number;
    max?: number;
    presetMax?: number;
    disabled?: boolean;
    onChange: (count: number) => void;
}) {
    const clamped = Math.max(1, Math.min(max, Math.floor(Number(value) || 1)));
    const presets = Array.from({ length: Math.min(max, presetMax) }, (_, index) => {
        const n = index + 1;
        return { value: String(n), label: `${n} ${unit}` };
    });

    return (
        <UnifiedSegmentedRow
            theme={theme}
            title={title}
            options={presets}
            value={String(clamped)}
            disabled={disabled}
            onChange={(next) => onChange(Math.max(1, Math.min(max, Number(next) || 1)))}
            trailing={
                max > presetMax ? (
                    <label className="inline-flex items-center gap-1 text-[10px]" style={{ color: theme.node.muted }}>
                        <span>自定义</span>
                        <input
                            type="number"
                            min={1}
                            max={max}
                            aria-label={`自定义${title}`}
                            disabled={disabled}
                            value={clamped}
                            onChange={(event) => {
                                const parsed = Math.floor(Number(event.target.value));
                                if (Number.isFinite(parsed) && parsed >= 1) {
                                    onChange(Math.min(max, parsed));
                                }
                            }}
                            onKeyDown={stop}
                            onMouseDown={stop}
                            className="h-5 w-11 rounded-md border px-1 text-center font-mono text-[11px] font-semibold outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                            style={{
                                background: theme.glass.inset,
                                borderColor: clamped > presetMax ? theme.accent.base : theme.glass.insetBorder,
                                color: clamped > presetMax ? theme.accent.base : theme.node.text,
                            }}
                        />
                    </label>
                ) : undefined
            }
        />
    );
}
