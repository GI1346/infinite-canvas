import { createCommonChatDriver } from "./chat-common";

export const grokDriver = createCommonChatDriver({
    siteId: "grok",
    inputSelectors: [
        'textarea[aria-label*="Ask" i]',
        'textarea[placeholder*="Ask" i]',
        'div[contenteditable="true"].ProseMirror',
        'div[contenteditable="true"][role="textbox"]',
        'div[contenteditable="true"]',
        "textarea",
    ],
    sendButtonSelectors: [
        'button[data-testid="chat-submit"]',
        'button[aria-label*="Submit" i]',
        'button[aria-label*="Send" i]',
        'button[aria-label*="发送"]',
        'button[type="submit"]',
    ],
    fileInputSelectors: ['input[type="file"][accept*="image"]', 'input[type="file"]'],
    attachTriggerSelectors: ['button[aria-label*="Attach" i]', 'button[aria-label*="Upload" i]', 'button[data-testid="attach-button"]'],
    newChatSelectors: ['a[href="/"]', 'button[aria-label*="New chat" i]', 'button[aria-label*="新建聊天"]'],
    newChatUrl: "https://grok.com/",
    stopButtonSelectors: [
        'button[aria-label*="Stop" i]',
        'button[aria-label*="Cancel" i]',
        'button[aria-label*="停止"]',
        'button[aria-label*="取消"]',
    ],
    assistantMessageSelectors: [
        '.response-content-markdown',
        '[class*="response-content"]',
        '[class*="message-bubble"]',
        '[data-testid*="response"]',
        '[role="article"]',
        'main .prose',
        "article",
    ],
    thinkingBlockSelectors: [
        '[class*="thought"]',
        '[class*="reasoning"]',
        "details",
    ],
    generatedImageSelectors: [
        'img[src*="imagine"]',
        'img[src*="x.ai"]',
        'img[alt*="Generated" i]',
    ],
    loginIndicators: [
        'button[aria-label*="Account" i]',
        'button[aria-label*="Profile" i]',
        'img[alt*="profile" i]',
    ],
    loggedOutIndicators: [
        'a[href*="/sign-in"]',
        'button[aria-label*="Sign in" i]',
    ],
    modelModeTexts: {
        "grok-3-think": ["think", "深度思考"],
    },
    imagePromptPrefix: "Generate an image: ",
});
