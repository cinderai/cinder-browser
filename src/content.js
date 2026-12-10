(function () {
  if (globalThis.__cinderBrowser) return;
  globalThis.__cinderBrowser = true;

  const P = globalThis.CinderPolicy;
  const T = globalThis.CinderPageText;

  const ids = new WeakMap();
  const byId = new Map();
  let nextId = 1;
  let badge = null;
  let badgeTimer = null;

  const SELECTOR = [
    'a[href]',
    'button',
    'input:not([type=hidden])',
    'select',
    'textarea',
    'summary',
    '[role=button]',
    '[role=link]',
    '[role=checkbox]',
    '[role=radio]',
    '[role=tab]',
    '[role=menuitem]',
    '[role=switch]',
    '[onclick]'
  ].join(',');

  class OpError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }

  function fail(message) {
    return new OpError('error', message);
  }

  function refuse(message) {
    return new OpError('refused', message);
  }

  function showBadge() {
    if (!badge) {
      const host = document.createElement('div');
      host.style.cssText = 'all:initial;position:fixed;right:12px;bottom:12px;z-index:2147483647;pointer-events:none;';
      const shadow = host.attachShadow({ mode: 'closed' });
      const box = document.createElement('div');
      box.textContent = 'Cinder is driving';
      box.style.cssText = 'font:600 12px system-ui,sans-serif;color:#fff;background:#6d28d9;padding:6px 10px;border-radius:999px;box-shadow:0 2px 8px rgba(0,0,0,.35);';
      shadow.appendChild(box);
      badge = host;
    }
    if (!badge.isConnected) (document.documentElement || document.body).appendChild(badge);
    if (badgeTimer) clearTimeout(badgeTimer);
    badgeTimer = setTimeout(function () {
      if (badge && badge.isConnected) badge.remove();
    }, 2000);
  }

  function isVisible(el) {
    if (el.closest('[hidden],[aria-hidden="true"],[inert]')) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none';
  }

  function inViewport(el) {
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  }

  function labelTextOf(el) {
    if (el.labels && el.labels.length) return el.labels[0].textContent;
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const n = document.getElementById(by.split(/\s+/)[0]);
      if (n) return n.textContent;
    }
    return '';
  }

  function infoOf(el) {
    const tag = el.tagName.toLowerCase();
    const info = {
      tag: tag,
      type: el.getAttribute('type') || '',
      role: el.getAttribute('role') || '',
      ariaLabel: el.getAttribute('aria-label') || '',
      labelText: labelTextOf(el),
      text: el.innerText || el.textContent || '',
      title: el.getAttribute('title') || '',
      placeholder: el.getAttribute('placeholder') || '',
      alt: el.getAttribute('alt') || (el.querySelector && el.querySelector('img[alt]') ? el.querySelector('img[alt]').getAttribute('alt') : ''),
      name: el.getAttribute('name') || '',
      id: el.id || '',
      autocomplete: el.getAttribute('autocomplete') || '',
      value: tag === 'input' || tag === 'textarea' ? el.value : '',
      checked: !!el.checked || el.getAttribute('aria-checked') === 'true',
      disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true'
    };
    if (tag === 'input' && ['button', 'submit', 'reset'].indexOf(info.type.toLowerCase()) === -1) info.text = '';
    if (tag === 'select') {
      info.options = Array.prototype.map.call(el.options, function (o) { return o.text; });
      info.selectedText = el.selectedOptions && el.selectedOptions[0] ? el.selectedOptions[0].text : '';
    }
    if (tag === 'a') info.href = el.getAttribute('href') || '';
    return info;
  }

  function idFor(el) {
    let id = ids.get(el);
    if (!id) {
      id = nextId++;
      ids.set(el, id);
    }
    byId.set(id, new WeakRef(el));
    return id;
  }

  function pruneIds() {
    byId.forEach(function (ref, id) {
      const el = ref.deref();
      if (!el || !el.isConnected) byId.delete(id);
    });
  }

  function getElement(id) {
    const ref = byId.get(id);
    const el = ref && ref.deref();
    if (!el || !el.isConnected) throw fail('element ' + id + ' is gone, take a new snapshot.');
    return el;
  }

  function describe(el) {
    return '"' + T.labelFor(infoOf(el)) + '"';
  }

  function formFields(form) {
    if (!form) return [];
    return Array.prototype.map.call(form.elements, function (f) {
      return { type: f.type || '', autocomplete: f.getAttribute('autocomplete') || '', name: f.name || '', id: f.id || '' };
    });
  }

  function blobFor(el) {
    const info = infoOf(el);
    return [T.labelFor(info), info.title, info.ariaLabel, info.value, info.text].join(' ');
  }

  function submitButtonOf(form) {
    return form && form.querySelector('button[type=submit],input[type=submit],button:not([type])');
  }

  function guardSubmit(form, label, allowConfirm) {
    if (form && P.looksLikePayment(formFields(form))) {
      throw refuse('this looks like a payment form. I do not fill in or send those, the owner has to do it.');
    }
    if (P.needsConfirm(label) && !allowConfirm) {
      throw refuse('needs the owner to confirm: ' + label.trim().slice(0, 60) + '. Nothing was done. Tell the owner to press "allow next" in the extension popup, then try again.');
    }
  }

  function later(fn) {
    setTimeout(function () {
      try {
        fn();
      } catch (e) {
        return;
      }
    }, 0);
  }

  function opSnapshot(args, ctx) {
    pruneIds();
    const found = Array.prototype.filter.call(document.querySelectorAll(SELECTOR), isVisible);
    const infos = found.map(function (el) {
      const info = infoOf(el);
      info.inViewport = inViewport(el);
      info.el = el;
      return info;
    });
    const shown = T.orderElements(infos, T.MAX_ELEMENTS).map(function (info) {
      return { id: idFor(info.el), info: info };
    });
    let excerpt = '';
    if (args.text) {
      excerpt = T.extractText(T.pickRoot(document.body), { isHidden: hiddenByStyle, limit: 2000 });
    }
    return { message: T.buildSnapshotText({ title: document.title, url: location.href, elements: shown, total: infos.length, excerpt: excerpt }) };
  }

  function hiddenByStyle(node) {
    const s = getComputedStyle(node);
    return s.display === 'none' || s.visibility === 'hidden';
  }

  function opRead(args) {
    const text = T.extractText(T.pickRoot(document.body), { isHidden: hiddenByStyle });
    return { message: T.buildReadText({ title: document.title, text: text, more: args.more }) };
  }

  function opClick(args, ctx) {
    const el = getElement(args.element_id);
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') throw fail('element ' + args.element_id + ' is disabled.');
    const label = blobFor(el);
    const isSubmit = el.matches('button[type=submit],input[type=submit],button:not([type])');
    guardSubmit(isSubmit ? el.form : null, label, ctx.allowConfirm);
    if (el.tagName === 'A') {
      const href = (el.getAttribute('href') || '').trim();
      if (/^(javascript|data|blob|file|mailto|tel|chrome|brave|about|view-source):/i.test(href)) {
        throw refuse('that link does not open a normal web page.');
      }
      const target = P.checkUrl(el.href, ctx.policy);
      if (!target.ok) throw refuse('that link goes somewhere I am not allowed to open (' + target.reason + ').');
    }
    showBadge();
    el.scrollIntoView({ block: 'center', inline: 'center' });
    later(function () { el.click(); });
    return { message: 'clicked ' + describe(el) + '.', navigates: true, usedConfirm: P.needsConfirm(label) };
  }

  const TEXT_TYPES = ['', 'text', 'search', 'email', 'url', 'tel', 'number'];

  function setNativeValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, value);
  }

  function opType(args, ctx) {
    const el = getElement(args.element_id);
    const tag = el.tagName;
    const editable = el.isContentEditable;
    if (tag === 'INPUT') {
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (TEXT_TYPES.indexOf(type) === -1 && type !== 'password') throw fail('element ' + args.element_id + ' is not a text field.');
    } else if (tag !== 'TEXTAREA' && !editable) {
      throw fail('element ' + args.element_id + ' is not a text field.');
    }
    if (P.isSensitiveField(infoOf(el))) throw refuse('I never type into password or card fields. The owner has to do that.');
    if (el.form && P.looksLikePayment(formFields(el.form))) throw refuse('this looks like a payment form. I do not fill in those, the owner has to do it.');
    if (el.disabled || el.readOnly) throw fail('element ' + args.element_id + ' cannot be edited.');
    let usedConfirm = false;
    if (args.submit) {
      const btn = submitButtonOf(el.form);
      const label = btn ? blobFor(btn) : '';
      guardSubmit(el.form, label, ctx.allowConfirm);
      usedConfirm = P.needsConfirm(label);
    }
    showBadge();
    el.scrollIntoView({ block: 'center' });
    el.focus();
    if (editable && tag !== 'INPUT' && tag !== 'TEXTAREA') {
      el.textContent = args.text;
    } else {
      setNativeValue(el, args.text);
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (args.submit) later(function () { submitFrom(el); });
    return { message: 'typed into ' + describe(el) + (args.submit ? ' and pressed Enter.' : '.'), navigates: !!args.submit, usedConfirm: usedConfirm };
  }

  function submitFrom(el) {
    if (el.form && el.form.requestSubmit) {
      el.form.requestSubmit();
      return;
    }
    ['keydown', 'keypress', 'keyup'].forEach(function (t) {
      el.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', bubbles: true }));
    });
  }

  function opSelect(args) {
    const el = getElement(args.element_id);
    if (el.tagName !== 'SELECT') throw fail('element ' + args.element_id + ' is not a dropdown.');
    const want = args.value.trim().toLowerCase();
    const opts = Array.prototype.slice.call(el.options);
    const found = opts.find(function (o) { return o.text.trim().toLowerCase() === want || o.value.toLowerCase() === want; })
      || opts.find(function (o) { return o.text.toLowerCase().indexOf(want) !== -1; });
    if (!found) {
      throw fail('no option like "' + args.value + '" there. Options: ' + opts.slice(0, 10).map(function (o) { return o.text.trim(); }).join(' | ') + '.');
    }
    if (found.disabled) throw fail('that option is disabled.');
    showBadge();
    el.value = found.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { message: 'selected "' + found.text.trim() + '" in ' + describe(el) + '.' };
  }

  function opKey(args, ctx) {
    const key = P.canonicalKey(args.key);
    if (!key) throw fail('that key is not allowed.');
    const target = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body;
    showBadge();
    if (key === 'PageDown' || key === 'PageUp') {
      scrollBy({ top: (key === 'PageDown' ? 1 : -1) * Math.round(innerHeight * 0.8), behavior: 'instant' });
      return { message: 'pressed ' + key + '.' };
    }
    if (key === 'Enter') {
      const form = target.form;
      const btn = target.matches && target.matches('button,input[type=submit],input[type=button],a[href],summary') ? target : submitButtonOf(form);
      const label = btn ? blobFor(btn) : '';
      guardSubmit(form, label, ctx.allowConfirm);
      later(function () {
        if (target.matches && target.matches('button,input[type=submit],input[type=button],a[href],summary')) target.click();
        else if (form) submitFrom(target);
        else target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      });
      return { message: 'pressed Enter.', navigates: true, usedConfirm: P.needsConfirm(label) };
    }
    if (key === 'Tab') {
      const list = Array.prototype.filter.call(document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[tabindex]'), function (e) {
        return !e.disabled && e.tabIndex >= 0 && isVisible(e);
      });
      const at = list.indexOf(target);
      const next = list[(at + 1) % list.length];
      if (next) next.focus();
      return { message: 'pressed Tab' + (next ? ', focus is on ' + describe(next) : '') + '.' };
    }
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      if (target.tagName === 'SELECT') {
        const i = target.selectedIndex + (key === 'ArrowDown' ? 1 : -1);
        if (i >= 0 && i < target.options.length) {
          target.selectedIndex = i;
          target.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } else {
        target.dispatchEvent(new KeyboardEvent('keydown', { key: key, code: key, bubbles: true }));
        target.dispatchEvent(new KeyboardEvent('keyup', { key: key, code: key, bubbles: true }));
      }
      return { message: 'pressed ' + key + '.' };
    }
    target.dispatchEvent(new KeyboardEvent('keydown', { key: key, code: key, bubbles: true }));
    target.dispatchEvent(new KeyboardEvent('keyup', { key: key, code: key, bubbles: true }));
    if (key === 'Escape' && target !== document.body && target.blur) target.blur();
    return { message: 'pressed ' + key + '.' };
  }

  function opScroll(args) {
    showBadge();
    const doc = document.scrollingElement || document.documentElement;
    const step = args.amount || Math.round(innerHeight * 0.8);
    if (args.direction === 'top') scrollTo({ top: 0, behavior: 'instant' });
    else if (args.direction === 'bottom') scrollTo({ top: doc.scrollHeight, behavior: 'instant' });
    else scrollBy({ top: args.direction === 'down' ? step : -step, behavior: 'instant' });
    const max = Math.max(1, doc.scrollHeight - innerHeight);
    const pct = Math.round((Math.min(max, doc.scrollTop) / max) * 100);
    return { message: 'scrolled ' + args.direction + ', now ' + pct + '% down the page.' };
  }

  const OPS = { snapshot: opSnapshot, read: opRead, click: opClick, type: opType, select: opSelect, key: opKey, scroll: opScroll };

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || msg.cinder !== true) return false;
    const op = OPS[msg.op];
    if (!op) {
      sendResponse({ status: 'error', message: 'unknown page operation.' });
      return false;
    }
    try {
      if (msg.op === 'snapshot' || msg.op === 'read') showBadge();
      const res = op(msg.args || {}, { policy: msg.policy, allowConfirm: !!msg.allowConfirm });
      sendResponse(Object.assign({ status: 'ok' }, res));
    } catch (e) {
      if (e instanceof OpError) sendResponse({ status: e.status, message: e.message });
      else sendResponse({ status: 'error', message: 'the page did not let me do that (' + (e && e.message ? e.message : 'unknown') + ').' });
    }
    return false;
  });
})();
