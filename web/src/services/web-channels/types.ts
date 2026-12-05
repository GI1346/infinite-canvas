import type { GenerationStage } from "@/types/canvas";
import type { ReferenceImage } from "@/types/image";

export type WebSiteId = "flow" | "doubao" | "deepseek" | "grok" | "chatgpt" | "gemini" | "yuanbao";
export type WebModelCapability = "image" | "video" | "text";
export type WebChannelCapability = WebModelCapability;
export type WebLoginStatus = "logged-in" | "logged-out" | "needs-verify" | "quota" | "unknown";
export type SearchEngineId = "bing" | "google" | "baidu";

export type WebChannelOption = {
    value: string;
    label: string;
    hint?: string;
    requiresUpgrade?: boolean;
    upgradeBadge?: string;
};

export type CustomBrowserBookmark = {
    id: string;
    title: string;
    url: string;
};

export type WebBrowserTabSnapshot = {
    tabId: string;
    siteId: string;
    profileKey: string;
    url: string;
    title: string;
    loading: boolean;
    canGoBack: boolean;
    canGoForward: boolean;
    zoomFactor: number;
    activeTasks: number;
    visible?: boolean;
};

export type WebBrowserTabEvent = {
    tabId: string;
    type: "loading" | "loaded" | "navigated" | "title" | "crashed";
    loading?: boolean;
    url?: string;
    title?: string;
    reason?: string;
    snapshot?: WebBrowserTabSnapshot;
};

export type WebBrowserBounds = {
    x: number;
    y: number;
    width: number;
    height: number;
};

export type WebBrowserDownloadResult = {
    ok: boolean;
    filename: string;
    mimeType: string;
    dataBase64: string;
    bytes: number;
};

export type WebBrowserSessionFetchResult = {
    ok: boolean;
    status: number;
    mimeType: string;
    dataBase64: string;
    bytes: number;
};

export type BlinkflowBrowserApi = {
    openTab: (payload: {
        tabId: string;
        url?: string;
        profileKey?: string;
        siteId?: string;
        activate?: boolean;
        bounds?: WebBrowserBounds;
    }) => Promise<WebBrowserTabSnapshot>;
    closeTab: (payload: { tabId: string }) => Promise<boolean>;
    listTabs: () => Promise<WebBrowserTabSnapshot[]>;
    setLayout: (payload: { visible?: boolean; activeTabId?: string; bounds?: WebBrowserBounds }) => Promise<{ ok: boolean }>;
    navigate: (payload: { tabId: string; url: string }) => Promise<WebBrowserTabSnapshot>;
    control: (payload: {
        tabId: string;
        action: "back" | "forward" | "reload" | "reload-hard" | "stop" | "zoom" | "focus" | "oauth-popup";
        zoomFactor?: number;
        url?: string;
    }) => Promise<WebBrowserTabSnapshot>;
    setTaskActive: (payload: { tabId: string; active: boolean }) => Promise<{ ok: boolean; activeTasks?: number }>;
    evalScript: <T = unknown>(payload: { tabId: string; script: string }) => Promise<T>;
    cdpInput: (payload: {
        tabId: string;
        action: "move" | "click" | "type" | "key" | "clear" | "set-files" | "choose-files" | "drop-files";
        x?: number;
        y?: number;
        text?: string;
        key?: string;
        code?: string;
        keyCode?: number;
        modifiers?: number;
        commands?: string[];
        selector?: string;
        targetExpr?: string;
        files?: string[];
    }) => Promise<{ ok: boolean; count?: number }>;
    writeTempFiles: (payload: {
        files: Array<{ name: string; base64: string; mimeType?: string }>;
    }) => Promise<{ dir: string; paths: string[] }>;
    cleanupTempFiles: (payload: { dir: string }) => Promise<{ ok: boolean }>;
    armDownload: (payload: { tabId: string; timeoutMs?: number }) => Promise<{ captureId: string }>;
    waitDownload: (payload: { captureId: string }) => Promise<WebBrowserDownloadResult>;
    cancelDownload: (payload: { captureId: string }) => Promise<{ ok: boolean }>;
    sessionFetch: (payload: {
        profileKey: string;
        url: string;
        headers?: Record<string, string>;
        timeoutMs?: number;
    }) => Promise<WebBrowserSessionFetchResult>;
    checkCookies: (payload: {
        profileKey: string;
        domains: string[];
        authCookieNames?: string[];
    }) => Promise<{ cookieCount: number; hasAuthCookie: boolean }>;
    onTabEvent: (handler: (event: WebBrowserTabEvent) => void) => () => void;
};

declare global {
    interface Window {
        blinkflowBrowser?: BlinkflowBrowserApi;
    }
}

export type WebChannelErrorCode =
    | "NOT_ELECTRON"
    | "SITE_DISABLED"
    | "NOT_LOGGED_IN"
    | "NEEDS_VERIFICATION"
    | "RATE_LIMIT"
    | "TIMEOUT"
    | "ABORTED"
    | "UNSUPPORTED"
    | "SITE_ERROR";

export class WebChannelError extends Error {
    code: WebChannelErrorCode;
    siteId?: WebSiteId;

    constructor(code: WebChannelErrorCode, message: string, siteId?: WebSiteId) {
        super(message);
        this.name = "WebChannelError";
        this.code = code;
        this.siteId = siteId;
    }
}

export type WebLoginProbeResult = {
    status: WebLoginStatus;
    accountHint?: string;
    detail?: string;
    isMember?: boolean;
};

export type WebDriverTaskEnv = {
    tabId: string;
    siteId: WebSiteId;
    profileKey: string;
    autoNewChat: boolean;
    signal?: AbortSignal;
    onStageChange?: (stage: GenerationStage) => void;
};

export type WebImageTaskParams = {
    modelId: string;
    prompt: string;
    references: ReferenceImage[];
    aspectRatio?: string;
    resolution?: string;
    imageFormat?: string;
    count: number;
    quality?: string;
    background?: string;
    forceNewWebSession?: boolean;
};

export type WebTextTaskParams = {
    modelId: string;
    prompt: string;
    system?: string;
    references: ReferenceImage[];
    deepThinking?: boolean;
    smartSearch?: boolean;
    answerMode?: string;
    forceNewWebSession?: boolean;
    onDelta: (text: string) => void;
};

export type WebVideoTaskParams = {
    modelId: string;
    prompt: string;
    references: ReferenceImage[];
    aspectRatio?: string;
    resolution?: string;
    seconds?: number;
    videoMode?: string;
    count?: number;
    quality?: string;
    background?: string;
    forceNewWebSession?: boolean;
};

export type WebSiteDriver = {
    siteId: WebSiteId;
    checkLogin: (tabId: string, profileKey: string) => Promise<WebLoginProbeResult>;
    runImage?: (env: WebDriverTaskEnv, params: WebImageTaskParams) => Promise<Array<{ id: string; dataUrl: string }>>;
    runText?: (env: WebDriverTaskEnv, params: WebTextTaskParams) => Promise<string>;
    runVideo?: (env: WebDriverTaskEnv, params: WebVideoTaskParams) => Promise<{ blob?: Blob; url?: string; mimeType?: string }>;
};
