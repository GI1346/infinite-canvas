export const CHAT_NATIVE_CONTROLS = String.raw`
  const controlSelector = 'button, [role="button"], [role="tab"], [role="radio"], [role="switch"], [role="combobox"], [role^="menuitem"], [role="option"], [data-application-id], .ds-toggle-button';
  const menuSelector = '[role="menu"], [role="listbox"], [popover], [data-radix-popper-content-wrapper], [data-creation-option-menu-open="true"], [data-popper-placement], .t-popup, .t-popup__content, .yb-dropdown, .cdk-overlay-pane, [data-floating-ui-portal], [class*="popup" i], [class*="popover" i], [class*="dropdown" i]';
  const compact = value => String(value ?? '').trim().toLowerCase().replace(/\s+/g, '').replace(/[×✕]/g, 'x');
  const buttons = root => root ? [...root.querySelectorAll(controlSelector)].filter(visible) : [];
  const menuVisible = el => visible(el) && !el.closest('[hidden],[aria-hidden="true"],[data-state="closed"],[inert]') &&
    !['hidden','collapse'].includes(window.getComputedStyle(el).visibility) && window.getComputedStyle(el).pointerEvents !== 'none';
  const menus = () => [...document.querySelectorAll(menuSelector)].filter(menuVisible);
  const controlRoot = ed => {
    const form = ed.closest('form, input-area-v2, input-container, .agent-chat__input-box, .app-search-bar, [data-testid*="composer"], [class*="composer" i]');
    if (form) return form;
    let ancestor = ed.parentElement;
    for (let i = 0; ancestor && !ancestor.matches('body,main,article') && i < 8; i++, ancestor = ancestor.parentElement) {
      if (buttons(ancestor).length >= 2) return ancestor;
    }
    return ed.parentElement;
  };
  const words = el => el ? [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('data-value'), el.getAttribute('data-ratio'), el.value, normText(el),
    ...[...el.querySelectorAll('span, [data-ratio]')].flatMap(node => [node.getAttribute('data-ratio'), normText(node)])].filter(Boolean) : [];
  const wordMatchesChoice = (word, choice) => {
    const cw = compact(word), cc = compact(choice);
    if (cw === cc) return true;
    if (/^\d+:\d+$/.test(String(choice || '').trim())) {
      return new RegExp('(?:^|[^0-9])' + escRe(String(choice).trim()) + '(?:$|[^0-9])', 'i').test(String(word || ''));
    }
    return false;
  };
  const labelled = (el, choices) => words(el).some(s => choices.some(c => wordMatchesChoice(s, c)));
  const labelledButton = (root, names) => buttons(root).find(b => labelled(b, names));
  const menuOptionChoice = (layer, values) => labelledButton(layer, values) || [...layer.querySelectorAll('li, [data-value], [data-ratio], div, span')]
    .filter(el => visible(el) && labelled(el, values) && !el.querySelector('li, [role="menuitem"], [role="option"], button, [role="button"]'))
    .sort((a, b) => normText(a).length - normText(b).length)[0] || null;
  const menuRowSelector = '[role^="menuitem"],[role="option"],[role="radio"],button,[role="button"],li,[tabindex],.t-dropdown__item,.t-popup__item,.mat-mdc-menu-item,mat-list-option,[data-menu-item],[data-testid*="menu-item" i]';
  const menuRow = (layers, matches, exclude = () => false) => {
    const rows = [...new Set(layers.flatMap(layer => [...layer.querySelectorAll(menuRowSelector + ',div,span')]))]
      .filter(el => menuVisible(el) && !exclude(el) && matches(el));
    const controls = rows.filter(el => el.matches(menuRowSelector));
    const leaf = list => list.find(el => !list.some(other => other !== el && el.contains(other)));
    if (controls.length) return leaf(controls);
    const hit = leaf(rows.filter(el => el.tagName === 'DIV')) || leaf(rows);
    const parent = hit?.closest(menuRowSelector);
    return parent && layers.some(layer => layer !== parent && layer.contains(parent)) && !exclude(parent) ? parent : hit;
  };
  const startsWithChoice = (el, choices) => labelled(el, choices) || words(el).some(text => choices.some(v =>
    new RegExp('^' + escRe(String(v).trim()) + '(?:$|[\\s·:：>›⌄^])', 'i').test(String(text).trim())));
  const active = el => Boolean(el && (isOn(el) || el.checked === true || el.hasAttribute('data-selected') && el.getAttribute('data-selected') !== 'false'
    || el.getAttribute('data-active') === 'true' || /(?:^|[\s_-])(?:selected|active|checked)(?:$|[\s_-])/i.test(String(el.className))
    || el.querySelector('[data-creation-option-selected], [data-state="checked"]')));
  const disabledControl = el => !el || el.disabled || el.getAttribute('aria-disabled') === 'true' || el.getAttribute('data-disabled') === 'true';
  const waitControl = async (read, max = 24) => { for (let i = 0; i < max; i++) { const value = read(); if (value) return value; await sleep(100); } return null; };
  const configError = label => { throw new Error(SPEC.name + '：无法确认网页参数「' + label + '」，已停止发送'); };
  const pressControl = async (el, label) => { if (disabledControl(el)) configError(label); await tClick(el); };
  const closePicker = async (trigger, layers) => {
    if (!layers.some(el => el.isConnected && visible(el))) return;
    if (trigger?.isConnected && trigger.getAttribute('aria-expanded') === 'true') await tClick(trigger);
    else await tEscape();
    if (!await waitControl(() => layers.every(el => !el.isConnected || !visible(el)))) configError('收起参数面板');
  };
  const menuFor = (before, trigger) => {
    const owned = trigger.getAttribute('aria-controls');
    const controlled = owned && document.getElementById(owned);
    if (controlled && visible(controlled)) return [controlled];
    const shown = menus().filter(el => !before.has(el) || trigger.contains(el));
    return shown.length ? shown : null;
  };
  const currentPicker = (root, names) => labelledButton(root, names) || buttons(root).find(b =>
    words(b).some(text => names.some(name => {
      const ct = compact(text), cn = compact(name);
      return ct === cn || ct.startsWith(cn + ':') || ct.startsWith(cn + '：') || new RegExp('^' + escRe(String(name || '').trim()) + '\\s', 'i').test(String(text || '').trim());
    })));
  const pickerValue = async ({root, names, values, triggers, group, verify, optional, findLayers}) => {
    const label = names[0] + ' ' + values[0];
    const opener = () => (triggers?.() || currentPicker(root(), names));
    const chosenInGroup = () => {
      const scope = group?.();
      return scope && labelledButton(scope, values);
    };
    const read = () => {
      const btn = opener();
      return Boolean(btn && (labelled(btn, values) || words(btn).some(text => names.some(n =>
        values.some(v => [':','：'].some(c => compact(text) === compact(n+c+v))))))) || active(chosenInGroup());
    };
    if (read()) return;
    const inGroup = chosenInGroup();
    if (inGroup) {
      if (!verify) await pressControl(inGroup, label);
      if (!await waitControl(read)) configError(label);
      return;
    }
    const trigger = opener();
    if (!trigger) { if (optional) return; configError(label); }
    const before = new Set(menus());
    await pressControl(trigger, label);
    const layers = await waitControl(() => (findLayers ? findLayers(before, trigger) : menuFor(before, trigger)));
    if (!layers) configError(label);
    try {
      const choice = () => layers.filter(l => l.isConnected && visible(l)).map(l => menuOptionChoice(l, values)).find(Boolean);
      const target = await waitControl(choice);
      if (!target) configError(label);
      if (active(target)) return;
      if (verify) configError(label);
      await pressControl(target, label);
      if (await waitControl(() => read() || active(choice()))) return;
      if (layers.some(el => el.isConnected && visible(el))) configError(label);
      await pickerValue({root, names, values, triggers, group, verify:true, findLayers});
    } finally { await closePicker(trigger, layers); }
  };
  const configGroup = (root, names) => [...root.querySelectorAll('[role="group"],[role="radiogroup"],fieldset')].find(el =>
    visible(el) && (labelled(el, names) || names.some(n => compact(el.querySelector('legend')?.textContent) === compact(n))));
  const selectImageMode = async (root, names, ready, verify) => {
    if (ready()) return;
    if (verify) configError(names[0]);
    let option = labelledButton(root(), names);
    if (!option) {
      const trigger = currentPicker(root(), ['工具', '更多工具', 'Tools', 'Mode', '模式', '添加', 'Add']);
      await pressControl(trigger, names[0]);
      option = await waitControl(() => [...menus(), root()].map(el => labelledButton(el, names)).find(Boolean));
    }
    await pressControl(option, names[0]);
    if (!await waitControl(ready)) configError(names[0]);
  };
`;

