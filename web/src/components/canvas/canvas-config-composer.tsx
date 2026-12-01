import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent, Ref } from "react";
import { App, Button, Image } from "antd";
import { FileText, Group, History, Image as ImageIcon, Images, Music2, Upload, Video, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { canvasThemes } from "@/lib/canvas-theme";
import { orderReferenceNodes } from "@/lib/canvas/canvas-resource-references";
import { useThemeStore } from "@/stores/use-theme-store";
import type { NodeGenerationInput } from "./canvas-node-generation";
import { stopWorkflowControlDrag } from "./workflow-node-interactions";
import { CanvasNodeReferenceBar } from "./canvas-node-reference-bar";
import { composerInputSurface, expandedComposerInputSurface } from "./canvas-generation-editor-modal";
import { isImeComposing } from "@/lib/keyboard-event";
import type { CanvasNodeData } from "@/types/canvas";
import type { GalleryImage } from "@/pages/gallery/gallery-data";
import { CanvasReferenceImagePicker } from "./canvas-reference-image-picker";
import { CanvasMentionSpringList } from "./canvas-mention-spring-list";

type CanvasConfigComposerProps = {
    nodeId: string;
    nodes: CanvasNodeData[];
    value: string;
    inputs: NodeGenerationInput[];
    connectedNodes?: CanvasNodeData[];
    imageNumbers?: ReadonlyMap<string, number>;
    onChange: (value: string) => void;
    onClose: () => void;
    embedded?: boolean;
    expanded?: boolean;
    compact?: boolean;
    fontSize?: number;
    onReorderReferences?: (nodeIds: string[]) => void;
    onDisconnectReference?: (fromNodeId: string, toNodeId: string) => void;
    onStartReferenceSelection?: (nodeId: string) => void;
    onAddImageReference?: (nodeId: string, item: GalleryImage) => Promise<NodeGenerationInput>;
    /** Ctrl/Cmd + Enter 直接运行节点；回车本身仍是换行。 */
    onRun?: () => void;
    placeholder?: string;
    ariaLabel?: string;
    composerRef?: Ref<ConfigComposerHandle>;
};

export type ConfigComposerHandle = {
    insertReferenceByNodeId: (targetNodeId: string) => void;
};

type Token =
    | { type: "text"; value: string }
    | { type: "reference"; nodeId: string };

type MentionState = {
    query: string;
};

export const CONFIG_REFERENCE_PATTERN = /@\[node:([^\]]+)\]/g;

