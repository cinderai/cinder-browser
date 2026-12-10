const $ = function (id) { return document.getElementById(id); };
const P = globalThis.CinderPolicy;

function lines(text) {
  return text.split('\n').map(function (l) { return l.trim().toLowerCase(); }).filter(Boolean);
}

function fill(s) {
  $('serverUrl').value = s.serverUrl;
  $('token').value = s.token;
  $('searchUrl').value = s.searchUrl;
  $('allow').value = s.allow.join('\n');
  $('deny').value = s.deny.join('\n');
  $('allowLocal').checked = !!s.allowLocal;
}

function say(text) {
  $('msg').textContent = text;
}

async function load() {
  const got = await chrome.storage.local.get('settings');
  fill(P.mergeSettings(got.settings));
}

function originsFor(allow) {
  if (allow.indexOf('*') !== -1) return ['http://*/*', 'https://*/*'];
  const out = [];
  allow.forEach(function (p) {
    if (p.indexOf('*') !== -1) return;
    out.push('*://' + p + '/*', '*://*.' + p + '/*');
  });
  return out;
}

$('save').onclick = async function () {
  const got = await chrome.storage.local.get('settings');
  const next = Object.assign(P.mergeSettings(got.settings), {
    serverUrl: $('serverUrl').value.trim(),
    token: $('token').value,
    searchUrl: $('searchUrl').value.trim(),
    allow: lines($('allow').value),
    deny: lines($('deny').value),
    allowLocal: $('allowLocal').checked
  });
  try {
    P.buildSocketUrl(next.serverUrl, '');
  } catch (e) {
    say('the server address is not a ws:// or wss:// address.');
    return;
  }
  if (!P.buildSearchUrl(next.searchUrl, 'test')) {
    say('the search address needs %s in it and must be http or https.');
    return;
  }
  await chrome.storage.local.set({ settings: next });
  say('saved.');
};

$('grant').onclick = function () {
  const origins = originsFor(lines($('allow').value));
  if (!origins.length) {
    say('nothing to grant, the allowed list has only patterns with *.');
    return;
  }
  chrome.permissions.request({ origins: origins }).then(function (ok) {
    say(ok ? 'the browser has given access.' : 'the browser did not give access.');
  });
};

$('reset').onclick = function () {
  const d = P.DEFAULT_SETTINGS;
  $('allow').value = d.allow.join('\n');
  $('deny').value = d.deny.join('\n');
  say('lists reset here, press save to keep them.');
};

load();
