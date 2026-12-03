import { imageQualityForModel, imageQualityOptions } from "@/lib/image-quality";
import { useMemo, useRef, useState } from "react";
import { Minimize2, Play, Square } from "lucide-react";
import { ConfigProvider } from "antd";
import { ModelPicker } from "@/components/model-picker";
import { getWebModelMeta, isWebChannelModel } from "@/services/web-channels/catalog";
import { WebChannelUnifiedImageControls, buildWebImageMetadataPatch, defaultWebNodeMetadataPatch } from "./web-channel-param-controls";
import { resolveModelForCapability, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { canvasGlass, canvasThemes } from "@/lib/canvas-theme";
import { orderReferenceNodes } from "@/lib/canvas/canvas-resource-references";
import { useCanvasImageSettingsStore } from "@/stores/canvas/use-canvas-image-settings-store";
import { computeMediaSize, inferMediaRatio, inferMediaScale, mediaRatioOptions, mediaScaleOptions } from "@/lib/media-size";
import { useThemeStore } from "@/stores/use-theme-store";
import { stopWorkflowControlDrag } from "./workflow-node-interactions";
import { AspectRatioPicker } from "./canvas-aspect-ratio-picker";
import {
    CanvasParameterMenu,
    buildQualityGridItems,
    buildScaleGridItems,
} from "./canvas-option-grid-picker";
import { CanvasUnifiedParamsPopover, UnifiedCountRow, UnifiedSegmentedRow } from "./canvas-unified-params-popover";
import { CanvasConfigComposer, type ConfigComposerHandle } from "./canvas-config-composer";
import { CanvasNodeReferenceBar } from "./canvas-node-reference-bar";
import { CanvasGenerationEditorModal, GenerationReferenceHeader } from "./canvas-generation-editor-modal";
import { CanvasReferenceImagePicker } from "./canvas-reference-image-picker";
import { VideoPresetPromptsModal } from "./canvas-video-modals";
import { flattenGenerationInputs, type NodeGenerationInput } from "./canvas-node-generation";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import type { GalleryImage } from "@/pages/gallery/gallery-data";

type Props = {
    node: CanvasNodeData;
    nodes: CanvasNodeData[];
    inputs: NodeGenerationInput[];
    connectedNodes: CanvasNodeData[];
    isRunning: boolean;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onGenerate: (nodeId: string, fromExpanded?: boolean) => void;
    onStop: (nodeId: string) => void;
    onDisconnectReference: (fromNodeId: string, toNodeId: string) => void;
    onStartReferenceSelection: (nodeId: string) => void;
    onAddImageReference: (nodeId: string, image: GalleryImage) => Promise<NodeGenerationInput>;
};

// Panel geometry matches the canvas-world overlay in canvas-node.tsx: a wide,
// elongated box whose prompt area keeps a generous reserved height.
export const CONFIG_PANEL_PROMPT_MIN_HEIGHT = 150;

export function CanvasConfigNodePanel({ node, nodes, inputs, connectedNodes, isRunning, onConfigChange, onGenerate, onStop, onDisconnectReference, onStartReferenceSelection, onAddImageReference }: Props) {
    const global = useEffectiveConfig(), theme = canvasThemes[useThemeStore((state) => state.theme)];
    const providerTheme = useMemo(() => ({ token: { colorPrimary: theme.accent.base, colorPrimaryBg: theme.accent.soft, colorInfo: theme.accent.base } }), [theme]);
    const [expanded, setExpanded] = useState(false), [compressionOpen, setCompressionOpen] = useState(false);
    const [collapsed, setCollapsed] = useState(false), [exploring, setExploring] = useState(false), [presetModalOpen, setPresetModalOpen] = useState(false);
    const meta = node.metadata || {}, value = meta.composerContent ?? meta.prompt ?? "";
    const referenceOrder = meta.referenceNodeOrder;
    const imageNumbers = useMemo(() => {
        const images = flattenGenerationInputs(inputs).filter(({ type }) => type === "image");
        return new Map(orderReferenceNodes(images.map(({ nodeId }) => ({ id: nodeId })), referenceOrder).map(({ id }, index) => [id, index + 1]));
    }, [inputs, referenceOrder]);
    const config = { ...global, model: resolveModelForCapability(global, meta.model, "image"), size: meta.size || global.size, quality: meta.quality || global.quality, count: String(meta.count || global.canvasImageCount || global.count) };
    const isWebModel = isWebChannelModel(config.model);
    const webModelMeta = isWebModel ? getWebModelMeta(config.model) : undefined;
    const qualityOptions = imageQualityOptions(config.model), quality = imageQualityForModel(config.model, config.quality);
    const compressionEnabled = meta.imageCompressionEnabled === true, compressionResolution = meta.imageCompressionResolution ?? "2k", compressionMaxMb = meta.imageCompressionMaxMb ?? 1;
    const ratio = meta.imageAspectRatio || inferMediaRatio(config.size), resolution = meta.imageResolution || inferMediaScale(config.size);
    const patch = (next: Partial<CanvasNodeMetadata>) => {
        // 配置栏里的选择立即进入记忆，之后新建的图片 / 生成节点直接沿用。
        useCanvasImageSettingsStore.getState().remember(next);
        onConfigChange(node.id, next);
    };
    const insertPresetPrompt = (text: string) => {
        const clean = text.trim();
        if (!clean) return;
        const base = value.trim();
        if (base.includes(clean)) return;
        patch({ composerContent: base ? `${base}，${clean}` : clean });
    };
    const inputStyle = { background: theme.node.panel, color: theme.node.text, border: `1px solid ${theme.node.stroke}`, borderRadius: 10 };
    const reorderReferences = isRunning ? undefined : (referenceNodeOrder: string[]) => patch({ referenceNodeOrder });
    const close = () => setExpanded(false);
    const submit = (large: boolean) => {
        if (isRunning || (!value.trim() && !inputs.length)) return;
        if (large) close();
        onGenerate(node.id, large);
    };
    const normalComposerRef = useRef<ConfigComposerHandle>(null);
    const expandedComposerRef = useRef<ConfigComposerHandle>(null);
    const selectReferences = () => { close(); onStartReferenceSelection(node.id); };
    const editor = (large: boolean) => <CanvasConfigComposer composerRef={large ? expandedComposerRef : normalComposerRef} nodeId={node.id} nodes={nodes} inputs={inputs} connectedNodes={connectedNodes} imageNumbers={imageNumbers} value={value} embedded compact={!large} expanded={large} fontSize={large ? 18 : 16} onChange={(composerContent) => patch({ composerContent })} onRun={isRunning || (!value.trim() && !inputs.length) ? undefined : () => submit(large)} onClose={close} onDisconnectReference={onDisconnectReference} onAddImageReference={onAddImageReference} onStartReferenceSelection={(nodeId) => { setExpanded(false); onStartReferenceSelection(nodeId); }} onReorderReferences={reorderReferences} />;
    const badge = { background: theme.accent.soft, color: theme.toolbar.activeText };
    const renderPanel = (large: boolean) => <div data-config-island className={`flex w-full min-w-0 flex-col gap-2 rounded-[20px] border p-2.5 text-sm ${large ? "h-[min(72dvh,760px)]" : ""}`}
        data-expanded={large || undefined} inert={!large && expanded} style={{ ...(large ? { borderColor: theme.glass.border } : { ...canvasGlass(theme), backgroundImage: "none" }), color: theme.node.text }}>
        <GenerationReferenceHeader theme={theme} count={imageNumbers.size} expanded={large} collapsed={collapsed} onSelect={selectReferences} onAddImage={(image) => onAddImageReference(node.id, image)} onOpenPresets={() => setPresetModalOpen(true)} onExpand={() => setExpanded(true)} onCollapse={() => setCollapsed((previous) => !previous)} onClose={close} />
        {(large || !collapsed) && <>
        {connectedNodes.length > 0 ? <CanvasNodeReferenceBar imageNumbers={imageNumbers} nodeId={node.id} nodes={nodes} connectedNodes={connectedNodes} onDisconnect={onDisconnectReference} onReorder={reorderReferences} onQuickMention={(refNode) => (large ? expandedComposerRef : normalComposerRef).current?.insertReferenceByNodeId(refNode.id)} /> : null}
        <div data-canvas-no-zoom className={large ? "min-h-0 min-w-0 flex-1" : "min-w-0"} onMouseDown={stopWorkflowControlDrag}>{editor(large)}</div>
        <div data-canvas-no-zoom className="relative z-20 shrink-0 border-t pt-2" style={{ borderColor: theme.node.stroke }} onMouseDown={stopWorkflowControlDrag}>
            <div data-config-dock className="flex min-w-0 flex-wrap items-center gap-1.5">
                <button type="button" className="shrink-0 rounded-lg px-2 py-1 text-xs font-semibold hover:opacity-75" style={badge} onClick={() => setExploring(true)}>探索</button>
                <div className="min-w-0 flex-1"><ModelPicker className="!h-8 !gap-1 !rounded-xl !px-2 !text-xs" config={config} value={config.model} onChange={(model) => patch(isWebChannelModel(model) ? defaultWebNodeMetadataPatch(model, config.quality) : { model, quality: imageQualityForModel(model, config.quality) })} capability="image" groupByChannel="list" menuZoom={large ? 1 : undefined} onMissingConfig={() => { if (large) close(); useConfigStore.getState().openConfigDialog(true); }} fullWidth /></div>
                <div className="flex shrink-0 flex-wrap items-center gap-1">
                    {webModelMeta ? (
                        <WebChannelUnifiedImageControls
                            meta={webModelMeta}
                            ratio={meta.imageAspectRatio || (meta.size && meta.size !== "2048x2048" ? ratio : undefined)}
                            resolution={meta.imageResolution}
                            imageFormat={meta.imageFormat}
                            quality={meta.quality ?? config.quality}
                            background={meta.background ?? config.background}
                            count={meta.count}
                            forceNewWebSession={meta.forceNewWebSession}
                            disabled={isRunning}
                            fixedZoom={large ? 1 : undefined}
                            onChange={(next) => patch(buildWebImageMetadataPatch(next, meta.imageAspectRatio || ratio, meta.imageResolution ?? resolution))}
                        />
                    ) : (
                        <UnifiedImageParams
                            ratio={ratio}
                            resolution={resolution}
                            quality={quality}
                            qualityOptions={qualityOptions}
                            count={Number(config.count)}
                            disabled={isRunning}
                            fixedZoom={large ? 1 : undefined}
                            onChange={(next) => patch(next)}
                        />
                    )}
                </div>
                <button type="button" aria-label="图片压缩设置" title="图片压缩设置" aria-expanded={compressionOpen} className="relative grid size-8 shrink-0 place-items-center rounded-xl hover:opacity-70" style={compressionOpen ? badge : { color: theme.node.muted }} onClick={() => setCompressionOpen((open) => !open)}><Minimize2 size={15} />{compressionEnabled && <span className="absolute right-1 top-1 size-1.5 rounded-full" style={{ background: theme.accent.base }} />}</button>
                <button type="button" aria-label={isRunning ? "停止生成" : "生成图片"} title={isRunning ? "停止生成" : "生成图片（Ctrl+Enter）"} disabled={!isRunning && !value.trim() && !inputs.length} onClick={() => isRunning ? onStop(node.id) : submit(large)} className="bf-mag-btn flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 text-xs font-semibold shadow-sm disabled:opacity-40" style={{ background: `linear-gradient(135deg, ${theme.accent.base}, #12896a)`, color: "white" }}>
                    {isRunning ? <><span aria-hidden="true" className="inline-flex gap-0.5"><i className="bf-goo-dot" /><i className="bf-goo-dot" /><i className="bf-goo-dot" /></span>生成中<Square size={9} /></> : <><Play size={13} />生成</>}
                </button>
            </div>
            <div data-image-compression className="bf-morph-drawer" data-open={compressionOpen} inert={!compressionOpen}>
                <div><div className="mt-2 flex flex-wrap items-center gap-2 border-t pt-2 text-xs" style={{ borderColor: theme.node.stroke }}>
                    <button type="button" role="switch" aria-label="图片压缩" aria-checked={compressionEnabled} disabled={isRunning} className="rounded-lg px-2 py-1 disabled:opacity-50" style={compressionEnabled ? badge : inputStyle} onClick={() => patch({ imageCompressionEnabled: !compressionEnabled })}>图片压缩 · {compressionEnabled ? "已启用" : "未启用"}</button>
                    <label className="flex items-center gap-1">最长边<select aria-label="压缩最长边" disabled={!compressionEnabled || isRunning} value={compressionResolution} className="rounded-lg px-2 py-1 disabled:opacity-50" style={inputStyle} onChange={(event) => patch({ imageCompressionResolution: event.target.value as "1k" | "2k" | "4k" })}>{["1k", "2k", "4k"].map((item) => <option key={item} value={item}>{item.toUpperCase()}</option>)}</select></label>
                    <label className="flex items-center gap-1">单图上限<input aria-label="压缩单图上限 MB" type="number" step="any" disabled={!compressionEnabled || isRunning} value={compressionMaxMb} className="w-14 rounded-lg px-2 py-1 disabled:opacity-50" style={inputStyle} onChange={(event) => patch({ imageCompressionMaxMb: event.target.value === "" ? 0 : Number(event.target.value) })} />MB</label>
                    <span className="ml-auto opacity-60">仅压缩参考图，保留原图</span>
                </div></div>
            </div>
        </div>
        </>}
    </div>;
    return <ConfigProvider theme={providerTheme}>
        {renderPanel(false)}
        <CanvasGenerationEditorModal open={expanded} onClose={close}>{renderPanel(true)}</CanvasGenerationEditorModal>
        {exploring && <CanvasReferenceImagePicker initialTab="all" onClose={() => setExploring(false)} onSelect={async (image) => { await onAddImageReference(node.id, image); setExploring(false); }} />}
        <VideoPresetPromptsModal open={presetModalOpen} onClose={() => setPresetModalOpen(false)} onInsertPrompt={insertPresetPrompt} />
    </ConfigProvider>;
}

export const ParameterMenu = CanvasParameterMenu;

function UnifiedImageParams({
    ratio,
    resolution,
    quality,
    qualityOptions,
    count,
    disabled,
    fixedZoom,
    onChange,
}: {
    ratio: string;
    resolution: string;
    quality: string;
    qualityOptions: string[];
    count: number;
    disabled: boolean;
    fixedZoom?: number;
    onChange: (patch: Partial<CanvasNodeMetadata>) => void;
}) {
    const [openVersion, setOpenVersion] = useState(0);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const currentRes = mediaScaleOptions.includes(resolution as (typeof mediaScaleOptions)[number]) ? resolution : mediaScaleOptions[0];
    const qualityList = qualityOptions.length ? qualityOptions : [];
    const currentQuality = qualityList.includes(quality) ? quality : qualityList[0] || "auto";
    const clampedCount = Math.max(1, Math.min(15, Math.floor(Number(count) || 1)));
    const summaryParts = [
        ratio === "auto" ? "自动" : ratio,
        currentRes === "auto" ? "自动" : currentRes.toUpperCase(),
        qualityList.length ? (currentQuality === "auto" ? "自动" : currentQuality) : null,
        `${clampedCount} 张`,
    ].filter(Boolean);

    return (
        <CanvasUnifiedParamsPopover
            ariaLabel="生成参数"
            summary={summaryParts.join(" · ")}
            disabled={disabled}
            accent={clampedCount > 1}
            fixedZoom={fixedZoom}
            menuWidth={364}
            onOpenChange={(open) => {
                if (open) setOpenVersion((v) => v + 1);
            }}
        >
            {() => (
                <>
                    <AspectRatioPicker
                        theme={theme}
                        options={mediaRatioOptions}
                        value={ratio}
                        onChange={(nextRatio) => onChange({ imageAspectRatio: nextRatio, imageResolution: resolution, size: computeMediaSize(resolution, nextRatio) })}
                        title="宽高比"
                        allowCustom
                        customLabel="自定义比例"
                        customInputAriaLabel="自定义生成比例"
                        resetCustomSignal={openVersion}
                    />
                    <UnifiedSegmentedRow
                        theme={theme}
                        title="清晰度"
                        options={buildScaleGridItems(mediaScaleOptions)}
                        value={currentRes}
                        disabled={disabled}
                        onChange={(nextRes) => onChange({ imageResolution: nextRes, imageAspectRatio: ratio, size: computeMediaSize(nextRes, ratio) })}
                    />
                    {qualityList.length > 0 && (
                        <UnifiedSegmentedRow
                            theme={theme}
                            title="生成质量"
                            options={buildQualityGridItems(qualityList)}
                            value={currentQuality}
                            disabled={disabled}
                            onChange={(nextQuality) => onChange({ quality: nextQuality })}
                        />
                    )}
                    <UnifiedCountRow
                        theme={theme}
                        title="输出数量"
                        unit="张"
                        value={clampedCount}
                        max={15}
                        disabled={disabled}
                        onChange={(nextCount) => onChange({ count: nextCount })}
                    />
                </>
            )}
        </CanvasUnifiedParamsPopover>
    );
}
