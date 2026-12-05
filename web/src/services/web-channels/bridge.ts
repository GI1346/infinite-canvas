import { nanoid } from "nanoid";

import { inferMediaRatio, inferMediaScale, inferVideoRatio, parsePixelSize } from "@/lib/media-size";
import { getMediaBlob, resolveMediaUrl } from "@/services/file-storage";
import type { AiTextMessage } from "@/services/api/image";
import type { AiConfig } from "@/stores/use-config-store";
import {
    accountStatusOfRunResult,
    getActiveAccount,
    selectDefaultAccountForSite,
    selectRotationCandidateForSite,
    useWebChannelStore,
} from "@/stores/use-web-channel-store";
import type { GenerationStage } from "@/types/canvas";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import {
    decodeWebChannelModel,
    getWebModelMeta,
    getWebSiteMeta,
    WEB_SITES,
    type WebModelMeta,
} from "./catalog";
import { webChannelQueue } from "./queue";
import {
    DEFAULT_PRESET_TEXT,
    PROMPT_COMPOSE_TEXT,
    CHATGPT_COMPOSE_PROMPT,
    withWebComposeSystemPrompt,
} from "./prompts";
import { formatWebRunBasePrompt, formatWebRunPrompt, webRunConfig } from "./run-config";
import { normalizeWebUploadImage } from "./upload-normalize";
import { probeSiteLoginViaDom } from "./sites/runner";
import {
    base64ToBytes,
    bytesToBase64,
    fetchMediaAsDataUrl,
    requireDesktopBrowser,
    resolveReferenceToBase64,
    waitForPageReady,
} from "./sites/dom-utils";
import {
    dailyWebSessionName,
    runDailyWebPages,
    type DailyPage,
} from "./sites/daily-session";
import { lookupFlowCardRef, rememberFlowCardRef } from "./sites/flow-refs";
import {
    FLOW_UNUSUAL_ACTIVITY_CODE,
    YUANBAO_STALE_BUNDLE_CODE,
} from "./sites/index";
import {
    runWebChannelScript,
    type WebChannelInputImage,
    type WebChannelRawOutput,
} from "./sites/runner";
import {
    WebChannelError,
    type WebChannelCapability,
    type WebLoginProbeResult,
    type WebSiteId,
} from "./types";

export type WebRunOptions = {
    signal?: AbortSignal;
    onStageChange?: (stage: GenerationStage) => void;
    deepThinking?: boolean;
    smartSearch?: boolean;
    answerMode?: string;
    forceNewWebSession?: boolean;
    videos?: ReferenceVideo[];
    audios?: ReferenceAudio[];
    onTaskSubmitted?: (taskId: string) => void;
};

export interface WebVideoTaskHandlePayload {
    siteId: WebSiteId;
    profileKey: string;
    modelValue: string;
    prompt: string;
    sessionUrl: string;
    seenVideos: string[];
    size?: string;
    videoMode?: string;
    count?: number;
    createdAt: number;
}

export const WEB_VIDEO_HANDLE_PREFIX = "webvid:";

export function isWebVideoTaskHandle(value: string | undefined | null): boolean {
    return Boolean(value && value.startsWith(WEB_VIDEO_HANDLE_PREFIX));
}

export function encodeWebVideoTaskHandle(payload: WebVideoTaskHandlePayload): string {
    const compact: WebVideoTaskHandlePayload = {
        ...payload,
        seenVideos: payload.seenVideos.slice(-16),
    };
    const b64 = bytesToBase64(new TextEncoder().encode(JSON.stringify(compact)))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
    return `${WEB_VIDEO_HANDLE_PREFIX}${b64}`;
}

