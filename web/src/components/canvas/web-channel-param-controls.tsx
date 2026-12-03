import { type ReactNode } from "react";
import { Brain, Globe, Languages, MessageSquarePlus, ScanSearch, Sparkles } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { computeMediaSize, computeVideoSize, parseAspectRatio } from "@/lib/media-size";
import { getWebModelMeta, type WebModelMeta } from "@/services/web-channels/catalog";
import { PRESET_TEXT_META, type PromptToolAction } from "@/services/web-channels/prompts";
import { defaultWebModelParams, webRunConfig } from "@/services/web-channels/run-config";
import type { WebChannelOption } from "@/services/web-channels/types";
import { useThemeStore } from "@/stores/use-theme-store";
import { getActiveAccount, selectDefaultAccountForSite, useWebChannelStore } from "@/stores/use-web-channel-store";
import type { CanvasNodeMetadata } from "@/types/canvas";
import { AspectRatioPicker, type AspectRatioOption } from "./canvas-aspect-ratio-picker";
import { CanvasParameterMenu, OptionGridPicker, type OptionGridItem } from "./canvas-option-grid-picker";
import { CanvasUnifiedParamsPopover, UnifiedSegmentedRow } from "./canvas-unified-params-popover";

function useSiteIsMember(siteId: WebModelMeta["siteId"]): boolean {
    const siteState = useWebChannelStore((state) => state.sites[siteId]);
    const acc = selectDefaultAccountForSite(siteId, siteState) || getActiveAccount(siteState);
    return acc?.isMember === true;
}

function optionListWithMemberState(
    options: readonly WebChannelOption[] | undefined,
    isMember: boolean,
): Array<WebChannelOption & { badge?: string }> {
    if (!options?.length) return [];
    return options.map((opt) => ({
        ...opt,
        hint:
            isMember && opt.requiresUpgrade && opt.hint
                ? opt.hint.replace(/[（(]需账号支持[）)]/g, "").trim()
                : opt.hint,
        badge: opt.requiresUpgrade && !isMember ? (opt.upgradeBadge || "需升级") : undefined,
    }));
}

const stop = (event: { stopPropagation(): void }) => event.stopPropagation();

const AUTO_RATIOS = new Set(["auto", "自动", "智能比例"]);

export function isWebAutoRatio(value: string | undefined): boolean {
    if (!value) return true;
    return AUTO_RATIOS.has(value.trim().toLowerCase()) || AUTO_RATIOS.has(value.trim());
}

export function buildWebRatioPickerConfig(meta: WebModelMeta): {
    options: AspectRatioOption[];
    autoLabel: string;
} {
    const ratios = meta.ratios || [];
    let autoLabel = "自动";
    const options: AspectRatioOption[] = [];
    for (const raw of ratios) {
        if (isWebAutoRatio(raw)) {
            autoLabel = raw;
            options.push({ value: "auto", width: 0, height: 0 });
            continue;
        }
        const parsed = parseAspectRatio(raw);
        if (parsed) {
            options.push({ value: raw, width: parsed.width, height: parsed.height });
        }
    }
    return { options, autoLabel };
}

export function normalizeWebRatioForUi(value: string | undefined, meta: WebModelMeta): string {
    if (value && meta.ratios?.includes(value)) {
        return isWebAutoRatio(value) ? "auto" : value;
    }
    if (value === "auto" && meta.ratios?.some((r) => isWebAutoRatio(r))) {
        return "auto";
    }
    const def = meta.defaultRatio || meta.ratios?.[0] || "auto";
    return isWebAutoRatio(def) ? "auto" : def;
}

export function displayWebRatioLabel(value: string | undefined, meta: WebModelMeta): string {
    const normalized = normalizeWebRatioForUi(value, meta);
    if (normalized === "auto") {
        const nativeAuto = meta.ratios?.find((r) => isWebAutoRatio(r));
        return nativeAuto || "自动";
    }
    return normalized;
}

