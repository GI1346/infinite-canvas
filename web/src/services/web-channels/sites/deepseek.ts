import type { WebSiteScriptDriver } from "./chatgpt";
import { buildChatSiteRuntime, type ChatSiteSpec } from "./chat-common";
import { DEEPSEEK_ACCOUNT_ROOTS, DEEPSEEK_PROFILE_ROWS } from "./account-probe";
import { DEEPSEEK_HISTORY_ROWS } from "./daily-session";

export const DEEPSEEK_SPEC: ChatSiteSpec = {
    name: "DeepSeek",
    editor: [
        "textarea#chat-input",
        'textarea[name="search"]',
        'textarea[placeholder*="DeepSeek"]',
        'textarea[placeholder*="发送消息"]',
        "textarea",
        '[role="textbox"][contenteditable="true"]',
    ],
    send: [
        '[role="button"].ds-button--primary.ds-button--filled.ds-button--circle',
        "button.ds-button--primary.ds-button--filled.ds-button--circle",
        "div.ds-icon-button._7436101",
    ],
    sendFallback: true,
    sendIgnore: "深度思考|DeepThink|联网搜索|智能搜索|Search|附件|上传|attach|upload",
    busy: [".ds-message-loading"],
    stopText: "^(stop|停止|停止生成)$",
    assistant: [
        ".ds-message .ds-markdown:not(.ds-think-content .ds-markdown)",
        ".ds-markdown.ds-assistant-message-main-content",
        ".ds-markdown",
    ],
    strip: ".ds-think-content",
    signInText: "^(登录|log in|sign in)$",
    errorText: "服务器繁忙|server is busy|rate limit",
    attachLabel: "附件|上传|attach|upload",
};

const DEEPSEEK_PROBE = String.raw`
  const visible = el => {
    const st = window.getComputedStyle(el);
    return visibleEl(el) && st.display !== 'none' && st.visibility !== 'hidden' && st.visibility !== 'collapse' && Number(st.opacity || 1) > 0;
  };
  const inMessage = el => Boolean(el.closest('.ds-message,.ds-markdown,[data-message-author-role]'));
  const anyVisible = selector => [...document.querySelectorAll(selector)].some(el => visible(el) && !inMessage(el));
  const loginRoute = /(?:^|\/)(?:sign[_-]?in|sign[_-]?up|login|register|auth)(?:\/|$)/i.test(path);
  const loginGate = [...document.querySelectorAll('a,button,[role="button"]')].some(el => {
    if (!visible(el) || inMessage(el)) return false;
    const text = (el.textContent || '').trim();
    const label = (el.getAttribute('aria-label') || '').trim();
    return el.matches('a[href*="/sign_in"],a[href*="/login"],button[data-testid*="login" i]') || /^(?:登录|注册|登录\s*[/／]\s*注册|立即登录|log in|sign in|sign up)$/i.test(text) || /^(?:登录|log in|sign in)$/i.test(label);
  });
  if (loginRoute || anyVisible('input[type="password"]') || loginGate) {
    return { loggedIn: false, status: 'logged-out', reason: 'DeepSeek 尚未登录，请在项目浏览器中完成登录。' };
  }
  if (document.readyState === 'loading') return { loggedIn: false, status: 'unknown', reason: 'DeepSeek 页面正在加载，请稍后检测。' };
  const account = anyVisible(${JSON.stringify(DEEPSEEK_ACCOUNT_ROOTS)});
  const history = anyVisible(${JSON.stringify(DEEPSEEK_HISTORY_ROWS)});
  const composer = [...document.querySelectorAll(${JSON.stringify(DEEPSEEK_SPEC.editor.join(","))})].some(el => visible(el) && !el.disabled && !el.readOnly && el.getAttribute('aria-disabled') !== 'true');
  const outsideUi = el => !inMessage(el) && !el.closest('form,textarea,[contenteditable="true"]');
  const textOf = el => (el.textContent || '').replace(/\s+/g, ' ').trim();
  const hasNewChatBtn = [...document.querySelectorAll('a,button,[role="button"],[tabindex],div,span')].some(el =>
    visible(el) && outsideUi(el) && el.getBoundingClientRect().left < 380 && el.getBoundingClientRect().width <= 380 &&
    /^(?:开启新对话|新对话|新建对话|new chat)$/i.test(textOf(el) || (el.getAttribute('aria-label') || '').trim()));
  const hasTimeGroups = [...document.querySelectorAll('div,span,p,h2,h3,h4')].some(el => {
    if (!visible(el) || !outsideUi(el) || el.children.length > 0) return false;
    const r = el.getBoundingClientRect();
    return r.left < 380 && /^(?:今天|昨天|7\s*天内|30\s*天内|Today|Yesterday|Previous\s*(?:7|30)\s*Days?|\d{4}[-/年]\d{1,2})$/i.test(textOf(el));
  });
  const hasProfile = account || ${DEEPSEEK_PROFILE_ROWS}.length > 0;
  if ((hasProfile && (composer || history)) || (composer && (history || hasTimeGroups && hasNewChatBtn))) return { loggedIn: true };
  return { loggedIn: false, status: 'unknown', reason: '尚未确认 DeepSeek 登录态，请在对话页等待账号信息加载后重新检测。' };
`;

const DEEPSEEK_CONTROLS = String.raw`
  const configureChatSite = async (cfg, editor, verify) => {
    for (const [names, want, optional] of [
      [['深度思考', 'DeepThink', 'DeepThink (R1)'], cfg.deepThinking ?? cfg.modelId === 'chat-thinking', false],
      [['智能搜索', '联网搜索', '搜索', 'Search', 'Web search'], cfg.smartSearch ?? false, !(cfg.smartSearch ?? false)],
    ]) {
      const control = () => labelledButton(controlRoot(chatEditor() || editor), names);
      const btn = optional ? (control() || await waitControl(control, 4)) : await waitControl(control);
      if (!btn) {
        if (optional && !want) continue;
        configError(names[0]);
      }
      const state = () => {
        const item = control();
        if (!item) return null;
        return active(item) ? true : false;
      };
      if (state() === want) continue;
      if (verify) configError(names[0]);
      await pressControl(btn, names[0]);
      if (!await waitControl(() => state() === want)) configError(names[0]);
    }
  };
`;

export const DEEPSEEK_SCRIPT_DRIVER: WebSiteScriptDriver = {
    id: "deepseek",
    strictTrusted: false,
    probe: DEEPSEEK_PROBE,
    runtime: buildChatSiteRuntime(DEEPSEEK_SPEC, { controlsJs: DEEPSEEK_CONTROLS }),
};
