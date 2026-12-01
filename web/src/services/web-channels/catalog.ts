import type { SearchEngineId, WebModelCapability, WebSiteId } from "./types";

export const WEB_MODEL_PREFIX = "web:";
const WEB_MODEL_SEPARATOR = "::";

export type WebModelMeta = {
    id: string;
    siteId: WebSiteId;
    encodedId: string;
    name: string;
    subtitle: string;
    capability: WebModelCapability;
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

function makeModel(
    siteId: WebSiteId,
    id: string,
    name: string,
    subtitle: string,
    capability: WebModelCapability,
    extra?: Pick<WebModelMeta, "videoDurationRange" | "videoResolutions" | "maxImageCount">,
): WebModelMeta {
    return {
        id,
        siteId,
        encodedId: encodeWebChannelModel(siteId, id),
        name,
        subtitle,
        capability,
        ...extra,
    };
}

export function encodeWebChannelModel(siteId: WebSiteId, modelId: string): string {
    return `${WEB_MODEL_PREFIX}${siteId}${WEB_MODEL_SEPARATOR}${modelId.trim()}`;
}

export function isWebChannelModel(value: string | undefined | null): boolean {
    if (!value) return false;
    return value.startsWith(WEB_MODEL_PREFIX) && value.includes(WEB_MODEL_SEPARATOR);
}

export function decodeWebChannelModel(value: string | undefined | null): { siteId: WebSiteId; modelId: string } | null {
    if (!value || !value.startsWith(WEB_MODEL_PREFIX)) return null;
    const sepIndex = value.indexOf(WEB_MODEL_SEPARATOR);
    if (sepIndex < 0) return null;
    const rawSite = value.slice(WEB_MODEL_PREFIX.length, sepIndex) as WebSiteId;
    const modelId = value.slice(sepIndex + WEB_MODEL_SEPARATOR.length).trim();
    if (!modelId || !WEB_SITE_MAP.has(rawSite)) return null;
    return { siteId: rawSite, modelId };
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
            makeModel("flow", "imagen-4", "Imagen 4", "高质量生图 · 参考图", "image", { maxImageCount: 4 }),
            makeModel("flow", "nano-banana-pro", "Nano Banana Pro", "Flow 旗舰生图", "image", { maxImageCount: 4 }),
            makeModel("flow", "nano-banana-2", "Nano Banana 2", "快速出图", "image", { maxImageCount: 4 }),
            makeModel("flow", "veo-3-fast", "Veo 3 Fast", "快速文生 / 图生视频", "video", {
                videoDurationRange: { min: 8, max: 8 },
                videoResolutions: ["720", "1080"],
            }),
            makeModel("flow", "veo-3-quality", "Veo 3 Quality", "电影质感高清视频", "video", {
                videoDurationRange: { min: 8, max: 8 },
                videoResolutions: ["720", "1080"],
            }),
            makeModel("flow", "veo-2-fast", "Veo 2 Fast", "经典稳定视频生成", "video", {
                videoDurationRange: { min: 5, max: 8 },
                videoResolutions: ["720"],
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
            makeModel("doubao", "seedream-5.5", "Seedream 5.5", "旗舰生图", "image", { maxImageCount: 4 }),
            makeModel("doubao", "seedream-5.0-pro", "Seedream 5.0 Pro", "专业出图 · 需升级会员", "image", { maxImageCount: 4 }),
            makeModel("doubao", "seedream-5.0-flash", "Seedream 5.0 Flash", "专业快速", "image", { maxImageCount: 4 }),
            makeModel("doubao", "seedream-4.5", "Seedream 4.5", "日常生成", "image", { maxImageCount: 4 }),
            makeModel("doubao", "seedream-4.0", "Seedream 4.0", "基础生图", "image", { maxImageCount: 4 }),
            makeModel("doubao", "seedance-2.0", "Seedance 2.0", "豆包网页视频生成", "video", {
                videoDurationRange: { min: 5, max: 10 },
                videoResolutions: ["720", "1080"],
            }),
            makeModel("doubao", "seedance-1.5-pro", "Seedance 1.5 Pro", "文生 / 首帧视频", "video", {
                videoDurationRange: { min: 5, max: 10 },
                videoResolutions: ["720", "1080"],
            }),
            makeModel("doubao", "doubao-chat", "豆包对话", "快速对话 · 多图分析", "text"),
            makeModel("doubao", "doubao-deep", "豆包深度思考", "深度推理 · 复杂拆解", "text"),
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
            makeModel("deepseek", "deepseek-chat", "DeepSeek V3", "快速对话 · 提示词创作", "text"),
            makeModel("deepseek", "deepseek-reasoner", "DeepSeek R1", "深度思考 · 结构化拆解", "text"),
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
            makeModel("grok", "grok-imagine", "Grok Imagine", "网页端文生图 / 编辑", "image", { maxImageCount: 2 }),
            makeModel("grok", "grok-3", "Grok 3", "实时联网 · 多模态对话", "text"),
            makeModel("grok", "grok-3-think", "Grok 3 Think", "深度推理模式", "text"),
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
            makeModel("chatgpt", "gpt-image-web", "GPT 图像生成", "ChatGPT 网页端原生生图", "image", { maxImageCount: 1 }),
            makeModel("chatgpt", "gpt-web-auto", "ChatGPT 默认", "多模态对话与识图", "text"),
            makeModel("chatgpt", "gpt-web-thinking", "ChatGPT 思考模式", "深度分析与拆表", "text"),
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
            makeModel("gemini", "gemini-imagen-web", "Gemini 生图", "Gemini 网页端原生生图", "image", { maxImageCount: 1 }),
            makeModel("gemini", "gemini-web-flash", "Gemini 快速", "高效多模态理解与对话", "text"),
            makeModel("gemini", "gemini-web-pro", "Gemini Pro", "长上下文与复杂推理", "text"),
        ],
    },
    {
        id: "yuanbao",
        name: "腾讯元宝",
        shortName: "元宝",
        url: "https://yuanbao.tencent.com/",
        domain: "yuanbao.tencent.com",
        icon: "/icons/yuanbao.svg",
        capabilities: ["image", "text"],
        cookieDomains: [".yuanbao.tencent.com", "yuanbao.tencent.com", ".tencent.com"],
        authCookieNames: ["hy_token", "hy_user", "uin", "skey", "p_skey"],
        models: [
            makeModel("yuanbao", "yuanbao-hunyuan-image", "混元生图", "腾讯元宝网页生图", "image", { maxImageCount: 4 }),
            makeModel("yuanbao", "yuanbao-hunyuan", "混元对话", "腾讯混元快速对话", "text"),
            makeModel("yuanbao", "yuanbao-t1", "混元 T1 深度思考", "复杂推理与多图理解", "text"),
            makeModel("yuanbao", "yuanbao-deepseek-r1", "DeepSeek R1（元宝版）", "联网搜索 + 深度推理", "text"),
        ],
    },
];

export const WEB_SITE_MAP = new Map<WebSiteId, WebSiteMeta>(WEB_SITES.map((site) => [site.id, site]));

export function getWebSiteMeta(siteId: WebSiteId): WebSiteMeta | undefined {
    return WEB_SITE_MAP.get(siteId);
}

export function getWebModelMeta(encodedValue: string | undefined | null): WebModelMeta | undefined {
    const decoded = decodeWebChannelModel(encodedValue);
    if (!decoded) return undefined;
    return WEB_SITE_MAP.get(decoded.siteId)?.models.find((m) => m.id === decoded.modelId);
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

export const SEARCH_ENGINES: ReadonlyArray<{ id: SearchEngineId; label: string; buildUrl: (query: string) => string }> = [
    { id: "bing", label: "Bing", buildUrl: (q) => `https://cn.bing.com/search?q=${encodeURIComponent(q)}` },
    { id: "google", label: "Google", buildUrl: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}` },
    { id: "baidu", label: "百度", buildUrl: (q) => `https://www.baidu.com/s?wd=${encodeURIComponent(q)}` },
];

/**
 * Resolves user input in the browser address/search bar into a safe HTTPS URL:
 * - Explicit https:// (or http:// upgraded to https://) navigates directly
 * - Domain-like text (e.g. "dribbble.com", "github.com/trending") navigates directly
 * - Keywords or phrases launch a web search with the selected search engine
 */
export function resolveBrowserInputUrl(rawInput: string, engine: SearchEngineId = "bing"): string {
    const trimmed = rawInput.trim();
    if (!trimmed) return "";
    if (/^https?:\/\//i.test(trimmed)) {
        return trimmed.replace(/^http:\/\//i, "https://");
    }
    const looksLikeDomain =
        !/\s/.test(trimmed) &&
        /^([a-z0-9-]+\.)+[a-z]{2,}(?:[/:?#].*)?$/i.test(trimmed);
    if (looksLikeDomain) {
        return `https://${trimmed}`;
    }
    const engineMeta = SEARCH_ENGINES.find((item) => item.id === engine) || SEARCH_ENGINES[0];
    return engineMeta.buildUrl(trimmed);
}
