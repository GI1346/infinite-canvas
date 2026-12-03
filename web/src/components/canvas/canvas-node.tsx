import { recipePortOffset } from "@/lib/canvas/canvas-character-recipe";
import { recipeSlotLabels, recipeSlots } from "@/services/api/pose-gallery";
import { CHARACTER_RECIPE_NODE_TYPE } from "@/types/canvas";
import { LOCAL_FUSION_NODE_TYPE, FUSION_PATCH_PORT } from "@/lib/canvas/canvas-fusion-ports";
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { Clock3, MoreHorizontal, ChevronRight, Copy, Download, FileText, History, Image as ImageIcon, Info, Maximize2, Music2, Plus, Puzzle, RefreshCw, Sparkles, Star, Trash2, Video } from "lucide-react";
import { Modal } from "antd";
import { Popover } from "radix-ui";

import { canvasThemes } from "@/lib/canvas-theme";
import { MAX_GENERATION_HISTORY } from "@/lib/canvas/canvas-generation-history";
import { NODE_PANEL_CONTENT_WIDTH, NODE_PANEL_WIDTH } from "@/lib/canvas/canvas-node-size";
import { clampVideoResolutionToStops, clampVideoSecondsToRange, formatVideoResolutionLabel, inferMediaRatio, inferVideoRatio, videoDurationRangeForModel, videoResolutionStopsForModel } from "@/lib/media-size";
import { formatBytes } from "@/lib/image-utils";
import { formatGenerationDuration, formatGenerationStageLabel } from "@/lib/generation-timer";
import { LiveGenerationTimer } from "@/components/image-generation-pending";
import { canvasTitleWithoutExtension } from "@/lib/canvas/canvas-download-name";
import { pickImageSource } from "@/lib/image-thumbnail";
import { previewUrlFor, recoverImageUrl, subscribeImagePreviews } from "@/services/image-storage";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { CANVAS_NODE_FONT_SIZE } from "@/constant/canvas";
import { consumeNodeCreated, emitNodeBurst } from "@/lib/canvas/canvas-node-creation";
import { buildNodeContext } from "@/lib/canvas/plugin-node-context";
import { useThemeStore } from "@/stores/use-theme-store";
import { decodeChannelModel, modelOptionName, useConfigStore } from "@/stores/use-config-store";
import { useAssetStore, type TextAsset } from "@/stores/use-asset-store";
import { CanvasResourceMentionTextarea } from "./canvas-resource-mention-textarea";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeImage, type CanvasNodeText, type GenerationStage, type NodeGenerationVersion, type Position } from "@/types/canvas";
import type { CanvasNodeContext, CanvasPluginHost } from "@/types/canvas-plugin";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { useTranslation } from "react-i18next";

type ResizeCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
// 选中 / 悬停描边用即梦那种描边：深色主题纯白，浅色主题近黑。
const SELECTION_STROKE_LIGHT = "#ffffff";
const SELECTION_STROKE_DARK = "#1a1a1a";
function selectionStroke(theme: { canvas: { background: string } }) { return theme.canvas.background === "#0d0d0d" ? SELECTION_STROKE_LIGHT : SELECTION_STROKE_DARK; }
// 节点下方的配置窗是屏幕上的固定浮层：不参与画布 zoom，也不随内容撑大。
const NODE_PANEL_HEIGHT = 412;
// 面板内容按 680×400 的自然布局设计，按框宽等比铺满；整块反向抵消画布 zoom，屏幕上尺寸恒定。
const NODE_PANEL_CONTENT_HEIGHT = 400;
/** 画布节点标题统一字号：所有节点的外部标题与文本节点卡片内标题都用这一档。 */
const NODE_TITLE_FONT_SIZE = 11;

type CanvasNodeProps = {
    data: CanvasNodeData;
    scale: number;
    isSelected: boolean;
    isConnectionTarget: boolean;
    justConnectedNonce?: number;
    isConnecting: boolean;
    isDragging?: boolean;
    referenceSelectionState?: "target" | "disabled" | "available";
    showPanel: boolean;
    showImageInfo: boolean;
    mentionReferences?: CanvasResourceReference[];
    pluginHost?: CanvasPluginHost;
    registryVersion?: number;
    renderPanel?: (node: CanvasNodeData) => ReactNode;
    renderNodeContent?: (node: CanvasNodeData) => ReactNode;
    groupChildCount?: number;
    isGroupDropTarget?: boolean;
    batchExpanded?: boolean;
    onMouseDown: (event: React.MouseEvent, nodeId: string) => void;
    onSelectCapture?: (event: React.MouseEvent, nodeId: string) => void;
    onConnectStart: (event: React.MouseEvent, nodeId: string, handleType: "source" | "target", portId?: string) => void;
    onResizeStart: (nodeId: string) => void;
    onResize: (nodeId: string, width: number, height: number, position?: Position) => void;
    onResizeEnd: (nodeId: string) => void;
    onContentChange: (nodeId: string, content: string) => void;
    onTitleChange: (nodeId: string, title: string) => void;
    onToggleBatch?: (nodeId: string) => void;
    onSetBatchPrimary?: (nodeId: string, itemId: string) => void;
    onSelectGenerationVersion?: (nodeId: string, index: number) => void;
    onDuplicateBatchImage?: (node: CanvasNodeData, imageId: string) => void;
    onDownloadBatchImage?: (node: CanvasNodeData, imageId: string) => void;
    onRetryBatchImage?: (node: CanvasNodeData, imageId: string) => void;
    onDeleteBatchImage?: (nodeId: string, imageId: string) => void;
    onRetry?: (node: CanvasNodeData) => void;
    onViewImage?: (node: CanvasNodeData, imageId?: string) => void;
    onSelectReference?: (nodeId: string) => void;
    onContextMenu: (event: React.MouseEvent, nodeId: string) => void;
};

type NodeContentRendererProps = {
    node: CanvasNodeData;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    isEditingContent: boolean;
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    isBatchRoot: boolean;
    batchCount: number;
    batchExpanded: boolean;
    showPanel?: boolean;
    scale: number;
    renderNodeContent?: (node: CanvasNodeData) => ReactNode;
    pluginContext?: CanvasNodeContext | null;
    onContentChange: (nodeId: string, content: string) => void;
    onStopEditing: () => void;
    mentionReferences: CanvasResourceReference[];
    onRetry?: (node: CanvasNodeData) => void;
    onToggleBatch?: () => void;
    onSetBatchPrimary?: (itemId: string) => void;
    onDuplicateBatchImage?: (imageId: string) => void;
    onDownloadBatchImage?: (imageId: string) => void;
    onRetryBatchImage?: (imageId: string) => void;
    onDeleteBatchImage?: (imageId: string) => void;
    onViewBatchImage?: (imageId: string) => void;
    onOpenMenu?: (event: React.MouseEvent) => void;
    onStartTitleEdit?: () => void;
    groupChildCount: number;
};

