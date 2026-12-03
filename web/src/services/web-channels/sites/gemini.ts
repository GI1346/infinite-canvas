import type { WebSiteScriptDriver } from "./chatgpt";
import {
    buildChatProbe,
    buildChatSiteRuntime,
    GEMINI_RESOLVE_IMAGE_ASSET_JS,
    type ChatSiteSpec,
} from "./chat-common";

export const GEMINI_SPEC: ChatSiteSpec = {
    name: "Gemini",
    editor: [
        'rich-textarea .ql-editor[contenteditable="true"]',
        '.ql-editor[contenteditable="true"]',
        '[contenteditable="true"][aria-label*="Gemini"]',
        '[contenteditable="true"][role="textbox"]',
    ],
    send: [
        "button.send-button",
        'button[aria-label="Send message"], button[aria-label="Send prompt"], button[data-test-id="send-button"]',
        'button[aria-label="发送消息"], button[aria-label="发送提示"]',
        'button[aria-label="发送"]',
        'button[aria-label*="发送"]',
    ],
    sendFallback: true,
    sendIgnore:
        "main menu|主菜单|microphone|麦克风|upload|上传|mode|模式|tools|工具|settings|设置|temporary|临时",
    busy: ['button[aria-label="Stop response"]', 'button[aria-label="停止回答"]'],
    stopText: "stop response|停止回答|停止生成",
    assistant: [
        "model-response",
        ".model-response-text",
        'div[id^="model-response-message-content"]',
    ],
    markdown: "message-content .markdown, .markdown",
    strip: "model-thoughts",
    imageHost: "googleusercontent[.]com|gstatic[.]com|google[.]com",
    signedOut: [
        'a[href*="accounts.google.com/ServiceLogin"]',
        'a[href*="accounts.google.com/v3/signin"]',
    ],
    signInText: "^(sign in|登录)$",
    attachLabel: "上传|upload|添加文件|add files",
};

export const GEMINI_UPGRADE_IMAGE_JS = `(src) => {
    if (!/googleusercontent[.]com/i.test(src)) return src;
    const eq = src.lastIndexOf('=');
    const slash = src.lastIndexOf('/');
    return (eq > slash ? src.slice(0, eq) : src) + '=s2048-rj';
  }`;

