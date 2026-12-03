import type { WebSiteScriptDriver } from "./chatgpt";
import {
    buildChatProbe,
    buildChatSiteRuntime,
    YUANBAO_RESOLVE_IMAGE_ASSET_JS,
    type ChatSiteSpec,
} from "./chat-common";

export const YUANBAO_STALE_BUNDLE_CODE = "yuanbao-stale-bundle";

export const YUANBAO_SPEC: ChatSiteSpec = {
    name: "腾讯元宝",
    editor: [
        '.agent-chat__input-box .ql-editor[contenteditable="true"]',
        '[data-input-editor-area] [contenteditable="true"]',
        '.app-search-bar [contenteditable="true"]',
    ],
    send: [
        '[data-creation-submit-actions] [aria-label="发送"]',
        '[data-new-input-control="send"] [aria-label="发送"]',
        '.agent-chat__input-box [aria-label="发送"], .agent-chat__input-box [aria-label="发送消息"]',
        '[data-new-input-control="send"]:is(button,[role="button"]), .agent-chat__input-box button[title="发送"]',
        '.agent-chat__input-box button[type="submit"]',
    ],
    sendFallback: true,
    sendIgnore: "添加|上传|附件|语音|mic|upload|attach|模型|思考|搜索|生图",
    busy: [
        '[aria-label="停止生成"]',
        '[aria-label="停止回答"]',
        '[class*="SendButton_sendStop"]',
    ],
    assistant: [".agent-chat__list__item--ai", '[data-message-author-role="assistant"]'],
    markdown: ".hyc-content-md, .agent-chat__bubble__content",
    strip: '[class*="think-content"], [class*="thinking-process"], [class*="recommendation"]',
    imageHost: "qpic[.]cn|gtimg[.]com|myqcloud[.]com|qcloud|qq[.]com|hunyuan|yuanbao|tencent",
    collectAllImages: true,
    requireFullResOriginals: true,
    minImageSize: 80,
    expectedImages: 4,
    signedOut: [".agent-dialogue__tool__login", ".hyc-login__close"],
    signInText: "^(登录|立即登录|未登录)$",
    errorText: "系统繁忙|生成失败|已达.{0,8}上限|当前版本过低",
    attachLabel: "添加图片|上传图片|添加|附件|上传",
};

