import { create } from "zustand";
import { persist } from "zustand/middleware";

import {
    decodeWebChannelModel,
    getWebModelMeta,
    getWebModelsBySite,
    WEB_SITES,
} from "@/services/web-channels/catalog";
import type {
    CustomBrowserBookmark,
    SearchEngineId,
    WebBrowserBounds,
    WebBrowserTabSnapshot,
    WebLoginStatus,
    WebSiteId,
} from "@/services/web-channels/types";

export const WEB_CHANNEL_STORE_KEY = "infinite-canvas:web_channel_store";
export const BROWSER_START_TAB_ID = "__start__";

export const WEB_ACCOUNT_STATUS_LABEL: Record<WebLoginStatus, string> = {
    "logged-in": "已登录",
    "logged-out": "未登录",
    "needs-verify": "需验证",
    quota: "额度用完",
    unknown: "未知",
};

export type WebAccountEntry = {
    profileKey: string;
    label: string;
    nameSource?: "auto" | "user";
    enabled?: boolean;
    status: WebLoginStatus;
    accountHint?: string;
    isMember?: boolean;
    lastCheckedAt?: number;
    lastUsedAt?: number;
};

export type WebSiteStoreState = {
    enabled: boolean;
    /** Default false: reuse daily session (or open dialog); true: force new conversation each run. */
    autoNewChat: boolean;
    /** Rotate to next logged-in account when default account hits quota/verify/logout. */
    autoRotate: boolean;
    activeProfileKey: string;
    accounts: WebAccountEntry[];
};

export type BrowserTabItem = {
    tabId: string;
    siteId?: WebSiteId;
    profileKey: string;
    url: string;
    title: string;
    loading: boolean;
    canGoBack: boolean;
    canGoForward: boolean;
    zoomFactor: number;
    activeTasks: number;
};

const KEY_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

function newProfileKey(siteId: WebSiteId): string {
    let suffix = "";
    for (let i = 0; i < 8; i += 1) {
        suffix += KEY_CHARS[Math.floor(Math.random() * KEY_CHARS.length) % KEY_CHARS.length];
    }
    return `${siteId}-${suffix}`;
}

function nextAccountLabel(accounts: readonly WebAccountEntry[]): string {
    const used = new Set(accounts.map((a) => a.label));
    let n = accounts.length + 1;
    while (used.has(`账号 ${n}`)) n += 1;
    return `账号 ${n}`;
}

export function isSharedDefaultProfile(siteId: WebSiteId, profileKey: string): boolean {
    return profileKey === `${siteId}-default` || profileKey === "default";
}

function createDefaultSiteState(siteId: WebSiteId): WebSiteStoreState {
    const defaultProfileKey = `${siteId}-default`;
    return {
        enabled: true,
        autoNewChat: false,
        autoRotate: false,
        activeProfileKey: defaultProfileKey,
        accounts: [
            {
                profileKey: defaultProfileKey,
                label: "账号 1",
                nameSource: "auto",
                enabled: true,
                status: "unknown",
            },
        ],
    };
}

function createDefaultSites(): Record<WebSiteId, WebSiteStoreState> {
    return Object.fromEntries(
        WEB_SITES.map((site) => [site.id, createDefaultSiteState(site.id)]),
    ) as Record<WebSiteId, WebSiteStoreState>;
}

const DEFAULT_BROWSER_BOUNDS: WebBrowserBounds = {
    x: 140,
    y: 74,
    width: 1280,
    height: 760,
};

