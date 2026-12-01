import type { CanvasTheme } from "@/lib/canvas-theme";
import { CanvasNodeType, type CanvasNodeData, type ViewportTransform } from "@/types/canvas";

export type DustCloud = {
    id: string;
    nodeId: string;
    /** World-space origin & dimensions of the captured node. */
    wx: number;
    wy: number;
    ww: number;
    wh: number;
    /** Zoom level at capture time so wind speed feels consistent at any zoom. */
    captureK: number;
    /** Visual screen grain size in CSS px (default 2, adapts slightly on huge batch deletes). */
    grainPx: number;
    /** Number of particles. */
    n: number;
    /** Home position in world coordinates. */
    hx: Float32Array;
    hy: Float32Array;
    /** Live position in world coordinates. */
    px: Float32Array;
    py: Float32Array;
    /** Disintegration velocity in world units/sec. */
    vx: Float32Array;
    vy: Float32Array;
    /** Per-particle disintegration start delay (sec). */
    dl: Float32Array;
    /** Undo start position in world coordinates. */
    sx: Float32Array;
    sy: Float32Array;
    /** Per-particle undo start delay (sec). */
    d2: Float32Array;
    /** Packed RGBA32 little-endian pixel color from ImageData. */
    col: Uint32Array;
    state: "dust" | "gone" | "back" | "settling";
    /** Remaining settle frames after undo finishes so React paints opacity:1 before canvas clears. */
    settleFrames: number;
    /** Simulation clock timestamp when delete started. */
    t0: number;
    /** Simulation clock timestamp when undo started. */
    t1: number;
    /** Wall-clock timestamp for archive LRU eviction. */
    archivedAt: number;
};

export type DustEvent =
    | { type: "delete"; clouds: DustCloud[] }
    | { type: "undo"; clouds: DustCloud[] }
    | { type: "clear" };

type DustListener = (event: DustEvent) => void;

const dustListeners = new Set<DustListener>();
const archivedByNodeId = new Map<string, DustCloud>();
const reassemblingIds = new Set<string>();
const reassemblyTimeouts = new Map<string, ReturnType<typeof setTimeout>>();
const reassemblyListeners = new Set<() => void>();

const MAX_ARCHIVED_CLOUDS = 36;
const ARCHIVE_TTL_MS = 180_000;
const MAX_BATCH_PARTICLES = 26_000;
const MAX_RASTER_SIDE = 420;
const REASSEMBLY_SAFETY_MS = 1_650;

function emitDust(event: DustEvent) {
    dustListeners.forEach((listener) => listener(event));
}

export function onNodeDustEvent(listener: DustListener) {
    dustListeners.add(listener);
    return () => {
        dustListeners.delete(listener);
    };
}

function notifyReassembly() {
    reassemblyListeners.forEach((listener) => listener());
}

export function subscribeReassemblingNode(listener: () => void) {
    reassemblyListeners.add(listener);
    return () => {
        reassemblyListeners.delete(listener);
    };
}

export function isNodeDustReassembling(nodeId: string) {
    return reassemblingIds.has(nodeId);
}

export function startNodeDustReassembly(nodeIds: string[]) {
    let changed = false;
    for (const id of nodeIds) {
        if (!reassemblingIds.has(id)) {
            reassemblingIds.add(id);
            changed = true;
        }
        const existingTimer = reassemblyTimeouts.get(id);
        if (existingTimer) clearTimeout(existingTimer);
        reassemblyTimeouts.set(
            id,
            setTimeout(() => finishNodeDustReassembly(id), REASSEMBLY_SAFETY_MS),
        );
    }
    if (changed) notifyReassembly();
}

export function finishNodeDustReassembly(nodeId: string) {
    const timer = reassemblyTimeouts.get(nodeId);
    if (timer) {
        clearTimeout(timer);
        reassemblyTimeouts.delete(nodeId);
    }
    if (reassemblingIds.delete(nodeId)) {
        notifyReassembly();
    }
}