export function CanvasConfigComposer({ nodeId, nodes, value, inputs: sourceInputs, connectedNodes = [], imageNumbers, embedded = false, expanded = false, compact = false, fontSize, onChange, onClose, onDisconnectReference, onStartReferenceSelection, onReorderReferences, onAddImageReference, onRun, placeholder, ariaLabel, composerRef }: CanvasConfigComposerProps) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const editorRef = useRef<HTMLDivElement>(null);
    const caretRef = useRef<Range | null>(null);
    const uploadRef = useRef<HTMLInputElement>(null);
    const composingRef = useRef(false);
    const [mention, setMention] = useState<MentionState | null>(null);
    const [activeIndex, setActiveIndex] = useState(0);
    const [imagePreview, setImagePreview] = useState<string | null>(null);
    const [pickerTab, setPickerTab] = useState<"all" | "history" | "gallery" | null>(null);
    const referenceOrder = nodes.find((node) => node.id === nodeId)?.metadata?.referenceNodeOrder;
    const inputs = useMemo(() => orderReferenceNodes(sourceInputs.map((input) => ({ ...input, id: input.nodeId })), referenceOrder), [sourceInputs, referenceOrder]);
    const tokens = useMemo(() => parseComposerTokens(value), [value]);
    const referenceById = useMemo(() => new Map(inputs.map((input) => [input.nodeId, input])), [inputs]);
    const getResourceLabel = useCallback((input: NodeGenerationInput) => {
        const imageNumber = input.type === "image" ? imageNumbers?.get(input.nodeId) : undefined;
        return imageNumber === undefined ? resourceLabel(input, inputs) : t("canvas.composer.resources.image", { index: imageNumber });
    }, [imageNumbers, inputs, t]);
    const hasUpstreamText = useMemo(
        () => inputs.some((input) => input.type === "text" || (input.type === "group" && input.children.some((child) => child.type === "text"))),
        [inputs],
    );
    const mentionableInputs = useMemo(
        () =>
            inputs.filter((input) => {
                if (input.type === "text") return false;
                if (input.type === "group") return input.children.some((child) => child.type !== "text");
                return true;
            }),
        [inputs],
    );
    const candidates = useMemo(() => {
        if (!mention) return [];
        const query = (mention.query || "").trim().toLowerCase();
        if (!query) return mentionableInputs;
        return mentionableInputs.filter((input) => `${getResourceLabel(input)} ${input.title} ${input.type === "group" ? "" : input.text || ""}`.toLowerCase().includes(query));
    }, [getResourceLabel, mention, mentionableInputs]);

    useEffect(() => {
        if (document.activeElement === editorRef.current) return;
        const editor = editorRef.current;
        if (!editor) return;
        editor.textContent = "";
        tokens.forEach((token) => {
            if (token.type === "text") {
                editor.append(document.createTextNode(token.value));
                return;
            }
            const input = referenceById.get(token.nodeId);
            if (input) editor.append(createReferenceChip(input, inputs, theme, setImagePreview, fontSize));
        });
    }, [fontSize, inputs, referenceById, theme, tokens]);

    const syncFromEditor = () => {
        const editor = editorRef.current;
        if (!editor) return;
        const next = serializeEditor(editor);
        onChange(next);
        rememberCaret();
        syncMention();
    };

    const rememberCaret = () => {
        const selection = window.getSelection();
        if (selection?.rangeCount && editorRef.current?.contains(selection.anchorNode)) caretRef.current = selection.getRangeAt(0).cloneRange();
    };

    const syncMention = () => {
        const text = textBeforeCaret();
        const match = /@([^\s@]*)$/.exec(text);
        if (!match) {
            closeMention();
            return;
        }
        setMention({ query: match[1] || "" });
        setActiveIndex(0);
    };

    const closeMention = () => {
        setMention(null);
        setActiveIndex(0);
    };

    const insertReference = (input: NodeGenerationInput) => {
        const editor = editorRef.current;
        if (!editor) return;
        editor.focus({ preventScroll: true });
        const selection = window.getSelection();
        if (caretRef.current && editor.contains(caretRef.current.startContainer)) {
            selection?.removeAllRanges();
            selection?.addRange(caretRef.current);
        } else if (!selection?.rangeCount || !editor.contains(selection.anchorNode)) placeCaretAtEnd(editor);
        removeActiveMention();
        const chip = createReferenceChip(input, referenceById.has(input.nodeId) ? inputs : [...inputs, input], theme, setImagePreview, fontSize);
        chip.classList.add("bf-mention-chip-pop");
        const space = document.createTextNode(" ");
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        if (range) {
            range.insertNode(space);
            range.insertNode(chip);
            range.setStartAfter(space);
            range.collapse(true);
            selection?.removeAllRanges();
            selection?.addRange(range);
        } else {
            editor.append(chip, space);
            placeCaretAtEnd(editor);
        }
        closeMention();
        rememberCaret();
        onChange(serializeEditor(editor));
    };

    useImperativeHandle(
        composerRef,
        () => ({
            insertReferenceByNodeId: (targetNodeId: string) => {
                const direct = referenceById.get(targetNodeId);
                if (direct) {
                    insertReference(direct);
                    return;
                }
                for (const item of inputs) {
                    if (item.type === "group") {
                        const child = item.children.find((entry) => entry.nodeId === targetNodeId);
                        if (child) {
                            insertReference(child);
                            return;
                        }
                    }
                }
            },
        }),
    );

    const openPicker = (tab: "all" | "history" | "gallery") => { rememberCaret(); closeMention(); setPickerTab(tab); };
    const addImage = async (item: GalleryImage) => {
        if (!onAddImageReference) return;
        const input = await onAddImageReference(nodeId, item);
        insertReference(input);
        setPickerTab(null);
    };

    const stopCanvasInteraction = (event: PointerEvent | MouseEvent) => event.stopPropagation();

    return (
        <div
            data-canvas-no-zoom
            className={embedded ? (compact ? "flex min-h-0 flex-col gap-1.5" : "flex h-full min-h-0 flex-col") : "rounded-xl border p-2 shadow-2xl backdrop-blur"}
            style={{ background: embedded ? "transparent" : theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text, fontSize }}
            onMouseDown={stopWorkflowControlDrag}
            onPointerDown={stopCanvasInteraction}
        >
            {!embedded && <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-baseline gap-2">
                    <div className="shrink-0 text-xs font-semibold">{t("canvas.composer.title")}</div>
                    <div className="truncate text-xs opacity-55">{t("canvas.composer.description")}</div>
                </div>
                <Button size="small" type="text" className="!h-7 !w-7 !min-w-7 !p-0" icon={<X className="size-3.5" />} onClick={onClose} />
            </div>}
            {!embedded && <CanvasNodeReferenceBar nodeId={nodeId} nodes={nodes} connectedNodes={connectedNodes} onDisconnect={onDisconnectReference} onStartSelection={onStartReferenceSelection} onReorder={onReorderReferences} onQuickMention={(refNode) => { const direct = referenceById.get(refNode.id); if (direct) insertReference(direct); }} fontSize={fontSize} />}
            <div data-config-composer className={embedded ? `relative z-10 overflow-hidden ${expanded ? expandedComposerInputSurface : composerInputSurface} ${compact ? "min-h-[160px] max-h-[240px] shrink-0" : "min-h-0 flex-1"}` : "relative rounded-lg"}>
                {!value.trim() ? <div className="pointer-events-none absolute left-3.5 top-2.5 z-10 text-base leading-[1.65]" style={{ color: theme.node.placeholder, fontSize, lineHeight: fontSize ? 1.65 : undefined }}>{placeholder || (hasUpstreamText ? "已自动采用上游文本作为提示词，可直接点「生成」，也可补充要求或按 @ 引用参考图" : t("canvas.composer.placeholder"))}</div> : null}
                <div
                    ref={editorRef}
                    role="textbox"
                    aria-label={ariaLabel || "生成配置提示词"}
                    aria-multiline="true"
                    contentEditable
                    suppressContentEditableWarning
                    className={embedded ? `thin-scrollbar relative z-10 w-full overflow-y-auto overflow-x-hidden overscroll-contain whitespace-pre-wrap break-words px-3.5 py-2.5 outline-none ${expanded ? "h-full min-h-0 text-lg leading-7" : compact ? "min-h-[160px] max-h-[238px] text-base leading-[1.65]" : "min-h-[160px] max-h-[240px] text-base leading-[1.65]"}` : "thin-scrollbar min-h-36 max-h-60 w-full overflow-y-auto overscroll-contain whitespace-pre-wrap break-words px-3 py-2 text-base leading-[1.65] outline-none"}
                    style={{ color: theme.node.text, fontSize, lineHeight: fontSize ? 1.65 : undefined }}
                    onInput={() => {
                        if (!composingRef.current) syncFromEditor();
                    }}
                    onCompositionStart={() => {
                        composingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                        composingRef.current = false;
                        syncFromEditor();
                    }}
                    onKeyUp={rememberCaret}
                    onPointerUp={rememberCaret}
                    onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
                        event.stopPropagation();
                        if (composingRef.current || isImeComposing(event)) return;
                        if (event.key === "Escape" && expanded) {
                            event.preventDefault();
                            if (mention) closeMention(); else onClose();
                            return;
                        }
                        // 回车保留换行；Ctrl/Cmd + Enter 直接运行当前节点。
                        if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && onRun && !composingRef.current) {
                            event.preventDefault();
                            syncFromEditor();
                            onRun();
                            return;
                        }
                        if (mention && candidates.length) {
                            if (event.key === "ArrowDown") {
                                event.preventDefault();
                                setActiveIndex((index) => (index + 1) % candidates.length);
                                return;
                            }
                            if (event.key === "ArrowUp") {
                                event.preventDefault();
                                setActiveIndex((index) => (index - 1 + candidates.length) % candidates.length);
                                return;
                            }
                            if (event.key === "Enter" || event.key === "Tab") {
                                event.preventDefault();
                                insertReference(candidates[Math.min(activeIndex, candidates.length - 1)]);
                                return;
                            }
                            if (event.key === "Escape") {
                                event.preventDefault();
                                closeMention();
                                return;
                            }
                        }
                        if ((event.key === "Backspace" || event.key === "Delete") && deleteAdjacentReference(event.key)) {
                            event.preventDefault();
                            requestAnimationFrame(syncFromEditor);
                            return;
                        }
                        requestAnimationFrame(syncMention);
                    }}
                    onBlur={() => { rememberCaret(); window.setTimeout(closeMention, 120); }}
                />
                {mention ? <MentionMenu anchor={editorRef.current} inputs={candidates} getResourceLabel={getResourceLabel} activeIndex={Math.min(activeIndex, candidates.length - 1)} theme={theme} onSelect={insertReference} onActiveIndex={setActiveIndex} onUpload={onAddImageReference ? () => { rememberCaret(); closeMention(); uploadRef.current?.click(); } : undefined} onOpenPicker={onAddImageReference ? openPicker : undefined} /> : null}
            </div>
            <input ref={uploadRef} type="file" accept="image/*" className="hidden" onChange={async (event) => {
                const file = event.target.files?.[0]; event.target.value = "";
                if (!file) return;
                try {
                    const { uploadImage } = await import("@/services/image-storage");
                    const image = await uploadImage(file);
                    await addImage({ id: image.storageKey || image.url, title: file.name, url: image.url, storageKey: image.storageKey, width: image.width, height: image.height, date: Date.now(), prompt: "", model: "", quality: "", sources: [{ label: "上传图片" }] });
                } catch (error) { message.error(error instanceof Error ? error.message : "添加引用失败"); }
            }} />
            {pickerTab && <CanvasReferenceImagePicker initialTab={pickerTab} onSelect={addImage} onClose={() => setPickerTab(null)} />}
            {imagePreview ? <Image src={imagePreview} alt={t("canvas.composer.imagePreview")} style={{ display: "none" }} preview={{ visible: true, src: imagePreview, onVisibleChange: (visible) => !visible && setImagePreview(null) }} /> : null}
        </div>
    );

}

