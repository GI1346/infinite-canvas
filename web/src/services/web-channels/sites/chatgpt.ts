import type { WebSiteId } from "../types";
import {
    buildChatProbe,
    buildChatSiteRuntime,
    CHATGPT_RESOLVE_IMAGE_ASSET_JS,
    type ChatSiteSpec,
} from "./chat-common";

export interface WebSiteScriptDriver {
    id: WebSiteId;
    strictTrusted: boolean;
    probe: string;
    runtime: string;
    legacyHelpers?: boolean;
}

export const CHATGPT_SPEC: ChatSiteSpec = {
    name: "ChatGPT",
    editor: [
        '#prompt-textarea[contenteditable="true"]',
        '[data-testid="prompt-textarea"]',
        "#prompt-textarea",
        'form [contenteditable="true"][role="textbox"]',
    ],
    send: [
        'button[data-testid="send-button"]',
        "#composer-submit-button",
        'button[aria-label*="Send" i]',
        'button[aria-label*="发送"]',
        'form button[type="submit"]',
    ],
    sendFallback: true,
    sendIgnore: "attach|添加|upload|上传|voice|语音|dictate|听写|mic|麦克风|think|思考|search|搜索|plus|more|更多",
    busy: ['button[data-testid="stop-button"]'],
    stopText: "^(stop streaming|stop generating|停止流式传输|停止生成)$",
    assistant: [
        '[data-message-author-role="assistant"], [data-turn="assistant"]',
        '[data-message-id]:not([data-message-author-role="user"]):not([data-turn="user"])',
        '[data-testid="chatgpt-writing-block"], [class*="writing-block"]',
        'section[data-testid^="conversation-turn"], article[data-testid^="conversation-turn"]',
    ],
    markdown:
        '.markdown, .prose, [class*="markdown"], [data-testid*="canvas"] .ProseMirror, .cm-content, [data-testid="chatgpt-writing-block"], [class*="writing-block"]',
    strip: '.sr-only, [class~="visually-hidden"], [data-testid="copy-turn-action-button"]',
    turn: 'article, section[data-testid^="conversation-turn"], [data-testid^="conversation-turn"]',
    imageHost: "oaiusercontent[.]com|chatgpt[.]com/backend-api|openai|images[.]openai[.]com",
    signedOut: ['[data-testid="login-button"]'],
    signInText: "^(log in|登录|sign up for free|免费注册)$",
    errorText: "reached our limit|you've hit|limit for image|达到.{0,8}限制",
    attachLabel: "attach|添加照片|add photos|附件|上传",
};