export const CanvasNode = React.memo(function CanvasNode({
    data,
    scale,
    isSelected,
    isConnectionTarget,
    justConnectedNonce = 0,
    isConnecting,
    isDragging = false,
    referenceSelectionState,
    showPanel,
    showImageInfo,
    mentionReferences = [],
    pluginHost,
    registryVersion,
    renderPanel,
    renderNodeContent,
    groupChildCount = 0,
    isGroupDropTarget = false,
    batchExpanded = false,
    onMouseDown,
    onSelectCapture,
    onConnectStart,
    onResizeStart,
    onResize,
    onResizeEnd,
    onContentChange,
    onTitleChange,
    onToggleBatch,
    onSetBatchPrimary,
    onSelectGenerationVersion,
    onDuplicateBatchImage,
    onDownloadBatchImage,
    onRetryBatchImage,
    onDeleteBatchImage,
    onRetry,
    onViewImage,
    onSelectReference,
    onContextMenu,
}: CanvasNodeProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const [hovered, setHovered] = useState(false);
    // 只有本次新建的节点会拿到一次彩点扩散，打开已有画布不重放。
    // 只有本次新建的节点会触发一次整屏点阵特效：把自身屏幕中心点广播给画布层。
    const [bursting, setBursting] = useState(() => consumeNodeCreated(data.id));
    useEffect(() => {
        if (!bursting) return;
        const frame = window.requestAnimationFrame(() => {
            const element = document.querySelector(`[data-node-id="${data.id}"]`);
            const rect = element?.getBoundingClientRect();
            if (rect) emitNodeBurst({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
        });
        const timer = window.setTimeout(() => setBursting(false), 1800);
        return () => {
            window.cancelAnimationFrame(frame);
            window.clearTimeout(timer);
        };
    }, [bursting, data.id]);
    const definition = getNodeDefinition(data.type);
    // Moving the shell must not rebuild tables, model pickers or rich text on every frame.
    // Read the final position again on release; actual content edits still invalidate immediately.
    const contentNode = useMemo(() => data, [data.id, data.type, data.title, data.width, data.height, data.metadata, isDragging ? null : data.position]);
    const pluginContext = useMemo<CanvasNodeContext | null>(() => (pluginHost ? buildNodeContext(pluginHost, contentNode, theme, scale, isSelected) : null), [pluginHost, contentNode, theme, scale, isSelected]);
    const [isEditingContent, setIsEditingContent] = useState(false);
    const [isEditingTitle, setIsEditingTitle] = useState(false);
    const isImage = data.type === CanvasNodeType.Image;
    const largeTitle = ["config", "dxos:table", "dxos:concurrent", CanvasNodeType.Text, CanvasNodeType.Video, LOCAL_FUSION_NODE_TYPE, CHARACTER_RECIPE_NODE_TYPE, "blinkflow:director"].includes(data.type);
    const generationDuration = data.metadata?.status === "success" ? formatGenerationDuration(data.metadata.generationDurationMs) : null;
    const titleName = isImage ? canvasTitleWithoutExtension(data.title || "") : data.title || "";
    const [titleDraft, setTitleDraft] = useState(titleName);
    const hasImageContent = data.type === CanvasNodeType.Image && Boolean(data.metadata?.content);
    const hasVideoContent = data.type === CanvasNodeType.Video && Boolean(data.metadata?.content);
    const hasAudioContent = data.type === CanvasNodeType.Audio && Boolean(data.metadata?.content);
    const isGroup = data.type === CanvasNodeType.Group;
    const groupColor = data.metadata?.groupColor || theme.node.muted;
    const batchCount = data.type === CanvasNodeType.Image ? data.metadata?.images?.length || 0 : data.type === CanvasNodeType.Text ? data.metadata?.texts?.length || 0 : 0;
    const isBatchRoot = batchCount > 1;
    const isEmptyArtboard =
        data.type === CanvasNodeType.Config ||
        (data.type === CanvasNodeType.Image && !hasImageContent && !isBatchRoot) ||
        (data.type === CanvasNodeType.Video && !hasVideoContent);
    const globalVideoModel = useConfigStore((state) => state.config.videoModel);
    const configChannels = useConfigStore((state) => state.config.channels);
    const artboardMetaBadge = useMemo(() => {
        if (!isEmptyArtboard) return null;
        const meta = data.metadata || {};
        if (data.type === CanvasNodeType.Video) {
            const ratio = inferVideoRatio(meta.size || "16:9");
            const activeModel = meta.model || globalVideoModel || "";
            const decoded = decodeChannelModel(activeModel);
            const channel = decoded ? configChannels.find((item) => item.id === decoded.channelId) : undefined;
            const rawModelName = activeModel.startsWith("web:") ? activeModel : modelOptionName(activeModel);
            const stops = videoResolutionStopsForModel(rawModelName, channel?.apiFormat);
            const durationRange = videoDurationRangeForModel(rawModelName, channel?.apiFormat);
            const resolution = clampVideoResolutionToStops(meta.vquality, stops);
            const res = formatVideoResolutionLabel(resolution);
            const sec = `${clampVideoSecondsToRange(meta.seconds || "6", durationRange)}s`;
            return `${ratio === "auto" ? "自动" : ratio} · ${res} · ${sec}`;
        }
        const ratio = meta.imageAspectRatio || inferMediaRatio(meta.size || "auto");
        return ratio === "auto" ? "自动" : ratio;
    }, [configChannels, data.metadata, data.type, globalVideoModel, isEmptyArtboard]);
    // Nodes with the interaction/move toggle ignore content pointer events in move mode and allow interaction in interactive mode.
    // forceInteractive states such as editing stay interactive, as do empty nodes so their upload and generation actions remain usable.
    const supportsInteractionToggle = Boolean(definition?.interactionToggle);
    const forceInteractive = supportsInteractionToggle ? Boolean(definition?.forceInteractive?.(data)) : false;
    const contentInteractive = !supportsInteractionToggle || forceInteractive || !data.metadata?.content ? true : Boolean(data.metadata?.interactive);
    // Hover is local to this node; selection never propagates through connections.
    const transparentBg = Boolean(definition?.transparentBackground);
    const isActive = isConnectionTarget || isSelected;
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const titleInputRef = useRef<HTMLInputElement>(null);
    const resizeRef = useRef({
        isResizing: false,
        corner: "bottom-right" as ResizeCorner,
        startX: 0,
        startY: 0,
        startLeft: 0,
        startTop: 0,
        startWidth: 0,
        startHeight: 0,
        keepRatio: false,
        ratio: 1,
    });

    useEffect(() => {
        setTitleDraft(titleName);
    }, [titleName]);

    useEffect(() => {
        if (!isEditingTitle) return;
        titleInputRef.current?.focus();
        titleInputRef.current?.select();
    }, [isEditingTitle]);

    const finishTitleEditing = useCallback(() => {
        const draft = titleDraft.trim();
        const name = (isImage && draft !== titleName ? canvasTitleWithoutExtension(draft).trim() : draft) || titleName || t("canvas.node.untitled");
        const title = name + (isImage ? (data.title || "").slice(titleName.length) : "");
        setTitleDraft(name);
        setIsEditingTitle(false);
        if (title !== data.title) onTitleChange(data.id, title);
    }, [data.id, data.title, isImage, onTitleChange, t, titleDraft, titleName]);

    const startTitleEditing = useCallback(() => setIsEditingTitle(true), []);

    useEffect(() => {
        if (!isEditingTitle) return;
        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Node && titleInputRef.current?.contains(target)) return;
            finishTitleEditing();
        };
        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [finishTitleEditing, isEditingTitle]);

    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;

        const handleWheel = (event: WheelEvent) => event.stopPropagation();
        textarea.addEventListener("wheel", handleWheel, { passive: false });
        return () => textarea.removeEventListener("wheel", handleWheel);
    }, [data.type, isEditingContent]);

    useEffect(() => {
        if (!isEditingContent) return;
        const textarea = textareaRef.current;
        textarea?.focus();
        textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
    }, [isEditingContent]);

    useEffect(() => {
        if (!isEditingContent) return;

        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (isEditingContent && textareaRef.current?.contains(target)) return;

            setIsEditingContent(false);
        };

        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [isEditingContent]);

    const handleResizeMove = useCallback(
        (event: MouseEvent) => {
            if (!resizeRef.current.isResizing) return;

            const dx = (event.clientX - resizeRef.current.startX) / scale;
            const dy = (event.clientY - resizeRef.current.startY) / scale;
            const minWidth = 220;
            const minHeight = 160;
            const startRight = resizeRef.current.startLeft + resizeRef.current.startWidth;
            const startBottom = resizeRef.current.startTop + resizeRef.current.startHeight;
            const fromLeft = resizeRef.current.corner.includes("left");
            const fromTop = resizeRef.current.corner.includes("top");
            const rawWidth = Math.max(minWidth, resizeRef.current.startWidth + (fromLeft ? -dx : dx));
            const rawHeight = Math.max(minHeight, resizeRef.current.startHeight + (fromTop ? -dy : dy));
            let width = rawWidth;
            let height = rawHeight;
            if (resizeRef.current.keepRatio) {
                const ratio = resizeRef.current.ratio;
                if (Math.abs(dx) >= Math.abs(dy)) {
                    height = width / ratio;
                } else {
                    width = height * ratio;
                }
                if (height < minHeight) {
                    height = minHeight;
                    width = height * ratio;
                }
                if (width < minWidth) {
                    width = minWidth;
                    height = width / ratio;
                }
            }

            onResize(data.id, width, height, {
                x: fromLeft ? startRight - width : resizeRef.current.startLeft,
                y: fromTop ? startBottom - height : resizeRef.current.startTop,
            });
        },
        [data.id, onResize, scale],
    );

    const handleResizeUp = useCallback(() => {
        resizeRef.current.isResizing = false;
        window.removeEventListener("mousemove", handleResizeMove);
        window.removeEventListener("mouseup", handleResizeUp);
        onResizeEnd(data.id);
    }, [data.id, handleResizeMove, onResizeEnd]);

    const handleResizeMouseDown = (event: React.MouseEvent, corner: ResizeCorner) => {
        event.stopPropagation();
        event.preventDefault();
        onResizeStart(data.id);
        resizeRef.current = {
            isResizing: true,
            corner,
            startX: event.clientX,
            startY: event.clientY,
            startLeft: data.position.x,
            startTop: data.position.y,
            startWidth: data.width,
            startHeight: data.height,
            keepRatio: (data.type === CanvasNodeType.Image && !data.metadata?.freeResize) || data.type === CanvasNodeType.Video || Boolean(definition?.keepAspectRatio?.(data)),
            ratio: (data.metadata?.naturalWidth || data.width) / (data.metadata?.naturalHeight || data.height || 1),
        };
        window.addEventListener("mousemove", handleResizeMove);
        window.addEventListener("mouseup", handleResizeUp);
    };

    useEffect(() => {
        return () => {
            window.removeEventListener("mousemove", handleResizeMove);
            window.removeEventListener("mouseup", handleResizeUp);
        };
    }, [handleResizeMove, handleResizeUp]);

    const nodeContent = useMemo(() => (
                    <NodeContent
                        node={contentNode}
                        theme={theme}
                        isEditingContent={isEditingContent}
                        textareaRef={textareaRef}
                        isBatchRoot={isBatchRoot}
                        batchCount={batchCount}
                        batchExpanded={batchExpanded}
                        showPanel={showPanel}
                        scale={scale}
                        renderNodeContent={renderNodeContent}
                        pluginContext={pluginContext}
                        mentionReferences={mentionReferences}
                        onContentChange={onContentChange}
                        onStopEditing={() => setIsEditingContent(false)}
                        onRetry={onRetry}
                        onToggleBatch={() => onToggleBatch?.(contentNode.id)}
                        onSetBatchPrimary={(itemId) => onSetBatchPrimary?.(contentNode.id, itemId)}
                        onDuplicateBatchImage={(imageId) => onDuplicateBatchImage?.(contentNode, imageId)}
                        onDownloadBatchImage={(imageId) => onDownloadBatchImage?.(contentNode, imageId)}
                        onRetryBatchImage={(imageId) => onRetryBatchImage?.(contentNode, imageId)}
                        onDeleteBatchImage={(imageId) => onDeleteBatchImage?.(contentNode.id, imageId)}
                        onViewBatchImage={(imageId) => onViewImage?.(contentNode, imageId)}
                        onOpenMenu={(event) => onContextMenu(event, data.id)}
                        onStartTitleEdit={startTitleEditing}
                        groupChildCount={groupChildCount}
                    />
    ), [contentNode, registryVersion, theme, isEditingContent, isBatchRoot, batchCount, batchExpanded, showPanel, scale, renderNodeContent, pluginContext, mentionReferences, onContentChange, onRetry, onToggleBatch, onSetBatchPrimary, onDuplicateBatchImage, onDownloadBatchImage, onRetryBatchImage, onDeleteBatchImage, onViewImage, groupChildCount, onContextMenu]);

    return (
        <div
            data-node-id={data.id}
            data-text-node={data.type === CanvasNodeType.Text ? "" : undefined}
            className={`bf-canvas-node-card node-element group/node absolute flex select-none flex-col rounded-2xl transition-shadow duration-200 ${isGroup ? "z-[5]" : isSelected ? "z-50" : "z-10"} ${referenceSelectionState === "available" ? "cursor-pointer" : referenceSelectionState ? "cursor-not-allowed" : ""}`}
            data-selected={isSelected ? "true" : "false"}
            style={{
                ...(data.type === CanvasNodeType.Text ? { left: data.position.x, top: data.position.y } : { transform: `translate3d(${data.position.x}px, ${data.position.y}px, 0)` }),
                willChange: isDragging && data.type !== CanvasNodeType.Text ? "transform" : undefined,
                width: data.width,
                height: data.height,
                // 世界层用 CSS zoom 缩放，Chromium 会把 zoom 算进 width/height/transform 的计算值；
                // 对它们加 transition 会在缩放画布时与视口位移不同步，导致节点乱跳。
                transition: "box-shadow 200ms ease",
                contain: "layout style",
            }}
            onMouseEnter={() => {
                setHovered(true);
            }}
            onMouseLeave={() => {
                setHovered(false);
            }}
            onMouseDownCapture={(event) => {
                if (event.target instanceof Element && event.target.closest("[data-table-cell-image],[data-table-image-preview],[data-generation-history]")) return;
                if (!referenceSelectionState && (data.type !== CHARACTER_RECIPE_NODE_TYPE || event.currentTarget.contains(event.target as Node))) onSelectCapture?.(event, data.id);
            }}
            onContextMenu={(event) => {
                const target = event.target instanceof Element ? event.target : null;
                if (target?.closest("input,textarea,select,[contenteditable]:not([contenteditable='false'])")) {
                    event.stopPropagation();
                    return;
                }
                if (referenceSelectionState) event.preventDefault();
                else onContextMenu(event, data.id);
            }}
        >
            {data.type === CanvasNodeType.Text && !isEditingTitle ? null : (() => {
                const titleFontSize = isGroup ? 28 : NODE_TITLE_FONT_SIZE;
                return <div
                    className={`absolute bottom-full left-0 z-[65] ${isGroup ? "mb-3 max-w-full rounded-full border border-black/[0.06] bg-white/90 px-4 py-1.5 shadow-xs backdrop-blur-md dark:border-white/[0.08] dark:bg-[#1c1f26]/90" : `mb-1 max-w-full ${isImage || largeTitle ? "" : "rounded-full border border-black/[0.06] bg-white/90 px-2.5 py-0.5 shadow-xs backdrop-blur-md dark:border-white/[0.08] dark:bg-[#1c1f26]/90"}`} flex items-center ${isGroup ? "gap-2.5" : "gap-1.5"}`}
                    data-node-title={data.id}
                    style={
                        isGroup
                            ? { maxWidth: data.width, overflow: "hidden" }
                            : generationDuration
                              ? { width: data.width, overflow: "hidden" }
                              : isImage || largeTitle
                                ? { width: Math.max(0, data.width - 24), maxWidth: "none", overflow: "hidden" }
                                : undefined
                    }
                    onMouseDown={(event) => {
                        if (referenceSelectionState) {
                            event.stopPropagation();
                            if (event.button === 0 && referenceSelectionState === "available") onSelectReference?.(data.id);
                        } else if (isEditingTitle) event.stopPropagation();
                        else onMouseDown(event, data.id);
                    }}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    {isEditingTitle && !referenceSelectionState ? (
                        <input
                            ref={titleInputRef}
                            value={titleDraft}
                            aria-label={isGroup ? "组名称" : "节点名称"}
                            maxLength={64}
                            className={`${isGroup ? "h-10" : "h-6"} min-w-0 max-w-full flex-1 border-0 border-b border-dashed bg-transparent px-0 text-left text-base font-medium outline-none`}
                            style={{ borderColor: theme.node.muted, color: theme.node.text, fontSize: titleFontSize }}
                            onChange={(event) => setTitleDraft(event.target.value)}
                            onBlur={finishTitleEditing}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") finishTitleEditing();
                                if (event.key === "Escape") {
                                    setTitleDraft(titleName);
                                    setIsEditingTitle(false);
                                }
                            }}
                        />
                    ) : (
                        <>
                        <span className="grid shrink-0 place-items-center [&>svg]:size-full" style={{ width: Math.round(titleFontSize * 1.15), height: Math.round(titleFontSize * 1.15), color: theme.accent.base }} aria-hidden="true">{getNodeDefinition(data.type)?.icon}</span>
                        <button
                            type="button"
                            className={`block min-w-0 max-w-full truncate ${generationDuration || artboardMetaBadge ? "flex-1" : ""} border-b border-dashed border-transparent px-0 py-0.5 text-left text-base font-medium opacity-75 transition hover:border-current hover:opacity-100`}
                            style={{ color: theme.node.text, fontSize: titleFontSize, ...(isGroup ? { padding: "4px 16px", fontWeight: 600, lineHeight: 1.25, borderRadius: 12, border: "2px solid " + groupColor, background: "color-mix(in srgb, " + groupColor + " 12%, " + theme.node.panel + ")", opacity: 1, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" } : {}), ...(isImage || largeTitle || generationDuration || artboardMetaBadge ? { width: generationDuration || artboardMetaBadge ? undefined : "100%", overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" } : {}) }}
                            title={t("canvas.node.renameHint")}
                            onDoubleClick={(event) => {
                                event.stopPropagation();
                                if (!referenceSelectionState) setIsEditingTitle(true);
                            }}
                        >
                            {titleName || t("canvas.node.untitled")}
                        </button>
                        {artboardMetaBadge && !generationDuration && (
                            <span
                                className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums"
                                style={{ color: theme.node.muted, background: theme.glass.inset }}
                            >
                                {artboardMetaBadge}
                            </span>
                        )}
                        </>
                    )}
                    {generationDuration && <span data-generation-duration title={data.type === CanvasNodeType.Video ? `本次视频生成耗时 ${generationDuration}` : data.type === CanvasNodeType.Image ? `本次生图耗时 ${generationDuration}` : `本次生成耗时 ${generationDuration}`} className="bf-spring-pop inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums" style={{ color: theme.toolbar.activeText, background: theme.accent.soft, borderColor: theme.accent.soft }}><Clock3 size={10} className="shrink-0" />{generationDuration}</span>}
                </div>;
            })()}

            <div
                className={`relative h-full w-full overflow-visible ${isEmptyArtboard ? "rounded-[14px] border" : "rounded-2xl border-2"} ${isConnectionTarget ? "bf-wire-target-hover" : ""} ${justConnectedNonce ? "bf-wire-snap-bounce" : ""}`}
                style={{
                    background: isGroup ? "color-mix(in srgb, " + groupColor + " 7%, transparent)" : hasImageContent || hasVideoContent || transparentBg ? "transparent" : data.type === CanvasNodeType.Text ? (theme === canvasThemes.light ? "rgba(255,255,255,.96)" : "color-mix(in srgb, " + theme.node.panel + " 86%, transparent)") : isEmptyArtboard ? (theme === canvasThemes.light ? "#ffffff" : "#1b1d21") : theme.node.fill,
                    borderColor: isActive || isGroupDropTarget ? selectionStroke(theme) : hovered ? `${selectionStroke(theme)}78` : isGroup ? groupColor : hasImageContent || transparentBg ? "transparent" : isEmptyArtboard ? theme.glass.insetBorder : theme.node.stroke,
                    borderStyle: "solid",
                    borderWidth: isGroup ? 2.5 : isEmptyArtboard ? 1 : undefined,
                    boxShadow: isGroupDropTarget
                        ? `0 0 0 2px ${selectionStroke(theme)}66, inset 0 0 0 999px ${selectionStroke(theme)}10`
                        : isEmptyArtboard
                          ? isActive
                              ? `0 0 0 1px ${selectionStroke(theme)}, 0 12px 32px ${selectionStroke(theme)}22`
                              : hovered
                                ? `0 8px 24px rgba(0,0,0,${theme === canvasThemes.light ? "0.08" : "0.34"}), inset 0 1px 0 ${theme.glass.highlight}`
                                : `0 6px 20px rgba(0,0,0,${theme === canvasThemes.light ? "0.05" : "0.26"}), inset 0 1px 0 ${theme === canvasThemes.light ? "rgba(255,255,255,0.9)" : "rgba(255,255,255,0.045)"}`
                          : isActive
                            ? `0 0 0 1px ${selectionStroke(theme)}55`
                            : hovered
                              ? `0 0 0 1px ${selectionStroke(theme)}22`
                              : undefined,
                    backdropFilter: !isGroup && data.type === CanvasNodeType.Text && !hasImageContent ? "blur(14px) saturate(150%)" : undefined,
                }}
                onMouseDown={(event) => {
                    if (!referenceSelectionState) onMouseDown(event, data.id);
                    else if (event.button === 0 && referenceSelectionState === "available") {
                        event.stopPropagation();
                        onSelectReference?.(data.id);
                    }
                }}
                onDoubleClick={(event) => {
                    if (referenceSelectionState) {
                        event.stopPropagation();
                        return;
                    }
                    if (definition?.onDoubleClick && pluginContext) {
                        if (definition.onDoubleClick(pluginContext)) event.stopPropagation();
                        return;
                    }
                    if (data.type === CanvasNodeType.Image && hasImageContent) {
                        event.stopPropagation();
                        onViewImage?.(data);
                        return;
                    }
                    if (data.type !== CanvasNodeType.Text) return;
                    event.stopPropagation();
                    setIsEditingContent(true);
                }}
            >
                {isGroup ? (
                    <div data-group-drag-bar className="absolute inset-x-0 top-0 z-[30] flex h-10 cursor-grab items-center gap-1.5 rounded-t-2xl border-b border-[#0ea977]/25 bg-[#0ea977]/15 px-2.5 text-xs font-semibold text-[#0ea977] active:cursor-grabbing dark:bg-[#37d39b]/[0.18] dark:text-[#37d39b]" title="按住这里或四边可以拖动整组">
                        <span className="select-none font-mono text-sm leading-none opacity-80">⋮⋮</span>
                        <span className="min-w-0 flex-1 truncate">{titleName || t("canvas.node.group")}</span>
                        <span className="shrink-0 rounded-full bg-black/10 px-1.5 py-0.5 font-mono text-[10px] dark:bg-white/10">{t("canvas.node.nodeCount", { count: groupChildCount ?? 0 })}</span>
                    </div>
                ) : null}
                {isGroup && !referenceSelectionState ? (
                    <>
                        <div className="absolute inset-x-0 bottom-0 z-[29] h-3.5 cursor-grab active:cursor-grabbing" title="拖动整组" />
                        <div className="absolute inset-y-0 left-0 z-[29] w-3.5 cursor-grab active:cursor-grabbing" title="拖动整组" />
                        <div className="absolute inset-y-0 right-0 z-[29] w-3.5 cursor-grab active:cursor-grabbing" title="拖动整组" />
                    </>
                ) : null}
                <div
                    className={`relative flex h-full w-full items-center justify-center rounded-[inherit] ${isBatchRoot || data.type === CanvasNodeType.Text ? "overflow-visible" : "overflow-hidden"}`}
                    style={
                        {
                            background: isGroup ? "color-mix(in srgb, " + groupColor + " 7%, transparent)" : hasImageContent || hasVideoContent || transparentBg ? "transparent" : data.type === CanvasNodeType.Text ? (theme === canvasThemes.light ? "rgba(255,255,255,.96)" : "color-mix(in srgb, " + theme.node.panel + " 86%, transparent)") : theme.node.fill,
                            pointerEvents: contentInteractive ? undefined : "none",
                        } as React.CSSProperties
                    }
                >
                    {nodeContent}
                </div>

                {(data.metadata?.generationHistory?.length ?? 0) > 1 && onSelectGenerationVersion && !referenceSelectionState ? (
                    <GenerationHistoryControl
                        node={data}
                        theme={theme}
                        visible={hovered || isSelected}
                        belowBatchBadge={isBatchRoot}
                        avoidHeaderMenu={data.type === CanvasNodeType.Text}
                        onSelectVersion={(index) => onSelectGenerationVersion(data.id, index)}
                    />
                ) : null}

                {hasImageContent ? <ImageInfoBar node={data} showBytes={showImageInfo} /> : null}

                {!isGroup && !isEmptyArtboard && data.type !== CanvasNodeType.Text && !hasImageContent && !hasVideoContent && !hasAudioContent ? <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12" style={{ background: `linear-gradient(to top, ${theme.canvas.background}66, transparent)` }} /> : null}

                {referenceSelectionState && (referenceSelectionState !== "available" || hovered) ? (
                    <div className="pointer-events-none absolute inset-0 z-[60] grid place-items-center rounded-[inherit]" style={{ background: `color-mix(in srgb, ${theme.canvas.background} ${referenceSelectionState === "target" ? 78 : referenceSelectionState === "disabled" ? 60 : 34}%, transparent)`, boxShadow: referenceSelectionState === "available" ? `inset 0 0 0 2px ${selectionStroke(theme)}` : undefined }}>
                        {referenceSelectionState !== "disabled" ? <span className="rounded-lg px-3 py-2 text-sm font-medium shadow-sm" style={{ background: theme.toolbar.panel, color: theme.node.text }}>{t(referenceSelectionState === "target" ? "canvas.references.selecting" : "canvas.references.choose")}</span> : null}
                    </div>
                ) : null}

                {justConnectedNonce ? (
                    <span
                        key={justConnectedNonce}
                        aria-hidden="true"
                        className="bf-port-ripple pointer-events-none absolute left-0 top-1/2 z-[62] size-5 rounded-full border-2"
                        style={{ borderColor: theme.accent.base }}
                    />
                ) : null}
                {!referenceSelectionState ? <ResizeHandle corner="top-left" onMouseDown={handleResizeMouseDown} /> : null}
                {!referenceSelectionState ? <ResizeHandle corner="top-right" onMouseDown={handleResizeMouseDown} /> : null}
                {!referenceSelectionState ? <ResizeHandle corner="bottom-left" onMouseDown={handleResizeMouseDown} /> : null}
                {!referenceSelectionState ? <ResizeHandle corner="bottom-right" onMouseDown={handleResizeMouseDown} visible={data.type === CanvasNodeType.Text} color={theme.node.muted} /> : null}
            </div>

            {!referenceSelectionState && data.type === "dxos:table" ? (data.metadata?.tableInputChannels || [{ id: "input-1" }, { id: "input-2" }]).map((channel, index, all) => <div key={channel.id} className="absolute -left-6 z-40 flex size-12 -translate-y-1/2 cursor-crosshair items-center justify-center" style={{ top: `calc(50% + ${(index - (all.length - 1) / 2) * 56}px)` }} data-node-handle data-table-port={channel.id} title={`输入 ${index + 1}：拖动连线到此处`} onMouseDown={(event) => onConnectStart(event, data.id, "target", channel.id)}><span className="grid place-items-center rounded-full border transition-transform duration-150 hover:scale-125" style={{ width: 28.8, height: 28.8, fontSize: 14.4, background: theme.node.panel, color: theme.node.text, borderColor: theme.node.muted }}>{index + 1}</span></div>) : null}
            {!referenceSelectionState && data.type === LOCAL_FUSION_NODE_TYPE ? <div data-node-handle data-fusion-port={FUSION_PATCH_PORT} title="局部修改输入：将带选区上下文的图片连接到这里" className="absolute -right-6 z-40 flex size-12 -translate-y-1/2 cursor-crosshair items-center justify-center" style={{ top: 40 }} onMouseDown={(event) => onConnectStart(event, data.id, "target", FUSION_PATCH_PORT)}><span className="grid size-6 place-items-center rounded-full border text-xs transition-transform duration-150 hover:scale-125" style={{ background: theme.node.panel, color: theme.node.text, borderColor: theme.node.muted }}>局</span></div> : null}
            {!referenceSelectionState && data.type === CHARACTER_RECIPE_NODE_TYPE ? recipeSlots.map((slot) => <div key={slot} data-node-handle data-recipe-port={slot} title={`${recipeSlotLabels[slot]}输入：连接图片节点`} aria-label={`${recipeSlotLabels[slot]}输入`} className="absolute -left-5 z-40 flex size-10 -translate-y-1/2 cursor-crosshair items-center justify-center" style={{ top: `calc(50% + ${recipePortOffset(slot)}px)` }} onMouseDown={(event) => onConnectStart(event, data.id, "target", slot)}><span className="grid size-6 place-items-center rounded-full border text-[10px] transition-transform hover:scale-110" style={{ background: theme.node.panel, color: theme.node.text, borderColor: theme.node.muted }}>{recipeSlotLabels[slot][0]}</span></div>) : null}
            {!referenceSelectionState && !isGroup && data.type !== "dxos:table" && data.type !== CHARACTER_RECIPE_NODE_TYPE ? <ConnectionHandleDot side="left" visible={hovered || isSelected || isConnecting} onMouseDown={(event) => onConnectStart(event, data.id, "target")} /> : null}
            {!referenceSelectionState && (definition?.hasSourceHandle ?? true) && data.type !== CanvasNodeType.Config ? <ConnectionHandleDot side="right" visible={hovered || isSelected || isConnecting} onMouseDown={(event) => onConnectStart(event, data.id, "source")} /> : null}

            {/* Panel floats in the world so it pans with the node, but its size is fixed in screen pixels:
                the box is divided by the canvas zoom, and the content layer zooms back up by the same factor. */}
            {showPanel && !isGroup && data.type !== CanvasNodeType.Config && renderPanel ? (
                <div
                    data-node-panel={data.id}
                    data-canvas-overlay
                    data-canvas-no-zoom
                    data-canvas-shortcuts-ignore
                    className="absolute left-1/2 top-full z-[70] overflow-hidden rounded-[20px] border shadow-2xl"
                    style={{
                        width: NODE_PANEL_WIDTH / scale,
                        height: data.type === CanvasNodeType.Image || data.type === CanvasNodeType.Video || data.type === CanvasNodeType.Text ? undefined : NODE_PANEL_HEIGHT / scale,
                        marginTop: 16 / scale,
                        transform: "translateX(-50%)",
                        background: theme.node.panel,
                        color: theme.node.text,
                        borderColor: theme.node.stroke,
                    }}
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onKeyDown={(event) => event.stopPropagation()}
                >
                    <div data-node-panel-content style={{ width: NODE_PANEL_CONTENT_WIDTH, height: data.type === CanvasNodeType.Image || data.type === CanvasNodeType.Video || data.type === CanvasNodeType.Text ? undefined : NODE_PANEL_CONTENT_HEIGHT, zoom: NODE_PANEL_WIDTH / NODE_PANEL_CONTENT_WIDTH / scale }}>
                        {renderPanel(data)}
                    </div>
                </div>
            ) : null}
        </div>
    );
});