export function decodeWebVideoTaskHandle(taskId: string): WebVideoTaskHandlePayload | null {
    if (!isWebVideoTaskHandle(taskId)) return null;
    try {
        const raw = taskId.slice(WEB_VIDEO_HANDLE_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/");
        const padded = raw + "=".repeat((4 - (raw.length % 4)) % 4);
        const parsed = JSON.parse(new TextDecoder().decode(base64ToBytes(padded))) as Partial<WebVideoTaskHandlePayload>;
        if (!parsed?.siteId || !parsed.modelValue || !parsed.sessionUrl) return null;
        return {
            siteId: parsed.siteId,
            profileKey: parsed.profileKey || `${parsed.siteId}-default`,
            modelValue: parsed.modelValue,
            prompt: String(parsed.prompt || ""),
            sessionUrl: parsed.sessionUrl,
            seenVideos: Array.isArray(parsed.seenVideos) ? parsed.seenVideos.filter((u): u is string => typeof u === "string") : [],
            ...(parsed.size ? { size: parsed.size } : {}),
            ...(parsed.videoMode ? { videoMode: parsed.videoMode } : {}),
            ...(typeof parsed.count === "number" ? { count: parsed.count } : {}),
            createdAt: Number(parsed.createdAt) || Date.now(),
        };
    } catch {
        return null;
    }
}

async function measureDataUrlEdge(dataUrl: string): Promise<number> {
    if (!dataUrl || typeof Image === "undefined") return 0;
    return await new Promise<number>((resolve) => {
        const img = new Image();
        img.onload = () => resolve(Math.max(img.naturalWidth || 0, img.naturalHeight || 0));
        img.onerror = () => resolve(0);
        img.src = dataUrl;
    });
}

const dailySessionUrlCache = new Map<string, { day: string; url: string }>();

export function isDesktopBrowserAvailable(): boolean {
    return typeof window !== "undefined" && Boolean(window.blinkflowBrowser);
}

export function getSiteProfileKey(siteId: WebSiteId): string {
    const state = useWebChannelStore.getState().sites[siteId];
    return state?.activeProfileKey || `${siteId}-default`;
}

export async function ensureSiteTab(
    siteId: WebSiteId,
    options?: { activate?: boolean; url?: string; profileKey?: string },
): Promise<{ tabId: string; profileKey: string; created: boolean; currentUrl: string }> {
    const api = requireDesktopBrowser(siteId);
    const siteMeta = getWebSiteMeta(siteId);
    if (!siteMeta) {
        throw new WebChannelError("UNSUPPORTED", `不支持的网页渠道站点：${siteId}`, siteId);
    }
    const profileKey = options?.profileKey || getSiteProfileKey(siteId);
    const store = useWebChannelStore.getState();

    const liveTabs = await api.listTabs().catch(() => []);
    const existing = liveTabs.find(
        (tab) => tab.siteId === siteId && tab.profileKey === profileKey,
    );
    if (existing) {
        store.patchTabFromSnapshot(existing);
        if (options?.activate) {
            store.setActiveTabId(existing.tabId);
            store.openBrowser(siteId, profileKey);
        }
        return {
            tabId: existing.tabId,
            profileKey,
            created: false,
            currentUrl: existing.url || "",
        };
    }

    const tabId = `site-${profileKey}-${nanoid(4)}`;
    const targetUrl = options?.url || siteMeta.url;
    const snapshot = await api.openTab({
        tabId,
        siteId,
        profileKey,
        url: targetUrl,
        activate: Boolean(options?.activate),
    });
    store.patchTabFromSnapshot(snapshot);
    if (options?.activate) {
        store.setActiveTabId(snapshot.tabId);
        store.openBrowser(siteId, profileKey);
    }
    return {
        tabId: snapshot.tabId,
        profileKey,
        created: true,
        currentUrl: snapshot.url || targetUrl,
    };
}

export function focusSiteTabForUser(siteId: WebSiteId, profileKey?: string): void {
    useWebChannelStore.getState().openBrowser(siteId, profileKey);
}

const latestDeepSeekProbes = new Map<string, symbol>();

export async function probeSiteLogin(
    siteId: WebSiteId,
    existingTabId?: string,
    targetProfileKey?: string,
): Promise<WebLoginProbeResult> {
    if (!isDesktopBrowserAvailable()) {
        return { status: "unknown", detail: "仅桌面端支持检测" };
    }
    const api = requireDesktopBrowser(siteId);
    const profileKey = targetProfileKey || getSiteProfileKey(siteId);
    const siteMeta = getWebSiteMeta(siteId);
    const probeToken = siteId === "deepseek" ? Symbol() : undefined;
    if (probeToken) latestDeepSeekProbes.set(profileKey, probeToken);

    const liveTabs = await api.listTabs().catch(() => []);
    const tab = liveTabs.find(t => existingTabId ? t.tabId === existingTabId : t.siteId === siteId && t.profileKey === profileKey);
    const tabId = existingTabId || tab?.tabId;

    let result: WebLoginProbeResult;
    if (tabId) {
        const wake = tab?.visible !== true;
        try {
            // The native acknowledgment follows layout and background focus synchronization.
            if (wake) await api.setTaskActive({ tabId, active: true });
            result = await probeSiteLoginViaDom(api, tabId, siteId);
        } catch {
            result = { status: "unknown", ...(siteId === "deepseek" ? { detail: "DeepSeek 页面尚未就绪，请稍后重检。" } : {}) };
        } finally {
            if (wake) await api.setTaskActive({ tabId, active: false }).catch(() => {});
        }
    } else if (siteId === "deepseek") {
        result = { status: "unknown", detail: "请打开 DeepSeek 对话页确认登录态。" };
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

    if (probeToken && latestDeepSeekProbes.get(profileKey) !== probeToken) {
        if (latestDeepSeekProbes.has(profileKey)) return { status: "unknown", detail: "DeepSeek 正在重新检测登录态。" };
        const account = useWebChannelStore.getState().sites.deepseek.accounts.find((acc) => acc.profileKey === profileKey);
        return {
            status: account?.status ?? "unknown",
            accountHint: account?.accountHint,
            ...(typeof account?.isMember === "boolean" ? { isMember: account.isMember } : {}),
        };
    }
    const currentAccount = useWebChannelStore.getState().sites[siteId]?.accounts.find(acc => acc.profileKey === profileKey);
    if (siteId === "deepseek" && result.status === "unknown" && currentAccount?.status === "logged-in") {
        if (probeToken) latestDeepSeekProbes.delete(profileKey);
        // Missing or incomplete DOM cannot overturn a previously verified account.
        return tabId ? result : { status: "logged-in", accountHint: currentAccount.accountHint };
    }
    useWebChannelStore
        .getState()
        .setSiteLoginStatus(siteId, result.status, result.accountHint, profileKey, result.isMember);
    if (probeToken) latestDeepSeekProbes.delete(profileKey);
    return result;
}

export async function syncAllWebSiteCookieStates(): Promise<void> {
    if (!isDesktopBrowserAvailable()) return;
    const api = window.blinkflowBrowser!;
    const store = useWebChannelStore.getState();
    const liveTabs = await api.listTabs().catch(() => []);
    liveTabs.forEach((snap) => store.patchTabFromSnapshot(snap));

    await Promise.all(
        WEB_SITES.map(async (site) => {
            const siteState = store.sites[site.id];
            const accounts = siteState?.accounts || [{ profileKey: `${site.id}-default` }];
            await Promise.all(
                accounts.map(async (acc) => {
                    const liveTab = liveTabs.find(
                        (t) => t.siteId === site.id && t.profileKey === acc.profileKey,
                    );
                    if (liveTab || site.id === "deepseek") {
                        await probeSiteLogin(site.id, liveTab?.tabId, acc.profileKey).catch(
                            () => {},
                        );
                        return;
                    }
                    const cookieRes = await api
                        .checkCookies({
                            profileKey: acc.profileKey,
                            domains: [...site.cookieDomains],
                            authCookieNames: [...site.authCookieNames],
                        })
                        .catch(() => ({ cookieCount: 0, hasAuthCookie: false }));
                    if (cookieRes.hasAuthCookie) {
                        store.setSiteLoginStatus(
                            site.id,
                            "logged-in",
                            undefined,
                            acc.profileKey,
                        );
                    } else if (
                        acc === getActiveAccount(siteState) &&
                        "status" in acc &&
                        acc.status === "logged-in"
                    ) {
                        store.setSiteLoginStatus(
                            site.id,
                            "logged-out",
                            undefined,
                            acc.profileKey,
                        );
                    }
                }),
            );
        }),
    );
}

async function prepareUploadMediaItem(
    item: { name: string; type?: string; url?: string; storageKey?: string },
    fallbackName: string,
    fallbackMime: string,
    mediaKind: "video" | "audio",
): Promise<WebChannelInputImage> {
    let blob = item.storageKey ? await getMediaBlob(item.storageKey) : null;
    if (!blob) {
        const resolvedUrl = item.storageKey
            ? await resolveMediaUrl(item.storageKey, item.url || "")
            : item.url || "";
        if (!resolvedUrl) {
            throw new WebChannelError("SITE_ERROR", `无法读取参考${mediaKind === "video" ? "视频" : "音频"}文件`);
        }
        const res = await fetch(resolvedUrl);
        if (!res.ok) {
            throw new WebChannelError("SITE_ERROR", `加载参考${mediaKind === "video" ? "视频" : "音频"}失败（HTTP ${res.status}）`);
        }
        blob = await res.blob();
    }
    const mime = item.type || blob.type || fallbackMime;
    const base64 = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
    return {
        name: item.name || fallbackName,
        mime,
        base64,
        mediaKind,
    };
}

async function prepareUploadImages(
    references: ReferenceImage[],
    siteId: WebSiteId,
    profileKey: string,
    options?: Pick<WebRunOptions, "videos" | "audios">,
): Promise<{
    inputs: WebChannelInputImage[];
    refKeys: string[];
}> {
    const inputs: WebChannelInputImage[] = [];
    const refKeys: string[] = [];

    for (const ref of references) {
        const raw = await resolveReferenceToBase64(ref, siteId);
        const normalized = await normalizeWebUploadImage(
            base64ToBytes(raw.base64),
            raw.mime,
            "standard",
        );
        const mime = normalized.mime || raw.mime;
        const base64 =
            normalized.mime !== raw.mime || normalized.bytes.length !== base64ToBytes(raw.base64).length
                ? bytesToBase64(normalized.bytes)
                : raw.base64;
        const ext =
            mime.includes("jpeg") || mime.includes("jpg")
                ? "jpg"
                : mime.includes("webp")
                  ? "webp"
                  : "png";
        const stem = (raw.name || ref.id || "ref").replace(/\.[^.]+$/, "");
        const assetKey = ref.storageKey || ref.id || `${stem}-${base64.slice(0, 24)}`;
        const flowRef =
            siteId === "flow" ? lookupFlowCardRef(assetKey, profileKey) : undefined;
        refKeys.push(assetKey);
        inputs.push({
            name: `${stem}.${ext}`,
            mime,
            base64,
            mediaKind: "image",
            ...(flowRef ? { flowRef, flowCardUrl: ref.id ? flowRef.cardUrl : flowRef.cardUrl } : {}),
        });
    }

    for (const vid of options?.videos || []) {
        refKeys.push(vid.storageKey || vid.id || vid.name || "video");
        inputs.push(await prepareUploadMediaItem(vid, "ref.mp4", "video/mp4", "video"));
    }
    for (const aud of options?.audios || []) {
        refKeys.push(aud.storageKey || aud.id || aud.name || "audio");
        inputs.push(await prepareUploadMediaItem(aud, "ref.mp3", "audio/mpeg", "audio"));
    }

    return { inputs, refKeys };
}

function sameOriginOrSiteUrl(currentUrl: string, targetUrl: string): boolean {
    try {
        const cur = new URL(currentUrl);
        const target = new URL(targetUrl);
        return cur.href === target.href;
    } catch {
        return false;
    }
}

async function executeUnifiedTask(opts: {
    kind: WebChannelCapability;
    modelValue: string;
    prompt: string;
    references: ReferenceImage[];
    rawParams: Record<string, unknown>;
    options?: WebRunOptions;
}): Promise<{ out: WebChannelRawOutput; model: WebModelMeta; siteId: WebSiteId; profileKey: string }> {
    const { kind, modelValue, prompt, references, rawParams, options } = opts;
    if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");

    const decoded = decodeWebChannelModel(modelValue);
    const model = getWebModelMeta(modelValue);
    if (!decoded || !model || model.capability !== kind) {
        throw new WebChannelError("UNSUPPORTED", `未知或不支持当前任务的网页渠道模型：${modelValue}`);
    }
    const siteId = decoded.siteId;
    const siteMeta = getWebSiteMeta(siteId)!;

    if (!isDesktopBrowserAvailable()) {
        throw new WebChannelError("NOT_ELECTRON", "网页渠道模型仅在 BlinkFlow 桌面端可用", siteId);
    }

    const store = useWebChannelStore.getState();
    const siteState = store.sites[siteId];
    if (!siteState?.enabled) {
        throw new WebChannelError(
            "SITE_DISABLED",
            `${siteMeta.name} 网页渠道已停用，请在「模型与接口 → 网页渠道」中开启`,
            siteId,
        );
    }

    const runCfg = webRunConfig(model, rawParams);
    const effectivePrompt = formatWebRunPrompt(siteId, prompt, model, runCfg);
    const basePrompt = formatWebRunBasePrompt(siteId, prompt, model);
    const needsUpscale =
        (kind === "image" && (runCfg.resolution === "2K" || runCfg.resolution === "4K")) ||
        (kind === "video" &&
            (runCfg.size === "1080p" || runCfg.size === "4K" || runCfg.size === "270p-gif"));
    const scriptTimeoutMs =
        kind === "video"
            ? 1_800_000
            : needsUpscale
              ? 180_000
              : 110_000;

    const runForProfile = async (profileKey: string): Promise<WebChannelRawOutput> => {
        return await webChannelQueue.enqueue(
            siteId,
            profileKey,
            async () => {
                const api = requireDesktopBrowser(siteId);
                const { inputs, refKeys } = await prepareUploadImages(
                    references,
                    siteId,
                    profileKey,
                    options,
                );
                const runTimeoutMs =
                    scriptTimeoutMs +
                    120_000 +
                    (siteId === "flow" ? 180_000 * inputs.length : inputs.length ? 90_000 : 0);

                const { tabId, created, currentUrl } = await ensureSiteTab(siteId, {
                    activate: false,
                    profileKey,
                });
                try {
                    await api.setTaskActive({ tabId, active: true }).catch(() => {});
                    let tabLoadedUrl = currentUrl;
                    if (created) {
                        await waitForPageReady(tabId, 20000, options?.signal);
                        const tabsAfter = await api.listTabs().catch(() => []);
                        tabLoadedUrl =
                            tabsAfter.find((t) => t.tabId === tabId)?.url || siteMeta.url;
                    }
                    const dailyName = dailyWebSessionName();
                    const cacheKey = `${profileKey}:${siteId}`;
                    const cached = dailySessionUrlCache.get(cacheKey);
                    const effectiveAutoNew =
                        Boolean(useWebChannelStore.getState().sites[siteId]?.autoNewChat) || runCfg.forceNewWebSession;
                    const canReuseLoadedPage = !effectiveAutoNew && cached && cached.day === dailyName && sameOriginOrSiteUrl(tabLoadedUrl, cached.url);
                    const initialPage: DailyPage | undefined =
                        canReuseLoadedPage
                            ? { action: "reuse", url: cached.url }
                            : undefined;

                    const runOnce = async (
                        fresh: boolean,
                        forceNavigate?: boolean,
                    ): Promise<WebChannelRawOutput> => {
                        options?.onStageChange?.("submitting");
                        const output = await runDailyWebPages(
                            siteId,
                            siteMeta.url,
                            async (page) => {
                                if (options?.signal?.aborted) {
                                    throw new DOMException("Aborted", "AbortError");
                                }
                                const navigate = forceNavigate ?? page.action !== "reuse";
                                if (fresh && !navigate) {
                                    await api.control({ tabId, action: "reload-hard" });
                                    await waitForPageReady(tabId, 20000, options?.signal);
                                } else if (navigate) {
                                    if (!sameOriginOrSiteUrl(tabLoadedUrl, page.url)) {
                                        await api.navigate({ tabId, url: page.url });
                                        await waitForPageReady(tabId, 20000, options?.signal);
                                        tabLoadedUrl = page.url;
                                    } else if (fresh) {
                                        await api.control({ tabId, action: "reload-hard" });
                                        await waitForPageReady(tabId, 20000, options?.signal);
                                    }
                                }
                                options?.onStageChange?.("generating");
                                return await runWebChannelScript(
                                    api,
                                    tabId,
                                    {
                                        siteId,
                                        kind: kind === "text" ? "chat" : kind,
                                        modelId: model.id,
                                        modelLabel: model.name,
                                        prompt: effectivePrompt,
                                        basePrompt,
                                        indexUrl: siteMeta.url,
                                        dailyName,
                                        dailyAccount: profileKey,
                                        dailyPage: page,
                                        ...runCfg,
                                        forceNewWebSession: effectiveAutoNew,
                                        background: runCfg.backgroundLabel,
                                        inputs,
                                        timeoutMs: scriptTimeoutMs,
                                        bridgeMode: "bridge",
                                    },
                                    runTimeoutMs,
                                    options?.signal,
                                    kind === "video" && options?.onTaskSubmitted
                                        ? (submitted) => {
                                              const handle = encodeWebVideoTaskHandle({
                                                  siteId,
                                                  profileKey,
                                                  modelValue,
                                                  prompt: effectivePrompt,
                                                  sessionUrl: submitted.sessionUrl,
                                                  seenVideos: submitted.seenVideos,
                                                  size: runCfg.size,
                                                  videoMode: runCfg.videoMode,
                                                  count: runCfg.count,
                                                  createdAt: Date.now(),
                                              });
                                              options.onTaskSubmitted?.(handle);
                                          }
                                        : undefined,
                                );
                            },
                            fresh ? undefined : initialPage,
                        );
                        if (
                            output.status === "ok" &&
                            output.dailySessionUrl &&
                            /^https?:\/\//i.test(output.dailySessionUrl) &&
                            !/^\/(?:chat\/local_|c\/local-)/i.test(
                                new URL(output.dailySessionUrl).pathname,
                            )
                        ) {
                            dailySessionUrlCache.set(cacheKey, {
                                day: dailyName,
                                url: output.dailySessionUrl,
                            });
                        }
                        if (siteId === "flow" && Array.isArray(output.inputRefs)) {
                            for (const ref of output.inputRefs) {
                                const key = refKeys[ref?.inputIndex];
                                if (
                                    key &&
                                    Number.isInteger(ref.inputIndex) &&
                                    /^https?:\/\//i.test(ref.cardUrl)
                                ) {
                                    inputs[ref.inputIndex] = {
                                        ...inputs[ref.inputIndex]!,
                                        flowRef: ref,
                                        flowCardUrl: ref.cardUrl,
                                    };
                                    rememberFlowCardRef(key, ref, profileKey);
                                }
                            }
                        }
                        return output;
                    };

                    let once = await runOnce(false);
                    if (
                        once.status === "needs-verify" &&
                        once.code === FLOW_UNUSUAL_ACTIVITY_CODE &&
                        !options?.signal?.aborted
                    ) {
                        once = await runOnce(true);
                        if (
                            once.status === "needs-verify" &&
                            once.code === FLOW_UNUSUAL_ACTIVITY_CODE
                        ) {
                            once = {
                                ...once,
                                message:
                                    "Google Flow 刷新标签页后仍提示「异常活动」（本次不计费）。请在项目浏览器里手动生成一张确认账号正常，或重新登录 Google 后再试",
                            };
                        }
                    } else if (
                        siteId === "yuanbao" &&
                        once.code === YUANBAO_STALE_BUNDLE_CODE &&
                        !options?.signal?.aborted
                    ) {
                        dailySessionUrlCache.delete(cacheKey);
                        once = await runOnce(true, false);
                        if (once.code === YUANBAO_STALE_BUNDLE_CODE) {
                            once = {
                                ...once,
                                message:
                                    "腾讯元宝硬刷新后仍提示「当前版本过低」，请在项目浏览器打开元宝标签页清除站点缓存并刷新后重试",
                            };
                        }
                    }

                    return once;
                } finally {
                    await api.setTaskActive({ tabId, active: false }).catch(() => {});
                }
            },
            options?.signal,
        );
    };

    const primaryAccount =
        selectDefaultAccountForSite(siteId, siteState) || getActiveAccount(siteState);
    let usedProfileKey = primaryAccount?.profileKey || getSiteProfileKey(siteId);
    let out = await runForProfile(usedProfileKey);

    const failure = accountStatusOfRunResult(out.status, out.message);
    if (!failure && out.status === "ok") {
        useWebChannelStore
            .getState()
            .setSiteLoginStatus(siteId, "logged-in", undefined, usedProfileKey, out.isMember);
        useWebChannelStore.getState().touchSiteLastUsed(siteId, usedProfileKey);
    } else if (failure) {
        useWebChannelStore
            .getState()
            .setSiteLoginStatus(siteId, failure, undefined, usedProfileKey, out.isMember);
        const latestSiteState = useWebChannelStore.getState().sites[siteId];
        if (latestSiteState?.autoRotate && !options?.signal?.aborted) {
            const nextAcc = selectRotationCandidateForSite(latestSiteState, usedProfileKey);
            if (nextAcc) {
                usedProfileKey = nextAcc.profileKey;
                out = await runForProfile(usedProfileKey);
                const retryFailure = accountStatusOfRunResult(out.status, out.message);
                if (retryFailure) {
                    useWebChannelStore
                        .getState()
                        .setSiteLoginStatus(siteId, retryFailure, undefined, usedProfileKey, out.isMember);
                } else if (out.status === "ok") {
                    useWebChannelStore
                        .getState()
                        .setSiteLoginStatus(siteId, "logged-in", undefined, usedProfileKey, out.isMember);
                    useWebChannelStore.getState().touchSiteLastUsed(siteId, usedProfileKey);
                }
            }
        }
    }

    if (out.dailyNotice) {
        console.warn("[网页渠道] 已收取生成结果，待恢复每日会话名称：", out.dailyNotice);
    }
    if (out.status === "needs-auth" || out.status === "needs-verify") {
        focusSiteTabForUser(siteId, usedProfileKey);
        throw new WebChannelError(
            out.status === "needs-verify" ? "NEEDS_VERIFICATION" : "NOT_LOGGED_IN",
            out.message || `请在项目浏览器的 ${siteMeta.name} 标签页完成登录或验证后重试`,
            siteId,
        );
    }
    if (out.status !== "ok") {
        throw new WebChannelError(
            "SITE_ERROR",
            out.message || `${siteMeta.name} 生成失败`,
            siteId,
        );
    }

    return { out, model, siteId, profileKey: usedProfileKey };
}

export async function runWebChannelImage(
    config: AiConfig,
    modelValue: string,
    prompt: string,
    references: ReferenceImage[],
    options?: WebRunOptions,
): Promise<Array<{ id: string; dataUrl: string }>> {
    const systemPrefix = config.systemPrompt?.trim() ? `${config.systemPrompt.trim()}\n\n` : "";
    const parsedPixel = parsePixelSize(config.size);
    const ratioParam =
        config.imageAspectRatio ||
        (parsedPixel ? inferMediaRatio(config.size) : config.size);
    const resolutionParam =
        config.imageResolution ||
        (parsedPixel ? inferMediaScale(config.size) : undefined);
    const { out, siteId, profileKey } = await executeUnifiedTask({
        kind: "image",
        modelValue,
        prompt: `${systemPrefix}${prompt.trim()}`.trim(),
        references,
        rawParams: {
            ratio: ratioParam,
            resolution: resolutionParam,
            imageFormat: config.imageFormat,
            count: Number(config.count) || undefined,
            quality: config.quality,
            background: config.imageBackground ?? (config.background || undefined),
            forceNewWebSession: options?.forceNewWebSession ?? config.forceNewWebSession,
        },
        options,
    });

    options?.onStageChange?.("fetching");
    const assets = out.assets || [];
    const results: Array<{ id: string; dataUrl: string }> = [];
    for (const item of assets) {
        let dataUrl = item.dataUrl || "";
        if (!dataUrl && item.url && /^https?:\/\//i.test(item.url)) {
            const fetched = await fetchMediaAsDataUrl(
                item.url,
                profileKey,
                item.mime || "image/png",
                siteId,
            );
            dataUrl = fetched.dataUrl;
        }
        if (dataUrl) {
            if (siteId === "yuanbao") {
                const edge = await measureDataUrlEdge(dataUrl);
                if (edge > 0 && edge < 512) {
                    throw new WebChannelError(
                        "SITE_ERROR",
                        "腾讯元宝：检测到低分辨率缩略图（<512px），已拦截写入画布，请重试",
                        siteId,
                    );
                }
            }
            if (siteId === "flow" && (item.cardUrl || item.url)) {
                rememberFlowCardRef(
                    `${siteId}-${results.length}`,
                    {
                        cardUrl: item.cardUrl || item.url || "",
                        ...(item.projectUrl ? { projectUrl: item.projectUrl } : {}),
                        ...(item.fromEndIndex !== undefined ? { fromEndIndex: item.fromEndIndex } : {}),
                        ...(prompt ? { prompt } : {}),
                    },
                    profileKey,
                );
            }
            results.push({ id: nanoid(8), dataUrl });
        }
    }
    if (!results.length) {
        throw new WebChannelError("SITE_ERROR", "网页端未返回可用的图片结果", siteId);
    }
    return results;
}

function flattenMessagesToPromptAndRefs(
    config: AiConfig,
    messages: AiTextMessage[],
    isChatGPT: boolean,
): { prompt: string; references: ReferenceImage[] } {
    const systemParts: string[] = [];
    const bodyParts: string[] = [];
    const references: ReferenceImage[] = [];

    const addSystem = (value: string) => {
        const text = isChatGPT ? value.replaceAll(PROMPT_COMPOSE_TEXT, CHATGPT_COMPOSE_PROMPT) : value;
        if (text && !systemParts.includes(text)) systemParts.push(text);
    };
    if (config.systemPrompt?.trim()) addSystem(config.systemPrompt.trim());

    for (const msg of messages) {
        if (msg.role === "system") {
            const text =
                typeof msg.content === "string"
                    ? msg.content.trim()
                    : msg.content
                          .filter((p) => p.type === "text")
                          .map((p) => p.text.trim())
                          .filter(Boolean)
                          .join("\n");
            addSystem(text);
            continue;
        }
        const prefix = msg.role === "assistant" ? "【上轮助手回复】\n" : "";
        if (typeof msg.content === "string") {
            if (msg.content.trim()) bodyParts.push(`${prefix}${msg.content.trim()}`);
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
            bodyParts.push(`${prefix}${itemTexts.join("\n")}`);
        }
    }

    const systemText = systemParts.join("\n\n").trim();
    const userText = bodyParts.join("\n\n").trim() || (references.length ? "请分析所附参考图片。" : "");
    const combined = systemText ? (userText ? `${systemText}\n\n${userText}` : systemText) : userText;
    return { prompt: combined, references };
}

export async function runWebChannelText(
    config: AiConfig,
    modelValue: string,
    messages: AiTextMessage[],
    onDelta: (text: string) => void,
    options?: WebRunOptions,
): Promise<string> {
    const isChatGPT = decodeWebChannelModel(modelValue)?.siteId === "chatgpt";
    const raw = flattenMessagesToPromptAndRefs(config, messages, isChatGPT);
    const hasComposeOrPreset =
        raw.prompt.includes(isChatGPT ? CHATGPT_COMPOSE_PROMPT : PROMPT_COMPOSE_TEXT) ||
        Object.values(DEFAULT_PRESET_TEXT).some((preset) => raw.prompt.includes(preset));
    const ensuredConfig = hasComposeOrPreset
        ? config
        : withWebComposeSystemPrompt(config, true, raw.prompt, raw.references.length);
    const { prompt, references } = hasComposeOrPreset
        ? raw
        : flattenMessagesToPromptAndRefs(ensuredConfig, messages, isChatGPT);
    const { out, siteId } = await executeUnifiedTask({
        kind: "text",
        modelValue,
        prompt,
        references,
        rawParams: {
            deepThinking: options?.deepThinking ?? config.deepThinking,
            smartSearch: options?.smartSearch ?? config.smartSearch,
            answerMode: options?.answerMode ?? config.answerMode,
            thinkingLevel:
                config.reasoningEffort && config.reasoningEffort !== "auto"
                    ? config.reasoningEffort
                    : undefined,
            forceNewWebSession: options?.forceNewWebSession ?? config.forceNewWebSession,
        },
        options,
    });

    const text = String(out.text || "").trim();
    if (!text) {
        throw new WebChannelError("SITE_ERROR", "网页端未返回有效文本回复", siteId);
    }
    options?.onStageChange?.("fetching");
    onDelta(text);
    return text;
}

async function resolveWebVideoAssets(
    assets: Array<{ url?: string; dataUrl?: string; mime?: string }> | undefined,
    profileKey: string,
    siteId: WebSiteId,
): Promise<Array<{ blob?: Blob; url?: string; mimeType?: string }>> {
    const out: Array<{ blob?: Blob; url?: string; mimeType?: string }> = [];
    for (const item of assets || []) {
        let dataUrl = item.dataUrl || "";
        let mimeType = item.mime || "video/mp4";
        if (!dataUrl && item.url && /^https?:\/\//i.test(item.url)) {
            const fetched = await fetchMediaAsDataUrl(
                item.url,
                profileKey,
                mimeType,
                siteId,
            );
            dataUrl = fetched.dataUrl;
            mimeType = fetched.mimeType || mimeType;
        }
        if (dataUrl) {
            const [, payload] = dataUrl.split(",");
            if (payload) {
                const bytes = base64ToBytes(payload);
                out.push({
                    blob: new Blob([bytes.slice().buffer], { type: mimeType }),
                    mimeType,
                });
                continue;
            }
        }
        if (item.url && /^https?:\/\//i.test(item.url)) {
            out.push({ url: item.url, mimeType });
        }
    }
    if (!out.length) {
        throw new WebChannelError("SITE_ERROR", "网页端未返回可用的视频产物", siteId);
    }
    return out;
}

export async function runWebChannelVideos(
    config: AiConfig,
    modelValue: string,
    prompt: string,
    references: ReferenceImage[],
    options?: WebRunOptions,
): Promise<Array<{ blob?: Blob; url?: string; mimeType?: string }>> {
    const parsedPixel = parsePixelSize(config.size);
    const videoRatioParam =
        config.imageAspectRatio ||
        (parsedPixel ? inferVideoRatio(config.size) : config.size);
    const { out, siteId, profileKey } = await executeUnifiedTask({
        kind: "video",
        modelValue,
        prompt: prompt.trim(),
        references,
        rawParams: {
            ratio: videoRatioParam,
            size: config.vquality,
            resolution: config.vquality,
            durationSec: Number(config.videoSeconds) || undefined,
            seconds: Number(config.videoSeconds) || undefined,
            videoMode: config.videoMode,
            count: Number(config.count) || 1,
            quality: config.quality,
            background: config.imageBackground ?? (config.background || undefined),
            forceNewWebSession: options?.forceNewWebSession ?? config.forceNewWebSession,
        },
        options,
    });

    options?.onStageChange?.("fetching");
    return resolveWebVideoAssets(out.assets, profileKey, siteId);
}

export async function runWebChannelVideo(
    config: AiConfig,
    modelValue: string,
    prompt: string,
    references: ReferenceImage[],
    options?: WebRunOptions,
): Promise<{ blob?: Blob; url?: string; mimeType?: string }> {
    const list = await runWebChannelVideos(config, modelValue, prompt, references, options);
    return list[0];
}

export async function pollExistingWebChannelVideo(
    taskId: string,
    options?: WebRunOptions,
): Promise<{ blob?: Blob; url?: string; mimeType?: string }> {
    const handle = decodeWebVideoTaskHandle(taskId);
    if (!handle) {
        throw new WebChannelError("UNSUPPORTED", "网页视频任务句柄无效或已损坏，请重新生成");
    }
    const { siteId, profileKey, modelValue } = handle;
    const siteMeta = getWebSiteMeta(siteId);
    const decoded = decodeWebChannelModel(modelValue);
    const model = getWebModelMeta(modelValue);
    if (!siteMeta || !decoded || !model || model.capability !== "video") {
        throw new WebChannelError("UNSUPPORTED", `不支持恢复的网页视频模型：${modelValue}`, siteId);
    }
    const storeState = useWebChannelStore.getState();
    if (!storeState.sites[siteId]?.enabled) {
        throw new WebChannelError(
            "SITE_DISABLED",
            `${siteMeta.name} 网页渠道已停用，请在「模型与接口 → 网页渠道」中开启`,
            siteId,
        );
    }

    const out = await webChannelQueue.enqueue(
        siteId,
        profileKey,
        async () => {
            const api = requireDesktopBrowser(siteId);
            const { tabId, created, currentUrl } = await ensureSiteTab(siteId, {
                activate: false,
                url: handle.sessionUrl,
                profileKey,
            });
            try {
                await api.setTaskActive({ tabId, active: true }).catch(() => {});
                let loadedUrl = currentUrl;
                if (created) {
                    await waitForPageReady(tabId, 20000, options?.signal);
                    const tabsAfter = await api.listTabs().catch(() => []);
                    loadedUrl = tabsAfter.find((t) => t.tabId === tabId)?.url || handle.sessionUrl;
                }
                if (!sameOriginOrSiteUrl(loadedUrl, handle.sessionUrl)) {
                    await api.navigate({ tabId, url: handle.sessionUrl });
                    await waitForPageReady(tabId, 20000, options?.signal);
                }
                options?.onStageChange?.("generating");
                return await runWebChannelScript(
                    api,
                    tabId,
                    {
                        siteId,
                        kind: "video",
                        mode: "collect-existing",
                        existingTask: {
                            sessionUrl: handle.sessionUrl,
                            seenVideos: handle.seenVideos,
                        },
                        modelId: model.id,
                        modelLabel: model.name,
                        prompt: handle.prompt,
                        indexUrl: siteMeta.url,
                        size: handle.size,
                        videoMode: handle.videoMode,
                        count: handle.count || 1,
                        inputs: [],
                        timeoutMs: 1_800_000,
                        bridgeMode: "bridge",
                    },
                    1_920_000,
                    options?.signal,
                );
            } finally {
                await api.setTaskActive({ tabId, active: false }).catch(() => {});
            }
        },
        options?.signal,
    );

    if (out.status === "needs-auth" || out.status === "needs-verify") {
        focusSiteTabForUser(siteId, profileKey);
        throw new WebChannelError(
            out.status === "needs-verify" ? "NEEDS_VERIFICATION" : "NOT_LOGGED_IN",
            out.message || `请在项目浏览器的 ${siteMeta.name} 标签页完成登录或验证后重试`,
            siteId,
        );
    }
    if (out.status !== "ok") {
        throw new WebChannelError("SITE_ERROR", out.message || `${siteMeta.name} 视频获取失败`, siteId);
    }
    options?.onStageChange?.("fetching");
    const list = await resolveWebVideoAssets(out.assets, profileKey, siteId);
    return list[0];
}
