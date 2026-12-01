import { useEffect, useRef, useState } from "react";

import { clampNum, createSpring, isSpringSettled, stepSpring, tuneSpring } from "@/lib/motion-spring";
import { useThemeStore } from "@/stores/use-theme-store";

const LEAD: [number, number] = [620, 36];
const TRAIL: [number, number] = [190, 19];

type MorphLabelSlot = {
    key: string;
    text: string;
    dir: number;
    targetOpacity: number;
    o: ReturnType<typeof createSpring>;
};

/**
 * Shared Morph Tooltip + Stretchy Hover Highlight overlay (from DesignBookmark Morph Tooltip).
 * Mount inside any `position: relative` (or `absolute`) floating toolbar container, and tag
 * each interactive tool button with `data-morph-tip="提示文案"`.
 */
export function CanvasMorphToolbarOverlay({
    containerRef,
}: {
    containerRef: React.RefObject<HTMLElement | null>;
}) {
    const colorTheme = useThemeStore((state) => state.theme);
    const tipRef = useRef<HTMLDivElement>(null);
    const tailRef = useRef<HTMLSpanElement>(null);
    const hlRef = useRef<HTMLSpanElement>(null);
    const measureRef = useRef<HTMLSpanElement>(null);
    const labelElsRef = useRef<Map<string, HTMLSpanElement>>(new Map());
    const slotsRef = useRef<MorphLabelSlot[]>([]);
    const [renderSlots, setRenderSlots] = useState<Array<{ key: string; text: string }>>([]);

    useEffect(() => {
        const bar = containerRef.current;
        if (!bar) return;

        const TL = createSpring(0, ...LEAD);
        const TR = createSpring(0, ...LEAD);
        const TX = createSpring(0, 300, 22);
        const HL = createSpring(0, ...LEAD);
        const HR = createSpring(0, ...LEAD);
        const A = createSpring(0, 420, 24);

        let activeBtn: HTMLElement | null = null;
        let activeCenter = 0;
        let hlTop = 4;
        let hlHeight = 30;
        let hideTimer: ReturnType<typeof setTimeout> | null = null;
        let rafId: number | null = null;
        let lastNow = 0;
        let seq = 0;

        const cancelHide = () => {
            if (hideTimer) {
                clearTimeout(hideTimer);
                hideTimer = null;
            }
        };

        const measureTextWidth = (text: string) => {
            const probe = measureRef.current;
            if (!probe) return Math.max(48, text.length * 13 + 22);
            probe.textContent = text;
            return Math.max(44, Math.ceil(probe.offsetWidth) + 2);
        };

        const wake = () => {
            if (rafId !== null) return;
            lastNow = performance.now();
            rafId = requestAnimationFrame(tick);
        };

        const syncSlotList = () => {
            setRenderSlots(slotsRef.current.map((s) => ({ key: s.key, text: s.text })));
        };

        const pointTo = (btn: HTMLElement) => {
            cancelHide();
            const text = btn.getAttribute("data-morph-tip")?.trim();
            if (!text) return;

            const barRect = bar.getBoundingClientRect();
            const btnRect = btn.getBoundingClientRect();
            const left = btnRect.left - barRect.left;
            const width = btnRect.width;
            const center = left + width / 2;
            hlTop = btnRect.top - barRect.top;
            hlHeight = btnRect.height;

            const tipW = measureTextWidth(text);
            const half = tipW / 2;

            if (btn === activeBtn && slotsRef.current.some((s) => s.targetOpacity === 1 && s.text === text)) {
                A.t = 1;
                TL.t = center - half;
                TR.t = center + half;
                TX.t = center;
                HL.t = left;
                HR.t = left + width;
                wake();
                return;
            }

            const dir = !activeBtn ? 0 : center >= activeCenter ? 1 : -1;
            const snap = A.x < 0.25;

            if (snap) {
                TL.x = TL.t = center - half; TL.v = 0;
                TR.x = TR.t = center + half; TR.v = 0;
                TX.x = TX.t = center; TX.v = 0;
                HL.x = HL.t = left; HL.v = 0;
                HR.x = HR.t = left + width; HR.v = 0;
                const key = `m-${++seq}`;
                const o = createSpring(1, 420, 32);
                o.x = o.t = 1;
                slotsRef.current = [{ key, text, dir: 0, targetOpacity: 1, o }];
                syncSlotList();
            } else {
                const right = dir >= 0;
                tuneSpring(TR, ...(right ? LEAD : TRAIL));
                tuneSpring(HR, ...(right ? LEAD : TRAIL));
                tuneSpring(TL, ...(right ? TRAIL : LEAD));
                tuneSpring(HL, ...(right ? TRAIL : LEAD));
                TL.t = center - half;
                TR.t = center + half;
                TX.t = center;
                HL.t = left;
                HR.t = left + width;

                slotsRef.current.forEach((slot) => {
                    if (slot.targetOpacity === 1) {
                        slot.dir = -dir;
                        slot.targetOpacity = 0;
                        slot.o.t = 0;
                    }
                });
                const key = `m-${++seq}`;
                const o = createSpring(0, 420, 32);
                o.t = 1;
                slotsRef.current = [...slotsRef.current.slice(-3), { key, text, dir, targetOpacity: 1, o }];
                syncSlotList();
            }

            activeBtn = btn;
            activeCenter = center;
            A.t = 1;
            wake();
        };

        const scheduleHide = () => {
            cancelHide();
            hideTimer = setTimeout(() => {
                hideTimer = null;
                A.t = 0;
                activeBtn = null;
                wake();
            }, 140);
        };

        const onPointerOver = (event: PointerEvent) => {
            const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-morph-tip]") : null;
            if (target && bar.contains(target) && !target.hasAttribute("disabled")) {
                pointTo(target);
            }
        };

        const onFocusIn = (event: FocusEvent) => {
            const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-morph-tip]") : null;
            if (target && bar.contains(target) && !target.hasAttribute("disabled")) {
                pointTo(target);
            }
        };

        const onClick = (event: MouseEvent) => {
            const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-morph-tip]") : null;
            if (!target || !bar.contains(target) || target.hasAttribute("disabled")) return;
            const icon = target.querySelector<HTMLElement>("svg, img") || target;
            icon.animate?.(
                [{ transform: "scale(1)" }, { transform: "scale(0.8)" }, { transform: "scale(1.08)" }, { transform: "scale(1)" }],
                { duration: 280, easing: "cubic-bezier(0.34, 1.56, 0.64, 1)" },
            );
            A.x = Math.min(A.x, 0.9);
            wake();
        };

        const tick = (now: number) => {
            const dt = Math.min((now - lastNow) / 1000, 1 / 30);
            lastNow = now;
            const sub = 4;
            for (let k = 0; k < sub; k++) {
                const sdt = dt / sub;
                stepSpring(TL, sdt);
                stepSpring(TR, sdt);
                stepSpring(TX, sdt);
                stepSpring(HL, sdt);
                stepSpring(HR, sdt);
                stepSpring(A, sdt);
                for (const slot of slotsRef.current) stepSpring(slot.o, sdt);
            }

            const barW = bar.offsetWidth || 300;
            const a = clampNum(A.x, 0, 1.15);
            const op = clampNum(A.x, 0, 1);

            const l0 = Math.min(TL.x, TR.x - 28);
            const w = Math.max(28, TR.x - l0);
            const l = clampNum(l0, -24, Math.max(-24, barW - w + 24));

            if (tipRef.current) {
                tipRef.current.style.width = `${w.toFixed(2)}px`;
                tipRef.current.style.opacity = op.toFixed(3);
                tipRef.current.style.transform = `translate3d(${l.toFixed(2)}px, ${((1 - a) * 6).toFixed(2)}px, 0) scale(${(0.72 + 0.28 * a).toFixed(4)})`;
            }

            if (tailRef.current) {
                const tx = clampNum(TX.x, l + 10, l + w - 10);
                tailRef.current.style.opacity = op.toFixed(3);
                tailRef.current.style.transform = `translate3d(${(tx - 5).toFixed(2)}px, ${((1 - a) * 8).toFixed(2)}px, 0) rotate(45deg) scale(${a.toFixed(3)})`;
            }

            if (hlRef.current) {
                const hx = clampNum(Math.min(HL.x, HR.x - 16), 2, Math.max(2, barW - 18));
                const hr = clampNum(HR.x, hx + 16, barW - 2);
                hlRef.current.style.opacity = (op * 0.95).toFixed(3);
                hlRef.current.style.top = `${hlTop.toFixed(1)}px`;
                hlRef.current.style.height = `${hlHeight.toFixed(1)}px`;
                hlRef.current.style.width = `${(hr - hx).toFixed(2)}px`;
                hlRef.current.style.transform = `translate3d(${hx.toFixed(2)}px, 0, 0)`;
            }

            let slotsBusy = false;
            let pruneNeeded = false;
            for (const slot of slotsRef.current) {
                const o = clampNum(slot.o.x, 0, 1);
                const el = labelElsRef.current.get(slot.key);
                if (el) {
                    el.style.opacity = o.toFixed(3);
                    el.style.transform = `translate3d(calc(-50% + ${(slot.dir * (1 - o) * 14).toFixed(2)}px), 0, 0)`;
                    el.style.filter = o > 0.02 && o < 0.98 ? `blur(${((1 - o) * 3).toFixed(2)}px)` : "none";
                }
                if (!isSpringSettled(slot.o, 0.008)) {
                    slotsBusy = true;
                } else if (slot.targetOpacity === 0) {
                    pruneNeeded = true;
                }
            }

            if (pruneNeeded) {
                slotsRef.current = slotsRef.current.filter((s) => s.targetOpacity === 1 || !isSpringSettled(s.o, 0.008));
                syncSlotList();
            }

            const settled =
                !slotsBusy &&
                isSpringSettled(TL) &&
                isSpringSettled(TR) &&
                isSpringSettled(TX) &&
                isSpringSettled(HL) &&
                isSpringSettled(HR) &&
                isSpringSettled(A, 0.006);

            if (settled) {
                rafId = null;
                return;
            }
            rafId = requestAnimationFrame(tick);
        };

        bar.addEventListener("pointerover", onPointerOver);
        bar.addEventListener("pointerleave", scheduleHide);
        bar.addEventListener("focusin", onFocusIn);
        bar.addEventListener("focusout", scheduleHide);
        bar.addEventListener("click", onClick, true);

        if (hlRef.current) hlRef.current.style.opacity = "0";
        if (tailRef.current) tailRef.current.style.opacity = "0";
        if (tipRef.current) tipRef.current.style.opacity = "0";

        return () => {
            cancelHide();
            if (rafId !== null) cancelAnimationFrame(rafId);
            bar.removeEventListener("pointerover", onPointerOver);
            bar.removeEventListener("pointerleave", scheduleHide);
            bar.removeEventListener("focusin", onFocusIn);
            bar.removeEventListener("focusout", scheduleHide);
            bar.removeEventListener("click", onClick, true);
        };
    }, [containerRef]);

    const isDark = colorTheme === "dark";
    const tipBg = isDark ? "#f5f7fa" : "#17181a";
    const tipFg = isDark ? "#0f1318" : "#f5f7fa";
    const hlBg = isDark ? "rgba(55, 211, 155, 0.16)" : "rgba(14, 169, 119, 0.12)";

    return (
        <>
            {/* Hidden width measurement probe */}
            <span
                ref={measureRef}
                aria-hidden="true"
                className="pointer-events-none invisible fixed -left-[9999px] top-0 whitespace-nowrap px-2.5 text-xs font-medium"
            />
            {/* Stretchy hover pill behind buttons */}
            <span
                ref={hlRef}
                aria-hidden="true"
                className="pointer-events-none absolute left-0 top-1 z-0 rounded-lg will-change-transform"
                style={{ background: hlBg }}
            />
            {/* Floating morphing tooltip tail */}
            <span
                ref={tailRef}
                aria-hidden="true"
                className="pointer-events-none absolute left-0 z-[19] size-2.5 rounded-[2.5px] will-change-transform"
                style={{ bottom: "calc(100% + 7px)", background: tipBg }}
            />
            {/* Single shared morphing tooltip */}
            <div
                ref={tipRef}
                role="tooltip"
                className="pointer-events-none absolute left-0 z-[20] h-[30px] overflow-hidden rounded-[10px] shadow-md will-change-transform"
                style={{
                    bottom: "calc(100% + 10px)",
                    background: tipBg,
                    color: tipFg,
                    transformOrigin: "50% 140%",
                }}
            >
                {renderSlots.map((slot) => (
                    <span
                        key={slot.key}
                        ref={(el) => {
                            if (el) labelElsRef.current.set(slot.key, el);
                            else labelElsRef.current.delete(slot.key);
                        }}
                        className="absolute left-1/2 top-0 flex h-[30px] items-center whitespace-nowrap px-2.5 text-xs font-medium leading-none will-change-transform"
                    >
                        {slot.text}
                    </span>
                ))}
            </div>
        </>
    );
}
