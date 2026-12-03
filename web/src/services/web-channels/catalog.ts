import type {
    SearchEngineId,
    WebChannelOption,
    WebModelCapability,
    WebSiteId,
} from "./types";

export const WEB_MODEL_PREFIX = "web:";
const WEB_MODEL_SEPARATOR = "::";
export const WEB_CHANNEL_PROTOCOL_PREFIX = "web-channel:";

export type WebChannelVendor = "google" | "doubao" | "deepseek" | "xai" | "openai" | "tencent";

export type WebModelMeta = {
    id: string;
    siteId: WebSiteId;
    encodedId: string;
    name: string;
    subtitle: string;
    capability: WebModelCapability;
    vendor?: WebChannelVendor;
    requiresUpgrade?: boolean;
    upgradeBadge?: string;
    deepSeekToggles?: boolean;
    answerModes?: readonly WebChannelOption[];
    defaultAnswerMode?: string;
    qualities?: readonly WebChannelOption[];
    ratios?: readonly string[];
    defaultRatio?: string;
    imageFormats?: readonly WebChannelOption[];
    defaultImageFormat?: string;
    backgroundOptions?: readonly WebChannelOption[];
    promptQuality?: boolean;
    resolutions?: readonly WebChannelOption[];
    defaultResolution?: string;
    counts?: readonly number[];
    defaultCount?: number;
    thinkingLevels?: readonly WebChannelOption[];
    defaultThinkingLevel?: "low" | "medium" | "high";
    videoModes?: readonly WebChannelOption[];
    defaultVideoMode?: string;
    videoSizes?: readonly WebChannelOption[];
    defaultVideoSize?: string;
    durations?: readonly number[];
    defaultDuration?: number;
    videoDurationRange?: { min: number; max: number };
    videoResolutions?: readonly string[];
    maxImageCount?: number;
};

export type WebSiteMeta = {
    id: WebSiteId;
    name: string;
    shortName: string;
    url: string;
    domain: string;
    icon: string;
    invertInDark?: boolean;
    capabilities: readonly WebModelCapability[];
    cookieDomains: readonly string[];
    authCookieNames: readonly string[];
    models: readonly WebModelMeta[];
};

const COUNT_OPTIONS = [1, 2, 4, 9] as const;

const OPENAI_WEB_RATIOS = [
    "1:1",
    "1:2",
    "2:1",
    "9:16",
    "16:9",
    "3:4",
    "4:3",
    "3:2",
    "2:3",
    "5:4",
    "4:5",
    "21:9",
    "9:21",
] as const;

const GEMINI_FLASH_RATIOS = [
    "1:1",
    "9:16",
    "3:4",
    "4:3",
    "16:9",
] as const;

const GEMINI_IMAGE_FORMATS: readonly WebChannelOption[] = [
    { value: "image", label: "图片" },
    { value: "gif", label: "GIF" },
];

const FLOW_IMAGE_SHARED = {
    ratios: ["16:9", "4:3", "1:1", "3:4", "9:16"] as const,
    defaultRatio: "16:9",
    resolutions: [
        { value: "1K", label: "1K", hint: "原始尺寸" },
        { value: "2K", label: "2K", hint: "生成后自动高清重塑并下载" },
        { value: "4K", label: "4K", hint: "高清重塑（需账号支持）", requiresUpgrade: true, upgradeBadge: "需升级" },
    ] as readonly WebChannelOption[],
    defaultResolution: "2K",
    counts: [1, 2, 3, 4] as const,
    defaultCount: 1,
};

const FLOW_VIDEO_SHARED = {
    videoModes: [
        { value: "ingredients", label: "全能参考", hint: "全能参考（多图、视频、音频参考生成）" },
        { value: "frames", label: "帧", hint: "首尾帧生视频" },
    ] as readonly WebChannelOption[],
    defaultVideoMode: "ingredients",
    ratios: ["16:9", "9:16"] as const,
    defaultRatio: "16:9",
    videoSizes: [
        { value: "360p", label: "360p", hint: "初始生成 · 省点数" },
        { value: "720p", label: "720p", hint: "原始尺寸" },
        { value: "1080p", label: "1080p", hint: "生成后自动高清重塑下载" },
        { value: "4K", label: "4K", hint: "高清重塑（需账号支持）", requiresUpgrade: true, upgradeBadge: "需升级" },
        { value: "270p-gif", label: "270p GIF", hint: "GIF 动画下载" },
    ] as readonly WebChannelOption[],
    defaultVideoSize: "720p",
    counts: [1, 2, 3, 4] as const,
    defaultCount: 1,
};