type WebChannelStore = {
    sites: Record<WebSiteId, WebSiteStoreState>;
    searchEngine: SearchEngineId;
    customBookmarks: CustomBrowserBookmark[];
    browserOpen: boolean;
    browserMaximized: boolean;
    browserBounds: WebBrowserBounds;
    browserBoundsCustomized: boolean;
    tabs: BrowserTabItem[];
    activeTabId: string;
    pendingSiteOpen: { siteId: WebSiteId; profileKey?: string; nonce: number } | null;
    pendingUrlOpen: { url: string; title?: string; nonce: number } | null;

    openBrowser: (siteId?: WebSiteId, profileKey?: string) => void;
    openBrowserUrl: (url: string, title?: string) => void;
    closeBrowser: () => void;
    clearPendingSiteOpen: (nonce: number) => void;
    clearPendingUrlOpen: (nonce: number) => void;
    setSearchEngine: (engine: SearchEngineId) => void;
    addCustomBookmark: (title: string, url: string) => void;
    removeCustomBookmark: (id: string) => void;
    setBrowserMaximized: (maximized: boolean) => void;
    setBrowserBounds: (bounds: WebBrowserBounds) => void;

    setSiteEnabled: (siteId: WebSiteId, enabled: boolean) => void;
    setSiteAutoNewChat: (siteId: WebSiteId, autoNewChat: boolean) => void;
    setSiteAutoRotate: (siteId: WebSiteId, autoRotate: boolean) => void;
    setSiteLoginStatus: (
        siteId: WebSiteId,
        status: WebLoginStatus,
        accountHint?: string,
        profileKey?: string,
        isMember?: boolean,
    ) => void;
    touchSiteLastUsed: (siteId: WebSiteId, profileKey?: string) => void;

    addSiteAccount: (siteId: WebSiteId, label?: string) => WebAccountEntry;
    removeSiteAccount: (siteId: WebSiteId, profileKey: string) => void;
    setActiveProfile: (siteId: WebSiteId, profileKey: string) => void;
    setAccountEnabled: (siteId: WebSiteId, profileKey: string, enabled: boolean) => void;
    renameAccount: (siteId: WebSiteId, profileKey: string, label: string) => void;

    upsertTab: (tab: BrowserTabItem) => void;
    patchTabFromSnapshot: (snapshot: WebBrowserTabSnapshot) => void;
    removeTab: (tabId: string) => void;
    setActiveTabId: (tabId: string) => void;
};