const CARD_DOWNLOAD_RESOLVE_TEMPLATE = String.raw`async (img, orig) => {
  if (typeof BRIDGE_MODE !== 'string' || BRIDGE_MODE !== 'bridge' || typeof tDownloadArm !== 'function') return null;
  const metaOf = (el) => [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('data-tooltip'), normText(el)].filter(Boolean).join(' ');
  const findDownloadBtn = (scope) => {
    if (!scope) return null;
    const btns = [...scope.querySelectorAll('button, [role="button"], a')].filter(visible);
    return btns.find((b) => /__PRIMARY__/i.test(metaOf(b)))
      || btns.find((b) => /__FALLBACK__/i.test(metaOf(b)))
      || null;
  };
  const takeViaBtn = async (btn) => {
    try {
      await tDownloadArm();
      await tClick(btn);
      const token = await tDownloadTake(35000);
      return token ? { nativeFile: token, url: orig, dataUrl: '', mime: 'image/png' } : null;
    } catch { return null; }
  };
  try { await tMove(img); await sleep(300); } catch {}
  let cardBtn = null;
  let card = img.parentElement;
  for (let i = 0; i < 6 && card && card !== document.body; i += 1) {
    if ([...card.querySelectorAll('img')].filter((el) => (el.naturalWidth || 0) >= 256).length > 1) break;
    if (card.getBoundingClientRect().width > window.innerWidth * 0.85) break;
    cardBtn = findDownloadBtn(card);
    if (cardBtn) break;
    card = card.parentElement;
  }
  if (cardBtn) {
    const dl = await takeViaBtn(cardBtn);
    if (dl) return dl;
  }
  const viewerSel = '[role="dialog"], [class*="lightbox" i], [class*="preview" i], [class*="viewer" i], [class*="overlay" i]';
  const beforeViewers = new Set([...document.querySelectorAll(viewerSel)].filter(visible));
  const findViewer = () => [...document.querySelectorAll(viewerSel)]
    .find((el) => !beforeViewers.has(el) && visible(el) && el.getBoundingClientRect().width >= 160 && findDownloadBtn(el)) || null;
  let opened = false;
  try {
    await tClick(img);
    await sleep(500);
    const viewer = findViewer();
    if (viewer) {
      opened = true;
      const viewerBtn = findDownloadBtn(viewer);
      if (viewerBtn) {
        const dl = await takeViaBtn(viewerBtn);
        if (dl) return dl;
      }
    }
  } catch {} finally {
    if (opened) {
      const viewer = findViewer();
      const closeBtn = viewer && [...viewer.querySelectorAll('button, [role="button"]')].filter(visible)
        .find((b) => /关闭|close|返回|back/i.test(metaOf(b)));
      if (closeBtn) { try { await tClick(closeBtn); } catch {} }
      else { try { await tEscape(); } catch {} }
      await sleep(250);
    }
  }
  return null;
}`;

const buildCardDownloadResolveJs = (primaryRe: string, fallbackRe: string): string =>
    CARD_DOWNLOAD_RESOLVE_TEMPLATE.replace("__PRIMARY__", () => primaryRe).replace(
        "__FALLBACK__",
        () => fallbackRe,
    );

export const GEMINI_RESOLVE_IMAGE_ASSET_JS = buildCardDownloadResolveJs(
    String.raw`下载完整尺寸|download\s*full\s*size|下载原图|download\s*original`,
    String.raw`下载图片|download\s*image|^(?:下载|download)$`,
);

export const CHATGPT_RESOLVE_IMAGE_ASSET_JS = buildCardDownloadResolveJs(
    String.raw`下载此图像|下载图片|download\s*this\s*image|download\s*image`,
    String.raw`^(?:下载|download)$`,
);