const DOUBAO_BACKGROUNDS: readonly WebChannelOption[] = [
    { value: "auto", label: "保留背景" },
    { value: "transparent", label: "透明背景" },
];

const DOUBAO_IMAGE_SHARED = {
    backgroundOptions: DOUBAO_BACKGROUNDS,
    ratios: ["自动", "9:16", "2:3", "3:4", "1:1", "4:3", "3:2", "16:9"] as const,
    defaultRatio: "自动",
    counts: [1, 2, 3, 4] as const,
    defaultCount: 1,
};

const DOUBAO_VIDEO_SHARED = {
    backgroundOptions: DOUBAO_BACKGROUNDS,
    videoModes: [
        { value: "first-frame", label: "首帧", hint: "首帧图生视频" },
        { value: "text-to-video", label: "文生", hint: "纯文本生成视频" },
        { value: "first-last-frame", label: "首尾帧", hint: "首尾帧过渡生视频" },
        { value: "omni-reference", label: "全能参考", hint: "全能参考（多图、视频、音频参考生成）" },
    ] as readonly WebChannelOption[],
    defaultVideoMode: "first-frame",
    ratios: ["自动", "3:4", "4:3", "9:16", "16:9", "1:1", "21:9"] as const,
    defaultRatio: "自动",
    videoSizes: [
        { value: "720p", label: "720p", hint: "标准清晰度" },
        { value: "1080p", label: "1080p", hint: "高清输出" },
    ] as readonly WebChannelOption[],
    defaultVideoSize: "720p",
    durations: Array.from({ length: 12 }, (_, i) => i + 4),
    defaultDuration: 10,
    counts: [1, 2] as const,
    defaultCount: 1,
};

const SITE_VENDOR: Record<WebSiteId, WebChannelVendor> = {
    flow: "google",
    doubao: "doubao",
    deepseek: "deepseek",
    grok: "xai",
    chatgpt: "openai",
    gemini: "google",
    yuanbao: "tencent",
};

function toMediaSizeResolution(value: string): string {
    const trimmed = value.trim();
    if (trimmed === "4K" || trimmed === "4k") return "2160";
    if (trimmed === "2K" || trimmed === "2k") return "1440";
    if (trimmed === "270p-gif") return "270p-gif";
    return trimmed.replace(/p$/i, "");
}

function makeModel(
    siteId: WebSiteId,
    id: string,
    name: string,
    subtitle: string,
    capability: WebModelCapability,
    extra: Partial<Omit<WebModelMeta, "id" | "siteId" | "encodedId" | "name" | "subtitle" | "capability">> = {},
): WebModelMeta {
    const videoDurationRange = extra.durations?.length
        ? { min: Math.min(...extra.durations), max: Math.max(...extra.durations) }
        : extra.videoDurationRange;
    const videoResolutions = extra.videoSizes?.length
        ? extra.videoSizes.map((item) => toMediaSizeResolution(item.value))
        : extra.videoResolutions;
    const maxImageCount = extra.counts?.length
        ? Math.max(...extra.counts)
        : extra.maxImageCount;

    return {
        id,
        siteId,
        encodedId: encodeWebChannelModel(siteId, id),
        name,
        subtitle,
        capability,
        vendor: extra.vendor ?? SITE_VENDOR[siteId],
        ...extra,
        ...(videoDurationRange ? { videoDurationRange } : {}),
        ...(videoResolutions ? { videoResolutions } : {}),
        ...(maxImageCount ? { maxImageCount } : {}),
    };
}

export function encodeWebChannelModel(siteId: WebSiteId, modelId: string): string {
    return `${WEB_MODEL_PREFIX}${siteId}${WEB_MODEL_SEPARATOR}${modelId.trim()}`;
}

export function isWebChannelModel(value: string | undefined | null): boolean {
    if (!value) return false;
    return value.startsWith(WEB_MODEL_PREFIX) && value.includes(WEB_MODEL_SEPARATOR);
}

