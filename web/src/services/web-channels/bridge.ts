import { nanoid } from "nanoid";

import { inferMediaRatio, inferVideoRatio } from "@/lib/media-size";
import type { AiTextMessage } from "@/services/api/image";
import type { AiConfig } from "@/stores/use-config-store";
import { useWebChannelStore } from "@/stores/use-web-channel-store";
import type { GenerationStage } from "@/types/canvas";
import type { ReferenceImage } from "@/types/image";
import { decodeWebChannelModel, getWebModelMeta, getWebSiteMeta, WEB_SITES } from "./catalog";
import { webChannelQueue } from "./queue";
import { getWebSiteDriver } from "./sites";
import { requireDesktopBrowser, waitForPageReady } from "./sites/dom-utils";
import { WebChannelError, type WebDriverTaskEnv, type WebLoginProbeResult, type WebSiteId } from "./types";

type WebRunOptions = {
    signal?: AbortSignal;
    onStageChange?: (stage: GenerationStage) => void;
};

export function isDesktopBrowserAvailable(): boolean {
    return typeof window !== "undefined" && Boolean(window.blinkflowBrowser);
}

export function getSiteProfileKey(siteId: WebSiteId): string {
    const state = useWebChannelStore.getState().sites[siteId];
    return state?.activeProfileKey || `${siteId}-default`;
}

/**
 * Ensures a keep-alive WebContentsView tab exists for the site.
 * When activate === false (default for canvas node automation), opens silently in the background
 * without stealing focus from the canvas.
 */
export async function ensureSiteTab(
    siteId: WebSiteId,
    options?: { activate?: boolean; url?: string },
): Promise<{ tabId: string; profileKey: string; created: boolean }> {
    const api = requireDesktopBrowser(siteId);
    const siteMeta = getWebSiteMeta(siteId);
    if (!siteMeta) {
        throw new WebChannelError("UNSUPPORTED", `不支持的网页渠道站点：${siteId}`, siteId);
    }
    const profileKey = getSiteProfileKey(siteId);
    const store = useWebChannelStore.getState();

    // Check existing live tabs in Electron main process first to stay in sync.
    const liveTabs = await api.listTabs().catch(() => []);
    const existing = liveTabs.find((tab) => tab.siteId === siteId && tab.profileKey === profileKey);
    if (existing) {
        store.patchTabFromSnapshot(existing);
        if (options?.activate) {
            store.setActiveTabId(existing.tabId);
            store.openBrowser(siteId);
        }
        return { tabId: existing.tabId, profileKey, created: false };
    }

    const tabId = `site-${siteId}-${nanoid(6)}`;
    const snapshot = await api.openTab({
        tabId,
        siteId,
        profileKey,
        url: options?.url || siteMeta.url,
        activate: Boolean(options?.activate),
    });
    store.patchTabFromSnapshot(snapshot);
    if (options?.activate) {
        store.setActiveTabId(snapshot.tabId);
        store.openBrowser(siteId);
    }
    return { tabId: snapshot.tabId, profileKey, created: true };
}

/**
 * Opens the embedded browser overlay and switches to the site's tab so the user can manually sign in
 * or solve human verification (CAPTCHA / Turnstile). Never attempts automated bypass.
 */
export function focusSiteTabForUser(siteId: WebSiteId): void {
    useWebChannelStore.getState().openBrowser(siteId);
}

/**
 * Probes login status for a site (using live tab DOM + cookies if open, or cookie-only probe if closed).
 */
export async function probeSiteLogin(siteId: WebSiteId, existingTabId?: string): Promise<WebLoginProbeResult> {
    if (!isDesktopBrowserAvailable()) {
        return { status: "unknown", detail: "仅桌面端支持检测" };
    }
    const api = requireDesktopBrowser(siteId);
    const profileKey = getSiteProfileKey(siteId);
    const siteMeta = getWebSiteMeta(siteId);
    const driver = getWebSiteDriver(siteId);

    let tabId = existingTabId;
    if (!tabId) {
        const liveTabs = await api.listTabs().catch(() => []);
        tabId = liveTabs.find((t) => t.siteId === siteId && t.profileKey === profileKey)?.tabId;
    }

    let result: WebLoginProbeResult;
    if (tabId) {
        result = await driver.checkLogin(tabId, profileKey);
    } else if (siteMeta) {
        const cookieRes = await api
            .checkCookies({
                profileKey,
                domains: [...siteMeta.cookieDomains],
                authCookieNames: [...siteMeta.authCookieNames],
            })
            .catch(() => ({ cookieCount: 0, hasAuthCookie: false }));
        result = { status: cookieRes.hasAuthCookie ? "logged-in" : "logged-out" };
    } else {
        result = { status: "unknown" };
    }

    useWebChannelStore.getState().setSiteLoginStatus(siteId, result.status, result.accountHint);
    return result;
}