export const YUANBAO_RESOLVE_IMAGE_ASSET_JS = String.raw`async (img, _orig, rawUrl) => {
  const src = rawUrl || img.currentSrc || img.src || '';
  const MIN_ORIGINAL_EDGE = 512;
  const hasBridge = typeof BRIDGE_MODE === 'string' && BRIDGE_MODE === 'bridge';
  const metaOf = (el) => [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('data-tooltip'), String(el.className || ''), normText(el)].filter(Boolean).join(' ');
  const measureEdge = (el) => Math.max(el?.naturalWidth || 0, el?.naturalHeight || 0);
  const probeUrlEdge = (u) => new Promise((resolve) => {
    if (!u || /^data:image[/]svg/i.test(u)) { resolve(0); return; }
    const p = new Image();
    p.onload = () => resolve(Math.max(p.naturalWidth || 0, p.naturalHeight || 0));
    p.onerror = () => resolve(0);
    p.src = u;
  });
  const tryNativeDownload = async (trigger, fallbackUrl, waitMs) => {
    if (!hasBridge || typeof tDownloadArm !== 'function' || !trigger) return null;
    try {
      await tDownloadArm();
      await tClick(trigger);
      let optClicked = false;
      const optDeadline = Date.now() + 1500;
      while (Date.now() < optDeadline) {
        const popMenu = [...document.querySelectorAll('[role="menu"], [role="listbox"], .t-popup, .t-popup__content, .yb-dropdown, [data-popper-placement], [class*="popover" i]')].filter(visible);
        for (const menu of popMenu) {
          const opt = [...menu.querySelectorAll('button, [role="button"], [role^="menuitem"], [role="option"], li, div[tabindex]')]
            .filter(visible)
            .find((el) => /无水印|下载原图|原图|下载图片|download\s*original/i.test(metaOf(el)));
          if (opt) { await tClick(opt); optClicked = true; break; }
        }
        if (optClicked) break;
        await sleep(120);
      }
      const token = await tDownloadTake(waitMs);
      return token ? { nativeFile: token, url: fallbackUrl, dataUrl: '', mime: 'image/png' } : null;
    } catch {
      if (typeof tDownloadCancel === 'function') await tDownloadCancel().catch(() => {});
      return null;
    }
  };
  if (hasBridge) {
    try { await tMove(img); await sleep(280); } catch {}
    const imgRect = img.getBoundingClientRect();
    let cardBtn = null;
    let card = img.parentElement;
    for (let i = 0; i < 5 && card && card !== document.body; i += 1) {
      if ([...card.querySelectorAll('img')].filter((el) => measureEdge(el) >= 140).length > 1) break;
      if (card.getBoundingClientRect().width > window.innerWidth * 0.85) break;
      const btns = [...card.querySelectorAll('button, [role="button"], a, [class*="download" i], [class*="save" i], [aria-label*="下载"], [title*="下载"]')].filter(visible);
      cardBtn = btns.find((b) => /下载|保存|download|save/i.test(metaOf(b)))
        || btns.find((b) => {
          const r = b.getBoundingClientRect();
          return r.width >= 14 && r.width <= 56 && r.height >= 14 && r.height <= 56
            && r.right <= imgRect.right + 16 && r.bottom <= imgRect.bottom + 16
            && r.left >= imgRect.left + imgRect.width * 0.5 && r.top >= imgRect.top + imgRect.height * 0.5
            && !/关闭|close|删除|delete|赞|踩/i.test(metaOf(b));
        })
        || null;
      if (cardBtn) break;
      card = card.parentElement;
    }
    if (cardBtn) {
      const dl = await tryNativeDownload(cardBtn, src, 22000);
      if (dl) return dl;
    }
    const viewerSel = '[role="dialog"], .t-image-viewer, [class*="image-viewer" i], [class*="viewer" i], [class*="preview" i], [class*="lightbox" i], [class*="modal" i]';
    const isLikelyResultImg = (el) => {
      if (!el || !visible(el) || !el.complete || !el.naturalWidth) return false;
      if (el.closest('[class*="avatar" i], [class*="thumb-list" i], [class*="thumbnail" i], nav, aside')) return false;
      const r = el.getBoundingClientRect();
      return measureEdge(el) >= 240 && r.width >= 120 && r.height >= 120;
    };
    const findViewerState = (beforeImgs, beforeViewers, thumbMax) => {
      for (const box of document.querySelectorAll(viewerSel)) {
        if (beforeViewers.has(box) || !visible(box) || box.contains(img)) continue;
        const br = box.getBoundingClientRect();
        if (br.width < 200 || br.height < 160) continue;
        const imgs = [...box.querySelectorAll('img')].filter(isLikelyResultImg).sort((a, b) => measureEdge(b) - measureEdge(a));
        if (imgs.length) return { scope: box, img: imgs[0] };
      }
      const extraImg = [...document.querySelectorAll('img')]
        .filter((el) => !beforeImgs.has(el) && isLikelyResultImg(el) && (measureEdge(el) >= MIN_ORIGINAL_EDGE || measureEdge(el) > thumbMax))
        .sort((a, b) => measureEdge(b) - measureEdge(a))[0];
      return extraImg ? { scope: extraImg.closest(viewerSel) || extraImg.parentElement || document.body, img: extraImg } : null;
    };
    const findViewerDownloadBtn = (scope) => {
      const scopes = [scope, ...document.querySelectorAll('.t-image-viewer, [class*="image-viewer" i], [class*="viewer__utils" i], [class*="viewer-toolbar" i]')].filter(Boolean);
      for (const root of scopes) {
        const btns = [...root.querySelectorAll('button, [role="button"], a, [class*="download" i], .t-image-viewer__modal-icon, [aria-label*="下载"], [title*="下载"]')].filter(visible);
        const hit = btns.find((el) => !/关闭|close|删除|delete/i.test(metaOf(el)) && /下载原图|无水印|下载|保存|download|save/i.test(metaOf(el)));
        if (hit) return hit;
      }
      return null;
    };
    const closeViewer = async (scope, beforeViewers) => {
      const roots = [scope, document].filter(Boolean);
      for (const root of roots) {
        const closeBtn = [...root.querySelectorAll('.t-image-viewer__modal-close-bt, [aria-label*="关闭"], [title*="关闭"], [class*="close" i], button, [role="button"]')]
          .filter(visible)
          .find((el) => !beforeViewers.has(el) && (el.matches('.t-image-viewer__modal-close-bt, [aria-label*="关闭"], [title*="关闭"]') || /关闭|close/i.test(metaOf(el))));
        if (closeBtn) { try { await tClick(closeBtn); } catch {} break; }
      }
      await sleep(220);
      if ([...document.querySelectorAll(viewerSel)].some((b) => !beforeViewers.has(b) && visible(b))) {
        try { await tEscape(); } catch {}
        await sleep(220);
      }
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const beforeImgs = new Set([...document.querySelectorAll('img')]);
      const beforeViewers = new Set([...document.querySelectorAll(viewerSel)].filter(visible));
      const thumbMax = Math.max(img.naturalWidth || 0, img.naturalHeight || 0);
      let opened = false;
      let viewerScope = null;
      try {
        await tClick(img);
        let st = null;
        for (let i = 0; i < 5; i += 1) { await sleep(160); st = findViewerState(beforeImgs, beforeViewers, thumbMax); if (st) break; }
        if (!st) {
          await tClick(img);
          for (let i = 0; i < 5; i += 1) { await sleep(160); st = findViewerState(beforeImgs, beforeViewers, thumbMax); if (st) break; }
        }
        if (st) {
          opened = true;
          viewerScope = st.scope;
          let viewerImg = st.img;
          for (let i = 0; i < 24; i += 1) {
            const cur = findViewerState(beforeImgs, beforeViewers, thumbMax);
            if (cur) { viewerScope = cur.scope; viewerImg = cur.img; }
            if (viewerImg && viewerImg.complete && measureEdge(viewerImg) >= MIN_ORIGINAL_EDGE && !/imageMogr2|imageView2/i.test(viewerImg.currentSrc || viewerImg.src || '')) break;
            if (viewerImg && viewerImg.complete && measureEdge(viewerImg) > thumbMax && i >= 6) break;
            await sleep(280);
          }
          const viewerSrc = (viewerImg && (viewerImg.currentSrc || viewerImg.src)) || '';
          const viewerDlBtn = findViewerDownloadBtn(viewerScope);
          if (viewerDlBtn) {
            const dl = await tryNativeDownload(viewerDlBtn, viewerSrc || src, 25000);
            if (dl) return dl;
          }
          if (viewerImg && viewerImg.complete && measureEdge(viewerImg) >= MIN_ORIGINAL_EDGE) {
            const cleanViewerUrl = (!/q-signature=|q-sign-algorithm=|sign=/i.test(viewerSrc) && /imageMogr2|imageView2/i.test(viewerSrc))
              ? viewerSrc.replace(/[?&](?:imageMogr2|imageView2)[^&]*/gi, '').replace(/[?]+&/, '?').replace(/[?&]$/, '')
              : viewerSrc;
            const media = await toDataUrl(cleanViewerUrl || viewerSrc, viewerImg);
            const verifiedEdge = media?.dataUrl ? await probeUrlEdge(media.dataUrl) : measureEdge(viewerImg);
            if (verifiedEdge >= MIN_ORIGINAL_EDGE && (media?.dataUrl || /^https?:[/]{2}/i.test(cleanViewerUrl))) {
              return { url: cleanViewerUrl || viewerSrc, dataUrl: media?.dataUrl || '', mime: media?.mime || 'image/png', width: viewerImg.naturalWidth || undefined, height: viewerImg.naturalHeight || undefined };
            }
          }
        }
      } catch {} finally {
        if (opened) await closeViewer(viewerScope, beforeViewers);
      }
      await sleep(300);
    }
  }
  if (/imageMogr2|imageView2/i.test(src) && !/q-signature=|q-sign-algorithm=|sign=/i.test(src)) {
    const cleanUrl = src.replace(/[?&](?:imageMogr2|imageView2)[^&]*/gi, '').replace(/[?]+&/, '?').replace(/[?&]$/, '');
    if (cleanUrl && cleanUrl !== src) {
      const media = await toDataUrl(cleanUrl, null);
      if (media?.dataUrl && await probeUrlEdge(media.dataUrl) >= MIN_ORIGINAL_EDGE) {
        return { url: cleanUrl, dataUrl: media.dataUrl, mime: media.mime || 'image/png' };
      }
    }
  }
  if (measureEdge(img) >= MIN_ORIGINAL_EDGE) {
    const media = await toDataUrl(src, img);
    if (media?.dataUrl || /^https?:[/]{2}/i.test(src)) {
      return { url: src, dataUrl: media?.dataUrl || '', mime: media?.mime || 'image/png', width: img.naturalWidth || undefined, height: img.naturalHeight || undefined };
    }
  }
  return null;
}`;