const LEGACY_MODEL_ALIASES: Record<string, string> = {
    // qinghua-canvas aliases
    "flow:imagen4": "nano-banana-2.1",
    "flow:nano-banana-2": "nano-banana-2.1",
    "flow:veo3": "veo-3.1-lite",
    "doubao:seedream": "seedream-5.5",
    "doubao:seedream-5": "seedream-5.5",
    "doubao:seedream-4": "seedream-4.0",
    "doubao:seedance": "seedance-2.0",
    "doubao:seedance-2": "seedance-2.0",
    "doubao:chat": "chat-fast",
    "grok:aurora": "image",
    "chatgpt:gpt-image": "image",
    "gemini:imagen": "image",
    // BlinkFlow legacy aliases
    "flow:imagen-4": "nano-banana-2.1",
    "flow:veo-3-fast": "veo-3.1-fast",
    "flow:veo-3-quality": "veo-3.1-quality",
    "flow:veo-2-fast": "veo-3.1-lite",
    "doubao:seedance-1.5-pro": "seedance-2.0",
    "doubao:doubao-chat": "chat-fast",
    "doubao:doubao-deep": "chat-thinking",
    "deepseek:deepseek-chat": "chat",
    "deepseek:deepseek-reasoner": "chat-thinking",
    "grok:grok-imagine": "image",
    "grok:grok-3": "chat",
    "grok:grok-3-think": "chat",
    "grok:chat-fast": "chat",
    "grok:chat-build": "chat",
    "grok:chat-thinking": "chat",
    "grok:chat-heavy": "chat",
    "chatgpt:gpt-image-web": "image",
    "chatgpt:gpt-web-auto": "chat",
    "chatgpt:gpt-web-thinking": "chat-thinking",
    "gemini:gemini-imagen-web": "image",
    "gemini:gemini-web-flash": "chat",
    "gemini:chat-fast": "chat",
    "gemini:chat-thinking": "chat",
    "gemini:chat-pro": "chat",
    "gemini:gemini-web-pro": "chat",
    "gemini:chat-hydrogen": "chat",
    "gemini:chat-neon": "chat",
    "gemini:chat-carbon": "chat",
    "yuanbao:yuanbao-hunyuan-image": "hy-image-3.5-preview",
    "yuanbao:yuanbao-hunyuan": "chat",
    "yuanbao:yuanbao-t1": "chat",
    "yuanbao:yuanbao-deepseek-r1": "chat",
    "yuanbao:hy4": "chat",
    "yuanbao:hy3": "chat",
    "yuanbao:deepseek": "chat",
};

export function findWebChannelModel(
    site: Pick<WebSiteMeta, "id" | "models"> | null | undefined,
    modelId: string | undefined,
): WebModelMeta | undefined {
    if (!site || !modelId) return undefined;
    const trimmed = modelId.trim();
    const exact = site.models.find((m) => m.id === trimmed);
    if (exact) return exact;
    const alias = LEGACY_MODEL_ALIASES[`${site.id}:${trimmed}`];
    return alias ? site.models.find((m) => m.id === alias) : undefined;
}

export function decodeWebChannelModel(
    value: string | undefined | null,
): { siteId: WebSiteId; modelId: string } | null {
    if (!value || !value.startsWith(WEB_MODEL_PREFIX)) return null;
    const sepIndex = value.indexOf(WEB_MODEL_SEPARATOR);
    if (sepIndex < 0) return null;
    const rawSite = value.slice(WEB_MODEL_PREFIX.length, sepIndex) as WebSiteId;
    const rawModelId = value.slice(sepIndex + WEB_MODEL_SEPARATOR.length).trim();
    const site = WEB_SITE_MAP.get(rawSite);
    if (!rawModelId || !site) return null;
    const resolved = findWebChannelModel(site, rawModelId);
    return { siteId: rawSite, modelId: resolved ? resolved.id : rawModelId };
}