function formatHistoryTimestamp(timestamp?: number): string {
    if (!timestamp || !Number.isFinite(timestamp)) return "";
    const date = new Date(timestamp);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function HistoryVersionThumbnail({
    nodeType,
    version,
    title,
    theme,
}: {
    nodeType: CanvasNodeType | string;
    version: NodeGenerationVersion;
    title: string;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
}) {
    const previewUrl = useSyncExternalStore(subscribeImagePreviews, () => previewUrlFor(version.storageKey));
    const src = previewUrl || version.content;
    if (nodeType === CanvasNodeType.Image && src) {
        return <img src={src} alt={title} draggable={false} className="block h-full w-full select-none object-cover" />;
    }
    const Icon = nodeType === CanvasNodeType.Video ? Video : nodeType === CanvasNodeType.Audio ? Music2 : nodeType === CanvasNodeType.Text ? FileText : ImageIcon;
    return <Icon className="size-4 opacity-75" style={{ color: theme.node.muted }} />;
}

function GenerationHistoryControl({
    node,
    theme,
    visible,
    belowBatchBadge,
    avoidHeaderMenu,
    onSelectVersion,
}: {
    node: CanvasNodeData;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    visible: boolean;
    belowBatchBadge: boolean;
    avoidHeaderMenu?: boolean;
    onSelectVersion: (index: number) => void;
}) {
    const [open, setOpen] = useState(false);
    const versions = node.metadata?.generationHistory ?? [];
    const activeIndex = node.metadata?.activeHistoryIndex ?? versions.length - 1;
    const busy = node.metadata?.status === "loading";
    const shown = visible || open;
    const stopPropagation = (event: React.SyntheticEvent) => event.stopPropagation();

    return (
        <Popover.Root open={open} onOpenChange={setOpen}>
            <div
                data-generation-history
                data-node-toolbar
                data-canvas-no-zoom
                className={`absolute z-[35] transition-opacity duration-150 ${avoidHeaderMenu ? "right-9 top-2" : `right-2.5 ${belowBatchBadge ? "top-12" : "top-2.5"}`} ${shown ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0 group-hover/node:pointer-events-auto group-hover/node:opacity-100"}`}
                onPointerDown={stopPropagation}
                onMouseDown={stopPropagation}
                onClick={stopPropagation}
            >
                <Popover.Trigger asChild>
                    <button
                        type="button"
                        aria-label="节点历史"
                        title="节点历史"
                        className="flex size-8 items-center justify-center rounded-xl border shadow-[0_6px_18px_rgba(15,23,42,.18)] backdrop-blur-md transition duration-150 hover:scale-[1.03]"
                        style={{
                            background: theme.toolbar.panel,
                            borderColor: open ? theme.accent.base : theme.toolbar.border,
                            color: open ? theme.accent.base : theme.toolbar.activeText,
                        }}
                    >
                        <History className="size-4" />
                    </button>
                </Popover.Trigger>
            </div>
            <Popover.Portal>
                <Popover.Content
                    aria-label="节点历史"
                    data-generation-history
                    data-node-toolbar
                    data-canvas-overlay
                    data-canvas-no-zoom
                    data-canvas-shortcuts-ignore
                    side="right"
                    align="start"
                    sideOffset={10}
                    collisionPadding={12}
                    className="z-[1200] w-[232px] max-w-[calc(100vw-24px)] rounded-2xl border p-2.5 shadow-2xl outline-none backdrop-blur-xl"
                    style={{
                        background: theme.node.panel,
                        borderColor: theme.node.stroke,
                        color: theme.node.text,
                        boxShadow: theme.toolbar.shadow,
                    }}
                    onPointerDown={stopPropagation}
                    onMouseDown={stopPropagation}
                    onClick={stopPropagation}
                    onKeyDown={stopPropagation}
                    onWheel={stopPropagation}
                >
                    <div className="mb-2 flex items-center justify-between px-1">
                        <span className="text-xs font-semibold">节点历史</span>
                        <span className="inline-flex items-center gap-1 text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                            <span>{versions.length}/{MAX_GENERATION_HISTORY}</span>
                            <span title={`最多保留最近 ${MAX_GENERATION_HISTORY} 个版本`} className="inline-flex items-center opacity-75">
                                <Info className="size-3" />
                            </span>
                        </span>
                    </div>
                    <div className="max-h-[296px] space-y-1 overflow-y-auto pr-0.5">
                        {versions
                            .map((version, index) => ({ version, index }))
                            .reverse()
                            .map(({ version, index }) => {
                                const isCurrent = index === activeIndex;
                                const formattedTime = formatHistoryTimestamp(version.createdAt);
                                return (
                                    <button
                                        key={version.id || index}
                                        type="button"
                                        data-history-index={index}
                                        disabled={busy}
                                        onClick={() => onSelectVersion(index)}
                                        className="flex w-full items-center gap-2.5 rounded-xl border px-2 py-1.5 text-left transition hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/[0.06]"
                                        style={{
                                            background: isCurrent ? theme.accent.soft : "transparent",
                                            borderColor: isCurrent ? `${theme.accent.base}55` : "transparent",
                                        }}
                                    >
                                        <span
                                            className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg border"
                                            style={{ background: theme.glass.inset, borderColor: theme.node.stroke }}
                                        >
                                            <HistoryVersionThumbnail nodeType={node.type} version={version} title={node.title} theme={theme} />
                                        </span>
                                        <span className="min-w-0 flex-1 truncate font-mono text-[11px] tabular-nums" style={{ color: isCurrent ? theme.node.text : theme.node.muted }}>
                                            {formattedTime || `版本 ${index + 1}`}
                                        </span>
                                        {isCurrent ? (
                                            <span
                                                className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium"
                                                style={{ background: theme.accent.soft, color: theme.accent.base }}
                                            >
                                                当前
                                            </span>
                                        ) : null}
                                    </button>
                                );
                            })}
                    </div>
                </Popover.Content>
            </Popover.Portal>
        </Popover.Root>
    );
}

function NodeContent(props: NodeContentRendererProps) {
    if (props.node.type === CanvasNodeType.Config && props.renderNodeContent) return props.renderNodeContent(props.node);
    if (props.isBatchRoot && props.node.type === CanvasNodeType.Image) return <ImageNodeContent {...props} />;
    if (props.node.type === CanvasNodeType.Text && (Boolean(props.node.metadata?.content) || (props.node.metadata?.texts?.length && (props.node.metadata.status !== "error" || props.node.metadata.texts.some((text) => text.content))))) return <TextContent {...props} />;
    const workflowDefinition = (props.node.type.startsWith("dxos:") || props.node.type === LOCAL_FUSION_NODE_TYPE || props.node.type === CHARACTER_RECIPE_NODE_TYPE) ? getNodeDefinition(props.node.type) : undefined;
    if (workflowDefinition?.Content && props.pluginContext) { const Content = workflowDefinition.Content; return <Content ctx={props.pluginContext} />; }
    const hasExistingMedia =
        (props.node.type === CanvasNodeType.Image && Boolean(props.node.metadata?.content || props.node.metadata?.images?.some((image) => Boolean(image.content)))) ||
        (props.node.type === CanvasNodeType.Video && Boolean(props.node.metadata?.content));
    if (props.node.metadata?.status === "loading" && !hasExistingMedia) return <LoadingContent theme={props.theme} stage={props.node.metadata.generationStage} startedAt={props.node.metadata.generationStartedAt} showTimer />;
    if (props.node.metadata?.status === "error") return <ErrorContent node={props.node} theme={props.theme} onRetry={props.onRetry} />;

    const Renderer = nodeContentRenderers[props.node.type as CanvasNodeType];
    if (Renderer) return <Renderer {...props} />;

    // Render plugin nodes with their registered renderer, or show the missing-plugin placeholder.
    const definition = getNodeDefinition(props.node.type);
    if (definition?.Content && props.pluginContext) {
        const PluginContent = definition.Content;
        return <PluginContent ctx={props.pluginContext} />;
    }
    return <MissingPluginContent theme={props.theme} type={props.node.type} />;
}

const nodeContentRenderers = {
    [CanvasNodeType.Text]: TextContent,
    [CanvasNodeType.Image]: ImageNodeContent,
    [CanvasNodeType.Config]: EmptyImageContent,
    [CanvasNodeType.Video]: VideoNodeContent,
    [CanvasNodeType.Audio]: AudioNodeContent,
    [CanvasNodeType.Group]: GroupNodeContent,
} satisfies Record<CanvasNodeType, (props: NodeContentRendererProps) => ReactNode>;

function GroupNodeContent(_props: NodeContentRendererProps) {
    // 打组框的标题/数量改由顶部拖拽栏（data-group-drag-bar）承担，内容层保持干净，避免两套标题叠在一起。
    return <div className="pointer-events-none h-full w-full" />;
}

function LoadingContent({ theme, stage, startedAt, showTimer }: Pick<NodeContentRendererProps, "theme"> & { stage?: GenerationStage; startedAt?: number; showTimer: boolean }) {
    const { t } = useTranslation();
    const stageText = formatGenerationStageLabel(stage);
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 px-4 text-center" style={{ color: theme.node.activeStroke }}>
            <div className="grid size-11 place-items-center rounded-2xl border" style={{ background: theme.glass.inset, borderColor: theme.node.stroke }}>
                <div className="size-5 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />
            </div>
            <span className="text-xs font-semibold tracking-wide" style={{ color: theme.node.text }}>{t("canvas.node.generating")}</span>
            <span data-generation-stage className="max-w-full break-words text-[11px] leading-snug" style={{ color: theme.node.muted }}>{stageText}</span>
            {showTimer && <LiveGenerationTimer startedAt={startedAt} />}
        </div>
    );
}

