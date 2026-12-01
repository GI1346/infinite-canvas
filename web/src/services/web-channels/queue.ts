import { WebChannelError, type WebSiteId } from "./types";

type QueueEntry<T> = {
    run: () => Promise<T>;
    resolve: (value: T) => void;
    reject: (error: unknown) => void;
    signal?: AbortSignal;
    aborted: boolean;
    onAbort?: () => void;
};

/**
 * Serializes tasks per (siteId, profileKey) while allowing different web sites to run in parallel.
 * Supports aborting both queued and active tasks.
 */
class WebChannelQueue {
    private lanes = new Map<string, Array<QueueEntry<unknown>>>();
    private running = new Set<string>();

    enqueue<T>(siteId: WebSiteId, profileKey: string, run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
        if (signal?.aborted) {
            return Promise.reject(new DOMException("Aborted", "AbortError"));
        }
        const laneKey = `${siteId}:${profileKey}`;
        return new Promise<T>((resolve, reject) => {
            const entry: QueueEntry<T> = {
                run,
                resolve,
                reject,
                signal,
                aborted: false,
            };
            if (signal) {
                const onAbort = () => {
                    entry.aborted = true;
                    const queue = this.lanes.get(laneKey);
                    if (queue) {
                        const idx = queue.indexOf(entry as QueueEntry<unknown>);
                        if (idx >= 0) {
                            queue.splice(idx, 1);
                            reject(new DOMException("Aborted", "AbortError"));
                        }
                    }
                };
                entry.onAbort = onAbort;
                signal.addEventListener("abort", onAbort, { once: true });
            }
            const queue = this.lanes.get(laneKey) || [];
            queue.push(entry as QueueEntry<unknown>);
            this.lanes.set(laneKey, queue);
            void this.drain(laneKey, siteId);
        });
    }

    private async drain(laneKey: string, siteId: WebSiteId) {
        if (this.running.has(laneKey)) return;
        this.running.add(laneKey);
        try {
            for (;;) {
                const queue = this.lanes.get(laneKey);
                if (!queue || queue.length === 0) {
                    this.lanes.delete(laneKey);
                    return;
                }
                const entry = queue.shift()!;
                if (entry.onAbort && entry.signal) {
                    entry.signal.removeEventListener("abort", entry.onAbort);
                }
                if (entry.aborted || entry.signal?.aborted) {
                    entry.reject(new DOMException("Aborted", "AbortError"));
                    continue;
                }
                try {
                    const value = await entry.run();
                    entry.resolve(value);
                } catch (error) {
                    if (error instanceof DOMException && error.name === "AbortError") {
                        entry.reject(error);
                    } else if (error instanceof WebChannelError) {
                        entry.reject(error);
                    } else {
                        entry.reject(
                            new WebChannelError(
                                "SITE_ERROR",
                                error instanceof Error ? error.message : String(error),
                                siteId,
                            ),
                        );
                    }
                }
            }
        } finally {
            this.running.delete(laneKey);
        }
    }

    pendingCount(siteId: WebSiteId, profileKey: string): number {
        const laneKey = `${siteId}:${profileKey}`;
        return (this.lanes.get(laneKey)?.length || 0) + (this.running.has(laneKey) ? 1 : 0);
    }
}

export const webChannelQueue = new WebChannelQueue();
