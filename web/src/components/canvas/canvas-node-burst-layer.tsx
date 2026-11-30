import { useEffect, useRef } from "react";

import { sampleBunnySdf } from "@/lib/canvas/bunny-burst-mask";
import { gridMetrics, gridOrigin } from "@/lib/canvas/canvas-grid";
import { onNodeBurst } from "@/lib/canvas/canvas-node-creation";
import type { ViewportTransform } from "@/types/canvas";

// 新建节点时沿背景点阵扩散跳跃小兔子轮廓光带：保留原有暖/冷色系，做连续柔边过渡，由节点向外扩大并渐浅消融。
const ALPHA_BUCKETS = 14;
const DURATION_MS = 1280;

function clamp(value: number, min: number, max: number) {
    if (max < min) return (min + max) / 2;
    return Math.min(Math.max(value, min), max);
}

function lerp(a: number, b: number, t: number) {
    return a + (b - a) * t;
}

const GRADIENT_STOPS: Array<[number, number, number]> = Array.from({ length: 16 }, (_, index) => {
    const t = index / 15;
    const warm: [number, number, number] = t < 0.35 ? [201, 152, 74] : [201, 112, 82];
    const cool: [number, number, number] = t > 0.72 ? [90, 158, 217] : [132, 118, 217];
    const mix = clamp((t - 0.15) / 0.7, 0, 1);
    const smooth = mix * mix * (3 - 2 * mix);
    return [
        Math.round(lerp(warm[0], cool[0], smooth)),
        Math.round(lerp(warm[1], cool[1], smooth)),
        Math.round(lerp(warm[2], cool[2], smooth)),
    ];
});

