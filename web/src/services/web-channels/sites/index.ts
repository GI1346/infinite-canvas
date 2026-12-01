import type { WebSiteDriver, WebSiteId } from "../types";
import { chatgptDriver } from "./chatgpt";
import { deepseekDriver } from "./deepseek";
import { doubaoDriver } from "./doubao";
import { flowDriver } from "./flow";
import { geminiDriver } from "./gemini";
import { grokDriver } from "./grok";
import { yuanbaoDriver } from "./yuanbao";

const DRIVERS: Record<WebSiteId, WebSiteDriver> = {
    flow: flowDriver,
    doubao: doubaoDriver,
    deepseek: deepseekDriver,
    grok: grokDriver,
    chatgpt: chatgptDriver,
    gemini: geminiDriver,
    yuanbao: yuanbaoDriver,
};

export function getWebSiteDriver(siteId: WebSiteId): WebSiteDriver {
    return DRIVERS[siteId];
}
