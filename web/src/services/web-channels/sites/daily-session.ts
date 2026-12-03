import type { WebSiteId } from "../types";

/** 每日共享会话名称（同一自然日复用同一个项目/会话，并在网页重命名）。 */
export function dailyWebSessionName(date = new Date()): string {
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-BlinkFlow`;
}

export interface DailyPage {
    action: "index" | "open" | "recover-project" | "reuse";
    url: string;
}

/** 网页文档跳转由宿主单独导航并重建注入上下文。 */
export async function runDailyWebPages<T extends { status: string }>(
    site: WebSiteId,
    index: string,
    run: (page: DailyPage) => Promise<T>,
    initial?: DailyPage,
): Promise<T> {
    let page: DailyPage = initial ?? { action: "index", url: index };
    for (let i = 0; i < 4; i++) {
        const result = await run(page);
        const changed = result.status === "web-document-changed";
        if (!changed && result.status !== "daily-navigation") return result;
        if (
            changed &&
            page.action !== "reuse" &&
            (site !== "flow" || page.action !== "index")
        ) {
            throw new Error("网页执行期间发生整页跳转，请检查网页是否已收到任务");
        }
        const request = result as T & Partial<DailyPage>;
        if (changed && site === "flow" && page.action === "index") {
            page = { action: "recover-project", url: request.url || index };
        } else if (request.action === "index" || changed) {
            page = { action: "index", url: index };
        } else {
            const target = new URL(request.url || "", index);
            const source = new URL(index);
            const flowOrigin = site === "flow" && target.origin === "https://flow.google.com";
            if (
                request.action !== "open" ||
                !request.url ||
                target.protocol !== "https:" ||
                (target.origin !== source.origin && !flowOrigin) ||
                target.username ||
                target.password
            ) {
                throw new Error("每日会话链接与渠道不符，已停止网页任务");
            }
            page = { action: "open", url: target.href };
        }
    }
    throw new Error("未能确认当天网页会话，请查看项目浏览器中的历史列表");
}

const dailySessionQuota = String.raw`
  const dailyTurnRecord = () => {
    try {
      const value = JSON.parse(localStorage.getItem(dailyTurnKey) || 'null');
      return value && typeof value === 'object' ? value : null;
    } catch { return null; }
  };
  const dailyNextName = () => cfg.dailyName;
  let dailyName = dailyNextName();
  const dailyTurnLimitReached = (path) => {
    if (!path || dailyFlow) return false;
    const state = dailyTurnRecord();
    const byPath = state?.byPath && typeof state.byPath === 'object' ? state.byPath : null;
    return Number(byPath?.[path] || 0) >= DAILY_TURN_LIMIT;
  };
  const recordDailyTurn = () => {
    if (dailyFlow) return;
    const previous = dailyTurnRecord() || {};
    const byPath = previous.byPath && typeof previous.byPath === 'object' ? { ...previous.byPath } : {};
    const activePath = dailySessionKey(dailyDraft?.path) || dailySessionKey(dailyPath(location.href));
    if (activePath) {
      byPath[activePath] = Number(byPath[activePath] || 0) + 1;
    }
    const entries = Object.entries(byPath);
    const trimmed = entries.length > 100 ? Object.fromEntries(entries.slice(-100)) : byPath;
    const turns = activePath ? Number(trimmed[activePath] || 1) : Number(previous.turns || 0) + 1;
    localStorage.setItem(dailyTurnKey, JSON.stringify({ name: dailyName, serial: 1, turns, byPath: trimmed }));
  };
`;

const DAILY_RENAME_RUNTIME = String.raw`
  const dailyRenamePattern = /^(?:(?:edit|mode_edit|edit_square|edit_note|border_color|stylus|drive_file_rename_outline)\s*)?(?:edit(?: project)? (?:name|title)|rename(?: (?:chat|project|conversation|conversation title))?|重命名(?:项目|对话|会话|聊天)?|修改(?:名称|标题)|编辑(?:名称|标题|会话)|drive_file_rename_outline|edit)(?:\s*(?:ctrl|cmd|alt|shift|⌘|⌥|⇧).*)?$/i;
  const dailyActionsPattern = /^(?:(?:conversation actions|chat actions|conversation options|project options|more(?: (?:options|actions|project options))?|more_horiz|more_vert|open conversation options|open chat options|open options|options|对话操作|会话操作|聊天操作|项目操作|打开对话选项|对话选项|打开会话选项|会话选项|打开聊天选项|聊天选项|打开项目选项|项目选项|更多操作|更多选项|菜单|更多(?:项目)?(?:操作|选项)?|…|\.\.\.)(?: 的操作)?|.+?(?:的更多选项|的更多操作))$/i;
  const dailyDialogSel = '[role="dialog"],dialog[open],[aria-modal="true"],.t-dialog,.mat-mdc-dialog-container';
  const dailyConfirmPattern = /^(?:save|rename|confirm|ok|submit|done|保存|确认|确定|重命名|完成)$/i;
  const dailyCancelPattern = /^(?:cancel|close|取消|关闭|×)$/i;
  const dailyTextFieldSel = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="search"]):not(.search-input),[contenteditable="true"]:not(.ProseMirror):not(.ql-editor)';
  const dailyMenuLayerSel = '[role="menu"],[role="listbox"],[data-radix-popper-content-wrapper],[data-radix-menu-content],[data-floating-ui-portal],.cdk-overlay-pane,[popover],[class*="popover" i],[class*="dropdown" i],[class*="menu" i],.semi-portal,.semi-dropdown,.arco-dropdown,.t-popup__content,.yb-dropdown';
  const dailyActionBtnSel = 'button,[role="button"],input[type="submit"],input[type="button"]';
  const dailyFindDialogButton = (scope, pattern, includeDisabled = false) => scope
    ? dailyAll(scope, dailyActionBtnSel).find(el => {
      if (!includeDisabled && (el.disabled || el.getAttribute('aria-disabled') === 'true')) return false;
      return dailyLabels(el).some(s => pattern.test(s));
    }) || null
    : null;
  const dailyRenameDialogOf = (field, rowContainer) => {
    if (!field) return null;
    const explicit = field.closest(dailyDialogSel);
    if (explicit) return explicit;
    let fallbackForm = null;
    let cur = field.parentElement;
    for (let i = 0; i < 6 && cur && !cur.matches('body,html,main,[role="main"],nav,aside,flow-prompt-box,flow-base-prompt-box'); i++, cur = cur.parentElement) {
      if (rowContainer && cur.contains(rowContainer) && cur !== rowContainer) break;
      const r = cur.getBoundingClientRect?.();
      const huge = Boolean(r && r.width > 0 && window.innerWidth > 0 && r.width > window.innerWidth * 0.95 && r.height > window.innerHeight * 0.92);
      if (huge) break;
      if (dailyFindDialogButton(cur, dailyConfirmPattern, true) || dailyFindDialogButton(cur, dailyCancelPattern, true)) return cur;
      if (!fallbackForm && cur.matches('form,[class*="modal" i],[class*="dialog" i],[popover]')) fallbackForm = cur;
    }
    return fallbackForm || field.closest('form');
  };
  const dailyFindField = rowContainer => {
    const dialogField = dailyAll(document, dailyDialogSel).flatMap(d => dailyAll(d, dailyTextFieldSel + ',textarea'))[0];
    if (dialogField) return dialogField;
    const modalField = dailyAll(document, dailyTextFieldSel).find(el => {
      if (el.closest('main form, flow-prompt-box, flow-base-prompt-box, nav, aside, [role="navigation"], [data-testid="chat_input"], [data-testid="chat-input-container"], input-area-v2, .agent-chat__input-box')) return false;
      const dlg = dailyRenameDialogOf(el, null);
      return Boolean(dlg && (dailyFindDialogButton(dlg, dailyConfirmPattern, true) || dailyFindDialogButton(dlg, dailyCancelPattern, true)));
    });
    if (modalField) return modalField;
    if (dailyFlow) {
      const flowField = dailyAll(document, 'input.editable-text-input.editing, input.editable-text-input')[0];
      if (flowField) return flowField;
    }
    if (rowContainer) {
      const rowField = dailyAll(rowContainer, dailyTextFieldSel).find(el => !el.closest('main form, flow-prompt-box, flow-base-prompt-box'));
      if (rowField) return rowField;
    }
    const rootField = !dailyFlow
      ? dailyAll(dailyRoot(), dailyTextFieldSel).find(el => !el.closest('main form, flow-prompt-box, flow-base-prompt-box'))
      : null;
    if (rootField) return rootField;
    const activeEl = document.activeElement;
    if (activeEl?.matches?.(dailyTextFieldSel) && !activeEl.closest('main form, flow-prompt-box, flow-base-prompt-box')) {
      if (activeEl.closest(dailyDialogSel) || (rowContainer && rowContainer.contains(activeEl)) || (dailyFlow && activeEl.matches('input.editable-text-input'))) {
        return activeEl;
      }
    }
    return null;
  };
  const dailyOpenMenuLayers = () => dailyAll(document, dailyMenuLayerSel)
    .filter(layer => !(layer.querySelector('input[type="file"]') && !dailyText(layer)));
  const dailyFindMenuRename = rowContainer => {
    const layers = dailyOpenMenuLayers();
    for (const layer of layers) {
      const hit = dailyControl(layer, dailyRenamePattern)
        || dailyAll(layer, 'li,[role^="menuitem"],[role="option"],button,[role="button"],[class*="dropdown__item" i]')
          .find(el => dailyLabels(el).some(s => dailyRenamePattern.test(s)) || dailyAll(el, 'span,div').some(n => dailyRenamePattern.test(dailyText(n))));
      if (hit) return { item: hit, layer };
    }
    const localHit = rowContainer ? dailyControl(rowContainer, dailyRenamePattern) : null;
    if (localHit) return { item: localHit, layer: null };
    if (dailyFlow) {
      const topHit = dailyAll(document, 'button,[role="button"],[role^="menuitem"],[role="option"]').find(el =>
        !el.closest('nav,aside,form,flow-prompt-box,flow-base-prompt-box') &&
        el.getBoundingClientRect().top <= 120 &&
        dailyLabels(el).some(s => dailyRenamePattern.test(s)));
      if (topHit) return { item: topHit, layer: null };
    }
    return null;
  };
  const dailyFlowHeaderMore = () => {
    const forbid = /库|集合|collection|folder|工具|tool|新建|create|home|首页|返回|back|media|image|video|download|下载|zoom|scale|aspect|\badd\b|add_2/i;
    const candidates = dailyAll(document, 'button,[role="button"]').filter(el => {
      if (el.closest('nav,aside,[role="menu"],[role="listbox"],form,flow-prompt-box,flow-base-prompt-box')) return false;
      const r = el.getBoundingClientRect();
      // Left project title's more_vert sits on the left side of the header (well left of the right-side global toolbar).
      if (r.top < 0 || r.top > 120 || r.left < 60 || r.left > 520 || r.width > 72 || r.height > 72) return false;
      const label = dailyLabels(el).join(' ');
      if (forbid.test(label) || dailyCompact(label) === '+') return false;
      return dailyActionsPattern.test(label.trim())
        || el.getAttribute('aria-haspopup') === 'menu'
        || /more_vert|more_horiz|more|更多|选项|菜单/i.test(label + ' ' + (el.className || ''));
    });
    candidates.sort((a, b) => {
      const score = el => (/more_vert|more_horiz|更多|menu/i.test(dailyLabels(el).join(' ')) || el.getAttribute('aria-haspopup') === 'menu' ? 0 : 1);
      const d = score(a) - score(b);
      if (d !== 0) return d;
      const dl = a.getBoundingClientRect().left - b.getBoundingClientRect().left;
      return dl !== 0 ? dl : a.getBoundingClientRect().top - b.getBoundingClientRect().top;
    });
    return candidates[0] || null;
  };
  const dailyCloseOpenedUi = async (dialogRoot, field, openedMenu) => {
    if (dialogRoot && dialogRoot.isConnected && visible(dialogRoot)) {
      const cancelBtn = dailyFindDialogButton(dialogRoot, dailyCancelPattern);
      if (cancelBtn) {
        await tClick(cancelBtn).catch(() => {});
        const gone = await dailyWait(() => !dialogRoot.isConnected || !visible(dialogRoot), 6);
        if (gone) return;
      }
      await tEscape().catch(() => {});
      await dailyWait(() => !dialogRoot.isConnected || !visible(dialogRoot), 6);
      return;
    }
    if (field && field.isConnected && visible(field)) {
      await tEscape().catch(() => {});
      try { field.blur?.(); } catch {}
    }
    if (openedMenu && openedMenu.isConnected && visible(openedMenu)) {
      await tEscape().catch(() => {});
    }
  };
  const dailyApplyRenameField = async (field, rowContainer, openedMenu) => {
    if (!field) {
      await dailyCloseOpenedUi(null, null, openedMenu);
      throw new Error('重命名失败：网页没有显示会话名称输入框');
    }
    const dialogRoot = dailyRenameDialogOf(field, rowContainer);
    const hasModalChrome = Boolean(
      field.closest(dailyDialogSel) ||
      (dialogRoot && (dialogRoot.matches('[class*="modal" i],[class*="dialog" i],[popover]') || dailyFindDialogButton(dialogRoot, dailyCancelPattern, true)))
    );
    const dailyStrictTrusted = (typeof STRICT_TRUSTED !== 'undefined' && STRICT_TRUSTED) || cfg.siteId === 'flow' || cfg.siteId === 'gemini';
    try {
      try { field.focus?.(); field.select?.(); } catch {}
      await tTypeInto(field, dailyName);
      if (!dailyStrictTrusted && typeof legacyFill === 'function' && String(field.value ?? field.textContent).trim() !== dailyName) {
        legacyFill(field, dailyName);
        try { field.dispatchEvent(new Event('change', { bubbles: true })); } catch {}
        await sleep(120);
      }
      if (String(field.value ?? field.textContent).trim() !== dailyName) throw new Error('网页会话名称没有完整写入');
      const hasSaveCandidate = Boolean(dialogRoot && dailyFindDialogButton(dialogRoot, dailyConfirmPattern, true));
      const save = hasSaveCandidate
        ? await dailyWait(() => dailyFindDialogButton(dialogRoot, dailyConfirmPattern), 8)
        : null;
      if (hasSaveCandidate && !save) throw new Error('重命名失败：改名弹窗确认按钮不可用');
      if (save) {
        await tClick(save);
      } else {
        field.focus?.();
        try { field.dispatchEvent(new Event('change', { bubbles: true })); } catch {}
        await tKey('Enter');
        await sleep(90);
        if (field.isConnected && visible(field)) {
          try { field.blur?.(); } catch {}
        }
      }
      const expectsModalClose = Boolean(hasModalChrome || save);
      const liveNamed = () => Boolean((rowContainer?.isConnected && dailyNamed(rowContainer)) || dailyPageNamed());
      const closed = await dailyWait(() => {
        if (expectsModalClose) {
          return (!field.isConnected || !visible(field)) &&
            (!dialogRoot || !dialogRoot.isConnected || !visible(dialogRoot));
        }
        if (!field.isConnected || !visible(field)) return true;
        if (dailyFlow) {
          return !field.classList.contains('editing') && String(field.value ?? '').trim() === dailyName;
        }
        return document.activeElement !== field && liveNamed();
      }, 16);
      if (!closed) {
        if (!expectsModalClose && liveNamed()) return;
        throw new Error('重命名失败：确认后改名弹窗未关闭');
      }
    } catch (err) {
      await dailyCloseOpenedUi(dialogRoot, field, openedMenu);
      throw err;
    }
  };
  const dailyFlowProjectRename = async () => {
    if (dailyPageNamed()) return;
    let openedMenu = null;
    let rename = dailyAll(document, 'button,[role="button"],[role^="menuitem"],[role="option"]').find(el =>
      !el.closest('nav,aside,form,flow-prompt-box,flow-base-prompt-box') &&
      el.getBoundingClientRect().top <= 120 &&
      dailyLabels(el).some(s => dailyRenamePattern.test(s)));
    if (!rename) {
      const more = await dailyWait(dailyFlowHeaderMore, 12);
      if (!more) throw new Error('重命名失败：未找到 Flow 项目顶栏菜单（已跳过侧栏集合按钮）');
      await tClick(more);
      const hit = await dailyWait(() => dailyFindMenuRename(null), 12);
      rename = hit?.item || null;
      openedMenu = hit?.layer || dailyOpenMenuLayers().at(-1) || null;
    }
    if (!rename) {
      await dailyCloseOpenedUi(null, null, openedMenu);
      throw new Error('重命名失败：Flow 项目菜单中未找到重命名选项');
    }
    await tClick(rename);
    const field = await dailyWait(() => dailyFindField(null));
    await dailyApplyRenameField(field, null, openedMenu);
  };
  const dailyRename = async row => {
    if (row ? dailyNamed(row) : dailyPageNamed()) return;
    if (dailyFlow && dailyPath(location.href)) {
      await dailyFlowProjectRename();
      return;
    }
    const rowContainer = row ? dailyResolveContainer(row) : null;
    const isRowOptionFallback = el => {
      if (!el || el === row || el.contains(row)) return false;
      if (el.matches('a[href]')) return false;
      const text = dailyLabels(el).join(' ');
      if (/删除|delete|remove|trash|归档|archive|隐藏|hide|置顶|pin|收藏|star|分享|share|库|集合|新建|add/i.test(text) || dailyCompact(text) === '+') return false;
      return true;
    };
    const findRowOptions = () => rowContainer
      ? (dailyControl(rowContainer, dailyActionsPattern)
        || dailyAll(rowContainer, 'button[aria-haspopup="menu"],button[data-testid*="options" i],[data-test-id*="actions"],[data-testid*="more" i],[data-testid*="menu" i],[class*="more" i],[class*="action" i],[class*="operate" i],button,[role="button"]').find(isRowOptionFallback))
      : null;
    const hoverRow = async target => {
      if (!target) return;
      await tMove(target);
      const dailyStrictTrusted = (typeof STRICT_TRUSTED !== 'undefined' && STRICT_TRUSTED) || cfg.siteId === 'flow' || cfg.siteId === 'gemini';
      if (!dailyStrictTrusted) {
        for (const el of new Set([target, row].filter(Boolean))) {
          try {
            const rect = el.getBoundingClientRect?.();
            const x = rect ? Math.max(0, Math.round(rect.left + rect.width / 2)) : 0;
            const y = rect ? Math.max(0, Math.round(rect.top + rect.height / 2)) : 0;
            if (typeof PointerEvent === 'function') {
              el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, clientX: x, clientY: y }));
              el.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, clientX: x, clientY: y }));
            }
            if (typeof MouseEvent === 'function') {
              el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: x, clientY: y }));
              el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, clientX: x, clientY: y }));
            }
          } catch {}
        }
      }
    };
    if (rowContainer) {
      await hoverRow(rowContainer);
      await dailyWait(() => dailyControl(rowContainer, dailyRenamePattern) || findRowOptions(), 8);
    }
    let openedMenu = null;
    let rename = rowContainer ? dailyControl(rowContainer, dailyRenamePattern) : null;
    const headerIgnoreRe = /删除|delete|remove|trash|归档|archive|置顶|pin|收藏|star|分享|share|静音|mute|声音|朗读|voice|mic|新建|new|搜索|search|设置|setting|登录|login|头像|avatar|下载|download|上传|upload|展开|收起|expand|collapse|sidebar|侧边栏/i;
    const findPageHeaderOptions = () => {
      const candidates = dailyAll(document, 'header button,header [role="button"],main button[aria-haspopup="menu"],main button[aria-label*="actions" i],main button[aria-label*="操作"],[data-testid*="conversation-options" i],[data-testid*="chat_header" i] button,button[data-testid*="header" i][data-testid*="more" i],button,[role="button"]')
        .filter(el => {
          if (el.closest('nav,aside,form,[role="navigation"],[data-testid*="sidebar" i],[class*="sidebar" i],[class*="input" i]')) return false;
          const r = el.getBoundingClientRect();
          if (r.top < 0 || r.top > 115 || r.width > 72 || r.height > 72) return false;
          const labels = dailyLabels(el);
          if (labels.some(s => headerIgnoreRe.test(s))) return false;
          return labels.some(s => dailyActionsPattern.test(s))
            || el.getAttribute('aria-haspopup') === 'menu'
            || el.matches('[data-testid*="conversation-options" i],[data-testid*="more" i]')
            || (/more|action|option|更多|选项|操作/i.test((el.getAttribute('data-testid') || '') + ' ' + (el.className || '')));
        });
      candidates.sort((a, b) => {
        const score = el => {
          const labels = dailyLabels(el);
          const exact = labels.some(s => dailyActionsPattern.test(s)) ? 0 : 1;
          const right = el.getBoundingClientRect().left >= 240 ? 0 : 1;
          return exact * 2 + right;
        };
        return score(a) - score(b);
      });
      return candidates.slice(0, 4);
    };
    const openMenuForRename = async trigger => {
      if (!trigger) return false;
      trigger.scrollIntoView?.({ block: 'center' });
      await tMove(trigger);
      await sleep(120);
      await tClick(trigger);
      await sleep(180);
      const hit = await dailyWait(() => dailyFindMenuRename(rowContainer), 12);
      if (hit?.item) {
        rename = hit.item;
        openedMenu = hit.layer || dailyOpenMenuLayers().at(-1) || null;
        return true;
      }
      const stray = dailyOpenMenuLayers().at(-1) || null;
      if (stray) await dailyCloseOpenedUi(null, null, stray);
      return false;
    };
    if (!rename) {
      const rowOptions = findRowOptions();
      if (rowOptions) await openMenuForRename(rowOptions);
      if (!rename && !dailyFlow) {
        for (const headerOptions of findPageHeaderOptions()) {
          if (headerOptions === rowOptions) continue;
          if (await openMenuForRename(headerOptions)) break;
        }
      }
    }
    let field = null;
    if (rename) {
      await tClick(rename);
      field = await dailyWait(() => dailyFindField(rowContainer));
    } else if (rowContainer && !rowContainer.matches('a[href]') && !rowContainer.querySelector('a[href]')) {
      await tClick(rowContainer);
      await sleep(180);
      field = await dailyWait(() => dailyFindField(rowContainer), 8);
      if (!field) {
        await tClick(rowContainer);
        field = await dailyWait(() => dailyFindField(rowContainer), 8);
      }
    }
    await dailyApplyRenameField(field, rowContainer, openedMenu);
  };
