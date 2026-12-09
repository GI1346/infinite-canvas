import type {
    AccountTier,
    ChannelGenerationSpec,
    ChannelModelDefinition,
    ChannelModelOverrideFile,
    ChannelNodeKind,
    ChannelSiteId,
    DetectedDropdownDiff,
    ImageDownloadMode,
    TierEligibilityResult,
} from "@/types/channel-canvas";

export interface ChannelSiteInfo {
    id: ChannelSiteId;
    label: string;
    url: string;
    tiers: AccountTier[];
    tierLabels: Record<string, string>;
}

export const CHANNEL_SITES: Record<ChannelSiteId, ChannelSiteInfo> = {
    gemini: {
        id: "gemini",
        label: "Gemini",
        url: "https://gemini.google.com",
        tiers: ["free", "ai_plus", "ai_pro", "ai_ultra"],
        tierLabels: { free: "免费", ai_plus: "AI Plus", ai_pro: "AI Pro", ai_ultra: "AI Ultra" },
    },
    flow: {
        id: "flow",
        label: "Google Flow",
        url: "https://flow.google.com",
        tiers: ["free", "ai_plus", "ai_pro", "ai_ultra_5x", "ai_ultra_20x"],
        tierLabels: {
            free: "免费",
            ai_plus: "AI Plus",
            ai_pro: "AI Pro",
            ai_ultra_5x: "AI Ultra 5x",
            ai_ultra_20x: "AI Ultra 20x",
        },
    },
    doubao: {
        id: "doubao",
        label: "豆包",
        url: "https://www.doubao.com",
        tiers: ["free", "pro_standard", "pro_plus", "pro_max"],
        tierLabels: {
            free: "免费",
            pro_standard: "专业版（68元）",
            pro_plus: "专业版 Plus（200元）",
            pro_max: "专业版 Max（500元）",
        },
    },
    libtv: {
        id: "libtv",
        label: "LibTV",
        url: "https://www.liblib.tv/LibTV",
        tiers: ["free", "vip", "svip"],
        tierLabels: { free: "免费", vip: "VIP", svip: "年卡 / SVIP" },
    },
};

export const CHANNEL_SITE_IDS: readonly ChannelSiteId[] = ["gemini", "flow", "doubao", "libtv"] as const;

const GEMINI_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2"];
const DOUBAO_RATIOS = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2"];
const LIBTV_IMAGE_RATIOS = ["Auto", "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"];
const LIBTV_HAPPYWAN_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];
const LIBTV_SEEDANCE_RATIOS = ["adaptive", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];

export const DOWNLOAD_MODE_LABELS: Record<ImageDownloadMode, string> = {
    native_1k: "原生 1K",
    native_2k: "原生 2K",
    native_4k: "原生 4K",
    native_8k: "原生 8K",
    upscale_2k: "重塑 2K",
    upscale_4k: "放大 4K",
    upscale_8k: "放大 8K",
};

export function formatDownloadModeBadge(mode?: ImageDownloadMode): string {
    return mode ? DOWNLOAD_MODE_LABELS[mode] ?? mode : "";
}

const RESOLUTION_TO_DOWNLOAD_NATIVE: Record<string, ImageDownloadMode> = {
    "1K": "native_1k",
    "2K": "native_2k",
    "4K": "native_4k",
    "8K": "native_8k",
};

const RESOLUTION_TO_DOWNLOAD_UPSCALE: Record<string, ImageDownloadMode> = {
    "1K": "native_1k",
    "2K": "upscale_2k",
    "4K": "upscale_4k",
    "8K": "upscale_8k",
};

const DOWNLOAD_MODE_TO_RESOLUTION: Record<ImageDownloadMode, string> = {
    native_1k: "1K",
    native_2k: "2K",
    native_4k: "4K",
    native_8k: "8K",
    upscale_2k: "2K",
    upscale_4k: "4K",
    upscale_8k: "8K",
};

/**
 * 四站点内置基线模型矩阵（严格限定 gemini / flow / doubao / libtv）。
 */