/**
 * Lightweight startup sync: checks persisted cookies across the 6 isolated site sessions
 * without spawning background WebContentsView processes.
 */
export async function syncAllWebSiteCookieStates(): Promise<void> {
    if (!isDesktopBrowserAvailable()) return;
    const api = window.blinkflowBrowser!;
    const store = useWebChannelStore.getState();
    const liveTabs = await api.listTabs().catch(() => []);
    liveTabs.forEach((snap) => store.patchTabFromSnapshot(snap));

    await Promise.all(
        WEB_SITES.map(async (site) => {
            const profileKey = getSiteProfileKey(site.id);
            const liveTab = liveTabs.find((t) => t.siteId === site.id && t.profileKey === profileKey);
            if (liveTab) {
                await probeSiteLogin(site.id, liveTab.tabId).catch(() => {});
                return;
            }
            const cookieRes = await api
                .checkCookies({
                    profileKey,
                    domains: [...site.cookieDomains],
                    authCookieNames: [...site.authCookieNames],
                })
                .catch(() => ({ cookieCount: 0, hasAuthCookie: false }));
            if (cookieRes.hasAuthCookie) {
                store.setSiteLoginStatus(site.id, "logged-in");
            } else {
                const currentAcc = store.sites[site.id]?.accounts.find((a) => a.profileKey === profileKey);
                if (currentAcc?.status === "logged-in") {
                    store.setSiteLoginStatus(site.id, "logged-out");
                }
            }
        }),
    );
}

async function withSiteExecution<T>(
    modelValue: string,
    options: WebRunOptions | undefined,
    execute: (env: WebDriverTaskEnv, modelId: string) => Promise<T>,
): Promise<T> {
    const decoded = decodeWebChannelModel(modelValue);
    const modelMeta = getWebModelMeta(modelValue);
    if (!decoded || !modelMeta) {
        throw new WebChannelError("UNSUPPORTED", `未知的网页渠道模型：${modelValue}`);
    }
    const { siteId, modelId } = decoded;
    const siteMeta = getWebSiteMeta(siteId)!;
    const store = useWebChannelStore.getState();
    const siteState = store.sites[siteId];

    if (!isDesktopBrowserAvailable()) {
        throw new WebChannelError("NOT_ELECTRON", "网页渠道模型仅在 BlinkFlow 桌面端可用", siteId);
    }
    if (!siteState?.enabled) {
        throw new WebChannelError("SITE_DISABLED", `${siteMeta.name} 网页渠道已停用，请在「模型与接口 → 网页渠道」中开启`, siteId);
    }

    const profileKey = getSiteProfileKey(siteId);

    return await webChannelQueue.enqueue(
        siteId,
        profileKey,
        async () => {
            const api = requireDesktopBrowser(siteId);
            const { tabId, created } = await ensureSiteTab(siteId, { activate: false });
            if (created) {
                await waitForPageReady(tabId, 20000, options?.signal);
            }

            await api.setTaskActive({ tabId, active: true }).catch(() => {});
            try {
                // Pre-flight login / verification check before sending prompts.
                const loginProbe = await getWebSiteDriver(siteId).checkLogin(tabId, profileKey);
                useWebChannelStore.getState().setSiteLoginStatus(siteId, loginProbe.status, loginProbe.accountHint);

                if (loginProbe.status === "logged-out") {
                    focusSiteTabForUser(siteId);
                    throw new WebChannelError(
                        "NOT_LOGGED_IN",
                        `${siteMeta.name} 尚未登录或登录态已过期，已打开内置浏览器标签页，请登录后重试`,
                        siteId,
                    );
                }
                if (loginProbe.status === "needs-verify") {
                    focusSiteTabForUser(siteId);
                    throw new WebChannelError(
                        "NEEDS_VERIFICATION",
                        loginProbe.detail || `${siteMeta.name} 需要人工安全验证，已聚焦浏览器标签页，请手动完成后重试`,
                        siteId,
                    );
                }

                const env: WebDriverTaskEnv = {
                    tabId,
                    siteId,
                    profileKey,
                    autoNewChat: Boolean(useWebChannelStore.getState().sites[siteId]?.autoNewChat),
                    signal: options?.signal,
                    onStageChange: options?.onStageChange,
                };

                const result = await execute(env, modelId);
                useWebChannelStore.getState().touchSiteLastUsed(siteId);
                useWebChannelStore.getState().setSiteLoginStatus(siteId, "logged-in");
                return result;
            } catch (error) {
                if (error instanceof WebChannelError && (error.code === "NOT_LOGGED_IN" || error.code === "NEEDS_VERIFICATION")) {
                    useWebChannelStore
                        .getState()
                        .setSiteLoginStatus(siteId, error.code === "NEEDS_VERIFICATION" ? "needs-verify" : "logged-out");
                    focusSiteTabForUser(siteId);
                }
                throw error;
            } finally {
                await api.setTaskActive({ tabId, active: false }).catch(() => {});
            }
        },
        options?.signal,
    );
}

