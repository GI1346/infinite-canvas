import { useEffect, useRef } from "react";

import { finishNodeDustReassembly, onNodeDustEvent, type DustCloud } from "@/lib/canvas/canvas-node-dust";
import type { ViewportTransform } from "@/types/canvas";

/**
 * Full-viewport particle layer for Dust Delete (right-to-left grain disintegration)
 * and Ctrl+Z Undo (left-to-right grain reassembly).
 * Sleeps with zero rAF overhead whenever no particle clouds are active.
 */
export function CanvasNodeDustLayer({ viewportRef }: { viewportRef: React.RefObject<ViewportTransform> }) {
    const canvasRef = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) return;

        let width = 0;
        let height = 0;
        let dpr = 1;
        let frameData: ImageData | null = null;
        let f32: Uint32Array | null = null;

        const resize = () => {
            const rect = canvas.getBoundingClientRect();
            dpr = Math.min(2, window.devicePixelRatio || 1);
            width = Math.max(1, rect.width);
            height = Math.max(1, rect.height);
            canvas.width = Math.max(1, Math.round(width * dpr));
            canvas.height = Math.max(1, Math.round(height * dpr));
            frameData = ctx.createImageData(canvas.width, canvas.height);
            f32 = new Uint32Array(frameData.data.buffer);
        };
        resize();

        const observer = new ResizeObserver(resize);
        observer.observe(canvas);

        const activeClouds = new Map<string, DustCloud>();
        let rafId: number | null = null;
        let clock = 0;
        let lastNow = 0;

        const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        const dustLifetime = reduce ? 0.2 : 1.15;
        const undoDuration = reduce ? 0.16 : 0.68;

        const stopLoop = () => {
            if (rafId !== null) {
                cancelAnimationFrame(rafId);
                rafId = null;
            }
            ctx.clearRect(0, 0, canvas.width, canvas.height);
        };

        const tick = (now: number) => {
            if (!activeClouds.size) {
                rafId = null;
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                return;
            }

            const dt = lastNow ? Math.min((now - lastNow) / 1000, 1 / 30) : 1 / 60;
            lastNow = now;
            clock += dt;

            if (!frameData || !f32) {
                rafId = requestAnimationFrame(tick);
                return;
            }

            const pixels = f32;
            pixels.fill(0);
            const CWp = canvas.width;
            const CHp = canvas.height;
            const vp = viewportRef.current || { x: 0, y: 0, k: 1 };
            const vk = Math.max(vp.k, 0.05);
            const vxOffset = vp.x;
            const vyOffset = vp.y;

            const finishedIds: string[] = [];

            activeClouds.forEach((P, nodeId) => {
                const sz = Math.max(1, Math.round(P.grainPx * dpr));
                const invCapK = 1 / P.captureK;
                const gravity = 60 * invCapK;
                const flutterAmp = 10 * invCapK;
                const arcLift = 18 * invCapK;
                let alive = 0;

                for (let i = 0; i < P.n; i++) {
                    let wx: number;
                    let wy: number;
                    let a: number;

                    if (P.state === "settling") {
                        wx = P.hx[i];
                        wy = P.hy[i];
                        a = 1;
                    } else if (P.state === "back") {
                        const raw = (clock - P.t1 - P.d2[i]) / undoDuration;
                        const u = raw <= 0 ? 0 : raw >= 1 ? 1 : raw;
                        const e = 1 - Math.pow(1 - u, 3);
                        const stayedHome = Math.abs(P.sx[i] - P.hx[i]) < 0.01 && Math.abs(P.sy[i] - P.hy[i]) < 0.01;
                        wx = P.sx[i] + (P.hx[i] - P.sx[i]) * e;
                        wy = P.sy[i] + (P.hy[i] - P.sy[i]) * e - (stayedHome ? 0 : Math.sin(u * Math.PI) * arcLift * (((i * 7919) % 13) / 13));
                        a = stayedHome ? 1 : u > 0 ? Math.min(1, 0.15 + u * 1.6) : 0;
                        if (u < 1) alive += 1;
                    } else {
                        const age = clock - P.t0 - P.dl[i];
                        if (age <= 0) {
                            wx = P.hx[i];
                            wy = P.hy[i];
                            a = 1;
                            alive += 1;
                        } else {
                            wx = P.hx[i] + P.vx[i] * age + Math.sin(age * 4 + i) * flutterAmp * age;
                            wy = P.hy[i] + P.vy[i] * age + gravity * age * age;
                            a = 1 - age / dustLifetime;
                            if (a > 0) alive += 1;
                        }
                    }

                    P.px[i] = wx;
                    P.py[i] = wy;
                    if (a <= 0) continue;

                    const sx = wx * vk + vxOffset;
                    const sy = wy * vk + vyOffset;
                    const ix = Math.round(sx * dpr);
                    const iy = Math.round(sy * dpr);
                    if (ix < 0 || iy < 0 || ix + sz >= CWp || iy + sz >= CHp) continue;

                    const col = P.col[i];
                    const alphaByte = Math.round(((col >>> 24) & 0xff) * a);
                    if (alphaByte <= 0) continue;
                    const cc = ((col & 0x00ffffff) | (alphaByte << 24)) >>> 0;

                    for (let yy = 0; yy < sz; yy++) {
                        const row = (iy + yy) * CWp + ix;
                        for (let xx = 0; xx < sz; xx++) {
                            pixels[row + xx] = cc;
                        }
                    }
                }

                if (P.state === "settling") {
                    P.settleFrames -= 1;
                    if (P.settleFrames <= 0) {
                        finishedIds.push(nodeId);
                    }
                } else if (alive === 0) {
                    if (P.state === "dust") {
                        P.state = "gone";
                        finishedIds.push(nodeId);
                    } else if (P.state === "back") {
                        // Reveal real DOM node now and keep painted particles for 2 frames so handoff has zero flicker.
                        finishNodeDustReassembly(nodeId);
                        P.state = "settling";
                        P.settleFrames = 2;
                    }
                }
            });

            for (const id of finishedIds) {
                activeClouds.delete(id);
            }

            ctx.putImageData(frameData, 0, 0);

            if (activeClouds.size > 0) {
                rafId = requestAnimationFrame(tick);
            } else {
                rafId = null;
                ctx.clearRect(0, 0, canvas.width, canvas.height);
            }
        };

        const ensureLoop = () => {
            if (rafId !== null) return;
            lastNow = performance.now();
            rafId = requestAnimationFrame(tick);
        };

        const unsubscribe = onNodeDustEvent((event) => {
            if (event.type === "clear") {
                activeClouds.clear();
                stopLoop();
                return;
            }

            if (event.type === "delete") {
                for (const cloud of event.clouds) {
                    cloud.t0 = clock;
                    cloud.state = "dust";
                    activeClouds.set(cloud.nodeId, cloud);
                }
                ensureLoop();
                return;
            }

            if (event.type === "undo") {
                for (const cloud of event.clouds) {
                    cloud.t1 = clock;
                    cloud.state = "back";
                    activeClouds.set(cloud.nodeId, cloud);
                }
                ensureLoop();
            }
        });

        return () => {
            unsubscribe();
            observer.disconnect();
            stopLoop();
        };
    }, [viewportRef]);

    return <canvas ref={canvasRef} aria-hidden="true" className="pointer-events-none absolute inset-0 z-[85] h-full w-full" />;
}
