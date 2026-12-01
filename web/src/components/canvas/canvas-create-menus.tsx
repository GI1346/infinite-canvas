import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Blend, Clapperboard, FileText, Image as ImageIcon, Plus, Table2, Video } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { clampNum, createSpring, stepSpring, tuneSpring } from "@/lib/motion-spring";
import { useThemeStore } from "@/stores/use-theme-store";
import { getNodeDefinition, listNodeDefinitions, useNodeRegistryVersion } from "@/lib/canvas/node-registry";
import { getNodeSpec } from "@/constant/canvas";
import { CanvasNodeType, CHARACTER_RECIPE_NODE_TYPE, DIRECTOR_NODE_TYPE, type ConnectionHandle, type Position } from "@/types/canvas";

export type PendingConnectionCreate = {
    connection: ConnectionHandle;
    position: Position;
};

type GooMenuItem = {
    type: string;
    title: string;
    shortTitle: string;
    description: string;
    accent: string;
    icon: React.ReactNode;
};

const GOO_STAGE = 380;
const GOO_CENTER = GOO_STAGE / 2;
const GOO_BUBBLE_SIZE = 66;
const GOO_MAIN_SIZE = 54;

const NODE_CREATE_META: Record<string, { accent: string; desc: string }> = {
    [CanvasNodeType.Image]: { accent: "#37d39b", desc: "文生图 / 参考图生图 / 局部编辑" },
    [CanvasNodeType.Video]: { accent: "#38bdf8", desc: "首尾帧、多图参考、运镜生视频" },
    [CanvasNodeType.Text]: { accent: "#fbbf24", desc: "提示词编写、多图分析与表格拆解" },
    [DIRECTOR_NODE_TYPE]: { accent: "#a78bfa", desc: "3D 空间搭建站位、姿势与多机位" },
    "dxos:table": { accent: "#2dd4bf", desc: "图片与文本按输入列逐行批量组合" },
    "blinkflow:fusion": { accent: "#f472b6", desc: "将局部修改自然融合回原图" },
    [CHARACTER_RECIPE_NODE_TYPE]: { accent: "#fb923c", desc: "固定角色外貌与穿搭，跨镜头一致" },
};

