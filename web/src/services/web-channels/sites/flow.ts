import type { WebSiteScriptDriver } from "./chatgpt";
import { FLOW_REFERENCE_INPUTS, FLOW_VERIFY_CONFIG } from "./flow-refs";

export const FLOW_UNUSUAL_ACTIVITY_CODE = "flow-unusual-activity";

const FLOW_PROBE = `
  if (host.includes('accounts.google') || path.includes('servicelogin')) {
    return { loggedIn: false, reason: '当前停留在 Google 登录页，请先登录 Google 账号。' };
  }
  const signInBtn = [...document.querySelectorAll('a, button')].find((el) => visibleEl(el) && /^(sign in|登录)$/i.test((el.textContent || '').trim()));
  if (signInBtn) {
    return { loggedIn: false, reason: 'Google Flow 尚未登录，请点「在项目浏览器中打开」登录后重试。' };
  }
  const discoveredModels = discover(['Nano Banana Pro', 'Nano Banana 2 Lite', 'Nano Banana 2.1', 'Omni 1.2 Flash', 'Omni 1.1 Flash', 'Veo 3.1']);
  const hasProject = [...document.querySelectorAll('a[href*="/project/"],flow-project-card,[data-testid*="project-card"],button')].some((el) => visibleEl(el) && (el.matches('a[href*="/project/"],flow-project-card,[data-testid*="project-card"]') || /^(?:add(?:_2)?\\s*|新建\\s*)?(?:new project|create project|start a project|新建项目|新项目|创建项目)$/i.test((el.textContent || '').trim())));
  const hasGoogleAvatar = Boolean(document.querySelector('[aria-label*="Google Account" i],[aria-label*="Google 帐号"],[aria-label*="Google 账号"],header button[aria-label*="个人资料"],header img[src*="googleusercontent.com"]'));
  const loggedIn = !hasPw && (hasEditor || hasProject || path.includes('/project/') || hasGoogleAvatar);
  const flowMemberHit = [...document.querySelectorAll('header [class*="badge" i], header [class*="plan" i], header [class*="tier" i], header [aria-label*="Pro" i], header [aria-label*="Ultra" i], [class*="subscription" i], [class*="membership" i], [class*="plan-badge" i]')]
    .some((el) => visibleEl(el) && /^(?:google\s*ai\s*)?(?:ultra|pro)(?:\s*会员|\s*plan)?$/i.test((el.textContent || el.getAttribute('aria-label') || '').trim()));
  return {
    loggedIn,
    discoveredModels,
    ...(flowMemberHit ? { isMember: true } : {}),
    ...(loggedIn && !hasEditor ? { reason: '已登录 Google Flow，请在打开的标签页进入或新建一个项目以便生图。' } : {}),
  };
`;