export function defaultWebNodeMetadataPatch(
    modelValue: string,
    fallbackQuality?: string,
): Partial<CanvasNodeMetadata> {
    const meta = getWebModelMeta(modelValue);
    if (!meta) return { model: modelValue };
    const defaults = defaultWebModelParams(meta);

    if (meta.capability === "image") {
        const aspectRatio = defaults.ratio ? normalizeWebRatioForUi(defaults.ratio, meta) : "auto";
        const scaleForSize =
            defaults.resolution && /^(1k|2k|4k)$/i.test(defaults.resolution)
                ? defaults.resolution.toLowerCase()
                : "1k";
        return {
            model: modelValue,
            imageAspectRatio: aspectRatio,
            imageResolution: defaults.resolution ?? "auto",
            ...(defaults.imageFormat ? { imageFormat: defaults.imageFormat } : {}),
            size: aspectRatio === "auto" ? "auto" : computeMediaSize(scaleForSize, aspectRatio),
            quality: defaults.quality ?? fallbackQuality ?? "auto",
            background: defaults.background ?? "",
            count: meta.siteId === "yuanbao" ? 4 : (defaults.count ?? 1),
        };
    }

    if (meta.capability === "video") {
        const ratio = defaults.ratio ? normalizeWebRatioForUi(defaults.ratio, meta) : "16:9";
        const videoSize = defaults.size ?? "720p";
        return {
            model: modelValue,
            videoMode: defaults.videoMode ?? "auto",
            vquality: videoSize,
            seconds: String(defaults.durationSec ?? 8),
            size:
                ratio === "auto"
                    ? "auto"
                    : videoSize === "270p-gif"
                      ? ratio
                      : computeVideoSize(videoSize, ratio),
            background: defaults.background ?? "",
            count: defaults.count ?? 1,
        };
    }

    return {
        model: modelValue,
        deepThinking: defaults.deepThinking,
        smartSearch: defaults.smartSearch,
        answerMode: defaults.answerMode,
        ...(meta.thinkingLevels?.length && defaults.quality
            ? { reasoningEffort: defaults.quality as CanvasNodeMetadata["reasoningEffort"] }
            : {}),
    };
}

export function buildWebVideoMetadataPatch(
    next: {
        ratio?: string;
        size?: string;
        vquality?: string;
        seconds?: string;
        background?: string;
        count?: number;
        forceNewWebSession?: boolean;
    },
    currentRatio?: string,
    currentVquality?: string,
): Partial<CanvasNodeMetadata> {
    const nextRatio = next.ratio ?? currentRatio;
    const nextVquality = next.vquality ?? currentVquality ?? "720p";
    const resolvedSize =
        next.size !== undefined
            ? next.size
            : next.ratio !== undefined
              ? next.ratio === "auto"
                  ? "auto"
                  : nextVquality === "270p-gif"
                    ? next.ratio
                    : computeVideoSize(nextVquality, next.ratio)
              : next.vquality !== undefined && nextRatio && nextRatio !== "auto" && next.vquality !== "270p-gif"
                ? computeVideoSize(next.vquality, nextRatio)
                : undefined;
    return {
        ...(next.ratio !== undefined ? { imageAspectRatio: next.ratio } : {}),
        ...(next.vquality !== undefined ? { vquality: next.vquality } : {}),
        ...(next.seconds !== undefined ? { seconds: next.seconds } : {}),
        ...(resolvedSize !== undefined ? { size: resolvedSize } : {}),
        ...(next.background !== undefined ? { background: next.background } : {}),
        ...(next.count !== undefined ? { count: next.count } : {}),
        ...(next.forceNewWebSession !== undefined ? { forceNewWebSession: next.forceNewWebSession } : {}),
    };
}

export function buildWebImageMetadataPatch(
    next: {
        ratio?: string;
        resolution?: string;
        imageFormat?: string;
        quality?: string;
        background?: string;
        count?: number;
        forceNewWebSession?: boolean;
    },
    currentRatio?: string,
    currentResolution?: string,
): Partial<CanvasNodeMetadata> {
    const nextRatio = next.ratio ?? currentRatio;
    const nextRes = next.resolution ?? currentResolution ?? "1k";
    const scaleForSize = /^(1k|2k|4k)$/i.test(nextRes) ? nextRes.toLowerCase() : "1k";
    return {
        ...(next.ratio !== undefined
            ? {
                  imageAspectRatio: next.ratio,
                  size: next.ratio === "auto" ? "auto" : computeMediaSize(scaleForSize, next.ratio),
              }
            : {}),
        ...(next.resolution !== undefined
            ? {
                  imageResolution: next.resolution,
                  ...(nextRatio && nextRatio !== "auto" && /^(1k|2k|4k)$/i.test(next.resolution)
                      ? { size: computeMediaSize(next.resolution.toLowerCase(), nextRatio) }
                      : {}),
              }
            : {}),
        ...(next.imageFormat !== undefined ? { imageFormat: next.imageFormat } : {}),
        ...(next.quality !== undefined ? { quality: next.quality } : {}),
        ...(next.background !== undefined ? { background: next.background } : {}),
        ...(next.count !== undefined ? { count: next.count } : {}),
        ...(next.forceNewWebSession !== undefined ? { forceNewWebSession: next.forceNewWebSession } : {}),
    };
}

export function WebParamMenu({
    label,
    ariaLabel,
    title,
    value,
    disabled,
    compact,
    wide,
    menuWidth,
    fixedZoom,
    accentValue,
    onOpenChange,
    children,
}: {
    label: string;
    ariaLabel: string;
    title?: string;
    value: string;
    disabled?: boolean;
    compact?: boolean;
    wide?: boolean;
    menuWidth?: number;
    fixedZoom?: number;
    accentValue?: boolean;
    onOpenChange?: (open: boolean) => void;
    children: (close: () => void) => ReactNode;
}) {
    return (
        <CanvasParameterMenu
            label={label}
            ariaLabel={ariaLabel}
            title={title ?? label}
            value={value}
            disabled={disabled}
            compact={compact}
            wide={wide}
            menuWidth={menuWidth}
            fixedZoom={fixedZoom}
            accentValue={accentValue}
            onOpenChange={onOpenChange}
        >
            {children}
        </CanvasParameterMenu>
    );
}

