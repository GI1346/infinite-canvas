export type CanvasMode = "rabbit" | "channel";

export type ChannelSiteId = "gemini" | "flow" | "doubao" | "libtv";

export type ChannelNodeKind = "text" | "image" | "gif" | "video" | "audio" | "group";

export type MultiImageDropMode = "fan_out_nodes" | "single_gallery";

export type AccountTierBySite = {
    gemini: "free" | "ai_plus" | "ai_pro" | "ai_ultra";
    flow: "free" | "ai_plus" | "ai_pro" | "ai_ultra_5x" | "ai_ultra_20x";
    doubao: "free" | "pro_standard" | "pro_plus" | "pro_max";
    libtv: "free" | "vip" | "svip";
};

export type AccountTier = AccountTierBySite[ChannelSiteId];

export type SessionHealthStatus = "unknown" | "logged_in" | "login_required" | "proxy_error";

export interface ChannelProfileSlot {
    profileId: string;
    site: ChannelSiteId;
    label: string;
    tier: AccountTier;
    health: SessionHealthStatus;
    lastActiveAt?: number;
}

export type ImageDownloadMode =
    | "native_1k"
    | "native_2k"
    | "native_4k"
    | "native_8k"
    | "upscale_2k"
    | "upscale_4k"
    | "upscale_8k";

export interface ChannelAssetItem {
    storageKey?: string;
    url?: string;
    filePath?: string;
    mimeType?: string;
    fileName?: string;
    isPreviewOnly?: boolean;
}

export interface ChannelGenerationSpec {
    site: ChannelSiteId;
    profileId?: string;
    modelId: string;
    aspectRatio?: string;
    resolution?: string;
    pixelSize?: string;
    downloadMode?: ImageDownloadMode;
    batchCount?: number;
    durationSec?: number; // -1 表示智能时长
    withAudio?: boolean;
    maxRefImages?: number;
    transparentPng?: boolean;
}

export interface ChannelNodeData {
    id: string;
    kind: ChannelNodeKind;
    title: string;
    position: { x: number; y: number };
    width: number;
    height: number;
    prompt: string;
    content?: string;
    asset?: ChannelAssetItem;
    spec: ChannelGenerationSpec;
    /** 保留从兔子画布复制过来时的原始 metadata，用于粘回兔子画布时无损还原 */
    rabbitMeta?: Record<string, unknown>;
}

export interface ChannelConnection {
    id: string;
    fromNodeId: string;
    toNodeId: string;
    toPort?: string;
}

export interface RabbitChannelRoundtripMeta {
    kind: ChannelNodeKind;
    spec: ChannelGenerationSpec;
    asset?: ChannelAssetItem;
}

export interface ChannelModelFeatureTierRule {
    whenResolutionIn?: string[];
    whenDownloadModeIn?: ImageDownloadMode[];
    whenDurationGt?: number;
    requiredTier: AccountTier;
    reason: string;
    downgrade: Partial<ChannelGenerationSpec>;
}

export interface ChannelModelDefinition {
    site: ChannelSiteId;
    kind: Exclude<ChannelNodeKind, "group">;
    modelId: string;
    label: string;
    isDefault?: boolean;
    resolutions?: string[];
    defaultResolution?: string;
    pixelSizeByResolution?: Record<string, string>;
    downloadModes?: ImageDownloadMode[];
    defaultDownloadMode?: ImageDownloadMode;
    aspectRatios?: string[];
    defaultAspectRatio?: string;
    durationsSec?: number[];
    durationRange?: { min: number; max: number; step?: number };
    defaultDurationSec?: number;
    supportsSmartDuration?: boolean;
    batchCounts?: number[];
    defaultBatchCount?: number;
    maxRefImages?: number;
    maxRefImagesByTier?: Partial<Record<AccountTier, number>>;
    supportsTransparentPng?: boolean;
    supportsAudio?: boolean;
    defaultWithAudio?: boolean;
    minTier: AccountTier;
    tierNote?: string;
    featureTierRules?: ChannelModelFeatureTierRule[];
}

export interface ChannelModelOverrideEntry extends Partial<Omit<ChannelModelDefinition, "site" | "kind" | "modelId">> {
    site: ChannelSiteId;
    kind: Exclude<ChannelNodeKind, "group">;
    modelId: string;
    removed?: boolean;
}

export interface ChannelModelOverrideFile {
    version: 1;
    updatedAt?: number;
    models: ChannelModelOverrideEntry[];
}

export interface TierEligibilityResult {
    eligible: boolean;
    requiredTier?: AccountTier;
    reason?: string;
    suggestedDowngrade?: Partial<ChannelGenerationSpec>;
}