export function clearNodeDustState() {
    archivedByNodeId.clear();
    reassemblyTimeouts.forEach((timer) => clearTimeout(timer));
    reassemblyTimeouts.clear();
    if (reassemblingIds.size > 0) {
        reassemblingIds.clear();
        notifyReassembly();
    }
    emitDust({ type: "clear" });
}

function pruneArchive(nowMs: number) {
    for (const [key, cloud] of archivedByNodeId) {
        if (nowMs - cloud.archivedAt > ARCHIVE_TTL_MS) {
            archivedByNodeId.delete(key);
        }
    }
    while (archivedByNodeId.size > MAX_ARCHIVED_CLOUDS) {
        const oldestKey = archivedByNodeId.keys().next().value;
        if (!oldestKey) break;
        archivedByNodeId.delete(oldestKey);
    }
}

function prefersReducedMotion() {
    return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

function roundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
    const radius = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
        ctx.roundRect(x, y, w, h, radius);
    } else {
        ctx.moveTo(x + radius, y);
        ctx.arcTo(x + w, y, x + w, y + h, radius);
        ctx.arcTo(x + w, y + h, x, y + h, radius);
        ctx.arcTo(x, y + h, x, y, radius);
        ctx.arcTo(x, y, x + w, y, radius);
        ctx.closePath();
    }
}

function drawWrappedText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    maxWidth: number,
    lineHeight: number,
    maxLines: number,
) {
    if (!text || maxWidth <= 8) return;
    const paragraphs = text.replace(/\r/g, "").split("\n");
    let lineIndex = 0;
    for (const paragraph of paragraphs) {
        if (lineIndex >= maxLines) break;
        let line = "";
        for (const char of paragraph) {
            const candidate = line + char;
            if (ctx.measureText(candidate).width > maxWidth && line.length > 0) {
                ctx.fillText(line, x, y + lineIndex * lineHeight);
                lineIndex += 1;
                line = char;
                if (lineIndex >= maxLines) break;
            } else {
                line = candidate;
            }
        }
        if (lineIndex < maxLines && line) {
            ctx.fillText(line, x, y + lineIndex * lineHeight);
            lineIndex += 1;
        }
    }
}

function drawFittedMedia(
    ctx: CanvasRenderingContext2D,
    media: HTMLImageElement | HTMLVideoElement,
    naturalW: number,
    naturalH: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
    fit: string,
) {
    if (naturalW <= 0 || naturalH <= 0 || dw <= 0 || dh <= 0) return;
    if (fit === "fill") {
        ctx.drawImage(media, dx, dy, dw, dh);
        return;
    }
    const mediaRatio = naturalW / naturalH;
    const boxRatio = dw / dh;
    if (fit === "cover") {
        let sx = 0;
        let sy = 0;
        let sw = naturalW;
        let sh = naturalH;
        if (mediaRatio > boxRatio) {
            sw = naturalH * boxRatio;
            sx = (naturalW - sw) / 2;
        } else {
            sh = naturalW / boxRatio;
            sy = (naturalH - sh) / 2;
        }
        ctx.drawImage(media, sx, sy, sw, sh, dx, dy, dw, dh);
        return;
    }
    // object-contain default
    let rw = dw;
    let rh = dh;
    if (mediaRatio > boxRatio) {
        rh = dw / mediaRatio;
    } else {
        rw = dh * mediaRatio;
    }
    ctx.drawImage(media, dx + (dw - rw) / 2, dy + (dh - rh) / 2, rw, rh);
}