export const GROK_RESOLVE_IMAGE_ASSET_JS = String.raw`async (img, orig) => {
  const turnScope = img.closest('[id^="response-"], [data-testid="assistant-message"], div.message-bubble') || img.parentElement;
  const initList = turnScope ? [...turnScope.querySelectorAll('img')].filter((el) => (el.naturalWidth || 0) >= 256) : [];
  const imgIdx = Math.max(0, initList.indexOf(img));
  const locateImg = () => {
    if (!turnScope || !turnScope.isConnected) return img;
    const list = [...turnScope.querySelectorAll('img')].filter((el) => (el.naturalWidth || 0) >= 256);
    return list[imgIdx] || list[list.length - 1] || img;
  };
  const isLoading = (el) => {
    if (!el || !el.isConnected || !el.complete || el.naturalWidth < 256 || el.naturalHeight < 256 || chatBusy()) return true;
    const st = window.getComputedStyle(el);
    if (parseFloat(st.opacity || '1') < 0.98 || (st.filter && st.filter !== 'none' && /blur/i.test(st.filter))) return true;
    let p = el.parentElement;
    for (let i = 0; i < 4 && p && p !== document.body; i += 1) {
      const pr = p.getBoundingClientRect();
      if (pr.height > 950) break;
      if (p.querySelector('[role="progressbar"], [aria-busy="true"], [class*="animate-pulse"], [class*="shimmer" i], [class*="loading" i], [class*="spinner" i]')) return true;
      if (/生成中|绘制中|正在生成|Generating|Creating/i.test(p.innerText || '')) return true;
      if (p === turnScope) break;
      p = p.parentElement;
    }
    return false;
  };
  const pixelSig = (el) => {
    const u = el.currentSrc || el.src || '';
    let hash = '';
    try {
      const c = document.createElement('canvas'); c.width = 16; c.height = 16;
      const cx = c.getContext('2d', { willReadFrequently: true });
      if (cx) {
        cx.drawImage(el, 0, 0, 16, 16);
        const d = cx.getImageData(0, 0, 16, 16).data;
        let h = 0;
        for (let i = 0; i < d.length; i += 8) h = (h * 31 + d[i] + d[i + 1] + d[i + 2]) >>> 0;
        hash = String(h);
      }
    } catch {}
    return u + '|' + (el.naturalWidth || 0) + 'x' + (el.naturalHeight || 0) + '|' + hash;
  };
  let lastSig = '';
  let stable = 0;
  for (let i = 0; i < 40; i += 1) {
    const cur = locateImg();
    if (isLoading(cur)) { stable = 0; lastSig = ''; await sleep(500); continue; }
    const sig = pixelSig(cur);
    if (sig === lastSig) stable += 1; else { lastSig = sig; stable = 1; }
    const needStable = /^(?:data|blob):/i.test(cur.currentSrc || cur.src || '') ? 8 : 5;
    if (stable >= needStable) break;
    await sleep(500);
  }
  const finalImg = locateImg();
  if (isLoading(finalImg)) return null;
  const finalSrc = upgradeImageUrl(finalImg.currentSrc || finalImg.src || orig) || orig;
  const media = await toDataUrl(finalSrc, finalImg);
  if (media?.dataUrl || /^https?:[/]{2}/i.test(finalSrc)) {
    return { url: finalSrc, dataUrl: media?.dataUrl || '', mime: media?.mime || 'image/png', width: finalImg.naturalWidth || undefined, height: finalImg.naturalHeight || undefined };
  }
  return null;
}`;

export interface ChatSiteSpec {
    name: string;
    editor: string[];
    send: string[];
    sendFallback?: boolean;
    sendIgnore?: string;
    busy: string[];
    stopText?: string;
    assistant: string[];
    markdown?: string;
    strip?: string;
    turn?: string;
    imageHost?: string;
    collectAllImages?: boolean;
    requireFullResOriginals?: boolean;
    minImageSize?: number;
    expectedImages?: number;
    signedOut?: string[];
    signInText?: string;
    errorText?: string;
    attachLabel?: string;
}

export interface ChatSiteHooks {
    prepareUploadJs?: string;
    controlsJs?: string;
    upgradeImageUrlJs?: string;
    resolveImageAssetJs?: string;
}

export function validateChatSiteSpec(spec: ChatSiteSpec): string[] {
    const problems: string[] = [];
    if (spec.editor.length === 0) problems.push("editor 为空");
    if (spec.assistant.length === 0) problems.push("assistant 为空");
    if (spec.send.length === 0 && !spec.sendFallback) {
        problems.push("send 为空且未开启兜底");
    }
    for (const key of [
        "stopText",
        "imageHost",
        "signInText",
        "errorText",
        "sendIgnore",
        "attachLabel",
    ] as const) {
        const src = spec[key];
        if (!src) continue;
        try {
            new RegExp(src, "i");
        } catch {
            problems.push(`${key} 不是合法正则`);
        }
    }
    return problems;
}

