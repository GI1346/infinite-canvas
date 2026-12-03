import type { WebSiteScriptDriver } from "./chatgpt";

const DOUBAO_CONTROLS = String.raw`
  const modeNames = { chat: '对话', image: '图片生成', video: '视频生成' }, controls = 'button, [role="button"], [role="tab"], [role="combobox"], [tabindex], [data-testid], label, span, div';
  const popup = '[role="menu"], [role="listbox"], [role="dialog"], [data-radix-popper-content-wrapper], [data-floating-ui-portal], [popover], [class*="popover" i], [class*="dropdown" i], [class*="select-menu" i]';
  const speedRe = /^(?:快速|深度思考|专家(?:\s*工作模式)?|极速|自动)$/;
  const thinkingRe = /^(?:深度思考|专家(?:\s*工作模式)?)$/;
  const fastExactRe = /^快速$/;
  const fastFallbackRe = /^(?:极速|自动)$/;
  const variantWords = ['fast', 'mini', 'flash', 'pro', 'lite', 'ultra'];
  const matchesDoubaoModel = (rawText, targetLabel) => {
    const clean = String(rawText || '').toLowerCase().replace(/^模型[:： ]*/, '').replace(/\s+/g, ' ').trim();
    const target = String(targetLabel || '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (!clean || !target) return false;
    const stripped = clean.replace(/(?:需升级|升级|限时免费|\d+\s*倍消耗)/g, '').replace(/[·•|]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (stripped === target) return true;
    const isWord = ch => Boolean(ch && /[a-z0-9.]/i.test(ch));
    let pos = 0;
    let matched = false;
    while ((pos = clean.indexOf(target, pos)) !== -1) {
      const before = pos > 0 ? clean[pos - 1] : '';
      const after = pos + target.length < clean.length ? clean[pos + target.length] : '';
      if (!isWord(before) && !isWord(after)) { matched = true; break; }
      pos += target.length;
    }
    if (!matched) return false;
    for (const v of variantWords) {
      const hasInTarget = new RegExp('\\b' + v + '\\b', 'i').test(target);
      const hasInText = new RegExp('\\b' + v + '\\b', 'i').test(clean);
      if (!hasInTarget && hasInText) return false;
    }
    return true;
  };
  let doubaoDetectedMember;
  let doubaoFastFallbackUsed = false;
  const composer = () => {
    const ed = pickEditor();
    if (!ed) return null;
    const direct = ed.closest('[data-testid="chat_input"], form, [data-testid="chat-input-container"], [data-testid="chat_input_container"]');
    let root = direct || ed.parentElement;
    for (let cur = root; cur && !cur.matches('body, main, [role="main"]'); cur = cur.parentElement) {
      if (cur.querySelector('[data-testid="receive_message"], [data-testid="send_message"]')) break;
      root = cur;
      if ([...cur.querySelectorAll(controls)].some(el => visible(el) && !el.closest(popup) && (speedRe.test(labelOf(el)) || /^(?:对话|图片生成|视频生成|更多技能|深度思考|Think)$/i.test(labelOf(el)) || el.matches('[data-testid="skill_input_exit_button"]')))) return cur;
    }
    return root;
  };
  const labelOf = el => (normText(el) || el.getAttribute('aria-label') || el.title || '').trim().replace(/：/g, ':').replace(/\s*:\s*/g, ':');
  const items = (root, selector = controls) => [...(root?.querySelectorAll(selector) || [])].filter(visible), local = () => items(composer()).filter(el => !el.closest(popup) && !el.closest('textarea, [contenteditable="true"], [role="textbox"]'));
  const smallest = (list, test) => list.filter(test).find(el => !list.some(other => other !== el && el.contains(other) && test(other)));
  const press = el => tClick(el.closest('button, [role="button"], [role="option"], [role="menuitem"], [role="tab"]') || el);
  const waitFor = async (read, reason) => {
    for (let i = 0; i < 40; i++) { const result = read(); if (result) return result; await sleep(200); }
    throw new Error('豆包' + reason);
  };
  const modeOf = () => {
    const skill = items(composer(), '[data-testid="skill_input_exit_button"]').map(labelOf);
    if (skill.includes(modeNames.image)) return 'image';
    if (skill.includes(modeNames.video)) return 'video';
    const all = local();
    const active = all.filter(el => isOn(el) || el.getAttribute('data-testid') === 'chat_input_action_mode');
    const media = all.filter(el => !el.closest('[data-testid^="skill_bar_button"]'));
    for (const [kind, family] of [['video', /Seedance/i], ['image', /Seedream/i]]) {
      if (active.some(el => labelOf(el) === modeNames[kind]) ||
          media.some(el => /^(?:模型[: ]*)?(?:Seedream|Seedance)\b/i.test(labelOf(el)) && family.test(labelOf(el)) && labelOf(el).length < 60)) return kind;
    }
    return (active.some(el => labelOf(el) === '对话') || (!skill.length && local().some(el => speedRe.test(labelOf(el)) || /^Think$/i.test(labelOf(el))))) ? 'chat' : null;
  };
  const chooseMode = async kind => {
    if (modeOf() === kind) return;
    const exit = items(composer(), '[data-testid="skill_input_exit_button"]')[0];
    if (exit) {
      await press(exit);
      await waitFor(() => modeOf() === 'chat', '未能返回对话模式');
      if (kind === 'chat') return;
    }
    const label = modeNames[kind];
    const entry = () => smallest(local(), el => labelOf(el) === label && (kind !== 'chat' || el.closest('button, [role="button"], [role="tab"]')));
    let target = entry();
    if (!target) {
      const more = smallest(local(), el => /^更多技能$/.test(labelOf(el)));
      if (more && kind !== 'chat') await press(more);
      target = await waitFor(() => entry() || smallest(items(document).filter(el => el.closest(popup)), el => labelOf(el) === label), '找不到「' + label + '」模式入口');
    }
    await press(target);
    if (modeOf() !== kind) {
      const option = smallest(items(document).filter(el => el.closest(popup)), el => labelOf(el) === label);
      if (option) await press(option);
    }
    await waitFor(() => modeOf() === kind, '未确认已切换到「' + label + '」模式');
  };
  const inspectDoubaoModelMenuMember = () => {
    const modelRows = items(document).filter(el =>
      el.closest(popup) &&
      el.matches('[role="option"], [role="menuitem"], button, li') &&
      /Seedance\s*2\.[05]|Seedream\s*5\.0\s*Pro/i.test(labelOf(el)));
    if (!modelRows.length) return;
    const anyGated = modelRows.some(el =>
      el.matches(':disabled, [aria-disabled="true"], [data-disabled="true"]') ||
      /(?:需升级|升级)/.test(labelOf(el)));
    doubaoDetectedMember = !anyGated;
  };
  const findUpgradeDialog = () => [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], [class*="modal" i], [class*="dialog" i]')]
    .find(el => visible(el) && !el.closest('[data-testid="chat_input"]') && /升级|开通会员|订阅|VIP|套餐/i.test(labelOf(el)) && !/编辑对话名称/.test(labelOf(el)));
  const setChoice = async (name, value, field, matches, verifyOnly = false) => {
    const trigger = () => {
      const all = local();
      return all.find(el => el.matches('button, [role="button"], [role="combobox"]') && field(labelOf(el))) || smallest(all, el => field(labelOf(el)));
    };
    const shows = el => el && matches(labelOf(el));
    let chip = await waitFor(trigger, '未找到' + name + '控件（请求 ' + value + '）');
    if (shows(chip)) return;
    if (verifyOnly) throw new Error('豆包未确认' + name + '「' + value + '」已选中');
    const clearMenus = async () => {
      const hasOpen = items(document).some(el => el.matches('[role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]'));
      if (hasOpen) { await tEscape(); await sleep(160); }
    };
    const openOnce = async () => {
      await clearMenus();
      chip = trigger() || chip;
      const before = new Set(items(document));
      await press(chip);
      const found = await waitFor(() => smallest(items(document).filter(el => !chip.contains(el) && (el.closest(popup + ', [role="option"], [role="menuitem"]') || !before.has(el))), shows),
        '菜单中未找到' + name + '「' + value + '」');
      if (name === '模型') inspectDoubaoModelMenuMember();
      return found;
    };
    const open = async () => {
      try {
        return await openOnce();
      } catch {
        // First click after switching mode/model can dismiss a closing portal/tooltip instead of opening the menu.
        await clearMenus();
        await sleep(260);
        return openOnce();
      }
    };
    const option = await open();
    const row = option.closest('[role="option"], [role="menuitem"], button, li') || option;
    if (row.matches(':disabled, [aria-disabled="true"], [data-disabled="true"]')) {
      await clearMenus();
      throw new Error('豆包当前账号无法选择' + value + '（需升级或切换模型）');
    }
    const rowHasUpgrade = /升级/.test(labelOf(row));
    await press(option);
    await sleep(280);
    const upgradeDlg = findUpgradeDialog();
    if (upgradeDlg) {
      const closeBtn = [...upgradeDlg.querySelectorAll('button, [role="button"]')].find(el => visible(el) && /关闭|取消|close|×/i.test(labelOf(el)));
      if (closeBtn) await press(closeBtn).catch(() => {});
      else await tEscape().catch(() => {});
      await clearMenus();
      throw new Error('豆包当前账号无法选择' + value + '（需升级会员或切换模型）');
    }
    chip = await waitFor(trigger, '未找到' + name + '选择结果');
    if (shows(chip)) {
      if (option.isConnected && visible(option)) await tEscape();
      await clearMenus();
      return;
    }
    if (!visible(option) || !option.isConnected) {
      const chosen = await open();
      const selected = isOn(chosen) || chosen.closest('[aria-selected="true"], [aria-checked="true"], [data-state="checked"], [data-state="on"], [class~="selected"], [class*="selected-"]');
      await tEscape();
      await clearMenus();
      if (selected) return;
    }
    if (rowHasUpgrade) throw new Error('豆包当前账号无法选择' + value + '（需升级会员或切换模型）');
    throw new Error('豆包未确认' + name + '「' + value + '」已选中');
  };
  const applyDoubaoConfig = async (cfg, verify = false) => {
    if (cfg.kind === 'chat') {
      const want = cfg.modelId === 'chat-thinking';
      const think = () => local().find(el => el.matches('[role="switch"], [aria-pressed], [aria-checked]') && /深度思考|Think/i.test(labelOf(el)) && !el.getAttribute('aria-haspopup'))
        || local().find(el => el.matches('button, [role="switch"]') && /深度思考|Think/i.test(labelOf(el)) && !el.getAttribute('aria-haspopup'));
      const speed = local().find(el => el.matches('button, [role="button"], [role="combobox"]') && speedRe.test(labelOf(el)) && (el.getAttribute('aria-haspopup') || el.matches('[role="combobox"]') || !think()));
      if (speed) {
        const curLabel = labelOf(speed);
        if (want) {
          const hasExpert = /专家/.test(cfg.modelLabel || '');
          const hasDeep = /深度思考/.test(cfg.modelLabel || '');
          const wantExpertOnly = hasExpert && !hasDeep;
          const wantDeepFirst = hasDeep && !hasExpert;
          const expertRe = /^专家(?:\s*工作模式)?$/;
          const deepRe = /^深度思考$/;
          let pickedThink = '';
          if (verify) {
            const ok = wantExpertOnly
              ? expertRe.test(curLabel)
              : pickedThink === 'expert'
                ? expertRe.test(curLabel)
                : pickedThink === 'deep'
                  ? deepRe.test(curLabel)
                  : thinkingRe.test(curLabel);
            if (!ok) throw new Error('豆包未确认思考模式「' + (cfg.modelLabel || '深度思考') + '」已选中');
          } else if (wantExpertOnly ? !expertRe.test(curLabel) : (wantDeepFirst ? !deepRe.test(curLabel) && !thinkingRe.test(curLabel) : !thinkingRe.test(curLabel))) {
            await setChoice('思考模式', cfg.modelLabel || '深度思考', t => speedRe.test(t), t => {
              if (pickedThink === 'expert') return expertRe.test(t);
              if (pickedThink === 'deep') return deepRe.test(t);
              const allNow = items(document).filter(el => el.closest(popup + ', [role="option"], [role="menuitem"]'));
              if (!allNow.length) return false;
              if (wantExpertOnly) {
                if (expertRe.test(t)) { pickedThink = 'expert'; return true; }
                return false;
              }
              if (wantDeepFirst && allNow.some(el => deepRe.test(labelOf(el)))) {
                if (deepRe.test(t)) { pickedThink = 'deep'; return true; }
                return false;
              }
              if (hasExpert && allNow.some(el => expertRe.test(labelOf(el)))) {
                if (expertRe.test(t)) { pickedThink = 'expert'; return true; }
                return false;
              }
              if (deepRe.test(t)) { pickedThink = 'deep'; return true; }
              if (expertRe.test(t)) { pickedThink = 'expert'; return true; }
              return false;
            }, false);
          }
        } else if (verify) {
          const ok = doubaoFastFallbackUsed ? (fastExactRe.test(curLabel) || fastFallbackRe.test(curLabel)) : fastExactRe.test(curLabel);
          if (!ok) throw new Error('豆包未确认思考模式「快速」已选中');
        } else if (!fastExactRe.test(curLabel)) {
          let pickedMode = '';
          try {
            await setChoice('思考模式', '快速', t => speedRe.test(t), t => {
              if (pickedMode === 'fast') return fastExactRe.test(t);
              if (pickedMode === 'turbo') return /^极速$/.test(t);
              if (pickedMode === 'auto') return /^自动$/.test(t);
              const allNow = items(document).filter(el => el.closest(popup + ', [role="option"], [role="menuitem"]'));
              if (!allNow.length) return false;
              if (allNow.some(el => fastExactRe.test(labelOf(el)))) {
                if (fastExactRe.test(t)) { pickedMode = 'fast'; return true; }
                return false;
              }
              if (allNow.some(el => /^极速$/.test(labelOf(el)))) {
                if (/^极速$/.test(t)) { pickedMode = 'turbo'; return true; }
                return false;
              }
              if (/^自动$/.test(t)) { pickedMode = 'auto'; return true; }
              return false;
            }, false);
            doubaoFastFallbackUsed = pickedMode !== 'fast';
          } catch (err) {
            if (fastFallbackRe.test(curLabel)) doubaoFastFallbackUsed = true;
            else throw err;
          }
        }
        return;
      }
      const enabled = () => { const el = think(); return el ? (isOn(el) || /(?:^|[ _-])(?:active|checked|selected)(?:$|[ _-])/i.test(el.className)) : null; };
      const toggle = await waitFor(think, '未找到对话思考模式');
      if (enabled() !== want) {
        if (verify) throw new Error('豆包未确认对话思考模式，已停止发送');
        await press(toggle);
      }
      await waitFor(() => enabled() === want, '未确认对话思考模式，已停止发送');
      return;
    }
    if (cfg.modelLabel) {
      await setChoice('模型', cfg.modelLabel, t => /^(模型|Seedream|Seedance)/i.test(t),
        t => matchesDoubaoModel(t, cfg.modelLabel), verify);
    }
    if (cfg.ratio) {
      const ratios = t => t.match(/\d+:\d+|自动/g) || [];
      await setChoice('比例', cfg.ratio, t => /^(?:(?:画面|图片|尺寸|宽高|默认)?比例|自动比例|(?:\d+:\d+|自动)(?:$|\s*[·•\n(（]))/.test(t),
        t => { const values = ratios(t); return values.length === 1 && values[0] === cfg.ratio; }, verify);
    }
    if (cfg.kind === 'image' && cfg.background) {
      const hasBgChip = local().some(el => /(?:保留|透明)背景$/.test(labelOf(el)));
      if (hasBgChip) {
        await setChoice('背景', cfg.background, t => /(?:保留|透明)背景$/.test(t), t => t === cfg.background || t.split(/[·•]/).at(-1).trim() === cfg.background, verify);
      }
    }
    if (cfg.kind === 'video' && cfg.videoMode) {
      const videoModeRe = /^(?:参考模式|全能参考|多图参考|智能参考|参考生视频|首帧|首尾帧|文生视频)(?:$|\s*[·•\n(（])/i;
      const modeLabelAliases = cfg.videoMode === 'omni-reference'
        ? /^(?:全能参考|多图参考|智能参考|参考生视频)$/i
        : cfg.videoMode === 'first-last-frame'
          ? /^首尾帧$/i
          : cfg.videoMode === 'text-to-video'
            ? /^(?:文生|文生视频)$/i
            : /^(?:首帧|图生视频)$/i;
      const hasVideoModeChip = local().some(el => videoModeRe.test(labelOf(el)));
      if (hasVideoModeChip) {
        await setChoice('视频模式', cfg.videoMode === 'omni-reference' ? '全能参考' : cfg.videoMode, t => videoModeRe.test(t), t => modeLabelAliases.test(t.split(/[·•]/).at(-1).trim()), verify);
      }
    }
    if (cfg.kind === 'video' && cfg.durationSec) {
      const duration = new RegExp('(?:^|[·•]\\s*|时长[: ]*)' + cfg.durationSec + '\\s*(?:秒|s)$', 'i');
      const durationChip = () => local().find(el => el.matches('button, [role="button"]') && /(?:^|[·•]\s*)\d+\s*(秒|s)$/i.test(labelOf(el)));
      const chip = await waitFor(durationChip, '未找到视频时长控件');
      if (duration.test(labelOf(chip))) return;
      if (verify) throw new Error('豆包未确认视频时长「' + cfg.durationSec + '秒」');
      const from = Number(labelOf(chip).match(/(\d+)\s*(?:秒|s)$/i)[1]);
      await press(chip);
      const slider = await waitFor(() => items(document, '[role="slider"]').at(-1), '未找到时长滑块');
      slider.focus();
      for (let step = 0; step < Math.abs(cfg.durationSec - from); step++) { await tKey(cfg.durationSec > from ? 'ArrowRight' : 'ArrowLeft'); await sleep(50); }
      await tEscape();
      await waitFor(() => durationChip() && duration.test(labelOf(durationChip())), '未确认视频时长「' + cfg.durationSec + '秒」');
    }
  };
`;