export const CHANNEL_MODEL_BASELINE: readonly ChannelModelDefinition[] = [
    // ======================== Gemini ========================
    {
        site: "gemini",
        kind: "text",
        modelId: "gemini-4-hydrogen",
        label: "Gemini 4 Hydrogen",
        isDefault: true,
        minTier: "free",
        tierNote: "免费 / AI Plus 可用（32K/128K 上下文）",
    },
    {
        site: "gemini",
        kind: "text",
        modelId: "gemini-4-neon",
        label: "Gemini 4 Neon",
        minTier: "ai_pro",
        tierNote: "AI Pro 及以上解锁（1M 上下文）",
    },
    {
        site: "gemini",
        kind: "text",
        modelId: "gemini-4-carbon",
        label: "Gemini 4 Carbon",
        minTier: "ai_ultra",
        tierNote: "AI Ultra 专属（1M 上下文）",
    },
    {
        site: "gemini",
        kind: "image",
        modelId: "nano-banana-3",
        label: "Nano Banana 3",
        isDefault: true,
        resolutions: ["1K", "2K"],
        defaultResolution: "2K",
        downloadModes: ["native_1k", "native_2k"],
        defaultDownloadMode: "native_2k",
        aspectRatios: GEMINI_RATIOS,
        defaultAspectRatio: "1:1",
        maxRefImages: 4,
        maxRefImagesByTier: { free: 4, ai_plus: 4, ai_pro: 10, ai_ultra: 10 },
        supportsTransparentPng: true,
        minTier: "free",
        tierNote: "默认原生 2K 下载，支持 3–6 图层与透明 PNG；免费每日限额，Pro/Ultra 高额度",
    },
    {
        site: "gemini",
        kind: "image",
        modelId: "nano-banana-2.1",
        label: "Nano Banana 2.1",
        resolutions: ["1K", "2K"],
        defaultResolution: "2K",
        downloadModes: ["native_1k", "native_2k"],
        defaultDownloadMode: "native_2k",
        aspectRatios: GEMINI_RATIOS,
        defaultAspectRatio: "1:1",
        maxRefImages: 14,
        minTier: "free",
        tierNote: "最多支持 14 张参考图；免费每日限额",
    },
    {
        site: "gemini",
        kind: "gif",
        modelId: "gemini-omni-gif",
        label: "Gemini Omni GIF",
        isDefault: true,
        durationsSec: [3],
        defaultDurationSec: 3,
        aspectRatios: GEMINI_RATIOS,
        defaultAspectRatio: "1:1",
        maxRefImages: 4,
        minTier: "free",
        tierNote: "约 3s 循环 GIF，支持参考图转 GIF",
    },
    {
        site: "gemini",
        kind: "video",
        modelId: "gemini-omni-1.2-flash",
        label: "Gemini Omni 1.2 Flash",
        isDefault: true,
        resolutions: ["720p", "1080p"],
        defaultResolution: "720p",
        aspectRatios: ["16:9", "9:16"],
        defaultAspectRatio: "16:9",
        durationRange: { min: 3, max: 15, step: 1 },
        defaultDurationSec: 5,
        maxRefImages: 5,
        supportsAudio: true,
        defaultWithAudio: true,
        minTier: "ai_plus",
        tierNote: "AI Plus 及以上解锁；15s 需 AI Ultra，支持原生音频与最多 5 图 + 1 视频",
        featureTierRules: [
            {
                whenDurationGt: 10,
                requiredTier: "ai_ultra",
                reason: "Gemini Omni 超过 10s（最高 15s）需 AI Ultra 套餐",
                downgrade: { durationSec: 10 },
            },
        ],
    },
    {
        site: "gemini",
        kind: "audio",
        modelId: "lyria-3.5",
        label: "Lyria 3.5",
        isDefault: true,
        resolutions: ["48kHz"],
        defaultResolution: "48kHz",
        minTier: "ai_plus",
        tierNote: "48kHz 音乐生成，付费订阅解锁完整额度",
    },
    {
        site: "gemini",
        kind: "audio",
        modelId: "lyria-3-clip",
        label: "Lyria 3 Clip",
        resolutions: ["48kHz"],
        defaultResolution: "48kHz",
        minTier: "ai_plus",
        tierNote: "48kHz 音频片段，付费订阅解锁完整额度",
    },

    // ======================== Google Flow ========================
    {
        site: "flow",
        kind: "text",
        modelId: "flow-agent",
        label: "Flow Agent",
        isDefault: true,
        minTier: "free",
        tierNote: "文本 / 分镜规划，纯对话不扣点数（每日送 50 点）",
    },
    {
        site: "flow",
        kind: "image",
        modelId: "flow-nano-banana-3",
        label: "Nano Banana 3",
        isDefault: true,
        resolutions: ["1K", "2K", "4K", "8K"],
        defaultResolution: "2K",
        downloadModes: ["native_1k", "native_2k", "upscale_4k", "upscale_8k"],
        defaultDownloadMode: "native_2k",
        aspectRatios: GEMINI_RATIOS,
        defaultAspectRatio: "1:1",
        batchCounts: [1, 2, 3, 4, 5],
        defaultBatchCount: 1,
        maxRefImages: 14,
        supportsTransparentPng: true,
        minTier: "free",
        tierNote: "原生 1K/2K + 放大 4K/8K，支持图层、透明 PNG、SVG 与批量 5 图",
    },
    {
        site: "flow",
        kind: "image",
        modelId: "flow-nano-banana-2.1",
        label: "Nano Banana 2.1",
        resolutions: ["1K", "2K", "4K"],
        defaultResolution: "2K",
        downloadModes: ["native_1k", "upscale_2k", "upscale_4k"],
        defaultDownloadMode: "upscale_2k",
        aspectRatios: GEMINI_RATIOS,
        defaultAspectRatio: "1:1",
        batchCounts: [1, 2, 3, 4],
        defaultBatchCount: 1,
        maxRefImages: 14,
        minTier: "free",
        tierNote: "基础 1K + 重塑 2K / 放大 4K 下载",
    },
    {
        site: "flow",
        kind: "image",
        modelId: "flow-nano-banana-2",
        label: "Nano Banana 2",
        resolutions: ["1K", "2K", "4K"],
        defaultResolution: "2K",
        downloadModes: ["native_1k", "upscale_2k", "upscale_4k"],
        defaultDownloadMode: "upscale_2k",
        aspectRatios: GEMINI_RATIOS,
        defaultAspectRatio: "1:1",
        batchCounts: [1, 2, 3, 4],
        defaultBatchCount: 1,
        maxRefImages: 10,
        minTier: "free",
        tierNote: "基础 1K + 重塑 2K / 放大 4K 下载",
    },
    {
        site: "flow",
        kind: "video",
        modelId: "flow-omni-1.2-flash",
        label: "Flow Omni 1.2 Flash",
        isDefault: true,
        resolutions: ["360p", "720p", "1080p", "4K"],
        defaultResolution: "720p",
        aspectRatios: ["16:9", "9:16"],
        defaultAspectRatio: "16:9",
        durationRange: { min: 3, max: 15, step: 1 },
        defaultDurationSec: 5,
        batchCounts: [1, 2, 3, 4],
        defaultBatchCount: 1,
        supportsAudio: true,
        defaultWithAudio: true,
        minTier: "free",
        tierNote: "免费限 ≤10s 与 ≤720p；11–15s / 1080p 需 AI Plus+；4K 仅限 AI Ultra 5x+",
        featureTierRules: [
            {
                whenResolutionIn: ["4K"],
                requiredTier: "ai_ultra_5x",
                reason: "Flow Omni 4K 放大仅限 AI Ultra 5x 及以上套餐",
                downgrade: { resolution: "1080p" },
            },
            {
                whenResolutionIn: ["1080p"],
                requiredTier: "ai_plus",
                reason: "Flow Omni 1080p 需 AI Plus 及以上套餐",
                downgrade: { resolution: "720p" },
            },
            {
                whenDurationGt: 10,
                requiredTier: "ai_plus",
                reason: "Flow Omni 11–15s 需 AI Plus 及以上套餐",
                downgrade: { durationSec: 10 },
            },
        ],
    },
    {
        site: "flow",
        kind: "video",
        modelId: "flow-veo-3.1-lite",
        label: "Veo 3.1 Lite",
        resolutions: ["720p"],
        defaultResolution: "720p",
        aspectRatios: ["16:9", "9:16"],
        defaultAspectRatio: "16:9",
        durationsSec: [4, 6, 8],
        defaultDurationSec: 6,
        batchCounts: [1, 2, 3, 4],
        defaultBatchCount: 1,
        minTier: "free",
        tierNote: "720p 轻量视频（4s / 6s / 8s）",
    },

    // ======================== 豆包 ========================
    {
        site: "doubao",
        kind: "text",
        modelId: "doubao-2.1-pro",
        label: "豆包 2.1 Pro",
        isDefault: true,
        minTier: "pro_standard",
        tierNote: "256K 上下文；办公任务模式需豆包专业版（68/200/500 元/月）",
    },
    {
        site: "doubao",
        kind: "text",
        modelId: "doubao-2.1-turbo",
        label: "豆包 2.1 Turbo",
        minTier: "free",
        tierNote: "256K 上下文，基础免费",
    },
    {
        site: "doubao",
        kind: "text",
        modelId: "doubao-2.0-mini",
        label: "豆包 2.0 Mini",
        minTier: "free",
        tierNote: "256K 上下文，支持 4 档思考长度，基础免费",
    },
    {
        site: "doubao",
        kind: "image",
        modelId: "seedream-5.5",
        label: "Seedream 5.5",
        isDefault: true,
        resolutions: ["1K", "2K", "4K"],
        defaultResolution: "2K",
        downloadModes: ["native_1k", "native_2k", "native_4k"],
        defaultDownloadMode: "native_2k",
        aspectRatios: DOUBAO_RATIOS,
        defaultAspectRatio: "1:1",
        maxRefImages: 10,
        minTier: "free",
        tierNote: "原生 1K/2K/4K 多轮编辑；1K/2K 免费有日额，4K 需专业版会员",
        featureTierRules: [
            {
                whenResolutionIn: ["4K"],
                whenDownloadModeIn: ["native_4k"],
                requiredTier: "pro_standard",
                reason: "Seedream 5.5 原生 4K 需豆包专业版会员",
                downgrade: { resolution: "2K", downloadMode: "native_2k" },
            },
        ],
    },
    {
        site: "doubao",
        kind: "image",
        modelId: "seedream-5.0-pro",
        label: "Seedream 5.0 Pro",
        resolutions: ["1K", "2K"],
        defaultResolution: "2K",
        downloadModes: ["native_1k", "native_2k"],
        defaultDownloadMode: "native_2k",
        aspectRatios: DOUBAO_RATIOS,
        defaultAspectRatio: "1:1",
        maxRefImages: 10,
        minTier: "free",
        tierNote: "1K/2K 免费有日额",
    },
    {
        site: "doubao",
        kind: "image",
        modelId: "seedream-5.0-lite",
        label: "Seedream 5.0 Lite",
        resolutions: ["1K", "2K"],
        defaultResolution: "2K",
        downloadModes: ["native_1k", "native_2k"],
        defaultDownloadMode: "native_2k",
        aspectRatios: DOUBAO_RATIOS,
        defaultAspectRatio: "1:1",
        maxRefImages: 10,
        minTier: "free",
        tierNote: "1K/2K 轻量生图，免费有日额",
    },
    {
        site: "doubao",
        kind: "video",
        modelId: "seedance-2.5",
        label: "Seedance 2.5",
        isDefault: true,
        resolutions: ["720p", "1080p", "4K"],
        defaultResolution: "1080p",
        pixelSizeByResolution: { "4K": "3840x2160", "1080p": "1920x1080", "720p": "1280x720" },
        aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"],
        defaultAspectRatio: "16:9",
        durationRange: { min: 4, max: 30, step: 1 },
        defaultDurationSec: 5,
        maxRefImages: 50,
        supportsAudio: true,
        defaultWithAudio: true,
        minTier: "free",
        tierNote: "原生 4K（3840x2160）、最长 30s、50 参考；长时长（>10s）与原生 4K 需专业版会员",
        featureTierRules: [
            {
                whenResolutionIn: ["4K"],
                requiredTier: "pro_standard",
                reason: "Seedance 2.5 原生 4K（3840x2160）需豆包专业版会员",
                downgrade: { resolution: "1080p", pixelSize: "1920x1080" },
            },
            {
                whenDurationGt: 10,
                requiredTier: "pro_standard",
                reason: "Seedance 2.5 超过 10s（最长 30s）需豆包专业版会员或高阶额度",
                downgrade: { durationSec: 10 },
            },
        ],
    },
    {
        site: "doubao",
        kind: "video",
        modelId: "seedance-2.0",
        label: "Seedance 2.0",
        resolutions: ["720p", "1080p"],
        defaultResolution: "1080p",
        pixelSizeByResolution: { "1080p": "1920x1080", "720p": "1280x720" },
        aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"],
        defaultAspectRatio: "16:9",
        durationRange: { min: 4, max: 15, step: 1 },
        defaultDurationSec: 5,
        maxRefImages: 12,
        supportsAudio: true,
        defaultWithAudio: true,
        minTier: "free",
        tierNote: "1080p / 720p，最长 15s，最多 12 参考",
    },
    {
        site: "doubao",
        kind: "audio",
        modelId: "doubao-tts-2.0",
        label: "语音合成 2.0 / 声音复刻 2.0",
        isDefault: true,
        minTier: "free",
        tierNote: "流式高清人声（4K 字符/段）；基础免费，声音复刻与高频需额度",
    },

    // ======================== LibTV ========================
    {
        site: "libtv",
        kind: "text",
        modelId: "libtv-agent",
        label: "LibTV Agent",
        isDefault: true,
        minTier: "free",
        tierNote: "对话创作 / 分镜 Agent（三视图 / 九宫格 / 25 宫格），基础免费，高频扣算力点",
    },
    {
        site: "libtv",
        kind: "image",
        modelId: "general-image-3",
        label: "通用图像 3",
        isDefault: true,
        resolutions: ["1K", "2K", "4K"],
        defaultResolution: "2K",
        downloadModes: ["native_1k", "native_2k", "native_4k"],
        defaultDownloadMode: "native_2k",
        aspectRatios: LIBTV_IMAGE_RATIOS,
        defaultAspectRatio: "16:9",
        batchCounts: [1, 2, 3, 4],
        defaultBatchCount: 1,
        minTier: "free",
        tierNote: "按算力点扣费；VIP/年卡享加赠、加速与无水印",
    },
    {
        site: "libtv",
        kind: "image",
        modelId: "seedream-5.5",
        label: "Seedream 5.5",
        resolutions: ["1K", "2K", "4K"],
        defaultResolution: "2K",
        downloadModes: ["native_1k", "native_2k", "native_4k"],
        defaultDownloadMode: "native_2k",
        aspectRatios: LIBTV_IMAGE_RATIOS,
        defaultAspectRatio: "16:9",
        batchCounts: [1, 2, 3, 4],
        defaultBatchCount: 1,
        supportsTransparentPng: true,
        minTier: "free",
        tierNote: "支持文生透明背景；按算力点扣费",
    },
    {
        site: "libtv",
        kind: "image",
        modelId: "lib-image-2.6-pro",
        label: "Lib Image 2.6 Pro",
        resolutions: ["1K", "2K", "4K"],
        defaultResolution: "2K",
        downloadModes: ["native_1k", "native_2k", "native_4k"],
        defaultDownloadMode: "native_2k",
        aspectRatios: LIBTV_IMAGE_RATIOS,
        defaultAspectRatio: "16:9",
        batchCounts: [1, 2, 3, 4],
        defaultBatchCount: 1,
        minTier: "free",
        tierNote: "按算力点扣费",
    },
    {
        site: "libtv",
        kind: "image",
        modelId: "kling-image-4.0",
        label: "Kling Image 4.0",
        resolutions: ["1K", "2K", "4K", "8K"],
        defaultResolution: "2K",
        downloadModes: ["native_1k", "native_2k", "native_4k", "native_8k"],
        defaultDownloadMode: "native_2k",
        aspectRatios: LIBTV_IMAGE_RATIOS,
        defaultAspectRatio: "16:9",
        batchCounts: [1, 2, 3, 4],
        defaultBatchCount: 1,
        minTier: "free",
        tierNote: "底层最高支持 8K；按算力点扣费",
    },
    {
        site: "libtv",
        kind: "image",
        modelId: "lib-image-2.5-pro",
        label: "Lib Image 2.5 Pro",
        resolutions: ["1K", "2K", "4K"],
        defaultResolution: "2K",
        downloadModes: ["native_1k", "native_2k", "native_4k"],
        defaultDownloadMode: "native_2k",
        aspectRatios: LIBTV_IMAGE_RATIOS,
        defaultAspectRatio: "16:9",
        batchCounts: [1, 2, 3, 4],
        defaultBatchCount: 1,
        minTier: "free",
        tierNote: "按算力点扣费",
    },
    {
        site: "libtv",
        kind: "image",
        modelId: "lib-image",
        label: "Lib Image",
        resolutions: ["1K", "2K", "4K"],
        defaultResolution: "2K",
        downloadModes: ["native_1k", "native_2k", "native_4k"],
        defaultDownloadMode: "native_2k",
        aspectRatios: LIBTV_IMAGE_RATIOS,
        defaultAspectRatio: "16:9",
        batchCounts: [1, 2, 3, 4],
        defaultBatchCount: 1,
        minTier: "free",
        tierNote: "按算力点扣费",
    },
    {
        site: "libtv",
        kind: "image",
        modelId: "general-image-pro",
        label: "通用图像 Pro",
        resolutions: ["1K", "2K", "4K"],
        defaultResolution: "2K",
        downloadModes: ["native_1k", "native_2k", "native_4k"],
        defaultDownloadMode: "native_2k",
        aspectRatios: LIBTV_IMAGE_RATIOS,
        defaultAspectRatio: "16:9",
        batchCounts: [1, 2, 3, 4],
        defaultBatchCount: 1,
        minTier: "free",
        tierNote: "按算力点扣费",
    },
    {
        site: "libtv",
        kind: "video",
        modelId: "happywan",
        label: "HappyWan",
        isDefault: true,
        resolutions: ["480p", "720p", "1080p"],
        defaultResolution: "720p",
        aspectRatios: LIBTV_HAPPYWAN_RATIOS,
        defaultAspectRatio: "16:9",
        durationRange: { min: 2, max: 45, step: 1 },
        defaultDurationSec: -1,
        supportsSmartDuration: true,
        maxRefImages: 70,
        supportsAudio: true,
        defaultWithAudio: true,
        minTier: "free",
        tierNote: "24fps 音画同出，2–45s（支持 -1 智能时长）、70 参考；按秒/算力点计费",
    },
    {
        site: "libtv",
        kind: "video",
        modelId: "seedance-2.5-flash",
        label: "Seedance 2.5 Flash",
        resolutions: ["480p", "720p"],
        defaultResolution: "720p",
        aspectRatios: LIBTV_SEEDANCE_RATIOS,
        defaultAspectRatio: "adaptive",
        durationRange: { min: 4, max: 30, step: 1 },
        defaultDurationSec: -1,
        supportsSmartDuration: true,
        maxRefImages: 20,
        supportsAudio: true,
        defaultWithAudio: true,
        minTier: "free",
        tierNote: "4–30s（支持 -1 智能时长）、20 参考、7 比例含 adaptive；按秒/算力点计费",
    },
    {
        site: "libtv",
        kind: "video",
        modelId: "happyhorse-1.0",
        label: "HappyHorse 1.0",
        resolutions: ["480p", "720p", "1080p"],
        defaultResolution: "720p",
        aspectRatios: LIBTV_HAPPYWAN_RATIOS,
        defaultAspectRatio: "16:9",
        durationRange: { min: 3, max: 15, step: 1 },
        defaultDurationSec: 5,
        supportsAudio: true,
        defaultWithAudio: true,
        minTier: "free",
        tierNote: "按秒/算力点计费",
    },
    {
        site: "libtv",
        kind: "video",
        modelId: "kling-3.0",
        label: "Kling 3.0",
        resolutions: ["720p", "1080p"],
        defaultResolution: "1080p",
        aspectRatios: ["16:9", "9:16", "1:1"],
        defaultAspectRatio: "16:9",
        durationsSec: [5, 10],
        defaultDurationSec: 5,
        minTier: "free",
        tierNote: "按秒/算力点计费",
    },
    {
        site: "libtv",
        kind: "video",
        modelId: "wan-2.6",
        label: "Wan 2.6",
        resolutions: ["480p", "720p", "1080p"],
        defaultResolution: "720p",
        aspectRatios: ["16:9", "9:16", "1:1"],
        defaultAspectRatio: "16:9",
        durationsSec: [5, 10],
        defaultDurationSec: 5,
        minTier: "free",
        tierNote: "按秒/算力点计费",
    },
    {
        site: "libtv",
        kind: "audio",
        modelId: "seedaudio-1.5",
        label: "SeedAudio 1.5",
        isDefault: true,
        minTier: "free",
        tierNote: "音频 / 音乐 / 配音，按算力点扣费",
    },
    {
        site: "libtv",
        kind: "audio",
        modelId: "mureka",
        label: "Mureka",
        minTier: "free",
        tierNote: "音乐 / 配音，按算力点扣费",
    },
];

