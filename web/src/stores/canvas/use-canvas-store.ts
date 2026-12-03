import { restoreGenerationVersion } from "@/lib/canvas/canvas-generation-history";
import { generationTaskKey, useGenerationRunnerStore, type RunningGenerationTask } from "./use-generation-runner-store";
import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";

import { nanoid } from "nanoid";
import i18n from "@/i18n";
import { recordCanvasImageHistory } from "@/stores/use-generation-history-store";
import { localForageStorage } from "@/lib/localforage-storage";
import type { CanvasBackgroundMode } from "@/lib/canvas-theme";
import type { CanvasAssistantSession, CanvasConnection, CanvasNodeData, ViewportTransform } from "@/types/canvas";

export type CanvasProject = {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    chatSessions: CanvasAssistantSession[];
    activeChatId: string | null;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    viewport: ViewportTransform;
};

export type CanvasDeletedProject = {
    id: string;
    deletedAt: string;
};

type CanvasProjectPatch = Partial<Pick<CanvasProject, "nodes" | "connections" | "chatSessions" | "activeChatId" | "backgroundMode" | "showImageInfo" | "viewport">>;

type CanvasStore = {
    hydrated: boolean;
    hydrationError: string | null;
    projects: CanvasProject[];
    deletedProjects: CanvasDeletedProject[];
    createProject: (title?: string) => string;
    importProject: (project: Partial<CanvasProject>) => string;
    openProject: (id: string) => CanvasProject | null;
    renameProject: (id: string, title: string) => void;
    deleteProjects: (ids: string[]) => void;
    replaceProjects: (projects: CanvasProject[], deletedProjects?: CanvasDeletedProject[]) => void;
    updateProject: (id: string, patch: CanvasProjectPatch | ((current: CanvasProject) => CanvasProjectPatch)) => void;
};

const initialViewport: ViewportTransform = { x: 0, y: 0, k: 1 };
const CANVAS_STORE_KEY = "infinite-canvas:canvas_store";
type PersistedCanvasState = Pick<CanvasStore, "projects" | "deletedProjects">;
let canvasStorageReady = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let queuedPersistState: PersistedCanvasState | null = null;
let pendingSave: { name: string; value: StorageValue<CanvasStore> } | null = null;

function clearPendingSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    const pending = pendingSave;
    pendingSave = null;
    return pending;
}

function flushPendingSave() {
    const pending = clearPendingSave();
    if (pending && canvasStorageReady) {
        void Promise.resolve(localForageStorage.setItem(pending.name, JSON.stringify(pending.value))).catch(console.error);
    }
}

if (typeof window !== "undefined") {
    window.addEventListener("beforeunload", flushPendingSave);
    window.addEventListener("pagehide", flushPendingSave);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flushPendingSave();
    });
}

const canvasStorage: PersistStorage<CanvasStore> = {
    getItem: async (name) => {
        canvasStorageReady = false;
        clearPendingSave();
        const value = await localForageStorage.getItem(name);
        if (!value) {
            queuedPersistState = null;
            canvasStorageReady = true;
            return null;
        }
        const parsed = JSON.parse(value) as StorageValue<CanvasStore>;
        const state = parsed?.state;
        if ((parsed.version !== undefined && parsed.version !== 0) || !state || !Array.isArray(state.projects) || !Array.isArray(state.deletedProjects) || state.projects.some((project) => !project || typeof project.id !== "string" || typeof project.title !== "string" || !Array.isArray(project.nodes) || !Array.isArray(project.connections) || !Array.isArray(project.chatSessions))) {
            throw new Error("画布存储格式无效或版本不受支持");
        }
        queuedPersistState = state;
        canvasStorageReady = true;
        return parsed;
    },
    setItem: (name, value) => {
        if (!canvasStorageReady) return;
        const nextState = value.state as PersistedCanvasState;
        if (queuedPersistState && queuedPersistState.projects === nextState.projects && queuedPersistState.deletedProjects === nextState.deletedProjects) return;
        queuedPersistState = nextState;
        if (saveTimer) clearTimeout(saveTimer);
        pendingSave = { name, value };
        saveTimer = setTimeout(flushPendingSave, 400);
    },
    removeItem: (name) => localForageStorage.removeItem(name),
};