`;

export const DEEPSEEK_HISTORY_ROWS = 'a[href*="/a/chat/s/"],a[href*="/chat/s/"],[data-testid*="conversation" i],[data-testid*="session" i],[data-testid*="history-item" i]';

const rowSelectors: Record<WebSiteId, string> = {
    flow: 'a[href*="/project/"],flow-project-card,[data-testid*="project-card"],[data-testid*="project"],[class*="project-card" i],[class*="project_card" i]',
    doubao: 'a[href*="/chat/"],[data-testid*="chat_list_item" i],[data-testid*="chat-item" i],[data-testid*="conversation_item" i],[class*="conversation-item" i],[class*="chat-item" i],[class*="chat_list_item" i],[class*="session-item" i],[class*="history-item" i]',
    deepseek: DEEPSEEK_HISTORY_ROWS,
    chatgpt: 'a[href*="/c/"],[data-testid^="history-item"] a',
    gemini: 'a[href*="/app/"],.conversation,[data-test-id="conversation"]',
    grok: 'a[href*="/c/"],a[href*="/chat/"],#app-sidebar button[aria-label$="的操作"],#app-sidebar button[aria-label$=" actions"]',
    yuanbao: '.yb-recent-conv-list__item,[data-conversation-id],a[href*="/chat/"],[class*="chat-list-item" i],[class*="history-item" i],[class*="session-item" i]',
};

/** 运行在已登录站点中的每日会话查找、新建、复用与重命名脚本。 */
export function buildDailySessionRuntime(siteId: WebSiteId): string {
    const strictSite = siteId === "flow" || siteId === "gemini";
    const coveredClickFallback = strictSite ? "" : "add.click?.();";
    const openRowClickFallback = strictSite
        ? ""
        : 'if (!settled() && typeof target.click === "function") target.click();';
    const grokClickFallback =
        siteId === "grok"
            ? `if (dailyPath(location.href) && typeof add.click === 'function') {
        await sleep(300);
        if (dailyPath(location.href)) add.click();
      }`
            : "";

    return String.raw`
  const dailyFlow = cfg.siteId === 'flow';
  const dailyKey = 'blinkflow.daily.v1.' + cfg.dailyAccount + '.' + cfg.siteId;
  const dailyTurnKey = 'blinkflow.daily.turns.v1.' + cfg.dailyAccount + '.' + cfg.siteId + '.' + cfg.dailyName;
  const DAILY_TURN_LIMIT = 20;
  ${dailySessionQuota}
  const dailyRootSelector = 'nav,aside,[role="navigation"],[data-testid*="sidebar" i],[data-testid*="chat_list" i],[class*="sidebar" i],[class*="side-bar" i],[class*="sider" i],side-navigation,side-nav,.yb-nav,[class*="recent-conv-list" i],.chat-history-list,[class*="history-list" i],[class*="conversation-list" i],[class*="chat-list" i]';
  const dailyRowsSelector = ${JSON.stringify(rowSelectors[siteId])};
  const dailyButtons = 'button,[role="button"],[role^="menuitem"],a,[aria-label],[tabindex="0"]';
  const dailyIsOptionsBtn = el => Boolean(el && el.matches?.('button[aria-label$="的操作"],button[aria-label$=" actions"]'));
  const dailyNewPattern = dailyFlow ? /^(?:add(?:_2)?\s*|新建\s*)?(?:新建项目|新项目|创建项目|new project|create project|start a project)$/i
    : /^(?:新建对话|新的对话|新对话|新建聊天|新聊天|开启新对话|创建新对话|发起新对话|new chat|start new chat|new conversation)(?:\s*(?:ctrl|cmd|alt|shift|⌘|⌥|⇧).*)?$/i;
  const dailyAll = (root, selector) => root ? [...root.querySelectorAll(selector)].filter(visible) : [];
  const dailyCompact = value => String(value || '').replace(/\s+/g, '').toLowerCase();
  const dailyText = el => ((el && el.textContent) || '').replace(/\s+/g, ' ').trim();
  const dailyLabels = (el) => [el?.getAttribute('aria-label'), el?.getAttribute('title'), el?.getAttribute('data-tooltip'), el?.textContent].filter(Boolean).map(s => s.trim());
  const dailyControl = (root, pattern) => dailyAll(root, dailyButtons).find(el => dailyLabels(el).some(s => pattern.test(s)));
  const dailyWait = async (get, attempts = 32) => {
    for (let i = 0; i < attempts; i++) { const value = get(); if (value) return value; await sleep(250); }
    return null;
  };
  const dailyPath = (url) => {
    try {
      const u = new URL(url, location.href);
      if (u.origin !== location.origin) return '';
      const path = u.pathname.replace(/\/$/, '');
      const patterns = { flow: /\/project\/[^/]+$/, doubao: /\/chat\/(?!create$|new$|workbench$|cron-jobs$|drive$)[^/]+$/, deepseek: /\/chat\/s\/[^/]+$/,
        grok: /\/(?:c|chat)\/[^/]+$/, gemini: /\/app\/[^/]+$/, chatgpt: /\/c\/[^/]+$/, yuanbao: /\/chat\/[^/]+\/[^/]+$/ };
      return patterns[cfg.siteId].test(path) ? path : '';
    } catch { return ''; }
  };
  const dailySameSessionPath = (actual, expected) => {
    if (!actual || !expected) return false;
    return actual === expected || actual.startsWith(expected + '/') || expected.startsWith(actual + '/');
  };
  const dailyRowUrl = el => el?.getAttribute('href')
    || el?.closest('a[href]')?.getAttribute('href')
    || el?.querySelector('a[href]')?.getAttribute('href')
    || (dailyIsOptionsBtn(el) ? el.closest('li,[role="listitem"],[class*="item" i]')?.querySelector('a[href]')?.getAttribute('href') : '');
  const dailyRowPath = el => { const url = dailyRowUrl(el); return url ? dailyPath(url) : ''; };
  const dailyRoot = () => {
    if (dailyFlow) return document.querySelector('main,[role="main"]') || document.body;
    const regions = dailyAll(document, dailyRootSelector);
    const explicit = regions.find(el => el.querySelector(dailyRowsSelector))
      || regions.find(el => dailyControl(el, dailyNewPattern));
    if (explicit) return explicit;
    const newChat = dailyControl(document, dailyNewPattern);
    for (let el = newChat?.parentElement; el && !el.matches('body,main,[role="main"]'); el = el.parentElement) {
      if (el.querySelector('textarea,[contenteditable="true"]')) break;
      if (el.querySelector(dailyRowsSelector)) return el;
    }
    return regions[0] || newChat?.parentElement;
  };
  const dailyRows = () => {
    const root = dailyRoot();
    const direct = dailyAll(root, dailyRowsSelector).filter(el => dailyRowPath(el) || !el.matches('a'));
    if (direct.length || cfg.siteId !== 'deepseek' || !root) return direct;
    const groupHeadingRe = /^(?:今天|昨天|7\s*天内|30\s*天内|Today|Yesterday|Previous\s*(?:7|30)\s*Days?|\d{4}[-/年]\d{1,2})$/i;
    return dailyAll(root, 'div,li,a,[role="listitem"],[tabindex]').filter(el => {
      if (el.closest('form,textarea,[contenteditable="true"]') || el.querySelector('img,[class*="avatar" i]')) return false;
      const r = el.getBoundingClientRect();
      if (r.height < 24 || r.height > 56 || r.width < 100 || r.width > 360 || r.top < 80 || r.bottom > (window.innerHeight || 9999) - 70) return false;
      const t = dailyText(el);
      if (!t || t.length > 80 || groupHeadingRe.test(t) || dailyNewPattern.test(t) || dailyActionsPattern.test(t)) return false;
      return !el.querySelector('a,li,[role="listitem"]');
    });
  };
  const dailyLabelTitle = label => String(label || '').replace(/\s*(?:的操作|操作|actions?|options?)$/i, '').trim();
  const dailyRowTitle = row => dailyLabels(row).map(dailyLabelTitle).find(Boolean) || '';
  const dailyNamed = row => Boolean(row) && [row, ...dailyAll(row, 'a,span,div,p,h2,h3,[title],[aria-label]')]
    .some(el => dailyLabels(el).some(label => dailyCompact(dailyLabelTitle(label)) === dailyCompact(dailyName)));
  const dailyActive = row => Boolean(row && (
    row.matches('[aria-current="page"],[aria-selected="true"],[data-active="true"],[data-is-active="true"],[data-selected="true"],.selected,.active,.is-active,.mdc-list-item--activated,.conversation-selected')
    || ((/(?:^|[\s_-])(?:active|selected|current)(?:$|[\s_-]|__|[A-Z0-9])/.test(String(row.className || ''))
        || /(?:is|item|row|chat|conv|session)(?:Active|Selected|Current)/.test(String(row.className || '')))
      && !/(?:inactive|unselected|disabled)/i.test(String(row.className || '')))
    || row.querySelector('[aria-current="page"],[aria-selected="true"],[data-active="true"],[data-is-active="true"],[data-selected="true"],.is-active,.mdc-list-item--activated')
  ));
  const dailyPageTitle = () => String(document.title || '').replace(/\s*[-–|]\s*[^-–|]+$/, '').trim()
    || dailyAll(document, 'main h1,main [role="heading"],[data-testid*="conversation-title"]').map(dailyText).find(Boolean)
    || '';
  const dailyTitleMatches = value => {
    const title = dailyPageTitle();
    return Boolean(title && dailyCompact(value) === dailyCompact(title));
  };
  const dailyPageHeaderActionsRe = /^(?:conversation actions|chat actions|conversation options|more(?: (?:options|actions))?|对话操作|会话操作|聊天操作|更多(?:操作|选项)?)$/i;
  const dailyIsLocalPath = p => /^\/(?:chat\/local_|c\/local-)/i.test(String(p || ''));
  const dailySessionKey = p => {
    const clean = String(p || '').replace(/\/$/, '');
    return clean && !dailyIsLocalPath(clean) ? clean : '';
  };
  const dailyRowHasExplicitId = row => Boolean(
    row && (
      dailyRowPath(row)
      || (dailyIsOptionsBtn(row) && dailyRowPath(dailyResolveContainer(row)))
      || row.getAttribute('data-conversation-id')
      || row.getAttribute('dt-cid')
      || dailyResolveContainer(row)?.getAttribute?.('data-conversation-id')
    )
  );
  const dailyRowMatchesPath = (row, targetPath) => {
    const key = dailySessionKey(targetPath);
    if (!row || !key) return false;
    const rPath = dailyRowPath(row) || (dailyIsOptionsBtn(row) ? dailyRowPath(dailyResolveContainer(row)) : '');
    if (rPath) return dailySameSessionPath(rPath, key);
    const curId = key.split('/').filter(Boolean).pop() || '';
    const box = dailyResolveContainer(row);
    const cid = row.getAttribute('data-conversation-id') || row.getAttribute('dt-cid') || box?.getAttribute?.('data-conversation-id') || box?.getAttribute?.('dt-cid') || '';
    return Boolean(curId && (cid === curId || cid === 'c_' + curId));
  };
  const dailyCurrentRow = () => {
    const curPath = dailyPath(location.href);
    const rows = dailyRows();
    if (curPath && !dailyIsLocalPath(curPath)) {
      return rows.find(row => dailyRowMatchesPath(row, curPath))
        || rows.find(row => !dailyRowHasExplicitId(row) && dailyActive(row))
        || null;
    }
    return rows.find(dailyActive) || null;
  };
  const dailyPageNamed = () => dailyTitleMatches(dailyName)
    || dailyAll(document, 'main h1,main [role="heading"],[data-testid*="conversation-title"],header h1,header [role="heading"]').some(el => dailyText(el) === dailyName)
    || (dailyFlow && (
      dailyAll(document, 'input.editable-text-input').some(el => String(el.value || '').trim() === dailyName)
      || dailyAll(document, 'a,span,div,button,h1,h2').some(el =>
        !el.closest('[role="menu"],[role="dialog"],form') &&
        el.getBoundingClientRect().top <= 100 &&
        el.getBoundingClientRect().left <= 520 &&
        dailyText(el) === dailyName)
    ));
  const dailyReadStore = () => {
    try {
      const raw = localStorage.getItem(dailyKey);
      if (!raw) return { v: 2, byName: {}, sessions: {}, pending: null };
      const value = JSON.parse(raw);
      if (!value || typeof value !== 'object') return { v: 2, byName: {}, sessions: {}, pending: null };
      if (value.v === 2 || typeof value.sessions === 'object' || typeof value.byName === 'object') {
        const pending = value.pending && typeof value.pending === 'object' && value.pending.name === dailyName
          ? value.pending
          : null;
        return {
          v: 2,
          byName: value.byName && typeof value.byName === 'object' ? value.byName : {},
          sessions: value.sessions && typeof value.sessions === 'object' ? value.sessions : {},
          pending,
        };
      }
      if (value.name === dailyName) {
        const legacyPath = dailySessionKey(value.path);
        return {
          v: 2,
          byName: legacyPath ? { [dailyName]: legacyPath } : {},
          sessions: {},
          pending: { ...value, flowNav: false },
        };
      }
      return { v: 2, byName: {}, sessions: {}, pending: null };
    } catch {
      return { v: 2, byName: {}, sessions: {}, pending: null };
    }
  };
  const dailySaveStore = store => {
    const entries = Object.entries(store.sessions || {});
    const trimmedSessions = entries.length > 100 ? Object.fromEntries(entries.slice(-100)) : (store.sessions || {});
    const next = {
      v: 2,
      byName: store.byName || {},
      sessions: trimmedSessions,
      pending: store.pending || null,
    };
    if (!Object.keys(next.byName).length && !Object.keys(next.sessions).length && !next.pending) {
      localStorage.removeItem(dailyKey);
    } else {
      localStorage.setItem(dailyKey, JSON.stringify(next));
    }
  };
  const dailySetPending = pending => {
    const store = dailyReadStore();
    store.pending = pending ? { ...pending, name: dailyName } : null;
    dailySaveStore(store);
  };
  const dailyRecordActive = path => {
    const key = dailySessionKey(path);
    if (!key) return;
    const store = dailyReadStore();
    store.byName[dailyName] = key;
    dailySaveStore(store);
  };
  const dailyMarkSession = (path, state, setActive = true) => {
    const key = dailySessionKey(path);
    const store = dailyReadStore();
    if (key) {
      store.sessions[key] = state;
      if (setActive) store.byName[dailyName] = key;
    }
    store.pending = null;
    dailySaveStore(store);
  };
  const dailyExact = () => {
    const hits = dailyRows().filter(dailyNamed);
    if (!hits.length) return null;
    const saved = dailySessionKey(dailyReadStore().byName[dailyName]);
    return (saved && hits.find(r => dailyRowMatchesPath(r, saved)))
      || hits.find(r => !dailyIsOptionsBtn(r) && dailyRowPath(r))
      || hits.find(r => !dailyIsOptionsBtn(r))
      || hits[0]
      || null;
  };
  const dailyReadHistory = async () => {
    const expand = dailyControl(document, /^(?:open (?:side ?bar|menu)|expand (?:side ?bar|menu)|show (?:side ?bar|menu)|(?:展开|打开|显示)(?:侧)?边栏|(?:展开|打开)菜单)$/i);
    if (!dailyRows().length && expand) await tClick(expand);
    const blankFallback = () => Boolean(dailyControl(document, dailyNewPattern))
      || (Boolean(pickEditor()) && !dailyPath(location.href) && dailyAll(document, dailyMessages).length === 0);
    const ready = () => {
      const root = dailyRoot();
      return root && (dailyRows().length || dailyControl(root, dailyNewPattern) || dailyControl(document, dailyNewPattern)) &&
        !dailyAll(root, '[aria-busy="true"],[role="progressbar"],[class*="skeleton" i]').length && root;
    };
    const root = await dailyWait(ready);
    if (!root) {
      if (blankFallback()) return { named: null, paths: new Set(), repairRow: null };
      throw new Error('未能读取网页历史列表，请在项目浏览器展开侧栏或打开项目列表');
    }
    if (!dailyRows().length) await dailyWait(() => dailyRows().length > 0, 16);
    const paths = new Set();
    const store = dailyReadStore();
    const pendingPath = store.byName[dailyName] || store.pending?.path || '';
    let repairRow = null;
    const start = dailyRows()[0] || root;
    let scroll = start;
    const metrics = (el) => {
      if (!el) return null;
      const height = Number(el.scrollHeight), client = Number(el.clientHeight), top = Number(el.scrollTop);
      return [height, client, top].every(Number.isFinite) ? { height, client, top } : null;
    };
    while (scroll) {
      const box = metrics(scroll);
      if (box && box.height > box.client + 2 && box.client > 0) break;
      scroll = scroll.parentElement;
    }
    if (scroll) scroll.scrollTop = 0;
    for (let page = 0; page < 80; page++) {
      await sleep(page === 0 ? 650 : 220);
      const named = dailyExact();
      if (named) return { named, paths };
      for (const row of dailyRows()) {
        const path = dailyRowPath(row);
        if (path) paths.add(path);
        if (path && pendingPath && dailySameSessionPath(path, pendingPath)) repairRow = row;
      }
      const box = metrics(scroll);
      if (!scroll || !box || box.height <= box.top + box.client + 2) {
        if (scroll) scroll.scrollTop = 0;
        return { named: null, paths, repairRow };
      }
      scroll.scrollTop = box.top + Math.max(1, Math.floor(box.client * 0.85));
    }
    if (blankFallback()) return { named: null, paths, repairRow };
    throw new Error('网页历史列表尚未检索完毕，请在项目浏览器中找到当天会话后再试');
  };
  const dailyResolveContainer = row => {
    const explicit = row?.closest('li,[role="listitem"],[data-testid*="conversation"],[data-testid*="history"],[data-testid*="chat_list_item" i],[data-testid*="chat-item" i],[data-testid*="history-item" i],flow-project-card,gem-nav-list-item,.yb-recent-conv-list__item,[data-conversation-id],.sidebar-item,[class*="sidebar-item" i],[class*="conversation-item" i],[class*="conversationItem" i],[class*="chat-list-item" i],[class*="chat-item" i],[class*="chatItem" i],[class*="chat_list_item" i],[class*="session-item" i],[class*="sessionItem" i],[class*="history-item" i],[class*="historyItem" i]');
    if (explicit) return explicit;
    let cur = row;
    for (let i = 0; i < 6 && cur?.parentElement && !cur.parentElement.matches('nav,aside,main,body,[role="navigation"]'); i++) {
      const parent = cur.parentElement;
      const hits = [...parent.querySelectorAll(dailyRowsSelector)].filter(el => !el.contains(row) && !row.contains(el));
      if (hits.filter(el => !dailyIsOptionsBtn(el)).length > 1 || hits.filter(dailyIsOptionsBtn).length > 1) break;
      cur = parent;
      if (dailyIsOptionsBtn(row)) {
        if (dailyRowUrl(parent) || dailyAll(parent, 'a,[role="link"],button,[role="button"],span,div,p').some(el => !el.contains(row) && !row.contains(el) && !dailyIsOptionsBtn(el) && dailyText(el))) return parent;
      } else if (dailyControl(parent, dailyActionsPattern) || parent.querySelector('button,[role="button"]')) return parent;
    }
    return cur || row;
  };
  ${DAILY_RENAME_RUNTIME}
  const dailyMessages = '[data-message-author-role="user"],[data-testid="send_message"],user-query,.user-query,.ds-message,.message-bubble,.agent-chat__bubble--human,[data-role="user"],[id^="response-"]';
  const dailyHash = async text => {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text).replace(/\r\n?/g, '\n').trim()));
    return [...new Uint8Array(bytes)].map(n => n.toString(16).padStart(2,'0')).join('');
  };
  const dailyPromptMatches = async (text, pending) => {
    const normalized = String(text || '').replace(/\s+/g, ' ').trim();
    return normalized === String(pending.promptText || '').replace(/\s+/g, ' ').trim()
      || await dailyHash(text) === pending.promptHash;
  };
  const dailyOpen = url => ({ status: 'daily-navigation', action: 'open', url: new URL(url, location.href).href });
  const dailyOpenRow = async row => {
    const box = dailyResolveContainer(row);
    const url = dailyRowUrl(row) || (box ? dailyRowUrl(box) : '');
    const previous = dailyPath(location.href);
    const parsedUrl = url ? dailyPath(url) : '';
    if (parsedUrl) {
      if (previous && dailySameSessionPath(previous, parsedUrl)) return null;
      return dailyOpen(url);
    }
    if (previous && (dailyActive(row) || dailyActive(box) || dailyPageNamed())) return null;
    const pickInBox = (sel) => dailyAll(box, sel).find(el => !el.contains(row) && !row.contains(el) && !dailyIsOptionsBtn(el) && (sel.startsWith('a') || dailyText(el)));
    const target = dailyIsOptionsBtn(row)
      ? (pickInBox('a,[role="link"]') || pickInBox('button,[role="button"]') || pickInBox('span,div,p'))
      : row;
    if (!target || dailyIsOptionsBtn(target)) throw new Error('网页尚未切换到当天的会话，已停止提交');
    const settled = () => Boolean(dailyPath(location.href) && (dailyPath(location.href) !== previous || dailyActive(row) || dailyActive(box) || dailyActive(target) || dailyPageNamed()));
    await tClick(target);
    if (!(await dailyWait(settled, 12))) {
      ${openRowClickFallback}
      if (!(await dailyWait(settled, 20))) throw new Error('网页尚未切换到当天的会话，已停止提交');
    }
    return null;
  };
  let dailyDraft = null;
  let dailyExpectedPath = '';
  let dailyStartupNotice = '';
  const armDailySession = () => {
    const current = dailyPath(location.href);
    const promotedLocal = Boolean(
      dailyExpectedPath &&
      current &&
      dailyIsLocalPath(dailyExpectedPath) &&
      !dailyIsLocalPath(current) &&
      (!dailyDraft || !dailyDraft.before.includes(current))
    );
    if ((!dailyExpectedPath && current && (!dailyDraft || !dailyDraft.before.includes(current))) || promotedLocal) {
      dailyExpectedPath = current;
      if (dailyDraft) dailyDraft.path = current;
    } else if (dailyExpectedPath && current && !dailySameSessionPath(current, dailyExpectedPath)) {
      throw new Error('网页会话在准备时已切换，已停止发送');
    }
    if (dailyDraft) {
      dailySetPending({
        before: dailyDraft.before || [],
        path: dailyDraft.path || '',
        promptText: dailyDraft.promptText || cfg.prompt,
        promptHash: dailyDraft.promptHash || '',
        flowNav: false,
      });
    }
  };
  const prepareDailySession = async () => {
    const current = dailyPath(location.href);
    const store = dailyReadStore();
    if (cfg.siteId === 'chatgpt' && cfg.kind === 'image' && cfg.dailyPage?.action === 'open' && new URL(cfg.dailyPage.url).pathname === '/images') {
      if (!/^\/images(?:\/|$)/.test(location.pathname)) throw new Error('ChatGPT 未打开图像页面，已停止发送');
      return null;
    }
    if (cfg.dailyPage?.action === 'reuse' && !cfg.forceNewWebSession) {
      const expected = dailyPath(cfg.dailyPage.url);
      if (current && expected && !dailyIsLocalPath(expected) && dailySameSessionPath(current, expected)) {
        if (!dailyTurnLimitReached(current)) {
          dailyExpectedPath = current;
          dailyRecordActive(current);
          return null;
        }
      }
      if (current && !dailyIsLocalPath(current) && !dailyTurnLimitReached(current) && (
        dailyFlow
        || store.sessions[current]
        || (store.byName[dailyName] && dailySameSessionPath(current, store.byName[dailyName]))
        || dailyPageNamed()
        || dailyNamed(dailyCurrentRow())
      )) {
        dailyExpectedPath = current;
        dailyRecordActive(current);
        return null;
      }
      return { status: 'daily-navigation', action: 'index', url: cfg.indexUrl || location.origin };
    }
    if (!cfg.forceNewWebSession && !cfg.dailyPage && !dailyFlow && current && !dailyIsLocalPath(current) && !dailyTurnLimitReached(current) && (store.sessions[current] || (store.byName[dailyName] && dailySameSessionPath(current, store.byName[dailyName])))) {
      dailyExpectedPath = current;
      dailyRecordActive(current);
      return null;
    }
    if (cfg.dailyPage?.action === 'recover-project') {
      const pending = store.pending;
      const settled = current || await dailyWait(() => dailyPath(location.href), 16);
      const validFlow = Boolean(
        dailyFlow &&
        settled &&
        pending?.flowNav &&
        (!pending.before || !pending.before.includes(settled)) &&
        !store.sessions[settled]
      );
      dailySetPending(null);
      if (!validFlow) {
        throw new Error('网页整页跳转后未确认刚创建的 Flow 项目，请检查项目列表');
      }
      dailyDraft = {
        before: pending.before || [],
        path: settled,
        newSession: true,
        allowRename: true,
        promptText: cfg.prompt,
        promptHash: await dailyHash(cfg.prompt),
      };
      dailyExpectedPath = settled;
      dailyRecordActive(settled);
      return null;
    }
    if (cfg.dailyPage?.action === 'open') {
      const expected = dailyPath(cfg.dailyPage.url);
      const settled = current || await dailyWait(() => dailyPath(location.href), 16);
      if (!settled || (expected && !dailySameSessionPath(settled, expected))) {
        if (expected && store.byName[dailyName] && dailySameSessionPath(store.byName[dailyName], expected)) {
          delete store.byName[dailyName];
          dailySaveStore(store);
        } else {
          dailySetPending(null);
        }
        return { status: 'daily-navigation', action: 'index', url: cfg.indexUrl || location.origin };
      }
      dailyExpectedPath = settled;
      const pending = store.pending;
      if (pending && !pending.path) {
        const row = await dailyWait(dailyCurrentRow, 16);
        if (row) {
          const messages = dailyAll(document, dailyMessages);
          if (messages.length > 0) {
            let verified = false;
            for (const el of messages) {
              if (await dailyPromptMatches(el.innerText || el.textContent, pending)) { verified = true; break; }
            }
            if (!verified) {
              dailySetPending(null);
              throw new Error('无法确认未命名会话的首条消息，已转为新建当天会话，请重试一次');
            }
          }
        }
      }
      if (!dailyIsLocalPath(settled)) {
        dailyMarkSession(settled, store.sessions[settled] || 'consumed', true);
      } else {
        dailySetPending(null);
      }
      return null;
    }
    if (dailyFlow && current) return { status: 'daily-navigation', action: 'index' };
    const { named, paths } = await dailyReadHistory();
    if (!cfg.forceNewWebSession) {
      if (named) {
        const namedPath = dailyRowPath(named) || (dailyIsOptionsBtn(named) ? dailyRowPath(dailyResolveContainer(named)) : '');
        if (namedPath && !dailyIsLocalPath(namedPath) && !dailyTurnLimitReached(namedPath)) {
          dailyMarkSession(namedPath, 'done', true);
          const transition = await dailyOpenRow(named);
          dailyExpectedPath = dailyPath(location.href);
          return transition;
        }
        if (!namedPath) {
          dailySetPending(null);
          const transition = await dailyOpenRow(named);
          dailyExpectedPath = dailyPath(location.href);
          return transition;
        }
      }
      const savedByName = dailySessionKey(store.byName[dailyName]);
      if (savedByName && !dailyTurnLimitReached(savedByName) && (!paths.size || paths.has(savedByName) || store.sessions[savedByName])) {
        dailySetPending(null);
        return dailyOpen(savedByName);
      }
      if (savedByName && paths.size > 0 && !paths.has(savedByName) && !store.sessions[savedByName]) {
        delete store.byName[dailyName];
        dailySaveStore(store);
      }
      const pending = store.pending;
      if (pending) {
        const savedPath = dailySessionKey(pending.path);
        const candidate = savedPath || (Array.isArray(pending.before) ? [...paths].filter(path => !pending.before.includes(path)) : []);
        const path = typeof candidate === 'string' ? candidate : (candidate.length === 1 ? candidate[0] : '');
        dailySetPending(null);
        if (path && (!paths.size || paths.has(path) || !savedPath)) {
          return dailyOpen(path);
        }
      }
    } else {
      dailySetPending(null);
    }
    const add = cfg.siteId === 'grok' ? dailyAll(document, '[data-testid="new-chat"]').find(Boolean) || dailyControl(document, dailyNewPattern) : dailyControl(document, dailyNewPattern);
    const beforeNew = dailyPath(location.href);
    const before = [...new Set([...paths, beforeNew].filter(Boolean))];
    const grokBlank = () => cfg.siteId === 'grok' && !dailyPath(location.href) && Boolean(pickEditor()) && !dailyAll(document, dailyMessages).length;
    if (dailyFlow) {
      if (!add) throw new Error('未找到 Flow 的新建项目按钮');
      dailySetPending({ before, creating: true, flowNav: true });
      await tClick(add);
      const path = await dailyWait(() => dailyPath(location.href), 60);
      if (!path || paths.has(path)) { dailySetPending(null); throw new Error('未能确认 Flow 刚创建的项目，请在网页检查新项目'); }
      dailySetPending(null);
      dailyDraft = { before, path, newSession: true, allowRename: true, promptText: cfg.prompt, promptHash: await dailyHash(cfg.prompt) };
      dailyExpectedPath = path;
      dailyRecordActive(path);
      return null;
    }
    if (!grokBlank() && (add || beforeNew || dailyCurrentRow() || !pickEditor())) {
      if (!add) throw new Error('未找到网页的新建对话入口');
      const r = add.getBoundingClientRect?.();
      const hit = r && typeof document.elementFromPoint === 'function'
        ? document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2))
        : null;
      const addCovered = Boolean(hit && !add.contains(hit) && !hit.contains(add));
      if (!addCovered) {
        await tClick(add);
      } else if (beforeNew || dailyCurrentRow() || !pickEditor() || dailyAll(document, dailyMessages).length) {
        ${coveredClickFallback}
      }
      ${grokClickFallback}
    }
    const createdPath = dailyPath(location.href);
    if (createdPath && !paths.has(createdPath) && createdPath !== beforeNew && !dailyAll(document, dailyMessages).length) {
      const canRenameCreated = !dailyIsLocalPath(createdPath) && !store.sessions[dailySessionKey(createdPath)];
      dailyDraft = { before, path: createdPath, newSession: true, allowRename: canRenameCreated, promptText: cfg.prompt, promptHash: await dailyHash(cfg.prompt) };
      dailyExpectedPath = createdPath;
      return null;
    }
    if (!(await dailyWait(() => grokBlank() || pickEditor() && !dailyPath(location.href) && !dailyCurrentRow() && !dailyAll(document, dailyMessages).length))) {
      throw new Error('网页未进入空白新对话，为避免在其他历史会话中发送已停止');
    }
    dailyDraft = { before, newSession: true, allowRename: true, promptText: cfg.prompt, promptHash: await dailyHash(cfg.prompt) };
    return null;
  };
  const recordDailySession = () => {
    if (!dailyDraft) return;
    const path = dailyPath(location.href);
    if (!path || dailyDraft.before.includes(path)) return;
    const replaceLocal = Boolean(dailyDraft.path && dailyIsLocalPath(dailyDraft.path) && !dailyIsLocalPath(path));
    if (dailyDraft.path && !replaceLocal) return;
    dailyDraft.path = path;
    if (replaceLocal) dailyExpectedPath = path;
    dailySetPending({
      before: dailyDraft.before || [],
      path,
      promptText: dailyDraft.promptText || cfg.prompt,
      promptHash: dailyDraft.promptHash || '',
      flowNav: false,
    });
  };
  const finishDailySession = async () => {
    if (!dailyDraft || !dailyDraft.newSession || !dailyDraft.allowRename) return;
    recordDailySession();
    if (!dailyCurrentRow() && !dailyFlow) {
      const expand = dailyControl(document, /^(?:open (?:side ?bar|menu)|expand (?:side ?bar|menu)|show (?:side ?bar|menu)|(?:展开|打开|显示)(?:侧)?边栏|(?:展开|打开)菜单)$/i);
      if (expand) await tClick(expand);
    }
    const resolveConfirmedSession = () => {
      recordDailySession();
      const cur = dailyPath(location.href);
      const curKey = dailySessionKey(cur);
      if (curKey && !dailyDraft.before.includes(curKey)) {
        const matchedRow = dailyRows().find(r => dailyRowMatchesPath(r, curKey))
          || (!dailyFlow ? dailyRows().find(r => !dailyRowHasExplicitId(r) && dailyActive(r)) : null)
          || (!dailyFlow ? dailyRows().find(r => !dailyRowHasExplicitId(r) && /^(?:新对话|新的对话|新聊天|new chat|untitled|默认|未命名)$/i.test(dailyRowTitle(r))) : null)
          || (cfg.siteId === 'deepseek' ? dailyRows().find(r => !dailyRowHasExplicitId(r) && !dailyNamed(r)) || null : null);
        const headerMoreReady = !dailyFlow && dailyAll(document, 'header button,header [role="button"],main button[aria-haspopup="menu"],main button[aria-label*="actions" i],main button[aria-label*="操作"],[data-testid*="conversation-options" i]')
          .some(el => !el.closest('nav,aside,form,[role="navigation"],[data-testid*="sidebar" i],[class*="sidebar" i]') && (dailyLabels(el).some(s => dailyPageHeaderActionsRe.test(s)) || el.getAttribute('aria-haspopup') === 'menu'));
        if (dailyFlow || matchedRow || headerMoreReady) {
          return { path: curKey, row: matchedRow || null };
        }
      }
      if (!dailyFlow && Array.isArray(dailyDraft.before)) {
        const freshRows = dailyRows().filter(r => {
          const rp = dailySessionKey(dailyRowPath(r) || (dailyIsOptionsBtn(r) ? dailyRowPath(dailyResolveContainer(r)) : ''));
          return rp && !dailyDraft.before.includes(rp);
        });
        if (freshRows.length === 1) {
          const rp = dailySessionKey(dailyRowPath(freshRows[0]) || (dailyIsOptionsBtn(freshRows[0]) ? dailyRowPath(dailyResolveContainer(freshRows[0])) : ''));
          if (rp && (!cur || dailyIsLocalPath(cur) || dailySameSessionPath(rp, cur))) {
            return { path: rp, row: freshRows[0] };
          }
        }
      }
      return null;
    };
    const resolved = await dailyWait(resolveConfirmedSession);
    dailyDraft.allowRename = false;
    if (!resolved) {
      const cur = dailyPath(location.href);
      const curKey = dailySessionKey(cur);
      if (curKey && !dailyDraft.before.includes(curKey)) {
        dailyMarkSession(curKey, dailyReadStore().sessions[curKey] || 'consumed', true);
      } else {
        dailySetPending(null);
      }
      if (cur && dailyIsLocalPath(cur)) {
        throw new Error('未确认正式会话 ID（仍停留在临时路径），已跳过自动重命名');
      }
      throw new Error('网页还未显示本轮会话');
    }
    const confirmedPath = resolved.path;
    const targetRow = resolved.row;
    dailyDraft.path = confirmedPath;
    dailyExpectedPath = confirmedPath;
    const store = dailyReadStore();
    if (store.sessions[confirmedPath]) {
      dailyRecordActive(confirmedPath);
      dailySetPending(null);
      return;
    }
    const alreadyNamed = targetRow ? dailyNamed(targetRow) : dailyPageNamed();
    if (alreadyNamed) {
      dailyMarkSession(confirmedPath, 'done', true);
      return;
    }
    // Consume naming eligibility before attempting rename so failed attempts never re-trigger on future turns.
    dailyMarkSession(confirmedPath, 'consumed', true);
    await dailyRename(targetRow);
    const verifiedTitle = await dailyWait(() => {
      const liveRow = dailyRows().find(r => dailyRowMatchesPath(r, confirmedPath)) || (targetRow?.isConnected ? targetRow : null);
      return (liveRow ? dailyNamed(liveRow) : false) || dailyPageNamed();
    });
    if (!verifiedTitle) {
      throw new Error('网页尚未确认会话的新名称');
    }
    dailyMarkSession(confirmedPath, 'done', true);
  };
  const completeDailyResult = async out => {
    if (out.status === 'ok') {
      recordDailyTurn();
      try { await finishDailySession(); }
      catch (err) { out.dailyNotice = String(err && err.message ? err.message : err); }
      const finalPath = dailySessionKey(dailyDraft?.path) || dailySessionKey(dailyPath(location.href));
      if (finalPath) {
        out.dailySessionUrl = new URL(finalPath, location.href).href;
        dailyRecordActive(finalPath);
      } else {
        const rawPath = dailyPath(location.href);
        if (rawPath) out.dailySessionUrl = location.href;
      }
      if (!out.dailyNotice && dailyStartupNotice) out.dailyNotice = dailyStartupNotice;
    }
    complete(out);
  };
`;
}