function modelKey(site: ChannelSiteId, kind: Exclude<ChannelNodeKind, "group">, modelId: string): string {
    return `${site}::${kind}::${modelId}`;
}

function tierRank(site: ChannelSiteId, tier: AccountTier): number {
    const order = CHANNEL_SITES[site].tiers;
    const idx = order.indexOf(tier);
    return idx >= 0 ? idx : 0;
}

/**
 * 将内置基线表与本地热覆写文件（channel-models.override.json）按 site + kind + modelId 深度合并。
 * 本地覆写优先；支持新增模型、覆盖部分字段或通过 removed: true 隐藏旧模型。
 */
export function mergeModelCatalog(
    baseline: readonly ChannelModelDefinition[] = CHANNEL_MODEL_BASELINE,
    overrideFile?: ChannelModelOverrideFile | null,
): ChannelModelDefinition[] {
    const map = new Map<string, ChannelModelDefinition>();
    for (const item of baseline) {
        map.set(modelKey(item.site, item.kind, item.modelId), {
            ...item,
            ...(item.resolutions ? { resolutions: [...item.resolutions] } : {}),
            ...(item.downloadModes ? { downloadModes: [...item.downloadModes] } : {}),
            ...(item.aspectRatios ? { aspectRatios: [...item.aspectRatios] } : {}),
            ...(item.durationsSec ? { durationsSec: [...item.durationsSec] } : {}),
            ...(item.batchCounts ? { batchCounts: [...item.batchCounts] } : {}),
            ...(item.pixelSizeByResolution ? { pixelSizeByResolution: { ...item.pixelSizeByResolution } } : {}),
            ...(item.maxRefImagesByTier ? { maxRefImagesByTier: { ...item.maxRefImagesByTier } } : {}),
            ...(item.featureTierRules ? { featureTierRules: item.featureTierRules.map((r) => ({ ...r, downgrade: { ...r.downgrade } })) } : {}),
        });
    }

    if (!overrideFile || !Array.isArray(overrideFile.models)) {
        return [...map.values()];
    }

    for (const entry of overrideFile.models) {
        if (!entry || !CHANNEL_SITES[entry.site] || !entry.kind || !entry.modelId) continue;
        const key = modelKey(entry.site, entry.kind, entry.modelId);
        if (entry.removed) {
            map.delete(key);
            continue;
        }
        const existing = map.get(key);
        if (existing) {
            const { removed: _removed, ...patch } = entry;
            map.set(key, {
                ...existing,
                ...patch,
                pixelSizeByResolution:
                    existing.pixelSizeByResolution || patch.pixelSizeByResolution
                        ? { ...existing.pixelSizeByResolution, ...patch.pixelSizeByResolution }
                        : undefined,
                maxRefImagesByTier:
                    existing.maxRefImagesByTier || patch.maxRefImagesByTier
                        ? { ...existing.maxRefImagesByTier, ...patch.maxRefImagesByTier }
                        : undefined,
            });
        } else {
            const { removed: _removed, ...rest } = entry;
            map.set(key, {
                label: rest.label || rest.modelId,
                minTier: rest.minTier || "free",
                ...rest,
            });
        }
    }

    return [...map.values()];
}