export const useWebChannelStore = create<WebChannelStore>()(
    persist(
        (set, get) => ({
            sites: createDefaultSites(),
            searchEngine: "bing" as SearchEngineId,
            customBookmarks: [],
            browserOpen: false,
            browserMaximized: false,
            browserBounds: DEFAULT_BROWSER_BOUNDS,
            browserBoundsCustomized: false,
            tabs: [],
            activeTabId: BROWSER_START_TAB_ID,
            pendingSiteOpen: null,
            pendingUrlOpen: null,

            openBrowser: (siteId, profileKey) =>
                set((state) => {
                    if (!siteId) {
                        return { browserOpen: true };
                    }
                    const targetProfile =
                        profileKey ||
                        state.sites[siteId]?.activeProfileKey ||
                        `${siteId}-default`;
                    const existingTab =
                        state.tabs.find(
                            (tab) => tab.siteId === siteId && tab.profileKey === targetProfile,
                        ) || (!profileKey ? state.tabs.find((tab) => tab.siteId === siteId) : undefined);
                    if (existingTab) {
                        return {
                            browserOpen: true,
                            activeTabId: existingTab.tabId,
                            pendingSiteOpen: null,
                        };
                    }
                    return {
                        browserOpen: true,
                        pendingSiteOpen: {
                            siteId,
                            profileKey: targetProfile,
                            nonce: Date.now() + Math.random(),
                        },
                    };
                }),

            openBrowserUrl: (url, title) =>
                set({
                    browserOpen: true,
                    pendingUrlOpen: { url, title, nonce: Date.now() + Math.random() },
                }),

            closeBrowser: () => set({ browserOpen: false }),

            clearPendingSiteOpen: (nonce) =>
                set((state) =>
                    state.pendingSiteOpen?.nonce === nonce ? { pendingSiteOpen: null } : state,
                ),

            clearPendingUrlOpen: (nonce) =>
                set((state) =>
                    state.pendingUrlOpen?.nonce === nonce ? { pendingUrlOpen: null } : state,
                ),

            setSearchEngine: (searchEngine) => set({ searchEngine }),

            addCustomBookmark: (title, url) =>
                set((state) => {
                    const cleanUrl = url.trim();
                    if (!cleanUrl) return state;
                    const cleanTitle =
                        title.trim() ||
                        (() => {
                            try {
                                return new URL(cleanUrl).hostname;
                            } catch {
                                return cleanUrl;
                            }
                        })();
                    if (state.customBookmarks.some((b) => b.url === cleanUrl)) return state;
                    return {
                        customBookmarks: [
                            ...state.customBookmarks,
                            {
                                id: `bm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                                title: cleanTitle,
                                url: cleanUrl,
                            },
                        ],
                    };
                }),

            removeCustomBookmark: (id) =>
                set((state) => ({
                    customBookmarks: state.customBookmarks.filter((b) => b.id !== id),
                })),

            setBrowserMaximized: (browserMaximized) => set({ browserMaximized }),

            setBrowserBounds: (browserBounds) => set({ browserBounds, browserBoundsCustomized: true }),

            setSiteEnabled: (siteId, enabled) =>
                set((state) => {
                    const current = state.sites[siteId] || createDefaultSiteState(siteId);
                    return {
                        sites: {
                            ...state.sites,
                            [siteId]: { ...current, enabled },
                        },
                    };
                }),

            setSiteAutoNewChat: (siteId, autoNewChat) =>
                set((state) => {
                    const current = state.sites[siteId] || createDefaultSiteState(siteId);
                    return {
                        sites: {
                            ...state.sites,
                            [siteId]: { ...current, autoNewChat },
                        },
                    };
                }),

            setSiteAutoRotate: (siteId, autoRotate) =>
                set((state) => {
                    const current = state.sites[siteId] || createDefaultSiteState(siteId);
                    return {
                        sites: {
                            ...state.sites,
                            [siteId]: { ...current, autoRotate },
                        },
                    };
                }),

            setSiteLoginStatus: (siteId, status, accountHint, profileKey, isMember) =>
                set((state) => {
                    const current = state.sites[siteId] || createDefaultSiteState(siteId);
                    const targetKey = profileKey || current.activeProfileKey;
                    const accounts = current.accounts.map((acc) =>
                        acc.profileKey === targetKey
                            ? {
                                  ...acc,
                                  status,
                                  accountHint:
                                      accountHint !== undefined ? accountHint : acc.accountHint,
                                  isMember:
                                      status === "logged-out"
                                          ? false
                                          : isMember !== undefined
                                            ? isMember
                                            : acc.isMember,
                                  lastCheckedAt: Date.now(),
                              }
                            : acc,
                    );
                    return {
                        sites: {
                            ...state.sites,
                            [siteId]: { ...current, accounts },
                        },
                    };
                }),

            touchSiteLastUsed: (siteId, profileKey) =>
                set((state) => {
                    const current = state.sites[siteId] || createDefaultSiteState(siteId);
                    const targetKey = profileKey || current.activeProfileKey;
                    const accounts = current.accounts.map((acc) =>
                        acc.profileKey === targetKey
                            ? { ...acc, lastUsedAt: Date.now() }
                            : acc,
                    );
                    return {
                        sites: {
                            ...state.sites,
                            [siteId]: { ...current, accounts },
                        },
                    };
                }),

            addSiteAccount: (siteId, label) => {
                const current = get().sites[siteId] || createDefaultSiteState(siteId);
                const nextAcc: WebAccountEntry = {
                    profileKey: newProfileKey(siteId),
                    label: label?.trim() || nextAccountLabel(current.accounts),
                    nameSource: label?.trim() ? "user" : "auto",
                    enabled: true,
                    status: "unknown",
                };
                set((state) => {
                    const siteState = state.sites[siteId] || createDefaultSiteState(siteId);
                    return {
                        sites: {
                            ...state.sites,
                            [siteId]: {
                                ...siteState,
                                accounts: [...siteState.accounts, nextAcc],
                            },
                        },
                    };
                });
                return nextAcc;
            },

            removeSiteAccount: (siteId, profileKey) =>
                set((state) => {
                    const current = state.sites[siteId] || createDefaultSiteState(siteId);
                    const remaining = current.accounts.filter((a) => a.profileKey !== profileKey);
                    const nextAccounts =
                        remaining.length > 0 ? remaining : createDefaultSiteState(siteId).accounts;
                    const activeExists = nextAccounts.some(
                        (a) => a.profileKey === current.activeProfileKey,
                    );
                    const nextActive = activeExists
                        ? current.activeProfileKey
                        : (nextAccounts.find((a) => a.enabled !== false) ?? nextAccounts[0])
                              .profileKey;
                    return {
                        sites: {
                            ...state.sites,
                            [siteId]: {
                                ...current,
                                accounts: nextAccounts,
                                activeProfileKey: nextActive,
                            },
                        },
                    };
                }),

            setActiveProfile: (siteId, profileKey) =>
                set((state) => {
                    const current = state.sites[siteId] || createDefaultSiteState(siteId);
                    if (!current.accounts.some((a) => a.profileKey === profileKey)) return state;
                    return {
                        sites: {
                            ...state.sites,
                            [siteId]: { ...current, activeProfileKey: profileKey },
                        },
                    };
                }),

            setAccountEnabled: (siteId, profileKey, enabled) =>
                set((state) => {
                    const current = state.sites[siteId] || createDefaultSiteState(siteId);
                    const accounts = current.accounts.map((a) =>
                        a.profileKey === profileKey ? { ...a, enabled } : a,
                    );
                    return {
                        sites: {
                            ...state.sites,
                            [siteId]: { ...current, accounts },
                        },
                    };
                }),

            renameAccount: (siteId, profileKey, label) =>
                set((state) => {
                    const current = state.sites[siteId] || createDefaultSiteState(siteId);
                    const trimmed = label.trim();
                    if (!trimmed) return state;
                    const accounts = current.accounts.map((a) =>
                        a.profileKey === profileKey
                            ? { ...a, label: trimmed, nameSource: "user" as const }
                            : a,
                    );
                    return {
                        sites: {
                            ...state.sites,
                            [siteId]: { ...current, accounts },
                        },
                    };
                }),

            upsertTab: (tab) =>
                set((state) => {
                    const idx = state.tabs.findIndex((item) => item.tabId === tab.tabId);
                    const tabs =
                        idx >= 0
                            ? state.tabs.map((item, i) => (i === idx ? { ...item, ...tab } : item))
                            : [...state.tabs, tab];
                    return { tabs };
                }),

            patchTabFromSnapshot: (snapshot) =>
                set((state) => {
                    const idx = state.tabs.findIndex((item) => item.tabId === snapshot.tabId);
                    const nextTab: BrowserTabItem = {
                        tabId: snapshot.tabId,
                        siteId: (snapshot.siteId || undefined) as WebSiteId | undefined,
                        profileKey: snapshot.profileKey,
                        url: snapshot.url,
                        title: snapshot.title || snapshot.url || "新标签页",
                        loading: snapshot.loading,
                        canGoBack: snapshot.canGoBack,
                        canGoForward: snapshot.canGoForward,
                        zoomFactor: snapshot.zoomFactor || 1,
                        activeTasks: snapshot.activeTasks || 0,
                    };
                    const tabs =
                        idx >= 0
                            ? state.tabs.map((item, i) =>
                                  i === idx ? { ...item, ...nextTab } : item,
                              )
                            : [...state.tabs, nextTab];
                    return { tabs };
                }),

            removeTab: (tabId) =>
                set((state) => {
                    const tabs = state.tabs.filter((item) => item.tabId !== tabId);
                    const activeTabId =
                        state.activeTabId === tabId
                            ? tabs[tabs.length - 1]?.tabId || BROWSER_START_TAB_ID
                            : state.activeTabId;
                    return { tabs, activeTabId };
                }),

            setActiveTabId: (activeTabId) => set({ activeTabId }),
        }),
        {
            name: WEB_CHANNEL_STORE_KEY,
            partialize: (state) => ({
                sites: state.sites,
                searchEngine: state.searchEngine,
                customBookmarks: state.customBookmarks,
                browserBounds: state.browserBounds,
                browserBoundsCustomized: state.browserBoundsCustomized,
            }),
            merge: (persisted, current) => {
                const raw = (persisted || {}) as Partial<WebChannelStore>;
                const defaults = createDefaultSites();
                const mergedSites = { ...defaults };
                if (raw.sites && typeof raw.sites === "object") {
                    for (const site of WEB_SITES) {
                        const saved = raw.sites[site.id];
                        if (saved) {
                            const accounts =
                                Array.isArray(saved.accounts) && saved.accounts.length > 0
                                    ? saved.accounts.map((acc) => ({
                                          ...acc,
                                          enabled: acc.enabled !== false,
                                          nameSource: acc.nameSource || "auto",
                                      }))
                                    : defaults[site.id].accounts;
                            mergedSites[site.id] = {
                                ...defaults[site.id],
                                ...saved,
                                autoRotate: Boolean(saved.autoRotate),
                                activeProfileKey:
                                    saved.activeProfileKey &&
                                    accounts.some((a) => a.profileKey === saved.activeProfileKey)
                                        ? saved.activeProfileKey
                                        : accounts[0].profileKey,
                                accounts,
                            };
                        }
                    }
                }
                return {
                    ...current,
                    sites: mergedSites,
                    searchEngine: raw.searchEngine || current.searchEngine,
                    customBookmarks: Array.isArray(raw.customBookmarks)
                        ? raw.customBookmarks
                        : current.customBookmarks,
                    browserBounds: raw.browserBounds || current.browserBounds,
                    browserBoundsCustomized: Boolean(raw.browserBoundsCustomized),
                };
            },
        },
    ),
);

export function getActiveAccount(
    siteState: WebSiteStoreState | undefined,
): WebAccountEntry | undefined {
    if (!siteState) return undefined;
    return (
        siteState.accounts.find((acc) => acc.profileKey === siteState.activeProfileKey) ||
        siteState.accounts[0]
    );
}

/** 选定当前站点应当执行任务的默认可用账号（支持启用中的已登录账号及共享账号1的首次探测）。 */
export function selectDefaultAccountForSite(
    siteId: WebSiteId,
    siteState: WebSiteStoreState | undefined,
): WebAccountEntry | undefined {
    if (!siteState) return undefined;
    const eligible = siteState.accounts.filter(
        (acc) =>
            acc.enabled !== false &&
            (acc.status === "logged-in" ||
                (acc.status === "unknown" && isSharedDefaultProfile(siteId, acc.profileKey))),
    );
    return (
        eligible.find((acc) => acc.profileKey === siteState.activeProfileKey) ||
        eligible[0]
    );
}

/** 自动换号候选：同站启用且状态「已登录」、按账号列表环形轮换，排除失败账号。 */
export function selectRotationCandidateForSite(
    siteState: WebSiteStoreState | undefined,
    currentProfileKey: string,
    exclude: readonly string[] = [],
): WebAccountEntry | undefined {
    if (!siteState) return undefined;
    const list = siteState.accounts;
    if (list.length <= 1) return undefined;
    const start = Math.max(
        0,
        list.findIndex((a) => a.profileKey === currentProfileKey),
    );
    for (let step = 1; step <= list.length; step += 1) {
        const cand = list[(start + step) % list.length];
        if (!cand || cand.profileKey === currentProfileKey || exclude.includes(cand.profileKey)) {
            continue;
        }
        if (cand.enabled !== false && cand.status === "logged-in") return cand;
    }
    return undefined;
}

const QUOTA_PATTERN =
    /额度|配额|次数(?:已)?(?:用完|用尽|耗尽)|积分不足|点数不足|credits?\s*(?:exhausted|used up|left:?\s*0)|out of credits|quota|usage limit|limit reached/i;

export function accountStatusOfRunResult(
    status: string,
    message?: string,
): Exclude<WebLoginStatus, "unknown" | "logged-in"> | null {
    if (status === "needs-auth") return "logged-out";
    if (status === "needs-verify") return "needs-verify";
    if (status === "error" && message && QUOTA_PATTERN.test(message)) return "quota";
    return null;
}

export function isWebSiteLoggedIn(
    siteId: WebSiteId,
    sites = useWebChannelStore.getState().sites,
): boolean {
    const state = sites[siteId];
    if (!state?.enabled) return false;
    const active = getActiveAccount(state);
    if (active?.enabled !== false && active?.status === "logged-in") return true;
    return state.accounts.some((acc) => acc.enabled !== false && acc.status === "logged-in");
}

export function isWebModelReady(
    encodedModel: string,
    sites = useWebChannelStore.getState().sites,
): boolean {
    const decoded = decodeWebChannelModel(encodedModel);
    if (!decoded) return false;
    if (!getWebModelMeta(encodedModel)) return false;
    return isWebSiteLoggedIn(decoded.siteId, sites);
}

export function selectableWebModelsByCapability(
    capability?: string,
    sites = useWebChannelStore.getState().sites,
): string[] {
    if (capability === "audio") return [];
    const results: string[] = [];
    for (const site of WEB_SITES) {
        if (!isWebSiteLoggedIn(site.id, sites)) continue;
        for (const model of getWebModelsBySite(site.id, capability)) {
            results.push(model.encodedId);
        }
    }
    return results;
}