const FLOW_RUNTIME = `
  const FLOW_FAIL_RE = /我们发现了一些异常活动|unusual activity|本次生成不计费|won't be charged|not charged/i;
  const FLOW_UNUSUAL_RE = /异常活动|unusual activity|扩展程序|browser extension/i;
  const FLOW_EDITOR_HINT = /您希望创作什么|想创作什么|What do you want to create|Describe your/i;
  const listFlowFailCards = () => [...document.querySelectorAll('div, section, article')].filter((el) => {
    if (!visible(el)) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 120 || r.height < 60 || r.height > 620) return false;
    const t = normText(el);
    return t.length > 8 && t.length < 240 && FLOW_FAIL_RE.test(t);
  }).map((el) => normText(el));
  const newFlowFailCards = (before, now) => {
    const left = new Map();
    for (const t of before) left.set(t, (left.get(t) || 0) + 1);
    return now.filter((t) => { const n = left.get(t) || 0; if (n > 0) { left.set(t, n - 1); return false; } return true; });
  };
  const flowUnusualResult = () => ({
    status: 'needs-verify',
    code: ${JSON.stringify(FLOW_UNUSUAL_ACTIVITY_CODE)},
    message: 'Google Flow 提示「异常活动」（本次不计费）。已改为只用原生输入，刷新标签页后仍出现时请在项目浏览器里手动生成一次或重新登录',
  });

  const flowPickEditor = () => {
    const cands = [...document.querySelectorAll('textarea, div[contenteditable="true"], [role="textbox"][contenteditable="true"]')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 80 && r.height > 14 && el.getAttribute('aria-hidden') !== 'true';
    });
    const hintOf = (el) => {
      const ph = el.querySelector('[data-placeholder]');
      return [el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('data-placeholder'), ph && ph.getAttribute('data-placeholder')].filter(Boolean).join(' ');
    };
    return cands.find((el) => FLOW_EDITOR_HINT.test(hintOf(el))) || pickEditor();
  };

  const ensureFlowProjectEditor = async () => {
    for (let i = 0; i < 55; i += 1) { const ed = flowPickEditor(); if (ed) return ed; await sleep(400); }
    return null;
  };

  const flowOpenLayer = () => [...document.querySelectorAll('[data-radix-popper-content-wrapper], [role="dialog"], [role="menu"], [role="listbox"], .cdk-overlay-pane, [data-floating-ui-portal], [popover]')].filter(visible).pop() || null;
  const flowComposerButtons = (editor) => {
    let row = editor.parentElement;
    for (let i = 0; i < 7 && row && row.parentElement; i += 1) {
      if (row.querySelectorAll('button, [role="button"]').length >= 3) break;
      row = row.parentElement;
    }
    return row ? [...row.querySelectorAll('button, [role="button"]')].filter(visible) : [];
  };
  const FLOW_CHIP_RE = /Nano Banana|Imagen|Veo|Omni|\\b[x×][1-4]\\b|图片|视频|Image|Video|360p|720p/i;
  const flowSettingsChip = (editor) => {
    const label = (el) => [normText(el), el.getAttribute('aria-label'), el.title].join(' ');
    const model = (el) => /Nano Banana|Imagen|Veo|Omni/i.test(label(el));
    const trigger = [...(editor.closest('flow-prompt-box') || document).querySelectorAll('button.settings-trigger-button, button[aria-label="设置触发器"]')].find(visible);
    if (trigger) return trigger;
    const row = flowComposerButtons(editor);
    return row.find(model) || [...document.querySelectorAll('button, [role="button"]')]
      .find((el) => visible(el) && model(el) && el.getBoundingClientRect().top >= window.innerHeight * 0.42)
      || row.find((el) => el.hasAttribute('aria-haspopup') && FLOW_CHIP_RE.test(label(el))) || null;
  };
  const flowIsWordChar = (ch) => !!ch && /[a-z0-9.]/i.test(ch);
  const flowMatchesLabel = (text, label) => {
    const t = String(text || '').toLowerCase().trim();
    const l = String(label || '').toLowerCase().trim();
    if (!t || !l) return false;
    if (t === l) return true;
    let pos = 0;
    while ((pos = t.indexOf(l, pos)) !== -1) {
      const before = pos > 0 ? t[pos - 1] : '';
      const after = pos + l.length < t.length ? t[pos + l.length] : '';
      if (!flowIsWordChar(before) && !flowIsWordChar(after)) return true;
      pos += l.length;
    }
    return false;
  };
  const flowFindExact = (root, selector, labels, exclude) => {
    const want = labels.map((l) => String(l).toLowerCase());
    return [...root.querySelectorAll(selector)].filter((el) => visible(el) && el !== exclude && !(exclude && exclude.contains(el)))
      .find((el) => want.includes(normText(el).toLowerCase())) || null;
  };
  const flowFindOption = (roots, selector, labels, exclude) => {
    for (const root of roots.filter(Boolean)) {
      const exact = flowFindExact(root, selector, labels, exclude);
      if (exact) return exact;
    }
    for (const root of roots.filter(Boolean)) {
      const list = [...root.querySelectorAll(selector)].filter((el) => visible(el) && el !== exclude && !(exclude && exclude.contains(el)));
      // Prefer leaf option nodes whose normalized text contains a boundary-matched model label (e.g. "🍌 Nano Banana Pro").
      const leaf = list.find((el) => !el.querySelector(selector) && labels.some((l) => flowMatchesLabel(normText(el), l)));
      if (leaf) return leaf;
      const any = list.find((el) => labels.some((l) => flowMatchesLabel(normText(el), l)));
      if (any) return any;
    }
    return null;
  };
  const flowPromptSettings = () => [...document.querySelectorAll('flow-prompt-box-settings')].find(visible);
  const flowPanel = (chip) => {
    const settings = flowPromptSettings();
    if (settings) return settings;
    const controlled = chip && document.getElementById(chip.getAttribute('aria-controls') || '');
    if (controlled && visible(controlled)) return controlled;
    return flowOpenLayer();
  };
  const waitFlowControl = async (find, maxMs = 4000) => {
    const steps = Math.max(1, Math.ceil(maxMs / 160));
    for (let i = 0; i < steps; i++) {
      const el = find();
      if (el) return el;
      await sleep(160);
    }
    return null;
  };
  const ratioControls = 'button, [role="button"], [role="radio"], [role="option"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [data-value], [tabindex], label';
  const flowRatioOf = (el) => {
    const labels = [el.querySelector('.toggle-text'), el, ...el.querySelectorAll('[aria-label], [title], [data-value], svg title, i, span')];
    for (const label of labels.filter(Boolean)) {
      for (const value of [label.getAttribute('aria-label'), label.getAttribute('title'), label.getAttribute('data-value'), normText(label)]) {
        const text = (value || '').normalize('NFKC');
        const match = text.match(/(?:crop_|aspect_ratio_)([0-9]+)_([0-9]+)(?![0-9])/i)
          || text.match(/(?:^|[^0-9])([0-9]+)\\s*[:∶]\\s*([0-9]+)(?![0-9])/);
        if (match) return match[1] + ':' + match[2];
      }
    }
    return '';
  };
  const ratioSemanticControls = 'button, [role="button"], [role="radio"], [role="option"], [role="tab"], [role="menuitem"], [role="menuitemradio"], label';
  const findFlowRatio = (root, chip, target) => {
    if (!root) return null;
    const group = root.querySelector('flow-toggles[aria-label="宽高比"], flow-toggles[aria-label="Aspect ratio" i]');
    for (const el of (group || root).querySelectorAll(ratioControls)) {
      if (!visible(el) || el === chip || chip.contains(el) || el.contains(chip) || el.querySelector(ratioSemanticControls)) continue;
      if (root === document && el.closest('aside, nav, [role="navigation"]')) continue;
      if (flowRatioOf(el) === target) return el;
    }
    return null;
  };
  const flowPick = async (chip, selector, labels) => {
    const panel = flowPanel(chip);
    const hit = flowFindExact(panel || document, selector, labels, chip);
    if (!panel && hit?.closest('aside, nav, [role="navigation"]')) return null;
    if (hit && !isOn(hit)) { await tClick(hit); await sleep(240); }
    return hit;
  };
  const flowSetSlider = async (target) => {
    const root = flowOpenLayer() || document;
    const slider = [...root.querySelectorAll('input[type="range"], [role="slider"]')].filter(visible).pop();
    if (!slider) return false;
    const read = () => Number(slider.getAttribute('aria-valuenow') ?? slider.value);
    await tClick(slider);
    await sleep(150);
    for (let i = 0; i < 30; i += 1) {
      const v = read();
      if (!Number.isFinite(v) || v === target) break;
      await tKey(v < target ? 'ArrowUp' : 'ArrowDown');
      await sleep(90);
    }
    return read() === target;
  };
  const flowCloseLayers = async (chip) => {
    if (chip && flowPromptSettings()) { await tClick(chip); await sleep(200); }
    for (let i = 0; i < 3 && (flowOpenLayer() || flowPicker()); i += 1) { await tEscape(); await sleep(200); }
    if (chip && visible(chip) && (chip.getAttribute('aria-expanded') === 'true' || chip.getAttribute('data-state') === 'open')) { await tClick(chip); await sleep(200); }
  };

  const applyFlowConfig = async (cfg, editor) => {
    const chip = await waitFlowControl(() => flowSettingsChip(editor.isConnected ? editor : flowPickEditor() || editor));
    if (!chip) throw new Error('未找到 Google Flow 提示框旁的模型设置按钮');
    const settingsOpen = () => chip && (chip.getAttribute('aria-expanded') === 'true' || chip.getAttribute('data-state') === 'open');
    if (!flowPromptSettings() && !settingsOpen()) {
      try { await tClick(chip); }
      catch (err) {
        if (!String(err).includes('响应超时') || !(settingsOpen() || flowPromptSettings())) throw err;
      }
      await waitFlowControl(() => flowPanel(chip) || (cfg.ratio && findFlowRatio(document, chip, cfg.ratio)));
    }
    const opts = 'button, [role="tab"], [role="radio"], [role="option"], [role="menuitem"], [role="menuitemradio"], label, div[tabindex]';
    const btns = 'button, [role="radio"], [role="option"], [role="menuitemradio"], label';
    const chipText = normText(chip);
    const selectModel = async (ddRe) => {
      if (!cfg.modelLabel || flowMatchesLabel(chipText, cfg.modelLabel)) return;
      const modelRoots = () => [flowOpenLayer(), flowPanel(chip), document];
      const findModelHit = () => flowFindOption(modelRoots(), opts + ', [role="menuitem"], [role="option"]', [cfg.modelLabel], chip);
      let hit = findModelHit();
      if (!hit) {
        const findDd = () => [...(flowPanel(chip) || flowOpenLayer() || document).querySelectorAll('button, [role="combobox"], [aria-haspopup="listbox"], [aria-haspopup="menu"]')]
          .filter((el) => visible(el) && el !== chip && !chip.contains(el))
          .find((el) => ddRe.test(normText(el)));
        const dd = findDd();
        if (dd) {
          await tClick(dd);
          if (!(await waitFlowControl(() => { hit = findModelHit(); return !!hit; }, 2400))) {
            await tClick(dd);
            await waitFlowControl(() => { hit = findModelHit(); return !!hit; }, 1600);
          }
        }
      }
      if (!hit) {
        await tEscape();
        await sleep(150);
        throw new Error('发送前校验失败：未在 Google Flow 模型菜单中找到 ' + cfg.modelLabel);
      }
      await tClick(hit);
      await waitFlowControl(() => {
        const curDd = [...(flowPanel(chip) || flowOpenLayer() || document).querySelectorAll('button, [role="combobox"]')].find((el) => visible(el) && el !== chip && ddRe.test(normText(el)));
        return flowMatchesLabel(normText(chip), cfg.modelLabel) || !!(curDd && flowMatchesLabel(normText(curDd), cfg.modelLabel));
      }, 2400);
      await sleep(220);
    };
    if (cfg.kind === 'image') {
      await flowPick(chip, 'button, [role="tab"], [role="radio"]', ['图片', 'Image']);
      await selectModel(/Nano Banana|Imagen|模型|Model/i);
      if (/^[0-9]+:[0-9]+$/.test(cfg.ratio || '')) {
        const findRatio = () => findFlowRatio(flowPanel(chip) || document, chip, cfg.ratio);
        let ratio = await waitFlowControl(findRatio);
        if (!ratio) {
          const panel = flowPanel(chip);
          const picker = panel && [...panel.querySelectorAll('flow-aspect-ratio-menu button, button.aspect-ratio-menu-trigger, [aria-haspopup], [role="combobox"]')]
            .find((el) => visible(el) && /比例|宽高比|aspect ratio/i.test([el.getAttribute('aria-label'), el.title, normText(el)].join(' ')) && el.getAttribute('aria-expanded') !== 'true');
          if (picker) {
            await tClick(picker);
            ratio = await waitFlowControl(() => findFlowRatio(flowOpenLayer(), chip, cfg.ratio));
          }
        }
        if (!ratio) throw new Error('未在 Google Flow 参数面板找到比例 ' + cfg.ratio);
        if (!isOn(ratio)) {
          await sleep(120);
          try { await tClick(ratio); }
          catch (err) {
            if (!String(err).includes('响应超时') || !(isOn(findRatio()) || isOn(ratio))) throw err;
          }
          const radioKeys = ['aria-checked', 'aria-pressed', 'aria-selected'];
          if (ratio.isConnected && radioKeys.some((key) => ratio.hasAttribute(key))) {
            const ok = await waitFlowControl(() => !ratio.isConnected || isOn(findRatio()) || isOn(ratio), 800);
            if (!ok) {
              // Dismiss any lingering dropdown backdrop and retry clicking the ratio tile once.
              const retryTarget = findRatio() || ratio;
              if (retryTarget && visible(retryTarget)) {
                await tClick(retryTarget);
              }
              if (!(await waitFlowControl(() => !retryTarget?.isConnected || isOn(findRatio()) || isOn(retryTarget), 2000))) {
                throw new Error('Google Flow 未选中比例 ' + cfg.ratio);
              }
            }
          }
          await sleep(240);
        }
      }
      if (cfg.count) await flowPick(chip, btns, ['x' + cfg.count, '×' + cfg.count]);
      if (cfg.modelId === 'nano-banana-2.1' && cfg.thinkingLevel) {
        const map = { low: ['低', 'Low'], medium: ['中', 'Medium'], high: ['高', 'High'] };
        await flowPick(chip, btns, map[cfg.thinkingLevel] || ['高', 'High']);
      }
    } else if (cfg.kind === 'video') {
      await flowPick(chip, 'button, [role="tab"], [role="radio"]', ['视频', 'Video']);
      if (cfg.videoMode) await flowPick(chip, 'button, [role="tab"], [role="radio"]', cfg.videoMode === 'frames' ? ['帧', 'Frames'] : ['素材', '全能参考', 'Ingredients', 'Omni']);
      if (cfg.ratio) await flowPick(chip, btns, [cfg.ratio]);
      await selectModel(/Omni|Veo|模型|Model/i);
      await flowPick(chip, btns, [cfg.size === '360p' ? '360p' : '720p']);
      if (cfg.durationSec && !(await flowPick(chip, btns, [cfg.durationSec + ' 秒', cfg.durationSec + '秒', cfg.durationSec + 's']))) {
        await flowSetSlider(Number(cfg.durationSec));
      }
      if (cfg.count) await flowPick(chip, btns, ['x' + cfg.count, '×' + cfg.count]);
    }
    await flowCloseLayers(chip);
  };

  const listFlowGalleryImages = () => [...document.querySelectorAll('img')].filter((img) => {
    if (!visible(img) || img.closest('[contenteditable], [role="menu"], [role="dialog"]')) return false;
    const r = img.getBoundingClientRect();
    return r.width >= 80 && r.height >= 80;
  });
  const openFlowCardMenu = async (mediaEl, exactMenu = false) => {
    await tMove(mediaEl);
    await sleep(300);
    let card = mediaEl.parentElement;
    let more = null;
    for (let i = 0; i < 6 && card && card !== document.body; i += 1) {
      const cr = card.getBoundingClientRect();
      if (exactMenu && card.querySelectorAll('img').length > 1) break;
      if (cr.width > window.innerWidth * 0.85 && cr.height > window.innerHeight * 0.85) break;
      const cardBtns = [...card.querySelectorAll('button, [role="button"]')].filter(visible);
      const menuPattern = exactMenu ? /更多|more|⋯|⋮/i : /更多|more|下载|download|⋯|⋮/i;
      more = cardBtns.find((b) => menuPattern.test([b.getAttribute('aria-label'), b.title, normText(b)].join(' ')));
      if (more) break;
      card = card.parentElement;
    }
    if (!more && card && !exactMenu) {
      const cardBtns = [...card.querySelectorAll('button, [role="button"]')].filter(visible);
      more = cardBtns[cardBtns.length - 1] || null;
    }
    if (!more) return false;
    await tClick(more);
    await sleep(380);
    return true;
  };
  ${FLOW_REFERENCE_INPUTS}

  const FLOW_UPSCALE_FAIL_RE = /高清重塑失败|upscale\s*failed|failed\s*to\s*upscale|放大失败/i;
  const findFlowUpscaleFailToasts = () => [...document.querySelectorAll('[role="alert"], [role="status"], [class*="toast" i], [class*="snackbar" i]')]
    .filter((el) => visible(el) && FLOW_UPSCALE_FAIL_RE.test(normText(el)));
  const countFlowUpscaleBodyFails = () => {
    if (findFlowUpscaleFailToasts().length) return 0;
    const matches = String(document.body?.innerText || '').slice(-800).match(/高清重塑失败|upscale\s*failed|failed\s*to\s*upscale|放大失败/ig);
    return matches ? matches.length : 0;
  };
  const dismissFlowUpscaleFailToasts = async () => {
    for (const toast of findFlowUpscaleFailToasts()) {
      const closeBtn = [...toast.querySelectorAll('button, [role="button"]')].find((b) => visible(b) && /^(?:关闭|close|dismiss|×|x)$/i.test(normText(b) || b.getAttribute('aria-label') || ''));
      if (closeBtn) { await tClick(closeBtn).catch(() => {}); await sleep(120); }
    }
  };

  /** 2K/4K、1080p/4K/GIF 原生下载，遇到「高清重塑失败」提示立即取消；外层对 2K 自动重试后再回落 1K。 */
  const triggerFlowDownload = async (mediaEl, tierValue, fallbackMime, waitBudgetMs = 115000) => {
    const tierKey = tierValue === '270p-gif' ? '270p' : tierValue;
    const waitMs = Math.max(8000, Number(waitBudgetMs) || 115000);
    await dismissFlowUpscaleFailToasts();
    await tDownloadArm(waitMs + 5000);
    try {
      if (!(await openFlowCardMenu(mediaEl))) throw new Error('未能打开 Google Flow 作品卡片菜单，请在项目浏览器标签页确认界面布局');
      const dlTrigger = [...document.querySelectorAll('[role="menuitem"], [role="option"], button, li')]
        .filter((el) => {
          if (!visible(el)) return false;
          const t = normText(el);
          return t.length > 0 && t.length < 32 && /(?:^|[^a-z])(下载|Download)(?:$|[^a-z])/i.test(t) && !/1K|2K|4K|720p|1080p/i.test(t);
        })
        .sort((a, b) => normText(a).length - normText(b).length)[0] || null;
      if (dlTrigger) { await tMove(dlTrigger); await sleep(320); }
      const tierRe = new RegExp('(?:^|[^a-z0-9])' + escRe(tierKey) + '(?:$|[^a-z0-9])', 'i');
      const startsRe = new RegExp('^' + escRe(tierKey) + '(?:$|[^a-z0-9])', 'i');
      const findTierOpt = () => {
        const raw = [...document.querySelectorAll('[role="menuitem"], [role="option"], button, li')].filter((el) => {
          if (!visible(el)) return false;
          const r = el.getBoundingClientRect();
          const t = normText(el);
          return r.height > 0 && r.height <= 96 && t.length > 0 && t.length < 48 && tierRe.test(t);
        });
        const leaves = raw.filter((el) => !raw.some((other) => other !== el && el.contains(other)));
        const starts = leaves.filter((el) => startsRe.test(normText(el)));
        return (starts.length ? starts : leaves).sort((a, b) => normText(a).length - normText(b).length)[0] || null;
      };
      let opt = findTierOpt();
      if (!opt && dlTrigger) { await tClick(dlTrigger); await sleep(380); opt = findTierOpt(); }
      if (!opt) { throw new Error('未能打开 Google Flow 的 ' + tierValue + ' 下载菜单，请在项目浏览器标签页确认界面布局'); }
      if (/升级|Upgrade/i.test(normText(opt)) || opt.getAttribute('aria-disabled') === 'true' || opt.disabled) {
        throw Object.assign(new Error('当前 Google Flow 账号未解锁 ' + tierValue + ' 高清重塑下载（需升级会员），请切换至 2K / 720p 或 1K'), { flowUpgradeRequired: true });
      }
      const beforeToasts = new Set(findFlowUpscaleFailToasts());
      const beforeBodyFailCount = countFlowUpscaleBodyFails();
      const hasNewUpscaleFail = () => findFlowUpscaleFailToasts().some((el) => !beforeToasts.has(el)) || countFlowUpscaleBodyFails() > beforeBodyFailCount;
      await tClick(opt);
      const isUpscale = tierValue === '2K' || tierValue === '4K' || tierValue === '1080p';
      let token = '';
      if (isUpscale) {
        if (typeof tDownloadPoll === 'function') {
          const end = Date.now() + waitMs;
          let failed = false;
          while (Date.now() < end) {
            if (hasNewUpscaleFail()) { failed = true; break; }
            const polled = await tDownloadPoll();
            if (polled) { token = polled; break; }
            await sleep(400);
          }
          if (failed) {
            await tDownloadCancel().catch(() => {});
            await dismissFlowUpscaleFailToasts();
            await flowCloseLayers(null);
            return null;
          }
          if (!token) throw new Error('等待网页下载超时');
        } else {
          let stopped = false;
          const dlPromise = tDownloadTake(waitMs).then((tk) => ({ kind: 'ok', tk })).catch((err) => ({ kind: 'err', err }));
          const watchPromise = (async () => {
            const end = Date.now() + waitMs;
            while (!stopped && Date.now() < end) {
              await sleep(500);
              if (stopped) break;
              if (hasNewUpscaleFail()) return { kind: 'upscale-failed' };
            }
            return { kind: 'timeout' };
          })();
          const outcome = await Promise.race([dlPromise, watchPromise]);
          stopped = true;
          if (outcome.kind === 'ok' && outcome.tk) {
            token = outcome.tk;
          } else if (outcome.kind === 'upscale-failed') {
            await tDownloadCancel().catch(() => {});
            await dismissFlowUpscaleFailToasts();
            await flowCloseLayers(null);
            return null;
          } else {
            throw (outcome.err instanceof Error ? outcome.err : new Error('等待网页下载失败'));
          }
        }
      } else {
        token = await tDownloadTake(waitMs);
      }
      return { nativeFile: token, url: '', dataUrl: '', mime: fallbackMime };
    } catch (err) {
      await tDownloadCancel().catch(() => {});
      await flowCloseLayers(null).catch(() => {});
      throw err;
    }
  };

  ${FLOW_VERIFY_CONFIG}
  const flowSubmit = async (editor, prompt, cfg) => {
    await tTypeInto(editor, prompt);
    const { diagBtns, metaOf } = findSendButtonNear(editor);
    const expected = cfg?.inputs?.length ?? 0;
    if (expected) await waitForFlowReferenceSubmit(editor, cfg);
    const readButton = ed => flowComposerScope(ed)?.querySelector('button.generate-icon-button, button.submit-label-button, button[type="submit"]') ||
      flowComposerButtons(ed).find(el => /^(arrow_forward|开始生成|生成|generate|create)$/i.test(el.getAttribute('aria-label') || normText(el))) || null;
    const verified = await verifyWebSubmission(flowPickEditor, prompt, readButton,
      cfg?.modelLabel ? () => verifyFlowConfig(cfg, flowPickEditor()) : null, ed => {
        if (!cfg) return true;
        const scope = flowComposerScope(ed);
        if (!scope || flowReferencesBusy(scope)) return false;
        if (ed.closest('flow-base-prompt-box, flow-prompt-box')) {
          if (cfg.kind === 'image') return flowImageChipsReady(scope, expected);
          const chips = scope.querySelectorAll('flow-ingredient-chip');
          if (chips.length > 0) return chips.length >= expected;
        }
        const media = flowAttachments(ed).filter(el => el.tagName === 'IMG' || el.tagName === 'VIDEO' || el.tagName === 'AUDIO');
        return media.length >= expected && media.every(el => el.tagName !== 'IMG' || (el.complete && el.naturalWidth > 0));
      });
    const { send: sendBtn, warnings } = verified;
    if (!clearAtCenter(sendBtn)) throw new Error('Flow 生成按钮被遮挡，已停止提交');
    const perfBefore = perfLen();
    const btn = metaOf(sendBtn) || sendBtn.tagName;
    await tClick(sendBtn);
    return { btn, diagBtns, perfBefore, nativeClicked: true, nativeErr: '', topHit: 'trusted', warnings };
  };

  const site = {
    prepare: async () => null,
    findEditor: ensureFlowProjectEditor,
    applyConfig: applyFlowConfig,
    attachInputs: attachFlowInputs,
    snapshot: () => ({ ...baseSnapshot(), flowFails: listFlowFailCards() }),
    submit: flowSubmit,
    failure: (snap) => {
      const fresh = newFlowFailCards(snap.flowFails, listFlowFailCards());
      if (fresh.length === 0) return null;
      if (fresh.some((t) => FLOW_UNUSUAL_RE.test(t))) return flowUnusualResult();
      if (fresh.some((t) => /cookie|会话|session/i.test(t))) {
        return { status: 'needs-verify', message: 'Google Flow 提示 Cookie/会话需刷新（本次不计费），请在项目浏览器刷新页面或重新登录后重试' };
      }
      return { status: 'error', message: 'Google Flow 本次生成失败（不计费）：' + String(fresh[0] || '').slice(0, 80) };
    },
    collect: async (cfg, snap, ctx) => {
      const notSubmitted = checkSubmitted(cfg, ctx);
      if (notSubmitted) return notSubmitted;
      if (cfg.kind === 'video') {
        const targets = collectStableVideos(cfg, snap, ctx);
        if (!targets) return null;
        const assets = [];
        for (const target of targets) {
          if (cfg.size === '1080p' || cfg.size === '4K' || cfg.size === '270p-gif') {
            const dl = await triggerFlowDownload(target, cfg.size, cfg.size === '270p-gif' ? 'image/gif' : 'video/mp4');
            if (dl) { assets.push(dl); continue; }
          }
          const u = videoUrlOf(target);
          const media = await toDataUrl(u);
          assets.push({ url: u, dataUrl: media?.dataUrl || '', mime: media?.mime || 'video/mp4' });
        }
        return { status: 'ok', assets };
      }
      const picked = collectStableImages(cfg, snap, ctx);
      if (!picked) return null;
      const assets = [];
      const needsUpscale = cfg.resolution === '2K' || cfg.resolution === '4K';
      const galleryImgs = listFlowGalleryImages();
      const projectUrl = /[/]project[/]/i.test(location.pathname || '') ? location.href : undefined;
      const upgradeFlowFifeUrl = u => {
        if (!/googleusercontent[.]com/i.test(String(u || ''))) return u;
        const eq = u.lastIndexOf('=');
        const slash = u.lastIndexOf('/');
        return (eq > slash ? u.slice(0, eq) : u) + '=s0';
      };
      const measureDataUrl = dataUrl => new Promise(resolve => {
        if (!dataUrl) { resolve(null); return; }
        const probe = new Image();
        probe.onload = () => resolve({ w: probe.naturalWidth || 0, h: probe.naturalHeight || 0 });
        probe.onerror = () => resolve(null);
        probe.src = dataUrl;
      });
      const pushFallback1K = async (img, cardUrl, flowMeta) => {
        const directUrl = upgradeFlowFifeUrl(cardUrl);
        let media = directUrl !== cardUrl ? await toDataUrl(directUrl, null) : null;
        let dims = media?.dataUrl ? await measureDataUrl(media.dataUrl) : null;
        if (!media?.dataUrl || !dims || Math.max(dims.w, dims.h) < 768) {
          if (Math.max(img.naturalWidth, img.naturalHeight) >= 768) {
            media = await toDataUrl(cardUrl, img);
            dims = media?.dataUrl ? await measureDataUrl(media.dataUrl) : { w: img.naturalWidth || 0, h: img.naturalHeight || 0 };
          }
        }
        if (media?.dataUrl && dims && Math.max(dims.w, dims.h) >= 768) {
          assets.push({ url: directUrl || cardUrl, ...flowMeta, dataUrl: media.dataUrl, mime: media.mime || 'image/png', width: dims.w || img.naturalWidth || undefined, height: dims.h || img.naturalHeight || undefined });
          return;
        }
        const dl1k = await triggerFlowDownload(img, '1K', 'image/png');
        if (dl1k) assets.push({ ...dl1k, ...flowMeta });
      };
      for (const img of picked) {
        const cardUrl = img.currentSrc || img.src || '';
        const domIdx = galleryImgs.indexOf(img);
        const fromEndIndex = domIdx >= 0 ? (galleryImgs.length - 1 - domIdx) : undefined;
        const flowMeta = { ...(cardUrl ? { cardUrl } : {}), ...(projectUrl ? { projectUrl } : {}), ...(fromEndIndex !== undefined ? { fromEndIndex } : {}) };
        if (!needsUpscale) {
          await pushFallback1K(img, cardUrl, flowMeta);
          continue;
        }
        let dl = null;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (attempt > 0) {
            await flowCloseLayers(null).catch(() => {});
            await sleep(800);
          }
          const rem = ctx && ctx.deadline ? ctx.deadline - Date.now() : 120000;
          const waitBudget = attempt === 0
            ? Math.max(12000, Math.min(55000, Math.floor(rem * 0.65)))
            : Math.max(12000, Math.min(115000, rem - 4000));
          try {
            dl = await triggerFlowDownload(img, cfg.resolution, 'image/png', waitBudget);
            if (dl) break;
          } catch (err) {
            if (err && err.flowUpgradeRequired) throw err;
            dl = null;
          }
        }
        if (dl) assets.push({ ...dl, ...flowMeta });
        else await pushFallback1K(img, cardUrl, flowMeta);
      }
      return assets.length > 0 ? { status: 'ok', assets } : null;
    },
    onTimeout: () => null,
  };
`;

export const FLOW_SCRIPT_DRIVER: WebSiteScriptDriver = {
    id: "flow",
    strictTrusted: true,
    probe: FLOW_PROBE,
    runtime: FLOW_RUNTIME,
};