export function buildChatSiteRuntime(spec: ChatSiteSpec, hooks: ChatSiteHooks = {}): string {
    const problems = validateChatSiteSpec(spec);
    if (problems.length) {
        throw new Error(`对话站点规格无效（${spec.name}）：${problems.join("；")}`);
    }
    return `
  const SPEC = ${JSON.stringify(spec)};
  const reOf = (src) => (src ? new RegExp(src, 'i') : null);
  const [STOP_RE, ERROR_RE, HOST_RE, SIGNIN_RE] = [SPEC.stopText, SPEC.errorText, SPEC.imageHost, SPEC.signInText].map(reOf);
  const upgradeImageUrl = ${hooks.upgradeImageUrlJs || "(src) => src"};
  const resolveImageAsset = ${hooks.resolveImageAssetJs || "async () => null"};
  let appendPromptAfterMode = false;
  let useCleanBasePrompt = false;
  const effectivePrompt = (cfg) => (useCleanBasePrompt && cfg && cfg.basePrompt ? cfg.basePrompt : (cfg && cfg.prompt) || '');
  const usable = (el) => { const r = el.getBoundingClientRect(); return r.width > 60 && r.height > 10 && el.getAttribute('aria-hidden') !== 'true'; };
  const chatEditor = () => {
    for (const sel of SPEC.editor) { const hit = [...document.querySelectorAll(sel)].find(usable); if (hit) return hit; }
    return null;
  };
  const enabledBtn = canSend;
  const chatSendButton = (editor) => {
    const scoped = SPEC.name === 'Grok' || SPEC.name === '腾讯元宝' || SPEC.name === 'Gemini';
    if (!scoped) {
      for (const sel of SPEC.send) { const hit = [...document.querySelectorAll(sel)].filter(enabledBtn).pop(); if (hit) return hit; }
      if (SPEC.sendFallback && editor) {
        const candidate = findSendButtonNear(editor, reOf(SPEC.sendIgnore)).sendBtn;
        if (candidate?.matches('[type="submit"]') || /发送|send|submit/i.test(candidate?.getAttribute('aria-label') || '')) return candidate;
      }
      for (const sel of SPEC.send) { const hit = [...document.querySelectorAll(sel)].filter(visible).pop(); if (hit) return hit; }
      return null;
    }
    const scopes = [];
    for (let root = editor?.parentElement; root && !root.matches('main,body,html') && scopes.length < 6; root = root.parentElement) scopes.push(root);
    const outOfComposer = 'nav,aside,[role="dialog"],[role="menu"],[role="listbox"],[data-message-author-role],[data-testid="assistant-message"],[id^="response-"],model-response,.agent-chat__list';
    const found = scopes.flatMap(scope => SPEC.send.flatMap(sel => [...scope.querySelectorAll(sel)])).filter(el => !el.closest(outOfComposer));
    const ready = found.find(enabledBtn);
    if (ready) return ready;
    if (SPEC.sendFallback && editor) {
      const candidate = findSendButtonNear(editor, reOf(SPEC.sendIgnore)).sendBtn;
      if (candidate && !candidate.closest(outOfComposer) && scopes.some(scope => scope.contains(candidate)) &&
          (candidate.matches('[type="submit"]') || /发送|send|submit/i.test(candidate.getAttribute('aria-label') || ''))) return candidate;
    }
    return found.find(visible) || null;
  };
  const chatBusy = () => SPEC.busy.some((sel) => [...document.querySelectorAll(sel)].some(visible))
    || Boolean(STOP_RE && [...document.querySelectorAll('button, [role="button"]')].some((b) => visible(b) && STOP_RE.test(((b.getAttribute('aria-label') || '') + ' ' + normText(b)).trim())));
  const chatSignedOut = () => {
    if ((SPEC.signedOut || []).some((sel) => [...document.querySelectorAll(sel)].some(visible))) return true;
    return Boolean(SIGNIN_RE && [...document.querySelectorAll('a, button')].some((el) => visible(el) && SIGNIN_RE.test(normText(el))));
  };
  const USER_SKIP = '[data-message-author-role="user"],[data-turn="user"],[data-testid="send_message"],[data-testid="user-message"],nav,aside,header,footer,form,#onetrust-consent-sdk,#onetrust-pc-sdk,[id*="onetrust" i],[class*="onetrust" i],[role="dialog"],[role="alertdialog"]';
  const GLOBAL_STRIP = '[hidden],#onetrust-consent-sdk,#onetrust-pc-sdk,[id*="onetrust" i],[class*="onetrust" i]';
  const chatAssistants = () => {
    for (const sel of SPEC.assistant) {
      const list = [...document.querySelectorAll(sel)].filter((el) => !el.matches('[data-message-author-role="user"],[data-turn="user"]') && !el.querySelector('[data-message-author-role="user"],[data-turn="user"]'));
      if (list.length) return list;
    }
    return [];
  };
  const cleanChatChrome = (raw) => String(raw || '')
    .replace(/[ \\t]+\\n/g, '\\n')
    .replace(/\\n{3,}/g, '\\n\\n')
    .trim()
    .replace(SPEC.name === 'ChatGPT' ? /^(?:(?:你说|You said|ChatGPT\\s*(?:说|said))\\s*[：:]?\\s*(?:你|You|ChatGPT)?[ \\t]*(?:\\r?\\n+|$))+/i : /$^/, '')
    .replace(/(?:\\n|^)\\s*(?:Grok\\s*已完成回复|Grok\\s*has\\s*finished|隐私偏好中心|Privacy\\s*Preference\\s*Center)[\\s\\S]*$/i, '')
    .replace(/(?:\\n|^)\\s*(?:Explore\\s+[^\\n]{0,80}|ChatGPT\\s*(?:可能会出错|can\\s*make\\s*mistakes)[^\\n]*|Gemini\\s*是一款[^\\n]*|内容由\\s*AI\\s*生成[^\\n]*|最新一条回复)\\s*$/gi, '')
    .trim();
  const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'PRE', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'TABLE', 'UL', 'OL']);
  const textSkipping = (root, skipSel) => {
    let out = '';
    const walk = (node) => {
      if (node.nodeType === 3) { out += node.nodeValue; return; }
      if (node.nodeType !== 1) return;
      if (node.matches(GLOBAL_STRIP)) return;
      if (skipSel && node.matches(skipSel) && !node.matches('[data-testid="chatgpt-writing-block"],[class*="writing-block" i]')) return;
      if (/^(SCRIPT|STYLE|BUTTON|SVG|TEXTAREA)$/i.test(node.tagName)) return;
      if (node.tagName === 'BR') { out += '\\n'; return; }
      for (const child of node.childNodes) walk(child);
      if (BLOCK_TAGS.has(node.tagName)) out += '\\n';
    };
    walk(root);
    return cleanChatChrome(out);
  };
  const readText = (el) => textSkipping(el, SPEC.strip || '');
  const chatTextOf = (node) => {
    if (SPEC.markdown) {
      const mdsOf = (scope) => (scope.matches(SPEC.markdown) ? [scope] : [...scope.querySelectorAll(SPEC.markdown)]).filter((m) => !SPEC.strip || !m.closest(SPEC.strip));
      let parts = mdsOf(node).map(readText).filter(Boolean);
      if (!parts.length && SPEC.turn && node.closest(SPEC.turn)) parts = mdsOf(node.closest(SPEC.turn)).map(readText).filter(Boolean);
      if (parts.length) return parts.join('\\n\\n');
    }
    return readText(node);
  };
  const imageReadySize = (img) => {
    const minEdge = SPEC.minImageSize || 256;
    const w = img.naturalWidth || 0, h = img.naturalHeight || 0;
    if (!img.complete || w < minEdge || h < minEdge) return false;
    return SPEC.minImageSize ? Math.max(w, h) >= Math.max(minEdge, 140) : true;
  };
  const chatImagesIn = (node, snap) => {
    const scope = (SPEC.turn && node.closest(SPEC.turn)) || node;
    const seen = new Set();
    return [...scope.querySelectorAll('img')].filter((img) => {
      const src = img.currentSrc || img.src || '';
      const key = upgradeImageUrl(src);
      if (!src || seen.has(key) || snap.imgs.has(key)) return false;
      if (HOST_RE && !HOST_RE.test(src) && !/^(blob|data):/i.test(src)) return false;
      if (!imageReadySize(img)) return false;
      const st = window.getComputedStyle(img);
      if (st.display === 'none' || st.visibility === 'hidden' || (st.filter && /blur/i.test(st.filter))) return false;
      seen.add(key);
      return true;
    });
  };
  const chatImagesNew = (snap) => {
    const byKey = new Map();
    for (const img of document.querySelectorAll('img')) {
      const src = img.currentSrc || img.src || '';
      const key = upgradeImageUrl(src);
      if (!src || !key || snap.imgs.has(key)) continue;
      if (HOST_RE && !HOST_RE.test(src) && !/^(blob|data):/i.test(src)) continue;
      if (img.closest('nav,aside,header,footer,form,[contenteditable="true"],[data-testid*="composer"],[data-testid*="conversation-list"],[data-testid*="attachment"],[data-message-author-role="user"],[data-testid="send_message"],[data-testid="user-message"],.agent-chat__list__item--human,.agent-chat__bubble--human,.agent-chat__list__item--user,user-query,.user-query,[data-role="user"],[class*="human-message" i],[class*="user-message" i]')) continue;
      const avatarHit = img.closest('[class*="avatar" i]');
      if (avatarHit && avatarHit !== document.body && avatarHit !== document.documentElement) continue;
      if (!imageReadySize(img)) continue;
      const st = window.getComputedStyle(img);
      if (st.display === 'none' || st.visibility === 'hidden' || (st.filter && /blur/i.test(st.filter))) continue;
      const previous = byKey.get(key);
      if (!previous || previous.naturalWidth < img.naturalWidth) byKey.set(key, img);
    }
    return [...byKey.values()];
  };
  const chatImageAssets = async (images, cfg, allowPartial = false) => {
    const reqCount = Number(cfg.count) > 0 ? Number(cfg.count) : (SPEC.expectedImages || images.length);
    const want = reqCount;
    if (!allowPartial && images.length < want) return [];
    const picked = (!allowPartial && !SPEC.collectAllImages && Number(cfg.count) > 0)
      ? images.slice(-Math.min(want, images.length))
      : images;
    const assets = [];
    for (const img of picked) {
      const src = img.currentSrc || img.src || '';
      const orig = upgradeImageUrl(src) || src;
      const custom = await resolveImageAsset(img, orig, src);
      if (custom && (custom.nativeFile || custom.dataUrl || /^https?:[/]{2}/i.test(custom.url || ''))) {
        const edge = Math.max(custom.width || 0, custom.height || 0);
        if (SPEC.requireFullResOriginals && !custom.nativeFile && edge > 0 && edge < 512) {
          continue;
        }
        assets.push(custom);
        continue;
      }
      if (SPEC.requireFullResOriginals) continue;
      let media = await toDataUrl(orig, orig === src ? img : null);
      let used = orig;
      if (!media && orig !== src) { media = await toDataUrl(src, img); used = src; }
      if (media?.dataUrl || /^https?:[/]{2}/i.test(used)) {
        assets.push({ url: used, dataUrl: media?.dataUrl || '', mime: media?.mime || 'image/png', width: img.naturalWidth || undefined, height: img.naturalHeight || undefined });
      }
    }
    if (!assets.length) return [];
    if (SPEC.requireFullResOriginals) return assets.length === picked.length ? assets : [];
    return allowPartial ? assets : (assets.length === picked.length ? assets : []);
  };
  const mdNodes = () => [...document.querySelectorAll(SPEC.markdown || '.markdown')].filter((el) => !el.closest(USER_SKIP) && (!SPEC.strip || !el.closest(SPEC.strip)));
  const mainLines = () => {
    const root = document.querySelector('main, [role="main"]') || document.body;
    const skip = (SPEC.strip ? SPEC.strip + ',' : '') + USER_SKIP + ',[contenteditable="true"],[role="dialog"],[role="menu"]';
    return root ? textSkipping(root, skip).split('\\n').map((s) => s.trim()).filter(Boolean) : [];
  };
  const CHROME_RE = /^(?:你说[：:]?|You said[：:]?|ChatGPT\\s*(?:说|said)[：:]?|ChatGPT|内容由\\s*AI\\s*生成.*|ChatGPT\\s*(?:can|可能会).*|正在思考.*|思考中.*|Thought for.*|Grok\\s*已完成回复.*|隐私偏好中心.*)$/i;
  const fallbackChatText = (snap, prompt) => {
    const md = mdNodes().map(readText).filter((t) => t && t !== prompt && !(snap.seenMd && snap.seenMd.has(t))).at(-1);
    if (md) return md;
    const ps = squash(prompt), pLines = new Set([ps, ...String(prompt || '').split(/\\r?\\n/).map(squash).filter(Boolean)]);
    return cleanChatChrome(mainLines().filter((l) => {
      if ((snap.seenLines && snap.seenLines.has(l)) || CHROME_RE.test(l)) return false;
      const sl = squash(l);
      return Boolean(sl) && !pLines.has(sl) && !(sl.length >= 4 && ps.includes(sl));
    }).join('\\n\\n'));
  };
  const grokReplyKey = el => (el?.closest('[id^="response-"], [data-message-id]') || el)?.getAttribute('data-message-id') || el?.closest('[id^="response-"]')?.id || '';
  const grokUserRows = () => [...document.querySelectorAll('[data-testid="user-message"],[data-message-author-role="user"],[data-role="user"],[data-turn="user"],.message-bubble.user,[id^="response-"].items-end .message-bubble')]
    .filter(el => visible(el) && !el.closest('form,aside,nav,[contenteditable="true"],[data-testid="assistant-message"]'));
  const newAssistant = (snap, strict = false) => {
    const list = chatAssistants();
    if (!list.length) return null;
    if (strict && snap.grokBefore) {
      const last = list[list.length - 1];
      const text = chatTextOf(last), key = grokReplyKey(last);
      if (key && snap.grokBefore.keys.has(key)) return null;
      if (snap.grokBefore.items.has(last)) return snap.grokBefore.items.get(last) || !text ? null : last;
      if (!key && (!text || snap.grokBefore.texts.has(text))) return null;
      return last;
    }
    if (list.length > snap.count) return list.slice(snap.count).filter((el) => chatTextOf(el)).pop() || list[list.length - 1];
    for (let i = list.length - 1; i >= Math.max(0, list.length - 3); i -= 1) {
      const t = chatTextOf(list[i]);
      if (t && t !== snap.lastText && t !== snap.prevText) return list[i];
    }
    return null;
  };
  const attachChatInputs = async (editor, inputs, _cfg, _refs, opts = {}) => {
    if (!Array.isArray(inputs) || inputs.length === 0) return;
    const form = chatComposer(editor);
    if (chatAttachmentState(editor).images.length) throw new Error('参考图校验失败：输入框中存在其他草稿图片');
    const readInput = () => pickFileInput(chatComposer(chatEditor() || editor), inputs) || pickFileInput(document, inputs);
    let input = readInput();
    if (input && !opts.preferChoose) {
      const r = await tSetFiles(input, inputs, opts);
      if (r.ok) return;
      if (!opts.compact) throw new Error(SPEC.name + ' 参考图上传失败：' + r.err);
    }
    const ATTACH_RE = reOf(SPEC.attachLabel);
    const pickAttachBtn = scope => [...(scope?.querySelectorAll('button,[role="button"],[aria-haspopup]') || [])].find(b =>
      visible(b) && !b.closest('nav,aside,[role="menu"],[role="listbox"],' + chatMsgScope) && !isChatAttachmentControl(b) &&
      (ATTACH_RE.test((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + normText(b)) || normText(b) === '+'));
    const btn = ATTACH_RE && (pickAttachBtn(form) || pickAttachBtn(document));
    const tryChoose = async (el) => {
      const chosen = await tChooseFiles(el, inputs, opts);
      if (!chosen.ok) return false;
      if (document.querySelector('[role="menu"]')) await tEscape();
      return true;
    };
    if (btn) {
      if (typeof tChooseFiles === 'function') { if (await tryChoose(btn)) return; }
      else await tClick(btn);
      await sleep(350);
      input = readInput();
      if (!input && typeof tChooseFiles === 'function') {
        const MENU_RE = /上传图片|上传照片|上传参考图|上传文件|本地上传|从本地上传|添加参考图|添加图片|添加照片|添加文件|upload\\s*(?:image|photo|file)|add\\s*photos?/i;
        const menuItem = [...document.querySelectorAll('[role="menu"] button, [role="menu"] [role^="menuitem"], [role="listbox"] [role="option"], [data-radix-popper-content-wrapper] button, [popover] button, .t-popup__content button, .t-popup__content li, .yb-dropdown button, .yb-dropdown li, [class*="popover" i] button, [class*="dropdown" i] li')]
          .find((el) => visible(el) && MENU_RE.test((el.getAttribute('aria-label') || '') + ' ' + normText(el)));
        if (menuItem) { if (await tryChoose(menuItem)) return; await sleep(300); input = readInput(); }
      }
    }
    if (!input) throw new Error(SPEC.name + ' 页面里没找到图片上传入口（已尝试原生拦截），请在项目浏览器里手动添加参考图后重试');
    const r = await tSetFiles(input, inputs, opts);
    if (!r.ok) throw new Error(SPEC.name + ' 参考图上传失败：' + r.err);
    if (document.querySelector('[role="menu"]')) await tEscape();
  };
  ${hooks.controlsJs ? CHAT_NATIVE_CONTROLS + hooks.controlsJs : ""}
  const site = {
    prepare: async () => (chatSignedOut() ? { status: 'needs-auth', message: SPEC.name + ' 尚未登录，请在项目浏览器标签页完成登录' } : null),
    findEditor: async () => {
      for (let i = 0; i < 60; i += 1) {
        const ed = chatEditor();
        if (ed) {
          const scope = ed.closest('form, .agent-chat__input-box, [data-testid*="composer"], [class*="composer" i]') || ed.parentElement;
          const hydrated = !scope || scope.querySelectorAll('button, [role="button"]').length > 0;
          if (hydrated || i >= 20) return ed;
        }
        await sleep(300);
      }
      return null;
    },
    ${hooks.prepareUploadJs ? `prepareUpload: async (cfg, editor) => { ${hooks.prepareUploadJs} },` : "prepareUpload: async () => null,"}
    applyConfig: async (cfg, editor) => {
      useCleanBasePrompt = false;
      if (chatSignedOut()) throw Object.assign(new Error(SPEC.name + ' 尚未登录，请在项目浏览器标签页完成登录'), { qhStatus: 'needs-auth' });
      ${hooks.controlsJs ? "await configureChatSite(cfg, editor, false);" : ""}
      await tTypeInto(chatEditor() || editor, effectivePrompt(cfg), appendPromptAfterMode);
    },
    ${hooks.controlsJs ? "verifyConfig: (cfg, editor) => configureChatSite(cfg, editor, true)," : ""}
    attachInputs: attachChatInputs,
    snapshot: () => {
      const list = chatAssistants();
      const grokBefore = SPEC.name === 'Grok' ? {
        items: new Map(list.map(el => [el, chatTextOf(el)])), keys: new Set(list.map(grokReplyKey).filter(Boolean)),
        texts: new Set(list.map(chatTextOf).filter(Boolean)), users: new Set(grokUserRows()), userKeys: new Set(grokUserRows().map(grokReplyKey).filter(Boolean)),
      } : undefined;
      return { grokBefore, count: list.length, lastText: list.length ? chatTextOf(list[list.length - 1]) : '', prevText: list.length > 1 ? chatTextOf(list[list.length - 2]) : '', seenMd: new Set(mdNodes().map(readText).filter(Boolean)), seenLines: new Set(mainLines()), imgs: new Set([...document.querySelectorAll('img')].map((i) => upgradeImageUrl(i.currentSrc || i.src)).filter(Boolean)) };
    },
    submit: async (editor, prompt, cfg) => {
      const activePrompt = effectivePrompt(cfg) || prompt;
      let current = chatEditor() || editor;
      if (!promptState(editorText(current), activePrompt).core) {
        await sleep(250);
        current = chatEditor() || current;
      }
      if (!promptState(editorText(current), activePrompt).core) {
        const prefixReady = squash(editorText(current)).includes(squash(activePrompt).slice(0, 12));
        await tTypeInto(current, activePrompt, prefixReady ? false : appendPromptAfterMode);
      }
      if (!canSend(chatSendButton(current))) {
        await sleep(250);
        current = chatEditor() || current;
        if (!canSend(chatSendButton(current)) && chatSendButton(current)) {
          current.focus?.(); moveCaretToEnd(current);
          await nativeCall({ kind: 'type', text: ' ' }, 2000); await tKey('Backspace'); await sleep(200);
        }
      }
      const expected = cfg.inputs?.length ?? 0;
      let uploadErrTicks = 0;
      let lastAttachSig = '';
      let lastAttachChangeAt = Date.now();
      let compactRetried = false;
      const retryCompact = async (ed, attachments) => {
        compactRetried = true;
        // If a file is already mounted and ready, do not remove or re-upload it for an unrelated page spinner.
        if (!attachments.images.length || !await clearStalledAttachments(attachments.images, () => chatAttachmentState(chatEditor() || ed))) {
          return { ok: false, fatal: true, reason: SPEC.name + ' 未确认上一批参考图已清空，已停止重传。请检查网页草稿' };
        }
        await attachChatInputs(chatEditor() || ed, cfg.inputs, cfg, null, { compact: true, preferChoose: true });
        uploadErrTicks = 0;
        lastAttachSig = '';
        lastAttachChangeAt = Date.now();
        return { ok: false, reason: '参考图正在重新上传' };
      };
      const verified = await verifyWebSubmission(chatEditor, activePrompt, chatSendButton,
        () => site.verifyConfig?.(cfg, chatEditor()), async ed => {
          const attachments = chatAttachmentState(ed);
          const count = attachments.images.length;
          if (count > expected) return { ok: false, fatal: true, reason: SPEC.name + ' 参考图数量不符（期望 ' + expected + '，当前 ' + count + '），请清理网页草稿后重试' };
          if (attachments.ready && count === expected) return { ok: true };
          if (expected > 0 && attachments.uploadError) {
            uploadErrTicks += 1;
            const hint = /目前处理上传内容时遇到问题|trouble processing/i.test(attachments.uploadError) ? '（若为免费版账号可能已达 24 小时上传限额，请稍后重试或切换账号）' : '';
            if (uploadErrTicks >= 4 && !compactRetried) return retryCompact(ed, attachments);
            return { ok: false, fatal: uploadErrTicks >= 8 && compactRetried, reason: '参考图上传失败：' + attachments.uploadError + hint };
          }
          uploadErrTicks = 0;
          if (expected > 0 && attachments.sig !== lastAttachSig) {
            lastAttachSig = attachments.sig;
            lastAttachChangeAt = Date.now();
          } else if (expected > 0 && count < expected && !compactRetried && Date.now() - lastAttachChangeAt >= 14000) {
            return retryCompact(ed, attachments);
          }
          return { ok: false, reason: '参考图仍在上传或预览未完成（期望 ' + expected + '，当前 ' + count + (attachments.ready ? '' : '，上传中') + '）' };
        });
      const { send, warnings } = verified;
      const perfBefore = perfLen();
      const btn = send.getAttribute('aria-label') || send.getAttribute('data-testid') || 'send';
      await tClick(send);
      return { btn, diagBtns: '', perfBefore, nativeClicked: true, nativeErr: '', topHit: 'trusted', warnings };
    },
    failure: () => null,
    collect: async (cfg, snap, ctx) => {
      const strict = cfg.kind === 'chat' && Boolean(snap.grokBefore);
      const node = newAssistant(snap, strict);
      const busy = chatBusy();
      let observedSubmission;
      if (strict) {
        const prompt = squash(effectivePrompt(cfg) || cfg.prompt);
        const current = chatEditor();
        const inDraft = current && promptState(editorText(current), effectivePrompt(cfg) || cfg.prompt).core;
        const user = grokUserRows().find(el => !snap.grokBefore.users.has(el) && !snap.grokBefore.userKeys.has(grokReplyKey(el)) && squash(readText(el)) === prompt);
        if (user) ctx.grokUserTurn = user;
        // A click acknowledgement or unrelated fetch is not evidence that Grok sent this message.
        observedSubmission = Boolean(user || node && !inDraft);
      }
      const notSubmitted = checkSubmitted(cfg, ctx, observedSubmission);
      if (notSubmitted) return notSubmitted;
      if (strict && (!ctx.sawActivity || !node || (ctx.grokUserTurn?.isConnected && !(ctx.grokUserTurn.compareDocumentPosition(node) & 4)))) {
        ctx.lastChat = ''; ctx.stableTicks = 0; return null;
      }
      let text = node ? chatTextOf(node) : '';
      const fromFallback = cfg.kind === 'chat' && !strict && !text;
      if (fromFallback) text = fallbackChatText(snap, cfg.prompt);
      if (text && text === ctx.lastChat) ctx.stableTicks = (ctx.stableTicks || 0) + 1;
      else { ctx.lastChat = text; ctx.stableTicks = 0; }
      if (!busy && ERROR_RE && text && ERROR_RE.test(text) && ctx.stableTicks >= 1) {
        return { status: 'error', ...(/当前版本过低/.test(text) ? { code: 'yuanbao-stale-bundle' } : {}), message: SPEC.name + ' 回复：' + text.slice(0, 160) };
      }
      if (cfg.kind === 'image') {
        let hasPendingImg = false;
        if (node && !busy) {
          const scope = (SPEC.turn && node.closest(SPEC.turn)) || node;
          for (const pending of scope.querySelectorAll('img')) {
            if (!pending.closest('[class*="avatar" i]') && (!pending.complete || pending.naturalWidth === 0)) {
              hasPendingImg = true;
              pending.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
            }
          }
        }
        const imgs = node ? chatImagesIn(node, snap) : [];
        if (!imgs.length || SPEC.collectAllImages) {
          for (const img of chatImagesNew(snap)) {
            const key = upgradeImageUrl(img.currentSrc || img.src);
            if (!imgs.some((item) => upgradeImageUrl(item.currentSrc || item.src) === key)) imgs.push(img);
          }
        }
        const key = imgs.map((i) => upgradeImageUrl(i.currentSrc || i.src)).join('|');
        if (key && key === ctx.lastImgKey) ctx.imgTicks = (ctx.imgTicks || 0) + 1; else { ctx.lastImgKey = key; ctx.imgTicks = 0; }
        if (imgs.length && !busy && ctx.imgTicks >= 2) {
          if (SPEC.requireFullResOriginals) {
            const wantCount = Number(cfg.count) > 0 ? Number(cfg.count) : (SPEC.expectedImages || imgs.length);
            const canTryNow = ctx.lastOrigAttemptTick === undefined || (ctx.imgTicks - ctx.lastOrigAttemptTick >= 4);
            if (imgs.length >= wantCount && canTryNow) {
              ctx.lastOrigAttemptTick = ctx.imgTicks;
              ctx.origAttempts = (ctx.origAttempts || 0) + 1;
              const assets = await chatImageAssets(imgs, cfg, false);
              if (assets.length) return { status: 'ok', assets };
              ctx.origDownloadFail = true;
            } else if (imgs.length >= wantCount && ctx.origDownloadFail && ctx.origAttempts >= 3 && ctx.imgTicks >= 10) {
              return { status: 'error', message: SPEC.name + '：未获取到全部 ' + wantCount + ' 张无损原图（部分仍为缩略图或大图查看器下载失败），请重试' };
            }
          } else {
            let assets = await chatImageAssets(imgs, cfg, false);
            if (!assets.length && ctx.imgTicks >= 6) assets = await chatImageAssets(imgs, cfg, true);
            if (assets.length) return { status: 'ok', assets };
          }
        }
        const waitTicks = (hasPendingImg || (SPEC.collectAllImages && /图片已生成|正在生成|生成中/i.test(text || ''))) ? 24 : 8;
        if (!imgs.length && !busy && text && ctx.stableTicks >= waitTicks) return { status: 'error', message: SPEC.name + ' 没有生成图片，网站回复：' + text.slice(0, 160) };
        return null;
      }
      const submittedPrompt = effectivePrompt(cfg) || cfg.prompt;
      if (!text || text === submittedPrompt) return null;
      if (!busy && ctx.stableTicks >= (fromFallback ? 4 : 2) && Date.now() - ctx.submittedAt > 2500) return { status: 'ok', text };
      return null;
    },
    onTimeout: async (cfg, snap, ctx) => {
      if (cfg.kind === 'image') {
        const imgs = chatImagesNew(snap);
        const assets = await chatImageAssets(imgs, cfg, !SPEC.requireFullResOriginals);
        if (assets.length) return { status: 'ok', assets };
        if (SPEC.requireFullResOriginals && imgs.length) {
          return { status: 'error', message: SPEC.name + '：未获取到全部无损原图（部分仍为缩略图或下载超时），请重试' };
        }
        return null;
      }
      if (cfg.kind === 'chat' && snap.grokBefore) return null;
      return cfg.kind === 'chat' && ctx.lastChat ? { status: 'ok', text: ctx.lastChat } : null;
    },
    diag: (snap) => 'A=' + chatAssistants().length + '/' + (snap?.count ?? 0) + ',B=' + (chatBusy() ? 1 : 0) + ',M=' + mainLines().length + ',U=' + location.pathname,
  };
`;
}