function GooRadialCreateMenu({
    items,
    screenPosition,
    viewportSize,
    connectionMode = false,
    onCreate,
    onClose,
}: {
    items: GooMenuItem[];
    screenPosition: Position;
    viewportSize: { width: number; height: number };
    connectionMode?: boolean;
    onCreate: (type: string) => void;
    onClose: () => void;
}) {
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const filterUid = useId().replace(/:/g, "");
    const filterId = `bf-canvas-goo-${filterUid}`;
    const radius = items.length <= 4 ? 102 : 122;

    const positionedItems = useMemo(
        () =>
            items.map((item, index) => {
                const count = Math.max(1, items.length);
                const angle = -Math.PI / 2 + (index * Math.PI * 2) / count;
                return {
                    ...item,
                    homeX: Math.cos(angle) * radius,
                    homeY: Math.sin(angle) * radius,
                };
            }),
        [items, radius],
    );

    const anchorX = clampNum(screenPosition.x, radius + 56, Math.max(radius + 56, viewportSize.width - radius - 56));
    const anchorY = clampNum(screenPosition.y, radius + 58, Math.max(radius + 58, viewportSize.height - radius - 84));

    const rootRef = useRef<HTMLDivElement>(null);
    const mainBlobRef = useRef<HTMLDivElement>(null);
    const mainBtnRef = useRef<HTMLButtonElement>(null);
    const plusRef = useRef<HTMLSpanElement>(null);
    const blobRefs = useRef<(HTMLDivElement | null)[]>([]);
    const btnRefs = useRef<(HTMLButtonElement | null)[]>([]);
    const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

    const onCreateRef = useRef(onCreate);
    const onCloseRef = useRef(onClose);
    onCreateRef.current = onCreate;
    onCloseRef.current = onClose;

    const actionsRef = useRef<{
        dismiss: (createType?: string) => void;
        hover: (index: number, active: boolean) => void;
        dragStart: (index: number, event: React.PointerEvent<HTMLButtonElement>) => void;
        dragMove: (index: number, event: React.PointerEvent<HTMLButtonElement>) => void;
        dragEnd: (index: number, event: React.PointerEvent<HTMLButtonElement>) => void;
    } | null>(null);

    useEffect(() => {
        const main = {
            sc: createSpring(0.15, 520, 22),
            rot: createSpring(0, 320, 20),
        };
        main.sc.t = 1;
        main.rot.t = 135;

        const bubs = positionedItems.map((item, i) => ({
            homeX: item.homeX,
            homeY: item.homeY,
            type: item.type,
            x: createSpring(0, 230, 15),
            y: createSpring(0, 230, 15),
            s: createSpring(0.45, 300, 14),
            pending: { t: i * 0.036, x: item.homeX, y: item.homeY, k: 230, c: 15 } as { t: number; x: number; y: number; k: number; c: number } | null,
            drag: null as { id: number; x0: number; y0: number; live: boolean } | null,
        }));
        bubs.forEach((b) => {
            b.s.t = 1;
        });

        let closing = false;
        let closeTimer: ReturnType<typeof setTimeout> | null = null;
        let shrinkTimer: ReturnType<typeof setTimeout> | null = null;
        let rafId: number | null = null;
        let lastNow = performance.now();

        const dismiss = (createType?: string) => {
            if (closing) return;
            closing = true;
            setHoveredIndex(null);
            main.rot.t = 0;
            bubs.forEach((b, i) => {
                b.drag = null;
                b.pending = { t: (bubs.length - 1 - i) * 0.02, x: 0, y: 0, k: 520, c: 34 };
                tuneSpring(b.s, 420, 30);
                b.s.t = 0.4;
            });
            if (createType) {
                onCreateRef.current(createType);
            }
            shrinkTimer = setTimeout(() => {
                main.sc.t = 0;
            }, 150);
            closeTimer = setTimeout(() => {
                onCloseRef.current();
            }, createType ? 220 : 280);
        };

        const band = (r: number, d = 64) => d * (1 - 1 / ((r * 0.55) / d + 1));

        actionsRef.current = {
            dismiss,
            hover: (index, active) => {
                if (closing) return;
                const b = bubs[index];
                if (!b) return;
                setHoveredIndex(active ? index : null);
                if (active) {
                    tuneSpring(b.s, 500, 18);
                    b.s.t = 1.15;
                } else if (!b.drag) {
                    b.s.t = 1;
                }
            },
            dragStart: (index, event) => {
                if (closing) return;
                event.stopPropagation();
                const b = bubs[index];
                if (!b) return;
                b.drag = { id: event.pointerId, x0: event.clientX, y0: event.clientY, live: false };
                try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
                b.s.t = 0.92;
            },
            dragMove: (index, event) => {
                const b = bubs[index];
                const d = b?.drag;
                if (!b || !d || d.id !== event.pointerId) return;
                const dx = event.clientX - d.x0;
                const dy = event.clientY - d.y0;
                const r = Math.hypot(dx, dy);
                if (!d.live && r > 5) {
                    d.live = true;
                    b.s.t = 1.08;
                    setHoveredIndex(null);
                }
                if (!d.live) return;
                const k = band(r) / (r || 1);
                b.pending = null;
                tuneSpring(b.x, 900, 50);
                tuneSpring(b.y, 900, 50);
                b.x.t = b.homeX + dx * k;
                b.y.t = b.homeY + dy * k;
            },
            dragEnd: (index, event) => {
                const b = bubs[index];
                const d = b?.drag;
                if (!b || !d || d.id !== event.pointerId) return;
                b.drag = null;
                if (d.live) {
                    tuneSpring(b.x, 300, 12);
                    tuneSpring(b.y, 300, 12);
                    b.x.t = b.homeX;
                    b.y.t = b.homeY;
                    b.s.t = 1;
                } else if (event.type === "pointerup") {
                    b.s.t = 1;
                    b.s.v += 4;
                    dismiss(b.type);
                }
            },
        };

        const tick = (now: number) => {
            const dt = Math.min((now - lastNow) / 1000, 1 / 30);
            lastNow = now;
            const sub = 4;
            for (let k = 0; k < sub; k++) {
                const sdt = dt / sub;
                stepSpring(main.sc, sdt);
                stepSpring(main.rot, sdt);
                for (const b of bubs) {
                    if (b.pending && (b.pending.t -= sdt) <= 0) {
                        const p = b.pending;
                        b.pending = null;
                        tuneSpring(b.x, p.k, p.c);
                        tuneSpring(b.y, p.k, p.c);
                        b.x.t = p.x;
                        b.y.t = p.y;
                    }
                    stepSpring(b.x, sdt);
                    stepSpring(b.y, sdt);
                    stepSpring(b.s, sdt);
                }
            }

            const ms = Math.max(0, main.sc.x);
            const mt = `translate3d(${GOO_CENTER - GOO_MAIN_SIZE / 2}px, ${GOO_CENTER - GOO_MAIN_SIZE / 2}px, 0) scale(${ms.toFixed(4)})`;
            if (mainBlobRef.current) mainBlobRef.current.style.transform = mt;
            if (mainBtnRef.current) mainBtnRef.current.style.transform = mt;
            if (plusRef.current) plusRef.current.style.transform = `rotate(${main.rot.x.toFixed(2)}deg)`;

            bubs.forEach((b, i) => {
                const x = GOO_CENTER + b.x.x - GOO_BUBBLE_SIZE / 2;
                const y = GOO_CENTER + b.y.x - GOO_BUBBLE_SIZE / 2;
                const sc = Math.max(0, b.s.x);
                const sp = Math.hypot(b.x.v, b.y.v);
                const st = 1 + Math.min(sp / 2600, 0.32);
                const angle = Math.atan2(b.y.v, b.x.v);
                const blobEl = blobRefs.current[i];
                const btnEl = btnRefs.current[i];
                if (blobEl) {
                    blobEl.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) rotate(${angle.toFixed(4)}rad) scale(${(sc * st).toFixed(4)}, ${(sc / st).toFixed(4)})`;
                }
                if (btnEl) {
                    btnEl.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${sc.toFixed(4)})`;
                    btnEl.style.opacity = clampNum((Math.hypot(b.x.x, b.y.x) - 18) / 38, 0, 1).toFixed(3);
                }
            });

            rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);

        const handleOutsidePointer = (event: PointerEvent) => {
            if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
                dismiss();
            }
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                dismiss();
            }
        };
        document.addEventListener("pointerdown", handleOutsidePointer, true);
        window.addEventListener("keydown", handleKeyDown, true);

        return () => {
            if (rafId !== null) cancelAnimationFrame(rafId);
            if (closeTimer) clearTimeout(closeTimer);
            if (shrinkTimer) clearTimeout(shrinkTimer);
            document.removeEventListener("pointerdown", handleOutsidePointer, true);
            window.removeEventListener("keydown", handleKeyDown, true);
        };
    }, [positionedItems]);

    const blobColor = colorTheme === "dark" ? "#252b35" : "#e2e6ee";
    const iconColor = colorTheme === "dark" ? "#f3f4f6" : "#181c24";
    const idleBorderColor = colorTheme === "dark" ? "rgba(255,255,255,0.09)" : "rgba(15,23,42,0.09)";
    const accentColor = colorTheme === "dark" ? "#37d39b" : "#0ea977";
    const hoveredItem = hoveredIndex !== null ? positionedItems[hoveredIndex] ?? null : null;

    return (
        <div
            ref={rootRef}
            data-canvas-overlay
            data-canvas-no-zoom
            data-canvas-shortcuts-ignore
            data-node-create-goo-menu
            data-connection-create-menu={connectionMode ? "" : undefined}
            className="pointer-events-none absolute z-[120] h-0 w-0"
            style={{ left: anchorX, top: anchorY }}
        >
            <svg width="0" height="0" className="absolute" aria-hidden="true">
                <filter id={filterId} x="-50%" y="-50%" width="200%" height="200%">
                    <feGaussianBlur in="SourceGraphic" stdDeviation="10" result="b" />
                    <feColorMatrix in="b" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -10" result="g" />
                    <feComposite in="SourceGraphic" in2="g" operator="atop" />
                </filter>
            </svg>
            {/* Liquid goo fusion layer */}
            <div
                className="pointer-events-none absolute"
                style={{ left: -GOO_CENTER, top: -GOO_CENTER, width: GOO_STAGE, height: GOO_STAGE, filter: `url(#${filterId})` }}
            >
                {positionedItems.map((item, i) => (
                    <div
                        key={`blob-${item.type}`}
                        ref={(el) => { blobRefs.current[i] = el; }}
                        className="absolute left-0 top-0 rounded-full will-change-transform"
                        style={{ width: GOO_BUBBLE_SIZE, height: GOO_BUBBLE_SIZE, background: blobColor }}
                    />
                ))}
                <div
                    ref={mainBlobRef}
                    className="absolute left-0 top-0 rounded-full will-change-transform"
                    style={{ width: GOO_MAIN_SIZE, height: GOO_MAIN_SIZE, background: blobColor }}
                />
            </div>
            {/* Interactive crisp icon & label orb layer */}
            <div
                className="pointer-events-none absolute"
                style={{ left: -GOO_CENTER, top: -GOO_CENTER, width: GOO_STAGE, height: GOO_STAGE }}
            >
                {positionedItems.map((item, i) => {
                    const isHovered = hoveredIndex === i;
                    return (
                        <button
                            key={item.type}
                            ref={(el) => { btnRefs.current[i] = el; }}
                            type="button"
                            aria-label={item.title}
                            className="pointer-events-auto absolute left-0 top-0 flex cursor-pointer touch-none flex-col items-center justify-center rounded-full border bg-transparent outline-none transition-[color,border-color,box-shadow] duration-150 will-change-transform focus-visible:ring-2 focus-visible:ring-[#37d39b]"
                            style={{
                                width: GOO_BUBBLE_SIZE,
                                height: GOO_BUBBLE_SIZE,
                                color: isHovered ? item.accent : iconColor,
                                borderColor: isHovered ? `${item.accent}88` : idleBorderColor,
                                boxShadow: isHovered ? `0 0 18px ${item.accent}30, inset 0 0 0 1px ${item.accent}44` : "none",
                            }}
                            onPointerEnter={() => actionsRef.current?.hover(i, true)}
                            onPointerLeave={() => actionsRef.current?.hover(i, false)}
                            onPointerDown={(e) => actionsRef.current?.dragStart(i, e)}
                            onPointerMove={(e) => actionsRef.current?.dragMove(i, e)}
                            onPointerUp={(e) => actionsRef.current?.dragEnd(i, e)}
                            onPointerCancel={(e) => actionsRef.current?.dragEnd(i, e)}
                            onClick={(e) => e.stopPropagation()}
                        >
                            <span className="grid place-items-center [&>svg]:size-[18px]">{item.icon}</span>
                            <span className="mt-1 max-w-[58px] truncate text-[10.5px] font-medium leading-none tracking-tight opacity-92">
                                {item.shortTitle}
                            </span>
                        </button>
                    );
                })}
                <button
                    ref={mainBtnRef}
                    type="button"
                    aria-label="关闭新建菜单"
                    className="pointer-events-auto absolute left-0 top-0 grid cursor-pointer place-items-center rounded-full border bg-transparent outline-none will-change-transform"
                    style={{
                        width: GOO_MAIN_SIZE,
                        height: GOO_MAIN_SIZE,
                        color: accentColor,
                        borderColor: colorTheme === "dark" ? "rgba(55,211,155,0.28)" : "rgba(14,169,119,0.35)",
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                        e.stopPropagation();
                        actionsRef.current?.dismiss();
                    }}
                >
                    <span ref={plusRef} className="grid size-6 place-items-center will-change-transform">
                        <Plus className="size-5" strokeWidth={2.2} />
                    </span>
                </button>
            </div>
            {/* Bottom floating description pill for hovered node */}
            <div
                className="pointer-events-none absolute left-0 flex items-center gap-2 whitespace-nowrap rounded-full border px-3.5 py-1.5 text-xs shadow-lg backdrop-blur-md transition-all duration-150"
                style={{
                    top: radius + GOO_BUBBLE_SIZE / 2 + 14,
                    background: colorTheme === "dark" ? "rgba(22,26,33,0.94)" : "rgba(255,255,255,0.96)",
                    borderColor: hoveredItem ? `${hoveredItem.accent}55` : theme.toolbar.border,
                    color: theme.node.text,
                    opacity: hoveredItem && hoveredItem.description ? 1 : 0,
                    transform: hoveredItem && hoveredItem.description ? "translate(-50%, 0)" : "translate(-50%, 4px)",
                }}
            >
                <span className="size-2 shrink-0 rounded-full" style={{ background: hoveredItem?.accent || accentColor }} />
                <span className="font-semibold" style={{ color: hoveredItem?.accent || accentColor }}>{hoveredItem?.title}</span>
                <span className="opacity-35">·</span>
                <span className="opacity-85">{hoveredItem?.description}</span>
            </div>
        </div>
    );
}