const YUANBAO_CONTROLS = String.raw`
  const yuanbaoImageNames = ['AI 生图', 'AI 创作', '图片生成', '生成图片'];
  const yuanbaoImageToolbar = root => {
    const r = root();
    const scopes = [r, r?.parentElement, r?.parentElement?.parentElement].filter(Boolean);
    const barMatches = el => visible(el) && !el.closest('nav, aside, .agent-chat__list__item--ai, [data-message-author-role="assistant"]') &&
      !labelledButton(el, ['深度研究', 'PPT 生成', '写作', '解题']) &&
      Boolean(labelledButton(el, ['移除 AI 生图', '退出 AI 生图', '退出生图', '比例', '宽高比', '分辨率']) ||
        buttons(el).some(b => /hy\s*image|混元|\b\d+:\d+\b|智能比例|1\.5k|2k/i.test(words(b).join(' '))));
    for (const s of scopes) {
      const hit = [...s.querySelectorAll('[data-creation-mini-toolbar],[data-input-toolbar-ai-creation],[class*="creation-toolbar" i],[class*="input-toolbar" i],[data-creation-submit-actions]')].find(barMatches);
      if (hit) return hit;
    }
    return scopes.find(barMatches) || null;
  };
  const enterYuanbaoImageMode = async (root, imageToolbar, verify) => {
    if (imageToolbar()) return;
    if (verify) configError('AI 生图');
    const inRoot = labelledButton(root(), yuanbaoImageNames);
    if (inRoot) {
      await selectImageMode(root, yuanbaoImageNames, imageToolbar, verify);
      return;
    }
    const navEntry = [...document.querySelectorAll('[aria-label="AI 创作"], .yb-ai-creation-entry__item, button, [role="button"], a')]
      .find(el => visible(el) && labelled(el, yuanbaoImageNames));
    if (navEntry) {
      await pressControl(navEntry, 'AI 生图');
      if (await waitControl(imageToolbar)) return;
      configError('AI 生图');
    }
    await selectImageMode(root, yuanbaoImageNames, imageToolbar, verify);
  };
  const exitYuanbaoImageMode = async (root, imageToolbar, verify) => {
    if (!imageToolbar()) return;
    if (verify) configError('对话模式');
    await pressControl(labelledButton(root(), ['移除 AI 生图', '退出 AI 生图', '退出生图']), '对话模式');
    if (!await waitControl(() => !imageToolbar())) configError('对话模式');
  };
  const configureChatSite = async (cfg, editor, verify) => {
    const root = () => controlRoot(chatEditor() || editor);
    const imageToolbar = () => yuanbaoImageToolbar(root);
    if (cfg.kind === 'image') {
      await enterYuanbaoImageMode(root, imageToolbar, verify);
      const ratio = cfg.ratio || '智能比例';
      const res = cfg.resolution || '1.5K';
      const modelAliases = [cfg.modelLabel, 'Hy Image 3.5 Preview', 'Hy Image3.5 preview', 'HyImage 3.5', '混元生图 3.5', '混元生图', 'Hunyuan Image'].filter(Boolean);
      const modelTrigger = () => currentPicker(imageToolbar(), ['切换模型', '模型', '选择模型', ...modelAliases])
        || buttons(imageToolbar()).find(b => /hy\s*image|混元|image\s*[\d.]/i.test(words(b).join(' ')));
      const ratioTrigger = () => currentPicker(imageToolbar(), ['比例', '画面比例', '图片比例', '宽高比', '智能比例', '智能', '自动', '1:1', '4:3', '3:4', '16:9', '9:16', '2:3', '3:2', ratio])
        || [...(imageToolbar()?.querySelectorAll('button, [role="button"], [role="combobox"], [aria-haspopup], [tabindex], [data-creation-option], [class*="option" i], [class*="ratio" i]') || [])]
          .find(b => visible(b) && /(?:^|[^0-9])\d+:\d+(?:$|[^0-9])|智能比例|自动比例|比例/i.test(words(b).join(' ')));
      const resTrigger = () => currentPicker(imageToolbar(), ['分辨率', '画质', '清晰度', '1.5K', '2K', '1K', '4K', '高清', '超清', res])
        || [...(imageToolbar()?.querySelectorAll('button, [role="button"], [role="combobox"], [aria-haspopup], [tabindex], [data-creation-option], [class*="option" i]') || [])]
          .find(b => visible(b) && /(?:^|\b)(?:1\.5k|2k|1k|4k)(?:\b|$)|高清|超清|分辨率/i.test(words(b).join(' ')));
      for (const [names, values, triggers, optional] of [
        [['切换模型', '模型'], modelAliases, modelTrigger, !modelTrigger()],
        [['比例', '宽高比'], ratio === '智能比例' ? [ratio, '智能', '自动', '自动比例'] : [ratio], ratioTrigger, false],
        [['分辨率'], res === '2K' ? ['2K', '超清', '2K 超清'] : [res, '1.5K 高清', '高清'], resTrigger, false],
      ]) await pickerValue({root:imageToolbar, names, values, triggers, verify, optional,
        findLayers: names[0] === '比例' ? (before, trigger) => {
          const layout = menus().filter(layer => !imageToolbar()?.contains(layer) && !layer.contains(imageToolbar()) &&
            !layer.closest('nav,aside') && ['1:1','9:16','16:9','3:4','4:3','2:3','3:2'].filter(v => menuOptionChoice(layer, [v])).length > 1);
          const leaves = layout.filter(layer => !layout.some(other => layer !== other && layer.contains(other)));
          const opened = menuFor(before, trigger)?.filter(layer => menuOptionChoice(layer, values));
          return leaves.length ? leaves : opened?.length ? opened : null;
        } : undefined});
      return;
    }
    await exitYuanbaoImageMode(root, imageToolbar, verify);
  };
`;

export const YUANBAO_SCRIPT_DRIVER: WebSiteScriptDriver = {
    id: "yuanbao",
    strictTrusted: true,
    probe: buildChatProbe(YUANBAO_SPEC),
    runtime: buildChatSiteRuntime(YUANBAO_SPEC, {
        resolveImageAssetJs: YUANBAO_RESOLVE_IMAGE_ASSET_JS,
        prepareUploadJs: `
      const root = () => controlRoot(chatEditor() || editor);
      const imageToolbar = () => yuanbaoImageToolbar(root);
      if (cfg.kind === 'image') await enterYuanbaoImageMode(root, imageToolbar, false);
      else await exitYuanbaoImageMode(root, imageToolbar, false);
    `,
        controlsJs: YUANBAO_CONTROLS,
    }),
};