export const WEB_SITES: readonly WebSiteMeta[] = [
    {
        id: "flow",
        name: "Google Flow",
        shortName: "Flow",
        url: "https://labs.google/fx/tools/flow",
        domain: "labs.google",
        icon: "/icons/flow.svg",
        capabilities: ["image", "video"],
        cookieDomains: [".google.com", "labs.google", "flow.google.com", "accounts.google.com"],
        authCookieNames: [
            "next-auth.session-token",
            "session-token",
            "sid",
            "hsid",
            "ssid",
            "apisid",
            "sapisid",
            "__secure-1psid",
            "__secure-3psid",
        ],
        models: [
            makeModel("flow", "nano-banana-pro", "Nano Banana Pro", "Flow 旗舰生图 · 1K/2K/4K", "image", FLOW_IMAGE_SHARED),
            makeModel("flow", "nano-banana-2-lite", "Nano Banana 2 Lite", "Flow 轻量快速生图 · 1K/2K/4K", "image", FLOW_IMAGE_SHARED),
            makeModel("flow", "nano-banana-2.1", "Nano Banana 2.1", "Flow 思考生图 · 支持思考等级（低/中/高）", "image", {
                ...FLOW_IMAGE_SHARED,
                thinkingLevels: [
                    { value: "low", label: "低" },
                    { value: "medium", label: "中" },
                    { value: "high", label: "高", hint: "深入透彻" },
                ],
                defaultThinkingLevel: "high",
            }),
            makeModel("flow", "omni-1.2-flash", "Omni 1.2 Flash", "Flow 视频 · 最长 15 秒", "video", {
                ...FLOW_VIDEO_SHARED,
                durations: [4, 6, 8, 10, 12, 15],
                defaultDuration: 8,
            }),
            makeModel("flow", "omni-1.1-flash", "Omni 1.1 Flash", "4–10 秒 · 将于 12月5日停用", "video", {
                ...FLOW_VIDEO_SHARED,
                durations: [4, 6, 8, 10],
                defaultDuration: 8,
            }),
            makeModel("flow", "veo-3.1-lite", "Veo 3.1 - Lite", "Veo 3.1 轻量版 · 4–8 秒", "video", {
                ...FLOW_VIDEO_SHARED,
                durations: [4, 6, 8],
                defaultDuration: 8,
            }),
            makeModel("flow", "veo-3.1-fast", "Veo 3.1 - Fast", "4–8 秒 · 将于 12月5日停用", "video", {
                ...FLOW_VIDEO_SHARED,
                durations: [4, 6, 8],
                defaultDuration: 8,
            }),
            makeModel("flow", "veo-3.1-quality", "Veo 3.1 - Quality", "4–8 秒 · 将于 12月5日停用", "video", {
                ...FLOW_VIDEO_SHARED,
                durations: [4, 6, 8],
                defaultDuration: 8,
            }),
        ],
    },
    {
        id: "doubao",
        name: "豆包",
        shortName: "豆包",
        url: "https://www.doubao.com/chat/",
        domain: "www.doubao.com",
        icon: "/icons/doubao.svg",
        capabilities: ["image", "video", "text"],
        cookieDomains: [".doubao.com", "www.doubao.com"],
        authCookieNames: ["sessionid", "sid_tt", "uid_tt", "passport_csrf_token"],
        models: [
            makeModel("doubao", "seedream-5.5", "Seedream 5.5", "旗舰生图", "image", DOUBAO_IMAGE_SHARED),
            makeModel("doubao", "seedream-5.0-pro", "Seedream 5.0 Pro", "专业出图", "image", {
                ...DOUBAO_IMAGE_SHARED,
                requiresUpgrade: true,
                upgradeBadge: "需升级",
            }),
            makeModel("doubao", "seedream-5.0-flash", "Seedream 5.0 Flash", "专业快速", "image", DOUBAO_IMAGE_SHARED),
            makeModel("doubao", "seedream-4.5", "Seedream 4.5", "日常生成", "image", DOUBAO_IMAGE_SHARED),
            makeModel("doubao", "seedream-4.0", "Seedream 4.0", "基础生图", "image", DOUBAO_IMAGE_SHARED),
            makeModel("doubao", "seedance-2.5", "Seedance 2.5", "旗舰视频标杆 · 5 倍消耗", "video", {
                ...DOUBAO_VIDEO_SHARED,
                requiresUpgrade: true,
                upgradeBadge: "需升级",
            }),
            makeModel("doubao", "seedance-2.5-flash", "Seedance 2.5 Flash", "旗舰高性价比视频 · 2 倍消耗", "video", {
                ...DOUBAO_VIDEO_SHARED,
                requiresUpgrade: true,
                upgradeBadge: "需升级",
            }),
            makeModel("doubao", "seedance-2.0", "Seedance 2.0", "进阶画面表现 · 2 倍消耗", "video", {
                ...DOUBAO_VIDEO_SHARED,
                requiresUpgrade: true,
                upgradeBadge: "需升级",
            }),
            makeModel("doubao", "seedance-2.0-fast", "Seedance 2.0 Fast", "快速出片选择", "video", DOUBAO_VIDEO_SHARED),
            makeModel("doubao", "seedance-2.0-mini", "Seedance 2.0 Mini", "日常生成使用", "video", DOUBAO_VIDEO_SHARED),
            makeModel("doubao", "chat-fast", "快速对话", "极速响应 · 提示词润色与扩写", "text"),
            makeModel("doubao", "chat-thinking", "专家（深度思考）", "深度推理 · 复杂分镜与脚本策划", "text"),
        ],
    },
    {
        id: "deepseek",
        name: "DeepSeek",
        shortName: "DeepSeek",
        url: "https://chat.deepseek.com/",
        domain: "chat.deepseek.com",
        icon: "/icons/deepseek.svg",
        capabilities: ["text"],
        cookieDomains: [".deepseek.com", "chat.deepseek.com"],
        authCookieNames: ["ds_session_id", "user_token", "session"],
        models: [
            makeModel("deepseek", "chat", "默认模型", "深度思考与智能搜索", "text", { deepSeekToggles: true }),
            makeModel("deepseek", "chat-thinking", "深度思考", "默认开启深度思考，可单独开关智能搜索", "text", {
                deepSeekToggles: true,
            }),
        ],
    },
    {
        id: "grok",
        name: "Grok",
        shortName: "Grok",
        url: "https://grok.com/",
        domain: "grok.com",
        icon: "/icons/grok.svg",
        invertInDark: true,
        capabilities: ["image", "text"],
        cookieDomains: [".grok.com", "grok.com", ".x.ai"],
        authCookieNames: ["sso", "sso-rw", "x-userid", "auth_token"],
        models: [
            makeModel("grok", "image", "Image", "图片生成", "image", {
                ratios: ["Auto", "2:3", "3:2", "1:1", "9:16", "16:9"],
                defaultRatio: "Auto",
                counts: [1, 2, 3, 4],
                defaultCount: 1,
            }),
            makeModel("grok", "chat", "默认模型", "沿用网页当前选中的模型", "text"),
        ],
    },
    {
        id: "chatgpt",
        name: "ChatGPT",
        shortName: "GPT",
        url: "https://chatgpt.com/",
        domain: "chatgpt.com",
        icon: "/icons/openai.svg",
        invertInDark: true,
        capabilities: ["image", "text"],
        cookieDomains: [".chatgpt.com", "chatgpt.com", ".openai.com"],
        authCookieNames: ["__secure-next-auth.session-token", "next-auth.session-token", "oai-did"],
        models: [
            makeModel("chatgpt", "image", "默认生图", "按网页端生图比例与次数生成", "image", {
                ratios: OPENAI_WEB_RATIOS,
                defaultRatio: "1:1",
                counts: COUNT_OPTIONS,
                defaultCount: 1,
            }),
            makeModel("chatgpt", "chat", "Auto", "自动选择最佳响应模式", "text"),
            makeModel("chatgpt", "chat-instant", "Instant", "快速响应 · 日常对话与改写", "text"),
            makeModel("chatgpt", "chat-thinking", "Thinking", "深度思考 · 复杂分析与规划", "text"),
            makeModel("chatgpt", "gpt-4o", "GPT-4o", "经典全能多模态模型", "text"),
        ],
    },
    {
        id: "gemini",
        name: "Gemini",
        shortName: "Gemini",
        url: "https://gemini.google.com/app",
        domain: "gemini.google.com",
        icon: "/icons/gemini.svg",
        capabilities: ["image", "text"],
        cookieDomains: [".google.com", "gemini.google.com"],
        authCookieNames: ["sid", "hsid", "ssid", "__secure-1psid", "__secure-3psid"],
        models: [
            makeModel("gemini", "image", "默认生图", "按网页端生图比例与格式生成", "image", {
                ratios: GEMINI_FLASH_RATIOS,
                defaultRatio: "1:1",
                imageFormats: GEMINI_IMAGE_FORMATS,
                defaultImageFormat: "image",
                counts: [1, 2, 4],
                defaultCount: 1,
            }),
            makeModel("gemini", "chat", "默认模型", "沿用网页当前选中的模型与思考等级", "text"),
        ],
    },
    {
        id: "yuanbao",
        name: "腾讯元宝",
        shortName: "元宝",
        url: "https://yuanbao.tencent.com/chat/naQivTmsDa",
        domain: "yuanbao.tencent.com",
        icon: "/icons/yuanbao.svg",
        capabilities: ["image", "text"],
        cookieDomains: [".yuanbao.tencent.com", "yuanbao.tencent.com", ".tencent.com"],
        authCookieNames: ["hy_token", "hy_user", "uin", "skey", "p_skey"],
        models: [
            makeModel("yuanbao", "hy-image-3.5-preview", "Hy Image3.5 preview", "AI 生图 · 固定直出 4 张", "image", {
                ratios: ["智能比例", "1:1", "4:3", "3:4", "16:9", "9:16"],
                defaultRatio: "智能比例",
                resolutions: [
                    { value: "1.5K", label: "1.5K" },
                    { value: "2K", label: "2K" },
                ],
                defaultResolution: "1.5K",
                maxImageCount: 4,
            }),
            makeModel("yuanbao", "chat", "默认模型", "沿用网页当前选中的模型与回答模式", "text"),
        ],
    },
];

