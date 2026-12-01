import { FileText, Image as ImageIcon, Music2, Plus, Puzzle, Video, X } from "lucide-react";
import { Popover } from "antd";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { getGroupResourceNodes, orderReferenceNodes } from "@/lib/canvas/canvas-resource-references";
import { getImagePreviewRevision, previewUrlFor, subscribeImagePreviews } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export function CanvasNodeReferenceBar({
    nodeId,
    nodes,
    connectedNodes,
    onDisconnect,
    onStartSelection,
    onReorder,
    onQuickMention,
    fontSize,
    imageNumbers,
    onlyNonImages = false,
    excludeText = false,
}: {
    nodeId: string;
    nodes: CanvasNodeData[];
    connectedNodes: CanvasNodeData[];
    onDisconnect?: (fromNodeId: string, toNodeId: string) => void;
    onStartSelection?: (nodeId: string) => void;
    onReorder?: (nodeIds: string[]) => void;
    onQuickMention?: (node: CanvasNodeData) => void;
    fontSize?: number;
    imageNumbers?: ReadonlyMap<string, number>;
    onlyNonImages?: boolean;
    excludeText?: boolean;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [dragged, setDragged] = useState<string | null>(null);
    const references = orderReferenceNodes(
        connectedNodes.flatMap((sourceNode) =>
            (sourceNode.type === CanvasNodeType.Group ? getGroupResourceNodes(sourceNode.id, nodes) : [sourceNode]).map((node) => ({
                id: node.id,
                node,
                sourceNodeId: sourceNode.id,
            })),
        ),
        nodes.find((node) => node.id === nodeId)?.metadata?.referenceNodeOrder,
    );
    const dropReference = (targetId: string) => {
        if (dragged && dragged !== targetId && onReorder) {
            const ids = [...new Set(references.map((reference) => reference.id))];
            const from = ids.indexOf(dragged),
                to = ids.indexOf(targetId);
            if (from >= 0 && to >= 0) {
                ids.splice(from, 1);
                ids.splice(to, 0, dragged);
                onReorder(ids);
            }
        }
        setDragged(null);
    };
    const isTextReference = (node: CanvasNodeData) =>
        node.type === CanvasNodeType.Text || getNodeDefinition(node.type)?.resource?.(node)?.kind === "text";
    const isImageReference = (node: CanvasNodeData) =>
        node.type === CanvasNodeType.Image || getNodeDefinition(node.type)?.resource?.(node)?.kind === "image";

    const filmstrip = imageNumbers !== undefined;
    const referenceById = filmstrip ? new Map(references.map((reference) => [reference.id, reference])) : null;
    const textEntries = filmstrip ? references.filter(({ node }) => isTextReference(node)) : [];
    const textNumbers = new Map(textEntries.map((entry, index) => [entry.id, index + 1]));
    const imageEntries = filmstrip
        ? Array.from(imageNumbers.keys()).flatMap((id) => referenceById?.get(id) ?? [])
        : [];
    const shown = filmstrip
        ? [...textEntries, ...imageEntries]
        : onlyNonImages
          ? references.filter(({ node }) => !isImageReference(node) && (!excludeText || !isTextReference(node)))
          : references;
    if ((filmstrip || onlyNonImages) && !shown.length) return null;
    return (
        <div className={filmstrip ? "min-w-0" : "mb-1.5"}>
            {!filmstrip && (
                <div className="mb-1 text-[11px] font-medium" style={{ color: theme.node.muted, fontSize, lineHeight: fontSize ? 1.5 : undefined }}>
                    {t("canvas.references.title")}
                </div>
            )}
            <div
                data-config-reference-filmstrip={filmstrip ? "" : undefined}
                data-node-scroll={filmstrip ? "" : undefined}
                data-canvas-no-zoom={filmstrip ? "" : undefined}
                className={filmstrip ? "thin-scrollbar flex min-w-0 items-center gap-2 overflow-x-auto overscroll-x-contain px-1 py-1" : "thin-scrollbar flex min-h-12 gap-1.5 overflow-x-auto pb-1"}
            >
                {shown.map(({ node, sourceNodeId }) => (
                    <div
                        key={sourceNodeId + ":" + node.id}
                        data-reference-node-id={node.id}
                        draggable={Boolean(onReorder)}
                        title={
                            textNumbers.has(node.id)
                                ? "已自动作为提示词运行（悬停预览，无需 @）"
                                : onQuickMention
                                  ? onReorder
                                      ? "单击快捷 @ 引用，拖动调整顺序"
                                      : "单击快捷 @ 引用"
                                  : onReorder
                                    ? "拖动调整参考顺序"
                                    : undefined
                        }
                        className="shrink-0"
                        style={{ cursor: textNumbers.has(node.id) ? (onReorder ? "grab" : "default") : onQuickMention ? "pointer" : onReorder ? "grab" : undefined, opacity: dragged === node.id ? 0.5 : 1 }}
                        onDragStart={(event) => {
                            event.stopPropagation();
                            if (!onReorder) {
                                event.preventDefault();
                                return;
                            }
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("application/x-blinkflow-reference", node.id);
                            setDragged(node.id);
                        }}
                        onDragOver={(event) => {
                            if (dragged && onReorder) {
                                event.preventDefault();
                                event.stopPropagation();
                                event.dataTransfer.dropEffect = "move";
                            }
                        }}
                        onDrop={(event) => {
                            if (dragged && onReorder) {
                                event.preventDefault();
                                event.stopPropagation();
                                dropReference(node.id);
                            }
                        }}
                        onDragEnd={(event) => {
                            event.stopPropagation();
                            setDragged(null);
                        }}
                    >
                        <ReferenceItem
                            node={node}
                            imageNumber={imageNumbers?.get(node.id)}
                            textNumber={textNumbers.get(node.id)}
                            onQuickMention={onQuickMention}
                            onRemove={() => onDisconnect?.(sourceNodeId, nodeId)}
                        />
                    </div>
                ))}
                {!filmstrip && onStartSelection && (
                    <button
                        type="button"
                        className="grid size-12 shrink-0 place-items-center rounded-lg border bg-transparent transition hover:opacity-70"
                        style={{ borderColor: theme.toolbar.border, color: theme.node.muted }}
                        title={t("canvas.references.select")}
                        onClick={() => onStartSelection?.(nodeId)}
                    >
                        <Plus className="size-4" />
                    </button>
                )}
            </div>
        </div>
    );
}

function ReferenceItem({
    node,
    onRemove,
    onQuickMention,
    imageNumber,
    textNumber,
}: {
    node: CanvasNodeData;
    imageNumber?: number;
    textNumber?: number;
    onQuickMention?: (node: CanvasNodeData) => void;
    onRemove: () => void;
}) {
    const { t } = useTranslation();
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const previewBg = colorTheme === "dark" ? "rgba(18, 21, 26, 0.97)" : "rgba(255, 255, 255, 0.98)";
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const [hoverRect, setHoverRect] = useState<DOMRect | null>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    useEffect(() => () => setHoverRect(null), []);
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    const content = node.metadata?.content || resource?.url;
    const textContent = (resource?.text || node.metadata?.content || node.metadata?.prompt || "").trim();
    const thumbnail = previewUrlFor(node.metadata?.storageKey) || content;
    const Icon =
        resource?.kind === "image" || node.type === CanvasNodeType.Image
            ? ImageIcon
            : resource?.kind === "video" || node.type === CanvasNodeType.Video
              ? Video
              : resource?.kind === "audio" || node.type === CanvasNodeType.Audio
                ? Music2
                : resource?.kind === "text" || node.type === CanvasNodeType.Text
                  ? FileText
                  : Puzzle;
    const preview = <ReferencePreview node={node} content={content} />;
    const artwork =
        (resource?.kind === "image" || node.type === CanvasNodeType.Image) && thumbnail ? (
            <img draggable={false} src={thumbnail} alt="" className="size-full object-cover" />
        ) : (resource?.kind === "video" || node.type === CanvasNodeType.Video) && content ? (
            <video src={content} className="size-full object-cover" muted />
        ) : (
            <Icon className="size-5 opacity-65" />
        );
    const remove = (
        <button
            type="button"
            className="absolute right-0 top-0 grid size-4 place-items-center rounded-full border opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }}
            aria-label={t("canvas.references.disconnect")}
            title={t("canvas.references.disconnect")}
            onMouseEnter={() => setHoverRect(null)}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                setHoverRect(null);
                onRemove();
            }}
        >
            <X className="size-3" />
        </button>
    );
    const frame = { background: theme.toolbar.activeBg, borderColor: theme.toolbar.border };
    if (textNumber !== undefined) {
        const previewWidth = 280;
        const previewLeft = hoverRect
            ? Math.min(Math.max(12 + previewWidth / 2, hoverRect.left + hoverRect.width / 2), window.innerWidth - 12 - previewWidth / 2)
            : 0;
        const showBelow = hoverRect ? hoverRect.top < 200 : false;
        const previewTop = hoverRect ? (showBelow ? hoverRect.bottom + 10 : hoverRect.top - 10) : 0;
        const displayPreviewText = textContent || node.title || t("canvas.references.empty");
        return (
            <div
                data-reference-text-tile
                className="group relative size-[52px] shrink-0 overflow-hidden rounded-xl border border-black/10 transition-colors hover:border-[#37d39b] motion-safe:transition motion-safe:hover:scale-105 dark:border-white/12 dark:hover:border-[#37d39b]"
                style={{ background: frame.background }}
                onMouseLeave={() => setHoverRect(null)}
            >
                <button
                    ref={triggerRef}
                    type="button"
                    aria-label={`预览文${textNumber} ${node.title || "文本"}`}
                    className="grid size-full place-items-center overflow-hidden rounded-[inherit]"
                    style={{ color: theme.node.text }}
                    onMouseEnter={() => {
                        const rect = triggerRef.current?.getBoundingClientRect();
                        if (rect) setHoverRect(rect);
                    }}
                    onDragStart={() => setHoverRect(null)}
                    onClick={(event) => {
                        event.stopPropagation();
                    }}
                >
                    <FileText className="size-5 opacity-80" />
                </button>
                <span className="pointer-events-none absolute left-0 top-0 rounded-br-lg bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#37d39b] backdrop-blur-sm">
                    文{textNumber}
                </span>
                {remove}
                {hoverRect && typeof document !== "undefined"
                    ? createPortal(
                          <div
                              data-reference-hover-preview
                              data-reference-text-preview
                              data-canvas-overlay
                              data-canvas-no-zoom
                              data-canvas-shortcuts-ignore
                              className="pointer-events-none fixed z-[1350] w-[280px]"
                              style={{
                                  left: previewLeft,
                                  top: previewTop,
                                  transform: showBelow ? "translate(-50%, 0)" : "translate(-50%, -100%)",
                              }}
                          >
                              <div
                                  className="bf-spring-pop rounded-2xl border p-3 shadow-2xl backdrop-blur-md"
                                  style={{
                                      background: previewBg,
                                      color: theme.node.text,
                                      borderColor: theme.node.stroke,
                                  }}
                              >
                                  <div
                                      className="h-[118px] overflow-hidden whitespace-pre-wrap break-words text-xs leading-[19.5px] opacity-90"
                                      style={{
                                          display: "-webkit-box",
                                          WebkitLineClamp: 6,
                                          WebkitBoxOrient: "vertical",
                                      }}
                                  >
                                      {displayPreviewText}
                                  </div>
                                  <div
                                      className="mt-2 flex items-center justify-between gap-2 border-t pt-2 text-[11px]"
                                      style={{ borderColor: theme.node.stroke }}
                                  >
                                      <span className="min-w-0 truncate opacity-65">
                                          {node.title || `文${textNumber}`}
                                          {textContent ? ` · 共 ${textContent.length} 字` : ""}
                                      </span>
                                      <span
                                          className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                                          style={{ background: theme.accent.soft, color: theme.accent.base }}
                                      >
                                          自动提示词
                                      </span>
                                  </div>
                              </div>
                          </div>,
                          document.body,
                      )
                    : null}
            </div>
        );
    }
    if (imageNumber !== undefined) {
        const previewWidth = 240;
        const previewLeft = hoverRect
            ? Math.min(Math.max(12 + previewWidth / 2, hoverRect.left + hoverRect.width / 2), window.innerWidth - 12 - previewWidth / 2)
            : 0;
        const showBelow = hoverRect ? hoverRect.top < 250 : false;
        const previewTop = hoverRect ? (showBelow ? hoverRect.bottom + 10 : hoverRect.top - 10) : 0;
        return (
            <div
                className="group relative size-[52px] shrink-0 overflow-hidden rounded-xl border border-black/10 transition-colors hover:border-[#37d39b] motion-safe:transition motion-safe:hover:scale-105 dark:border-white/12 dark:hover:border-[#37d39b]"
                style={{ background: frame.background }}
                onMouseLeave={() => setHoverRect(null)}
            >
                <button
                    ref={triggerRef}
                    type="button"
                    aria-label={onQuickMention ? `快捷引用图${imageNumber} ${node.title}` : `预览图${imageNumber} ${node.title}`}
                    className="grid size-full place-items-center overflow-hidden rounded-[inherit] active:scale-95"
                    onMouseEnter={() => {
                        const rect = triggerRef.current?.getBoundingClientRect();
                        if (rect) setHoverRect(rect);
                    }}
                    onDragStart={() => setHoverRect(null)}
                    onClick={(event) => {
                        event.stopPropagation();
                        onQuickMention?.(node);
                    }}
                >
                    {artwork}
                </button>
                <span className="pointer-events-none absolute left-0 top-0 rounded-br-lg bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#37d39b] backdrop-blur-sm">
                    图{imageNumber}
                </span>
                {remove}
                {hoverRect && content && typeof document !== "undefined"
                    ? createPortal(
                          <div
                              data-reference-hover-preview
                              data-canvas-overlay
                              data-canvas-no-zoom
                              data-canvas-shortcuts-ignore
                              className="pointer-events-none fixed z-[1350] w-[240px]"
                              style={{
                                  left: previewLeft,
                                  top: previewTop,
                                  transform: showBelow ? "translate(-50%, 0)" : "translate(-50%, -100%)",
                              }}
                          >
                              <div
                                  className="bf-spring-pop rounded-2xl border p-2 shadow-2xl backdrop-blur-md"
                                  style={{
                                      background: previewBg,
                                      color: theme.node.text,
                                      borderColor: theme.node.stroke,
                                  }}
                              >
                                  <div className="flex max-h-56 items-center justify-center overflow-hidden rounded-xl bg-black/15">
                                      <img src={content} alt={node.title} className="max-h-56 w-full object-contain" />
                                  </div>
                                  <div className="mt-1.5 flex items-center justify-between gap-2 px-0.5">
                                      <span className="min-w-0 truncate text-xs font-medium" style={{ color: theme.node.text }}>
                                          {node.title || `图${imageNumber}`}
                                      </span>
                                      {onQuickMention && (
                                          <span
                                              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                                              style={{ background: theme.accent.soft, color: theme.accent.base }}
                                          >
                                              点击 @
                                          </span>
                                      )}
                                  </div>
                              </div>
                          </div>,
                          document.body,
                      )
                    : null}
            </div>
        );
    }
    return (
        <Popover placement="topLeft" mouseEnterDelay={0.15} content={<div data-canvas-overlay data-canvas-no-zoom>{preview}</div>}>
            <div
                className="group relative grid size-12 shrink-0 place-items-center rounded-lg border transition-colors hover:border-[#37d39b]"
                style={{ ...frame, cursor: onQuickMention ? "pointer" : undefined }}
                onClick={(event) => {
                    if (!onQuickMention) return;
                    event.stopPropagation();
                    onQuickMention(node);
                }}
            >
                <span className="grid size-full place-items-center overflow-hidden rounded-[inherit]">{artwork}</span>
                {remove}
            </div>
        </Popover>
    );
}

function ReferencePreview({ node, content }: { node: CanvasNodeData; content?: string }) {
    const { t } = useTranslation();
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    if ((resource?.kind === "image" || node.type === CanvasNodeType.Image) && content) return <img src={content} alt={node.title} className="max-h-52 w-72 rounded-lg object-contain" />;
    if ((resource?.kind === "video" || node.type === CanvasNodeType.Video) && content) return <video src={content} className="max-h-52 w-72 rounded-lg" muted controls />;
    if ((resource?.kind === "audio" || node.type === CanvasNodeType.Audio) && content) return <audio src={content} className="w-72" controls />;
    return (
        <div
            className="h-[118px] w-[264px] overflow-hidden whitespace-pre-wrap break-words text-xs leading-[19.5px]"
            style={{ display: "-webkit-box", WebkitLineClamp: 6, WebkitBoxOrient: "vertical" }}
        >
            {resource?.text || node.metadata?.content || node.metadata?.prompt || node.title || t("canvas.references.empty")}
        </div>
    );
}