export function listModelsForSiteAndKind(
    site: ChannelSiteId,
    kind: ChannelNodeKind,
    catalog: readonly ChannelModelDefinition[] = CHANNEL_MODEL_BASELINE,
): ChannelModelDefinition[] {
    if (kind === "group") return [];
    return catalog.filter((m) => m.site === site && m.kind === kind);
}

export function findChannelModel(
    site: ChannelSiteId,
    kind: ChannelNodeKind,
    modelId: string,
    catalog: readonly ChannelModelDefinition[] = CHANNEL_MODEL_BASELINE,
): ChannelModelDefinition | undefined {
    if (kind === "group") return undefined;
    return catalog.find((m) => m.site === site && m.kind === kind && m.modelId === modelId);
}

export function getDefaultModelForSiteAndKind(
    site: ChannelSiteId,
    kind: ChannelNodeKind,
    catalog: readonly ChannelModelDefinition[] = CHANNEL_MODEL_BASELINE,
): ChannelModelDefinition | undefined {
    const candidates = listModelsForSiteAndKind(site, kind, catalog);
    return candidates.find((m) => m.isDefault) || candidates[0];
}

export function getDefaultChannelSpec(
    site: ChannelSiteId,
    kind: ChannelNodeKind,
    tier?: AccountTier,
    catalog: readonly ChannelModelDefinition[] = CHANNEL_MODEL_BASELINE,
): ChannelGenerationSpec {
    if (kind === "group") {
        return { site, modelId: "" };
    }
    const model = getDefaultModelForSiteAndKind(site, kind, catalog);
    if (!model) {
        return { site, modelId: "" };
    }
    const base: ChannelGenerationSpec = {
        site,
        modelId: model.modelId,
        ...(model.defaultAspectRatio ? { aspectRatio: model.defaultAspectRatio } : {}),
        ...(model.defaultResolution ? { resolution: model.defaultResolution } : {}),
        ...(model.defaultDownloadMode ? { downloadMode: model.defaultDownloadMode } : {}),
        ...(model.defaultBatchCount ? { batchCount: model.defaultBatchCount } : {}),
        ...(model.defaultDurationSec !== undefined ? { durationSec: model.defaultDurationSec } : {}),
        ...(model.defaultWithAudio !== undefined ? { withAudio: model.defaultWithAudio } : {}),
        ...(model.supportsTransparentPng ? { transparentPng: false } : {}),
    };
    const normalized = normalizeChannelSpec(base, kind, catalog, tier);
    return normalized;
}

