export type SpringState = {
    x: number;
    v: number;
    t: number;
    k: number;
    c: number;
};

export function prefersReducedMotion() {
    return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

export function createSpring(x: number, k = 400, c = 30): SpringState {
    const reduce = prefersReducedMotion();
    return { x, v: 0, t: x, k, c: reduce ? 2 * Math.sqrt(k) : c };
}

export function tuneSpring(s: SpringState, k: number, c: number) {
    const reduce = prefersReducedMotion();
    s.k = k;
    s.c = reduce ? 2 * Math.sqrt(k) : c;
}

export function stepSpring(s: SpringState, dt: number) {
    const a = -s.k * (s.x - s.t) - s.c * s.v;
    s.v += a * dt;
    s.x += s.v * dt;
}

export function isSpringSettled(s: SpringState, eps = 0.05) {
    return Math.abs(s.x - s.t) < eps && Math.abs(s.v) < eps;
}

export function clampNum(value: number, min: number, max: number) {
    return Math.max(min, Math.min(max, value));
}