function drawNodeFallbackChrome(
    ctx: CanvasRenderingContext2D,
    node: CanvasNodeData,
    rw: number,
    rh: number,
    theme: CanvasTheme,
    element: HTMLElement | null,
    includeMedia: boolean,
) {
    const isGroup = node.type === CanvasNodeType.Group;
    const isImage = node.type === CanvasNodeType.Image;
    const isVideo = node.type === CanvasNodeType.Video;
    const isAudio = node.type === CanvasNodeType.Audio;
    const isText = node.type === CanvasNodeType.Text;
    const radius = isImage ? Math.min(24, rw * 0.14, rh * 0.14) : Math.min(18, rw * 0.1, rh * 0.1);

    ctx.save();
    roundedRectPath(ctx, 0.5, 0.5, Math.max(1, rw - 1), Math.max(1, rh - 1), radius);

    if (isGroup) {
        const tint = node.metadata?.groupColor || "#37d39b";
        ctx.fillStyle = theme.node.fill;
        ctx.globalAlpha = 0.72;
        ctx.fill();
        ctx.globalAlpha = 0.22;
        ctx.fillStyle = tint;
        ctx.fill();
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = tint;
        ctx.lineWidth = Math.max(1.5, Math.min(3, rw * 0.008));
        ctx.stroke();
        // Header strip
        ctx.save();
        ctx.clip();
        ctx.globalAlpha = 0.28;
        ctx.fillStyle = tint;
        ctx.fillRect(0, 0, rw, Math.max(18, Math.min(34, rh * 0.16)));
        ctx.restore();
        ctx.restore();
        return;
    }

    ctx.fillStyle = theme.node.fill;
    ctx.fill();
    ctx.strokeStyle = theme.node.stroke;
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.clip();

    let drewPrimaryMedia = false;

    if (includeMedia && element) {
        const nodeRect = element.getBoundingClientRect();
        if (nodeRect.width > 1 && nodeRect.height > 1) {
            const scaleX = rw / nodeRect.width;
            const scaleY = rh / nodeRect.height;
            const mediaNodes = element.querySelectorAll<HTMLImageElement | HTMLVideoElement>("img, video");
            mediaNodes.forEach((media) => {
                const rect = media.getBoundingClientRect();
                if (rect.width < 2 || rect.height < 2) return;
                const dx = (rect.left - nodeRect.left) * scaleX;
                const dy = (rect.top - nodeRect.top) * scaleY;
                const dw = rect.width * scaleX;
                const dh = rect.height * scaleY;
                if (dx + dw <= 0 || dy + dh <= 0 || dx >= rw || dy >= rh) return;
                const fit = window.getComputedStyle(media).objectFit || "contain";
                try {
                    if (media instanceof HTMLImageElement) {
                        if (!media.complete || media.naturalWidth <= 0) return;
                        drawFittedMedia(ctx, media, media.naturalWidth, media.naturalHeight, dx, dy, dw, dh, fit);
                        if (isImage && dw >= rw * 0.65 && dh >= rh * 0.65) drewPrimaryMedia = true;
                    } else if (media instanceof HTMLVideoElement) {
                        if (media.readyState < 2 || media.videoWidth <= 0) return;
                        drawFittedMedia(ctx, media, media.videoWidth, media.videoHeight, dx, dy, dw, dh, fit);
                        if (isVideo && dw >= rw * 0.65 && dh >= rh * 0.65) drewPrimaryMedia = true;
                    }
                } catch {
                    // Ignore inaccessible media element; fallback chrome remains visible.
                }
            });
        }
    }

    if (!drewPrimaryMedia) {
        const pad = Math.max(8, Math.min(18, rw * 0.08));
        if (isImage) {
            const grad = ctx.createLinearGradient(0, 0, rw, rh);
            grad.addColorStop(0, "rgba(55, 211, 155, 0.28)");
            grad.addColorStop(0.55, "rgba(96, 165, 250, 0.22)");
            grad.addColorStop(1, "rgba(167, 139, 250, 0.24)");
            ctx.fillStyle = grad;
            ctx.fillRect(0, 0, rw, rh);
        } else if (isVideo) {
            const grad = ctx.createLinearGradient(0, 0, rw, rh);
            grad.addColorStop(0, "rgba(16, 185, 129, 0.32)");
            grad.addColorStop(1, "rgba(37, 99, 235, 0.28)");
            ctx.fillStyle = grad;
            ctx.fillRect(0, 0, rw, rh);
            // Play icon center
            const r = Math.max(10, Math.min(22, Math.min(rw, rh) * 0.16));
            ctx.fillStyle = "rgba(0,0,0,0.42)";
            ctx.beginPath();
            ctx.arc(rw / 2, rh / 2, r, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = "#ffffff";
            ctx.beginPath();
            ctx.moveTo(rw / 2 - r * 0.28, rh / 2 - r * 0.36);
            ctx.lineTo(rw / 2 + r * 0.42, rh / 2);
            ctx.lineTo(rw / 2 - r * 0.28, rh / 2 + r * 0.36);
            ctx.closePath();
            ctx.fill();
        } else if (isAudio) {
            const bars = Math.max(8, Math.min(24, Math.floor((rw - pad * 2) / 9)));
            const barW = Math.max(2, (rw - pad * 2) / (bars * 1.7));
            ctx.fillStyle = "#37d39b";
            for (let i = 0; i < bars; i++) {
                const bh = Math.max(6, (rh * 0.38) * (0.3 + 0.7 * Math.abs(Math.sin(i * 0.9 + 1))));
                const bx = pad + i * ((rw - pad * 2) / bars);
                ctx.fillRect(bx, (rh - bh) / 2, barW, bh);
            }
        } else if (isText) {
            const fontSize = Math.max(10, Math.min(15, rw * 0.055));
            ctx.fillStyle = "#37d39b";
            roundedRectPath(ctx, pad, pad, Math.min(54, rw * 0.28), Math.max(12, fontSize * 1.25), 7);
            ctx.fill();
            ctx.fillStyle = theme.node.text;
            ctx.font = `500 ${fontSize}px system-ui, -apple-system, sans-serif`;
            const body = (node.metadata?.content || node.metadata?.prompt || node.title || "").trim();
            drawWrappedText(ctx, body, pad, pad + fontSize * 2.5, rw - pad * 2, fontSize * 1.45, Math.max(2, Math.floor((rh - pad * 2) / (fontSize * 1.5)) - 1));
        } else {
            // Config / Workflow / Table / Concurrent card chrome
            const headerH = Math.max(18, Math.min(34, rh * 0.15));
            ctx.fillStyle = "rgba(55, 211, 155, 0.16)";
            ctx.fillRect(0, 0, rw, headerH);
            ctx.fillStyle = theme.node.text;
            const titleSize = Math.max(10, Math.min(13, headerH * 0.48));
            ctx.font = `600 ${titleSize}px system-ui, -apple-system, sans-serif`;
            ctx.fillText(node.title || "节点", pad, headerH * 0.68, rw - pad * 2);
            // Subtle inner grid/row lines so tables & config cards look structured as dust
            ctx.fillStyle = "rgba(255,255,255,0.08)";
            const rows = Math.max(2, Math.min(6, Math.floor((rh - headerH - pad) / 28)));
            for (let i = 0; i < rows; i++) {
                const ry = headerH + pad * 0.7 + i * ((rh - headerH - pad * 1.4) / rows);
                roundedRectPath(ctx, pad, ry, rw - pad * 2, Math.max(8, Math.min(18, (rh - headerH) / (rows * 1.6))), 5);
                ctx.fill();
            }
        }
    }

    ctx.restore();
}

function rasterizeNode(
    node: CanvasNodeData,
    rw: number,
    rh: number,
    theme: CanvasTheme,
    element: HTMLElement | null,
): ImageData | null {
    const offscreen = document.createElement("canvas");
    offscreen.width = rw;
    offscreen.height = rh;
    const ctx = offscreen.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;

    drawNodeFallbackChrome(ctx, node, rw, rh, theme, element, true);
    try {
        return ctx.getImageData(0, 0, rw, rh);
    } catch {
        // Cross-origin image tainted the canvas: re-render cleanly without remote media.
        const clean = document.createElement("canvas");
        clean.width = rw;
        clean.height = rh;
        const cleanCtx = clean.getContext("2d", { willReadFrequently: true });
        if (!cleanCtx) return null;
        drawNodeFallbackChrome(cleanCtx, node, rw, rh, theme, null, false);
        try {
            return cleanCtx.getImageData(0, 0, rw, rh);
        } catch {
            return null;
        }
    }
}

function sampleNodeCloud(
    node: CanvasNodeData,
    containerEl: HTMLElement | null,
    viewport: ViewportTransform,
    theme: CanvasTheme,
    grainPx: number,
    reduce: boolean,
): DustCloud | null {
    const k = Math.max(viewport.k, 0.05);
    const screenW = node.width * k;
    const screenH = node.height * k;
    if (screenW < 6 || screenH < 6) return null;

    // Cap internal raster dimensions so giant zoomed-in nodes stay crisp & fast.
    const rasterScale = Math.min(1, MAX_RASTER_SIDE / Math.max(screenW, screenH));
    const rw = Math.max(8, Math.round(screenW * rasterScale));
    const rh = Math.max(8, Math.round(screenH * rasterScale));

    let element: HTMLElement | null = null;
    if (containerEl) {
        try {
            element = containerEl.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(node.id)}"]`);
        } catch {
            element = null;
        }
    }

    const imageData = rasterizeNode(node, rw, rh, theme, element);
    if (!imageData) return null;

    const d32 = new Uint32Array(imageData.data.buffer);
    const step = Math.max(1, Math.round(grainPx * rasterScale));
    const pts: number[] = [];

    for (let y = 0; y < rh; y += step) {
        for (let x = 0; x < rw; x += step) {
            const col = d32[y * rw + x];
            if ((col >>> 24) > 24) {
                pts.push(x, y, col);
            }
        }
    }

    const n = pts.length / 3;
    if (n === 0) return null;

    const makeF = () => new Float32Array(n);
    const hx = makeF();
    const hy = makeF();
    const px = makeF();
    const py = makeF();
    const vx = makeF();
    const vy = makeF();
    const dl = makeF();
    const sx = makeF();
    const sy = makeF();
    const d2 = makeF();
    const col = new Uint32Array(n);

    const invK = 1 / k;
    for (let i = 0; i < n; i++) {
        const rx = pts[i * 3];
        const ry = pts[i * 3 + 1];
        const uX = rx / rw;
        const uY = ry / rh;
        const wx = node.position.x + uX * node.width;
        const wy = node.position.y + uY * node.height;
        hx[i] = px[i] = wx;
        hy[i] = py[i] = wy;
        col[i] = pts[i * 3 + 2];

        // Faithful Dust Delete physics: right-to-left wave + subtle vertical curve + organic scatter
        dl[i] = reduce ? 0 : (1 - uX) * 0.56 + Math.random() * 0.16 + Math.abs(uY - 0.5) * 0.12;
        vx[i] = -(50 + Math.random() * 150) * invK;
        vy[i] = -(25 + Math.random() * 75) * invK;
        d2[i] = reduce ? 0 : uX * 0.38 + Math.random() * 0.12;
    }

    return {
        id: `${node.id}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`,
        nodeId: node.id,
        wx: node.position.x,
        wy: node.position.y,
        ww: node.width,
        wh: node.height,
        captureK: k,
        grainPx,
        n,
        hx,
        hy,
        px,
        py,
        vx,
        vy,
        dl,
        sx,
        sy,
        d2,
        col,
        state: "dust",
        settleFrames: 0,
        t0: 0,
        t1: 0,
        archivedAt: Date.now(),
    };
}

