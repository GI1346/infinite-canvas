import { nanoid } from "nanoid";

import type {
    BlinkflowBrowserApi,
    WebChannelCapability,
    WebLoginProbeResult,
    WebSiteId,
} from "../types";
import { getWebSiteMeta } from "../catalog";
import {
    parseWebChannelProbe,
    toWebLoginProbeResult,
    webChannelProbeScript,
} from "./account-probe";
import { normalizeWebUploadImage } from "../upload-normalize";
import { buildBridgeRuntime, type WebChannelBridgeMode } from "./bridge-runtime";
import { buildDailySessionRuntime, type DailyPage } from "./daily-session";
import {
    assertNotAborted,
    base64ToBytes,
    bytesToBase64,
    sleepAbortable,
    WEB_CHANNEL_DOM_HELPERS,
    WEB_CHANNEL_LEGACY_HELPERS,
    WEB_CHANNEL_MEDIA_HELPERS,
} from "./dom-utils";
import type { FlowCardRef } from "./flow-refs";
import { getWebSiteScriptDriver } from "./index";

export interface WebChannelInputImage {
    name: string;
    mime: string;
    base64: string;
    fileRef?: number;
    mediaKind?: "image" | "video" | "audio";
    flowCardUrl?: string;
    flowRef?: FlowCardRef;
}

export interface WebChannelRunPayload {
    siteId: WebSiteId;
    kind: "chat" | "image" | "video";
    mode?: "run" | "collect-existing";
    existingTask?: {
        sessionUrl?: string;
        seenVideos?: string[];
        seenImgs?: string[];
    };
    modelId: string;
    modelLabel: string;
    prompt: string;
    basePrompt?: string;
    indexUrl?: string;
    dailyName?: string;
    dailyAccount?: string;
    dailyPage?: DailyPage;
    background?: string;
    ratio?: string;
    resolution?: string;
    imageFormat?: string;
    size?: string;
    count?: number;
    thinkingLevel?: string;
    quality?: string;
    deepThinking?: boolean;
    smartSearch?: boolean;
    answerMode?: string;
    videoMode?: string;
    durationSec?: number;
    forceNewWebSession?: boolean;
    inputs: WebChannelInputImage[];
    timeoutMs: number;
    bridgeMode?: WebChannelBridgeMode;
}

export interface WebChannelRawAsset {
    dataUrl?: string;
    url?: string;
    nativeFile?: string;
    cardUrl?: string;
    projectUrl?: string;
    fromEndIndex?: number;
    mime?: string;
    width?: number;
    height?: number;
}

export interface WebChannelRawOutput {
    status: "ok" | "needs-auth" | "needs-verify" | "error" | "daily-navigation" | "web-document-changed";
    action?: "index" | "open" | "recover-project" | "reuse";
    url?: string;
    dailyNotice?: string;
    dailySessionUrl?: string;
    code?: string;
    message?: string;
    text?: string;
    isMember?: boolean;
    assets?: WebChannelRawAsset[];
    inputRefs?: Array<{ inputIndex: number; cardUrl: string; projectUrl: string }>;
}

