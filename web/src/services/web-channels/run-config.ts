import type { WebChannelOption, WebSiteId } from "./types";
import { findWebChannelModel, getWebSiteMeta, type WebModelMeta } from "./catalog";

export interface WebModelDefaultParams {
    ratio?: string;
    resolution?: string;
    imageFormat?: string;
    count?: number;
    quality?: "auto" | "low" | "medium" | "high";
    background?: string;
    answerMode?: string;
    deepThinking?: boolean;
    smartSearch?: boolean;
    videoMode?: string;
    size?: string;
    durationSec?: number;
}

export function defaultWebModelParams(model: WebModelMeta): WebModelDefaultParams {
    return {
        ...(model.deepSeekToggles
            ? { deepThinking: model.id === "chat-thinking", smartSearch: false }
            : {}),
        ...(model.defaultAnswerMode ? { answerMode: model.defaultAnswerMode } : {}),
        ...(model.qualities?.length ? { quality: "auto" as const } : {}),
        ...(model.backgroundOptions?.length ? { background: "auto" } : {}),
        ...(model.defaultRatio ? { ratio: model.defaultRatio } : {}),
        ...(model.defaultResolution ? { resolution: model.defaultResolution } : {}),
        ...(model.defaultImageFormat ? { imageFormat: model.defaultImageFormat } : {}),
        ...(model.defaultCount !== undefined ? { count: model.defaultCount } : {}),
        ...(model.thinkingLevels?.length && model.defaultThinkingLevel
            ? { quality: model.defaultThinkingLevel }
            : {}),
        ...(model.defaultVideoMode ? { videoMode: model.defaultVideoMode } : {}),
        ...(model.defaultVideoSize ? { size: model.defaultVideoSize } : {}),
        ...(model.defaultDuration !== undefined ? { durationSec: model.defaultDuration } : {}),
    };
}

/** 豆包生图提示词自动拼接数量要求（仅在大于 1 张且提示词未显式声明 N 张时）。 */
export function formatDoubaoImagePrompt(prompt: string, count?: number): string {
    const trimmed = prompt.trim();
    if (!trimmed) return "";
    if (!count || !Number.isInteger(count) || count <= 1 || count > 4) return trimmed;
    const requested = ["一", "二两", "三", "四"][count - 1];
    const sameCount = new RegExp("(?:生成|画|输出)\\s*(?:" + count + "|[" + requested + "])\\s*张");
    return sameCount.test(trimmed) ? trimmed : trimmed + "，生成" + count + "张图片";
}

/** 生图提示词：没写「画 / 生成图片」之类字样时补上前缀。 */
export function formatChatImagePrompt(
    prompt: string,
    opts: { count?: number; ratio?: string },
    prefix: string,
): string {
    const trimmed = prompt.trim();
    if (!trimmed) return "";
    const hasVerb =
        /(画|绘制|生成.{0,6}(图|图片|图像|照片)|draw|generate an? image|create an? image|image of)/i.test(
            trimmed,
        );
    const extras: string[] = [];
    if (opts.ratio && /^\d+:\d+$/.test(opts.ratio)) extras.push(`画面比例 ${opts.ratio}`);
    if (opts.count && opts.count > 1 && opts.count <= 4) extras.push(`生成 ${opts.count} 张`);
    const body = hasVerb ? trimmed : `${prefix}${trimmed}`;
    return extras.length ? `${body}（${extras.join("，")}）` : body;
}

export function webChatParamsOf(data: {
    deepThinking?: boolean;
    smartSearch?: boolean;
    answerMode?: string;
    forceNewWebSession?: boolean;
}) {
    return {
        ...(typeof data.deepThinking === "boolean" ? { deepThinking: data.deepThinking } : {}),
        ...(typeof data.smartSearch === "boolean" ? { smartSearch: data.smartSearch } : {}),
        ...(data.answerMode ? { answerMode: data.answerMode } : {}),
        ...(data.forceNewWebSession === true ? { forceNewWebSession: true } : {}),
    };
}

function normalizeVideoSizeParam(raw: unknown): unknown {
    if (typeof raw !== "string") return raw;
    const trimmed = raw.trim();
    if (trimmed === "360" || trimmed === "360p") return "360p";
    if (trimmed === "720" || trimmed === "720p") return "720p";
    if (trimmed === "1080" || trimmed === "1080p") return "1080p";
    if (trimmed === "2160" || trimmed === "4K" || trimmed === "4k") return "4K";
    if (trimmed === "1440" || trimmed === "2K" || trimmed === "2k") return "2K";
    if (trimmed.toLowerCase() === "270p-gif") return "270p-gif";
    return trimmed;
}

