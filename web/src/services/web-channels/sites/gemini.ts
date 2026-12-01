import { createCommonChatDriver } from "./chat-common";

export const geminiDriver = createCommonChatDriver({
    siteId: "gemini",
    inputSelectors: [
        '.ql-editor[contenteditable="true"]',
        'rich-textarea [contenteditable="true"]',
        'div[contenteditable="true"][role="textbox"]',
        'textarea[aria-label*="prompt" i]',
    ],
    sendButtonSelectors: [
        'button.send-button',
        'button[aria-label*="Send" i]',
        'button[aria-label*="发送"]',
        'button[mattooltip*="Send" i]',
    ],
    fileInputSelectors: ['input[type="file"][accept*="image"]', 'input[type="file"]'],
    attachTriggerSelectors: [
        'button[aria-label*="Upload" i]',
        'button[aria-label*="Add files" i]',
        'button[aria-label*="上传"]',
    ],
    newChatSelectors: [
        'a[href="/app"]',
        'button[aria-label*="New chat" i]',
        'button[aria-label*="发起新对话"]',
    ],
    newChatUrl: "https://gemini.google.com/app",
    stopButtonSelectors: [
        'button[aria-label*="Stop" i]',
        'button[aria-label*="停止"]',
        'button.stop-button',
        '[data-test-id*="stop"]',
    ],
    assistantMessageSelectors: [
        'model-response',
        'model-response .response-content',
        'model-response .markdown',
        '.model-response-text',
    ],
    thinkingBlockSelectors: [
        'model-thoughts',
        '.thoughts-container',
        '.thoughts-wrapper',
        '[data-test-id="model-thoughts"]',
        'thinking-overlay',
        'user-query',
        'message-actions',
        'tts-control',
        'response-footer',
        "details",
    ],
    generatedImageSelectors: [
        'generated-image img',
        'single-image img',
        'model-response img',
        'img[src*="googleusercontent.com"]',
        'img[src^="blob:https://gemini.google.com/"]',
    ],
    loginIndicators: [
        'a[aria-label*="Google Account" i]',
        'button[aria-label*="Google Account" i]',
        'img[src*="googleusercontent.com/a/"]',
    ],
    loggedOutIndicators: [
        'a[href*="accounts.google.com/ServiceLogin"]',
        'a[href*="accounts.google.com/v3/signin"]',
        'button[aria-label*="Sign in" i]',
    ],
    modelModeTexts: {},
    imagePromptPrefix: "Generate an image: ",
    preferNativeDownload: true,
});