/** 拼装注入网页标签页执行的全流程脚本表达式（无尾部分号，可直接注入 Runtime.evaluate / executeJavaScript）。 */
export function buildWebChannelRunScript(payload: WebChannelRunPayload): string {
    const driver = getWebSiteScriptDriver(payload.siteId);
    const { bridgeMode = "bridge", ...cfg } = payload;
    return `(async () => {
    const cfg = ${JSON.stringify(cfg)};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    ${buildBridgeRuntime({ mode: bridgeMode, strict: driver.strictTrusted })}
    const inputRefs = [];
    const complete = (obj) => finish(inputRefs.length ? { ...obj, inputRefs } : obj);
    try {
      const host = (location.hostname || '').toLowerCase();
      const path = (location.pathname || '/').toLowerCase();
      if (host.includes('accounts.google') || path.includes('servicelogin') || path.includes('/login') || document.querySelector('input[type="password"]')) {
        complete({ status: 'needs-auth', message: '网页渠道尚未登录，请在项目浏览器标签页完成登录' });
        return;
      }
      ${WEB_CHANNEL_DOM_HELPERS}
      ${WEB_CHANNEL_MEDIA_HELPERS}
      ${driver.legacyHelpers && !driver.strictTrusted ? WEB_CHANNEL_LEGACY_HELPERS : ""}
      ${driver.runtime}
      ${buildDailySessionRuntime(payload.siteId)}
      if (hasVisibleCaptchaChallenge()) {
        complete({ status: 'needs-verify', message: '网页触发人机校验，请在项目浏览器标签页完成验证' });
        return;
      }
      const early = await site.prepare(cfg);
      if (early) { complete(early); return; }
      const isCollectExisting = cfg.mode === 'collect-existing';
      let snap;
      let ctx;
      if (isCollectExisting) {
        const baseSnap = site.snapshot(cfg);
        snap = {
          ...baseSnap,
          seenVideos: new Set(Array.isArray(cfg.existingTask?.seenVideos) ? cfg.existingTask.seenVideos : []),
          ...(Array.isArray(cfg.existingTask?.seenImgs) ? { seenImgs: new Set(cfg.existingTask.seenImgs) } : {}),
          ...(baseSnap?.replies ? { replies: new Set() } : {}),
          ...(baseSnap?.imageKeys ? { imageKeys: new Set() } : {}),
          ...(typeof baseSnap?.count === 'number' ? { count: 0 } : {}),
          ...(typeof baseSnap?.replyCount === 'number' ? { replyCount: 0 } : {}),
        };
        ctx = {
          editor: null,
          submitInfo: { btn: 'resume', diagBtns: '', perfBefore: perfLen(), nativeClicked: true, nativeErr: '', topHit: 'trusted', warnings: [] },
          submittedAt: Date.now() - 30000,
          sawActivity: true,
          deadline: Date.now() + Math.max(20000, Number(cfg.timeoutMs) || 120000),
        };
      } else {
        const transition = await prepareDailySession();
        if (transition) { complete(transition); return; }
        let editor = await site.findEditor(cfg);
        if (!editor) { complete({ status: 'needs-auth', message: '未检测到网页输入框，请确认已登录并进入创作界面' }); return; }
        const hasInputs = Array.isArray(cfg.inputs) && cfg.inputs.length > 0;
        const uploadFirst = hasInputs && typeof site.prepareUpload === 'function';
        if (uploadFirst) {
          editor = (await site.findEditor(cfg)) || editor;
          await site.prepareUpload?.(cfg, editor);
          editor = (await site.findEditor(cfg)) || editor;
          await site.attachInputs(editor, cfg.inputs, cfg, inputRefs);
        }
        await site.applyConfig(cfg, editor);
        if (hasInputs && !uploadFirst) {
          editor = (await site.findEditor(cfg)) || editor;
          await site.attachInputs(editor, cfg.inputs, cfg, inputRefs);
        }
        if (site.afterInputs) await site.afterInputs(cfg);
        snap = site.snapshot(cfg);
        editor = (await site.findEditor(cfg)) || editor;
        ctx = { editor, submitInfo: null, submittedAt: 0, sawActivity: false, deadline: 0 };
        ctx.submitInfo = await site.submit(editor, cfg.prompt, cfg);
        recordDailySession();
        try {
          if (BRIDGE_MODE !== 'legacy') {
            bridge.taskSubmitted = JSON.stringify({
              sessionUrl: String(location.href || ''),
              seenVideos: [...(snap?.seenVideos || [])],
            });
          }
        } catch {}
        ctx.submittedAt = Date.now();
        ctx.deadline = Date.now() + Math.max(20000, Number(cfg.timeoutMs) || 120000);
      }
      while (Date.now() < ctx.deadline) {
        await sleep(750);
        recordDailySession();
        if (document.querySelector('input[type="password"]') || hasVisibleCaptchaChallenge()) {
          complete({ status: 'needs-verify', message: '网页请求期间弹出登录或人机验证，请在项目浏览器中完成' });
          return;
        }
        const failed = site.failure(snap, cfg, ctx);
        if (failed) { complete(failed); return; }
        const out = await site.collect(cfg, snap, ctx);
        if (out) { await completeDailyResult(out); return; }
      }
      const late = await site.onTimeout(cfg, snap, ctx);
      if (late) { await completeDailyResult(late); return; }
      const s = ctx.submitInfo || {};
      const diag = typeof site.diag === 'function' ? '，' + site.diag(snap) : '';
      complete({ status: 'error', message: '等待网页生成结果超时（已点：' + s.btn + '，RES=' + countPerfReqsSince(s.perfBefore) + diag + '）' });
    } catch (err) {
      if (cfg.siteId === 'chatgpt' && cfg.kind === 'image' && err?.chatgptImagesPage) {
        complete({ status: 'daily-navigation', action: 'open', url: new URL('/images', location.origin).href });
        return;
      }
      const status = err && err.qhStatus ? err.qhStatus : 'error';
      complete({ status, message: String(err && err.message ? err.message : err) });
    }
  })()`;
}

