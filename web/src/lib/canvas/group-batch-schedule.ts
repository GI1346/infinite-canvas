import type { CanvasNodeData } from "@/types/canvas";

export function parseGroupSequenceOrder(title: string): number | null {
    const match = title.trim().match(/^(\d{2,})(?=\D|$)/);
    const order = match ? Number(match[1]) : 0;
    return Number.isSafeInteger(order) && order > 0 ? order : null;
}

export function planGroupBatch<T extends Pick<CanvasNodeData, "id" | "title">>(nodes: T[]) {
    const numbered = new Map<number, T>();
    const parallel: T[] = [];
    for (const node of nodes) {
        const order = parseGroupSequenceOrder(node.title);
        if (order === null) { parallel.push(node); continue; }
        const previous = numbered.get(order);
        if (previous) throw new Error(`发现重复顺序编号 ${String(order).padStart(2, "0")}（${previous.title}、${node.title}），请修改后再批量生成`);
        numbered.set(order, node);
    }
    return { serial: [...numbered].sort(([a], [b]) => a - b).map(([, node]) => node), parallel };
}

export async function runGroupBatch<T>(plan: { serial: T[]; parallel: T[] }, run: (node: T) => Promise<void>, onFailure: (node: T, error: unknown) => Promise<boolean>, active: () => boolean) {
    for (const node of plan.serial) {
        if (!active()) return;
        try { await run(node); }
        catch (error) { if (!active() || !await onFailure(node, error)) return; }
    }
    if (active()) await Promise.allSettled(plan.parallel.map(run));
}