export const WEB_SITE_MAP = new Map<WebSiteId, WebSiteMeta>(WEB_SITES.map((site) => [site.id, site]));

export function webChannelVendor(siteId: WebSiteId): WebChannelVendor {
    return SITE_VENDOR[siteId];
}

export function webChannelProtocol(siteId: WebSiteId): string {
    return `${WEB_CHANNEL_PROTOCOL_PREFIX}${siteId}`;
}

export function webChannelViewId(siteId: WebSiteId): string {
    return `web-${siteId}`;
}

export function siteIdOfWebProtocol(protocol: string | undefined): WebSiteId | null {
    const text = String(protocol ?? "").trim();
    if (!text.startsWith(WEB_CHANNEL_PROTOCOL_PREFIX)) return null;
    const id = text.slice(WEB_CHANNEL_PROTOCOL_PREFIX.length) as WebSiteId;
    return id || null;
}

export function getWebSiteMeta(siteId: WebSiteId): WebSiteMeta | undefined {
    return WEB_SITE_MAP.get(siteId);
}

export function getWebModelMeta(encodedValue: string | undefined | null): WebModelMeta | undefined {
    const decoded = decodeWebChannelModel(encodedValue);
    if (!decoded) return undefined;
    return findWebChannelModel(WEB_SITE_MAP.get(decoded.siteId), decoded.modelId);
}

