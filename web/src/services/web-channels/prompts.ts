import { decodeWebChannelModel } from "./catalog";

export const PRESET_TEXT_ACTIONS = ["optimize", "translate", "describe"] as const;

export type PromptToolAction = (typeof PRESET_TEXT_ACTIONS)[number];

export const PRESET_TEXT_MAX = 2000;

export const DEFAULT_PRESET_TEXT: Record<PromptToolAction, string> = {
    optimize:
        "你是一名专业的 AI 绘画提示词工程师。请优化用户提供的提示词，提升其清晰度、结构与可执行性，保留核心意图与关键细节，不要解释，只输出优化后的提示词本身。",
    translate:
        "判断用户提供文本的主要语言：若为中文则翻译为英文，若为英文则翻译为中文；若无法判断，用一句话就地说明原因。只输出最终结果，不要解释。",
    describe:
        "你是一名专业的 AI 绘画提示词工程师。请根据用户提供的图片，反推出一段可以直接用于 AI 绘画的英文提示词：描述主体、构图、光线、风格与质感，不要解释、不要复述要求，只输出提示词本身。若用户文本里另有补充要求，把它并入提示词。",
};

export const PROMPT_COMPOSE_TEXT =
    "你是创作助手。用户在创作面板里提出一个请求，请直接完成这个请求，并把最终结果作为节点正文输出。" +
    "用户要写故事就写故事，要写提示词就写提示词，要分析、改写或翻译就照做；" +
    "不要把请求本身改写成一条「请写……」的提示词，除非用户明确要求你写提示词。" +
    "如果用户提供了图片素材，请结合图片内容完成任务；若用户要求反推或描述图片，请输出可直接用于 AI 绘画的提示词。" +
    "只输出最终结果本身，不要解释、不要寒暄、不要复述用户的要求，也不要用代码块或引号包裹。";

export const CHATGPT_COMPOSE_PROMPT = "直接完成下方创作要求，参考随附素材，只输出可放入画布节点的最终正文。不要加开场白、客套话、任务复述、角色标签或额外标题，不要用代码块或引号包裹正文。";

export const PRESET_TEXT_META: Record<PromptToolAction, { label: string; hint: string }> = {
    optimize: {
        label: "优化",
        hint: "把节点正文改写得更清晰、更结构化 —— 不改原意，只提升可执行性",
    },
    translate: {
        label: "翻译",
        hint: "中英互译；判断不出语言时如实说明，而不是猜一个方向",
    },
    describe: {
        label: "反推",
        hint: "把上游图片反推成可复用的绘画提示词（唯一需要图片的动作）",
    },
};

export function wantsReversePrompt(draft: string, imageCount: number): boolean {
    return (
        imageCount > 0 &&
        /反推|描述(?:这张|图片|画面)|提示词|image\s*prompt|describe\s+(?:the\s+)?image/i.test(draft)
    );
}

export function resolveComposeSystemPrompt(draft: string, imageCount: number): string {
    return wantsReversePrompt(draft, imageCount) ? DEFAULT_PRESET_TEXT.describe : PROMPT_COMPOSE_TEXT;
}

const PRESET_SYSTEM_PROMPTS = new Set<string>(Object.values(DEFAULT_PRESET_TEXT));

export function withWebComposeSystemPrompt<T extends { model: string; systemPrompt?: string }>(
    config: T,
    isWeb: boolean,
    draft: string,
    imageCount: number,
): T {
    if (!isWeb) return config;
    const chatgpt = decodeWebChannelModel(config.model)?.siteId === "chatgpt";
    const preface = chatgpt ? CHATGPT_COMPOSE_PROMPT : PROMPT_COMPOSE_TEXT;
    const original = config.systemPrompt?.trim() || "";
    const existing = chatgpt ? original.replace(PROMPT_COMPOSE_TEXT, preface) : original;
    if (PRESET_SYSTEM_PROMPTS.has(existing) || existing.includes(preface)) {
        return existing === original ? config : { ...config, systemPrompt: existing };
    }
    const composePrompt = wantsReversePrompt(draft, imageCount) ? DEFAULT_PRESET_TEXT.describe : preface;
    return {
        ...config,
        systemPrompt: existing && existing !== composePrompt ? `${composePrompt}\n\n${existing}` : composePrompt,
    };
}

export function trimToolResult(text: string): string {
    return text.trim().replace(/^["“”]+|["“”]+$/g, "");
}
