import type { WebSiteId } from "../types";
import { CHATGPT_SCRIPT_DRIVER, type WebSiteScriptDriver } from "./chatgpt";
import { DEEPSEEK_SCRIPT_DRIVER } from "./deepseek";
import { DOUBAO_SCRIPT_DRIVER } from "./doubao";
import { FLOW_SCRIPT_DRIVER, FLOW_UNUSUAL_ACTIVITY_CODE } from "./flow";
import { GEMINI_SCRIPT_DRIVER } from "./gemini";
import { GROK_SCRIPT_DRIVER } from "./grok";
import { YUANBAO_SCRIPT_DRIVER, YUANBAO_STALE_BUNDLE_CODE } from "./yuanbao";

export type { WebSiteScriptDriver };
export { FLOW_UNUSUAL_ACTIVITY_CODE, YUANBAO_STALE_BUNDLE_CODE };

const DRIVERS: Record<WebSiteId, WebSiteScriptDriver> = {
    flow: FLOW_SCRIPT_DRIVER,
    doubao: DOUBAO_SCRIPT_DRIVER,
    gemini: GEMINI_SCRIPT_DRIVER,
    deepseek: DEEPSEEK_SCRIPT_DRIVER,
    grok: GROK_SCRIPT_DRIVER,
    chatgpt: CHATGPT_SCRIPT_DRIVER,
    yuanbao: YUANBAO_SCRIPT_DRIVER,
};

export function getWebSiteScriptDriver(siteId: WebSiteId): WebSiteScriptDriver {
    return DRIVERS[siteId];
}
