import type { WebLoginProbeResult, WebSiteId } from "../types";
import { WEB_CAPTCHA_CHECK } from "./dom-utils";

const GOOGLE_ACCOUNT =
    'a[aria-label*="Google Account" i],button[aria-label*="Google Account" i],[aria-label*="Google 帐号"],[aria-label*="Google 账号"],a[href*="accounts.google.com/SignOutOptions"]';
const PROFILE_MENU =
    'button[aria-label*="account menu" i],button[aria-label*="profile menu" i],button[aria-label*="个人资料"],button[aria-label*="账号菜单"]';

export const DEEPSEEK_ACCOUNT_ROOTS = 'aside [data-testid="user-profile"],[data-testid="user-menu"],nav [class*="user-info"],[class*="sidebar" i] [class*="user-avatar" i],[class*="user-profile" i],[class*="userInfo" i]';

export const DEEPSEEK_PROFILE_ROWS = String.raw`(() => {
    const candidates = [...document.querySelectorAll('button,[role="button"],div')].filter(el => {
      if (el.closest('[hidden],[aria-hidden="true"],article,form,textarea,[contenteditable="true"],.ds-message,.ds-markdown,[role="dialog"]')) return false;
      const r = el.getBoundingClientRect(), st = window.getComputedStyle(el);
      if (r.width <= 0 || r.height <= 0 || r.width > 380 || r.height > 180 || r.left > 360 || st.visibility === 'hidden' || st.display === 'none') return false;
      const avatar = el.querySelector('img,[class*="avatar" i]');
      return Boolean(avatar && !el.querySelector('form,textarea,[contenteditable="true"],.ds-message') &&
        [...el.querySelectorAll('span,p,div')].some(field => field !== avatar && !avatar.contains(field) && !field.children.length && /^(?!开启新对话$|新对话$|新建对话$|登录$|注册$|new chat$|today$|今天$)[\p{L}\p{N}].{0,39}$/iu.test((field.textContent || '').trim())));
    });
    return candidates.filter(el => !candidates.some(other => other !== el && el.contains(other))).sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
  })()`;

const ACCOUNT_ROOTS: Record<WebSiteId, string> = {
    flow:
        GOOGLE_ACCOUNT +
        ',header [data-testid="user-menu-button"],header button:has(img[alt*="profile" i])',
    gemini: GOOGLE_ACCOUNT,
    doubao:
        'button:has([data-testid="chat_header_avatar_button"]),[data-testid="sidebar_user_info"],[data-testid="user_profile_button"]',
    deepseek: DEEPSEEK_ACCOUNT_ROOTS,
    grok:
        '[data-testid="user-menu-button"],[data-testid="profile-button"],[data-testid="SideNav_AccountSwitcher_Button"],nav button[aria-label*="profile" i]',
    chatgpt:
        '[data-testid="accounts-profile-button"],[data-testid="profile-button"],#sidebar [data-testid="user-menu"]',
    yuanbao: ".yb-common-nav__ft__avatar .nick-info-name",
};

export function webAccountIdentityExpression(siteId: WebSiteId): string {
    return `(() => {
    const candidates = [...document.querySelectorAll(${JSON.stringify(ACCOUNT_ROOTS[siteId] + "," + PROFILE_MENU)})];
    const result = { name: '', email: '', phone: '' };
    const email = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i;
    const phone = /^(?:\\+?\\d{1,3}[- ]?)?(?:1[3-9][\\d*]{9}|\\(?\\d{3}\\)?[- ]?\\d{3}[- ]?\\d{4})$/;
    const maskedPhone = /^[+]?[\\d*() -]{7,}$/;
    const labels = /^(?:open (?:profile|account) menu|(?:user |google )?(?:avatar|account|profile)(?: menu| picture| photo)?|头像|个人资料|账号|账户|帐号|个人中心|设置|免费|账号菜单|账号管理|打开个人资料菜单|未登录|登录|log in|sign in|free|plus|pro|business|team|升级|套餐)$/i;
    const inspect = (v) => {
      for (let line of String(v || '').split(/[\\n\\r]+/)) {
        line = line.trim().replace(/^(?:(?:Google\\s*)?(?:Account|账号|帐号|账户)|用户名|昵称|用户名称|Username|Profile|Email|邮箱|手机号|Phone)\\s*[:：]\\s*/i, '');
        const mail = line.match(email);
        if (mail) { result.email ||= mail[0]; line = line.replace(email, '').replace(/[()（）]/g, '').trim(); }
        if (phone.test(line) || (maskedPhone.test(line) && (line.match(/\\d/g)?.length ?? 0) >= 3)) result.phone ||= line;
        else if (line && line.length <= 40 && !labels.test(line) && !/^(?:打开|管理|切换|Sign (?:out|up)|Log out)/i.test(line)) result.name ||= line;
      }
    };
    for (const root of candidates) {
      if (root.closest('[hidden],[aria-hidden="true"],article,[data-message-author-role],[data-testid="conversation-list-v2-item"]')) continue;
      const values = '[data-testid*="name" i],[class*="nickname" i],[class*="user-name" i],[class*="username" i],.nick-info-name';
      if (root.matches(values)) inspect(root.textContent);
      for (const field of root.querySelectorAll(values)) inspect(field.textContent);
      for (const field of [root, ...root.querySelectorAll('span,p,div')]) {
        if (!field.children.length && !field.closest('[aria-hidden="true"]') && !field.matches('[class*="avatar" i]')) inspect(field.textContent);
      }
      inspect(root.getAttribute('aria-label')); inspect(root.getAttribute('title'));
      for (const img of root.querySelectorAll('img[alt]')) inspect(img.alt);
    }
    if (${siteId === "deepseek"} && !result.name && !result.email && !result.phone) {
      for (const row of ${DEEPSEEK_PROFILE_ROWS}) {
        for (const field of row.querySelectorAll('span,p,div')) {
          if (!field.children.length && !field.closest('[aria-hidden="true"]') && !/^(?:开启新对话|新对话|新建对话|new chat)$/i.test((field.textContent || '').trim())) {
            inspect(field.textContent);
          }
        }
        if (result.name || result.email || result.phone) break;
      }
    }
    return result;
  })()`;
}

