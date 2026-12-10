(function (root) {
  const DEFAULT_DENY = [
    '*bank*',
    '*banking*',
    '*creditcard*',
    'paypal.com',
    'venmo.com',
    'cash.app',
    'wise.com',
    'stripe.com',
    'chase.com',
    'wellsfargo.com',
    'americanexpress.com',
    'capitalone.com',
    'discover.com',
    'citi.com',
    'schwab.com',
    'fidelity.com',
    'vanguard.com',
    'robinhood.com',
    'coinbase.com',
    'binance.com',
    'kraken.com',
    'bitwarden.com',
    '1password.com',
    'lastpass.com',
    'dashlane.com',
    'keepersecurity.com',
    'mail.google.com',
    'outlook.live.com',
    'outlook.office.com',
    'outlook.office365.com',
    'mail.yahoo.com',
    'proton.me',
    'protonmail.com',
    'icloud.com',
    'mail.*',
    'webmail.*',
    'accounts.google.com',
    'myaccount.google.com',
    'login.microsoftonline.com',
    'chromewebstore.google.com',
    'example.net'
  ];

  const DEFAULT_SETTINGS = {
    serverUrl: 'ws://127.0.0.1:8000',
    token: '',
    paused: false,
    allow: ['*'],
    deny: DEFAULT_DENY.slice(),
    allowLocal: false,
    searchUrl: 'https://duckduckgo.com/?q=%s'
  };

  const SAFE_KEYS = ['Enter', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'];

  const KEY_ALIASES = {
    return: 'Enter',
    esc: 'Escape',
    up: 'ArrowUp',
    down: 'ArrowDown',
    pageup: 'PageUp',
    pagedown: 'PageDown'
  };

  const CONFIRM_RE = /\b(buy|buying|purchase|purchases|pay|paying|payment|checkout|check\s?out|place\s+(your\s+|my\s+)?order|confirm\s+(your\s+|my\s+)?(order|purchase|payment)|complete\s+(your\s+|my\s+)?(order|purchase)|order\s+now|delete\s+(my\s+|your\s+)?(account|profile)|close\s+(my\s+|your\s+)?account|deactivate\s+(my\s+|your\s+)?account|donate|send\s+money|transfer\s+funds|wire\s+transfer)\b/i;

  const CARD_NAME_RE = /(^|[^a-z])(cvv|cvc|cvv2|card[-_ ]?number|cardnumber|ccnum|cc[-_ ]?number|security[-_ ]?code|card[-_ ]?expiry|expiration[-_ ]?date)([^a-z]|$)/i;

  const SENSITIVE_AUTOCOMPLETE = ['one-time-code', 'new-password', 'current-password'];

  function normalizeHost(host) {
    return String(host || '').toLowerCase().replace(/\.$/, '');
  }

  function hostMatches(pattern, host) {
    const p = normalizeHost(pattern).trim();
    const h = normalizeHost(host);
    if (!p || !h) return false;
    if (p === '*') return true;
    if (p.indexOf('*') === -1) return h === p || h.endsWith('.' + p);
    const re = new RegExp('^' + p.split('*').map(function (part) {
      return part.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }).join('.*') + '$');
    return re.test(h);
  }

  function parseHttpUrl(str) {
    let u;
    try {
      u = new URL(String(str));
    } catch (e) {
      return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    return u;
  }

  function isLocalHost(host) {
    const h = normalizeHost(host).replace(/^\[|\]$/g, '');
    if (!h) return true;
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan')) return true;
    if (h.indexOf(':') !== -1) {
      return h === '::1' || h === '::' || /^f[cd]/.test(h) || /^fe80/.test(h) || /^::ffff:/.test(h);
    }
    if (h.indexOf('.') === -1) return true;
    const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (m) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
    }
    return false;
  }

  function checkUrl(url, settings) {
    const s = settings || DEFAULT_SETTINGS;
    const u = parseHttpUrl(url);
    if (!u) return { ok: false, reason: 'only normal http and https pages are allowed' };
    const host = normalizeHost(u.hostname);
    if (!s.allowLocal && isLocalHost(host)) {
      return { ok: false, reason: 'local and private addresses are blocked' };
    }
    const deny = s.deny || [];
    for (let i = 0; i < deny.length; i++) {
      if (hostMatches(deny[i], host)) return { ok: false, reason: 'that site is on the blocked list' };
    }
    const allow = s.allow || [];
    if (allow.length > 0 && !allow.some(function (p) { return hostMatches(p, host); })) {
      return { ok: false, reason: 'that site is not on the allowed list' };
    }
    return { ok: true, host: host, url: u.href };
  }

  function canonicalKey(key) {
    const k = String(key || '').trim();
    if (SAFE_KEYS.indexOf(k) !== -1) return k;
    const alias = KEY_ALIASES[k.toLowerCase()];
    if (alias) return alias;
    const found = SAFE_KEYS.find(function (s) { return s.toLowerCase() === k.toLowerCase(); });
    return found || null;
  }

  function needsConfirm(text) {
    return CONFIRM_RE.test(String(text || ''));
  }

  function isSensitiveField(f) {
    const type = String(f.type || '').toLowerCase();
    if (type === 'password') return true;
    const tokens = String(f.autocomplete || '').toLowerCase().split(/\s+/).filter(Boolean);
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].indexOf('cc-') === 0 || SENSITIVE_AUTOCOMPLETE.indexOf(tokens[i]) !== -1) return true;
    }
    return CARD_NAME_RE.test(String(f.name || '')) || CARD_NAME_RE.test(String(f.id || ''));
  }

  function looksLikePayment(fields) {
    const list = fields || [];
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      if (String(f.type || '').toLowerCase() === 'password') continue;
      if (isSensitiveField(f)) return true;
    }
    return false;
  }

  class RateLimiter {
    constructor(max, windowMs, now) {
      this.max = max;
      this.windowMs = windowMs;
      this.now = now || Date.now;
      this.stamps = [];
    }

    tryTake() {
      const t = this.now();
      this.stamps = this.stamps.filter(function (s) { return t - s < this.windowMs; }, this);
      if (this.stamps.length >= this.max) return false;
      this.stamps.push(t);
      return true;
    }
  }

  function policyOf(settings) {
    return { allow: settings.allow, deny: settings.deny, allowLocal: !!settings.allowLocal };
  }

  function mergeSettings(stored) {
    const out = Object.assign({}, DEFAULT_SETTINGS, stored || {});
    out.allow = Array.isArray(out.allow) ? out.allow : DEFAULT_SETTINGS.allow.slice();
    out.deny = Array.isArray(out.deny) ? out.deny : DEFAULT_SETTINGS.deny.slice();
    return out;
  }

  function buildSocketUrl(serverUrl, token) {
    const u = new URL(serverUrl);
    if (u.protocol !== 'ws:' && u.protocol !== 'wss:') throw new Error('server url must start with ws:// or wss://');
    if (token) u.searchParams.set('token', token);
    return u.href;
  }

  function buildSearchUrl(template, query) {
    const t = String(template || '');
    if (t.indexOf('%s') === -1) return null;
    const url = t.replace('%s', encodeURIComponent(String(query)));
    return parseHttpUrl(url) ? url : null;
  }

  const api = {
    DEFAULT_DENY: DEFAULT_DENY,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    SAFE_KEYS: SAFE_KEYS,
    hostMatches: hostMatches,
    parseHttpUrl: parseHttpUrl,
    isLocalHost: isLocalHost,
    checkUrl: checkUrl,
    canonicalKey: canonicalKey,
    needsConfirm: needsConfirm,
    isSensitiveField: isSensitiveField,
    looksLikePayment: looksLikePayment,
    RateLimiter: RateLimiter,
    policyOf: policyOf,
    mergeSettings: mergeSettings,
    buildSocketUrl: buildSocketUrl,
    buildSearchUrl: buildSearchUrl
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CinderPolicy = api;
})(globalThis);