/**
 * Capture pixels of deleted nodes right before React unmounts them, and launch the Dust Delete effect.
 * Also archives each cloud briefly so Ctrl+Z can reassemble the exact grains back into place.
 */
export function captureAndEmitNodeDustDelete(
    nodes: CanvasNodeData[],
    containerEl: HTMLElement | null,
    viewport: ViewportTransform,
    theme: CanvasTheme,
) {
    if (!nodes.length || typeof document === "undefined") return;

    const rect = containerEl?.getBoundingClientRect();
    const viewW = rect?.width || window.innerWidth;
    const viewH = rect?.height || window.innerHeight;
    const pad = 120;
    const k = Math.max(viewport.k, 0.05);

    // Only capture nodes that intersect or sit near the current viewport.
    const visibleTargets = nodes.filter((node) => {
        const sx = node.position.x * k + viewport.x;
        const sy = node.position.y * k + viewport.y;
        const sw = node.width * k;
        const sh = node.height * k;
        return sx + sw >= -pad && sx <= viewW + pad && sy + sh >= -pad && sy <= viewH + pad;
    });
    if (!visibleTargets.length) return;

    // Adaptive grain size for big batch deletions to keep total particles smooth at 60fps.
    const estimatedArea = visibleTargets.reduce((sum, node) => {
        const sw = Math.min(MAX_RASTER_SIDE, node.width * k);
        const sh = Math.min(MAX_RASTER_SIDE, node.height * k);
        return sum + sw * sh;
    }, 0);
    const grainPx = Math.max(2, Math.min(4.5, Math.ceil(Math.sqrt(estimatedArea / MAX_BATCH_PARTICLES))));
    const reduce = prefersReducedMotion();

    const nowMs = Date.now();
    const clouds: DustCloud[] = [];
    for (const node of visibleTargets) {
        // Cancel any in-flight undo reassembly if the user immediately re-deletes the node.
        finishNodeDustReassembly(node.id);
        const cloud = sampleNodeCloud(node, containerEl, viewport, theme, grainPx, reduce);
        if (!cloud) continue;
        clouds.push(cloud);
        archivedByNodeId.delete(node.id);
        archivedByNodeId.set(node.id, cloud);
    }

    pruneArchive(nowMs);
    if (clouds.length) {
        emitDust({ type: "delete", clouds });
    }
}

