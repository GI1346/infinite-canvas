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

export type WebAccountEntry = {
    profileKey: string;
    label: string;
    status: WebLoginStatus;
    accountHint?: string;
    lastCheckedAt?: number;
    lastUsedAt?: number;
};

export type WebSiteStoreState = {
    enabled: boolean;
    /** Default false: reuse currently open dialog in that site's tab (with pre-submit snapshot). */
    autoNewChat: boolean;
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

function createDefaultSiteState(siteId: WebSiteId): WebSiteStoreState {
    const defaultProfileKey = `${siteId}-default`;
    return {
        enabled: true,
        autoNewChat: false,
        activeProfileKey: defaultProfileKey,
        accounts: [
            {
                profileKey: defaultProfileKey,
                label: "账号 1",
                status: "unknown",
            },
        ],
    };
}

function createDefaultSites(): Record<WebSiteId, WebSiteStoreState> {
    return Object.fromEntries(WEB_SITES.map((site) => [site.id, createDefaultSiteState(site.id)])) as Record<
        WebSiteId,
        WebSiteStoreState
    >;
}

const DEFAULT_BROWSER_BOUNDS: WebBrowserBounds = {
    x: 68,
    y: 68,
    width: 1060,
    height: 700,
};

type WebChannelStore = {
    sites: Record<WebSiteId, WebSiteStoreState>;
    searchEngine: SearchEngineId;
    customBookmarks: CustomBrowserBookmark[];
    browserOpen: boolean;
    browserMaximized: boolean;
    browserBounds: WebBrowserBounds;
    tabs: BrowserTabItem[];
    activeTabId: string;
    /** Pending site open request consumed by CanvasBrowserLayer when browser mounts or opens. */
    pendingSiteOpen: { siteId: WebSiteId; nonce: number } | null;
    /** Pending custom URL/search open request consumed by CanvasBrowserLayer. */
    pendingUrlOpen: { url: string; title?: string; nonce: number } | null;

    openBrowser: (siteId?: WebSiteId) => void;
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
    setSiteLoginStatus: (siteId: WebSiteId, status: WebLoginStatus, accountHint?: string) => void;
    touchSiteLastUsed: (siteId: WebSiteId) => void;

    upsertTab: (tab: BrowserTabItem) => void;
    patchTabFromSnapshot: (snapshot: WebBrowserTabSnapshot) => void;
    removeTab: (tabId: string) => void;
    setActiveTabId: (tabId: string) => void;
};

export const useWebChannelStore = create<WebChannelStore>()(
    persist(
        (set) => ({
            sites: createDefaultSites(),
            searchEngine: "bing" as SearchEngineId,
            customBookmarks: [],
            browserOpen: false,
            browserMaximized: false,
            browserBounds: DEFAULT_BROWSER_BOUNDS,
            tabs: [],
            activeTabId: BROWSER_START_TAB_ID,
            pendingSiteOpen: null,
            pendingUrlOpen: null,

            openBrowser: (siteId) =>
                set((state) => {
                    if (!siteId) {
                        return { browserOpen: true };
                    }
                    const existingTab = state.tabs.find((tab) => tab.siteId === siteId);
                    if (existingTab) {
                        return {
                            browserOpen: true,
                            activeTabId: existingTab.tabId,
                            pendingSiteOpen: null,
                        };
                    }
                    return {
                        browserOpen: true,
                        pendingSiteOpen: { siteId, nonce: Date.now() + Math.random() },
                    };
                }),

            openBrowserUrl: (url, title) =>
                set({
                    browserOpen: true,
                    pendingUrlOpen: { url, title, nonce: Date.now() + Math.random() },
                }),

            closeBrowser: () => set({ browserOpen: false }),

            clearPendingSiteOpen: (nonce) =>
                set((state) => (state.pendingSiteOpen?.nonce === nonce ? { pendingSiteOpen: null } : state)),

            clearPendingUrlOpen: (nonce) =>
                set((state) => (state.pendingUrlOpen?.nonce === nonce ? { pendingUrlOpen: null } : state)),

            setSearchEngine: (searchEngine) => set({ searchEngine }),

            addCustomBookmark: (title, url) =>
                set((state) => {
                    const cleanUrl = url.trim();
                    if (!cleanUrl) return state;
                    const cleanTitle = title.trim() || (() => {
                        try { return new URL(cleanUrl).hostname; } catch { return cleanUrl; }
                    })();
                    if (state.customBookmarks.some((b) => b.url === cleanUrl)) return state;
                    return {
                        customBookmarks: [
                            ...state.customBookmarks,
                            { id: `bm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, title: cleanTitle, url: cleanUrl },
                        ],
                    };
                }),

            removeCustomBookmark: (id) =>
                set((state) => ({
                    customBookmarks: state.customBookmarks.filter((b) => b.id !== id),
                })),

            setBrowserMaximized: (browserMaximized) => set({ browserMaximized }),

            setBrowserBounds: (browserBounds) => set({ browserBounds }),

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

            setSiteLoginStatus: (siteId, status, accountHint) =>
                set((state) => {
                    const current = state.sites[siteId] || createDefaultSiteState(siteId);
                    const accounts = current.accounts.map((acc) =>
                        acc.profileKey === current.activeProfileKey
                            ? {
                                  ...acc,
                                  status,
                                  accountHint: accountHint !== undefined ? accountHint : acc.accountHint,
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

            touchSiteLastUsed: (siteId) =>
                set((state) => {
                    const current = state.sites[siteId] || createDefaultSiteState(siteId);
                    const accounts = current.accounts.map((acc) =>
                        acc.profileKey === current.activeProfileKey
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

            upsertTab: (tab) =>
                set((state) => {
                    const idx = state.tabs.findIndex((item) => item.tabId === tab.tabId);
                    const tabs = idx >= 0 ? state.tabs.map((item, i) => (i === idx ? { ...item, ...tab } : item)) : [...state.tabs, tab];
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
                    const tabs = idx >= 0 ? state.tabs.map((item, i) => (i === idx ? { ...item, ...nextTab } : item)) : [...state.tabs, nextTab];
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
            }),
            merge: (persisted, current) => {
                const raw = (persisted || {}) as Partial<WebChannelStore>;
                const defaults = createDefaultSites();
                const mergedSites = { ...defaults };
                if (raw.sites && typeof raw.sites === "object") {
                    for (const site of WEB_SITES) {
                        const saved = raw.sites[site.id];
                        if (saved) {
                            mergedSites[site.id] = {
                                ...defaults[site.id],
                                ...saved,
                                activeProfileKey: saved.activeProfileKey || defaults[site.id].activeProfileKey,
                                accounts:
                                    Array.isArray(saved.accounts) && saved.accounts.length > 0
                                        ? saved.accounts
                                        : defaults[site.id].accounts,
                            };
                        }
                    }
                }
                return {
                    ...current,
                    sites: mergedSites,
                    searchEngine: raw.searchEngine || current.searchEngine,
                    customBookmarks: Array.isArray(raw.customBookmarks) ? raw.customBookmarks : current.customBookmarks,
                    browserBounds: raw.browserBounds || current.browserBounds,
                };
            },
        },
    ),
);

export function getActiveAccount(siteState: WebSiteStoreState | undefined): WebAccountEntry | undefined {
    if (!siteState) return undefined;
    return siteState.accounts.find((acc) => acc.profileKey === siteState.activeProfileKey) || siteState.accounts[0];
}

export function isWebSiteLoggedIn(siteId: WebSiteId, sites = useWebChannelStore.getState().sites): boolean {
    const state = sites[siteId];
    if (!state?.enabled) return false;
    const acc = getActiveAccount(state);
    return acc?.status === "logged-in";
}

export function isWebModelReady(encodedModel: string, sites = useWebChannelStore.getState().sites): boolean {
    const decoded = decodeWebChannelModel(encodedModel);
    if (!decoded) return false;
    if (!getWebModelMeta(encodedModel)) return false;
    return isWebSiteLoggedIn(decoded.siteId, sites);
}

export function selectableWebModelsByCapability(capability?: string, sites = useWebChannelStore.getState().sites): string[] {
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