const mentionKinds = { image: "图片", text: "文本", video: "视频", audio: "音频", group: "组" };

function MentionMenu({ anchor, inputs, getResourceLabel, activeIndex, theme, onSelect, onActiveIndex, onUpload, onOpenPicker }: { anchor: HTMLElement | null; inputs: NodeGenerationInput[]; getResourceLabel: (input: NodeGenerationInput) => string; activeIndex: number; theme: (typeof canvasThemes)[keyof typeof canvasThemes]; onSelect: (input: NodeGenerationInput) => void; onActiveIndex: (index: number) => void; onUpload?: () => void; onOpenPicker?: (tab: "all" | "history" | "gallery") => void }) {
    const selectedRef = useRef(false);
    const [position, setPosition] = useState<CSSProperties>({ visibility: "hidden" });
    useLayoutEffect(() => {
        if (!anchor) return;
        const measure = () => {
            const editorRect = anchor.getBoundingClientRect(), selection = window.getSelection();
            const caretRect = selection?.rangeCount && anchor.contains(selection.anchorNode) ? selection.getRangeAt(0).getBoundingClientRect() : null;
            const rect = caretRect?.height ? caretRect : editorRect;
            const height = Math.min(340, window.innerHeight - 16), below = rect.bottom + 6;
            setPosition({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 324)), top: below + height <= window.innerHeight ? below : Math.max(8, rect.top - height - 6), width: Math.min(316, window.innerWidth - 16), maxHeight: height });
        };
        measure();
        window.addEventListener("resize", measure);
        window.addEventListener("scroll", measure, true);
        return () => { window.removeEventListener("resize", measure); window.removeEventListener("scroll", measure, true); };
    }, [anchor]);
    const activeItemRef = useRef<HTMLButtonElement | null>(null);

    useEffect(() => {
        activeItemRef.current?.scrollIntoView({ block: "nearest" });
    }, [activeIndex, inputs]);

    const selectInput = (input: NodeGenerationInput) => {
        if (selectedRef.current) return;
        selectedRef.current = true;
        onSelect(input);
    };

    return (
        createPortal(<div data-config-mention-menu data-canvas-overlay data-canvas-no-zoom data-canvas-shortcuts-ignore className="fixed z-[1300] flex origin-top-left flex-col overflow-hidden rounded-xl border p-1.5 shadow-2xl bf-spring-pop" style={{ ...position, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text, fontSize: 15, lineHeight: "22px" }} onPointerDown={(event) => { event.stopPropagation(); if (!(event.target instanceof HTMLElement && event.target.closest("[data-mention-scroll]"))) event.preventDefault(); }} onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
            {onUpload && <button type="button" className="flex w-full shrink-0 items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm font-medium hover:opacity-70" onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); onUpload(); }} onClick={(event) => { if (event.detail === 0) onUpload(); }}><Upload size={15} />上传图片</button>}
            <CanvasMentionSpringList
                activeIndex={activeIndex}
                itemCount={inputs.length}
                highlightBackground={theme.accent.soft}
                highlightBorder={theme.node.activeStroke + "40"}
                maxHeight={240}
                ariaLabel="引用上游内容"
            >
            {inputs.map((input, index) => (
                <button
                    key={input.nodeId}
                    ref={index === activeIndex ? activeItemRef : undefined}
                    data-mention-option
                    type="button"
                    role="option"
                    aria-selected={index === activeIndex}
                    className="flex w-full min-w-0 items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left motion-safe:transition-colors motion-safe:duration-100"
                    style={{ background: "transparent", color: theme.node.text, fontSize: 15, lineHeight: "20px" }}
                    onMouseEnter={() => onActiveIndex(index)}
                    onPointerMove={() => { if (index !== activeIndex) onActiveIndex(index); }}
                    onPointerDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        selectInput(input);
                    }}
                    onClick={() => selectInput(input)}
                >
                    <ResourcePreview input={input} />
                    <span className="min-w-0 flex-1 overflow-hidden">
                        <span className="block truncate text-[15px] font-semibold leading-[1.35]">{getResourceLabel(input)}</span>
                        <span className="block truncate text-[13px] leading-[1.35] opacity-65">{input.type === "group" ? i18n.t("canvas.node.nodeCount", { count: input.children.length }) : input.text || input.title}</span>
                    </span>
                    <span className="shrink-0 rounded px-1.5 py-0.5 text-[11px]" style={{ color: theme.node.muted, background: theme.glass.inset }}>{mentionKinds[input.type]}</span>
                </button>
            ))}
            {!inputs.length && <p className="px-2 py-4 text-center text-sm opacity-60">没有匹配的上游内容</p>}
            </CanvasMentionSpringList>
            {onOpenPicker && <div className="mt-1 flex shrink-0 border-t pt-1" style={{ borderColor: theme.toolbar.border }}>{[{ tab: "history" as const, label: "生成历史", Icon: History }, { tab: "gallery" as const, label: "图片库", Icon: Images }].map(({ tab, label, Icon }) => <button key={tab} type="button" className="flex min-w-0 flex-1 items-center justify-center gap-2 rounded-lg py-2 text-sm font-medium hover:opacity-70" onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); onOpenPicker(tab); }} onClick={(event) => { if (event.detail === 0) onOpenPicker(tab); }}><Icon size={15} />{label}</button>)}</div>}
        </div>, document.body)
    );
}

