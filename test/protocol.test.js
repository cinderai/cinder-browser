const test = require('node:test');
const assert = require('node:assert/strict');
const { Bridge, Refusal, Fail, createDispatcher } = require('../src/shared/protocol.js');
const { wireActions } = require('../src/shared/schemas.js');
const { RateLimiter } = require('../src/shared/policy.js');

class FakeSocket {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
  }
  send(s) {
    this.sent.push(JSON.parse(s));
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen();
  }
  say(obj) {
    this.onmessage({ data: typeof obj === 'string' ? obj : JSON.stringify(obj) });
  }
  drop() {
    this.readyState = 3;
    this.onclose();
  }
}

function makeBridge(extra) {
  const timers = [];
  const sockets = [];
  const bridge = new Bridge(Object.assign({
    createSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    getUrl: () => 'ws://test/',
    getActions: wireActions,
    onAction: async (name, data) => ({ success: true, message: 'did ' + name + ' ' + (data || '') }),
    setTimeout: (fn, ms) => {
      const t = { fn, ms, live: true };
      timers.push(t);
      return t;
    },
    clearTimeout: (t) => {
      if (t) t.live = false;
    },
    random: () => 1
  }, extra));
  return { bridge, sockets, timers, last: () => sockets[sockets.length - 1] };
}

const tick = () => new Promise((r) => setImmediate(r));

test('startup is the first message, then actions are registered, all carrying the game name', () => {
  const { bridge, last } = makeBridge();
  bridge.start();
  last().open();
  const [a, b] = last().sent;
  assert.deepEqual(a, { command: 'startup', game: 'Cinder Browser' });
  assert.equal(b.command, 'actions/register');
  assert.equal(b.game, 'Cinder Browser');
  assert.equal(b.data.actions.length, 17);
  assert.ok(b.data.actions.every((x) => x.name && x.description));
  assert.equal(bridge.status.connected, true);
});

test('startup ack stores the session', () => {
  const { bridge, last } = makeBridge();
  bridge.start();
  last().open();
  last().say({ command: 'startup', data: { session: { sessionId: 's', characterId: 'cinder', displayName: 'Cinder' } } });
  assert.equal(bridge.status.session.characterId, 'cinder');
});

test('an action is run and answered with an action/result using the same id', async () => {
  const { bridge, last } = makeBridge();
  bridge.start();
  last().open();
  last().say({ command: 'action', data: { id: 'abc', name: 'click', data: '{"element_id":3}' } });
  await tick();
  const res = last().sent.at(-1);
  assert.equal(res.command, 'action/result');
  assert.deepEqual(res.data, { id: 'abc', success: true, message: 'did click {"element_id":3}' });
});

test('unknown actions and actions without an id are handled safely', async () => {
  const { bridge, last } = makeBridge();
  bridge.start();
  last().open();
  const before = last().sent.length;
  last().say({ command: 'action', data: { name: 'click' } });
  last().say({ command: 'action', data: { id: 'x1', name: 'format_disk' } });
  await tick();
  assert.equal(last().sent.length, before + 1);
  const res = last().sent.at(-1);
  assert.equal(res.data.id, 'x1');
  assert.equal(res.data.success, false);
  assert.match(res.data.message, /do not know/);
});

test('garbage and unknown commands are ignored', async () => {
  const { bridge, last } = makeBridge();
  bridge.start();
  last().open();
  const before = last().sent.length;
  last().say('not json');
  last().say('[1,2]');
  last().say({ nocommand: true });
  last().say({ command: 'speech_finished', data: { isFinal: true } });
  last().say({ command: 'something/new' });
  await tick();
  assert.equal(last().sent.length, before);
});

test('a throwing handler becomes a failed result', async () => {
  const { bridge, last } = makeBridge({ onAction: async () => { throw new Error('boom'); } });
  bridge.start();
  last().open();
  last().say({ command: 'action', data: { id: 'e', name: 'wait', data: '{"seconds":1}' } });
  await tick();
  assert.equal(last().sent.at(-1).data.success, false);
  assert.match(last().sent.at(-1).data.message, /boom/);
});