export function getWebModelsBySite(siteId: WebSiteId, capability?: string): readonly WebModelMeta[] {
    const site = WEB_SITE_MAP.get(siteId);
    if (!site) return [];
    if (!capability) return site.models;
    return site.models.filter((m) => m.capability === capability);
}

export function getWebSitesByCapability(capability?: string): readonly WebSiteMeta[] {
    if (!capability) return WEB_SITES;
    if (capability === "audio") return [];
    return WEB_SITES.filter((site) => site.capabilities.includes(capability as WebModelCapability));
}

export function webCapabilityLabel(capability: WebModelCapability): string {
    if (capability === "image") return "图片";
    if (capability === "video") return "视频";
    return "对话";
}

export const SEARCH_ENGINES: ReadonlyArray<{
    id: SearchEngineId;
    label: string;
    buildUrl: (query: string) => string;
}> = [
    { id: "bing", label: "Bing", buildUrl: (q) => `https://cn.bing.com/search?q=${encodeURIComponent(q)}` },
    { id: "google", label: "Google", buildUrl: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}` },
    { id: "baidu", label: "百度", buildUrl: (q) => `https://www.baidu.com/s?wd=${encodeURIComponent(q)}` },
];

export function resolveBrowserInputUrl(rawInput: string, engine: SearchEngineId = "bing"): string {
    const trimmed = rawInput.trim();
    if (!trimmed) return "";
    if (/^https?:\/\//i.test(trimmed)) {
        return trimmed.replace(/^http:\/\//i, "https://");
    }
    const looksLikeDomain =
        !/\s/.test(trimmed) && /^([a-z0-9-]+\.)+[a-z]{2,}(?:[/:?#].*)?$/i.test(trimmed);
    if (looksLikeDomain) {
        return `https://${trimmed}`;
    }
    const engineMeta = SEARCH_ENGINES.find((item) => item.id === engine) || SEARCH_ENGINES[0];
    return engineMeta.buildUrl(trimmed);
}