export const GEMINI_SCRIPT_DRIVER: WebSiteScriptDriver = {
    id: "gemini",
    strictTrusted: true,
    probe: `
      const probeBase = (() => { ${buildChatProbe(GEMINI_SPEC)} })();
      if (!probeBase.loggedIn) return probeBase;
      const memberEls = [...document.querySelectorAll('header *, [aria-label*="Ultra" i], [aria-label*="Pro" i], [class*="plan" i], [class*="upgrade" i], [class*="subscription" i]')]
        .filter(visibleEl);
      const hasProBadge = memberEls.some((el) => /google\s*ai\s*(?:pro|ultra)|gemini\s*advanced/i.test((el.textContent || el.getAttribute('aria-label') || '').trim()));
      const hasUpgradeCta = memberEls.some((el) => /升级|upgrade/i.test((el.textContent || el.getAttribute('aria-label') || '').trim()));
      return { ...probeBase, ...(hasProBadge && !hasUpgradeCta ? { isMember: true } : hasUpgradeCta ? { isMember: false } : {}) };
    `,
    runtime: buildChatSiteRuntime(GEMINI_SPEC, {
        upgradeImageUrlJs: GEMINI_UPGRADE_IMAGE_JS,
        resolveImageAssetJs: GEMINI_RESOLVE_IMAGE_ASSET_JS,
        prepareUploadJs: "if (cfg.kind === 'image') await selectGeminiImageMode(false, editor); else await configureChatSite(cfg, editor, false);",
        controlsJs: String.raw`
      const geminiImageNames = ['制作图片', '创建图片', '生成图片', '图像生成', 'Create image', 'Create images', 'Image generation', 'Imagen', '图片', 'Images'];
      const geminiControlsRoot = editor => chatComposer(editor) || controlRoot(editor);
      const geminiImageMode = (editor, expectedPrompt = "") => {
        const ed = chatEditor() || editor;
        if (!ed) return false;
        const text = compact(editorText(ed));
        if (text !== compact(expectedPrompt) && (geminiImageNames.some(name => text.startsWith(compact(name))) || text.includes('描述你的图片'))) return true;
        const root = geminiControlsRoot(ed);
        return Boolean(root && [...root.querySelectorAll('button, [role="button"]')].some(el =>
          visible(el) && !isChatAttachmentControl(el) && (/(?:取消选择|移除).*图片|(?:deselect|remove).*image/i.test(el.getAttribute('aria-label') || '') || compact(normText(el)) === '图片')));
      };
      const selectGeminiImageMode = async (verify, editor) => {
        if (geminiImageMode(editor)) { appendPromptAfterMode = true; return; }
        if (verify) configError('制作图片');
        const triggerNames = ['上传和工具', '工具', '更多工具', 'Tools', '添加文件、技能和连接器', '添加文件', '上传文件', '打开上传文件菜单', '打开“添加文件”菜单', 'Add files and tools', 'Add files', 'Upload files', 'Add', '+'];
        const findDirect = () => {
          const root = geminiControlsRoot(chatEditor() || editor);
          return root && [...root.querySelectorAll('button, [role="button"]')].find(el =>
            visible(el) && geminiImageNames.some(name => compact(normText(el)) === compact(name)));
        };
        const findTrigger = () => {
          const root = geminiControlsRoot(chatEditor() || editor);
          const byLabel = labelledButton(root, triggerNames)
            || [...document.querySelectorAll('button, [role="button"]')].find(el => visible(el)
              && triggerNames.some(name => {
                const text = compact(normText(el));
                const aria = compact(el.getAttribute('aria-label') || '');
                const key = compact(name);
                return key.length >= 2 ? (text.includes(key) || aria.includes(key)) : (text === key || aria === key);
              }));
          if (byLabel) return byLabel;
          return root && [...root.querySelectorAll('button, [role="button"]')].find(el => {
            if (!visible(el)) return false;
            const text = compact(normText(el));
            const box = el.getBoundingClientRect();
            return (text === '+' || text === 'add' || text === 'add_2' || /添加|上传|工具|add|plus|tool|upload/i.test((el.getAttribute('aria-label') || '') + ' ' + el.className))
              && box.width > 0 && box.width <= 60 && box.height <= 60;
          }) || null;
        };
        let direct = null;
        let trigger = null;
        for (let i = 0; i < 60; i++) {
          direct = findDirect();
          if (direct) break;
          trigger = findTrigger();
          if (trigger) break;
          await sleep(200);
        }
        const waitGeminiMode = async (ed) => {
          for (let i = 0; i < 60; i++) {
            if (geminiImageMode(ed)) return true;
            await sleep(100);
          }
          return false;
        };
        if (direct) {
          await pressControl(direct, '制作图片');
          if (!await waitGeminiMode(editor)) configError('制作图片');
          appendPromptAfterMode = true;
          return;
        }
        if (!trigger) configError('制作图片');
        await pressControl(trigger, '制作图片');
        await sleep(250);
        const option = await waitControl(() => [...document.querySelectorAll('button, [role="button"], [role^="menuitem"], [role="option"]')]
          .find(el => visible(el) && geminiImageNames.some(name => {
            const t = compact(normText(el));
            return t === compact(name) || t.startsWith(compact(name));
          })));
        if (!option) configError('制作图片');
        await pressControl(option, '制作图片');
        if (!await waitGeminiMode(editor)) {
          if (option.isConnected && visible(option) && option.getAttribute('aria-checked') !== 'true') {
            await pressControl(option, '制作图片');
            if (!await waitGeminiMode(editor)) configError('制作图片');
          } else {
            configError('制作图片');
          }
        }
        appendPromptAfterMode = true;
      };
      let geminiRatioPicked = '';
      let geminiFormatPicked = '';
      const selectGeminiFormat = async (cfg, editor, verify) => {
        const want = cfg.imageFormat === 'gif' ? 'GIF' : '图片';
        const aliases = cfg.imageFormat === 'gif' ? ['GIF', '动图'] : ['图片', 'Images', 'Image'];
        const formatTriggers = ['格式', 'Format', '图片', 'GIF'];
        const ed = chatEditor() || editor;
        const scopes = [geminiControlsRoot(ed), ed?.closest('input-area-v2, input-container, [class*="input-area" i], [class*="composer" i], form')?.parentElement, document].filter(Boolean);
        const findFormatBtn = () => {
          for (const scope of scopes) {
            const hit = buttons(scope).find(b => !b.closest('nav, aside, model-response') &&
              !isChatAttachmentControl(b) &&
              !/\d+:\d+|宽高比|aspect\s*ratio/i.test(words(b).join(' ')) &&
              (b.hasAttribute('aria-haspopup') || b.matches('[role="combobox"]') || b.querySelector('svg, mat-icon')) &&
              labelled(b, formatTriggers));
            if (hit) return hit;
          }
          return null;
        };
        const btn = findFormatBtn();
        if (!btn) return;
        if (labelled(btn, aliases) || (verify && geminiFormatPicked === want)) return;
        if (verify) configError('格式 ' + want);
        await pressControl(btn, '格式 ' + want);
        await sleep(180);
        const findFmtOpt = () => {
          const scan = [...document.querySelectorAll('.cdk-overlay-pane, [role="menu"], [role="listbox"], [popover], [class*="menu" i], [class*="dropdown" i]')].filter(visible);
          for (const scope of scan) {
            const cands = [...scope.querySelectorAll('[role^="menuitem"],[role="option"],[role="radio"],button,[role="button"],li,div[tabindex]')]
              .filter(el => visible(el) && el !== btn && !el.closest('nav, aside, model-response, [contenteditable="true"]'));
            const hit = cands.find(el => labelled(el, aliases));
            if (hit) return hit;
          }
          return null;
        };
        const opt = await waitControl(findFmtOpt, 8);
        if (!opt) { await tEscape().catch(() => {}); configError('格式 ' + want); }
        await pressControl(opt, '格式 ' + want);
        geminiFormatPicked = want;
        await waitControl(() => labelled(findFormatBtn(), aliases) || !opt.isConnected || !visible(opt), 8);
      };
      const selectGeminiRatio = async (cfg, editor, verify) => {
        const want = cfg.ratio && cfg.ratio !== 'Auto' ? cfg.ratio : '';
        if (!want) { useCleanBasePrompt = true; return; }
        const ratioNames = ['宽高比', 'Aspect ratio', '画面比例', '比例'];
        const ratioRe = new RegExp('(?:^|[^0-9])' + escRe(want) + '(?:$|[^0-9])', 'i');
        const anyRatioRe = /(?:^|[^0-9])(?:1:1|9:16|3:4|4:3|16:9)(?:$|[^0-9])/i;
        const findRatioBtn = () => {
          const ed = chatEditor() || editor;
          const scopes = [
            geminiControlsRoot(ed),
            ed?.closest('input-area-v2, input-container, [class*="input-area" i], [class*="composer" i], form')?.parentElement,
            document,
          ].filter(Boolean);
          for (const scope of scopes) {
            const exact = labelledButton(scope, ratioNames);
            if (exact && !exact.closest('nav, aside, model-response') && !/^(?:图片|images?|gif|格式)$/i.test(normText(exact))) return exact;
            const fuzzy = buttons(scope).find(b => !b.closest('nav, aside, model-response') &&
              !isChatAttachmentControl(b) &&
              !/^(?:图片|images?|gif|格式)$/i.test(normText(b)) &&
              (ratioRe.test(words(b).join(' ')) || anyRatioRe.test(words(b).join(' ')) || ratioNames.some(n => compact(words(b).join(' ')).includes(compact(n)))));
            if (fuzzy) return fuzzy;
          }
          return null;
        };
        const btn = await waitControl(findRatioBtn, 16);
        if (!btn) configError('宽高比 ' + want);
        const btnSelected = b => Boolean(b && (labelled(b, [want]) || ratioRe.test(words(b).join(' '))));
        if (btnSelected(btn) || (verify && geminiRatioPicked === want)) { useCleanBasePrompt = true; return; }
        if (verify) configError('宽高比 ' + want);
        await pressControl(btn, '宽高比');
        await sleep(180);
        const findRatioOption = () => {
          const overlayScopes = [...document.querySelectorAll('.cdk-overlay-pane, [role="menu"], [role="listbox"], [popover], [class*="menu" i], [class*="dropdown" i]')].filter(visible);
          const scan = overlayScopes.length ? overlayScopes : [document];
          const itemSel = '[role^="menuitem"],[role="option"],[role="radio"],button,[role="button"],li,div[tabindex]';
          for (const scope of scan) {
            const cands = [...scope.querySelectorAll(itemSel)]
              .filter(el => visible(el) && el !== btn && !el.closest('nav, aside, model-response, [contenteditable="true"]'));
            const match = cands.filter(el => labelled(el, [want]) || ratioRe.test(words(el).join(' ')))
              .sort((a, b) => normText(a).length - normText(b).length);
            if (match.length) return match[0];
            const plain = [...scope.querySelectorAll('div, span')]
              .filter(el => visible(el) && el !== btn && !el.querySelector(itemSel) && ratioRe.test(normText(el)))
              .sort((a, b) => normText(a).length - normText(b).length)[0];
            if (plain) return plain;
          }
          return null;
        };
        const item = await waitControl(findRatioOption, 12);
        if (!item) { await tEscape().catch(() => {}); configError('宽高比 ' + want); }
        await pressControl(item, '宽高比 ' + want);
        geminiRatioPicked = want;
        useCleanBasePrompt = true;
        await waitControl(() => btnSelected(findRatioBtn()) || !item.isConnected || !visible(item), 10);
      };
      const configureChatSite = async (cfg, editor, verify) => {
        if (cfg.kind !== 'image') {
          if (geminiImageMode(editor, cfg.prompt)) {
            if (verify) configError('对话模式');
            const root = geminiControlsRoot(chatEditor() || editor);
            const exit = root && [...root.querySelectorAll('button, [role="button"]')].find(el => visible(el) && /(?:取消选择|移除).*图片|(?:deselect|remove).*image/i.test(el.getAttribute('aria-label') || '') && !isChatAttachmentControl(el));
            if (exit) await pressControl(exit, '对话模式');
            if (!await waitControl(() => !geminiImageMode(editor, cfg.prompt))) configError('对话模式');
          }
          return;
        }
        await selectGeminiImageMode(verify, editor);
        await selectGeminiFormat(cfg, editor, verify);
        await selectGeminiRatio(cfg, editor, verify);
      };
    `,
    }),
};
