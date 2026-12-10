importScripts('shared/policy.js', 'shared/schemas.js', 'shared/protocol.js', 'shared/pagetext.js');

const { checkUrl, mergeSettings, policyOf, buildSocketUrl, buildSearchUrl, RateLimiter } = CinderPolicy;
const { wireActions } = CinderSchemas;
const { Bridge, Refusal, Fail, createDispatcher } = CinderProtocol;

const CONTENT_FILES = ['src/shared/policy.js', 'src/shared/pagetext.js', 'src/content.js'];
const ALLOW_NEXT_MS = 60000;
const NAV_WAIT_MS = 8000;

let settings = mergeSettings();
let busy = 0;
let lastNote = '';
let lastNoteAt = 0;
let bridge = null;

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

async function loadSettings() {
  const got = await chrome.storage.local.get('settings');
  settings = mergeSettings(got.settings);
  return settings;
}

async function allowNextActive() {
  const got = await chrome.storage.session.get('allowUntil');
  return Date.now() < (got.allowUntil || 0);
}

async function setAllowNext(on) {
  await chrome.storage.session.set({ allowUntil: on ? Date.now() + ALLOW_NEXT_MS : 0 });
}

function short(s, n) {
  return CinderPageText.cleanText(s, n);
}

function describeTab(tab) {
  return '"' + short(tab.title, 80) + '" (' + short(tab.url, 200) + ')';
}

async function activeTab() {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tabs.length) throw new Fail('there is no active tab.');
  return tabs[0];
}

async function resolveTab(args) {
  let tab;
  if (args && args.tab_id !== undefined) {
    try {
      tab = await chrome.tabs.get(args.tab_id);
    } catch (e) {
      throw new Fail('tab ' + args.tab_id + ' does not exist. Use list_tabs.');
    }
  } else {
    tab = await activeTab();
  }
  const ok = checkUrl(tab.url || tab.pendingUrl, settings);
  if (!ok.ok) throw new Refusal('I am not allowed to use this tab (' + ok.reason + '). Nothing was done.');
  return tab;
}

function checkTarget(url) {
  const ok = checkUrl(url, settings);
  if (!ok.ok) throw new Refusal('I am not allowed to open that (' + ok.reason + '). Nothing was done.');
  return ok.url;
}

async function settle(tabId) {
  await sleep(350);
  const deadline = Date.now() + NAV_WAIT_MS;
  let tab = await chrome.tabs.get(tabId);
  while (tab.status === 'loading' && Date.now() < deadline) {
    await sleep(200);
    tab = await chrome.tabs.get(tabId);
  }
  return tab;
}

function afterNote(before, after) {
  const blocked = !checkUrl(after.url, settings).ok;
  if (blocked) return ' The tab is now on a page I am not allowed to use, so I cannot read it.';
  if (before.url !== after.url || before.title !== after.title) return ' Now on: ' + describeTab(after) + '.';
  return '';
}

function noteContext(tab, silent) {
  const key = tab.id + ' ' + tab.url;
  const now = Date.now();
  if (key === lastNote && now - lastNoteAt < 3000) return;
  lastNote = key;
  lastNoteAt = now;
  const ok = checkUrl(tab.url, settings);
  const text = ok.ok
    ? 'Browser: tab ' + tab.id + ' is on ' + describeTab(tab) + '.'
    : 'Browser: the active tab is on a page I am not allowed to use.';
  bridge.sendContext(text, silent);
}

async function ensureInjected(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId: tabId }, files: CONTENT_FILES });
  } catch (e) {
    throw new Fail('I cannot use this page. The browser has not given the extension access to this site, so the owner needs to grant it in the extension options.');
  }
}

