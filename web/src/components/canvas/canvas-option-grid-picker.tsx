import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown, Sparkles } from "lucide-react";
import { Popover } from "radix-ui";

import { useCanvasMenuZoom } from "@/components/model-picker";
import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

const GRID_CLASS_BY_COLS: Record<1 | 2 | 3 | 4 | 5, string> = {
    1: "grid grid-cols-1 gap-1.5",
    2: "grid grid-cols-2 gap-2",
    3: "grid grid-cols-3 gap-2",
    4: "grid grid-cols-4 gap-1.5",
    5: "grid grid-cols-5 gap-1.5",
};

export type OptionGridItem = {
    value: string;
    label: string;
    hint?: string;
    badge?: string;
};

export function OptionGridPicker({
    theme,
    title,
    badge,
    options,
    value,
    onChange,
    onDone,
    columns,
    autoLabel = "自动",
    customNumber,
}: {
    theme: CanvasTheme;
    title: string;
    badge?: string;
    options: readonly OptionGridItem[];
    value: string;
    onChange: (value: string) => void;
    onDone?: () => void;
    columns?: 1 | 2 | 3 | 4 | 5;
    autoLabel?: string;
    customNumber?: {
        min: number;
        max: number;
        unit?: string;
        placeholder?: string;
        ariaLabel?: string;
        applyLabel?: string;
    };
}) {
    const [customDraft, setCustomDraft] = useState("");
    const autoOption = options.find((item) => item.value === "auto");
    const gridOptions = useMemo(() => options.filter((item) => item.value !== "auto"), [options]);
    const hasHints = gridOptions.some((item) => Boolean(item.hint));
    const resolvedCols: 1 | 2 | 3 | 4 | 5 =
        columns ??
        (gridOptions.length <= 1
            ? 2
            : hasHints
              ? 2
              : gridOptions.length <= 3
                ? (gridOptions.length as 2 | 3)
                : gridOptions.length === 4 || gridOptions.length === 6 || gridOptions.length === 8
                  ? 4
                  : gridOptions.length === 9
                    ? 3
                    : 5);

    const parsedCustom = useMemo(() => {
        if (!customNumber || !customDraft.trim()) return null;
        const n = Math.floor(Number(customDraft.trim()));
        if (!Number.isFinite(n) || n < customNumber.min || n > customNumber.max) return null;
        return String(n);
    }, [customDraft, customNumber]);

    const pick = (next: string) => {
        onChange(next);
        onDone?.();
    };

    const isAutoActive = Boolean(autoOption && value === "auto");
    const hasCustomInvalid = Boolean(customDraft.trim() && !parsedCustom);

    return (
        <div
            data-canvas-shortcuts-ignore
            className="space-y-2.5"
            onMouseDown={stop}
            onPointerDown={stop}
        >
            <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-[11px] font-medium" style={{ color: theme.node.muted }}>
                        {title}
                    </span>
                    {badge && (
                        <span
                            className="rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none"
                            style={{
                                background: theme.glass.inset,
                                color: theme.node.faint,
                            }}
                        >
                            {badge}
                        </span>
                    )}
                </div>
                {autoOption && (
                    <button
                        type="button"
                        aria-pressed={isAutoActive}
                        title={autoOption.hint}
                        className={`inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2 font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-1 ${
                            isAutoActive ? "" : "bg-black/[0.03] hover:bg-black/[0.07] dark:bg-white/[0.04] dark:hover:bg-white/[0.09]"
                        }`}
                        style={
                            isAutoActive
                                ? {
                                      background: theme.accent.soft,
                                      borderColor: theme.accent.base,
                                      color: theme.accent.base,
                                      fontSize: 11,
                                      lineHeight: 1,
                                      outlineColor: theme.accent.base,
                                  }
                                : {
                                      borderColor: theme.glass.insetBorder,
                                      color: theme.node.muted,
                                      fontSize: 11,
                                      lineHeight: 1,
                                      outlineColor: theme.accent.base,
                                  }
                        }
                        onMouseDown={stop}
                        onClick={() => pick(autoOption.value)}
                    >
                        <Sparkles aria-hidden="true" className="size-3 shrink-0" />
                        <span className="text-[11px] leading-none">{autoOption.label || autoLabel}</span>
                    </button>
                )}
            </div>

            {gridOptions.length > 0 && (
                <div className={GRID_CLASS_BY_COLS[resolvedCols]}>
                    {gridOptions.map((item) => {
                        const active = item.value === value;
                        return (
                            <button
                                key={item.value}
                                type="button"
                                aria-pressed={active}
                                title={item.hint}
                                className={`group flex cursor-pointer flex-col items-center justify-center rounded-xl border px-1.5 text-center transition focus-visible:outline-2 focus-visible:outline-offset-1 ${
                                    hasHints ? "min-h-[54px] gap-1 py-1.5" : "h-[44px] gap-0.5"
                                } ${
                                    active
                                        ? ""
                                        : "bg-black/[0.03] hover:bg-black/[0.07] dark:bg-white/[0.04] dark:hover:bg-white/[0.09]"
                                }`}
                                style={
                                    active
                                        ? {
                                              background: theme.accent.soft,
                                              borderColor: theme.accent.base,
                                              color: theme.accent.base,
                                              boxShadow: `inset 0 1px 0 ${theme.glass.highlight}, 0 0 0 1px ${theme.accent.soft}`,
                                              fontSize: 11,
                                              lineHeight: 1,
                                              outlineColor: theme.accent.base,
                                          }
                                        : {
                                              borderColor: theme.glass.insetBorder,
                                              color: theme.node.text,
                                              fontSize: 11,
                                              lineHeight: 1,
                                              outlineColor: theme.accent.base,
                                          }
                                }
                                onMouseDown={stop}
                                onClick={() => pick(item.value)}
                            >
                                <div className="flex max-w-full items-center gap-1">
                                    <span className="max-w-full truncate font-mono text-[11px] font-semibold leading-none tracking-tight">
                                        {item.label}
                                    </span>
                                    {item.badge && (
                                        <span className="shrink-0 rounded bg-amber-500/15 px-1 py-0.5 text-[9px] font-medium leading-none text-amber-600 dark:text-amber-300">
                                            {item.badge}
                                        </span>
                                    )}
                                </div>
                                {item.hint && (
                                    <span className="line-clamp-1 max-w-full text-[10px] leading-tight opacity-65">
                                        {item.hint}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}

            {customNumber && (
                <form
                    className="flex items-center gap-1.5 border-t pt-2"
                    style={{ borderColor: theme.glass.insetBorder }}
                    onMouseDown={stop}
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!parsedCustom) return;
                        pick(parsedCustom);
                    }}
                >
                    <input
                        type="number"
                        min={customNumber.min}
                        max={customNumber.max}
                        aria-label={customNumber.ariaLabel || `自定义${title}`}
                        placeholder={customNumber.placeholder || `${customNumber.min}-${customNumber.max}${customNumber.unit || ""}`}
                        value={customDraft}
                        onChange={(event) => setCustomDraft(event.target.value)}
                        onKeyDown={stop}
                        className="h-8 min-w-0 flex-1 rounded-xl border px-2.5 font-mono text-xs outline-none"
                        style={{
                            background: theme.glass.inset,
                            borderColor: hasCustomInvalid ? "#ef4444" : theme.glass.insetBorder,
                            color: theme.node.text,
                        }}
                    />
                    <button
                        type="submit"
                        disabled={!parsedCustom}
                        className="h-8 shrink-0 rounded-xl px-3 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-40"
                        style={{ background: theme.accent.base }}
                    >
                        {customNumber.applyLabel || "确定"}
                    </button>
                </form>
            )}
        </div>
    );
}

export function CanvasParameterMenu({
    label,
    ariaLabel,
    title,
    value,
    disabled,
    wide,
    menuWidth,
    compact,
    accentValue,
    fillTrigger,
    triggerClassName,
    triggerStyle,
    fixedZoom,
    onOpenChange,
    children,
}: {
    label: string;
    ariaLabel: string;
    title?: string;
    value: string;
    disabled?: boolean;
    wide?: boolean;
    menuWidth?: number;
    compact?: boolean;
    accentValue?: boolean;
    fillTrigger?: boolean;
    triggerClassName?: string;
    triggerStyle?: CSSProperties;
    fixedZoom?: number;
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
                    title={title}
                    disabled={disabled}
                    data-canvas-no-zoom
                    className={
                        triggerClassName ??
                        `inline-flex min-w-0 items-center justify-center gap-1 rounded-lg px-2 leading-none transition hover:bg-black/5 focus-visible:outline disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent dark:hover:bg-white/10 dark:disabled:hover:bg-transparent ${
                            fillTrigger ? "w-full justify-between" : "max-w-32"
                        } ${compact ? "h-6 text-[11px]" : "h-7"}`
                    }
                    style={{
                        background: open ? (compact ? theme.accent.soft : theme.node.panel) : "transparent",
                        color: accentValue ? theme.accent.base : theme.node.text,
                        ...triggerStyle,
                    }}
                >
                    <span className="shrink-0 text-[10px]" style={{ color: theme.node.muted }}>
                        {label}
                    </span>
                    <span key={value} className="bf-digit-roll truncate font-mono text-[11px] font-semibold">
                        {value}
                    </span>
                    <ChevronDown size={10} className="shrink-0 opacity-60" />
                </button>
            </Popover.Trigger>
            <Popover.Portal>
                <Popover.Content
                    aria-label={`${label}选项`}
                    data-canvas-overlay
                    data-canvas-no-zoom
                    className="bf-spring-pop z-[1250] max-w-[calc(100vw-24px)] rounded-2xl border p-3 shadow-xl outline-none"
                    style={{
                        width: menuWidth ?? (wide ? 340 : 280),
                        zoom: menuZoom,
                        background: theme.node.panel,
                        color: theme.node.text,
                        borderColor: theme.node.stroke,
                    }}
                    side="top"
                    align="center"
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
                    {children(() => changeOpen(false))}
                </Popover.Content>
            </Popover.Portal>
        </Popover.Root>
    );
}

export function buildScaleGridItems(scales: readonly string[]): OptionGridItem[] {
    return scales.map((value) => ({ value, label: value === "auto" ? "自动" : value.toUpperCase() }));
}

export function buildQualityGridItems(qualities: readonly string[]): OptionGridItem[] {
    const list = qualities.length ? qualities : ["auto"];
    return list.map((value) => ({ value, label: value === "auto" ? "自动" : value }));
}

export function buildCountGridItems(max = 15, unit = "张"): OptionGridItem[] {
    return Array.from({ length: max }, (_, idx) => {
        const value = String(idx + 1);
        return { value, label: `${value}${unit}` };
    });
}

export function buildVideoDurationGridItems(min: number, max: number, currentSeconds?: string | number): {
    items: OptionGridItem[];
    allowCustom: boolean;
} {
    if (min >= max) {
        return { items: [{ value: String(min), label: `${min}s` }], allowCustom: false };
    }
    if (max - min <= 15) {
        const items: OptionGridItem[] = [];
        for (let s = min; s <= max; s += 1) {
            items.push({ value: String(s), label: `${s}s` });
        }
        return { items, allowCustom: false };
    }
    const candidates = new Set<number>([min, max, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30]);
    const currentNum = Math.floor(Number(currentSeconds) || 0);
    if (currentNum >= min && currentNum <= max) candidates.add(currentNum);
    const items = Array.from(candidates)
        .filter((s) => s >= min && s <= max)
        .sort((a, b) => a - b)
        .map((s) => ({ value: String(s), label: `${s}s` }));
    return { items, allowCustom: true };
}
