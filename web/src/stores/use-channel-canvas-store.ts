import { create } from "zustand";

import { CHANNEL_SITES } from "@/lib/channel-canvas/model-catalog";
import { useCanvasAssistantStore } from "@/stores/use-canvas-assistant-store";
import type {
    AccountTier,
    ChannelProfileSlot,
    ChannelSiteId,
    ChannelWebviewBridgeAPI,
    SessionHealthStatus,
} from "@/types/channel-canvas";

const STORAGE_KEY = "blinkflow.channelDock.v2";
export const CHANNEL_DOCK_MIN_WIDTH = 360;
export const CHANNEL_DOCK_MAX_VIEWPORT_RATIO = 0.72;
export const CHANNEL_DOCK_DEFAULT_WIDTH = 460;

const DEFAULT_PROFILES: ChannelProfileSlot[] = [
    { profileId: "profile_gemini_default", site: "gemini", label: "Gemini 默认账号", tier: "free", health: "unknown" },
    { profileId: "profile_flow_default", site: "flow", label: "Flow 默认账号", tier: "free", health: "unknown" },
    { profileId: "profile_doubao_default", site: "doubao", label: "豆包默认账号", tier: "free", health: "unknown" },
    { profileId: "profile_libtv_default", site: "libtv", label: "LibTV 默认账号", tier: "free", health: "unknown" },
];

const DEFAULT_ACTIVE_PROFILE_BY_SITE: Record<ChannelSiteId, string> = {
    gemini: "profile_gemini_default",
    flow: "profile_flow_default",
    doubao: "profile_doubao_default",
    libtv: "profile_libtv_default",
};

export function clampChannelDockWidth(width: number, viewportWidth?: number): number {
    const vp = viewportWidth ?? (typeof window !== "undefined" ? window.innerWidth : 1440);
    const maxWidth = Math.max(CHANNEL_DOCK_MIN_WIDTH, Math.floor(vp * CHANNEL_DOCK_MAX_VIEWPORT_RATIO));
    return Math.max(CHANNEL_DOCK_MIN_WIDTH, Math.min(maxWidth, Math.round(width)));
}

interface PersistedDockState {
    dockWidth?: number;
    activeSite?: ChannelSiteId;
    profiles?: ChannelProfileSlot[];
    activeProfileBySite?: Record<ChannelSiteId, string>;
}

function loadPersistedState(): PersistedDockState {
    if (typeof window === "undefined") return {};
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (!raw) return {};
        return JSON.parse(raw) as PersistedDockState;
    } catch {
        return {};
    }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePersist(state: ChannelCanvasStoreState) {
    if (typeof window === "undefined") return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        saveTimer = null;
        try {
            const payload: PersistedDockState = {
                dockWidth: state.dockWidth,
                activeSite: state.activeSite,
                profiles: state.profiles,
                activeProfileBySite: state.activeProfileBySite,
            };
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
        } catch {
            // Ignore quota / privacy mode errors
        }
    }, 150);
}

/** 获取桌面端 preload 暴露的 channelWebview 桥接实例（网页预览模式返回 null）。 */
export function getDesktopChannelBridge(): ChannelWebviewBridgeAPI | null {
    if (typeof window === "undefined") return null;
    return window.channelWebview ?? null;
}

export function hasDesktopChannelBridge(): boolean {
    return Boolean(getDesktopChannelBridge());
}

export interface ChannelCanvasStoreState {
    dockOpen: boolean;
    dockWidth: number;
    activeSite: ChannelSiteId;
    profiles: ChannelProfileSlot[];
    activeProfileBySite: Record<ChannelSiteId, string>;

    setDockOpen: (open: boolean) => void;
    toggleDock: () => void;
    setDockWidth: (width: number) => void;
    setActiveSite: (site: ChannelSiteId) => void;
    getActiveProfileForSite: (site: ChannelSiteId) => ChannelProfileSlot;
    selectProfileForSite: (site: ChannelSiteId, profileId: string) => void;
    addProfileSlot: (site: ChannelSiteId) => ChannelProfileSlot;
    setProfileTier: (profileId: string, tier: AccountTier) => void;
    setProfileHealth: (profileId: string, health: SessionHealthStatus) => void;
}

