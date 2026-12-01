import { useCallback, useRef, useState } from "react";
import localforage from "localforage";
import { App } from "antd";
import { saveAs } from "file-saver";
import "@/services/desktop-storage";
import { createZip } from "@/lib/zip";
import { collectCanvasImageFiles, readCanvasImageFiles } from "@/lib/canvas/canvas-batch-download";
import { canvasDownloadName } from "@/lib/canvas/canvas-download-name";
import { cancelDownloadMorph, completeDownloadMorph, markDownloadMorphPicking, startDownloadMorph } from "@/components/canvas/canvas-download-morph";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const DOWNLOAD_PICKER_ID = "blinkflow-image-download";
const LAST_DIR_HANDLE_KEY = "blinkflow:last_download_dir_handle";
const DOWNLOAD_PROGRESS_MS = 560;

type WritableFileHandle = {
    createWritable: () => Promise<{ write: (blob: Blob) => Promise<void>; close: () => Promise<void> }>;
};
type DirectoryHandle = {
    getFileHandle: (name: string, options: { create: boolean }) => Promise<WritableFileHandle>;
};

const dirPrefsStore = localforage.createInstance({ name: "infinite-canvas", storeName: "download_prefs" });

async function readSavedDirectoryHandle(): Promise<DirectoryHandle | null> {
    try {
        return (await dirPrefsStore.getItem<DirectoryHandle>(LAST_DIR_HANDLE_KEY)) || null;
    } catch {
        return null;
    }
}

async function persistDirectoryHandle(handle: DirectoryHandle) {
    try {
        await dirPrefsStore.setItem(LAST_DIR_HANDLE_KEY, handle);
    } catch {
        // Ignore structured-clone failures on browsers without FileSystemHandle persistence.
    }
}

function waitMs(ms: number) {
    return new Promise<void>((resolve) => window.setTimeout(resolve, ms));
}

function imageSavePickerTypes(filename: string) {
    const ext = filename.split(".").pop()?.toLowerCase();
    if (ext === "jpg" || ext === "jpeg") return [{ description: "JPEG 图片", accept: { "image/jpeg": [".jpg", ".jpeg"] } }];
    if (ext === "webp") return [{ description: "WebP 图片", accept: { "image/webp": [".webp"] } }];
    if (ext === "gif") return [{ description: "GIF 图片", accept: { "image/gif": [".gif"] } }];
    if (ext === "zip") return [{ description: "ZIP 压缩包", accept: { "application/zip": [".zip"] } }];
    return [{ description: "PNG 图片", accept: { "image/png": [".png"] } }];
}

