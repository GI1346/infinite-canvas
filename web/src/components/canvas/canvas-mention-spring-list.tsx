import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

import { createSpring, isSpringSettled, stepSpring, tuneSpring } from "@/lib/motion-spring";

const LEAD: [number, number] = [620, 36];
const TRAIL: [number, number] = [190, 19];

/**
 * Scrollable listbox container with Mention Picker's signature stretchy spring highlight pill:
 * the leading edge snaps ahead (620/36) while the trailing edge lags (190/19), stretching
 * smoothly between items on arrow-key or pointer movement, and sleeping rAF once settled.
 * Note: rAF-driven properties (transform, height, opacity) are intentionally NOT in React's
 * inline `style` prop so React re-renders never reset mid-flight spring frames.
 */
export function CanvasMentionSpringList({
    activeIndex,
    itemCount,
    highlightBackground,
    highlightBorder,
    maxHeight = 204,
    ariaLabel = "引用候选列表",
    className = "",
    children,
}: {
    activeIndex: number;
    itemCount: number;
    highlightBackground: string;
    highlightBorder?: string;
    maxHeight?: number;
    ariaLabel?: string;
    className?: string;
    children: ReactNode;
}) {
    const listRef = useRef<HTMLDivElement>(null);
    const hlRef = useRef<HTMLSpanElement>(null);
    const prevIndexRef = useRef<number>(-1);
    const topSpringRef = useRef(createSpring(0, ...LEAD));
    const bottomSpringRef = useRef(createSpring(38, ...LEAD));
    const opacitySpringRef = useRef(createSpring(0, 420, 32));
    const rafRef = useRef<number | null>(null);
    const lastNowRef = useRef(0);

    const paintHighlight = () => {
        const hl = hlRef.current;
        if (!hl) return;
        const topS = topSpringRef.current;
        const botS = bottomSpringRef.current;
        const opS = opacitySpringRef.current;
        const top = Math.min(topS.x, botS.x - 16);
        const height = Math.max(16, botS.x - top);
        hl.style.transform = `translate3d(0, ${top.toFixed(2)}px, 0)`;
        hl.style.height = `${height.toFixed(2)}px`;
        hl.style.opacity = Math.max(0, Math.min(1, opS.x)).toFixed(3);
    };

    const startLoop = () => {
        if (rafRef.current !== null) return;
        lastNowRef.current = performance.now();
        const tick = (now: number) => {
            const dt = Math.min((now - lastNowRef.current) / 1000, 1 / 30);
            lastNowRef.current = now;
            const sub = 4;
            const topS = topSpringRef.current;
            const botS = bottomSpringRef.current;
            const opS = opacitySpringRef.current;
            for (let k = 0; k < sub; k++) {
                stepSpring(topS, dt / sub);
                stepSpring(botS, dt / sub);
                stepSpring(opS, dt / sub);
            }
            paintHighlight();
            if (isSpringSettled(topS) && isSpringSettled(botS) && isSpringSettled(opS, 0.005)) {
                rafRef.current = null;
                return;
            }
            rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
    };

    useLayoutEffect(() => {
        const container = listRef.current;
        if (!container) return;
        const items = container.querySelectorAll<HTMLElement>("[data-mention-option]");
        const target = activeIndex >= 0 && activeIndex < items.length ? items[activeIndex] : null;
        const topS = topSpringRef.current;
        const botS = bottomSpringRef.current;
        const opS = opacitySpringRef.current;

        if (!target || itemCount <= 0) {
            opS.t = 0;
            prevIndexRef.current = -1;
            paintHighlight();
            startLoop();
            return;
        }

        const nextTop = target.offsetTop;
        const nextBottom = nextTop + target.offsetHeight;
        const prevIndex = prevIndexRef.current;

        if (prevIndex < 0) {
            topS.x = topS.t = nextTop;
            topS.v = 0;
            botS.x = botS.t = nextBottom;
            botS.v = 0;
            opS.x = 0.25;
        } else {
            const movingDown = activeIndex >= prevIndex;
            tuneSpring(topS, ...(movingDown ? TRAIL : LEAD));
            tuneSpring(botS, ...(movingDown ? LEAD : TRAIL));
            topS.t = nextTop;
            botS.t = nextBottom;
        }
        opS.t = 1;
        prevIndexRef.current = activeIndex;
        paintHighlight();
        startLoop();
    }, [activeIndex, itemCount]);

    useEffect(() => {
        return () => {
            if (rafRef.current !== null) {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = null;
            }
        };
    }, []);

    return (
        <div
            ref={listRef}
            data-mention-scroll
            role="listbox"
            aria-label={ariaLabel}
            className={`thin-scrollbar relative min-h-0 flex-1 overflow-y-auto overscroll-contain ${className}`}
            style={{ maxHeight }}
        >
            <span
                ref={hlRef}
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 z-0 rounded-[10px] will-change-transform"
                style={{
                    background: highlightBackground,
                    border: highlightBorder ? `1px solid ${highlightBorder}` : undefined,
                }}
            />
            <div className="relative z-10 flex flex-col">
                {children}
            </div>
        </div>
    );
}