export async function runWebChannelImage(
    config: AiConfig,
    modelValue: string,
    prompt: string,
    references: ReferenceImage[],
    options?: WebRunOptions,
): Promise<Array<{ id: string; dataUrl: string }>> {
    return await withSiteExecution(modelValue, options, async (env, modelId) => {
        const driver = getWebSiteDriver(env.siteId);
        if (!driver.runImage) {
            throw new WebChannelError("UNSUPPORTED", `${getWebSiteMeta(env.siteId)?.name || env.siteId} 不支持图片生成`, env.siteId);
        }
        const count = Math.max(1, Math.min(4, Math.floor(Math.abs(Number(config.count)) || 1)));
        const aspectRatio = inferMediaRatio(config.size || "auto", "auto");
        const systemPrefix = config.systemPrompt?.trim() ? `${config.systemPrompt.trim()}\n\n` : "";
        return await driver.runImage(env, {
            modelId,
            prompt: `${systemPrefix}${prompt.trim()}`,
            references,
            aspectRatio,
            resolution: config.imageResolution,
            count,
        });
    });
}

function flattenMessagesToPromptAndRefs(config: AiConfig, messages: AiTextMessage[]): { prompt: string; references: ReferenceImage[] } {
    const textParts: string[] = [];
    const references: ReferenceImage[] = [];

    if (config.systemPrompt?.trim()) {
        textParts.push(config.systemPrompt.trim());
    }

    for (const msg of messages) {
        const rolePrefix =
            msg.role === "system" ? "【系统要求】\n" : msg.role === "assistant" ? "【上轮助手回复】\n" : "";
        if (typeof msg.content === "string") {
            if (msg.content.trim()) textParts.push(`${rolePrefix}${msg.content.trim()}`);
            continue;
        }
        const itemTexts: string[] = [];
        for (const part of msg.content) {
            if (part.type === "text" && part.text.trim()) {
                itemTexts.push(part.text.trim());
            } else if (part.type === "image_url" && part.image_url?.url) {
                references.push({
                    id: `web-text-ref-${references.length + 1}`,
                    name: `image-${references.length + 1}.png`,
                    type: "image/png",
                    dataUrl: part.image_url.url,
                });
            }
        }
        if (itemTexts.length) {
            textParts.push(`${rolePrefix}${itemTexts.join("\n")}`);
        }
    }

    return {
        prompt: textParts.join("\n\n").trim() || "请分析所附参考图片。",
        references,
    };
}

export async function runWebChannelText(
    config: AiConfig,
    modelValue: string,
    messages: AiTextMessage[],
    onDelta: (text: string) => void,
    options?: WebRunOptions,
): Promise<string> {
    return await withSiteExecution(modelValue, options, async (env, modelId) => {
        const driver = getWebSiteDriver(env.siteId);
        if (!driver.runText) {
            throw new WebChannelError("UNSUPPORTED", `${getWebSiteMeta(env.siteId)?.name || env.siteId} 不支持文本对话`, env.siteId);
        }
        const { prompt, references } = flattenMessagesToPromptAndRefs(config, messages);
        return await driver.runText(env, {
            modelId,
            prompt,
            references,
            onDelta,
        });
    });
}

export async function runWebChannelVideo(
    config: AiConfig,
    modelValue: string,
    prompt: string,
    references: ReferenceImage[],
    options?: WebRunOptions,
): Promise<{ blob?: Blob; url?: string; mimeType?: string }> {
    return await withSiteExecution(modelValue, options, async (env, modelId) => {
        const driver = getWebSiteDriver(env.siteId);
        if (!driver.runVideo) {
            throw new WebChannelError("UNSUPPORTED", `${getWebSiteMeta(env.siteId)?.name || env.siteId} 不支持视频生成`, env.siteId);
        }
        const aspectRatio = inferVideoRatio(config.size || "16:9");
        const seconds = Number(config.videoSeconds) || undefined;
        return await driver.runVideo(env, {
            modelId,
            prompt: prompt.trim(),
            references,
            aspectRatio,
            resolution: config.vquality,
            seconds,
            videoMode: config.videoMode,
        });
    });
}