async function pageOp(args, op, opArgs) {
  const tab = await resolveTab(args);
  await ensureInjected(tab.id);
  const allow = await allowNextActive();
  let res;
  try {
    res = await chrome.tabs.sendMessage(tab.id, { cinder: true, op: op, args: opArgs || {}, policy: policyOf(settings), allowConfirm: allow });
  } catch (e) {
    const now = await chrome.tabs.get(tab.id).catch(function () { return null; });
    if (now && (now.url !== tab.url || now.status === 'loading')) {
      await settle(tab.id);
      return 'Done, and the page changed.';
    }
    throw new Fail('the page did not answer. Try a new page_snapshot.');
  }
  if (res.status === 'refused') {
    const confirmHint = /needs the owner to confirm/.test(res.message);
    if (confirmHint && bridge) bridge.sendContext('Browser: I need the owner to press "allow next" in the extension popup before I can do that. ' + short(res.message, 150), false);
    throw new Refusal(res.message);
  }
  if (res.status !== 'ok') throw new Fail(res.message);
  if (res.usedConfirm && allow) await setAllowNext(false);
  if (!res.navigates) return res.message;
  const after = await settle(tab.id);
  const note = afterNote(tab, after);
  if (note) noteContext(after, true);
  return res.message + note;
}

function open(tab, url) {
  if (tab) return chrome.tabs.update(tab.id, { url: url });
  return chrome.tabs.create({ url: url, active: true });
}

async function navTab(args) {
  if (args && args.tab_id !== undefined) return resolveTab(args);
  const tab = await activeTab();
  if (checkUrl(tab.url, settings).ok) return tab;
  return null;
}

async function navigate(tab, run, label) {
  const before = tab || { url: '', title: '' };
  if (!tab) {
    const created = await run();
    tab = created;
  } else {
    await run();
  }
  const after = await settle(tab.id);
  const note = afterNote(before, after);
  if (note) noteContext(after, true);
  return label + (note || ' The page looks the same.');
}

const handlers = {
  page_snapshot: function (a) { return pageOp(a, 'snapshot', { text: !!a.text }); },
  read_page: function (a) { return pageOp(a, 'read', { more: a.more || 0 }); },
  click: function (a) { return pageOp(a, 'click', { element_id: a.element_id }); },
  type_text: function (a) { return pageOp(a, 'type', { element_id: a.element_id, text: a.text, submit: !!a.submit }); },
  select_option: function (a) { return pageOp(a, 'select', { element_id: a.element_id, value: a.value }); },
  press_key: function (a) { return pageOp(a, 'key', { key: a.key }); },
  scroll: function (a) { return pageOp(a, 'scroll', { direction: a.direction, amount: a.amount }); },

  go_to: async function (a) {
    const url = checkTarget(a.url);
    const tab = await navTab(a);
    return navigate(tab, function () { return open(tab, url); }, 'Opened ' + short(url, 200) + '.');
  },

  go_back: async function (a) {
    const tab = await resolveTab(a);
    return navigate(tab, function () {
      return chrome.tabs.goBack(tab.id).catch(function () { throw new Fail('there is no page to go back to.'); });
    }, 'Went back.');
  },

  go_forward: async function (a) {
    const tab = await resolveTab(a);
    return navigate(tab, function () {
      return chrome.tabs.goForward(tab.id).catch(function () { throw new Fail('there is no page to go forward to.'); });
    }, 'Went forward.');
  },

  reload: async function (a) {
    const tab = await resolveTab(a);
    return navigate(tab, function () { return chrome.tabs.reload(tab.id); }, 'Reloaded.');
  },

  search_web: async function (a) {
    const url = buildSearchUrl(settings.searchUrl, a.query);
    if (!url) throw new Fail('the search address in the extension options is not set up right.');
    checkTarget(url);
    const tab = await navTab({});
    return navigate(tab, function () { return open(tab, url); }, 'Searched for "' + short(a.query, 80) + '".');
  },

  list_tabs: async function () {
    const tabs = await chrome.tabs.query({});
    const lines = tabs.slice(0, 25).map(function (t) {
      const ok = checkUrl(t.url, settings).ok;
      return t.id + (t.active ? '*' : '') + ': ' + (ok ? describeTab(t) : '(blocked page, not shown)');
    });
    return 'Tabs (* is active):\n' + lines.join('\n');
  },

  switch_tab: async function (a) {
    let tab;
    try {
      tab = await chrome.tabs.get(a.tab_id);
    } catch (e) {
      throw new Fail('tab ' + a.tab_id + ' does not exist. Use list_tabs.');
    }
    const ok = checkUrl(tab.url, settings);
    if (!ok.ok) throw new Refusal('I am not allowed to use that tab (' + ok.reason + '). Nothing was done.');
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return 'Switched to tab ' + tab.id + ': ' + describeTab(tab) + '.';
  },

  open_tab: async function (a) {
    const url = checkTarget(a.url);
    const tab = await chrome.tabs.create({ url: url, active: true });
    const after = await settle(tab.id);
    return 'Opened tab ' + after.id + ': ' + describeTab(after) + '.';
  },

  close_tab: async function (a) {
    let tab;
    try {
      tab = await chrome.tabs.get(a.tab_id);
    } catch (e) {
      throw new Fail('tab ' + a.tab_id + ' does not exist. Use list_tabs.');
    }
    const ok = checkUrl(tab.url, settings);
    if (!ok.ok) throw new Refusal('I am not allowed to touch that tab (' + ok.reason + '). Nothing was done.');
    await chrome.tabs.remove(tab.id);
    return 'Closed tab ' + a.tab_id + '.';
  },

  wait: async function (a) {
    await sleep(Math.round(a.seconds * 1000));
    return 'Waited ' + a.seconds + ' seconds.';
  }
};

