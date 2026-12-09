import { useAddImagesToHarness } from "@/services/api/deepseek-harness";
import { useLayoutEffect, useRef, useState, type MouseEventHandler, type PointerEvent, type ReactNode, type Ref } from "react";
import { BookmarkPlus, Columns3, Download, Globe, Grid2X2, Group, PackagePlus, Plus, Rows3, Ungroup, Workflow } from "lucide-react";
import { useTranslation } from "react-i18next";
import { canvasGlass, canvasThemes } from "@/lib/canvas-theme";
import { CanvasMorphToolbarOverlay } from "./canvas-morph-toolbar";
import { nodeBounds } from "@/lib/canvas/canvas-node-geometry";
import type { SelectionLayout } from "@/lib/canvas/canvas-selection-layout";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData, type ViewportTransform } from "@/types/canvas";

export const SELECTION_PAD = 14;
const TOOLBAR_SAFE_TOP = 72;
const TOOLBAR_EDGE_PAD = 16;
const TOOLBAR_GAP = 12;

export function CanvasSelectionToolbar({
    nodes, viewport, viewportSize, showToolbar, boundsRef, wireSources, onStartBatchWire, canGroup, canUngroup, onGroup, onUngroup, onArrange, onSaveAssets, onSaveToResources, onDownload, onUploadToChannelWeb, downloading = false,
}: {
    nodes: CanvasNodeData[]; viewport: ViewportTransform; viewportSize?: { width: number; height: number }; showToolbar: boolean;
    boundsRef?: Ref<HTMLDivElement>; wireSources?: number; onStartBatchWire?: (event: PointerEvent<HTMLButtonElement>) => void;
    canGroup: boolean; canUngroup: boolean; onGroup: () => void; onUngroup: () => void;
    onArrange: (mode: SelectionLayout) => void; onSaveAssets: () => void; onSaveToResources: () => void;
    onDownload?: () => void; onUploadToChannelWeb?: (nodeIds: string[]) => void; downloading?: boolean;
}) {
    const { t } = useTranslation();
    const addToHarness = useAddImagesToHarness();
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const toolbarRef = useRef<HTMLDivElement>(null);
    const [toolbarSize, setToolbarSize] = useState({ width: 480, height: 44 });
    useLayoutEffect(() => {
        const el = toolbarRef.current;
        if (!el || !showToolbar || nodes.length < 2) return;
        const measure = () => {
            const width = el.offsetWidth || 480;
            const height = el.offsetHeight || 44;
            setToolbarSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [showToolbar, nodes.length, canGroup, canUngroup, downloading]);
    if (nodes.length < 2) return null;
    const arrange = (mode: SelectionLayout): MouseEventHandler<HTMLButtonElement> => (event) => {
        onArrange(mode);
        event.currentTarget.blur();
    };
    const bounds = nodeBounds(nodes), left = viewport.x + bounds.left * viewport.k - SELECTION_PAD, top = viewport.y + bounds.top * viewport.k - SELECTION_PAD;
    const width = (bounds.right - bounds.left) * viewport.k + SELECTION_PAD * 2, height = (bounds.bottom - bounds.top) * viewport.k + SELECTION_PAD * 2;
    const rawToolbarTop = top - TOOLBAR_GAP - toolbarSize.height;
    const toolbarTop = viewportSize?.height
        ? Math.min(Math.max(TOOLBAR_SAFE_TOP, rawToolbarTop), Math.max(TOOLBAR_SAFE_TOP, viewportSize.height - toolbarSize.height - TOOLBAR_EDGE_PAD))
        : Math.max(TOOLBAR_SAFE_TOP, rawToolbarTop);
    const rawToolbarLeft = left + width / 2 - toolbarSize.width / 2;
    const toolbarLeft = viewportSize?.width
        ? Math.min(Math.max(TOOLBAR_EDGE_PAD, rawToolbarLeft), Math.max(TOOLBAR_EDGE_PAD, viewportSize.width - toolbarSize.width - TOOLBAR_EDGE_PAD))
        : Math.max(TOOLBAR_EDGE_PAD, rawToolbarLeft);
    return <>
        <div ref={boundsRef} data-selection-bounds className="pointer-events-none absolute z-[65]" style={{ left, top, width, height }}>
            <svg className="absolute inset-0 overflow-visible" width="100%" height="100%">
                <rect x={1} y={1} width={Math.max(width - 2, 0)} height={Math.max(height - 2, 0)} rx={16} ry={16} fill={theme.canvas.selectionFill} stroke={theme.canvas.selectionStroke} strokeOpacity={0.55} strokeWidth={1.5} strokeDasharray="7 5" strokeLinecap="round" />
            </svg>
            {showToolbar && (wireSources ?? 0) >= 2 && <button type="button" aria-label={`批量拉线（${wireSources} 个节点）`} title="按住拖动以批量连线" data-canvas-overlay data-canvas-no-zoom data-batch-wire-handle
                className="pointer-events-auto absolute -right-4 top-1/2 grid size-8 -translate-y-1/2 touch-none cursor-crosshair place-items-center rounded-full border shadow-sm transition hover:scale-110 hover:!bg-[#0ea977] hover:!text-white dark:hover:!bg-[#37d39b]" style={{ borderColor: theme.accent.base, background: theme.node.panel, color: theme.accent.base }}
                onPointerDown={onStartBatchWire} onMouseDown={(event) => event.stopPropagation()}>
                <Plus className="size-4" /><span className="absolute -right-1 -top-1 grid min-w-4 place-items-center rounded-full px-0.5 font-mono text-[10px]" style={{ background: theme.accent.base, color: theme.node.panel }}>{wireSources}</span>
            </button>}
        </div>
        {showToolbar && <div ref={toolbarRef} data-canvas-overlay data-canvas-no-zoom data-selection-toolbar className="bf-canvas-glass absolute z-[66] flex max-w-[calc(100%_-_32px)] items-center gap-1.5 overflow-visible rounded-2xl border px-2.5 py-1.5 text-xs" style={{ ...canvasGlass(theme), color: theme.node.text, left: toolbarLeft, top: toolbarTop }}
            onMouseDown={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}>
            <CanvasMorphToolbarOverlay containerRef={toolbarRef} />
            <span className="relative z-10 shrink-0 whitespace-nowrap rounded-lg px-2 py-1 font-mono text-[11px] font-semibold" style={{ background: theme.accent.soft, color: theme.accent.base }}>已选 {nodes.length} 项</span>
            <div className="relative z-10 flex shrink-0 items-center gap-0.5 rounded-xl p-0.5" style={{ background: theme.glass.inset }}>
                <SelectionAction title="宫格排列" icon={<Grid2X2 className="size-3.5" />} onClick={arrange("grid")} />
                <SelectionAction title="水平排列" icon={<Columns3 className="size-3.5" />} onClick={arrange("row")} />
                <SelectionAction title="垂直排列" icon={<Rows3 className="size-3.5" />} onClick={arrange("column")} />
                <SelectionAction title="流程整理" icon={<Workflow className="size-3.5" />} disabled={!nodes.some(node => node.type === CanvasNodeType.Config)} onClick={arrange("flow")} />
            </div>
            <span className="relative z-10 mx-0.5 h-4 shrink-0 border-l" style={{ borderColor: theme.glass.insetBorder }} />
            <SelectionAction title="添加到 Harness" icon={<img src="/icons/deepseek.svg" alt="" className="size-3.5" />} onClick={() => addToHarness(nodes.map(node => node.id))} />
            {onUploadToChannelWeb && nodes.some(node => node.type === CanvasNodeType.Image && Boolean(node.metadata?.content || node.metadata?.storageKey)) && (
                <SelectionAction
                    title="仅上传所选图片到右侧网页渠道（不填字、不自动发送）"
                    label="发到右侧网页"
                    icon={<Globe className="size-3.5" />}
                    onClick={() => onUploadToChannelWeb(nodes.filter(n => n.type === CanvasNodeType.Image).map(n => n.id))}
                />
            )}
            {onDownload && nodes.some(node => node.type === "image" || node.type === "group") && <SelectionAction title={downloading ? "打包中…" : "导出图片"} icon={<Download className="size-3.5" />} onClick={onDownload} disabled={downloading} />}
            {canGroup && <SelectionAction title={t("canvas.nodeToolbar.groupTitle")} label={t("canvas.nodeToolbar.group")} icon={<Group className="size-3.5" />} onClick={onGroup} />}
            {canUngroup && <SelectionAction title={t("canvas.nodeToolbar.ungroupTitle")} label={t("canvas.nodeToolbar.ungroup")} icon={<Ungroup className="size-3.5" />} onClick={onUngroup} />}
            <span className="relative z-10 mx-0.5 h-4 shrink-0 border-l" style={{ borderColor: theme.glass.insetBorder }} />
            <SelectionAction title="存资产" label="存图片库" icon={<BookmarkPlus className="size-3.5" />} onClick={onSaveAssets} />
            <SelectionAction title="保存到资源管理器" label="存为工作流" icon={<PackagePlus className="size-3.5" />} onClick={onSaveToResources} />
        </div>}
    </>;
}
function SelectionAction({ title, label, icon, onClick, disabled }: { title: string; label?: string; icon: ReactNode; onClick: MouseEventHandler<HTMLButtonElement>; disabled?: boolean }) {
    return <button type="button" data-morph-tip={title} className="relative z-10 flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-medium transition disabled:opacity-30" onClick={onClick} aria-label={title} disabled={disabled}>{icon}{label && <span>{label}</span>}</button>;
}