function dotHash(ix: number, iy: number, seed: number) {
    let h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** 铺满当前视口的一层点阵特效：直接点亮背景点阵里对应的那些点，间距跟着缩放走。 */
export function CanvasNodeBurstLayer({ viewport }: { viewport: ViewportTransform }) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    // 存世界坐标，画布平移/缩放后特效仍跟着节点走。
    const burstsRef = useRef<{ wx: number; wy: number; start: number }[]>([]);
    const viewportRef = useRef(viewport);
    viewportRef.current = viewport;

    useEffect(() => {
        const canvas = canvasRef.current;
        const context = canvas?.getContext("2d");
        if (!canvas || !context) return;

        const dpr = () => window.devicePixelRatio || 1;
        const resize = () => {
            const rect = canvas.getBoundingClientRect();
            canvas.width = Math.max(1, Math.round(rect.width * dpr()));
            canvas.height = Math.max(1, Math.round(rect.height * dpr()));
        };
        resize();

        const unsubscribe = onNodeBurst(({ x, y }) => {
            const { x: vx, y: vy, k } = viewportRef.current;
            burstsRef.current.push({ wx: (x - vx) / k, wy: (y - vy) / k, start: performance.now() });
        });

        let frame = 0;
        const render = (now: number) => {
            const scale = dpr();
            const width = canvas.width / scale;
            const height = canvas.height / scale;
            context.setTransform(scale, 0, 0, scale, 0, 0);
            context.clearRect(0, 0, width, height);

            burstsRef.current = burstsRef.current.filter((burst) => now - burst.start < DURATION_MS);
            // 无论画布放大或缩小，按 2 的幂细分对齐背景点阵相位并保持 7~10.5px 的细腻点阵密度（和 48% 缩放时同样丝滑）。
            const { x: vx, y: vy, k } = viewportRef.current;
            const { size: gridSize } = gridMetrics(k);
            let step = gridSize;
            while (step > 10.5) step /= 2;
            while (step < 7) step *= 2;
            const radius = 1.1;
            const firstX = gridOrigin(step, vx);
            const firstY = gridOrigin(step, vy);
            const targetHalf = Math.min(width, height) * 0.57;

            for (const burst of burstsRef.current) {
                const elapsed = now - burst.start;
                const t = Math.min(1, elapsed / DURATION_MS);
                if (t >= 1) continue;
                const bx = burst.wx * k + vx;
                const by = burst.wy * k + vy;
                const ease = 1 - Math.pow(1 - t, 3.4);
                const expand = 0.2 + 0.8 * ease;
                // 展开过程中将轮廓中心柔和收敛至视口安全区，保证整只兔子（双耳/圆尾/四肢）完整留在屏内
                const mx = clamp(bx, targetHalf * 0.86, width - targetHalf * 0.86);
                const my = clamp(by, targetHalf * 0.86, height - targetHalf * 0.86);
                const cx = bx + (mx - bx) * ease;
                const cy = by + (my - by) * ease;
                const half = targetHalf * expand;
                const fadeIn = Math.min(1, t / 0.1);
                const fadeOut = Math.pow(1 - t, 1.55);
                const waveAlpha = fadeIn * fadeOut * 0.78;
                // 宽幅柔焦极光光带，随扩散略微变宽变柔、越来越浅
                const sigmaOut = 2.6 + t * 2.2;
                const sigmaIn = 4.8 + t * 3.6;

                // 按「渐变色阶 × 透明度档」聚合，保持低开销高帧率
                const paths: Path2D[][] = GRADIENT_STOPS.map(() => Array.from({ length: ALPHA_BUCKETS + 1 }, () => new Path2D()));
                const minScanX = Math.max(firstX, firstX + Math.floor((cx - half * 1.15 - firstX) / step) * step);
                const maxScanX = Math.min(width + step, cx + half * 1.15);
                const minScanY = Math.max(firstY, firstY + Math.floor((cy - half * 1.15 - firstY) / step) * step);
                const maxScanY = Math.min(height + step, cy + half * 1.15);

                for (let x = minScanX; x <= maxScanX; x += step) {
                    const ix = Math.round((x - firstX) / step);
                    const nx = (x - cx) / half;
                    if (Math.abs(nx) > 1.15) continue;
                    for (let y = minScanY; y <= maxScanY; y += step) {
                        const ny = (y - cy) / half;
                        if (Math.abs(ny) > 1.15) continue;
                        const d = sampleBunnySdf(nx, ny);
                        const sigma = d >= 0 ? sigmaOut : sigmaIn;
                        const band = Math.exp(-(d * d) / (2 * sigma * sigma));
                        if (band < 0.025) continue;
                        const iy = Math.round((y - firstY) / step);
                        const luster = 0.76 + 0.24 * dotHash(ix, iy, 37);
                        const alpha = band * waveAlpha * luster;
                        if (alpha < 0.015) continue;
                        const gx = (x - cx) / (half * 0.95);
                        const gy = (y - cy) / (half * 0.95);
                        const wave = Math.sin(gy * 2.0) * 0.14 + (dotHash(ix, iy, 71) - 0.5) * 0.12;
                        const colorT = clamp(0.5 + gx * 0.55 - gy * 0.16 + wave, 0, 1);
                        const paletteIndex = Math.min(GRADIENT_STOPS.length - 1, Math.floor(colorT * GRADIENT_STOPS.length));
                        const bucket = Math.min(ALPHA_BUCKETS, Math.max(1, Math.round(alpha * ALPHA_BUCKETS)));
                        paths[paletteIndex][bucket].rect(x - radius, y - radius, radius * 2, radius * 2);
                    }
                }
                for (let paletteIndex = 0; paletteIndex < GRADIENT_STOPS.length; paletteIndex += 1) {
                    const [r, g, b] = GRADIENT_STOPS[paletteIndex];
                    for (let bucket = 1; bucket <= ALPHA_BUCKETS; bucket += 1) {
                        context.fillStyle = `rgba(${r},${g},${b},${((bucket / ALPHA_BUCKETS) * 0.88).toFixed(3)})`;
                        context.fill(paths[paletteIndex][bucket]);
                    }
                }
            }

            frame = requestAnimationFrame(render);
        };
        frame = requestAnimationFrame(render);
        window.addEventListener("resize", resize);

        return () => {
            cancelAnimationFrame(frame);
            unsubscribe();
            window.removeEventListener("resize", resize);
        };
    }, []);

    return <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden />;
}