const dispatch = createDispatcher({ handlers: handlers, rateLimiter: new RateLimiter(4, 1000) });

async function onAction(name, data) {
  busy += 1;
  try {
    return await dispatch(name, data);
  } finally {
    busy -= 1;
  }
}

function currentUrl() {
  return buildSocketUrl(settings.serverUrl, settings.token);
}

function makeBridge() {
  bridge = new Bridge({
    game: 'Cinder Browser',
    paused: settings.paused,
    createSocket: function (url) { return new WebSocket(url); },
    getUrl: currentUrl,
    getActions: wireActions,
    onAction: onAction,
    onStatus: function (s) {
      chrome.action.setBadgeText({ text: s.paused ? 'II' : s.connected ? '' : '!' });
      chrome.action.setBadgeBackgroundColor({ color: s.paused ? '#b45309' : '#b91c1c' });
    }
  });
}

async function boot() {
  await loadSettings();
  if (!bridge) makeBridge();
  bridge.start();
}

async function statusForPopup() {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const tab = tabs[0];
  let site = { known: false };
  if (tab) {
    const ok = checkUrl(tab.url, settings);
    site = { known: true, allowed: ok.ok, reason: ok.reason || '', host: ok.host || '' };
  }
  const granted = await chrome.permissions.contains({ origins: ['https://*/*'] });
  return {
    connected: bridge.connected,
    paused: bridge.paused,
    serverUrl: settings.serverUrl,
    allowNext: await allowNextActive(),
    site: site,
    browserAccess: granted
  };
}

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || !msg.cinderPopup) return false;
  (async function () {
    if (!bridge) await boot();
    if (msg.type === 'setPaused') {
      settings = Object.assign({}, settings, { paused: !!msg.paused });
      await chrome.storage.local.set({ settings: settings });
      bridge.setPaused(settings.paused);
    } else if (msg.type === 'allowNext') {
      await setAllowNext(!!msg.on);
    } else if (msg.type === 'nudge') {
      const r = bridge.force({
        query: 'The owner wants you to look at the page that is open right now. Look at it and say what you see.',
        action_names: ['page_snapshot', 'read_page'],
        priority: 'low',
        ephemeral_context: true
      });
      sendResponse({ nudge: r });
      return;
    }
    sendResponse(await statusForPopup());
  })().catch(function (e) {
    sendResponse({ error: e && e.message ? e.message : 'failed' });
  });
  return true;
});

chrome.storage.onChanged.addListener(function (changes, area) {
  if (area !== 'local' || !changes.settings || !bridge) return;
  const prev = settings;
  settings = mergeSettings(changes.settings.newValue);
  if (prev.serverUrl !== settings.serverUrl || prev.token !== settings.token) bridge.reconnect();
  if (prev.paused !== settings.paused) bridge.setPaused(settings.paused);
});

chrome.tabs.onUpdated.addListener(function (tabId, change, tab) {
  if (!bridge || !bridge.connected || bridge.paused || busy > 0) return;
  if (change.status !== 'complete' || !tab.active) return;
  noteContext(tab, true);
});

chrome.alarms.create('cinder-keepalive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(function () {
  if (!bridge) {
    boot();
    return;
  }
  bridge.ensureConnected();
  bridge.ping();
});

chrome.runtime.onStartup.addListener(boot);
chrome.runtime.onInstalled.addListener(boot);
boot();
