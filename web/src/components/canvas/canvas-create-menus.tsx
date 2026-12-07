import { useEffect, useMemo, useRef } from "react";
import { Blend, Clapperboard, FileText, Image as ImageIcon, Table2, Video, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { getNodeDefinition, listNodeDefinitions, useNodeRegistryVersion } from "@/lib/canvas/node-registry";
import { getNodeSpec } from "@/constant/canvas";
import { CanvasNodeType, CHARACTER_RECIPE_NODE_TYPE, DIRECTOR_NODE_TYPE, type ConnectionHandle, type Position } from "@/types/canvas";

export type PendingConnectionCreate = {
    connection: ConnectionHandle;
    position: Position;
};

type CreateMenuItem = {
    type: string;
    title: string;
    description: string;
    icon: React.ReactNode;
};

const MENU_WIDTH = 300;
const MENU_MARGIN = 12;

const NODE_CREATE_DESCRIPTIONS: Record<string, string> = {
    [CanvasNodeType.Image]: "文生图 / 参考图生图 / 局部编辑",
    [CanvasNodeType.Video]: "首尾帧、多图参考、运镜生视频",
    [CanvasNodeType.Text]: "提示词编写、多图分析与表格拆解",
    [DIRECTOR_NODE_TYPE]: "3D 空间搭建站位、姿势与多机位",
    "dxos:table": "图片与文本按输入列逐行批量组合",
    "blinkflow:fusion": "将局部修改自然融合回原图",
    [CHARACTER_RECIPE_NODE_TYPE]: "固定角色外貌与穿搭，跨镜头一致",
};

function clamp(value: number, min: number, max: number) {
    return Math.min(Math.max(value, min), Math.max(min, max));
}

function CreateMenuPanel({
    heading,
    items,
    screenPosition,
    viewportSize,
    alignRight = false,
    connectionMode = false,
    onCreate,
    onClose,
}: {
    heading: string;
    items: CreateMenuItem[];
    screenPosition: Position;
    viewportSize: { width: number; height: number };
    alignRight?: boolean;
    connectionMode?: boolean;
    onCreate: (type: string) => void;
    onClose: () => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const menuRef = useRef<HTMLDivElement>(null);

    const estimatedHeight = Math.min(Math.max(240, viewportSize.height * 0.7), 56 + items.length * 54);
    const rawLeft = alignRight ? screenPosition.x - MENU_WIDTH : screenPosition.x;
    const left = clamp(rawLeft, MENU_MARGIN, viewportSize.width - MENU_WIDTH - MENU_MARGIN);
    const top = clamp(screenPosition.y, MENU_MARGIN, viewportSize.height - estimatedHeight - MENU_MARGIN);

    useEffect(() => {
        const handleOutsidePointer = (event: PointerEvent) => {
            if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
                onClose();
            }
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onClose();
            }
        };
        document.addEventListener("pointerdown", handleOutsidePointer, true);
        window.addEventListener("keydown", handleKeyDown, true);
        return () => {
            document.removeEventListener("pointerdown", handleOutsidePointer, true);
            window.removeEventListener("keydown", handleKeyDown, true);
        };
    }, [onClose]);

    return (
        <div
            ref={menuRef}
            className="bf-canvas-glass thin-scrollbar absolute z-[120] w-[300px] overflow-y-auto rounded-2xl border p-2.5 shadow-2xl backdrop-blur"
            data-canvas-overlay
            data-canvas-no-zoom
            data-canvas-shortcuts-ignore
            data-node-create-menu
            data-connection-create-menu={connectionMode ? "" : undefined}
            style={{
                left,
                top,
                maxHeight: "70vh",
                background: theme.node.panel,
                borderColor: theme.node.stroke,
                color: theme.node.text,
            }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            <div className="mb-1.5 flex items-center justify-between border-b border-black/[0.06] px-1 pb-2 dark:border-white/[0.08]">
                <span className="text-sm font-medium" style={{ color: theme.node.muted }}>
                    {heading}
                </span>
                <button
                    type="button"
                    className="grid size-7 place-items-center rounded-lg opacity-55 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
                    onClick={onClose}
                    aria-label={t("canvas.createMenu.close")}
                >
                    <X className="size-4" />
                </button>
            </div>
            <div className="grid gap-0.5">
                {items.map((item) => (
                    <ConnectionCreateOption
                        key={item.type}
                        theme={theme}
                        icon={item.icon}
                        title={item.title}
                        description={item.description}
                        onClick={() => {
                            onCreate(item.type);
                            onClose();
                        }}
                    />
                ))}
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
    const { t } = useTranslation();
    useNodeRegistryVersion();
    const batch = Boolean(pending.connection.batchPointer);
    const items = useMemo<CreateMenuItem[]>(() => {
        const recipe = showCharacterRecipe && !batch ? getNodeDefinition(CHARACTER_RECIPE_NODE_TYPE) : undefined;
        const list: CreateMenuItem[] = [
            {
                type: CanvasNodeType.Image,
                title: batch ? "图片生成" : "生成节点",
                description: "连上提示词/参考图，生成结果直接落在这个节点",
                icon: <ImageIcon className="size-4" />,
            },
            {
                type: CanvasNodeType.Video,
                title: "视频生成",
                description: batch ? "用提示词和参考素材生成视频" : "首尾帧、多图参考、角色库与运镜生视频",
                icon: <Video className="size-4" />,
            },
            {
                type: CanvasNodeType.Text,
                title: "文本",
                description: "输入编辑文字，支持多图分析与表格拆解",
                icon: <FileText className="size-4" />,
            },
        ];
        if (!batch) {
            list.push({
                type: DIRECTOR_NODE_TYPE,
                title: "导演台",
                description: "3D 空间搭建站位、姿势与多机位截图",
                icon: <Clapperboard className="size-4" />,
            });
        }
        list.push({
            type: "dxos:table",
            title: "多维表格",
            description: "图片与文本按输入列逐行组合",
            icon: <Table2 className="size-4" />,
        });
        if (!batch) {
            list.push({
                type: "blinkflow:fusion",
                title: "融合节点",
                description: "将局部修改融合回原图",
                icon: <Blend className="size-4" />,
            });
        }
        if (recipe) {
            list.push({
                type: recipe.type,
                title: recipe.title,
                description: recipe.description || NODE_CREATE_DESCRIPTIONS[CHARACTER_RECIPE_NODE_TYPE],
                icon: recipe.icon,
            });
        }
        return list;
    }, [batch, showCharacterRecipe]);

    return (
        <CreateMenuPanel
            heading={t("canvas.createMenu.fromNode")}
            items={items}
            screenPosition={screenPosition}
            viewportSize={viewportSize}
            alignRight={pending.connection.handleType === "target"}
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
    const { t } = useTranslation();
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

    const items = useMemo<CreateMenuItem[]>(
        () =>
            definitions.map((def) => ({
                type: def.type,
                title: def.type === CanvasNodeType.Image ? "生成节点" : def.type === CanvasNodeType.Video ? "视频生成" : getNodeSpec(def.type).title,
                description: NODE_CREATE_DESCRIPTIONS[def.type] || def.description || "",
                icon: def.icon,
            })),
        [definitions],
    );

    return (
        <CreateMenuPanel
            heading={t("canvas.createMenu.select")}
            items={items}
            screenPosition={screenPosition}
            viewportSize={viewportSize}
            onCreate={onCreate}
            onClose={onClose}
        />
    );
}