function ResourcePreview({ input }: { input: NodeGenerationInput }) {
    if (input.type === "group") return <span className="grid size-9 shrink-0 place-items-center"><Group className="size-5" /></span>;
    if (input.type === "image" && input.image) return <img src={input.image.dataUrl} alt="" className="size-9 shrink-0 rounded-md object-cover" />;
    if (input.type === "video" && input.video) return <video src={input.video.url} className="size-9 shrink-0 rounded-md bg-black object-cover" muted preload="metadata" />;
    const Icon = input.type === "audio" ? Music2 : input.type === "video" ? Video : input.type === "image" ? ImageIcon : FileText;
    return (
        <span className="grid size-9 shrink-0 place-items-center rounded-md">
            <Icon className="size-5" />
        </span>
    );
}

function truncateChipTitle(value: string, maxChars = 5) {
    const clean = value.trim();
    if (!clean) return "";
    const chars = Array.from(clean);
    return chars.length > maxChars ? `${chars.slice(0, maxChars).join("")}...` : clean;
}

function createReferenceChip(input: NodeGenerationInput, inputs: NodeGenerationInput[], theme: (typeof canvasThemes)[keyof typeof canvasThemes], onImagePreview: (url: string) => void, fontSize?: number) {
    const wrapper = document.createElement("span");
    wrapper.contentEditable = "false";
    wrapper.dataset.referenceNodeId = input.nodeId;
    if (input.type === "image" && input.image) {
        wrapper.className = "mx-0.5 inline-flex h-[1.42em] items-center gap-1.5 whitespace-nowrap rounded-md border px-2 align-middle leading-none";
        Object.assign(wrapper.style, { background: theme.accent.soft, borderColor: `${theme.node.activeStroke}55`, color: theme.node.text }, fontSize ? { fontSize: `${fontSize}px` } : {});
        wrapper.title = input.title;
        const image = document.createElement("img");
        image.src = input.image.dataUrl;
        image.alt = input.title;
        image.draggable = false;
        image.className = "size-[1.05em] shrink-0 rounded-[3px] object-cover";
        const label = document.createElement("span");
        label.className = "font-medium leading-none";
        label.textContent = truncateChipTitle(input.title || "图片", 5);
        wrapper.appendChild(image);
        wrapper.appendChild(label);
        wrapper.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            onImagePreview(input.image?.dataUrl || "");
        });
    } else {
        wrapper.className = "mx-0.5 inline-flex h-[1.42em] max-w-48 items-center justify-center overflow-hidden rounded-md border px-2 leading-none align-middle";
        Object.assign(wrapper.style, { background: theme.accent.soft, borderColor: `${theme.node.activeStroke}55`, color: theme.node.text }, fontSize ? { fontSize: `${fontSize}px` } : {});
        wrapper.title = input.type === "group" ? input.title : input.text || input.title;
        const text = document.createElement("span");
        text.className = "block truncate font-medium leading-none";
        const rawTitle = input.type === "text" ? input.title || input.text || "文本" : input.title;
        text.textContent = truncateChipTitle(rawTitle, 5);
        wrapper.appendChild(text);
    }
    return wrapper;
}