export function WebOptionListMenu({
    label,
    ariaLabel,
    title,
    value,
    options,
    disabled,
    compact,
    fixedZoom,
    accentValue,
    onChange,
}: {
    label: string;
    ariaLabel: string;
    title?: string;
    value: string;
    options: readonly (WebChannelOption & { badge?: string })[];
    disabled?: boolean;
    compact?: boolean;
    fixedZoom?: number;
    accentValue?: boolean;
    onChange: (nextValue: string) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const active = options.find((item) => item.value === value) ?? options[0];
    const hasHints = options.some((opt) => Boolean(opt.hint || opt.badge));

    return (
        <WebParamMenu
            label={label}
            ariaLabel={ariaLabel}
            title={title ?? active?.hint}
            value={active?.label ?? value}
            disabled={disabled || options.length <= 1}
            compact={compact}
            fixedZoom={fixedZoom}
            accentValue={accentValue}
            menuWidth={hasHints ? 300 : options.filter((o) => o.value !== "auto").length <= 3 ? 256 : 292}
        >
            {(close) => (
                <OptionGridPicker
                    theme={theme}
                    title={title ?? label}
                    options={options.map((opt): OptionGridItem => ({
                        value: opt.value,
                        label: opt.label,
                        hint: opt.hint,
                        badge: opt.badge,
                    }))}
                    value={active?.value ?? value}
                    onChange={onChange}
                    onDone={close}
                />
            )}
        </WebParamMenu>
    );
}

export function WebRatioMenu({
    meta,
    value,
    disabled,
    compact,
    fixedZoom,
    columns,
    onChange,
}: {
    meta: WebModelMeta;
    value: string | undefined;
    disabled?: boolean;
    compact?: boolean;
    fixedZoom?: number;
    columns?: 3 | 5;
    onChange: (ratio: string) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { options, autoLabel } = buildWebRatioPickerConfig(meta);
    const normalized = normalizeWebRatioForUi(value, meta);
    const display = displayWebRatioLabel(value, meta);

    return (
        <WebParamMenu
            label="比例"
            ariaLabel="网页渠道比例"
            value={display}
            disabled={disabled || options.length <= 1}
            compact={compact}
            wide
            menuWidth={columns === 3 || options.filter((o) => o.value !== "auto").length <= 6 ? 268 : 340}
            fixedZoom={fixedZoom}
        >
            {(close) => (
                <AspectRatioPicker
                    theme={theme}
                    options={options}
                    value={normalized}
                    autoLabel={autoLabel}
                    onChange={onChange}
                    onDone={close}
                    title={`${meta.name} 画幅比例`}
                    allowCustom={false}
                    columns={columns}
                />
            )}
        </WebParamMenu>
    );
}

export function WebNewSessionToggle({
    value,
    disabled,
    compact,
    onChange,
}: {
    value: boolean;
    disabled?: boolean;
    compact?: boolean;
    onChange: (next: boolean) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return (
        <button
            type="button"
            role="switch"
            aria-label="是否每次开启新对话"
            aria-checked={value}
            title={
                value
                    ? "新对话 · 开：每次发送都在网页端新建一条对话"
                    : "新对话 · 关：按日复用同一条对话（满 20 轮自动换新）"
            }
            disabled={disabled}
            data-canvas-no-zoom
            onClick={() => onChange(!value)}
            className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2 font-medium transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40 ${
                compact ? "h-6 text-[10px]" : "h-7 text-[11px]"
            }`}
            style={
                value
                    ? { background: theme.accent.soft, color: theme.accent.base }
                    : { color: theme.node.muted }
            }
        >
            <MessageSquarePlus className="size-3 shrink-0" />
            <span>新对话 · {value ? "开" : "关"}</span>
        </button>
    );
}

export function WebChannelImageControls({
    meta,
    ratio,
    resolution,
    imageFormat,
    quality,
    background,
    count,
    forceNewWebSession,
    disabled,
    compact,
    fixedZoom,
    onChange,
}: {
    meta: WebModelMeta;
    ratio?: string;
    resolution?: string;
    imageFormat?: string;
    quality?: string;
    background?: string;
    count?: number;
    forceNewWebSession?: boolean;
    disabled?: boolean;
    compact?: boolean;
    fixedZoom?: number;
    onChange: (patch: {
        ratio?: string;
        resolution?: string;
        imageFormat?: string;
        quality?: string;
        background?: string;
        count?: number;
        forceNewWebSession?: boolean;
    }) => void;
}) {
    const resolved = webRunConfig(meta, {
        ratio: ratio && ratio !== "2048x2048" ? ratio : undefined,
        resolution: resolution && resolution !== "auto" ? resolution : resolution,
        imageFormat,
        quality,
        background,
        count,
        forceNewWebSession,
    });

    const isMember = useSiteIsMember(meta.siteId);
    const resolutionOptions = optionListWithMemberState(meta.resolutions, isMember);
    const countOptions: WebChannelOption[] = (meta.counts || []).map((n) => ({
        value: String(n),
        label: `${n}张`,
    }));

    return (
        <>
            {meta.ratios?.length ? (
                <WebRatioMenu
                    meta={meta}
                    value={resolved.ratio}
                    disabled={disabled}
                    compact={compact}
                    fixedZoom={fixedZoom}
                    onChange={(nextRatio) => onChange({ ratio: nextRatio })}
                />
            ) : null}
            {meta.imageFormats?.length ? (
                <WebOptionListMenu
                    label="格式"
                    ariaLabel="生图格式"
                    value={resolved.imageFormat ?? meta.defaultImageFormat ?? meta.imageFormats[0].value}
                    options={meta.imageFormats}
                    disabled={disabled}
                    compact={compact}
                    fixedZoom={fixedZoom}
                    onChange={(nextFormat) => onChange({ imageFormat: nextFormat })}
                />
            ) : null}
            {resolutionOptions.length ? (
                <WebOptionListMenu
                    label="清晰度"
                    ariaLabel="网页渠道清晰度"
                    value={resolved.resolution ?? resolutionOptions[0].value}
                    options={resolutionOptions}
                    disabled={disabled}
                    compact={compact}
                    fixedZoom={fixedZoom}
                    onChange={(nextRes) => onChange({ resolution: nextRes })}
                />
            ) : null}
            {meta.thinkingLevels?.length ? (
                <WebOptionListMenu
                    label="思考"
                    ariaLabel="Nano Banana 思考等级"
                    value={resolved.thinkingLevel ?? meta.defaultThinkingLevel ?? "high"}
                    options={meta.thinkingLevels}
                    disabled={disabled}
                    compact={compact}
                    fixedZoom={fixedZoom}
                    onChange={(nextQuality) => onChange({ quality: nextQuality })}
                />
            ) : meta.qualities?.length ? (
                <WebOptionListMenu
                    label="质量"
                    ariaLabel="网页渠道生成质量"
                    value={resolved.quality ?? "auto"}
                    options={meta.qualities}
                    disabled={disabled}
                    compact={compact}
                    fixedZoom={fixedZoom}
                    onChange={(nextQuality) => onChange({ quality: nextQuality })}
                />
            ) : null}
            {meta.backgroundOptions?.length ? (
                <WebOptionListMenu
                    label="背景"
                    ariaLabel="图片背景选项"
                    value={resolved.background ?? meta.backgroundOptions[0].value}
                    options={meta.backgroundOptions}
                    disabled={disabled}
                    compact={compact}
                    fixedZoom={fixedZoom}
                    onChange={(nextBg) => onChange({ background: nextBg })}
                />
            ) : null}
            {countOptions.length ? (
                <WebOptionListMenu
                    label="张数"
                    ariaLabel="生成图片张数"
                    value={String(resolved.count ?? meta.defaultCount ?? 1)}
                    options={countOptions}
                    disabled={disabled}
                    compact={compact}
                    fixedZoom={fixedZoom}
                    accentValue={(resolved.count ?? 1) > 1}
                    onChange={(next) => onChange({ count: Number(next) || 1 })}
                />
            ) : null}
            {meta.siteId !== "flow" ? (
                <WebNewSessionToggle
                    value={forceNewWebSession === true}
                    disabled={disabled}
                    compact={compact}
                    onChange={(next) => onChange({ forceNewWebSession: next })}
                />
            ) : null}
        </>
    );
}

export function WebChannelChatControls({
    meta,
    deepThinking,
    smartSearch,
    answerMode,
    thinkingLevel,
    forceNewWebSession,
    disabled,
    fixedZoom,
    onChange,
}: {
    meta: WebModelMeta;
    deepThinking?: boolean;
    smartSearch?: boolean;
    answerMode?: string;
    thinkingLevel?: string;
    forceNewWebSession?: boolean;
    disabled?: boolean;
    fixedZoom?: number;
    onChange: (patch: Partial<CanvasNodeMetadata>) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const resolved = webRunConfig(meta, {
        deepThinking,
        smartSearch,
        answerMode,
        thinkingLevel,
        forceNewWebSession,
    });

    return (
        <div className="flex shrink-0 flex-wrap items-center gap-0.5 rounded-xl p-0.5" style={{ background: theme.glass.inset }}>
            {meta.deepSeekToggles ? (
                <>
                    <button
                        type="button"
                        role="switch"
                        aria-checked={resolved.deepThinking === true}
                        aria-label="深度思考"
                        title="开启/关闭 DeepSeek 深度思考 (R1)"
                        disabled={disabled}
                        onClick={() => onChange({ deepThinking: !resolved.deepThinking })}
                        className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium transition hover:opacity-85 disabled:opacity-40"
                        style={
                            resolved.deepThinking
                                ? { background: theme.accent.soft, color: theme.accent.base }
                                : { color: theme.node.muted }
                        }
                    >
                        <Brain className="size-3 shrink-0" />
                        <span>深度思考</span>
                    </button>
                    <button
                        type="button"
                        role="switch"
                        aria-checked={resolved.smartSearch === true}
                        aria-label="联网搜索"
                        title="开启/关闭 DeepSeek 联网搜索"
                        disabled={disabled}
                        onClick={() => onChange({ smartSearch: !resolved.smartSearch })}
                        className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium transition hover:opacity-85 disabled:opacity-40"
                        style={
                            resolved.smartSearch
                                ? { background: theme.accent.soft, color: theme.accent.base }
                                : { color: theme.node.muted }
                        }
                    >
                        <Globe className="size-3 shrink-0" />
                        <span>搜索</span>
                    </button>
                </>
            ) : null}
            {meta.answerModes?.length ? (
                <WebOptionListMenu
                    label="回答"
                    ariaLabel="元宝回答模式"
                    value={resolved.answerMode ?? meta.defaultAnswerMode ?? meta.answerModes[0].value}
                    options={meta.answerModes}
                    disabled={disabled}
                    fixedZoom={fixedZoom}
                    onChange={(nextMode) => onChange({ answerMode: nextMode })}
                />
            ) : null}
            {meta.thinkingLevels?.length ? (
                <WebOptionListMenu
                    label="思考"
                    ariaLabel="Gemini 思考等级"
                    value={resolved.thinkingLevel ?? meta.defaultThinkingLevel ?? "low"}
                    options={meta.thinkingLevels}
                    disabled={disabled}
                    fixedZoom={fixedZoom}
                    onChange={(next) =>
                        onChange({ reasoningEffort: next as CanvasNodeMetadata["reasoningEffort"] })
                    }
                />
            ) : null}
            {meta.siteId !== "flow" ? (
                <WebNewSessionToggle
                    value={forceNewWebSession ?? (meta.siteId === "grok")}
                    disabled={disabled}
                    onChange={(next) => onChange({ forceNewWebSession: next })}
                />
            ) : null}
        </div>
    );
}

export function TextPresetToolBar({
    hasText,
    hasImage,
    disabled,
    onRunTool,
}: {
    hasText: boolean;
    hasImage: boolean;
    disabled?: boolean;
    onRunTool: (action: PromptToolAction) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const btnCls =
        "inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-[11px] font-medium transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-35 dark:hover:bg-white/10";

    return (
        <div className="flex shrink-0 items-center gap-0.5">
            <button
                type="button"
                className={btnCls}
                style={{ color: theme.node.text }}
                disabled={disabled || !hasText}
                title={PRESET_TEXT_META.optimize.hint}
                onClick={() => onRunTool("optimize")}
            >
                <Sparkles className="size-3" style={{ color: theme.accent.base }} />
                <span>优化</span>
            </button>
            <button
                type="button"
                className={btnCls}
                style={{ color: theme.node.text }}
                disabled={disabled || !hasText}
                title={PRESET_TEXT_META.translate.hint}
                onClick={() => onRunTool("translate")}
            >
                <Languages className="size-3" style={{ color: theme.accent.base }} />
                <span>翻译</span>
            </button>
            <button
                type="button"
                className={btnCls}
                style={{ color: theme.node.text }}
                disabled={disabled || !hasImage}
                title={hasImage ? PRESET_TEXT_META.describe.hint : "请先连入图片再反推提示词"}
                onClick={() => onRunTool("describe")}
            >
                <ScanSearch className="size-3" style={{ color: theme.accent.base }} />
                <span>反推</span>
            </button>
        </div>
    );
}

export function WebChannelVideoControls({
    meta,
    ratio,
    vquality,
    seconds,
    background,
    count,
    forceNewWebSession,
    disabled,
    fixedZoom,
    onChange,
}: {
    meta: WebModelMeta;
    ratio?: string;
    vquality?: string;
    seconds?: string;
    background?: string;
    count?: number;
    forceNewWebSession?: boolean;
    disabled?: boolean;
    fixedZoom?: number;
    onChange: (patch: {
        ratio?: string;
        size?: string;
        vquality?: string;
        seconds?: string;
        background?: string;
        count?: number;
        forceNewWebSession?: boolean;
    }) => void;
}) {
    const resolved = webRunConfig(meta, {
        ratio: ratio && ratio !== "2048x2048" ? ratio : undefined,
        size: vquality,
        durationSec: Number(seconds) || undefined,
        background,
        count,
        forceNewWebSession,
    });

    const isMember = useSiteIsMember(meta.siteId);
    const videoSizeOptions = optionListWithMemberState(meta.videoSizes, isMember);
    const durationOptions: WebChannelOption[] = (meta.durations || []).map((d) => ({
        value: String(d),
        label: `${d}s`,
    }));
    const countOptions: WebChannelOption[] = (meta.counts || []).map((n) => ({
        value: String(n),
        label: `${n}条`,
    }));

    return (
        <>
            {meta.ratios?.length ? (
                <WebRatioMenu
                    meta={meta}
                    value={resolved.ratio}
                    disabled={disabled}
                    fixedZoom={fixedZoom}
                    columns={3}
                    onChange={(nextRatio) => {
                        const targetSize = resolved.size ?? meta.defaultVideoSize ?? "720p";
                        onChange({
                            ratio: nextRatio,
                            size:
                                nextRatio === "auto"
                                    ? "auto"
                                    : targetSize === "270p-gif"
                                      ? nextRatio
                                      : computeVideoSize(targetSize, nextRatio),
                        });
                    }}
                />
            ) : null}
            {videoSizeOptions.length ? (
                <WebOptionListMenu
                    label="清晰"
                    ariaLabel="视频清晰度"
                    value={resolved.size ?? meta.defaultVideoSize ?? videoSizeOptions[0].value}
                    options={videoSizeOptions}
                    disabled={disabled}
                    fixedZoom={fixedZoom}
                    onChange={(nextSize) => {
                        const currentRatio = normalizeWebRatioForUi(resolved.ratio, meta);
                        onChange({
                            vquality: nextSize,
                            ...(currentRatio === "auto" || nextSize === "270p-gif"
                                ? {}
                                : { size: computeVideoSize(nextSize, currentRatio) }),
                        });
                    }}
                />
            ) : null}
            {durationOptions.length ? (
                <WebOptionListMenu
                    label="时长"
                    ariaLabel="视频时长"
                    value={String(resolved.durationSec ?? meta.defaultDuration ?? meta.durations?.[0] ?? 8)}
                    options={durationOptions}
                    disabled={disabled}
                    fixedZoom={fixedZoom}
                    onChange={(nextSec) => onChange({ seconds: nextSec })}
                />
            ) : null}
            {meta.backgroundOptions?.length ? (
                <WebOptionListMenu
                    label="背景"
                    ariaLabel="视频背景选项"
                    value={resolved.background ?? meta.backgroundOptions[0].value}
                    options={meta.backgroundOptions}
                    disabled={disabled}
                    fixedZoom={fixedZoom}
                    onChange={(nextBg) => onChange({ background: nextBg })}
                />
            ) : null}
            {countOptions.length ? (
                <WebOptionListMenu
                    label="数量"
                    ariaLabel="生成视频条数"
                    value={String(resolved.count ?? meta.defaultCount ?? 1)}
                    options={countOptions}
                    disabled={disabled}
                    fixedZoom={fixedZoom}
                    accentValue={(resolved.count ?? 1) > 1}
                    onChange={(nextCount) => onChange({ count: Number(nextCount) || 1 })}
                />
            ) : null}
            {meta.siteId !== "flow" ? (
                <WebNewSessionToggle
                    value={forceNewWebSession === true}
                    disabled={disabled}
                    onChange={(next) => onChange({ forceNewWebSession: next })}
                />
            ) : null}
        </>
    );
}

export function WebChannelUnifiedImageControls({
    meta,
    ratio,
    resolution,
    imageFormat,
    quality,
    background,
    count,
    forceNewWebSession,
    disabled,
    compact,
    fixedZoom,
    onChange,
}: {
    meta: WebModelMeta;
    ratio?: string;
    resolution?: string;
    imageFormat?: string;
    quality?: string;
    background?: string;
    count?: number;
    forceNewWebSession?: boolean;
    disabled?: boolean;
    compact?: boolean;
    fixedZoom?: number;
    onChange: (patch: {
        ratio?: string;
        resolution?: string;
        imageFormat?: string;
        quality?: string;
        background?: string;
        count?: number;
        forceNewWebSession?: boolean;
    }) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const isMember = useSiteIsMember(meta.siteId);
    const resolutionOptions = optionListWithMemberState(meta.resolutions, isMember);
    const resolved = webRunConfig(meta, {
        ratio: ratio && ratio !== "2048x2048" ? ratio : undefined,
        resolution,
        imageFormat,
        quality,
        background,
        count,
        forceNewWebSession,
    });
    const ratioPicker = buildWebRatioPickerConfig(meta);
    const normalizedRatio = normalizeWebRatioForUi(resolved.ratio, meta);
    const countOptions: WebChannelOption[] = (meta.counts || []).map((n) => ({ value: String(n), label: `${n} 张` }));
    const resLabel = meta.resolutions?.find((r) => r.value === (resolved.resolution ?? meta.resolutions?.[0]?.value))?.label;
    const fmtLabel = meta.imageFormats?.find((f) => f.value === (resolved.imageFormat ?? meta.defaultImageFormat ?? meta.imageFormats?.[0]?.value))?.label;
    const summaryParts = [
        meta.ratios?.length ? displayWebRatioLabel(resolved.ratio, meta) : null,
        fmtLabel ?? null,
        resLabel ?? null,
        meta.thinkingLevels?.length
            ? meta.thinkingLevels.find((l) => l.value === (resolved.thinkingLevel ?? meta.defaultThinkingLevel ?? "high"))?.label ?? null
            : meta.qualities?.length
              ? meta.qualities.find((q) => q.value === (resolved.quality ?? "auto"))?.label ?? null
              : null,
        countOptions.length ? `${resolved.count ?? meta.defaultCount ?? 1} 张` : null,
    ].filter(Boolean);

    return (
        <div className="flex shrink-0 items-center gap-1">
            {summaryParts.length > 0 && (
                <CanvasUnifiedParamsPopover
                    ariaLabel="生成参数"
                    summary={summaryParts.join(" · ")}
                    disabled={disabled}
                    compact={compact}
                    fixedZoom={fixedZoom}
                    accent={(resolved.count ?? 1) > 1}
                    menuWidth={364}
                >
                    {() => (
                        <>
                            {meta.ratios?.length ? (
                                <AspectRatioPicker
                                    theme={theme}
                                    options={ratioPicker.options}
                                    value={normalizedRatio}
                                    autoLabel={ratioPicker.autoLabel}
                                    onChange={(nextRatio) => onChange({ ratio: nextRatio })}
                                    title="宽高比"
                                    allowCustom={false}
                                />
                            ) : null}
                            {meta.imageFormats?.length ? (
                                <UnifiedSegmentedRow
                                    theme={theme}
                                    title="图片格式"
                                    options={meta.imageFormats}
                                    value={resolved.imageFormat ?? meta.defaultImageFormat ?? meta.imageFormats[0].value}
                                    disabled={disabled}
                                    onChange={(nextFormat) => onChange({ imageFormat: nextFormat })}
                                />
                            ) : null}
                            {resolutionOptions.length ? (
                                <UnifiedSegmentedRow
                                    theme={theme}
                                    title="清晰度"
                                    options={resolutionOptions}
                                    value={resolved.resolution ?? resolutionOptions[0].value}
                                    disabled={disabled}
                                    onChange={(nextRes) => onChange({ resolution: nextRes })}
                                />
                            ) : null}
                            {meta.thinkingLevels?.length ? (
                                <UnifiedSegmentedRow
                                    theme={theme}
                                    title="思考等级"
                                    options={meta.thinkingLevels}
                                    value={resolved.thinkingLevel ?? meta.defaultThinkingLevel ?? "high"}
                                    disabled={disabled}
                                    onChange={(nextQuality) => onChange({ quality: nextQuality })}
                                />
                            ) : meta.qualities?.length ? (
                                <UnifiedSegmentedRow
                                    theme={theme}
                                    title="生成质量"
                                    options={meta.qualities}
                                    value={resolved.quality ?? "auto"}
                                    disabled={disabled}
                                    onChange={(nextQuality) => onChange({ quality: nextQuality })}
                                />
                            ) : null}
                            {meta.backgroundOptions?.length ? (
                                <UnifiedSegmentedRow
                                    theme={theme}
                                    title="背景选项"
                                    options={meta.backgroundOptions}
                                    value={resolved.background ?? meta.backgroundOptions[0].value}
                                    disabled={disabled}
                                    onChange={(nextBg) => onChange({ background: nextBg })}
                                />
                            ) : null}
                            {countOptions.length ? (
                                <UnifiedSegmentedRow
                                    theme={theme}
                                    title="输出数量"
                                    options={countOptions}
                                    value={String(resolved.count ?? meta.defaultCount ?? 1)}
                                    disabled={disabled}
                                    onChange={(next) => onChange({ count: Number(next) || 1 })}
                                />
                            ) : null}
                            {meta.siteId !== "flow" ? (
                                <div className="flex items-center justify-between border-t pt-2" style={{ borderColor: theme.glass.insetBorder }}>
                                    <span className="text-[11px] font-medium" style={{ color: theme.node.muted }}>
                                        网页会话模式
                                    </span>
                                    <WebNewSessionToggle
                                        value={forceNewWebSession === true}
                                        disabled={disabled}
                                        onChange={(next) => onChange({ forceNewWebSession: next })}
                                    />
                                </div>
                            ) : null}
                        </>
                    )}
                </CanvasUnifiedParamsPopover>
            )}
            {summaryParts.length === 0 && meta.siteId !== "flow" ? (
                <WebNewSessionToggle
                    value={forceNewWebSession === true}
                    disabled={disabled}
                    compact={compact}
                    onChange={(next) => onChange({ forceNewWebSession: next })}
                />
            ) : null}
        </div>
    );
}

export function WebChannelUnifiedVideoControls({
    meta,
    ratio,
    vquality,
    seconds,
    background,
    count,
    forceNewWebSession,
    disabled,
    fixedZoom,
    onChange,
}: {
    meta: WebModelMeta;
    ratio?: string;
    vquality?: string;
    seconds?: string;
    background?: string;
    count?: number;
    forceNewWebSession?: boolean;
    disabled?: boolean;
    fixedZoom?: number;
    onChange: (patch: {
        ratio?: string;
        size?: string;
        vquality?: string;
        seconds?: string;
        background?: string;
        count?: number;
        forceNewWebSession?: boolean;
    }) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const isMember = useSiteIsMember(meta.siteId);
    const videoSizeOptions = optionListWithMemberState(meta.videoSizes, isMember);
    const resolved = webRunConfig(meta, {
        ratio: ratio && ratio !== "2048x2048" ? ratio : undefined,
        size: vquality,
        durationSec: Number(seconds) || undefined,
        background,
        count,
        forceNewWebSession,
    });
    const ratioPicker = buildWebRatioPickerConfig(meta);
    const normalizedRatio = normalizeWebRatioForUi(resolved.ratio, meta);
    const durationOptions: WebChannelOption[] = (meta.durations || []).map((d) => ({ value: String(d), label: `${d}s` }));
    const countOptions: WebChannelOption[] = (meta.counts || []).map((n) => ({ value: String(n), label: `${n} 条` }));
    const sizeLabel = meta.videoSizes?.find((s) => s.value === (resolved.size ?? meta.defaultVideoSize ?? meta.videoSizes?.[0]?.value))?.label;
    const activeSec = String(resolved.durationSec ?? meta.defaultDuration ?? meta.durations?.[0] ?? 8);
    const summaryParts = [
        meta.ratios?.length ? displayWebRatioLabel(resolved.ratio, meta) : null,
        sizeLabel ?? null,
        durationOptions.length ? `${activeSec}s` : null,
        countOptions.length ? `${resolved.count ?? meta.defaultCount ?? 1} 条` : null,
    ].filter(Boolean);

    return (
        <CanvasUnifiedParamsPopover
            ariaLabel="视频生成参数"
            summary={summaryParts.join(" · ") || "视频参数"}
            disabled={disabled}
            fixedZoom={fixedZoom}
            accent={(resolved.count ?? 1) > 1}
            menuWidth={364}
        >
            {() => (
                <>
                    {meta.ratios?.length ? (
                        <AspectRatioPicker
                            theme={theme}
                            options={ratioPicker.options}
                            value={normalizedRatio}
                            autoLabel={ratioPicker.autoLabel}
                            onChange={(nextRatio) => {
                                const targetSize = resolved.size ?? meta.defaultVideoSize ?? "720p";
                                onChange({
                                    ratio: nextRatio,
                                    size:
                                        nextRatio === "auto"
                                            ? "auto"
                                            : targetSize === "270p-gif"
                                              ? nextRatio
                                              : computeVideoSize(targetSize, nextRatio),
                                });
                            }}
                            title="视频比例"
                            allowCustom={false}
                            columns={3}
                        />
                    ) : null}
                    {videoSizeOptions.length ? (
                        <UnifiedSegmentedRow
                            theme={theme}
                            title="视频清晰度"
                            options={videoSizeOptions}
                            value={resolved.size ?? meta.defaultVideoSize ?? videoSizeOptions[0].value}
                            disabled={disabled}
                            onChange={(nextSize) => {
                                const currentRatio = normalizeWebRatioForUi(resolved.ratio, meta);
                                onChange({
                                    vquality: nextSize,
                                    ...(currentRatio === "auto" || nextSize === "270p-gif"
                                        ? {}
                                        : { size: computeVideoSize(nextSize, currentRatio) }),
                                });
                            }}
                        />
                    ) : null}
                    {durationOptions.length ? (
                        <UnifiedSegmentedRow
                            theme={theme}
                            title="视频时长"
                            options={durationOptions}
                            value={activeSec}
                            disabled={disabled}
                            onChange={(nextSec) => onChange({ seconds: nextSec })}
                        />
                    ) : null}
                    {meta.backgroundOptions?.length ? (
                        <UnifiedSegmentedRow
                            theme={theme}
                            title="背景选项"
                            options={meta.backgroundOptions}
                            value={resolved.background ?? meta.backgroundOptions[0].value}
                            disabled={disabled}
                            onChange={(nextBg) => onChange({ background: nextBg })}
                        />
                    ) : null}
                    {countOptions.length ? (
                        <UnifiedSegmentedRow
                            theme={theme}
                            title="输出数量"
                            options={countOptions}
                            value={String(resolved.count ?? meta.defaultCount ?? 1)}
                            disabled={disabled}
                            onChange={(nextCount) => onChange({ count: Number(nextCount) || 1 })}
                        />
                    ) : null}
                    {meta.siteId !== "flow" ? (
                        <div className="flex items-center justify-between border-t pt-2" style={{ borderColor: theme.glass.insetBorder }}>
                            <span className="text-[11px] font-medium" style={{ color: theme.node.muted }}>
                                网页会话模式
                            </span>
                            <WebNewSessionToggle
                                value={forceNewWebSession === true}
                                disabled={disabled}
                                onChange={(next) => onChange({ forceNewWebSession: next })}
                            />
                        </div>
                    ) : null}
                </>
            )}
        </CanvasUnifiedParamsPopover>
    );
}