const DOUBAO_PROBE = `
  if (hasPw || path.includes('/login')) {
    return { loggedIn: false, reason: '豆包尚未登录，请先在项目浏览器中完成登录。' };
  }
  const loginBtn = [...document.querySelectorAll('button,[role="button"],a')].find((el) => visibleEl(el) && /^(登录|立即登录|登录\\/注册|注册\\/登录)$/.test((el.textContent || '').trim()));
  if (loginBtn) {
    return { loggedIn: false, reason: '豆包尚未登录，请先点击「在项目浏览器中打开」完成登录。' };
  }
  const discoveredModels = discover([
    'Seedream 5.5', 'Seedream 5.0 Pro', 'Seedream 5.0 Flash', 'Seedream 4.5', 'Seedream 4.0',
    'Seedance 2.5', 'Seedance 2.5 Flash', 'Seedance 2.0', 'Seedance 2.0 Fast', 'Seedance 2.0 Mini',
  ]);
  const loggedIn = hasEditor || Boolean(document.querySelector('[data-testid="chat_header_avatar_button"]'));
  let isMember;
  if (loggedIn) {
    const uiNodes = [...document.querySelectorAll('header *, aside *, nav *, [data-testid*="sidebar" i] *, [data-testid*="header" i] *, button, [role="button"], a, span, div')]
      .filter((el) => visibleEl(el) && !el.closest('[data-testid="receive_message"], [data-testid="send_message"], article, textarea, [contenteditable="true"]'));
    const textOf = (el) => ((el.getAttribute('aria-label') || '') + ' ' + (el.textContent || '')).replace(/\\s+/g, ' ').trim();
    const hasUpgradeCta = uiNodes.some((el) => /^(?:开通会员|立即开通|升级会员|开通\\s*VIP|升级\\s*VIP|订阅会员|升级)$/i.test((el.textContent || '').trim()) || /开通会员|升级会员|立即开通/.test(textOf(el)));
    const badgeRoots = [...document.querySelectorAll('header *, aside *, nav *, [data-testid*="sidebar" i] *, [data-testid*="header" i] *, [data-testid="chat_header_avatar_button"] *')]
      .filter((el) => visibleEl(el) && !el.closest('[data-testid="receive_message"], [data-testid="send_message"], article, textarea, [contenteditable="true"]'));
    const hasMemberBadge = badgeRoots.some((el) => {
      const t = textOf(el);
      const cls = String(el.className || '') + ' ' + String(el.getAttribute('data-testid') || '');
      if (/开通|升级|免费|非会员|login|signin/i.test(t)) return false;
      if (/^(?:VIP|SVIP|会员|已开通会员|续费会员|豆包会员|会员权益)$/i.test((el.textContent || '').trim())) return true;
      return /(?:^|[_-])(?:vip|svip|member)(?:$|[_-])/i.test(cls) && !/(?:inactive|expired|none|free|upgrade|gray)/i.test(cls);
    });
    const gatedRows = [...document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button, [role="listbox"] [role="option"], [data-radix-popper-content-wrapper] [role="option"], [data-radix-popper-content-wrapper] [role="menuitem"], [class*="popover" i] [role="option"], [class*="dropdown" i] li')]
      .filter((el) => visibleEl(el) && /Seedance\\s*2\\.[05]|Seedream\\s*5\\.0\\s*Pro/i.test(textOf(el)));
    const rowHasUpgrade = gatedRows.some((el) => /升级/.test(textOf(el)) || el.getAttribute('aria-disabled') === 'true');
    if (gatedRows.length > 0) isMember = !rowHasUpgrade;
    else if (hasMemberBadge && !hasUpgradeCta) isMember = true;
    else if (hasUpgradeCta) isMember = false;
  }
  return {
    loggedIn,
    discoveredModels,
    ...(typeof isMember === 'boolean' ? { isMember } : {}),
  };
`;