function serializeEditor(editor: HTMLElement) {
    return serializeNodes(editor.childNodes).replace(/\uFEFF/g, "");
}

function serializeNodes(nodes: NodeListOf<ChildNode>) {
    let result = "";
    nodes.forEach((node) => {
        if (node.nodeType === Node.TEXT_NODE) result += node.textContent || "";
        if (!(node instanceof HTMLElement)) return;
        const nodeId = node.dataset.referenceNodeId;
        if (nodeId) result += `@[node:${nodeId}]`;
        else if (node.tagName === "BR") result += "\n";
        else {
            const block = node.tagName === "DIV" || node.tagName === "P";
            if (block && node.previousSibling) result += "\n";
            const content = serializeNodes(node.childNodes);
            result += block && content === "\n" ? "" : content;
            if (block && node.nextSibling && !(node.nextSibling instanceof HTMLElement && ["DIV", "P"].includes(node.nextSibling.tagName))) result += "\n";
        }
    });
    return result;
}

function removeActiveMention() {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    const text = textBeforeCaret();
    const match = /@([^\s@]*)$/.exec(text);
    if (!match) return;
    range.setStart(range.startContainer, Math.max(0, range.startOffset - (match[1] || "").length - 1));
    range.deleteContents();
}

function deleteAdjacentReference(key: string) {
    const selection = window.getSelection();
    if (!selection?.rangeCount || !selection.isCollapsed) return false;
    const range = selection.getRangeAt(0);
    const target = adjacentReferenceNode(range, key);
    if (!target) return false;
    const nextCaretNode = document.createTextNode("");
    target.replaceWith(nextCaretNode);
    range.setStart(nextCaretNode, 0);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
}