test('a hanging handler is cut off before the server gives up', async () => {
  const { bridge, last, timers } = makeBridge({ onAction: () => new Promise(() => {}) });
  bridge.start();
  last().open();
  last().say({ command: 'action', data: { id: 'h', name: 'wait', data: '{"seconds":1}' } });
  await tick();
  const t = timers.find((x) => x.ms === 18000);
  assert.ok(t);
  t.fn();
  await tick();
  assert.equal(last().sent.at(-1).data.success, false);
  assert.match(last().sent.at(-1).data.message, /too long/);
});

test('pausing unregisters every action and later actions are refused', async () => {
  const { bridge, last } = makeBridge();
  bridge.start();
  last().open();
  bridge.setPaused(true);
  const un = last().sent.at(-1);
  assert.equal(un.command, 'actions/unregister');
  assert.equal(un.data.action_names.length, 17);
  last().say({ command: 'action', data: { id: 'p', name: 'click', data: '{"element_id":1}' } });
  await tick();
  assert.equal(last().sent.at(-1).data.success, false);
  assert.match(last().sent.at(-1).data.message, /paused/);
  assert.equal(bridge.sendContext('hi', true), false);
  bridge.setPaused(false);
  assert.equal(last().sent.at(-1).command, 'actions/register');
});

test('connecting while paused sends startup but registers nothing', () => {
  const { bridge, last } = makeBridge({ paused: true });
  bridge.start();
  last().open();
  assert.deepEqual(last().sent.map((m) => m.command), ['startup']);
});

test('reconnect backs off, then re-sends startup and re-registers', () => {
  const { bridge, sockets, timers, last } = makeBridge();
  bridge.start();
  last().open();
  last().drop();
  assert.equal(bridge.status.connected, false);
  assert.equal(timers.at(-1).ms, 1000);
  timers.at(-1).fn();
  assert.equal(sockets.length, 2);
  last().drop();
  assert.equal(timers.at(-1).ms, 2000);
  timers.at(-1).fn();
  last().drop();
  assert.equal(timers.at(-1).ms, 4000);
  timers.at(-1).fn();
  last().open();
  assert.deepEqual(last().sent.map((m) => m.command), ['startup', 'actions/register']);
  assert.equal(bridge.status.attempt, 0);
});

test('backoff is capped at 30 seconds', () => {
  const { bridge, timers, last } = makeBridge();
  bridge.start();
  for (let i = 0; i < 12; i++) {
    last().drop();
    timers.at(-1).fn();
  }
  last().drop();
  assert.equal(timers.at(-1).ms, 30000);
});

test('stop closes the socket and does not retry', () => {
  const { bridge, timers, last } = makeBridge();
  bridge.start();
  last().open();
  bridge.stop();
  assert.equal(bridge.status.connected, false);
  assert.equal(timers.filter((t) => t.live).length, 0);
});

test('a socket that fails to construct schedules a retry', () => {
  let n = 0;
  const { bridge, timers } = makeBridge({ createSocket: () => { n++; throw new Error('bad url'); } });
  bridge.start();
  assert.equal(n, 1);
  assert.equal(timers.at(-1).ms, 1000);
});

test('context messages are silent by default and can be loud', () => {
  const { bridge, last } = makeBridge();
  bridge.start();
  last().open();
  bridge.sendContext('quiet note');
  bridge.sendContext('look at this', false);
  const [q, l] = last().sent.slice(-2);
  assert.deepEqual(q.data, { message: 'quiet note', silent: true });
  assert.deepEqual(l.data, { message: 'look at this', silent: false });
});