export function useCanvasImageDownload() {
    const { message } = App.useApp(), busy = useRef(false), [downloading, setDownloading] = useState(false);
    const download = useCallback(async (readFiles: () => ReturnType<typeof collectCanvasImageFiles>, title: string, single = false) => {
        if (busy.current) return;
        busy.current = true;
        setDownloading(true);
        startDownloadMorph(single ? "准备下载图片…" : "准备批量下载…", DOWNLOAD_PROGRESS_MS);
        try {
            const [result] = await Promise.all([readFiles(), waitMs(DOWNLOAD_PROGRESS_MS)]);
            if (!result.count) {
                cancelDownloadMorph();
                message.warning(result.skipped ? `没有可下载的图片（${result.skipped} 张图片缺失或读取失败）` : "没有可下载的图片");
                return;
            }

            markDownloadMorphPicking();

            if (window.blinkflowDownloads) {
                const payload = await Promise.all(result.files.map(async (file) => ({ name: file.name, data: await file.data.arrayBuffer() })));
                const saved = await window.blinkflowDownloads.saveImages(payload);
                if (saved.canceled) {
                    cancelDownloadMorph();
                    return;
                }
            } else {
                const savedStartIn = (await readSavedDirectoryHandle()) || "downloads";
                const win = window as unknown as {
                    showSaveFilePicker?: (options: unknown) => Promise<WritableFileHandle>;
                    showDirectoryPicker?: (options?: unknown) => Promise<DirectoryHandle>;
                };

                if (single) {
                    const file = result.files[0];
                    if (win.showSaveFilePicker) {
                        let handle: WritableFileHandle | null = null;
                        try {
                            handle = await win.showSaveFilePicker({
                                id: DOWNLOAD_PICKER_ID,
                                suggestedName: file.name,
                                startIn: savedStartIn,
                                types: imageSavePickerTypes(file.name),
                            });
                        } catch (error) {
                            if (error instanceof DOMException && error.name === "AbortError") throw error;
                            try {
                                handle = await win.showSaveFilePicker({ id: DOWNLOAD_PICKER_ID, suggestedName: file.name });
                            } catch (retryError) {
                                if (retryError instanceof DOMException && retryError.name === "AbortError") throw retryError;
                                handle = null;
                            }
                        }
                        if (handle) {
                            const writer = await handle.createWritable();
                            await writer.write(file.data);
                            await writer.close();
                        } else {
                            saveAs(file.data, file.name);
                        }
                    } else {
                        saveAs(file.data, file.name);
                    }
                } else if (win.showDirectoryPicker) {
                    let directory: DirectoryHandle;
                    try {
                        directory = await win.showDirectoryPicker({
                            id: DOWNLOAD_PICKER_ID,
                            mode: "readwrite",
                            startIn: savedStartIn,
                        });
                    } catch (error) {
                        if (error instanceof DOMException && error.name === "AbortError") throw error;
                        directory = await win.showDirectoryPicker({ id: DOWNLOAD_PICKER_ID, mode: "readwrite" });
                    }
                    void persistDirectoryHandle(directory);
                    for (const file of result.files) {
                        const handle = await directory.getFileHandle(file.name, { create: true });
                        const writer = await handle.createWritable();
                        await writer.write(file.data);
                        await writer.close();
                    }
                } else {
                    const blob = await createZip(result.files);
                    const name = canvasDownloadName(title.replace(/\.zip$/i, ""), "", undefined, "zip");
                    if (win.showSaveFilePicker) {
                        const handle = await win.showSaveFilePicker({
                            id: DOWNLOAD_PICKER_ID,
                            suggestedName: name,
                            startIn: savedStartIn,
                            types: imageSavePickerTypes(name),
                        });
                        const writer = await handle.createWritable();
                        await writer.write(blob);
                        await writer.close();
                    } else {
                        saveAs(blob, name);
                    }
                }
            }

            completeDownloadMorph(`已下载 ${result.count} 张图片`);
            if (result.skipped) message.warning(`已下载 ${result.count} 张图片，${result.skipped} 张缺失或读取失败已跳过`);
        } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") {
                cancelDownloadMorph();
                return;
            }
            cancelDownloadMorph();
            message.error(error instanceof Error ? `图片下载失败：${error.message}` : "图片下载失败，请重试");
        } finally {
            busy.current = false;
            setDownloading(false);
        }
    }, [message]);

    const downloadImages = useCallback((selectedIds: Iterable<string>, nodes: CanvasNodeData[], title = "画布图片") => download(() => collectCanvasImageFiles(selectedIds, nodes), title), [download]);
    const downloadImage = useCallback((node: CanvasNodeData, imageId?: string) => {
        if (node.type !== CanvasNodeType.Image) return Promise.resolve();
        const index = node.metadata?.images?.findIndex((image) => image.id === imageId) ?? -1;
        const image = imageId ? node.metadata?.images?.[index] : node.metadata;
        const title = node.title || "图片";
        return download(() => readCanvasImageFiles(image ? [{ nodeId: node.id, title, content: image.content || "", storageKey: image.storageKey, mimeType: image.mimeType, ...(imageId && (node.metadata?.images?.length || 0) > 1 ? { index: index + 1 } : {}) }] : []), title, true);
    }, [download]);
    return { downloading, downloadImages, downloadImage };
}