/** 同一份选项同时交给网页驱动与提示词。旧节点的空值按当前模型目录补齐。 */
export function webRunConfig(model: WebModelMeta, params: Record<string, unknown>) {
    const defaults = defaultWebModelParams(model);
    function option(key: string, options?: readonly WebChannelOption[], fallback?: string) {
        if (!options?.length) return undefined;
        const raw =
            key === "size"
                ? normalizeVideoSizeParam(params.size ?? params.resolution)
                : key === "thinkingLevel"
                  ? (params.thinkingLevel ?? params.quality)
                  : params[key];
        return (
            options.find((item) => item.value === raw)?.value ??
            (typeof raw === "string"
                ? options.find((item) => item.value.toLowerCase() === raw.toLowerCase())?.value
                : undefined) ??
            fallback ??
            options[0]?.value
        );
    }

    const rawCount = Number(params.count);
    const count =
        model.counts?.includes(rawCount) && Number.isFinite(rawCount)
            ? rawCount
            : defaults.count;
    const rawRatio = params.ratio === "auto" && model.ratios?.includes("自动")
        ? "自动"
        : params.ratio === "auto" && model.ratios?.includes("Auto")
            ? "Auto"
            : params.ratio === "auto" && model.ratios?.includes("智能比例")
                ? "智能比例"
                : String(params.ratio ?? "");
    const ratio = model.ratios?.includes(rawRatio)
        ? rawRatio
        : (model.ratios?.find((r) => r.toLowerCase() === rawRatio.toLowerCase()) ?? defaults.ratio);

    const background = option("background", model.backgroundOptions);
    const rawDuration = Number(params.durationSec ?? params.seconds);
    const durationSec =
        model.durations?.includes(rawDuration) && Number.isFinite(rawDuration)
            ? rawDuration
            : defaults.durationSec;

    return {
        ratio,
        resolution: option("resolution", model.resolutions, defaults.resolution),
        imageFormat: option("imageFormat", model.imageFormats, defaults.imageFormat),
        size: option("size", model.videoSizes, defaults.size),
        count,
        thinkingLevel: option("thinkingLevel", model.thinkingLevels, defaults.quality),
        quality: option("quality", model.qualities, defaults.quality),
        background,
        backgroundLabel: model.backgroundOptions?.find((o) => o.value === background)?.label,
        videoMode: option("videoMode", model.videoModes, defaults.videoMode),
        durationSec,
        ...(model.deepSeekToggles
            ? {
                  deepThinking:
                      typeof params.deepThinking === "boolean"
                          ? params.deepThinking
                          : model.id === "chat-thinking",
                  smartSearch: params.smartSearch === true,
              }
            : {}),
        answerMode: option("answerMode", model.answerModes, model.defaultAnswerMode),
        forceNewWebSession: params.forceNewWebSession === true,
    };
}

export type WebRunConfig = ReturnType<typeof webRunConfig>;

function labelOf(
    options: readonly WebChannelOption[] | undefined,
    value: string | undefined,
): string | undefined {
    if (!value || value === "auto") return undefined;
    return options?.find((o) => o.value === value)?.label ?? value;
}

const COUNT_ZH = ["一", "二两", "三", "四"];
function hasCountInPrompt(prompt: string, count?: number): boolean {
    if (!count || !Number.isInteger(count) || count < 1 || count > 4) return false;
    const zh = COUNT_ZH[count - 1]!;
    const re = new RegExp(
        `(?:[，,。\\s]|^|生成|画|输出)(?:${count}|[${zh}])\\s*张(?:图片|图)?|\\b${count}\\s*images?\\b`,
        "i",
    );
    return re.test(prompt);
}

function hasRatioInPrompt(prompt: string, ratio?: string): boolean {
    if (!ratio || !/^\d+:\d+$/.test(ratio)) return false;
    const escaped = ratio.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^\\d])${escaped}(?:$|[^\\d])`, "i").test(prompt.replace(/：/g, ":"));
}

function hasResolutionInPrompt(prompt: string, res?: string): boolean {
    if (!res) return false;
    const escaped = res.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^\\w])${escaped}(?:$|[^\\w])`, "i").test(prompt);
}

function hasQualityInPrompt(prompt: string, quality?: string): boolean {
    if (!quality) return false;
    const escaped = quality.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`画质\\s*${escaped}|${escaped}\\s*画质`, "i").test(prompt);
}

/** 当网页端已原生点击比例控件时使用的干净提示词（不附加比例后缀）。 */
export function formatWebRunBasePrompt(
    siteId: WebSiteId,
    prompt: string,
    model: WebModelMeta,
): string {
    const trimmed = prompt.trim();
    if (!trimmed || model.capability === "text") return trimmed;
    if (siteId === "grok") return formatChatImagePrompt(trimmed, {}, "生成图片：");
    if (siteId === "gemini") return formatChatImagePrompt(trimmed, {}, "请生成图片：");
    if (siteId === "chatgpt") return formatChatImagePrompt(trimmed, {}, "请用图像生成功能绘制：");
    return trimmed;
}