test('force sends actions/force once and waits for the result before allowing another', async () => {
  const { bridge, last } = makeBridge();
  bridge.start();
  last().open();
  assert.deepEqual(bridge.force({ query: 'q', action_names: ['nope'] }), { ok: false, reason: 'those actions are not registered' });
  const first = bridge.force({ query: 'Look.', action_names: ['page_snapshot'], priority: 'low', ephemeral_context: true });
  assert.equal(first.ok, true);
  const msg = last().sent.at(-1);
  assert.equal(msg.command, 'actions/force');
  assert.deepEqual(msg.data, { query: 'Look.', action_names: ['page_snapshot'], priority: 'low', ephemeral_context: true });
  assert.equal(bridge.force({ query: 'again', action_names: ['page_snapshot'] }).ok, false);
  last().say({ command: 'action', data: { id: 'f1', name: 'page_snapshot' } });
  await tick();
  assert.equal(bridge.force({ query: 'again', action_names: ['page_snapshot'] }).ok, true);
});

test('a failed result keeps the force alive for the server retry, a disconnect clears it', async () => {
  const { bridge, last, timers } = makeBridge({ onAction: async () => ({ success: false, message: 'no' }) });
  bridge.start();
  last().open();
  bridge.force({ query: 'q', action_names: ['click'] });
  last().say({ command: 'action', data: { id: 'f', name: 'click', data: '{"element_id":1}' } });
  await tick();
  assert.equal(bridge.force({ query: 'q', action_names: ['click'] }).ok, false);
  last().drop();
  assert.equal(bridge.forcing, null);
  timers.at(-1).fn();
  last().open();
  assert.equal(bridge.force({ query: 'q', action_names: ['click'] }).ok, true);
});

test('force refuses while paused or disconnected', () => {
  const { bridge, last } = makeBridge();
  assert.equal(bridge.force({ query: 'q', action_names: ['click'] }).ok, false);
  bridge.start();
  last().open();
  bridge.setPaused(true);
  assert.equal(bridge.force({ query: 'q', action_names: ['click'] }).reason, 'paused');
});

test('stale sockets cannot talk to the bridge after reconnect()', () => {
  const { bridge, sockets } = makeBridge();
  bridge.start();
  const old = sockets[0];
  bridge.reconnect();
  assert.equal(sockets.length, 2);
  assert.equal(old.onopen, null);
});

function dispatcher(handlers, limiter) {
  return createDispatcher({ handlers, rateLimiter: limiter });
}

test('dispatcher validates json and arguments before calling the handler', async () => {
  let called = 0;
  const d = dispatcher({ click: async () => { called++; return 'ok'; } });
  assert.equal((await d('click', '{bad')).success, false);
  assert.equal((await d('click', '{}')).success, false);
  assert.equal((await d('click', '{"element_id":"x"}')).success, false);
  assert.equal((await d('nothing', '{}')).success, false);
  assert.equal(called, 0);
  const ok = await d('click', '{"element_id":"7"}');
  assert.deepEqual(ok, { success: true, message: 'ok' });
  assert.equal(called, 1);
});

test('dispatcher turns refusals into non failing results and Fail into failures', async () => {
  const d = dispatcher({
    click: async () => { throw new Refusal('needs the owner to confirm'); },
    read_page: async () => { throw new Fail('element 14 is gone, take a new snapshot.'); },
    reload: async () => { throw new Error('weird'); }
  });
  assert.deepEqual(await d('click', '{"element_id":1}'), { success: true, message: 'needs the owner to confirm' });
  assert.deepEqual(await d('read_page', undefined), { success: false, message: 'element 14 is gone, take a new snapshot.' });
  const r = await d('reload', undefined);
  assert.equal(r.success, false);
  assert.match(r.message, /weird/);
});

test('dispatcher rate limits to 4 actions per second', async () => {
  let now = 0;
  const d = dispatcher({ wait: async () => 'ok' }, new RateLimiter(4, 1000, () => now));
  const results = [];
  for (let i = 0; i < 6; i++) results.push((await d('wait', '{"seconds":0}')).success);
  assert.deepEqual(results, [true, true, true, true, false, false]);
  now = 1500;
  assert.equal((await d('wait', '{"seconds":0}')).success, true);
});

test('invalid arguments do not use up rate limit slots', async () => {
  let now = 0;
  const d = dispatcher({ wait: async () => 'ok' }, new RateLimiter(1, 1000, () => now));
  await d('wait', '{}');
  assert.equal((await d('wait', '{"seconds":1}')).success, true);
});