export interface DetectedDropdownDiff {
    site: ChannelSiteId;
    kind: Exclude<ChannelNodeKind, "group">;
    hasChanges: boolean;
    addedModels: string[];
    addedResolutions: string[];
    addedRatios: string[];
    addedDurationsSec: number[];
}

export const UNIVERSAL_CLIPBOARD_ENVELOPE_TYPE = "blinkflow-universal-nodes-v1" as const;

export interface UniversalClipboardNode {
    sourceId: string;
    sourceType: string;
    channelKind?: ChannelNodeKind;
    title: string;
    relPos: { x: number; y: number };
    width: number;
    height: number;
    prompt?: string;
    content?: string;
    asset?: ChannelAssetItem;
    channelSpec?: ChannelGenerationSpec;
    rabbitMeta?: Record<string, unknown>;
}

export interface UniversalClipboardEdge {
    sourceId: string;
    fromNodeId: string;
    toNodeId: string;
    toPort?: string;
}

export interface UniversalClipboardEnvelopeV1 {
    type: typeof UNIVERSAL_CLIPBOARD_ENVELOPE_TYPE;
    version: 1;
    sourceCanvas: CanvasMode;
    copiedAt: number;
    bounds: { x: number; y: number; width: number; height: number };
    nodes: UniversalClipboardNode[];
    edges: UniversalClipboardEdge[];
}

export interface ChannelWebviewBounds {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface ChannelHealthChangedEvent {
    site: ChannelSiteId;
    profileId: string;
    health: SessionHealthStatus;
}

export interface ChannelDropdownDetectedEvent {
    site: ChannelSiteId;
    profileId: string;
    labels: string[];
}

export interface ChannelDownloadBatchEvent {
    site: ChannelSiteId;
    profileId: string;
    tabId: string;
    source: string;
    batchId?: string;
    batchIndex?: number;
    items: ChannelAssetItem[];
}

export interface ChannelUploadImageInput {
    fileName: string;
    mimeType: string;
    base64: string;
}

export interface ChannelUploadImagesResult {
    ok: boolean;
    uploaded: boolean;
    method?: "paste" | "drop" | "file_input" | "clipboard_fallback";
    count: number;
    copiedToClipboard?: boolean;
    reason?: string;
}

export interface ChannelWebviewBridgeAPI {
    getEngineInfo: () => Promise<{ engine: "webview2" | "electron"; profilesRoot: string; overridePath: string }>;
    openSite: (payload: {
        site: ChannelSiteId;
        profileId: string;
        url?: string;
        bounds?: ChannelWebviewBounds;
        visible?: boolean;
    }) => Promise<{ ok: boolean; tabId: string; engine: string; proxyPolicy: string }>;
    setLayout: (payload: {
        visible: boolean;
        site?: ChannelSiteId;
        profileId?: string;
        bounds?: ChannelWebviewBounds;
    }) => Promise<{ ok: boolean }>;
    navigate: (payload: { site: ChannelSiteId; profileId: string; url: string }) => Promise<{ ok: boolean }>;
    reload: (payload: { site: ChannelSiteId; profileId: string }) => Promise<{ ok: boolean }>;
    checkHealth: (payload: { site: ChannelSiteId; profileId: string }) => Promise<ChannelHealthChangedEvent>;
    captureVisibleDropdownOptions: (payload: {
        site: ChannelSiteId;
        profileId: string;
        kind?: Exclude<ChannelNodeKind, "group">;
    }) => Promise<{ site: ChannelSiteId; labels: string[] }>;
    fillPrompt: (payload: {
        site: ChannelSiteId;
        profileId: string;
        prompt: string;
        autoSubmit?: boolean;
    }) => Promise<{ ok: boolean; filled: boolean; submitted: boolean; reason?: string }>;
    uploadImages: (payload: {
        site: ChannelSiteId;
        profileId: string;
        images: ChannelUploadImageInput[];
    }) => Promise<ChannelUploadImagesResult>;
    readModelOverrides: () => Promise<ChannelModelOverrideFile | null>;
    writeModelOverrides: (data: ChannelModelOverrideFile) => Promise<{ ok: boolean; path: string }>;
    flushProfiles: () => Promise<{ ok: boolean }>;
    onHealthChanged: (handler: (payload: ChannelHealthChangedEvent) => void) => () => void;
    onDropdownDetected: (handler: (payload: ChannelDropdownDetectedEvent) => void) => () => void;
    onDownloadBatchCompleted: (handler: (payload: ChannelDownloadBatchEvent) => void) => () => void;
}

declare global {
    interface Window {
        channelWebview?: ChannelWebviewBridgeAPI;
    }
}
