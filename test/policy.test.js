const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/shared/policy.js');

const S = P.mergeSettings();

test('http and https pages on normal sites pass', () => {
  assert.equal(P.checkUrl('https://en.wikipedia.org/wiki/Cat', S).ok, true);
  assert.equal(P.checkUrl('http://example.com/', S).ok, true);
});

test('non web schemes are refused', () => {
  const urls = ['chrome://settings', 'brave://settings', 'chrome-extension://abc/popup.html', 'file:///etc/passwd', 'about:blank', 'javascript:alert(1)', 'data:text/html,hi', 'view-source:https://example.com', 'ftp://example.com', 'not a url', ''];
  urls.forEach((u) => assert.equal(P.checkUrl(u, S).ok, false, u));
});

test('banks, password managers, mail and the owner domain are blocked by default', () => {
  const urls = [
    'https://www.paypal.com/signin', 'https://secure.bankofamerica.com/', 'https://mybank.example.org/',
    'https://vault.bitwarden.com/', 'https://my.1password.com/', 'https://mail.google.com/mail/u/0/',
    'https://outlook.office.com/mail', 'https://mail.example.org/', 'https://example.net/', 'https://vault.example.net/',
    'https://photos.example.net/x', 'https://accounts.google.com/', 'https://chromewebstore.google.com/'
  ];
  urls.forEach((u) => assert.equal(P.checkUrl(u, S).ok, false, u));
});

test('lookalike hosts are not caught by suffix rules', () => {
  assert.equal(P.checkUrl('https://notexample.net/', S).ok, true);
  assert.equal(P.checkUrl('https://otherwise.com/', S).ok, true);
});

test('local and private addresses are blocked unless allowLocal', () => {
  const urls = ['http://localhost:8080/', 'http://127.0.0.1/', 'http://192.168.10.1/', 'http://10.0.0.5/', 'http://172.20.1.1/', 'http://169.254.1.1/', 'http://[::1]/', 'http://router/', 'http://printer.local/', 'http://0.0.0.0/'];
  urls.forEach((u) => assert.equal(P.checkUrl(u, S).ok, false, u));
  assert.equal(P.checkUrl('http://172.32.0.1/', S).ok, true);
  assert.equal(P.checkUrl('http://localhost:8080/', Object.assign({}, S, { allowLocal: true })).ok, true);
});

test('a non empty allow list restricts to those hosts, deny still wins', () => {
  const s = Object.assign({}, S, { allow: ['wikipedia.org', 'paypal.com'] });
  assert.equal(P.checkUrl('https://en.wikipedia.org/', s).ok, true);
  assert.equal(P.checkUrl('https://example.com/', s).ok, false);
  assert.equal(P.checkUrl('https://www.paypal.com/', s).ok, false);
});

test('hostMatches handles wildcards, exact and suffix', () => {
  assert.equal(P.hostMatches('example.com', 'example.com'), true);
  assert.equal(P.hostMatches('example.com', 'a.example.com'), true);
  assert.equal(P.hostMatches('example.com', 'example.com.evil.net'), false);
  assert.equal(P.hostMatches('*bank*', 'mybank.com'), true);
  assert.equal(P.hostMatches('mail.*', 'mail.foo.net'), true);
  assert.equal(P.hostMatches('mail.*', 'email.foo.net'), false);
  assert.equal(P.hostMatches('*', 'anything.io'), true);
  assert.equal(P.hostMatches('', 'a.io'), false);
});

test('only the safe key set is accepted, with aliases', () => {
  ['Enter', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].forEach((k) => assert.equal(P.canonicalKey(k), k));
  assert.equal(P.canonicalKey('enter'), 'Enter');
  assert.equal(P.canonicalKey('esc'), 'Escape');
  assert.equal(P.canonicalKey('down'), 'ArrowDown');
  ['Delete', 'Backspace', 'F5', 'Control', 'a', 'Ctrl+W', 'Meta', ''].forEach((k) => assert.equal(P.canonicalKey(k), null, k));
});

test('confirm regex catches money and destructive words', () => {
  const yes = ['Buy now', 'Purchase', 'Pay $5', 'Pay now', 'Proceed to checkout', 'Check out', 'Place your order', 'Confirm order', 'Confirm purchase', 'Delete account', 'Delete my account', 'Donate', 'Complete your purchase', 'Order now', 'Send money', 'Make a payment'];
  const no = ['Search', 'Next page', 'Payday loans history', 'Add to cart', 'Sign in', 'Buyer reviews', 'Compass', 'Download'];
  yes.forEach((t) => assert.equal(P.needsConfirm(t), true, t));
  no.forEach((t) => assert.equal(P.needsConfirm(t), false, t));
});

test('password and card fields are sensitive', () => {
  assert.equal(P.isSensitiveField({ type: 'password' }), true);
  assert.equal(P.isSensitiveField({ type: 'PASSWORD' }), true);
  assert.equal(P.isSensitiveField({ type: 'text', autocomplete: 'cc-number' }), true);
  assert.equal(P.isSensitiveField({ type: 'text', autocomplete: 'section-pay cc-exp' }), true);
  assert.equal(P.isSensitiveField({ type: 'text', autocomplete: 'one-time-code' }), true);
  assert.equal(P.isSensitiveField({ type: 'text', name: 'card_number' }), true);
  assert.equal(P.isSensitiveField({ type: 'text', id: 'cvv' }), true);
  assert.equal(P.isSensitiveField({ type: 'text', autocomplete: 'email', name: 'q' }), false);
  assert.equal(P.isSensitiveField({ type: 'search', name: 'query' }), false);
});

test('payment forms are recognised, plain login forms are not', () => {
  assert.equal(P.looksLikePayment([{ type: 'text', autocomplete: 'cc-number' }, { type: 'text', name: 'zip' }]), true);
  assert.equal(P.looksLikePayment([{ type: 'text', name: 'cardnumber' }]), true);
  assert.equal(P.looksLikePayment([{ type: 'text', name: 'user' }, { type: 'password', name: 'pw' }]), false);
  assert.equal(P.looksLikePayment([]), false);
});

test('rate limiter allows 4 per second then recovers', () => {
  let now = 0;
  const r = new P.RateLimiter(4, 1000, () => now);
  assert.deepEqual([1, 2, 3, 4, 5].map(() => r.tryTake()), [true, true, true, true, false]);
  now = 999;
  assert.equal(r.tryTake(), false);
  now = 1000;
  assert.equal(r.tryTake(), true);
});

test('socket url carries the token as a query param', () => {
  assert.equal(P.buildSocketUrl('ws://127.0.0.1:8000', ''), 'ws://127.0.0.1:8000/');
  assert.equal(P.buildSocketUrl('ws://h:1/x', 'abc def'), 'ws://h:1/x?token=abc+def');
  assert.throws(() => P.buildSocketUrl('http://h', ''));
  assert.throws(() => P.buildSocketUrl('nonsense', ''));
});

test('search url template', () => {
  assert.equal(P.buildSearchUrl('https://duckduckgo.com/?q=%s', 'cats & dogs'), 'https://duckduckgo.com/?q=cats%20%26%20dogs');
  assert.equal(P.buildSearchUrl('https://x.com/', 'a'), null);
  assert.equal(P.buildSearchUrl('javascript:%s', 'a'), null);
});

test('default settings stay sane', () => {
  assert.equal(P.DEFAULT_SETTINGS.serverUrl, 'ws://127.0.0.1:8000');
  assert.equal(P.DEFAULT_SETTINGS.paused, false);
  const merged = P.mergeSettings({ allow: 'oops' });
  assert.deepEqual(merged.allow, ['*']);
});