function snapNumber(value: number, allowed: number[]): number {
    let best = allowed[0];
    let bestDiff = Math.abs(value - best);
    for (let i = 1; i < allowed.length; i += 1) {
        const diff = Math.abs(value - allowed[i]);
        if (diff < bestDiff) {
            best = allowed[i];
            bestDiff = diff;
        }
    }
    return best;
}

function snapResolution(value: string | undefined, allowed: string[], fallback?: string): string | undefined {
    if (!allowed.length) return undefined;
    if (value) {
        const exact = allowed.find((r) => r.toLowerCase() === value.toLowerCase());
        if (exact) return exact;
        const parseScore = (raw: string): number | null => {
            const k = /^(\d+(?:\.\d+)?)k$/i.exec(raw.trim());
            if (k) return Number(k[1]) * 1000;
            const p = /^(\d+)p$/i.exec(raw.trim());
            if (p) return Number(p[1]);
            return null;
        };
        const targetScore = parseScore(value);
        if (targetScore !== null) {
            const scored = allowed
                .map((r) => ({ r, s: parseScore(r) }))
                .filter((x): x is { r: string; s: number } => x.s !== null);
            if (scored.length) {
                scored.sort((a, b) => Math.abs(a.s - targetScore) - Math.abs(b.s - targetScore));
                return scored[0].r;
            }
        }
    }
    return fallback && allowed.includes(fallback) ? fallback : allowed[0];
}

