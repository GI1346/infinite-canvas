import { useEffect, useRef, useState } from "react";

import { clampNum, createSpring, isSpringSettled, prefersReducedMotion, stepSpring, tuneSpring } from "@/lib/motion-spring";
import { useThemeStore } from "@/stores/use-theme-store";

type DownloadMorphEvent =
    | { type: "start"; label: string; durationMs: number }
    | { type: "picking" }
    | { type: "done"; label?: string }
    | { type: "cancel" };

type Listener = (event: DownloadMorphEvent) => void;
const listeners = new Set<Listener>();

function emitDownloadMorph(event: DownloadMorphEvent) {
    listeners.forEach((listener) => listener(event));
}

export function startDownloadMorph(label = "正在下载图片…", durationMs = 580) {
    emitDownloadMorph({ type: "start", label, durationMs });
}

export function markDownloadMorphPicking() {
    emitDownloadMorph({ type: "picking" });
}

export function completeDownloadMorph(label?: string) {
    emitDownloadMorph({ type: "done", label });
}

export function cancelDownloadMorph() {
    emitDownloadMorph({ type: "cancel" });
}

const FULL_WIDTH = 212;
const DOT_WIDTH = 44;

/**
 * Click-triggered Download Morph Pill (adapted from DesignBookmark Hold Button):
 * Sweeps white inverted progress fill across the pill -> opens save-location picker ->
 * morphs smoothly into an emerald green circle and draws the animated SVG checkmark.
 */
