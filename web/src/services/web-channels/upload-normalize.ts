export type WebUploadNormalizeTier = "standard" | "compact";

function canvasHasTransparency(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
    try {
        const sw = Math.min(64, width);
        const sh = Math.min(64, height);
        const probe = document.createElement("canvas");
        probe.width = sw;
        probe.height = sh;
        const pctx = probe.getContext("2d", { willReadFrequently: true });
        if (!pctx) return false;
        pctx.drawImage(ctx.canvas, 0, 0, sw, sh);
        const { data } = pctx.getImageData(0, 0, sw, sh);
        for (let i = 3; i < data.length; i += 4) {
            if (data[i]! < 250) return true;
        }
    } catch {
        // Ignore security/readback failures.
    }
    return false;
}

/** 网页端参考图智能优化：standard 优先保留小图原画质并将 >2048px 或 >2MB 大图缩放压体积，compact 兜底压至 ≤1536px JPEG。 */
export async function normalizeWebUploadImage(
    bytes: Uint8Array,
    mime: string,
    tier: WebUploadNormalizeTier = "standard",
): Promise<{ bytes: Uint8Array; mime: string }> {
    if (
        !/^image\//i.test(mime) ||
        /svg|gif/i.test(mime) ||
        typeof document === "undefined" ||
        typeof Blob === "undefined" ||
        typeof Image === "undefined"
    ) {
        return { bytes, mime };
    }
    const isWebp = /webp/i.test(mime);
    const maxEdge = tier === "compact" ? 1536 : 2048;
    const maxStandardBytes = 2 * 1024 * 1024;
    if (tier === "standard" && !isWebp && bytes.length <= 450 * 1024) {
        return { bytes, mime };
    }
    const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: mime }));
    try {
        const img = await new Promise<HTMLImageElement | null>((resolve) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => resolve(null);
            el.src = url;
        });
        if (!img || !img.naturalWidth || !img.naturalHeight) return { bytes, mime };
        const naturalMax = Math.max(img.naturalWidth, img.naturalHeight);
        if (tier === "standard" && !isWebp && naturalMax <= maxEdge && bytes.length <= maxStandardBytes) {
            return { bytes, mime };
        }
        const scale = naturalMax > maxEdge ? maxEdge / naturalMax : 1;
        const targetW = Math.max(1, Math.round(img.naturalWidth * scale));
        const targetH = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (!ctx) return { bytes, mime };
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const hasAlpha = tier !== "compact" && canvasHasTransparency(ctx, targetW, targetH);
        if (tier === "compact") {
            const outCanvas = document.createElement("canvas");
            outCanvas.width = targetW;
            outCanvas.height = targetH;
            const octx = outCanvas.getContext("2d");
            if (octx) {
                octx.fillStyle = "#ffffff";
                octx.fillRect(0, 0, targetW, targetH);
                octx.drawImage(canvas, 0, 0);
                const jpgBlob = await new Promise<Blob | null>((resolve) =>
                    outCanvas.toBlob(resolve, "image/jpeg", 0.84),
                );
                if (jpgBlob && jpgBlob.size > 0) {
                    return { bytes: new Uint8Array(await jpgBlob.arrayBuffer()), mime: "image/jpeg" };
                }
            }
        }
        const targetMime = hasAlpha ? "image/png" : "image/jpeg";
        const quality = hasAlpha ? undefined : 0.9;
        const outBlob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, targetMime, quality),
        );
        if (!outBlob || outBlob.size === 0) return { bytes, mime };
        if (tier === "standard" && !isWebp && scale === 1 && outBlob.size >= bytes.length) {
            return { bytes, mime };
        }
        return { bytes: new Uint8Array(await outBlob.arrayBuffer()), mime: targetMime };
    } catch {
        return { bytes, mime };
    } finally {
        URL.revokeObjectURL(url);
    }
}