export async function probeSiteLoginViaDom(
    api: BlinkflowBrowserApi,
    tabId: string,
    siteId: WebSiteId,
): Promise<WebLoginProbeResult> {
    const driver = getWebSiteScriptDriver(siteId);
    const meta = getWebSiteMeta(siteId);
    const script = webChannelProbeScript(siteId, driver.probe, meta?.url);
    const raw = await api.evalScript<string>({ tabId, script });
    const parsed = parseWebChannelProbe(typeof raw === "string" ? raw : JSON.stringify(raw));
    return toWebLoginProbeResult(parsed);
}

const FILE_TARGET_EXPR =
    '(() => { const d = Object.getOwnPropertyDescriptor(window, "__qhBridge"); return (d && d.value && d.value.fileTarget) || null; })()';

type NativeBridgeNeed =
    | { kind: "move" | "click"; x: number; y: number }
    | { kind: "key"; key: string; modifiers?: number }
    | { kind: "clear" }
    | { kind: "type"; text: string }
    | {
          kind: "files";
          fileRefs?: number[];
          compact?: boolean;
          files?: Array<{ name: string; mime?: string; base64: string }>;
      }
    | {
          kind: "chooseFiles" | "dropFiles";
          x: number;
          y: number;
          fileRefs?: number[];
          compact?: boolean;
          files?: Array<{ name: string; mime?: string; base64: string }>;
      }
    | { kind: "downloadArm"; timeoutMs?: number }
    | { kind: "downloadTake"; timeoutMs?: number; poll?: boolean }
    | { kind: "downloadCancel" };

