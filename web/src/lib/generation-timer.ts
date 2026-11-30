import type { GenerationStage } from "@/types/canvas";

/** 用于跳表和出图后的定格显示。 */
export function formatGenerationDuration(durationMs?: number | null): string | null {
    if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) return null;
    const totalSeconds = durationMs / 1000;
    if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;
    const rounded = Math.round(totalSeconds);
    return `${Math.floor(rounded / 60)}m ${rounded % 60}s`;
}

export function formatGenerationStageLabel(stage?: GenerationStage | null): string {
    if (stage === "submitting") return "正在发起任务";
    if (stage === "generating") return "正在远端生成";
    if (stage === "fetching") return "远端生成完成，正在获取结果";
    return "正在发起任务";
}

export function formatCompactGenerationStageLabel(stage?: GenerationStage | null): string {
    if (stage === "submitting") return "发起任务中";
    if (stage === "generating") return "远端生成中";
    if (stage === "fetching") return "正在获取结果";
    return "运行中";
}

export function startImageGenerationTiming(startedAt: number) {
    return { generationStartedAt: startedAt, generationDurationMs: undefined };
}

export function finishImageGenerationTiming(startedAt?: number) {
    return { generationStartedAt: undefined, generationStage: undefined, generationDurationMs: startedAt === undefined ? undefined : Math.max(0, Date.now() - startedAt) };
}