/**
 * 网页渠道提示词规范化（唯一事实源）：
 * - 网页有原生控件的维度（Flow 全量、Grok 比例/张数、豆包模型/比例/背景、元宝模型/比例/分辨率、DeepSeek 双开关）不污染原提示词；
 * - 元宝固定 4 张出图，不再拼接张数提示词；豆包单张（count=1）或串行调用也不拼接「生成1张图片」；
 * - Gemini / ChatGPT 若网页无原生比例控件则追加比例要求，若网页端原生比例控件点击成功则改用 basePrompt。
 */
export function formatWebRunPrompt(
    siteId: WebSiteId,
    prompt: string,
    model: WebModelMeta,
    cfg: WebRunConfig,
): string {
    const trimmed = prompt.trim();
    if (!trimmed || model.capability === "text") return trimmed;

    if (siteId === "flow" || siteId === "yuanbao") return trimmed;

    if (siteId === "doubao") {
        if (model.capability === "image") {
            const withCount = hasCountInPrompt(trimmed, cfg.count)
                ? trimmed
                : formatDoubaoImagePrompt(trimmed, cfg.count);
            return (cfg.resolution === "2K" || cfg.resolution === "4K") &&
                !hasResolutionInPrompt(withCount, cfg.resolution)
                ? `${withCount}（${cfg.resolution}画质）`
                : withCount;
        }
        const wishes = [
            cfg.size && !hasResolutionInPrompt(trimmed, cfg.size) ? `${cfg.size}画质` : "",
            cfg.background === "transparent"
                ? "透明背景"
                : cfg.background === "auto"
                    ? "保留背景"
                    : "",
            labelOf(model.videoModes, cfg.videoMode),
        ].filter(Boolean);
        return wishes.length ? `${trimmed}（${wishes.join("，")}）` : trimmed;
    }

    if (siteId === "grok") {
        return formatChatImagePrompt(trimmed, {}, "生成图片：");
    }

    if (siteId === "gemini" || siteId === "chatgpt") {
        const base = formatWebRunBasePrompt(siteId, trimmed, model);
        const resLabel = labelOf(model.resolutions, cfg.resolution);
        const qualLabel = labelOf(model.qualities, cfg.quality);
        const parts = [
            cfg.ratio && /^\d+:\d+$/.test(cfg.ratio) && !hasRatioInPrompt(base, cfg.ratio)
                ? `画面比例 ${cfg.ratio}`
                : "",
            resLabel && !hasResolutionInPrompt(base, resLabel) ? `分辨率 ${resLabel}` : "",
            qualLabel && !hasQualityInPrompt(base, qualLabel) ? `画质 ${qualLabel}` : "",
        ].filter(Boolean);
        return parts.length ? `${base}（${parts.join("，")}）` : base;
    }

    return trimmed;
}

export function applyCallOrdinal(prompt: string, ordinal: number, total: number): string {
    return total > 1 ? `${prompt}（第 ${ordinal} 次）` : prompt;
}

export function webRunModeOf(
    siteId: WebSiteId,
    modelId: string,
    mode: "image" | "video" | "text",
    requestedCount: number,
): { kind: "batch" | "serial" | "dynamic"; calls: number; requestedCount: number } {
    const site = getWebSiteMeta(siteId);
    const model = findWebChannelModel(site, modelId);
    const raw = Math.floor(requestedCount || (model?.defaultCount ?? 1));
    const validCounts = model?.counts;
    const normalized = validCounts?.length
        ? validCounts.includes(raw)
            ? raw
            : (model?.defaultCount ?? validCounts[0] ?? 1)
        : Number.isFinite(raw) && raw > 1
            ? raw
            : 1;

    if (siteId === "flow") {
        const calls = Math.max(1, normalized);
        return { kind: "batch", calls, requestedCount: calls };
    }
    if (mode === "video") {
        const calls = siteId === "doubao" ? Math.max(1, normalized) : 1;
        return { kind: "serial", calls, requestedCount: 1 };
    }
    if (siteId === "yuanbao") {
        return {
            kind: "dynamic",
            calls: 1,
            requestedCount: 4,
        };
    }
    if (siteId === "gemini" || siteId === "chatgpt" || siteId === "doubao") {
        return { kind: "serial", calls: Math.max(1, normalized), requestedCount: 1 };
    }
    if (siteId === "grok") {
        return {
            kind: "dynamic",
            calls: 1,
            requestedCount: Math.max(1, normalized),
        };
    }
    return { kind: "serial", calls: 1, requestedCount: 1 };
}