export function ConnectionCreateMenu({
    pending,
    screenPosition,
    viewportSize,
    onCreate,
    onClose,
    showCharacterRecipe,
}: {
    pending: PendingConnectionCreate;
    screenPosition: Position;
    viewportSize: { width: number; height: number };
    onCreate: (type: string) => void;
    onClose: () => void;
    showCharacterRecipe?: boolean;
}) {
    useNodeRegistryVersion();
    const batch = Boolean(pending.connection.batchPointer);
    const items = useMemo<GooMenuItem[]>(() => {
        const recipe = showCharacterRecipe && !batch ? getNodeDefinition(CHARACTER_RECIPE_NODE_TYPE) : undefined;
        const list: GooMenuItem[] = [
            {
                type: CanvasNodeType.Image,
                title: batch ? "图片生成" : "生成节点",
                shortTitle: batch ? "图片生成" : "生成节点",
                description: "连上提示词/参考图，生成结果直接落在这个节点",
                accent: NODE_CREATE_META[CanvasNodeType.Image].accent,
                icon: <ImageIcon className="size-4" />,
            },
            {
                type: CanvasNodeType.Video,
                title: "视频生成",
                shortTitle: "视频生成",
                description: batch ? "用提示词和参考素材生成视频" : "首尾帧、多图参考、角色库与运镜生视频",
                accent: NODE_CREATE_META[CanvasNodeType.Video].accent,
                icon: <Video className="size-4" />,
            },
            {
                type: CanvasNodeType.Text,
                title: "文本",
                shortTitle: "文本",
                description: "输入编辑文字，支持多图分析与表格拆解",
                accent: NODE_CREATE_META[CanvasNodeType.Text].accent,
                icon: <FileText className="size-4" />,
            },
        ];
        if (!batch) {
            list.push({
                type: DIRECTOR_NODE_TYPE,
                title: "导演台",
                shortTitle: "导演台",
                description: "3D 空间搭建站位、姿势与多机位截图",
                accent: NODE_CREATE_META[DIRECTOR_NODE_TYPE].accent,
                icon: <Clapperboard className="size-4" />,
            });
        }
        list.push({
            type: "dxos:table",
            title: "多维表格",
            shortTitle: "多维表格",
            description: "图片与文本按输入列逐行组合",
            accent: NODE_CREATE_META["dxos:table"].accent,
            icon: <Table2 className="size-4" />,
        });
        if (!batch) {
            list.push({
                type: "blinkflow:fusion",
                title: "融合节点",
                shortTitle: "融合节点",
                description: "将局部修改融合回原图",
                accent: NODE_CREATE_META["blinkflow:fusion"].accent,
                icon: <Blend className="size-4" />,
            });
        }
        if (recipe) {
            list.push({
                type: recipe.type,
                title: recipe.title,
                shortTitle: "角色合成",
                description: recipe.description || NODE_CREATE_META[CHARACTER_RECIPE_NODE_TYPE].desc,
                accent: NODE_CREATE_META[CHARACTER_RECIPE_NODE_TYPE].accent,
                icon: recipe.icon,
            });
        }
        return list;
    }, [batch, showCharacterRecipe]);

    return (
        <GooRadialCreateMenu
            items={items}
            screenPosition={screenPosition}
            viewportSize={viewportSize}
            connectionMode
            onCreate={onCreate}
            onClose={onClose}
        />
    );
}