const persisted = loadPersistedState();

export const useChannelCanvasStore = create<ChannelCanvasStoreState>((set, get) => ({
    dockOpen: false,
    dockWidth: clampChannelDockWidth(persisted.dockWidth ?? CHANNEL_DOCK_DEFAULT_WIDTH),
    activeSite: persisted.activeSite && CHANNEL_SITES[persisted.activeSite] ? persisted.activeSite : "gemini",
    profiles: persisted.profiles?.length ? persisted.profiles : DEFAULT_PROFILES,
    activeProfileBySite: {
        ...DEFAULT_ACTIVE_PROFILE_BY_SITE,
        ...(persisted.activeProfileBySite ?? {}),
    },

    setDockOpen: (open) => {
        if (open) {
            // 与右侧 Harness 互斥：打开网页渠道时自动收起 Harness
            if (useCanvasAssistantStore.getState().open) {
                useCanvasAssistantStore.getState().setOpen(false);
            }
        } else {
            // 关闭时立刻隐藏原生 WebView2 防 Z-order 遮挡
            void getDesktopChannelBridge()?.setLayout({ visible: false }).catch(() => {});
        }
        set({ dockOpen: open });
    },

    toggleDock: () => {
        get().setDockOpen(!get().dockOpen);
    },

    setDockWidth: (width) => {
        const clamped = clampChannelDockWidth(width);
        if (get().dockWidth === clamped) return;
        set({ dockWidth: clamped });
        schedulePersist(get());
    },

    setActiveSite: (site) => {
        if (!CHANNEL_SITES[site]) return;
        set({ activeSite: site });
        schedulePersist(get());
    },

    getActiveProfileForSite: (site) => {
        const state = get();
        const activeId = state.activeProfileBySite[site];
        return (
            state.profiles.find((p) => p.profileId === activeId && p.site === site) ||
            state.profiles.find((p) => p.site === site) ||
            DEFAULT_PROFILES.find((p) => p.site === site)!
        );
    },

    selectProfileForSite: (site, profileId) => {
        const exists = get().profiles.some((p) => p.site === site && p.profileId === profileId);
        if (!exists) return;
        set((state) => ({
            activeProfileBySite: {
                ...state.activeProfileBySite,
                [site]: profileId,
            },
        }));
        schedulePersist(get());
    },

    addProfileSlot: (site) => {
        const existing = get().profiles.filter((p) => p.site === site);
        const nextIndex = existing.length + 1;
        const siteLabel = CHANNEL_SITES[site]?.label ?? site;
        const created: ChannelProfileSlot = {
            profileId: `profile_${site}_${Date.now().toString(36)}`,
            site,
            label: `${siteLabel} 账号 ${nextIndex}`,
            tier: "free",
            health: "unknown",
        };
        set((state) => ({
            profiles: [...state.profiles, created],
            activeProfileBySite: {
                ...state.activeProfileBySite,
                [site]: created.profileId,
            },
        }));
        schedulePersist(get());
        return created;
    },

    setProfileTier: (profileId, tier) => {
        set((state) => ({
            profiles: state.profiles.map((p) => (p.profileId === profileId ? { ...p, tier } : p)),
        }));
        schedulePersist(get());
    },

    setProfileHealth: (profileId, health) => {
        const current = get().profiles.find((p) => p.profileId === profileId);
        if (!current || current.health === health) return;
        set((state) => ({
            profiles: state.profiles.map((p) =>
                p.profileId === profileId ? { ...p, health, lastActiveAt: Date.now() } : p,
            ),
        }));
        schedulePersist(get());
    },
}));

// 全局互斥监听：任何入口打开 Harness 时自动关闭右侧网页渠道并立刻隐藏 WebView2
useCanvasAssistantStore.subscribe((state, prev) => {
    if (state.open && !prev.open && useChannelCanvasStore.getState().dockOpen) {
        useChannelCanvasStore.getState().setDockOpen(false);
    }
});
