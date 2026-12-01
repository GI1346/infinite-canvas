import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";

import { clampNum, createSpring, stepSpring } from "@/lib/motion-spring";

const WIRE = 34;
const SHADE_H = 28;
const AX = 15;
const AY = SHADE_H - 2;
const SEG_COUNT = 12;
const SEG_LEN = 5.5;
const CORD_LEN = SEG_COUNT * SEG_LEN;
const CLICK_STRETCH = 15;
const MAX_STRETCH = 40;
const STAGE_W = 140;
const STAGE_H = 190;
const PIVOT_X = STAGE_W / 2;

type RopePoint = { x: number; y: number; vx: number; vy: number };

function triggerBulbViewTransition(
    bx: number,
    by: number,
    nextTheme: "light" | "dark",
    onThemeChange: (next: "light" | "dark") => void,
) {
    const apply = () => {
        document.documentElement.classList.remove("warm");
        document.documentElement.classList.toggle("dark", nextTheme === "dark");
        document.documentElement.style.colorScheme = nextTheme;
        onThemeChange(nextTheme);
    };

    if (typeof document.startViewTransition !== "function") {
        apply();
        return;
    }

    const vw = window.visualViewport?.width ?? window.innerWidth;
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const maxRadius = Math.hypot(Math.max(bx, vw - bx), Math.max(by, vh - by)) + 24;
    const clipPath = [`circle(0px at ${bx.toFixed(1)}px ${by.toFixed(1)}px)`, `circle(${maxRadius.toFixed(1)}px at ${bx.toFixed(1)}px ${by.toFixed(1)}px)`];

    const root = document.documentElement;
    root.dataset.magicuiThemeVt = "active";
    root.style.setProperty("--magicui-theme-toggle-vt-duration", "520ms");
    root.style.setProperty("--magicui-theme-vt-clip-from", clipPath[0]);
    const cleanup = () => {
        delete root.dataset.magicuiThemeVt;
        root.style.removeProperty("--magicui-theme-toggle-vt-duration");
        root.style.removeProperty("--magicui-theme-vt-clip-from");
    };

    const transition = document.startViewTransition(() => {
        flushSync(apply);
    });
    if (typeof transition?.finished?.finally === "function") {
        transition.finished.finally(cleanup);
    } else {
        cleanup();
    }
    transition?.ready?.then(() => {
        document.documentElement.animate(
            { clipPath },
            { duration: 520, easing: "cubic-bezier(0.22, 1, 0.36, 1)", pseudoElement: "::view-transition-new(root)" },
        );
    }).catch(() => undefined);
}

/**
 * Permanent hanging Pull Cord lamp mounted directly beneath the top-right "主题" button.
 * Only the pill bead is interactive (pointer-events-auto); the surrounding area passes all
 * pointer events cleanly through to the canvas underneath.
 */