export async function runWebChannelScript(
    api: BlinkflowBrowserApi,
    tabId: string,
    payload: WebChannelRunPayload,
    runTimeoutMs: number,
    signal?: AbortSignal,
    onTaskSubmitted?: (info: { sessionUrl: string; seenVideos: string[] }) => void,
): Promise<WebChannelRawOutput> {
    const tempDirs: string[] = [];
    const hostInputs = Array.isArray(payload.inputs) ? payload.inputs : [];
    let prewrittenPaths: string[] | null = null;
    if (
        payload.mode !== "collect-existing" &&
        hostInputs.length > 0 &&
        hostInputs.every((f) => Boolean(f.base64)) &&
        typeof api.writeTempFiles === "function"
    ) {
        try {
            const { dir, paths } = await api.writeTempFiles({
                files: hostInputs.map((f) => ({
                    name: f.name || "ref.png",
                    base64: f.base64,
                    mimeType: f.mime || "image/png",
                })),
            });
            if (paths.length === hostInputs.length) {
                tempDirs.push(dir);
                prewrittenPaths = paths;
            }
        } catch {
            // Fall back to inline base64 transfer if host pre-write fails.
        }
    }
    const scriptPayload: WebChannelRunPayload =
        payload.mode === "collect-existing"
            ? { ...payload, inputs: [] }
            : prewrittenPaths
              ? {
                    ...payload,
                    inputs: hostInputs.map((f, index) => ({
                        name: f.name,
                        mime: f.mime,
                        base64: "",
                        fileRef: index,
                        ...(f.mediaKind ? { mediaKind: f.mediaKind } : {}),
                        ...(f.flowCardUrl ? { flowCardUrl: f.flowCardUrl } : {}),
                        ...(f.flowRef ? { flowRef: f.flowRef } : {}),
                    })),
                }
              : payload;
    let compactPaths: string[] | null = null;
    const resolveCompactPaths = async (): Promise<string[] | null> => {
        if (compactPaths) return compactPaths;
        if (!hostInputs.length || typeof api.writeTempFiles !== "function") return null;
        try {
            const converted = await Promise.all(
                hostInputs.map(async (f) => {
                    const mime = f.mime || "image/png";
                    if (!/^image\//i.test(mime) || !f.base64) {
                        return { name: f.name || "ref.bin", base64: f.base64, mimeType: mime };
                    }
                    const out = await normalizeWebUploadImage(base64ToBytes(f.base64), mime, "compact");
                    const compactName = out.mime.includes("jpeg")
                        ? (f.name || "ref.png").replace(/\.[^.]+$/, "") + ".jpg"
                        : f.name || "ref.png";
                    return {
                        name: compactName,
                        base64: bytesToBase64(out.bytes),
                        mimeType: out.mime || mime,
                    };
                }),
            );
            const { dir, paths } = await api.writeTempFiles({ files: converted });
            if (paths.length === hostInputs.length) {
                tempDirs.push(dir);
                compactPaths = paths;
                return compactPaths;
            }
        } catch {
            // Keep prewritten standard paths if compact conversion fails.
        }
        return null;
    };

    const runToken = nanoid(10);
    const bodyExpr = buildWebChannelRunScript(scriptPayload).replace(/;\s*$/, "");
    const launchExpr = `(() => {
        try {
            const k = '__qhBridge';
            const d = Object.getOwnPropertyDescriptor(window, k);
            let b = d && d.value;
            if (!b || typeof b !== 'object') {
                b = {};
                try { Object.defineProperty(window, k, { value: b, enumerable: false, configurable: true, writable: false }); } catch {}
            }
            b.need = null;
            b.done = false;
            b.err = '';
            b.reply = null;
            b.result = null;
            b.taskSubmitted = null;
            b.fileTarget = null;
            b.__qhRunToken = ${JSON.stringify(runToken)};
            void (${bodyExpr});
            return { ok: true };
        } catch (err) {
            return { ok: false, error: String(err && err.message ? err.message : err) };
        }
    })()`;

    const launched = await api.evalScript<{ ok: boolean; error?: string }>({
        tabId,
        script: launchExpr,
    });
    if (launched && launched.ok === false) {
        for (const dir of tempDirs) {
            await api.cleanupTempFiles({ dir }).catch(() => {});
        }
        throw new Error(launched.error || "注入网页渠道脚本失败");
    }

    const takenDownloads = new Map<
        string,
        { mimeType: string; dataBase64: string }
    >();
    let activeCaptureId: string | null = null;
    type ActiveDownloadState = {
        captureId: string;
        done: boolean;
        token?: string;
        err?: string;
        promise: Promise<void>;
    };
    let activeDownload: ActiveDownloadState | null = null;
    let dlSeq = 0;

    const handleNativeNeed = async (rawNeed: string): Promise<{ err?: string; reply?: string | null }> => {
        let req: NativeBridgeNeed;
        try {
            req = JSON.parse(rawNeed) as NativeBridgeNeed;
        } catch (err) {
            return { err: `原生输入请求解析失败：${String(err)}` };
        }
        try {
            if (req.kind === "move") {
                await api.cdpInput({ tabId, action: "move", x: req.x, y: req.y });
                return { reply: null };
            }
            if (req.kind === "click") {
                await api.cdpInput({ tabId, action: "click", x: req.x, y: req.y });
                return { reply: null };
            }
            if (req.kind === "key") {
                await api.cdpInput({
                    tabId,
                    action: "key",
                    key: req.key,
                    modifiers: req.modifiers || 0,
                });
                return { reply: null };
            }
            if (req.kind === "clear") {
                await api.cdpInput({ tabId, action: "clear" });
                return { reply: null };
            }
            if (req.kind === "type") {
                await api.cdpInput({ tabId, action: "type", text: req.text });
                return { reply: null };
            }
            if (req.kind === "files" || req.kind === "chooseFiles" || req.kind === "dropFiles") {
                let paths: string[] = [];
                if (Array.isArray(req.fileRefs) && req.fileRefs.length > 0) {
                    const sourcePaths = req.compact
                        ? (await resolveCompactPaths()) || prewrittenPaths
                        : prewrittenPaths;
                    if (sourcePaths && req.fileRefs.every((idx) => Number.isInteger(idx) && Boolean(sourcePaths[idx]))) {
                        paths = req.fileRefs.map((idx) => sourcePaths[idx]!);
                    } else if (req.fileRefs.every((idx) => Number.isInteger(idx) && Boolean(hostInputs[idx]))) {
                        const chosen = req.fileRefs.map((idx) => hostInputs[idx]!);
                        const { dir, paths: written } = await api.writeTempFiles({
                            files: chosen.map((f) => ({
                                name: f.name || "ref.png",
                                base64: f.base64,
                                mimeType: f.mime || "image/png",
                            })),
                        });
                        tempDirs.push(dir);
                        paths = written;
                    }
                }
                if (!paths.length && Array.isArray(req.files) && req.files.length > 0) {
                    const { dir, paths: written } = await api.writeTempFiles({
                        files: req.files.map((f) => ({
                            name: f.name || "ref.png",
                            base64: f.base64,
                            mimeType: f.mime || "image/png",
                        })),
                    });
                    tempDirs.push(dir);
                    paths = written;
                }
                if (!paths.length) return { err: "参考媒体临时文件尚未就绪" };
                if (req.kind === "files") {
                    await api.cdpInput({
                        tabId,
                        action: "set-files",
                        targetExpr: FILE_TARGET_EXPR,
                        files: paths,
                    });
                } else if (req.kind === "chooseFiles") {
                    await api.cdpInput({
                        tabId,
                        action: "choose-files",
                        x: req.x,
                        y: req.y,
                        files: paths,
                    });
                } else {
                    await api.cdpInput({
                        tabId,
                        action: "drop-files",
                        x: req.x,
                        y: req.y,
                        files: paths,
                    });
                }
                return { reply: null };
            }
            if (req.kind === "downloadArm") {
                if (activeCaptureId) {
                    await api.cancelDownload({ captureId: activeCaptureId }).catch(() => {});
                    activeCaptureId = null;
                }
                activeDownload = null;
                const armTimeoutMs = Math.max(
                    15000,
                    Math.min(180000, Number(req.timeoutMs) || 120000),
                );
                const { captureId } = await api.armDownload({ tabId, timeoutMs: armTimeoutMs });
                activeCaptureId = captureId;
                const state: ActiveDownloadState = {
                    captureId,
                    done: false,
                    promise: Promise.resolve(),
                };
                state.promise = api
                    .waitDownload({ captureId })
                    .then((dl) => {
                        if (!dl.ok || !dl.dataBase64) {
                            state.err = "等待网页下载超时（没有收到下载文件）";
                        } else {
                            const token = `dl-${++dlSeq}`;
                            takenDownloads.set(token, {
                                mimeType: dl.mimeType || "image/png",
                                dataBase64: dl.dataBase64,
                            });
                            state.token = token;
                        }
                        state.done = true;
                        if (activeCaptureId === captureId) activeCaptureId = null;
                    })
                    .catch((err) => {
                        state.err =
                            err instanceof Error ? err.message : "等待网页下载失败";
                        state.done = true;
                        if (activeCaptureId === captureId) activeCaptureId = null;
                    });
                activeDownload = state;
                return { reply: null };
            }
            if (req.kind === "downloadTake") {
                const state = activeDownload;
                if (!state) return { err: "还没开始接管下载" };
                if (req.poll) {
                    if (!state.done) return { reply: "" };
                    activeDownload = null;
                    if (activeCaptureId === state.captureId) activeCaptureId = null;
                    if (state.err || !state.token) {
                        return { err: state.err || "等待网页下载超时（没有收到下载文件）" };
                    }
                    return { reply: state.token };
                }
                await state.promise;
                activeDownload = null;
                if (activeCaptureId === state.captureId) activeCaptureId = null;
                if (state.err || !state.token) {
                    return { err: state.err || "等待网页下载超时（没有收到下载文件）" };
                }
                return { reply: state.token };
            }
            if (req.kind === "downloadCancel") {
                const capId = activeCaptureId || activeDownload?.captureId || null;
                activeCaptureId = null;
                activeDownload = null;
                if (capId) {
                    await api.cancelDownload({ captureId: capId }).catch(() => {});
                }
                return { reply: null };
            }
            return { err: `不支持的原生动作：${String((req as { kind?: unknown }).kind || "")}` };
        } catch (err) {
            return { err: err instanceof Error ? err.message : String(err) };
        }
    };

    const pollExpr = `(() => {
        const d = Object.getOwnPropertyDescriptor(window, '__qhBridge');
        const b = d && d.value;
        if (!b || typeof b !== 'object') {
            return { state: 'missing', readyState: String(document.readyState || ''), href: String(location.href || '') };
        }
        if (b.__qhRunToken && b.__qhRunToken !== ${JSON.stringify(runToken)}) {
            return { state: 'superseded', readyState: String(document.readyState || ''), href: String(location.href || '') };
        }
        if (typeof b.taskSubmitted === 'string' && b.taskSubmitted) {
            const taskSubmitted = b.taskSubmitted;
            b.taskSubmitted = null;
            return { state: 'submitted', result: taskSubmitted };
        }
        if (typeof b.result === 'string' && b.result) {
            const result = b.result;
            b.result = null;
            return { state: 'result', result };
        }
        if (typeof b.need === 'string' && b.need) {
            const need = b.need;
            b.need = null;
            return { state: 'need', need };
        }
        return { state: 'pending', readyState: String(document.readyState || ''), href: String(location.href || '') };
    })()`;

    const startedAt = Date.now();
    let missingCount = 0;

    try {
        while (Date.now() - startedAt < runTimeoutMs) {
            assertNotAborted(signal);
            let handledInput = false;
            const probe = await api
                .evalScript<{
                    state: "missing" | "superseded" | "submitted" | "result" | "need" | "pending";
                    result?: string;
                    need?: string;
                    readyState?: string;
                    href?: string;
                }>({ tabId, script: pollExpr })
                .catch(() => null);

            if (probe?.state === "submitted" && probe.result) {
                missingCount = 0;
                try {
                    const submittedInfo = JSON.parse(probe.result) as { sessionUrl: string; seenVideos: string[] };
                    onTaskSubmitted?.(submittedInfo);
                } catch {
                    // Ignore malformed submitted snapshot.
                }
            } else if (!probe || probe.state === "missing") {
                missingCount += 1;
                if (
                    probe &&
                    probe.state === "missing" &&
                    (probe.readyState === "complete" || missingCount >= 16)
                ) {
                    return {
                        status: "web-document-changed",
                        url: probe.href || "",
                    };
                }
            } else if (probe.state === "superseded") {
                return { status: "error", message: "网页标签页启动了新的任务，当前任务已取消" };
            } else if (probe.state === "need" && probe.need) {
                missingCount = 0;
                handledInput = true;
                const outcome = await handleNativeNeed(probe.need);
                const doneExpr = `(() => {
                    const d = Object.getOwnPropertyDescriptor(window, '__qhBridge');
                    const b = d && d.value;
                    if (!b || typeof b !== 'object') return false;
                    b.err = ${JSON.stringify(outcome.err || "")};
                    b.reply = ${outcome.reply === undefined ? "null" : JSON.stringify(outcome.reply)};
                    b.done = true;
                    return true;
                })()`;
                await api.evalScript({ tabId, script: doneExpr }).catch(() => {});
            } else if (probe.state === "result" && probe.result) {
                const parsed = JSON.parse(probe.result) as WebChannelRawOutput;
                if (Array.isArray(parsed.assets)) {
                    for (const asset of parsed.assets) {
                        if (asset.nativeFile) {
                            const dl = takenDownloads.get(asset.nativeFile);
                            if (dl) {
                                const mime = dl.mimeType || asset.mime || "image/png";
                                asset.mime = mime;
                                asset.dataUrl = `data:${mime};base64,${dl.dataBase64}`;
                            }
                            delete asset.nativeFile;
                        }
                    }
                }
                return parsed;
            } else {
                missingCount = 0;
            }

            const pollMs = handledInput || Date.now() - startedAt < 6000 ? 100 : 250;
            await sleepAbortable(pollMs, signal);
        }

        return {
            status: "error",
            message: "网页渠道响应超时，请打开项目浏览器标签页检查生成状态",
        };
    } finally {
        if (activeCaptureId) {
            await api.cancelDownload({ captureId: activeCaptureId }).catch(() => {});
        }
        for (const dir of tempDirs) {
            await api.cleanupTempFiles({ dir }).catch(() => {});
        }
    }
}
