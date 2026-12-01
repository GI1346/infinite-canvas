import { createCommonChatDriver } from "./chat-common";

export const deepseekDriver = createCommonChatDriver({
    siteId: "deepseek",
    inputSelectors: [
        'textarea#chat-input',
        'textarea[placeholder*="DeepSeek" i]',
        'textarea[placeholder*="发送消息"]',
        'div[contenteditable="true"][role="textbox"]',
        "textarea",
    ],
    sendButtonSelectors: [
        'div[role="button"][aria-label*="发送"]',
        'button[aria-label*="发送"]',
        'button[aria-label*="Send" i]',
        'button[type="submit"]',
    ],
    fileInputSelectors: ['input[type="file"]'],
    newChatSelectors: [
        'button[aria-label*="新对话"]',
        'a[href="/"]',
    ],
    newChatUrl: "https://chat.deepseek.com/",
    stopButtonSelectors: [
        'button[aria-label*="停止"]',
        'button[aria-label*="Stop" i]',
        'div[role="button"][aria-label*="停止"]',
        'div[role="button"][aria-label*="Stop" i]',
    ],
    assistantMessageSelectors: [
        '[class*="ds-message"]:has(.ds-markdown)',
        '.ds-markdown:not(.ds-think-content .ds-markdown)',
        '.ds-markdown',
        '[class*="assistant"] [class*="markdown"]',
        "article",
    ],
    thinkingBlockSelectors: [
        '.ds-think-content',
        '[class*="think-content"]',
        '[class*="reasoning"]',
        "details",
    ],
    generatedImageSelectors: [],
    loginIndicators: [
        'textarea#chat-input',
        'textarea[placeholder*="DeepSeek" i]',
        '[class*="user-avatar"]',
    ],
    loggedOutIndicators: [
        'button[class*="login"]',
        'input[type="password"]',
        'input[name="phone"]',
    ],
    modelModeTexts: {
        "deepseek-reasoner": ["深度思考", "deepthink"],
    },
});