export function CanvasThemePullCord({
    theme,
    onThemeChange,
}: {
    theme: "light" | "dark";
    onThemeChange: (next: "light" | "dark") => void;
}) {
    const rootRef = useRef<HTMLDivElement>(null);
    const wirePathRef = useRef<SVGPathElement>(null);
    const cordPathRef = useRef<SVGPathElement>(null);
    const lampRef = useRef<HTMLDivElement>(null);
    const headRef = useRef<HTMLDivElement>(null);
    const bulbRef = useRef<HTMLSpanElement>(null);
    const beadRef = useRef<HTMLSpanElement>(null);
    const grabRef = useRef<HTMLButtonElement>(null);

    const themeRef = useRef(theme);
    const onThemeChangeRef = useRef(onThemeChange);
    onThemeChangeRef.current = onThemeChange;

    const apiRef = useRef<{ syncExternalTheme: (isLight: boolean) => void } | null>(null);

    useEffect(() => {
        const prev = themeRef.current;
        themeRef.current = theme;
        if (prev !== theme) {
            apiRef.current?.syncExternalTheme(theme === "light");
        }
    }, [theme]);

    useEffect(() => {
        const root = rootRef.current;
        const grab = grabRef.current;
        if (!root || !grab) return;

        const TH = createSpring(0, 46, 3);
        const TUG = createSpring(0, 300, 13);
        const BP = createSpring(1, 420, 13);
        const HX = createSpring(0, 210, 22);
        const HY = createSpring(0, 210, 22);
        const K = createSpring(1, 300, 17);

        let isLight = themeRef.current === "light";
        let armed = true;
        let held: { id: number; x: number; y: number; ox: number; oy: number; moved: number; sx: number; sy: number; flipped: boolean } | null = null;
        let ghost = false;
        let ghostReleaseTimer: ReturnType<typeof setTimeout> | null = null;
        let side = 1;
        let idleFrames = 0;
        let rafId: number | null = null;
        let lastNow = 0;

        const anchor = (): [number, number] => {
            const c = Math.cos(TH.x);
            const s = Math.sin(TH.x);
            const y = WIRE + TUG.x + AY;
            return [PIVOT_X + AX * c - y * s, AX * s + y * c];
        };

        const bulbLocal = (): [number, number] => {
            const c = Math.cos(TH.x);
            const s = Math.sin(TH.x);
            const y = WIRE + TUG.x + 28;
            return [PIVOT_X - y * s, y * c];
        };

        const pts: RopePoint[] = [];
        {
            const [ax, ay] = anchor();
            for (let i = 0; i <= SEG_COUNT; i++) {
                pts.push({ x: ax, y: ay + i * SEG_LEN, vx: 0, vy: 0 });
            }
        }

        const wake = () => {
            idleFrames = 0;
            if (rafId !== null) return;
            lastNow = performance.now();
            rafId = requestAnimationFrame(loop);
        };

        const flip = (nextLight = !isLight, emit = true) => {
            if (nextLight === isLight) return;
            isLight = nextLight;
            grab.setAttribute("aria-checked", String(isLight));
            BP.x = isLight ? 1.35 : 0.8;
            TUG.v += 130;
            wake();
            if (emit) {
                const rect = root.getBoundingClientRect();
                const [blx, bly] = bulbLocal();
                triggerBulbViewTransition(rect.left + blx, rect.top + bly, isLight ? "light" : "dark", onThemeChangeRef.current);
            }
        };

        apiRef.current = {
            syncExternalTheme: (nextLight: boolean) => {
                flip(nextLight, false);
            },
        };

        const clearGhostTimer = () => {
            if (ghostReleaseTimer) {
                clearTimeout(ghostReleaseTimer);
                ghostReleaseTimer = null;
            }
        };

        const pull = () => {
            if (ghost || held) return;
            const b = pts[SEG_COUNT];
            ghost = true;
            armed = true;
            side = -side;
            HX.x = b.x;
            HY.x = b.y;
            HX.v = b.vx;
            HY.v = b.vy;
            const [ax, ay] = anchor();
            HX.t = ax + side * 14;
            HY.t = ay + CORD_LEN + 48;
            clearGhostTimer();
            ghostReleaseTimer = setTimeout(() => {
                ghost = false;
            }, 950);
            wake();
        };

        const localPoint = (event: PointerEvent): [number, number] => {
            const rect = root.getBoundingClientRect();
            return [event.clientX - rect.left, event.clientY - rect.top];
        };

        const onPointerDown = (event: PointerEvent) => {
            event.stopPropagation();
            const [x, y] = localPoint(event);
            const b = pts[SEG_COUNT];
            held = { id: event.pointerId, x: b.x, y: b.y, ox: b.x - x, oy: b.y - y, moved: 0, sx: x, sy: y, flipped: false };
            ghost = false;
            clearGhostTimer();
            armed = true;
            try { grab.setPointerCapture(event.pointerId); } catch {}
            grab.classList.add("cursor-grabbing");
            wake();
        };

        const onPointerMove = (event: PointerEvent) => {
            if (!held || event.pointerId !== held.id) return;
            const [x, y] = localPoint(event);
            held.x = x + held.ox;
            held.y = y + held.oy;
            held.moved = Math.max(held.moved, Math.hypot(x - held.sx, y - held.sy));
            wake();
        };

        const onPointerEnd = (event: PointerEvent) => {
            if (!held || event.pointerId !== held.id) return;
            const tap = held.moved < 5 && !held.flipped && event.type === "pointerup";
            held = null;
            grab.classList.remove("cursor-grabbing");
            if (tap) pull();
            else wake();
        };

        const onKeyClick = (event: MouseEvent) => {
            event.stopPropagation();
            if (!event.detail) pull();
        };

        grab.addEventListener("pointerdown", onPointerDown);
        grab.addEventListener("pointermove", onPointerMove);
        grab.addEventListener("pointerup", onPointerEnd);
        grab.addEventListener("pointercancel", onPointerEnd);
        grab.addEventListener("click", onKeyClick);

        const renderDom = () => {
            const th = TH.x;
            const tug = TUG.x;
            const b = pts[SEG_COUNT];
            const e = pts[SEG_COUNT - 1];

            let d = `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
            for (let i = 1; i < SEG_COUNT; i++) {
                d += `Q${pts[i].x.toFixed(1)} ${pts[i].y.toFixed(1)} ${((pts[i].x + pts[i + 1].x) / 2).toFixed(1)} ${((pts[i].y + pts[i + 1].y) / 2).toFixed(1)}`;
            }
            d += `L${b.x.toFixed(1)} ${b.y.toFixed(1)}`;

            const ang = Math.atan2(e.x - b.x, b.y - e.y);
            const wl = WIRE + tug - 2;
            const wd = `M${PIVOT_X.toFixed(1)} -2L${(PIVOT_X - Math.sin(th) * wl).toFixed(2)} ${(Math.cos(th) * wl).toFixed(2)}`;

            if (lampRef.current) lampRef.current.style.transform = `rotate(${th.toFixed(4)}rad)`;
            if (wirePathRef.current) wirePathRef.current.setAttribute("d", wd);
            if (headRef.current) headRef.current.style.transform = `translateY(${(WIRE + tug).toFixed(2)}px)`;
            if (bulbRef.current) bulbRef.current.style.transform = `scale(${BP.x.toFixed(4)})`;
            if (cordPathRef.current) cordPathRef.current.setAttribute("d", d);
            if (beadRef.current) beadRef.current.style.transform = `translate(${b.x.toFixed(2)}px, ${b.y.toFixed(2)}px) rotate(${ang.toFixed(4)}rad)`;
            grab.style.transform = `translate(${b.x.toFixed(2)}px, ${b.y.toFixed(2)}px)`;
        };

        const stepPhysics = (dt: number) => {
            [TH, TUG, BP, HX, HY, K].forEach((s) => stepSpring(s, dt));
            if (dt <= 0) return;

            const [ax, ay] = anchor();
            const p: [number, number] | null = held ? [held.x, held.y] : ghost ? [HX.x, HY.x] : null;
            const b = pts[SEG_COUNT];
            let px = 0;
            let py = 0;
            let stretch = 0;
            let lean = 0;

            if (p) {
                const dx = p[0] - ax;
                const dy = p[1] - ay;
                const d = Math.hypot(dx, dy) || 1;
                const over = Math.max(0, d - CORD_LEN);
                const give = MAX_STRETCH * (1 - Math.exp(-over / 55));
                const r = Math.min(d, CORD_LEN) + give;
                px = ax + (dx / d) * r;
                py = ay + (dy / d) * r;
                stretch = give;
                lean = over > 0 ? dx / d : 0;
                if (over > 0) {
                    K.x = K.t = r / CORD_LEN;
                    K.v = 0;
                }
                if (armed && give > CLICK_STRETCH) {
                    armed = false;
                    flip(!isLight, true);
                    if (held) {
                        held.flipped = true;
                    } else {
                        clearGhostTimer();
                        ghostReleaseTimer = setTimeout(() => {
                            ghost = false;
                        }, 120);
                    }
                }
            }
            if (!p || !stretch) K.t = 1;

            const seg = SEG_LEN * Math.max(1, K.x);
            TUG.t = stretch * 0.22;
            TH.t = clampNum((-lean * stretch) / MAX_STRETCH * 0.5, -0.3, 0.3);

            const prev = pts.map((q) => [q.x, q.y]);
            for (let i = 1; i <= SEG_COUNT; i++) {
                const q = pts[i];
                const damp = Math.exp(-(i === SEG_COUNT ? 1.15 : 2.5) * dt);
                q.vy += 2400 * dt;
                q.vx *= damp;
                q.vy *= damp;
                const sp = Math.hypot(q.vx, q.vy);
                if (sp > 2200) {
                    q.vx *= 2200 / sp;
                    q.vy *= 2200 / sp;
                }
                q.x += q.vx * dt;
                q.y += q.vy * dt;
            }
            for (let it = 0; it < 8; it++) {
                pts[0].x = ax;
                pts[0].y = ay;
                if (p) {
                    b.x = px;
                    b.y = py;
                }
                for (let i = 0; i < SEG_COUNT; i++) {
                    const a = pts[i];
                    const c = pts[i + 1];
                    const dx = c.x - a.x;
                    const dy = c.y - a.y;
                    const d = Math.hypot(dx, dy) || 1e-6;
                    const f = ((d - seg) / d) * 0.5;
                    const wa = i === 0 ? 0 : 1;
                    const wc = i + 1 === SEG_COUNT ? (p ? 0 : 0.3) : 1;
                    const sum = wa + wc || 1;
                    a.x += ((dx * f * wa) / sum) * 2;
                    a.y += ((dy * f * wa) / sum) * 2;
                    c.x -= ((dx * f * wc) / sum) * 2;
                    c.y -= ((dy * f * wc) / sum) * 2;
                }
            }
            pts[0].x = ax;
            pts[0].y = ay;
            if (p) {
                b.x = px;
                b.y = py;
            }
            for (let i = 1; i <= SEG_COUNT; i++) {
                pts[i].vx = (pts[i].x - prev[i][0]) / dt;
                pts[i].vy = (pts[i].y - prev[i][1]) / dt;
            }
        };

        const loop = (now: number) => {
            const dt = Math.min((now - lastNow) / 1000, 1 / 30);
            lastNow = now;
            const sub = 4;
            for (let s = 0; s < sub; s++) {
                stepPhysics(dt / sub);
            }
            renderDom();

            const b = pts[SEG_COUNT];
            const moving =
                Boolean(held) ||
                ghost ||
                Math.hypot(b.vx, b.vy) > 2.5 ||
                Math.abs(TH.v) > 0.005 ||
                Math.abs(TH.x - TH.t) > 0.002 ||
                Math.abs(TUG.v) > 0.5 ||
                Math.abs(TUG.x - TUG.t) > 0.1 ||
                Math.abs(BP.x - BP.t) > 0.004;

            if (moving) {
                idleFrames = 0;
            } else {
                idleFrames += 1;
            }

            if (idleFrames > 45) {
                rafId = null;
                return;
            }
            rafId = requestAnimationFrame(loop);
        };

        renderDom();
        wake();

        return () => {
            apiRef.current = null;
            clearGhostTimer();
            if (rafId !== null) cancelAnimationFrame(rafId);
            grab.removeEventListener("pointerdown", onPointerDown);
            grab.removeEventListener("pointermove", onPointerMove);
            grab.removeEventListener("pointerup", onPointerEnd);
            grab.removeEventListener("pointercancel", onPointerEnd);
            grab.removeEventListener("click", onKeyClick);
        };
    }, []);

    const isLight = theme === "light";

    return (
        <div
            ref={rootRef}
            data-theme-pull-cord
            data-canvas-overlay
            data-canvas-no-zoom
            className="pointer-events-none absolute left-1/2 top-full z-[58] -translate-x-1/2 overflow-visible"
            style={{ width: STAGE_W, height: STAGE_H }}
        >
            <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
                <path
                    ref={wirePathRef}
                    fill="none"
                    stroke={isLight ? "#85847e" : "#7c8594"}
                    strokeWidth={1.6}
                    strokeLinecap="round"
                />
            </svg>
            <div ref={lampRef} className="pointer-events-none absolute top-0 h-0 w-0 origin-top-left" style={{ left: PIVOT_X }}>
                <div ref={headRef} className="absolute left-0 top-0 will-change-transform">
                    <span
                        ref={bulbRef}
                        className="absolute block rounded-full transition-colors duration-200 will-change-transform"
                        style={{
                            left: -8,
                            top: 19,
                            width: 16,
                            height: 16,
                            background: isLight ? "#ffd23f" : "rgba(255,255,255,0.18)",
                        }}
                    />
                    <span
                        className="absolute block transition-colors duration-200"
                        style={{
                            left: -26,
                            top: 0,
                            width: 52,
                            height: SHADE_H,
                            borderRadius: "26px 26px 6px 6px / 24px 24px 6px 6px",
                            background: isLight ? "#e2e4e8" : "#2d333d",
                        }}
                    />
                    <span
                        className="absolute block transition-colors duration-200"
                        style={{
                            left: -4.5,
                            top: -5,
                            width: 9,
                            height: 7,
                            borderRadius: "3px 3px 0 0",
                            background: isLight ? "#85847e" : "#6b7280",
                        }}
                    />
                </div>
            </div>
            <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
                <path
                    ref={cordPathRef}
                    fill="none"
                    stroke={isLight ? "#85847e" : "#7c8594"}
                    strokeWidth={1.6}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                />
            </svg>
            <span
                ref={beadRef}
                aria-hidden="true"
                className="pointer-events-none absolute block rounded-full transition-colors duration-200 will-change-transform"
                style={{
                    left: -5,
                    top: -2,
                    width: 10,
                    height: 20,
                    transformOrigin: "5px 2px",
                    background: isLight ? "#17181a" : "#ffffff",
                }}
            />
            <button
                ref={grabRef}
                type="button"
                role="switch"
                aria-checked={isLight}
                aria-label="拉动灯绳切换明暗主题"
                title="拉动或点击灯珠切换深/浅主题"
                className="pointer-events-auto absolute -left-[18px] -top-[8px] h-10 w-9 cursor-grab touch-none rounded-lg bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-[#37d39b]"
            />
        </div>
    );
}