export const CHATGPT_SCRIPT_DRIVER: WebSiteScriptDriver = {
    id: "chatgpt",
    strictTrusted: false,
    probe: buildChatProbe(CHATGPT_SPEC),
    runtime: buildChatSiteRuntime(CHATGPT_SPEC, {
        resolveImageAssetJs: CHATGPT_RESOLVE_IMAGE_ASSET_JS,
        prepareUploadJs: "if (cfg.kind === 'image') await selectChatgptImageMode(false, editor, cfg); else await configureChatSite(cfg, editor, false);",
        controlsJs: String.raw`
      let hadRatioPicker = false;
      let chatgptConfiguredModel = '';
      const chatgptImageNames = ['创建图像', '创建图片', '生成图片', '图像生成', 'Create image', 'Create images', 'Image generation'];
      const chatgptImageMenuNames = [...chatgptImageNames, '图片', '图像', 'Images'];
      const chatgptModelAliases = (modelId, modelLabel) => {
        if (modelId === 'chat-instant') return ['Instant', '快速', 'ChatGPT 5 Instant', 'GPT-5 Instant', 'Instant'];
        if (modelId === 'chat-thinking') return ['Thinking', '深度思考', '思考', 'ChatGPT 5 Thinking', 'GPT-5 Thinking', 'Thinking'];
        if (modelId === 'gpt-4o') return ['GPT-4o', '4o'];
        return [modelLabel || 'Auto', 'Auto', '自动', 'ChatGPT 5', 'ChatGPT-5', 'GPT-5'];
      };
      const chatgptSwitcher = () => {
        const direct = [...document.querySelectorAll('[data-testid="model-switcher-dropdown-button"], [data-testid*="model-switcher" i], button[aria-label*="model" i], button[aria-label*="模型" i]')]
          .find(el => visible(el) && !el.closest('nav, aside, [role="dialog"]'));
        if (direct) return direct;
        return [...document.querySelectorAll('button, [role="button"]')]
          .find(el => visible(el) && !el.closest('nav, aside, [role="dialog"]') &&
            !isChatAttachmentControl(el) &&
            /^(?:chatgpt|gpt-?4o|gpt-?5|auto|instant|thinking)(?:\b|\s|$)/i.test(normText(el)) &&
            (el.getAttribute('aria-haspopup') || el.querySelector('svg') || /model/i.test(el.getAttribute('aria-label') || '')));
      };
      const selectChatgptChatModel = async (cfg, verify) => {
        const id = cfg.modelId || 'chat';
        const want = chatgptModelAliases(id, cfg.modelLabel);
        const btn = chatgptSwitcher();
        if (!btn) {
          if (id === 'chat') return;
          configError(cfg.modelLabel || want[0]);
        }
        const otherAliases = ['chat', 'chat-instant', 'chat-thinking', 'gpt-4o']
          .filter(k => k !== id)
          .flatMap(k => chatgptModelAliases(k, ''));
        const btnMatchesTarget = b => labelled(b, want) && (!labelled(b, otherAliases) || compact(normText(b)).includes(compact(want[0])));
        const btnConflicts = b => otherAliases.some(a => compact(normText(b)).includes(compact(a))) && !btnMatchesTarget(b);
        if (verify) {
          if (btnConflicts(btn)) configError(cfg.modelLabel || want[0]);
          if (btnMatchesTarget(btn) || chatgptConfiguredModel === id) return;
          if (id === 'chat' && !labelled(btn, otherAliases)) return;
          configError(cfg.modelLabel || want[0]);
        }
        if (btnMatchesTarget(btn)) { chatgptConfiguredModel = id; return; }
        await pressControl(btn, cfg.modelLabel || want[0]);
        await sleep(180);
        const findOption = () => {
          const all = [...menus(), ...document.querySelectorAll('[role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [popover]')]
            .filter(visible)
            .flatMap(m => [...m.querySelectorAll('[role^="menuitem"], [role="option"], button, [role="button"]')])
            .filter(visible);
          const notConflictingAuto = (el) => id === 'chat' || !/^auto(?:\b|$)/i.test(normText(el).trim());
          return all.find(el => notConflictingAuto(el) && (labelled(el, want) || want.some(v => compact(normText(el)) === compact(v))))
            || all.find(el => notConflictingAuto(el) && want.some(v => compact(normText(el)).startsWith(compact(v))))
            || all.find(el => notConflictingAuto(el) && want.some(v => compact(v).length >= 3 && compact(normText(el)).includes(compact(v))))
            || null;
        };
        let opt = await waitControl(findOption, 8);
        if (!opt && id === 'gpt-4o') {
          const legacyRow = [...menus(), ...document.querySelectorAll('[role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [popover]')]
            .filter(visible)
            .flatMap(m => [...m.querySelectorAll('[role^="menuitem"], [role="option"], button, [role="button"]')])
            .find(el => visible(el) && /legacy|传统模型|更多模型|more\s*models/i.test(normText(el)));
          if (legacyRow) {
            await pressControl(legacyRow, 'Legacy models');
            await sleep(180);
            opt = await waitControl(findOption, 8);
          }
        }
        if (!opt) { await tEscape().catch(() => {}); configError(cfg.modelLabel || want[0]); }
        await pressControl(opt, cfg.modelLabel || want[0]);
        chatgptConfiguredModel = id;
        await waitControl(() => btnMatchesTarget(chatgptSwitcher()) || !menus().length, 8);
        if (menus().length) await tEscape().catch(() => {});
      };
      const chatgptImageChip = editor => {
        const ed = chatEditor() || editor;
        const root = ed && controlRoot(ed);
        const candidates = root ? [...root.querySelectorAll('button,[role="button"],[data-state],[aria-pressed],[data-testid*="tool-pill" i],[class*="pill" i],[class*="chip" i]')] : [];
        return candidates.filter(el => visible(el) && !isChatAttachmentControl(el) && !el.closest(menuSelector)).find(el => {
          const aria = el.getAttribute('aria-label') || '';
          const title = el.getAttribute('title') || '';
          if (/(?:移除|取消(?:选择)?|退出).{0,8}(?:图像|图片)|(?:remove|deselect|exit).{0,12}image/i.test(aria + ' ' + title)) return true;
          const image = labelled(el, chatgptImageMenuNames) || chatgptImageMenuNames.some(name => compact(normText(el)).replace(/[x×✕]$/, '') === compact(name));
          return image && (active(el) || el.matches('[data-testid*="tool-pill" i],[class*="pill" i],[class*="chip" i]') || /[×✕]$/.test(normText(el)) || Boolean(el.querySelector('button[aria-label*="remove" i],button[aria-label*="取消"],svg[data-icon="x"]')));
        }) || null;
      };
      const chatgptImageMode = (editor, expectedPrompt = '') => {
        if (/^\/images(?:\/|$)/.test(location.pathname)) return true;
        const ed = chatEditor() || editor;
        return Boolean(chatgptImageChip(ed) || ed && compact(editorText(ed)) !== compact(expectedPrompt) && chatgptImageNames.some(name => compact(editorText(ed)).startsWith(compact(name))));
      };
      const selectChatgptImageMode = async (verify, editor, cfgObj) => {
        const curEd = chatEditor() || editor;
        const expectedPrompt = cfgObj && cfgObj.prompt ? cfgObj.prompt : '';
        if (!verify && curEd && compact(editorText(curEd))) {
          const curTxt = compact(editorText(curEd));
          const expectedCompact = compact(expectedPrompt);
          const isOnlyChip = chatgptImageNames.some(name => compact(name) === curTxt);
          const dupPrompt = expectedCompact && curTxt.includes(expectedCompact) && curTxt.indexOf(expectedCompact) !== curTxt.lastIndexOf(expectedCompact);
          if (!isOnlyChip && (!expectedCompact || !curTxt.includes(expectedCompact) || dupPrompt)) {
            await tClick(curEd);
            await sleep(100);
            if (typeof nativeCall === 'function') await nativeCall({ kind: 'clear' }, 5000);
            else await tTypeInto(curEd, '', false);
            await sleep(120);
          }
        }
        if (chatgptImageMode(editor)) { appendPromptAfterMode = true; return; }
        if (verify) configError('图像模式');
        const root = controlRoot(chatEditor() || editor);
        const named = el => visible(el) && !isChatAttachmentControl(el) && startsWithChoice(el, chatgptImageMenuNames);
        const findAction = scope => scope ? [...scope.querySelectorAll('button, [role="button"], [role^="menuitem"], [role="option"]')].find(el => named(el) && !el.closest('nav,aside') && !/添加|上传|attach|upload/i.test(el.getAttribute('aria-label') || '')) : null;
        const overlayMenus = () => [...menus(), ...document.querySelectorAll('[data-composer-overlay-floating-ui="true"], .composer-home-top-menu')].filter(visible);
        const menuAction = () => menuRow(overlayMenus(), named);
        let action = menuAction() || findAction(root);
        let tools = null;
        if (!action && root) {
          tools = currentPicker(root, ['工具', '更多工具', 'Tools', '添加', 'Add', '添加文件', '添加文件等', '添加文件等内容', 'Add files'])
            || [...root.querySelectorAll('button, [role="button"]')].find(el =>
              visible(el) && (
                el.getAttribute('data-testid') === 'composer-plus-btn' ||
                compact(normText(el)) === '+' ||
                /plus|add|attach|工具|添加/i.test((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('data-testid') || ''))
              ) && !/send|voice|mic|语音|发送/i.test((el.getAttribute('aria-label') || '') + ' ' + normText(el)));
          if (tools) {
            await pressControl(tools, '图像模式');
            action = await waitControl(() => menuAction() || menuRow(overlayMenus(), el => labelled(el, ['更多', '更多工具', 'More', 'More tools'])));
            if (action && !named(action)) {
              await tMove(action).catch(() => {});
              const more = action;
              action = await waitControl(menuAction, 6);
              if (!action) { await pressControl(more, '更多工具'); action = await waitControl(menuAction); }
            }
            if (!action && overlayMenus().length) await tEscape();
          }
        }
        if (!action && [...document.querySelectorAll('a[href="/images"],a[href="/images/"]')].some(visible)) {
          // The link can replace the whole document. Let the host navigate before sending any prompt.
          throw Object.assign(new Error('打开 ChatGPT 图像页面'), { chatgptImagesPage: true });
        }
        if (!action) configError('图像模式');
        const actionTxt = normText(action);
        if (/还可生成\s*0\s*张|0\s*images?\s*(?:left|remaining)|limit\s*reached|已达.{0,6}上限/i.test(actionTxt) || action.disabled || action.getAttribute('aria-disabled') === 'true') {
          await tEscape().catch(() => {});
          throw new Error('ChatGPT 图像生成额度已用完（' + (actionTxt.replace(/^创建图像\s*/, '') || '请稍后重试') + '），请稍后重试或切换账号');
        }
        await pressControl(action, '图像模式');
        if (!await waitControl(() => chatgptImageMode(editor))) configError('图像模式');
        appendPromptAfterMode = true;
      };
      const configureChatSite = async (cfg, editor, verify) => {
        if (cfg.kind !== 'image') {
          if (chatgptImageMode(editor, cfg.prompt)) {
            if (verify) configError('对话模式');
            const chip = chatgptImageChip(editor);
            const exitBtn = chip?.querySelector('button,[role="button"]') || chip;
            if (exitBtn) await pressControl(exitBtn, '对话模式');
            if (!await waitControl(() => !chatgptImageMode(editor, cfg.prompt))) configError('对话模式');
          }
          await selectChatgptChatModel(cfg, verify);
          return;
        }
        await selectChatgptImageMode(verify, editor, cfg);
        if (!cfg.ratio) { useCleanBasePrompt = true; return; }
        const names = ['Aspect ratio', '画面比例', '宽高比', '比例'];
        const root = () => controlRoot(chatEditor() || editor);
        const group = () => configGroup(root(), names);
        if (currentPicker(root(), names) || group()) hadRatioPicker = true;
        await pickerValue({root, names, values:[cfg.ratio], group, verify, optional: !hadRatioPicker});
        if (hadRatioPicker) useCleanBasePrompt = true;
      };
    `,
    }),
};
