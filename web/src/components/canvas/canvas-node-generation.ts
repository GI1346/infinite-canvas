import type { PromptToolAction } from "@/services/web-channels/prompts";
import type { AiTextMessage } from "@/services/api/image";
import i18n from "@/i18n";
import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";
import { getGenerationResourceNodes, getGroupResourceNodes, orderReferenceNodes } from "@/lib/canvas/canvas-resource-references";
import { getNodeDefinition } from "@/lib/canvas/node-registry";

export function textNodeDraft(meta: Pick<CanvasNodeMetadata, "primaryTextId" | "texts" | "content" | "composerContent" | "prompt">) {
    const primaryTextId = meta.primaryTextId || meta.texts?.[0]?.id;
    const bodyText = (meta.texts?.find((item) => item.id === primaryTextId)?.content ?? meta.content ?? "").trim();
    const composerText = meta.composerContent ?? (bodyText ? "" : meta.prompt ?? "");
    return { bodyText, composerText };
}

export function resolveTextPresetInput(meta: Parameters<typeof textNodeDraft>[0], action: PromptToolAction, upstreamPrompt: string) {
    const { bodyText, composerText } = textNodeDraft(meta);
    const draft = composerText.trim();
    const inputText = draft || bodyText || upstreamPrompt.trim() || (action === "describe" ? "请根据图片反推提示词" : "");
    return { inputText, writeToComposer: action !== "describe" && Boolean(draft) };
}

export type NodeGenerationContext = {
    prompt: string;
    referenceImages: ReferenceImage[];
    referenceVideos: ReferenceVideo[];
    referenceAudios: ReferenceAudio[];
    textCount: number;
    imageCount: number;
    videoCount: number;
    audioCount: number;
};

type NodeGenerationResourceInput = {
    nodeId: string;
    type: "text" | "image" | "video" | "audio";
    title: string;
    text?: string;
    image?: ReferenceImage;
    video?: ReferenceVideo;
    audio?: ReferenceAudio;
};

type NodeGenerationGroupInput = {
    nodeId: string;
    type: "group";
    title: string;
    children: NodeGenerationResourceInput[];
};

export type NodeGenerationInput = NodeGenerationResourceInput | NodeGenerationGroupInput;

export function buildNodeGenerationContext(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[], prompt: string): NodeGenerationContext {
    const inputs = buildNodeGenerationInputs(nodeId, nodes, connections);
    const sourceNode = nodes.find((node) => node.id === nodeId);
    if (Boolean(sourceNode?.metadata?.composerContent?.trim()) || /@\[node:[^\]]+\]/.test(prompt)) {
        return buildComposerGenerationContext(inputs, prompt, sourceNode?.metadata?.referenceNodeOrder);
    }

    const resourceInputs = orderReferenceNodes(flattenGenerationInputs(inputs).map((input) => ({ ...input, id: input.nodeId })), sourceNode?.metadata?.referenceNodeOrder);
    const textInputs = resourceInputs.filter((input) => Boolean(input.text?.trim()));
    const upstreamText =
        !prompt.trim() && textInputs.length === 1
            ? textInputs[0].text!.trim()
            : textInputs.map((input, index) => textBlock(generationLabel("text", index), input.text!)).join("\n\n");
    const referenceImages = resourceInputs.map((input) => input.image).filter((image): image is ReferenceImage => Boolean(image));
    const referenceVideos = resourceInputs.map((input) => input.video).filter((video): video is ReferenceVideo => Boolean(video));
    const referenceAudios = resourceInputs.map((input) => input.audio).filter((audio): audio is ReferenceAudio => Boolean(audio));

    return {
        prompt: upstreamText ? (prompt.trim() ? `${prompt}\n\n${upstreamText}` : upstreamText) : prompt,
        referenceImages,
        referenceVideos,
        referenceAudios,
        textCount: resourceInputs.filter((input) => input.type === "text").length,
        imageCount: referenceImages.length,
        videoCount: referenceVideos.length,
        audioCount: referenceAudios.length,
    };
}

function buildComposerGenerationContext(inputs: NodeGenerationInput[], prompt: string, referenceOrder?: string[]): NodeGenerationContext {
    const resources = orderReferenceNodes(flattenGenerationInputs(inputs).map((input) => ({ ...input, id: input.nodeId })), referenceOrder), labels = new Map<string, string>();
    const counts = { image: 0, video: 0, audio: 0, text: 0 };
    resources.forEach((input) => labels.set(input.nodeId, generationLabel(input.type, counts[input.type]++)));
    const byId = new Map(inputs.map((input) => [input.nodeId, input]));
    const text = prompt.replace(/@\[node:([^\]]+)\]/g, (_, id: string) => {
        const input = byId.get(id);
        return input ? flattenGenerationInputs([input]).map((resource) => resource.type === "text" ? `【${labels.get(resource.nodeId)}】` : labels.get(resource.nodeId)).join("、") : "";
    });
    const textResources = resources.filter((input) => input.type === "text" && Boolean(input.text?.trim()));
    const blocks = textResources.map((input) => textBlock(labels.get(input.nodeId)!, input.text!));
    const referenceImages = resources.flatMap((input) => input.image ? [input.image] : []);
    const referenceVideos = resources.flatMap((input) => input.video ? [input.video] : []);
    const referenceAudios = resources.flatMap((input) => input.audio ? [input.audio] : []);
    const trimmedText = text.trim();
    const resolvedPrompt = !trimmedText && textResources.length === 1
        ? textResources[0].text!.trim()
        : blocks.length
          ? [trimmedText, ...blocks].filter(Boolean).join("\n\n")
          : text;
    return { prompt: resolvedPrompt, referenceImages, referenceVideos, referenceAudios, textCount: counts.text, imageCount: referenceImages.length, videoCount: referenceVideos.length, audioCount: referenceAudios.length };
}
export function buildNodeGenerationInputs(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]): NodeGenerationInput[] {
    return getGenerationResourceNodes(nodeId, nodes, connections).flatMap((node): NodeGenerationInput[] => {
        if (node.type === CanvasNodeType.Group) {
            const children = getGroupResourceNodes(node.id, nodes).flatMap(readNodeGenerationResource);
            return children.length ? [{ nodeId: node.id, type: "group", title: node.title, children }] : [];
        }
        return readNodeGenerationResource(node);
    });
}