function ErrorContent({ node, theme, onRetry }: Pick<NodeContentRendererProps, "node" | "theme" | "onRetry">) {
    const { t } = useTranslation();
    return (
        <div className="flex max-w-[260px] flex-col items-center gap-3 px-5 text-center">
            <div className="text-xs leading-5 text-red-300">{node.metadata?.errorDetails || t("canvas.node.failed")}</div>
            <button
                type="button"
                className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                onClick={(event) => {
                    event.stopPropagation();
                    onRetry?.(node);
                }}
                onMouseDown={(event) => event.stopPropagation()}
            >
                <RefreshCw className="size-3.5" />
                {t("canvas.node.retry")}
            </button>
        </div>
    );
}

function MissingPluginContent({ theme, type }: Pick<NodeContentRendererProps, "theme"> & { type: string }) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Puzzle className="size-7 opacity-40" />
            <span className="text-sm">{t("canvas.node.missingPlugin")}</span>
            <span className="text-[11px] opacity-70">{t("canvas.node.missingPluginDescription", { type })}</span>
        </div>
    );
}

/** 文本节点下方悬浮操作栏：容器、凹槽分组与按钮尺度全部对齐节点上方的悬停信息栏。 */
function TextBarAction({ icon, label, onClick, active, disabled }: { icon: ReactNode; label: string; onClick: () => void; active?: boolean; disabled?: boolean }) {
    return (
        <button type="button" className="group/act flex h-8 items-center whitespace-nowrap px-0.5 disabled:opacity-40" onClick={onClick} aria-label={label} title={label} disabled={disabled}>
            <span className={`flex h-7 items-center gap-1.5 rounded-lg px-2 transition group-hover/act:bg-black/5 dark:group-hover/act:bg-white/10 ${active ? "bg-black/5 dark:bg-white/10" : ""}`}>
                {icon}
                <span>{label}</span>
            </span>
        </button>
    );
}