function adjacentReferenceNode(range: Range, key: string) {
    const container = range.startContainer;
    const offset = range.startOffset;
    const previous = key === "Backspace";
    if (container.nodeType === Node.TEXT_NODE) {
        const text = container.textContent || "";
        if ((previous && offset > 0) || (!previous && offset < text.length)) return null;
        return findReferenceSibling(container, previous);
    }
    const children = Array.from(container.childNodes);
    return findReferenceSibling(children[previous ? offset - 1 : offset] || container, previous, true);
}

function findReferenceSibling(node: Node, previous: boolean, includeSelf = false): HTMLElement | null {
    let current: Node | null = includeSelf ? node : previous ? node.previousSibling : node.nextSibling;
    while (current && current.nodeType === Node.TEXT_NODE && !(current.textContent || "").trim()) current = previous ? current.previousSibling : current.nextSibling;
    return current instanceof HTMLElement && current.dataset.referenceNodeId ? current : null;
}

function textBeforeCaret() {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return "";
    const range = selection.getRangeAt(0).cloneRange();
    const editor = closestEditor(range.startContainer);
    if (!editor) return "";
    range.setStart(editor, 0);
    return range.toString();
}

function closestEditor(node: Node) {
    const element = node instanceof Element ? node : node.parentElement;
    return element?.closest("[contenteditable='true']") || null;
}

function placeCaretAtEnd(element: HTMLElement) {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
}

function parseComposerTokens(value: string): Token[] {
    const tokens: Token[] = [];
    let lastIndex = 0;
    for (const match of value.matchAll(CONFIG_REFERENCE_PATTERN)) {
        if (match.index === undefined) continue;
        if (match.index > lastIndex) tokens.push({ type: "text", value: value.slice(lastIndex, match.index) });
        tokens.push({ type: "reference", nodeId: match[1] });
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < value.length) tokens.push({ type: "text", value: value.slice(lastIndex) });
    return tokens;
}

function resourceLabel(input: NodeGenerationInput, inputs: NodeGenerationInput[]) {
    const sameTypeInputs = inputs.filter((item) => item.type === input.type);
    const index = Math.max(0, sameTypeInputs.findIndex((item) => item.nodeId === input.nodeId));
    return i18n.t(`canvas.composer.resources.${input.type}`, { index: index + 1 });
}

function chipStyle(theme: (typeof canvasThemes)[keyof typeof canvasThemes]): CSSProperties {
    return { background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text };
}