/**
 * 确定性参数收敛：切换站点或模型时，将非法分辨率/下载方式/比例/时长/张数/参考上限收敛至合法值，
 * 并确保 Flow / Gemini 明确区分「原生 2K」与「重塑 2K」。
 */
export function normalizeChannelSpec(
    spec: ChannelGenerationSpec,
    kind: ChannelNodeKind,
    catalog: readonly ChannelModelDefinition[] = CHANNEL_MODEL_BASELINE,
    tier?: AccountTier,
): ChannelGenerationSpec {
    if (kind === "group") {
        return { site: spec.site, ...(spec.profileId ? { profileId: spec.profileId } : {}), modelId: "" };
    }
    const site: ChannelSiteId = CHANNEL_SITES[spec.site] ? spec.site : "gemini";
    const model =
        findChannelModel(site, kind, spec.modelId, catalog) ||
        getDefaultModelForSiteAndKind(site, kind, catalog);
    if (!model) {
        return { ...spec, site };
    }

    const next: ChannelGenerationSpec = {
        site,
        ...(spec.profileId ? { profileId: spec.profileId } : {}),
        modelId: model.modelId,
    };

    // Aspect ratio
    if (model.aspectRatios?.length) {
        const match = spec.aspectRatio
            ? model.aspectRatios.find((r) => r.toLowerCase() === spec.aspectRatio!.toLowerCase())
            : undefined;
        next.aspectRatio = match ?? model.defaultAspectRatio ?? model.aspectRatios[0];
    }

    // Resolution & downloadMode alignment
    if (model.resolutions?.length) {
        const resFromDownloadMode =
            !spec.resolution && spec.downloadMode ? DOWNLOAD_MODE_TO_RESOLUTION[spec.downloadMode] : undefined;
        next.resolution = snapResolution(spec.resolution ?? resFromDownloadMode, model.resolutions, model.defaultResolution);
    }

    if (model.downloadModes?.length) {
        let chosenMode: ImageDownloadMode | undefined;
        if (spec.downloadMode && model.downloadModes.includes(spec.downloadMode)) {
            const modeRes = DOWNLOAD_MODE_TO_RESOLUTION[spec.downloadMode];
            if (!next.resolution || modeRes.toLowerCase() === next.resolution.toLowerCase()) {
                chosenMode = spec.downloadMode;
            }
        }
        if (!chosenMode && next.resolution) {
            const upperRes = next.resolution.toUpperCase();
            const nativeCandidate = RESOLUTION_TO_DOWNLOAD_NATIVE[upperRes];
            const upscaleCandidate = RESOLUTION_TO_DOWNLOAD_UPSCALE[upperRes];
            if (nativeCandidate && model.downloadModes.includes(nativeCandidate)) {
                chosenMode = nativeCandidate;
            } else if (upscaleCandidate && model.downloadModes.includes(upscaleCandidate)) {
                chosenMode = upscaleCandidate;
            }
        }
        next.downloadMode = chosenMode ?? model.defaultDownloadMode ?? model.downloadModes[0];
        if (next.downloadMode && model.resolutions?.length) {
            const alignedRes = DOWNLOAD_MODE_TO_RESOLUTION[next.downloadMode];
            if (model.resolutions.includes(alignedRes)) {
                next.resolution = alignedRes;
            }
        }
    }

    // Pixel size
    if (next.resolution && model.pixelSizeByResolution?.[next.resolution]) {
        next.pixelSize = model.pixelSizeByResolution[next.resolution];
    } else if (spec.pixelSize && !model.pixelSizeByResolution) {
        next.pixelSize = spec.pixelSize;
    }

    // Batch count
    if (model.batchCounts?.length) {
        const rawCount = typeof spec.batchCount === "number" && Number.isFinite(spec.batchCount)
            ? Math.round(spec.batchCount)
            : model.defaultBatchCount ?? model.batchCounts[0];
        next.batchCount = snapNumber(rawCount, model.batchCounts);
    }

    // Duration (including -1 smart duration)
    if (model.durationsSec?.length || model.durationRange) {
        const rawDur = spec.durationSec;
        if (rawDur === -1 && model.supportsSmartDuration) {
            next.durationSec = -1;
        } else if (typeof rawDur === "number" && Number.isFinite(rawDur) && rawDur > 0) {
            if (model.durationsSec?.length) {
                next.durationSec = snapNumber(rawDur, model.durationsSec);
            } else if (model.durationRange) {
                const { min, max, step = 1 } = model.durationRange;
                const clamped = Math.min(max, Math.max(min, rawDur));
                next.durationSec = min + Math.round((clamped - min) / step) * step;
            }
        } else {
            next.durationSec =
                model.defaultDurationSec ??
                (model.supportsSmartDuration ? -1 : model.durationsSec?.[0] ?? model.durationRange?.min);
        }
    }

    // Audio toggle
    if (model.supportsAudio) {
        next.withAudio = typeof spec.withAudio === "boolean" ? spec.withAudio : model.defaultWithAudio ?? true;
    }

    // Transparent PNG
    if (model.supportsTransparentPng) {
        next.transparentPng = Boolean(spec.transparentPng);
    }

    // Max reference images (tier-aware when tier is provided)
    const maxRefs = (tier && model.maxRefImagesByTier?.[tier]) ?? model.maxRefImages;
    if (typeof maxRefs === "number") {
        next.maxRefImages = maxRefs;
    }

    return next;
}