export function flattenGenerationInputs(inputs: NodeGenerationInput[]) {
    const resources = inputs.flatMap((input) => (input.type === "group" ? input.children : [input]));
    return [...new Map(resources.map((input) => [input.nodeId, input])).values()];
}

function readNodeGenerationResource(node: CanvasNodeData): NodeGenerationResourceInput[] {
    const image = readReferenceImage(node);
    if (image) return [{ nodeId: node.id, type: "image", title: node.title, image }];
    const video = readReferenceVideo(node);
    if (video) return [{ nodeId: node.id, type: "video", title: node.title, video }];
    const audio = readReferenceAudio(node);
    if (audio) return [{ nodeId: node.id, type: "audio", title: node.title, audio }];
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    if (resource?.kind === "image" && resource.url) return [{ nodeId: node.id, type: "image", title: node.title, image: { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata?.mimeType || "image/png", dataUrl: resource.url, storageKey: node.metadata?.storageKey } }];
    if (resource?.kind === "video" && resource.url) return [{ nodeId: node.id, type: "video", title: node.title, video: { id: node.id, name: `${node.title || node.id}.mp4`, type: node.metadata?.mimeType || "video/mp4", url: resource.url, storageKey: node.metadata?.storageKey } }];
    if (resource?.kind === "audio" && resource.url) return [{ nodeId: node.id, type: "audio", title: node.title, audio: { id: node.id, name: `${node.title || node.id}.mp3`, type: node.metadata?.mimeType || "audio/mpeg", url: resource.url, storageKey: node.metadata?.storageKey } }];
    if (resource?.kind === "text" && resource.text) return [{ nodeId: node.id, type: "text", title: node.title, text: resource.text }];
    const text = readNodeTextInput(node);
    return text ? [{ nodeId: node.id, type: "text", title: node.title, text }] : [];
}

export function buildNodeResponseMessages(context: NodeGenerationContext): AiTextMessage[] {
    if (!context.referenceImages.length) {
        return [{ role: "user", content: context.prompt }];
    }

    return [
        {
            role: "user",
            content: [{ type: "text" as const, text: context.prompt }, ...context.referenceImages.map((image) => ({ type: "image_url" as const, image_url: { url: image.dataUrl } }))],
        },
    ];
}

export async function hydrateNodeGenerationContext(context: NodeGenerationContext) {
    const { imageToDataUrl } = await import("@/services/image-storage");
    return { ...context, referenceImages: await Promise.all(context.referenceImages.map(async (image) => ({ ...image, dataUrl: await imageToDataUrl(image) }))) };
}

function readNodeTextInput(node: CanvasNodeData) {
    if (node.type === CanvasNodeType.Text) return node.metadata?.content || node.metadata?.prompt || "";
    return node.metadata?.prompt || "";
}

function textBlock(label: string, text: string) {
    return `【${label}】\n${text}`;
}

function generationLabel(type: NodeGenerationResourceInput["type"], index: number) {
    if (type === "image") return imageReferenceLabel(index);
    if (type === "video") return i18n.t("canvas.configNode.videoReferences") + ` ${index + 1}`;
    if (type === "audio") return i18n.t("canvas.configNode.audioReferences") + ` ${index + 1}`;
    return i18n.t("canvas.composer.resources.text", { index: index + 1 });
}

function readReferenceImage(node: CanvasNodeData): ReferenceImage | null {
    if (node.type !== CanvasNodeType.Image || !node.metadata?.content) return null;
    return {
        id: node.id,
        name: `${node.title || node.id}.png`,
        type: node.metadata.mimeType || "image/png",
        dataUrl: node.metadata.content,
        storageKey: node.metadata.storageKey,
    };
}

function readReferenceVideo(node: CanvasNodeData): ReferenceVideo | null {
    if (node.type !== CanvasNodeType.Video || !node.metadata?.content) return null;
    return {
        id: node.id,
        name: `${node.title || node.id}.mp4`,
        type: node.metadata.mimeType || "video/mp4",
        url: node.metadata.content,
        storageKey: node.metadata.storageKey,
        bytes: node.metadata.bytes,
        width: node.metadata.naturalWidth,
        height: node.metadata.naturalHeight,
        durationMs: node.metadata.durationMs,
    };
}

function readReferenceAudio(node: CanvasNodeData): ReferenceAudio | null {
    if (node.type !== CanvasNodeType.Audio || !node.metadata?.content) return null;
    return {
        id: node.id,
        name: `${node.title || node.id}.mp3`,
        type: node.metadata.mimeType || "audio/mpeg",
        url: node.metadata.content,
        storageKey: node.metadata.storageKey,
        durationMs: node.metadata.durationMs,
    };
}