export function ConnectionCreateOption({ theme, icon, title, description, onClick }: { theme: (typeof canvasThemes)[keyof typeof canvasThemes]; icon: React.ReactNode; title: string; description?: string; onClick?: () => void }) {
    return (
        <button type="button" className="group flex w-full min-w-0 items-center gap-3 rounded-xl p-2 text-left transition hover:bg-[#0ea977]/[0.08] dark:hover:bg-[#37d39b]/[0.12]" style={{ color: theme.node.text }} onClick={onClick}>
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-black/[0.04] transition group-hover:bg-[#0ea977] group-hover:text-white dark:bg-white/[0.06] dark:group-hover:bg-[#37d39b] dark:group-hover:text-[#0a0c0f]">{icon}</span>
            <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold leading-5">{title}</span>
                {description ? (
                    <span className="mt-0.5 block truncate text-[11px] leading-4" style={{ color: theme.node.muted }}>
                        {description}
                    </span>
                ) : null}
            </span>
        </button>
    );
}

export function NodeCreateMenu({
    screenPosition,
    viewportSize,
    onCreate,
    onClose,
}: {
    screenPosition: Position;
    viewportSize: { width: number; height: number };
    onCreate: (type: string) => void;
    onClose: () => void;
}) {
    const colorTheme = useThemeStore((state) => state.theme);
    useNodeRegistryVersion();

    const definitions = useMemo(() => {
        const order = [CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Text, DIRECTOR_NODE_TYPE, "dxos:table", "blinkflow:fusion", CHARACTER_RECIPE_NODE_TYPE] as string[];
        return listNodeDefinitions()
            .filter((def) => order.includes(def.type))
            .sort((a, b) => {
                const first = order.indexOf(a.type);
                const second = order.indexOf(b.type);
                return (first < 0 ? order.length : first) - (second < 0 ? order.length : second);
            });
    }, []);

    const items = useMemo<GooMenuItem[]>(
        () =>
            definitions.map((def) => {
                const fullTitle = def.type === CanvasNodeType.Image ? "生成节点" : def.type === CanvasNodeType.Video ? "视频生成" : getNodeSpec(def.type).title;
                const shortTitle = def.type === CHARACTER_RECIPE_NODE_TYPE ? "角色合成" : fullTitle;
                const meta = NODE_CREATE_META[def.type];
                return {
                    type: def.type,
                    title: fullTitle,
                    shortTitle,
                    description: meta?.desc || def.description || "",
                    accent: meta?.accent || (colorTheme === "dark" ? "#37d39b" : "#0ea977"),
                    icon: def.icon,
                };
            }),
        [colorTheme, definitions],
    );

    return (
        <GooRadialCreateMenu
            items={items}
            screenPosition={screenPosition}
            viewportSize={viewportSize}
            onCreate={onCreate}
            onClose={onClose}
        />
    );
}