/**
 * 会员 / 套餐软门槛检查：绝不硬锁死下拉框，仅给出所需档位原因与一键降级建议。
 */
export function evaluateTierEligibility(
    spec: ChannelGenerationSpec,
    kind: ChannelNodeKind,
    tier: AccountTier,
    catalog: readonly ChannelModelDefinition[] = CHANNEL_MODEL_BASELINE,
): TierEligibilityResult {
    if (kind === "group") return { eligible: true };
    const model = findChannelModel(spec.site, kind, spec.modelId, catalog);
    if (!model) return { eligible: true };

    const currentRank = tierRank(spec.site, tier);
    const minRank = tierRank(spec.site, model.minTier);

    if (currentRank < minRank) {
        const fallbackModel = listModelsForSiteAndKind(spec.site, kind, catalog).find(
            (m) => tierRank(spec.site, m.minTier) <= currentRank,
        );
        const tierLabel = CHANNEL_SITES[spec.site].tierLabels[model.minTier] ?? model.minTier;
        return {
            eligible: false,
            requiredTier: model.minTier,
            reason: model.tierNote || `${model.label} 需 ${tierLabel} 及以上套餐`,
            ...(fallbackModel ? { suggestedDowngrade: { modelId: fallbackModel.modelId } } : {}),
        };
    }

    if (model.featureTierRules?.length) {
        const combinedDowngrade: Partial<ChannelGenerationSpec> = {};
        let highestRequired: AccountTier | undefined;
        let highestRank = -1;
        const reasons: string[] = [];

        for (const rule of model.featureTierRules) {
            const ruleRank = tierRank(spec.site, rule.requiredTier);
            if (currentRank >= ruleRank) continue;

            const matchesRes = Boolean(
                rule.whenResolutionIn?.length &&
                    spec.resolution &&
                    rule.whenResolutionIn.some((r) => r.toLowerCase() === spec.resolution!.toLowerCase()),
            );
            const matchesDownload = Boolean(
                rule.whenDownloadModeIn?.length &&
                    spec.downloadMode &&
                    rule.whenDownloadModeIn.includes(spec.downloadMode),
            );
            const matchesDuration = Boolean(
                typeof rule.whenDurationGt === "number" &&
                    typeof spec.durationSec === "number" &&
                    spec.durationSec > rule.whenDurationGt,
            );

            if (matchesRes || matchesDownload || matchesDuration) {
                reasons.push(rule.reason);
                Object.assign(combinedDowngrade, rule.downgrade);
                if (ruleRank > highestRank) {
                    highestRank = ruleRank;
                    highestRequired = rule.requiredTier;
                }
            }
        }

        if (reasons.length > 0 && highestRequired) {
            return {
                eligible: false,
                requiredTier: highestRequired,
                reason: reasons.join("；"),
                suggestedDowngrade: combinedDowngrade,
            };
        }
    }

    return { eligible: true };
}