/**
 * Trigger left-to-right dust reassembly for nodes restored by Ctrl+Z (Undo).
 * Synchronously marks restored node IDs as reassembling so their DOM mounts hidden until particles land.
 */
export function emitNodeDustUndo(restoredNodes: CanvasNodeData[], viewport: ViewportTransform) {
    if (!restoredNodes.length || typeof document === "undefined") return;

    const nowMs = Date.now();
    pruneArchive(nowMs);
    const reduce = prefersReducedMotion();

    const clouds: DustCloud[] = [];
    const reassembling: string[] = [];

    for (const node of restoredNodes) {
        const archived = archivedByNodeId.get(node.id);
        if (!archived) continue;
        archivedByNodeId.delete(node.id);

        // If the restored node shifted slightly, shift home coordinates to match exact restored spot.
        const shiftX = node.position.x - archived.wx;
        const shiftY = node.position.y - archived.wy;
        if (Math.abs(shiftX) > 0.01 || Math.abs(shiftY) > 0.01) {
            for (let i = 0; i < archived.n; i++) {
                archived.hx[i] += shiftX;
                archived.hy[i] += shiftY;
            }
            archived.wx = node.position.x;
            archived.wy = node.position.y;
        }

        // If particles already faded away ("gone"), spawn them cleanly from their drifted wind positions
        // (capped to a natural distance left-and-up of home) so they swoop back into place gracefully.
        const k = Math.max(viewport.k, 0.05);
        const maxDriftX = 240 / k;
        const maxDriftY = 140 / k;
        for (let i = 0; i < archived.n; i++) {
            if (archived.state === "gone") {
                const driftAge = 0.72 + (i % 7) * 0.04;
                const dx = Math.max(-maxDriftX, Math.min(maxDriftX, archived.vx[i] * driftAge));
                const dy = Math.max(-maxDriftY, Math.min(maxDriftY, archived.vy[i] * driftAge + (60 / archived.captureK) * driftAge * driftAge));
                archived.sx[i] = archived.hx[i] + dx;
                archived.sy[i] = archived.hy[i] + dy;
            } else {
                const dx = Math.max(-maxDriftX * 1.4, Math.min(maxDriftX * 1.4, archived.px[i] - archived.hx[i]));
                const dy = Math.max(-maxDriftY * 1.4, Math.min(maxDriftY * 1.4, archived.py[i] - archived.hy[i]));
                archived.sx[i] = archived.hx[i] + dx;
                archived.sy[i] = archived.hy[i] + dy;
            }
            if (reduce) archived.d2[i] = 0;
        }

        archived.state = "back";
        archived.settleFrames = 0;
        clouds.push(archived);
        reassembling.push(node.id);
    }

    if (clouds.length) {
        startNodeDustReassembly(reassembling);
        emitDust({ type: "undo", clouds });
    }
}