export const useCanvasStore = create<CanvasStore>()(
    persist(
        (set, get) => ({
            hydrated: false,
            hydrationError: null,
            projects: [],
            deletedProjects: [],
            createProject: (title = i18n.t("canvas.project.untitled")) => {
                const now = new Date().toISOString();
                const id = nanoid();
                const project: CanvasProject = {
                    id,
                    title,
                    createdAt: now,
                    updatedAt: now,
                    nodes: [],
                    connections: [],
                    chatSessions: [],
                    activeChatId: null,
                    backgroundMode: "lines",
                    showImageInfo: false,
                    viewport: initialViewport,
                };
                set((state) => ({ projects: [project, ...state.projects] }));
                return id;
            },
            importProject: (source) => {
                const now = new Date().toISOString();
                const project: CanvasProject = {
                    id: nanoid(),
                    title: source.title || i18n.t("canvas.project.imported"),
                    createdAt: source.createdAt || now,
                    updatedAt: now,
                    nodes: source.nodes || [],
                    connections: source.connections || [],
                    chatSessions: source.chatSessions || [],
                    activeChatId: source.activeChatId || null,
                    backgroundMode: source.backgroundMode || "lines",
                    showImageInfo: source.showImageInfo || false,
                    viewport: source.viewport || initialViewport,
                };
                set((state) => ({ projects: [project, ...state.projects] }));
                return project.id;
            },
            openProject: (id) => {
                return get().projects.find((item) => item.id === id) || null;
            },
            renameProject: (id, title) =>
                set((state) => ({
                    projects: state.projects.map((project) => (project.id === id ? { ...project, title: title.trim() || project.title, updatedAt: new Date().toISOString() } : project)),
                })),
            deleteProjects: (ids) => {
                ids.forEach(useGenerationRunnerStore.getState().abortProjectTasks);
                set((state) => {
                    const now = new Date().toISOString();
                    const removing = new Set(ids);
                    state.projects.filter((project) => removing.has(project.id)).forEach((project) => { void recordCanvasImageHistory(project).catch(() => undefined); });
                    const projects = state.projects.filter((project) => !removing.has(project.id));
                    const deletedProjects = [...state.deletedProjects.filter((item) => !removing.has(item.id)), ...ids.map((id) => ({ id, deletedAt: now }))];
                    return { projects, deletedProjects };
                });
            },
            replaceProjects: (projects, deletedProjects = []) => set({ projects, deletedProjects }),
            updateProject: (id, patch) => set((state) => {
                const current = state.projects.find((project) => project.id === id);
                if (!current) return state;
                const changes = typeof patch === "function" ? patch(current) : patch;
                if (Object.keys(changes).every((key) => Object.is(changes[key as keyof CanvasProjectPatch], current[key as keyof CanvasProjectPatch]))) return state;
                const project = { ...current, ...changes, updatedAt: new Date().toISOString() };
                if (project.nodes !== current.nodes) {
                    void recordCanvasImageHistory(current).catch(() => undefined);
                    void recordCanvasImageHistory(project).catch(() => undefined);
                }
                return { projects: state.projects.map((item) => item.id === id ? project : item) };
            }),
        }),
        {
            name: CANVAS_STORE_KEY,
            storage: canvasStorage,
            partialize: (state) =>
                ({
                    projects: state.projects,
                    deletedProjects: state.deletedProjects,
                }) as StorageValue<CanvasStore>["state"],
            onRehydrateStorage: () => (_state, error) => {
                useCanvasStore.setState({ hydrated: !error, hydrationError: error ? "画布数据读取失败，已停止保存以保护原数据。请保留本地数据并重试。" : null });
            },
        },
    ),
);

// Cleanup must finish the debounce before its atomic storage transaction and reload.
export async function flushCanvasStorage() {
    if (!canvasStorageReady) throw new Error("画布数据尚未成功读取，不能覆盖原数据");
    clearPendingSave();
    const { projects, deletedProjects } = useCanvasStore.getState();
    queuedPersistState = { projects, deletedProjects };
    await localForageStorage.setItem(CANVAS_STORE_KEY, JSON.stringify({ state: queuedPersistState, version: 0 }));
}

/** Stop an image task even if the page that started it no longer exists. */
export function stopCanvasImageTask(task: RunningGenerationTask, reason = "已停止生成") {
    const runner = useGenerationRunnerStore.getState();
    const key = generationTaskKey(task.projectId, task.nodeId), current = runner.tasks[key];
    if (current?.controller !== task.controller) return;
    runner.abortTask(current);
    useCanvasStore.getState().updateProject(current.projectId, (project) => {
        const replacement = useGenerationRunnerStore.getState().tasks[key];
        if (replacement) return {};
        const ids = new Set([current.nodeId, current.targetNodeId]);
        return { nodes: project.nodes.map((node) => ids.has(node.id) && node.metadata?.status === "loading" ? restoreGenerationVersion({
            ...node, metadata: {
                ...node.metadata, status: "idle", generationStartedAt: undefined, generationStage: undefined, errorDetails: undefined,
                images: node.metadata.images?.map((image) => image.status === "loading" ? { ...image, status: "error", generationStage: undefined, errorDetails: reason } : image),
            },
        }) : node) };
    });
}