/**
 * 对比被动 MutationObserver 从网页下拉框读取到的选项文本与当前本地目录的差异，
 * 用于在右侧 Dock 弹出非阻塞「检测到新模型/新参数，点击同步」提醒。
 */
export function diffDetectedDropdownOptions(
    site: ChannelSiteId,
    kind: Exclude<ChannelNodeKind, "group">,
    detectedLabels: readonly string[],
    catalog: readonly ChannelModelDefinition[] = CHANNEL_MODEL_BASELINE,
): DetectedDropdownDiff {
    const models = listModelsForSiteAndKind(site, kind, catalog);
    const knownModelTokens = new Set<string>();
    const knownResolutions = new Set<string>();
    const knownRatios = new Set<string>();
    const knownDurations = new Set<number>();

    const norm = (v: string) => v.trim().toLowerCase().replace(/[\s_-]+/g, "");
    for (const m of models) {
        knownModelTokens.add(norm(m.modelId));
        knownModelTokens.add(norm(m.label));
        m.resolutions?.forEach((r) => knownResolutions.add(r.toLowerCase()));
        m.aspectRatios?.forEach((r) => knownRatios.add(r.toLowerCase()));
        m.durationsSec?.forEach((d) => knownDurations.add(d));
        if (m.durationRange) {
            for (let d = m.durationRange.min; d <= m.durationRange.max; d += m.durationRange.step ?? 1) {
                knownDurations.add(d);
            }
        }
    }

    const addedModels: string[] = [];
    const addedResolutions: string[] = [];
    const addedRatios: string[] = [];
    const addedDurationsSec: number[] = [];

    for (const raw of detectedLabels) {
        const label = String(raw || "").trim();
        if (!label) continue;

        if (/^(?:\d+(?:\.\d+)?k|\d{3,4}p)$/i.test(label)) {
            if (!knownResolutions.has(label.toLowerCase()) && !addedResolutions.includes(label)) {
                addedResolutions.push(label);
            }
            continue;
        }
        if (/^(?:\d+:\d+|auto|adaptive)$/i.test(label)) {
            if (!knownRatios.has(label.toLowerCase()) && !addedRatios.includes(label)) {
                addedRatios.push(label);
            }
            continue;
        }
        const durMatch = /^(\d+)\s*(?:s|秒)$/i.exec(label);
        if (durMatch) {
            const sec = Number(durMatch[1]);
            if (Number.isFinite(sec) && !knownDurations.has(sec) && !addedDurationsSec.includes(sec)) {
                addedDurationsSec.push(sec);
            }
            continue;
        }

        const token = norm(label);
        if (token.length >= 2 && !knownModelTokens.has(token) && !addedModels.includes(label)) {
            addedModels.push(label);
        }
    }

    return {
        site,
        kind,
        hasChanges:
            addedModels.length > 0 ||
            addedResolutions.length > 0 ||
            addedRatios.length > 0 ||
            addedDurationsSec.length > 0,
        addedModels,
        addedResolutions,
        addedRatios,
        addedDurationsSec,
    };
}