const DOUBAO_RUNTIME = `
  ${DOUBAO_CONTROLS}
  const replyBodies = () => {
    const selector = '.flow-markdown-body, .markdown-body, [class*="markdown-body"], [data-testid="message_text_content"], [data-testid="message-text-content"]';
    const excluded = 'button, [role="button"], [role="toolbar"], [data-testid="send_message"], [data-message-author-role="user"], [data-testid*="suggest"], [data-testid*="action"], [data-testid*="recommend"], aside, nav';
    return [...document.querySelectorAll(selector)].filter((el) => visible(el) && !el.closest(excluded) && !el.querySelector(selector));
  };
  const collectReply = (cfg, snap, ctx) => {
    const bodies = replyBodies();
    const last = bodies[bodies.length - 1];
    if (!last || bodies.length <= snap.replyCount) return null;
    const text = (last.innerText || last.textContent || '').trim();
    if (!text || text === cfg.prompt) return null;
    if (text !== ctx.lastChat) { ctx.lastChat = text; ctx.stableTicks = 0; }
    if ([...document.querySelectorAll('[data-testid="stop_button"], [aria-label*="停止生成"], [aria-label*="停止回答"]')].some(visible)) return null;
    ctx.stableTicks += 1;
    return ctx.stableTicks >= 4 ? { status: 'ok', text } : null;
  };
  const replyMedia = '[data-testid="receive_message"], [data-message-author-role="assistant"]';
  const resultKey = img => {
    const clean = (img.currentSrc || img.src || '').split('?')[0];
    if (!clean) return '';
    const genPart = clean.split('/rc_gen_image/')[1];
    return (genPart ?? clean).split('~')[0];
  };
  const doubaoBusy = () => [...document.querySelectorAll('[data-testid="stop_button"], [aria-label*="停止生成"], [aria-label*="停止回答"]')].some(visible);
  const findDoubaoResultImages = snap => {
    const candidates = new Map();
    for (const img of document.querySelectorAll('img')) {
      const reply = img.closest(replyMedia);
      if (!reply || snap.replies.has(reply) || !isFinishedResultImage(img, snap.seenImgs, true)) continue;
      const url = img.currentSrc || img.src;
      if (/thumbnail|[~_-]thumb(?:[._-]|$)|[?&](?:w|width|resize)=/i.test(url)) continue;
      const key = resultKey(img);
      if (!key || snap.imageKeys.has(key)) continue;
      const previous = candidates.get(key);
      if (!previous || previous.naturalWidth < img.naturalWidth) candidates.set(key, img);
    }
    return [...candidates.values()];
  };
  const materializeDoubaoImages = async picked => {
    const assets = [];
    for (const img of picked) {
      const u = img.currentSrc || img.src || '';
      const media = await toDataUrl(u, img);
      if (media?.dataUrl || (u && /^https?:[/]{2}/i.test(u))) {
        assets.push({ url: u, dataUrl: media?.dataUrl || '', mime: media?.mime || 'image/png', width: img.naturalWidth || undefined, height: img.naturalHeight || undefined });
      }
    }
    return assets;
  };
  const collectImages = (cfg, snap, ctx) => {
    const images = findDoubaoResultImages(snap);
    const count = cfg.count || 1;
    const signature = images.map(i => i.currentSrc || i.src).join('|');
    if (signature && signature === ctx.imageSignature) ctx.imageStableTicks = (ctx.imageStableTicks || 0) + 1;
    else { ctx.imageSignature = signature; ctx.imageStableTicks = 0; }
    if (!images.length) return null;
    if (images.length >= count && ctx.imageStableTicks >= 1) return images.slice(0, count);
    if (!doubaoBusy() && ctx.imageStableTicks >= 6) return images;
    return null;
  };
  let confirmInputs;
  const site = {
    prepare: async () => null,
    prepareUpload: async cfg => { await chooseMode(cfg.kind); },
    findEditor: async () => {
      for (let i = 0; i < 100; i += 1) { const ed = pickEditor(); if (ed && !ed.disabled && !ed.readOnly) return ed; await sleep(300); }
      throw new Error('豆包页面准备阶段超时：未找到可编辑的输入框，请检查页面加载或登录状态');
    },
    applyConfig: async cfg => {
      await chooseMode(cfg.kind);
      await applyDoubaoConfig(cfg, false);
      await fillDoubaoPrompt(await site.findEditor(), cfg.prompt);
    },
    verifyConfig: (cfg) => applyDoubaoConfig(cfg, true),
    afterInputs: async cfg => {
      if (modeOf() !== cfg.kind) throw new Error('豆包挂图后模式发生变化，已停止发送');
      await applyDoubaoConfig(cfg, false);
    },
    attachInputs: async (editor, inputs) => { confirmInputs = await attachReferenceInputs(editor, inputs); },
    snapshot: () => ({ ...baseSnapshot(), replies: new Set(document.querySelectorAll(replyMedia)), imageKeys: new Set([...document.querySelectorAll('img')].map(resultKey).filter(Boolean)), replyCount: replyBodies().length }),
    submit: (editor, prompt, cfg) => submitDoubaoPrompt(
      editor,
      prompt,
      async () => {
        if (modeOf() !== cfg.kind) throw new Error('豆包发送前模式发生变化，已停止发送');
        await applyDoubaoConfig(cfg, true);
      },
      async () => {
        if (confirmInputs) return confirmInputs();
        if (chatAttachmentState(editor).images.length) throw new Error('豆包输入框中存在其他草稿图片');
        return true;
      },
    ),
    failure: () => null,
    collect: async (cfg, snap, ctx) => {
      const notSubmitted = checkSubmitted(cfg, ctx);
      if (notSubmitted) return notSubmitted;
      const memberPatch = typeof doubaoDetectedMember === 'boolean' ? { isMember: doubaoDetectedMember } : {};
      if (cfg.kind === 'video') {
        const target = [...document.querySelectorAll('video')].find(v => v.closest(replyMedia) && videoUrlOf(v) && !snap.seenVideos.has(videoUrlOf(v)));
        if (!target) return null;
        const u = videoUrlOf(target);
        const media = await toDataUrl(u);
        return { status: 'ok', ...memberPatch, assets: [{ url: u, dataUrl: media?.dataUrl || '', mime: media?.mime || 'video/mp4' }] };
      }
      if (cfg.kind === 'image') {
        const picked = collectImages(cfg, snap, ctx);
        if (!picked) return null;
        const assets = await materializeDoubaoImages(picked);
        return assets.length > 0 ? { status: 'ok', ...memberPatch, assets } : null;
      }
      const reply = collectReply(cfg, snap, ctx);
      return reply ? { ...reply, ...memberPatch } : null;
    },
    onTimeout: async (cfg, snap) => {
      if (cfg.kind !== 'image') return null;
      const picked = findDoubaoResultImages(snap);
      if (!picked.length) return null;
      const assets = await materializeDoubaoImages(picked);
      return assets.length > 0 ? { status: 'ok', assets } : null;
    },
  };
`;

export const DOUBAO_SCRIPT_DRIVER: WebSiteScriptDriver = {
    id: "doubao",
    strictTrusted: false,
    legacyHelpers: true,
    probe: DOUBAO_PROBE,
    runtime: DOUBAO_RUNTIME,
};
