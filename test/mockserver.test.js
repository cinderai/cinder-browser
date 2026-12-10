const test = require('node:test');
const assert = require('node:assert/strict');
const { createMockServer } = require('../tools/mock-server.js');
const { Bridge, createDispatcher } = require('../src/shared/protocol.js');
const { wireActions } = require('../src/shared/schemas.js');
const { buildSocketUrl } = require('../src/shared/policy.js');

const until = async (fn, ms) => {
  const end = Date.now() + (ms || 3000);
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('timed out');
};

test('the bridge talks to the mock server over a real websocket', { skip: typeof WebSocket === 'undefined' }, async () => {
  const mock = createMockServer({ token: 'secret' });
  const port = await mock.listen(0);
  const dispatch = createDispatcher({ handlers: { wait: async () => 'waited' } });
  const bridge = new Bridge({
    createSocket: (u) => new WebSocket(u),
    getUrl: () => buildSocketUrl('ws://127.0.0.1:' + port, 'secret'),
    getActions: wireActions,
    onAction: dispatch
  });
  bridge.start();
  try {
    await until(() => mock.clients.size === 1 && Array.from(mock.clients)[0].actions.size === 17);
    const client = Array.from(mock.clients)[0];
    assert.equal(client.game, 'Cinder Browser');
    await until(() => bridge.status.session && bridge.status.session.characterId === 'cinder');
    client.send({ command: 'action', data: { id: 'z1', name: 'wait', data: '{"seconds":0}' } });
    await until(() => client.received.some((m) => m.command === 'action/result'));
    const res = client.received.find((m) => m.command === 'action/result');
    assert.deepEqual(res.data, { id: 'z1', success: true, message: 'waited' });
    bridge.setPaused(true);
    await until(() => client.actions.size === 0);
    bridge.setPaused(false);
    await until(() => client.actions.size === 17);
  } finally {
    bridge.stop();
    await mock.close();
  }
});

test('the mock server rejects a wrong token', { skip: typeof WebSocket === 'undefined' }, async () => {
  const mock = createMockServer({ token: 'secret' });
  const port = await mock.listen(0);
  try {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/?token=wrong');
    const outcome = await new Promise((resolve) => {
      ws.onopen = () => resolve('open');
      ws.onerror = () => resolve('error');
      ws.onclose = () => resolve('closed');
    });
    assert.notEqual(outcome, 'open');
  } finally {
    await mock.close();
  }
});