export function CanvasDownloadMorphOverlay() {
    const colorTheme = useThemeStore((state) => state.theme);
    const [visible, setVisible] = useState(false);
    const [done, setDone] = useState(false);
    const [label, setLabel] = useState("正在下载图片…");
    const [caption, setCaption] = useState<string | null>(null);

    const pillRef = useRef<HTMLDivElement>(null);
    const fillRef = useRef<HTMLSpanElement>(null);
    const topLabelRef = useRef<HTMLSpanElement>(null);

    useEffect(() => {
        const p = createSpring(0, 260, 14);
        const W = createSpring(FULL_WIDTH, 320, 20);
        const sc = createSpring(0.85, 520, 20);
        const shake = createSpring(0, 700, 9);

        let phase: "idle" | "filling" | "picking" | "done" | "canceling" = "idle";
        let fillDurationSec = 0.58;
        let hideTimer: ReturnType<typeof setTimeout> | null = null;
        let rafId: number | null = null;
        let lastNow = 0;

        const clearTimers = () => {
            if (hideTimer) {
                clearTimeout(hideTimer);
                hideTimer = null;
            }
        };

        const renderDom = () => {
            const w = Math.max(DOT_WIDTH, W.x);
            const fw = clampNum(p.x, 0, 1) * w;
            if (pillRef.current) {
                pillRef.current.style.width = `${w.toFixed(2)}px`;
                pillRef.current.style.transform = `translate3d(${shake.x.toFixed(2)}px, 0, 0) scale(${sc.x.toFixed(4)})`;
            }
            if (fillRef.current) {
                fillRef.current.style.width = `${fw.toFixed(2)}px`;
            }
            if (topLabelRef.current) {
                topLabelRef.current.style.clipPath = `inset(0 ${Math.max(0, w - fw).toFixed(2)}px 0 0)`;
            }
        };

        const wake = () => {
            if (rafId !== null) return;
            lastNow = performance.now();
            rafId = requestAnimationFrame(tick);
        };

        const tick = (now: number) => {
            const dt = Math.min((now - lastNow) / 1000, 1 / 30);
            lastNow = now;
            const sub = 4;
            for (let k = 0; k < sub; k++) {
                const sdt = dt / sub;
                if (phase === "filling") {
                    p.x = Math.min(1, p.x + sdt / fillDurationSec);
                    p.v = 0;
                    p.t = p.x;
                } else {
                    stepSpring(p, sdt);
                }
                stepSpring(W, sdt);
                stepSpring(sc, sdt);
                stepSpring(shake, sdt);
            }
            renderDom();

            const busy =
                phase === "filling" ||
                !isSpringSettled(p, 0.004) ||
                !isSpringSettled(W, 0.15) ||
                !isSpringSettled(sc, 0.004) ||
                !isSpringSettled(shake, 0.15);

            if (!busy) {
                rafId = null;
                return;
            }
            rafId = requestAnimationFrame(tick);
        };

        const onEvent = (event: DownloadMorphEvent) => {
            clearTimers();
            if (event.type === "start") {
                const reduce = prefersReducedMotion();
                fillDurationSec = reduce ? 0.12 : Math.max(0.25, event.durationMs / 1000);
                phase = "filling";
                setLabel(event.label);
                setCaption(null);
                setDone(false);
                setVisible(true);
                p.x = 0; p.v = 0; p.t = 0;
                W.x = W.t = FULL_WIDTH; W.v = 0;
                sc.x = 0.88; sc.v = 0; sc.t = 1;
                shake.x = 0; shake.v = 0; shake.t = 0;
                requestAnimationFrame(() => {
                    renderDom();
                    wake();
                });
                return;
            }
            if (event.type === "picking") {
                phase = "picking";
                p.x = p.t = 1; p.v = 0;
                setCaption("请选择保存位置…");
                renderDom();
                wake();
                return;
            }
            if (event.type === "done") {
                phase = "done";
                p.x = p.t = 1; p.v = 0;
                setDone(true);
                setCaption(event.label || "下载完成");
                tuneSpring(W, 320, 20);
                W.t = DOT_WIDTH;
                sc.t = 1;
                sc.v += 2.4;
                wake();
                hideTimer = setTimeout(() => {
                    setVisible(false);
                    setDone(false);
                    setCaption(null);
                    phase = "idle";
                }, 1350);
                return;
            }
            if (event.type === "cancel") {
                phase = "canceling";
                setDone(false);
                setCaption(null);
                tuneSpring(p, 260, 14);
                p.t = 0;
                shake.v += 180;
                wake();
                hideTimer = setTimeout(() => {
                    setVisible(false);
                    phase = "idle";
                }, 420);
            }
        };

        listeners.add(onEvent);
        return () => {
            listeners.delete(onEvent);
            clearTimers();
            if (rafId !== null) cancelAnimationFrame(rafId);
        };
    }, []);

    if (!visible) return null;

    const isDark = colorTheme === "dark";
    const surfaceBg = isDark ? "#222731" : "#ffffff";
    const surfaceText = isDark ? "#f3f4f6" : "#17181a";
    const fillBg = isDark ? "#ffffff" : "#17181a";
    const invertedText = isDark ? "#0a0c10" : "#f5f7fa";

    return (
        <div
            data-download-morph-overlay
            data-canvas-overlay
            data-canvas-no-zoom
            className="pointer-events-none fixed bottom-20 left-1/2 z-[140] flex -translate-x-1/2 flex-col items-center gap-2"
            role="status"
            aria-live="polite"
        >
            <div
                ref={pillRef}
                className="relative h-11 overflow-hidden rounded-full border shadow-2xl will-change-transform"
                style={{
                    background: done ? "#34d17a" : surfaceBg,
                    borderColor: done ? "#34d17a" : isDark ? "rgba(255,255,255,0.12)" : "rgba(23,24,26,0.12)",
                    color: surfaceText,
                    transition: "background-color 220ms ease, border-color 220ms ease",
                }}
            >
                <span
                    className="absolute inset-0 flex items-center justify-center gap-2 whitespace-nowrap text-[13px] font-semibold transition-all duration-200"
                    style={{ opacity: done ? 0 : 1, filter: done ? "blur(4px)" : "none" }}
                >
                    <svg className="size-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <path d="M7 10l5 5 5-5" />
                        <path d="M12 15V3" />
                    </svg>
                    <span>{label}</span>
                </span>
                <span
                    ref={fillRef}
                    aria-hidden="true"
                    className="absolute inset-y-0 left-0 rounded-full"
                    style={{ background: fillBg, opacity: done ? 0 : 1, transition: "opacity 160ms ease" }}
                />
                <span
                    ref={topLabelRef}
                    aria-hidden="true"
                    className="absolute inset-0 flex items-center justify-center gap-2 whitespace-nowrap text-[13px] font-semibold transition-all duration-200"
                    style={{ color: invertedText, opacity: done ? 0 : 1, filter: done ? "blur(4px)" : "none" }}
                >
                    <svg className="size-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <path d="M7 10l5 5 5-5" />
                        <path d="M12 15V3" />
                    </svg>
                    <span>{label}</span>
                </span>
                <svg
                    className="absolute left-1/2 top-1/2 size-6 -translate-x-1/2 -translate-y-1/2"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="#04140a"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    style={{ opacity: done ? 1 : 0, transition: "opacity 120ms ease 100ms" }}
                >
                    <path
                        d="M5 12.5l4.5 4.5L19 7.5"
                        style={{
                            strokeDasharray: 24,
                            strokeDashoffset: done ? 0 : 24,
                            transition: "stroke-dashoffset 440ms cubic-bezier(0.65, 0, 0.35, 1) 140ms",
                        }}
                    />
                </svg>
            </div>
            {caption ? (
                <span
                    className="rounded-full border px-3 py-0.5 text-[11px] font-medium shadow-sm backdrop-blur-md"
                    style={{
                        background: isDark ? "rgba(22, 26, 33, 0.9)" : "rgba(255, 255, 255, 0.94)",
                        borderColor: isDark ? "rgba(255,255,255,0.1)" : "rgba(23,24,26,0.1)",
                        color: surfaceText,
                    }}
                >
                    {caption}
                </span>
            ) : null}
        </div>
    );
}