export function buildChatProbe(spec: ChatSiteSpec): string {
    return `
  const signInRe = ${spec.signInText ? `new RegExp(${JSON.stringify(spec.signInText)}, 'i')` : "null"};
  const signedOutSel = ${JSON.stringify(spec.signedOut ?? [])};
  const signInVisible = signedOutSel.some((sel) => [...document.querySelectorAll(sel)].some(visibleEl))
    || Boolean(signInRe && [...document.querySelectorAll('a, button')].some((el) => visibleEl(el) && signInRe.test((el.textContent || '').trim())));
  const editorSel = ${JSON.stringify(spec.editor)};
  const editorFound = editorSel.some((sel) => [...document.querySelectorAll(sel)].some(visibleEl));
  if (hasPw || /login|sign_in|signin|auth/.test(path) || host.includes('accounts.google')) {
    return { loggedIn: false, reason: ${JSON.stringify(spec.name)} + ' 尚未登录，请在项目浏览器中完成登录。' };
  }
  if (signInVisible) return { loggedIn: false, reason: ${JSON.stringify(spec.name)} + ' 尚未登录（页面上有登录入口），请在项目浏览器中完成登录。' };
  return editorFound ? { loggedIn: true } : { loggedIn: false, reason: '没找到 ' + ${JSON.stringify(spec.name)} + ' 的输入框，请在项目浏览器中打开对话页确认已登录。' };
`;
}
