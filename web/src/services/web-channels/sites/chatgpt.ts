import { createCommonChatDriver } from "./chat-common";

export const chatgptDriver = createCommonChatDriver({
    siteId: "chatgpt",
    inputSelectors: [
        '#prompt-textarea',
        'div#prompt-textarea[contenteditable="true"]',
        'textarea[name="prompt-textarea"]',
        'div[contenteditable="true"][role="textbox"]',
    ],
    sendButtonSelectors: [
        'button[data-testid="send-button"]',
        'button[aria-label*="Send" i]',
        'button[aria-label*="发送"]',
    ],
    fileInputSelectors: ['input[type="file"][accept*="image"]', 'input[type="file"]'],
    attachTriggerSelectors: [
        'button[aria-label*="Attach" i]',
        'button[aria-label*="Upload" i]',
        'button[data-testid="composer-plus-btn"]',
    ],
    newChatSelectors: [
        'a[data-testid="create-new-chat-button"]',
        'button[aria-label*="New chat" i]',
        'button[aria-label*="新聊天"]',
    ],
    newChatUrl: "https://chatgpt.com/",
    stopButtonSelectors: [
        'button[data-testid="stop-button"]',
        'button[data-testid*="stop"]',
        'button[aria-label*="Stop" i]',
        'button[aria-label*="停止"]',
    ],
    assistantMessageSelectors: [
        'article[data-testid*="conversation-turn"]',
        '[data-message-author-role="assistant"]',
        '[data-testid="chatgpt-writing-block"]',
        '[class*="writing-block"]',
        '[class*="agent-turn"]',
        'main .markdown',
    ],
    thinkingBlockSelectors: [
        '[class*="thought"]',
        '[data-testid*="reasoning"]',
        '[data-testid*="thought"]',
        "details",
    ],
    generatedImageSelectors: [
        '[data-message-author-role="assistant"] img',
        'img[alt*="Generated image" i]',
        'img[src*="oaiusercontent.com"]',
        'img[src*="images.openai.com"]',
        'img[src*="estuary"]',
        'main img',
    ],
    loginIndicators: [
        'button[data-testid="profile-button"]',
        'img[alt="User"]',
        'a[data-testid="create-new-chat-button"]',
    ],
    loggedOutIndicators: [
        'button[data-testid="login-button"]',
        'a[href*="/auth/login"]',
    ],
    modelModeTexts: {
        "gpt-web-thinking": ["think", "thinking", "深度思考"],
    },
    imagePromptPrefix: "Please generate an image directly: ",
});