export function parseWebAccountIdentity(identity: unknown): string | undefined {
    if (!identity || typeof identity !== "object") return undefined;
    const { name, email, phone } = identity as Record<string, unknown>;
    return [name, email, phone]
        .find((value): value is string => typeof value === "string" && Boolean(value.trim()))
        ?.trim();
}

export interface WebChannelProbeResult {
    loggedIn: boolean;
    status?: "logged-in" | "logged-out" | "needs-verify" | "unknown";
    identity?: string;
    reason?: string;
    discoveredModels?: string[];
    isMember?: boolean;
}

export function webChannelProbeScript(
    siteId: WebSiteId,
    siteProbeBody: string,
    siteUrl?: string,
): string {
    const expectedHost = siteUrl ? new URL(siteUrl).hostname.toLowerCase().replace(/^www\./, "") : "";
    return `(() => {
    const host = (location.hostname || '').toLowerCase();
    const path = (location.pathname || '/').toLowerCase();
    const discover = (pats) => {
      const text = (document.body ? document.body.innerText : '') || '';
      return pats.filter((p) => text.includes(p));
    };
    const visibleEl = (el) => { const r = el.getBoundingClientRect(); return !el.closest('[hidden],[aria-hidden="true"]') && r.width > 0 && r.height > 0; };
    const hasPw = [...document.querySelectorAll('input[type="password"]')].some(visibleEl);
    const hasEditor = [...document.querySelectorAll('textarea, [contenteditable="true"]')].some(visibleEl);
    const domain = ${JSON.stringify(expectedHost)};
    const flowAlias = ${siteId === "flow"} && (host === 'flow.google.com' || host.endsWith('.flow.google.com'));
    if (domain && !flowAlias && host !== domain && !host.endsWith('.' + domain)) {
      const auth = /^(?:accounts\\.google\\.com|auth\\.openai\\.com|sso\\.x\\.ai|open\\.weixin\\.qq\\.com|xui\\.ptlogin2\\.qq\\.com)$/.test(host);
      return JSON.stringify({ loggedIn: false, status: auth ? 'logged-out' : 'unknown', reason: auth ? '正在登录' : '当前页面不属于这个网页渠道' });
    }
    ${WEB_CAPTCHA_CHECK}
    if (hasVisibleCaptchaChallenge()) return JSON.stringify({ loggedIn: false, status: 'needs-verify', reason: '网页正在等待人机验证' });
    const probe = () => {
      ${siteProbeBody}
    };
    const result = probe();
    const identity = result.loggedIn ? ${webAccountIdentityExpression(siteId)} : null;
    const status = result.loggedIn ? 'logged-in' : result.status || (hasPw || /尚未登录|登录页|正在登录/.test(result.reason || '') ? 'logged-out' : 'unknown');
    return JSON.stringify({ ...result, identity, status });
  })()`;
}

export function parseWebChannelProbe(raw: string): WebChannelProbeResult {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const status = parsed.status;
    const identity = parseWebAccountIdentity(parsed.identity);
    const discoveredModels = Array.isArray(parsed.discoveredModels)
        ? parsed.discoveredModels.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        : undefined;
    const isMember = typeof parsed.isMember === "boolean" ? parsed.isMember : undefined;
    return {
        loggedIn: Boolean(parsed.loggedIn),
        ...(status === "logged-in" ||
        status === "logged-out" ||
        status === "unknown" ||
        status === "needs-verify"
            ? { status }
            : {}),
        ...(identity ? { identity } : {}),
        ...(typeof parsed.reason === "string" && parsed.reason.trim()
            ? { reason: parsed.reason.trim() }
            : {}),
        ...(discoveredModels?.length ? { discoveredModels } : {}),
        ...(isMember !== undefined ? { isMember } : {}),
    };
}

export function toWebLoginProbeResult(probe: WebChannelProbeResult): WebLoginProbeResult {
    return {
        status: probe.status || (probe.loggedIn ? "logged-in" : "logged-out"),
        ...(probe.identity ? { accountHint: probe.identity } : {}),
        ...(probe.reason ? { detail: probe.reason } : {}),
        ...(probe.isMember !== undefined ? { isMember: probe.isMember } : {}),
    };
}