function TextContent({ node, theme, isEditingContent, showPanel, textareaRef, mentionReferences, batchExpanded, scale, onContentChange, onStopEditing, onToggleBatch, onSetBatchPrimary, onOpenMenu, onStartTitleEdit }: NodeContentRendererProps) {
    const { t } = useTranslation();
    const [expanded, setExpanded] = useState(false);
    // 和生成节点提示词框的字号对齐（11px / 行高 1.5），比之前的 12px 更紧凑。
    const fontSize = NODE_TITLE_FONT_SIZE;
    const textStyle = { fontSize: `${fontSize}px`, lineHeight: `${Math.round(fontSize * 1.5)}px`, color: theme.node.text, fontFamily: '"Microsoft YaHei", "PingFang SC", sans-serif', textRendering: "optimizeLegibility", WebkitFontSmoothing: "antialiased", boxSizing: "border-box" } as React.CSSProperties;
    const texts = node.metadata?.texts || [];
    const batchCount = texts.length;
    const isBatchRoot = batchCount > 1;
    const primaryTextId = node.metadata?.primaryTextId || texts[0]?.id;
    const primaryText = texts.find((text) => text.id === primaryTextId);
    const content = primaryText?.content || node.metadata?.content || "";
    const [promptLibraryOpen, setPromptLibraryOpen] = useState(false);
    const [savedPrompt, setSavedPrompt] = useState(false);
    const assets = useAssetStore((state) => state.assets);
    const addAsset = useAssetStore((state) => state.addAsset);
    const prompts = useMemo(() => assets.filter((asset): asset is TextAsset => asset.kind === "text" && asset.metadata?.resourceType !== "workflow"), [assets]);
    useEffect(() => setSavedPrompt(false), [content]);

    return (
        <BatchFrame batchCount={batchCount} batchExpanded={batchExpanded}>
            {batchExpanded
                ? texts
                      .filter((text) => text.id !== primaryTextId)
                      .map((text, index) => <ExpandedTextCard key={text.id} node={node} text={text} index={index} onSetPrimary={() => onSetBatchPrimary?.(text.id)} />)
                : null}
            {!showPanel && !isEditingContent && (
            <div data-canvas-overlay data-canvas-no-zoom data-canvas-shortcuts-ignore data-node-no-drag className={`absolute left-1/2 top-full z-[70] -translate-x-1/2 transition-opacity ${promptLibraryOpen ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0 group-hover/node:pointer-events-auto group-hover/node:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"}`} style={{ paddingTop: 16 / Math.max(scale, 0.01) }} onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
                {/* 和信息栏一样固定屏幕像素：外层吃画布缩放，内层用 zoom 抵消回来，任何缩放级别下都同高同字号。 */}
                <div className="bf-canvas-glass flex w-max items-center gap-1.5 whitespace-nowrap rounded-2xl p-1.5 text-[13px]" style={{ zoom: 1 / Math.max(scale, 0.01), background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
                    <div className="flex items-center gap-0.5 rounded-xl bg-black/[0.04] p-0.5 dark:bg-white/[0.06]">
                        <TextBarAction icon={<Maximize2 className="size-4" />} label="放大编辑" onClick={() => setExpanded(true)} />
                    </div>
                    <div className="flex items-center gap-0.5 rounded-xl bg-black/[0.04] p-0.5 dark:bg-white/[0.06]">
                        <Popover.Root open={promptLibraryOpen} onOpenChange={setPromptLibraryOpen}>
                            <Popover.Trigger asChild>
                                <button type="button" aria-label="提示词库" title="提示词库" className="group/act flex h-8 items-center whitespace-nowrap px-0.5">
                                    <span className={`flex h-7 items-center gap-1.5 rounded-lg px-2 transition group-hover/act:bg-black/5 dark:group-hover/act:bg-white/10 ${promptLibraryOpen ? "bg-black/5 dark:bg-white/10" : ""}`}>
                                        <Sparkles className="size-4" />
                                        <span>提示词库</span>
                                    </span>
                                </button>
                            </Popover.Trigger>
                            <Popover.Portal><Popover.Content aria-label="提示词库内容" data-canvas-overlay data-canvas-no-zoom data-canvas-shortcuts-ignore className="z-[1200] w-80 max-w-[calc(100vw-24px)] overflow-hidden rounded-2xl border shadow-xl outline-none" style={{ background: theme.node.panel, color: theme.node.text, borderColor: theme.node.stroke }} side="top" align="center" sideOffset={10} collisionPadding={12} onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
                                <div className="flex items-center gap-2 border-b px-4 py-3 text-sm font-medium" style={{ borderColor: theme.node.stroke }}><Sparkles size={16} />提示词库</div>
                                <div className="thin-scrollbar max-h-80 min-h-28 overflow-y-auto overscroll-contain p-2">
                                    {prompts.length ? prompts.map((prompt) => <button key={prompt.id} type="button" className="group/prompt flex w-full min-w-0 items-start gap-2 rounded-xl p-3 text-left transition hover:opacity-70" style={{ background: theme.node.fill }} onClick={() => { onContentChange(node.id, prompt.data.content); setPromptLibraryOpen(false); }}><Sparkles size={16} className="mt-0.5 shrink-0" style={{ color: theme.node.activeStroke }} /><span className="min-w-0"><span className="block truncate text-sm font-medium">{prompt.title}</span><span className="mt-1 block truncate text-xs" style={{ color: theme.node.muted }}>{prompt.data.content}</span></span></button>) : <div className="grid min-h-28 place-items-center px-4 text-sm" style={{ color: theme.node.muted }}>提示词库暂无内容</div>}
                                </div>
                            </Popover.Content></Popover.Portal>
                        </Popover.Root>
                        <TextBarAction icon={<Plus className="size-4" />} label="加入提示词库" disabled={!content.trim() || savedPrompt} onClick={() => { addAsset({ kind: "text", title: node.title?.trim() && !["文本", "文本提示词"].includes(node.title.trim()) ? node.title.trim() : content.trim().split(/\r?\n/)[0].slice(0, 40) || "文本提示词", coverUrl: "", tags: [], source: "画布", data: { content }, metadata: { resourceType: "prompt" } }); setSavedPrompt(true); }} />
                    </div>
                    {savedPrompt ? <span role="status" className="sr-only">已加入提示词库</span> : null}
                </div>
            </div>
            )}
            <Modal title={<div className="flex items-center justify-between pr-8"><span>{node.title || "文本"}</span><span className="text-xs font-normal opacity-60">{content.length.toLocaleString()} 字符 · 实时同步</span></div>} open={expanded} onCancel={() => setExpanded(false)} footer={null} width="min(1000px, 94vw)" centered destroyOnHidden styles={{ container: { background: theme.node.panel, color: theme.node.text } }} modalRender={(modal) => <div data-canvas-overlay data-canvas-no-zoom data-canvas-shortcuts-ignore onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>{modal}</div>}>
                <CanvasResourceMentionTextarea className="thin-scrollbar block h-[65vh] w-full resize-none overflow-y-auto rounded-xl border p-5 outline-none" style={{ ...textStyle, fontSize: 14, lineHeight: 1.65, background: theme.node.fill, borderColor: theme.node.stroke }} value={content} references={mentionReferences} highlightLabels={false} onChange={(value) => onContentChange(node.id, value)} />
            </Modal>
            <div className="flex h-full w-full flex-col overflow-hidden rounded-2xl" data-canvas-no-zoom>
                {/* 头部：绿色类型图标 + 标题 + 右键菜单，和设计稿的「提示词」卡片一致。 */}
                <div className="mb-1.5 flex shrink-0 items-center gap-1.5 border-b border-black/[0.05] px-2.5 pb-1.5 pt-2 dark:border-white/[0.06]">
                    <span className="grid shrink-0 place-items-center rounded-md bg-[#0ea977]/12 p-1 text-[#0ea977] dark:bg-[#37d39b]/15 dark:text-[#37d39b] [&>svg]:size-full" style={{ width: Math.round(fontSize * 1.5), height: Math.round(fontSize * 1.5) }} aria-hidden="true">{getNodeDefinition(node.type)?.icon}</span>
                    <button type="button" className="min-w-0 flex-1 truncate text-left font-medium" style={{ color: theme.node.text, fontSize: `${fontSize}px`, fontFamily: textStyle.fontFamily }} onDoubleClick={() => onStartTitleEdit?.()}>{node.title || t("canvas.node.untitled")}</button>
                    <button type="button" aria-label="节点菜单" className="grid size-5 shrink-0 place-items-center rounded-md opacity-60 transition hover:opacity-100" style={{ color: theme.node.muted }} onClick={(event) => onOpenMenu?.(event)}><MoreHorizontal size={12} /></button>
                </div>
                {isEditingContent ? (
                    <CanvasResourceMentionTextarea
                        ref={textareaRef}
                        containerClassName="flex min-h-0 flex-1 flex-col"
                        className={`thin-scrollbar m-0 block w-full min-h-[120px] flex-1 resize-none overflow-y-auto whitespace-pre-wrap break-words border-none bg-transparent px-2.5 pb-2.5 font-sans outline-none select-text appearance-none`}
                        style={textStyle}
                        value={content}
                        references={mentionReferences}
                        highlightLabels={false}
                        onChange={(value) => onContentChange(node.id, value)}
                        onBlur={onStopEditing}
                        onKeyDown={(event) => {
                            if (event.key === "Escape") onStopEditing();
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                    />
                ) : content ? (
                    <div
                        className={`thin-scrollbar block min-h-0 w-full flex-1 overflow-y-auto whitespace-pre-wrap break-words bg-transparent px-2.5 pb-2.5 font-sans transition duration-200 ${node.metadata?.status === "loading" && !primaryText?.content ? "opacity-65 blur-[2px]" : ""}`}
                        style={textStyle}
                    >
                        {content}
                    </div>
                ) : primaryText ? (
                    <TextSlotStatus text={primaryText} fallbackStage={node.metadata?.generationStage} startedAt={node.metadata?.generationStartedAt} />
                ) : (
                    <div className="min-h-0 flex-1 px-2.5 pb-2.5 font-sans" style={{ ...textStyle, color: theme.node.placeholder }}>
                        {t("canvas.node.editText")}
                    </div>
                )}
                <div className="flex shrink-0 items-center justify-between gap-2 border-t px-2.5 py-1.5" style={{ borderColor: theme.glass.insetBorder, color: theme.node.muted, fontSize: 10 }}>
                    {node.metadata?.status === "loading" ? (
                        <>
                            <span data-generation-stage className="inline-flex min-w-0 items-center gap-1.5 truncate font-medium" style={{ color: theme.accent.base }}>
                                <span aria-hidden="true" className="size-1.5 shrink-0 animate-pulse rounded-full bg-current" />
                                <span className="truncate">{formatGenerationStageLabel(node.metadata.generationStage)}</span>
                            </span>
                            <LiveGenerationTimer startedAt={node.metadata.generationStartedAt} />
                        </>
                    ) : (
                        <>
                            <span>提示词 · 文本</span>
                            <span className="rounded-md bg-black/[0.05] px-1.5 py-0.5 font-mono tabular-nums dark:bg-white/[0.07]">{content.length.toLocaleString()} 字符</span>
                        </>
                    )}
                </div>
            </div>
            {isBatchRoot ? (
                <button
                    type="button"
                    className="absolute right-2.5 top-2.5 z-30 flex h-8 items-center justify-center gap-1.5 rounded-full border px-3 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.12)] backdrop-blur-md transition hover:scale-[1.02]"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                    aria-label={batchExpanded ? t("canvas.node.textBatchExpanded") : t("canvas.node.textBatchCollapsed")}
                    onClick={(event) => {
                        event.stopPropagation();
                        onToggleBatch?.();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <span className="leading-none">{t("canvas.controls.texts", { count: batchCount })}</span>
                    <ChevronRight className={`size-3.5 opacity-80 transition-transform ${batchExpanded ? "rotate-90" : ""}`} />
                </button>
            ) : null}
        </BatchFrame>
    );
}

function ExpandedTextCard({ node, text, index, onSetPrimary }: { node: CanvasNodeData; text: CanvasNodeText; index: number; onSetPrimary: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const count = node.metadata?.texts?.length || 0;
    const columns = Math.min(count, 4);
    const rows = Math.ceil(count / columns);
    const rootSlot = (rows - 1) * columns;
    const slot = index >= rootSlot ? index + 1 : index;
    const x = (slot % columns) * (node.width + 18);
    const y = (Math.floor(slot / columns) - rows + 1) * (node.height + 18);

    return (
        <div
            className="absolute z-20 overflow-hidden rounded-3xl border shadow-[0_18px_50px_rgba(28,25,23,.14)]"
            style={
                {
                    left: x,
                    top: y,
                    width: node.width,
                    height: node.height,
                    background: theme.node.panel,
                    borderColor: theme.node.stroke,
                    "--batch-from-x": `${-x}px`,
                    "--batch-from-y": `${-y}px`,
                    "--batch-from-rotate": `${4 + index * 2}deg`,
                    animation: `canvas-batch-child-in 320ms ${index * 35}ms cubic-bezier(.2,.85,.18,1) both`,
                } as React.CSSProperties
            }
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {text.content ? (
                <>
                    <div className="thin-scrollbar h-full overflow-y-auto whitespace-pre-wrap break-words px-4 pb-4 pt-14 font-sans" style={{ color: theme.node.text, fontSize: CANVAS_NODE_FONT_SIZE, lineHeight: 1.65 }} onWheel={(event) => event.stopPropagation()}>
                        {text.content}
                    </div>
                    <button type="button" className="pointer-events-none absolute right-2.5 top-2.5 flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium opacity-0 transition duration-150 hover:bg-black/5 group-hover/node:pointer-events-auto group-hover/node:opacity-100 dark:hover:bg-white/10" style={{ color: theme.node.text }} onClick={(event) => (event.stopPropagation(), onSetPrimary())}>
                        <Star className="size-3.5" style={{ color: selectionStroke(theme) }} />
                        {t("canvas.node.setPrimaryText")}
                    </button>
                </>
            ) : (
                <TextSlotStatus text={text} fallbackStage={node.metadata?.generationStage} startedAt={node.metadata?.generationStartedAt} />
            )}
        </div>
    );
}

function TextSlotStatus({ text, fallbackStage, startedAt }: { text: CanvasNodeText; fallbackStage?: GenerationStage; startedAt?: number }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const failed = text.status === "error";
    const loading = text.status === "loading";
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 px-5 text-center" style={{ background: theme.node.fill, color: failed ? theme.node.text : theme.node.activeStroke }}>
            {failed ? (
                <span className="text-xs leading-5">{text.errorDetails || t("canvas.node.failed")}</span>
            ) : loading ? (
                <>
                    <div className="grid size-11 place-items-center rounded-2xl border" style={{ background: theme.glass.inset, borderColor: theme.node.stroke }}>
                        <div className="size-5 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />
                    </div>
                    <span className="text-xs font-semibold tracking-wide" style={{ color: theme.node.text }}>{t("canvas.node.generating")}</span>
                    <span data-generation-stage className="max-w-full break-words text-[11px] leading-snug" style={{ color: theme.node.muted }}>{formatGenerationStageLabel(text.generationStage ?? fallbackStage)}</span>
                    <LiveGenerationTimer startedAt={startedAt} />
                </>
            ) : (
                <span className="text-xs">{t("apiErrors.noContent")}</span>
            )}
        </div>
    );
}

function ImageNodeContent(props: NodeContentRendererProps) {
    if (!props.node.metadata?.content && !props.isBatchRoot) return <EmptyImageContent {...props} />;

    return (
        <ImageContent
            node={props.node}
            batchExpanded={props.batchExpanded}
            scale={props.scale}
            onToggleBatch={props.onToggleBatch}
            onSetBatchPrimary={props.onSetBatchPrimary}
            onDuplicateBatchImage={props.onDuplicateBatchImage}
            onDownloadBatchImage={props.onDownloadBatchImage}
            onRetryBatchImage={props.onRetryBatchImage}
            onDeleteBatchImage={props.onDeleteBatchImage}
            onViewBatchImage={props.onViewBatchImage}
        />
    );
}

function EmptyImageContent({ theme }: NodeContentRendererProps) {
    return (
        <div
            className="flex h-full w-full items-center justify-center overflow-hidden"
            style={{ background: theme === canvasThemes.light ? "#ffffff" : "#1b1d21", color: theme.node.placeholder }}
        >
            <ImageIcon
                className="size-5 transition-transform duration-200 group-data-[selected=true]/node:scale-110"
                strokeWidth={1.6}
                style={{ opacity: 0.42 }}
            />
        </div>
    );
}

function VideoNodeContent({ node, theme }: NodeContentRendererProps) {
    const meta = node.metadata || {};
    if (!meta.content) {
        const isLoading = meta.status === "loading";
        return (
            <div
                className="relative flex h-full w-full flex-col items-center justify-center gap-2.5 overflow-hidden px-4 text-center"
                style={{ background: theme === canvasThemes.light ? "#ffffff" : "#1b1d21", color: theme.node.placeholder }}
            >
                {isLoading ? (
                    <>
                        <div className="absolute inset-x-0 top-0 h-[2px] animate-pulse" style={{ background: theme.accent.base }} />
                        <div className="grid size-11 place-items-center rounded-2xl border" style={{ background: theme.glass.inset, borderColor: theme.node.stroke }}>
                            <div className="size-5 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.accent.base }} />
                        </div>
                        <span className="text-xs font-semibold tracking-wide" style={{ color: theme.node.text }}>视频生成中</span>
                        <span data-generation-stage className="max-w-full break-words text-[11px] leading-snug" style={{ color: theme.node.muted }}>
                            {formatGenerationStageLabel(meta.generationStage)}
                        </span>
                        <LiveGenerationTimer startedAt={meta.generationStartedAt} />
                    </>
                ) : (
                    <Video
                        className="size-5 transition-transform duration-200 group-data-[selected=true]/node:scale-110"
                        strokeWidth={1.6}
                        style={{ opacity: 0.42 }}
                    />
                )}
            </div>
        );
    }
    const isLoadingVideo = meta.status === "loading";
    return (
        <div className="relative h-full w-full overflow-hidden rounded-[14px]">
            <video
                src={meta.content}
                controls={!isLoadingVideo}
                style={isLoadingVideo ? { filter: "blur(12px)" } : undefined}
                className={`h-full w-full rounded-[14px] bg-black object-contain transition-[filter,transform] duration-200 ${isLoadingVideo ? "pointer-events-none scale-[1.04]" : ""}`}
                data-canvas-video={node.id}
                data-canvas-no-zoom
            />
            {isLoadingVideo && (
                <div
                    className="pointer-events-none absolute inset-0"
                    style={{ background: theme === canvasThemes.light ? "rgba(255,255,255,0.58)" : "rgba(0,0,0,0.42)" }}
                >
                    <LoadingContent theme={theme} stage={meta.generationStage} startedAt={meta.generationStartedAt} showTimer />
                </div>
            )}
        </div>
    );
}

function AudioNodeContent({ node, theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    if (!node.metadata?.content)
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2" style={{ color: theme.node.placeholder }}>
                <Music2 className="size-7 opacity-35" />
                <span className="text-base">{t("canvas.node.emptyAudio")}</span>
            </div>
        );
    return (
        <div className="flex h-full w-full flex-col justify-center gap-3 px-4" style={{ background: theme.node.fill, color: theme.node.text }}>
            <div className="flex min-w-0 items-center gap-2 text-sm opacity-70">
                <Music2 className="size-4 shrink-0" />
                <span className="truncate">{t("canvas.node.audio")}</span>
            </div>
            <audio src={node.metadata.content} controls className="w-full" data-canvas-no-zoom />
        </div>
    );
}

// Keep the current pixels until the requested preview/original is decoded; fall back or recover from IndexedDB on load/decode failure.
function DecodedCanvasImage({ src, fallbackSrc, storageKey, ...props }: React.ImgHTMLAttributes<HTMLImageElement> & { fallbackSrc?: string; storageKey?: string }) {
    const [ready, setReady] = useState(src || fallbackSrc);
    const recoveredRef = useRef(false);
    useEffect(() => {
        recoveredRef.current = false;
        if (!src || src === ready) return;
        let active = true;
        const image = new Image();
        image.src = src;
        image.decode()
            .then(() => {
                if (active) setReady(src);
            })
            .catch(() => {
                if (!active) return;
                if (fallbackSrc && fallbackSrc !== src) setReady(fallbackSrc);
                else setReady(src);
            });
        return () => {
            active = false;
        };
    }, [src, fallbackSrc, ready]);

    const handleError = () => {
        if (fallbackSrc && ready !== fallbackSrc) {
            setReady(fallbackSrc);
            return;
        }
        if (storageKey && !recoveredRef.current) {
            recoveredRef.current = true;
            void recoverImageUrl(storageKey).then((rebuilt) => {
                if (rebuilt) setReady(rebuilt);
            });
        }
    };

    return <img {...props} src={ready || fallbackSrc || src} decoding="async" onError={handleError} />;
}

function ImageContent({
    node,
    batchExpanded,
    scale,
    onToggleBatch,
    onSetBatchPrimary,
    onDuplicateBatchImage,
    onDownloadBatchImage,
    onRetryBatchImage,
    onDeleteBatchImage,
    onViewBatchImage,
}: {
    node: CanvasNodeData;
    batchExpanded: boolean;
    showPanel?: boolean;
    scale: number;
    onToggleBatch?: () => void;
    onSetBatchPrimary?: (imageId: string) => void;
    onDuplicateBatchImage?: (imageId: string) => void;
    onDownloadBatchImage?: (imageId: string) => void;
    onRetryBatchImage?: (imageId: string) => void;
    onDeleteBatchImage?: (imageId: string) => void;
    onViewBatchImage?: (imageId: string) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const images = node.metadata?.images || [];
    const batchCount = images.length;
    const isBatchRoot = batchCount > 1;
    const primaryImageId = node.metadata?.primaryImageId || images[0]?.id;
    const primaryImage = images.find((image) => image.id === primaryImageId);
    const primaryContent = primaryImage?.content || node.metadata?.content;
    const primaryKey = primaryImage?.storageKey || node.metadata?.storageKey;
    const primaryPreviewUrl = useSyncExternalStore(subscribeImagePreviews, () => previewUrlFor(primaryKey));
    const primarySource = primaryContent
        ? pickImageSource({
              previewUrl: primaryPreviewUrl,
              originalUrl: primaryContent,
              naturalWidth: primaryImage?.naturalWidth || node.metadata?.naturalWidth,
              naturalHeight: primaryImage?.naturalHeight || node.metadata?.naturalHeight,
              renderedWidth: node.width,
              renderedHeight: node.height,
              scale,
          })
        : undefined;

    const isLoadingImage = Boolean(primaryContent && node.metadata?.status === "loading");
    const imageFilter = [node.metadata?.previewFilter, isLoadingImage ? "blur(12px)" : ""].filter(Boolean).join(" ") || undefined;

    return (
        <BatchFrame batchCount={batchCount} batchExpanded={batchExpanded}>
            {batchExpanded
                ? images
                      .filter((image) => image.id !== primaryImageId)
                      .map((image, index) => <ExpandedImageCard key={image.id} node={node} image={image} index={index} scale={scale} onView={() => onViewBatchImage?.(image.id)} onSetPrimary={() => onSetBatchPrimary?.(image.id)} onDuplicate={() => onDuplicateBatchImage?.(image.id)} onDownload={() => onDownloadBatchImage?.(image.id)} onRetry={() => onRetryBatchImage?.(image.id)} onDelete={() => onDeleteBatchImage?.(image.id)} />)
                : null}
            <div className="relative h-full w-full overflow-hidden rounded-3xl">
                {primaryContent ? (
                    <DecodedCanvasImage
                        key={primaryContent}
                        src={primarySource}
                        fallbackSrc={primaryContent}
                        storageKey={primaryKey}
                        alt={node.title}
                        draggable={false}
                        style={{ filter: imageFilter }}
                        onDragStart={(event) => event.preventDefault()}
                        className={`pointer-events-none block h-full w-full select-none transition-[filter,transform] duration-200 ${isLoadingImage ? "scale-[1.04]" : ""} ${node.metadata?.freeResize ? "object-fill" : "object-contain"}`}
                    />
                ) : (
                    <ImageSlotStatus image={primaryImage} fallbackStage={node.metadata?.generationStage} startedAt={node.metadata?.generationStartedAt} />
                )}
                {isLoadingImage && (
                    <div
                        className="pointer-events-none absolute inset-0"
                        style={{ background: theme === canvasThemes.light ? "rgba(255,255,255,0.58)" : "rgba(0,0,0,0.42)" }}
                    >
                        <LoadingContent theme={theme} stage={node.metadata?.generationStage} startedAt={node.metadata?.generationStartedAt} showTimer />
                    </div>
                )}
                {node.metadata?.previewFilter ? <span className="canvas-preview-badge">效果预览</span> : null}
            </div>
            {primaryImage?.status === "error" ? <BatchImageFailureActions placement="left" onRetry={() => onRetryBatchImage?.(primaryImage.id)} onDelete={() => onDeleteBatchImage?.(primaryImage.id)} /> : null}
            {primaryImage?.content ? (
                <button type="button" className="pointer-events-none absolute left-2.5 top-2.5 z-30 flex h-8 items-center gap-1 rounded-lg border px-2 text-[10px] font-medium opacity-0 shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02] group-hover/node:pointer-events-auto group-hover/node:opacity-100" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }} title={t("common.download")} onClick={(event) => (event.stopPropagation(), onDownloadBatchImage?.(primaryImage.id))}>
                    <Download className="size-3" />
                    {t("common.download")}
                </button>
            ) : null}
            {isBatchRoot ? (
                <button
                    type="button"
                    className="absolute right-2.5 top-2.5 z-30 flex h-8 items-center justify-center gap-1.5 rounded-full border px-3 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.16)] backdrop-blur-md transition hover:scale-[1.02]"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                    aria-label={batchExpanded ? t("canvas.node.batchExpanded") : t("canvas.node.batchCollapsed")}
                    onClick={(event) => {
                        event.stopPropagation();
                        onToggleBatch?.();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <span className="leading-none">{t("canvas.controls.images", { count: batchCount })}</span>
                    <ChevronRight className={`size-3.5 opacity-80 transition-transform ${batchExpanded ? "rotate-90" : ""}`} />
                </button>
            ) : null}
        </BatchFrame>
    );
}

function ExpandedImageCard({ node, image, index, scale, onView, onSetPrimary, onDuplicate, onDownload, onRetry, onDelete }: { node: CanvasNodeData; image: CanvasNodeImage; index: number; scale: number; onView: () => void; onSetPrimary: () => void; onDuplicate: () => void; onDownload: () => void; onRetry: () => void; onDelete: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const count = node.metadata?.images?.length || 0;
    const columns = Math.min(count, 4);
    const rows = Math.ceil(count / columns);
    const rootSlot = (rows - 1) * columns;
    const slot = index >= rootSlot ? index + 1 : index;
    const column = slot % columns;
    const row = Math.floor(slot / columns);
    const x = column * (node.width + 18);
    const y = (row - rows + 1) * (node.height + 18);
    const previewUrl = useSyncExternalStore(subscribeImagePreviews, () => previewUrlFor(image.storageKey));
    const source = image.content
        ? pickImageSource({
              previewUrl,
              originalUrl: image.content,
              naturalWidth: image.naturalWidth,
              naturalHeight: image.naturalHeight,
              renderedWidth: node.width,
              renderedHeight: node.height,
              scale,
          })
        : undefined;

    return (
        <div
            className={`absolute z-20 overflow-hidden rounded-3xl ${image.content ? "" : "border shadow-[0_18px_50px_rgba(28,25,23,.18)]"}`}
            style={
                {
                    left: x,
                    top: y,
                    width: node.width,
                    height: node.height,
                    background: "transparent",
                    borderColor: theme.node.stroke,
                    "--batch-from-x": `${-x}px`,
                    "--batch-from-y": `${-y}px`,
                    "--batch-from-rotate": `${4 + index * 2}deg`,
                    animation: `canvas-batch-child-in 320ms ${index * 35}ms cubic-bezier(.2,.85,.18,1) both`,
                } as React.CSSProperties
            }
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => {
                if (!image.content || (event.target instanceof Element && event.target.closest("button"))) return;
                event.stopPropagation();
                onView();
            }}
        >
            {image.content ? <DecodedCanvasImage key={image.content} src={source} fallbackSrc={image.content} storageKey={image.storageKey} alt={node.title} draggable={false} className="pointer-events-none h-full w-full select-none object-contain" /> : <ImageSlotStatus image={image} fallbackStage={node.metadata?.generationStage} startedAt={node.metadata?.generationStartedAt} />}
            {image.content ? (
                <div className="pointer-events-none absolute inset-x-2 top-2 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/node:pointer-events-auto group-hover/node:opacity-100">
                    <button type="button" className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border px-1.5 text-[10px] font-medium shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }} title={t("common.download")} onClick={(event) => (event.stopPropagation(), onDownload())}>
                        <Download className="size-3 shrink-0" />
                        <span className="truncate">{t("common.download")}</span>
                    </button>
                    <button type="button" className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border px-1.5 text-[10px] font-medium shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }} title={t("canvas.node.createCopy")} onClick={(event) => (event.stopPropagation(), onDuplicate())}>
                        <Copy className="size-3 shrink-0" />
                        <span className="truncate">{t("canvas.node.createCopy")}</span>
                    </button>
                    <button type="button" className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border px-1.5 text-[10px] font-medium shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }} title={t("canvas.node.setPrimary")} onClick={(event) => (event.stopPropagation(), onSetPrimary())}>
                        <Star className="size-3 shrink-0" style={{ color: selectionStroke(theme) }} />
                        <span className="truncate">{t("canvas.node.setPrimary")}</span>
                    </button>
                </div>
            ) : null}
            {image.content ? <ImageInfoBar node={{ ...node, metadata: { naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight } }} /> : null}
            {image.status === "error" ? <BatchImageFailureActions placement="right" onRetry={onRetry} onDelete={onDelete} /> : null}
        </div>
    );
}

function BatchImageFailureActions({ placement, onRetry, onDelete }: { placement: "left" | "right"; onRetry: () => void; onDelete: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    return (
        <div className={`absolute top-3 z-30 flex items-center gap-1.5 ${placement === "left" ? "left-3" : "right-3"}`}>
            <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium shadow-sm transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onClick={(event) => (event.stopPropagation(), onRetry())}>
                <RefreshCw className="size-3.5" />
                {t("canvas.node.retry")}
            </button>
            <button type="button" className="grid size-8 place-items-center rounded-lg border shadow-sm transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onClick={(event) => (event.stopPropagation(), onDelete())} aria-label={t("common.delete")} title={t("common.delete")}>
                <Trash2 className="size-3.5" />
            </button>
        </div>
    );
}

function ImageSlotStatus({ image, fallbackStage, startedAt }: { image?: CanvasNodeImage; fallbackStage?: GenerationStage; startedAt?: number }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const failed = image?.status === "error";
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 px-5 text-center" style={{ background: theme.node.fill, color: failed ? theme.node.text : theme.node.activeStroke }}>
            {failed ? (
                <span className="text-xs leading-5">{image.errorDetails || t("canvas.node.failed")}</span>
            ) : (
                <>
                    <div className="grid size-11 place-items-center rounded-2xl border" style={{ background: theme.glass.inset, borderColor: theme.node.stroke }}>
                        <div className="size-5 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />
                    </div>
                    <span className="text-xs font-semibold tracking-wide" style={{ color: theme.node.text }}>{t("canvas.node.generating")}</span>
                    <span data-generation-stage className="max-w-full break-words text-[11px] leading-snug" style={{ color: theme.node.muted }}>
                        {formatGenerationStageLabel(image?.generationStage ?? fallbackStage)}
                    </span>
                    <LiveGenerationTimer startedAt={startedAt} />
                </>
            )}
        </div>
    );
}

function ImageInfoBar({ node, showBytes = false }: { node: CanvasNodeData; showBytes?: boolean }) {
    const primary = node.metadata?.images?.find((image) => image.id === node.metadata?.primaryImageId) || node.metadata?.images?.[0];
    const width = Math.round(primary?.naturalWidth || node.metadata?.naturalWidth || 0);
    const height = Math.round(primary?.naturalHeight || node.metadata?.naturalHeight || 0);
    if (!width || !height) return null;
    const size = formatBytes(node.metadata?.bytes || 0);
    return (
        <div className="pointer-events-none absolute bottom-3 right-3 z-40 max-w-[calc(100%-24px)]">
            <span className="max-w-full truncate rounded-md bg-black/55 px-2 py-1 text-[11px] font-medium leading-none text-white backdrop-blur-sm">
                {width} × {height} px
                {showBytes && size ? ` · ${size}` : ""}
            </span>
        </div>
    );
}

function BatchFrame({ batchCount, batchExpanded, children }: { batchCount: number; batchExpanded: boolean; children: ReactNode }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const isBatchRoot = batchCount > 1;
    return (
        <div className="group/batch relative h-full w-full overflow-visible">
            {isBatchRoot ? (
                <div className="pointer-events-none absolute inset-0 overflow-visible">
                    {Array.from({ length: Math.min(batchCount - 1, 3) }).map((_, index) => (
                        <div
                            key={index}
                            className="absolute rounded-[inherit] border shadow-[0_10px_24px_rgba(68,64,60,.12)] transition-opacity duration-300 group-hover/batch:translate-x-1"
                            style={{
                                inset: 0,
                                background: `linear-gradient(135deg, ${theme.node.panel}, ${theme.node.fill})`,
                                borderColor: theme.node.stroke,
                                opacity: batchExpanded ? 0 : 1,
                                transform: `translate(${10 + index * 6}px, ${4 + index * 3}px) rotate(${1.5 + index}deg)`,
                                zIndex: -index - 1,
                            }}
                        />
                    ))}
                </div>
            ) : null}
            {children}
        </div>
    );
}
function ResizeHandle({ corner, onMouseDown, visible, color }: { corner: ResizeCorner; onMouseDown: (event: React.MouseEvent, corner: ResizeCorner) => void; visible?: boolean; color?: string }) {
    const positionClass = {
        "top-left": "-left-[14px] -top-[14px] cursor-nwse-resize",
        "top-right": "-right-[14px] -top-[14px] cursor-nesw-resize",
        "bottom-left": "-bottom-[14px] -left-[14px] cursor-nesw-resize",
        "bottom-right": "-bottom-[14px] -right-[14px] cursor-nwse-resize",
    }[corner];

    return <div className={`absolute z-50 size-7 ${positionClass}`} title={visible ? "调整节点大小" : undefined} onMouseDown={(event) => onMouseDown(event, corner)}>{visible ? <span className="absolute bottom-5 right-5 size-3 rounded-full" style={{ background: color }} /> : null}</div>;
}

function ConnectionHandleDot({ side, visible, onMouseDown }: { side: "left" | "right"; visible: boolean; onMouseDown: (event: React.MouseEvent) => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <div
            data-node-handle
            className={`absolute top-1/2 z-30 flex size-12 -translate-y-1/2 cursor-crosshair items-center justify-center transition-opacity duration-150 ${
                side === "left" ? "-left-6" : "-right-6"
            } ${visible ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"}`}
            onMouseDown={onMouseDown}
        >
            <div className="size-3 rounded-full border-2 transition-transform duration-150 hover:scale-125" style={{ background: theme.node.panel, borderColor: theme.node.muted }} />
        </div>
    );
}
