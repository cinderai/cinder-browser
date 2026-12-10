const net = require('node:net');
const crypto = require('node:crypto');
const readline = require('node:readline');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeFrame(opcode, payload) {
  const body = Buffer.from(payload);
  let head;
  if (body.length < 126) {
    head = Buffer.from([0x80 | opcode, body.length]);
  } else if (body.length < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(body.length, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(body.length), 2);
  }
  return Buffer.concat([head, body]);
}

function readFrame(buf) {
  if (buf.length < 2) return null;
  const fin = (buf[0] & 0x80) !== 0;
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let off = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    off = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    len = Number(buf.readBigUInt64BE(2));
    off = 10;
  }
  let mask = null;
  if (masked) {
    if (buf.length < off + 4) return null;
    mask = buf.subarray(off, off + 4);
    off += 4;
  }
  if (buf.length < off + len) return null;
  const data = Buffer.from(buf.subarray(off, off + len));
  if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
  return { fin: fin, opcode: opcode, data: data, used: off + len };
}

function createMockServer(opts) {
  const o = opts || {};
  const log = o.log || function () {};
  const clients = new Set();
  const server = net.createServer(function (socket) {
    let buf = Buffer.alloc(0);
    let upgraded = false;
    let partial = [];
    const client = {
      socket: socket,
      game: null,
      actions: new Map(),
      received: [],
      send: function (obj) {
        socket.write(encodeFrame(1, JSON.stringify(obj)));
      },
      close: function () {
        socket.end(encodeFrame(8, Buffer.alloc(0)));
      }
    };

    socket.on('data', function (chunk) {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const end = buf.indexOf('\r\n\r\n');
        if (end === -1) return;
        const head = buf.subarray(0, end).toString('utf8');
        buf = buf.subarray(end + 4);
        const lines = head.split('\r\n');
        const target = lines[0].split(' ')[1] || '/';
        const headers = {};
        lines.slice(1).forEach(function (l) {
          const i = l.indexOf(':');
          if (i > 0) headers[l.slice(0, i).toLowerCase()] = l.slice(i + 1).trim();
        });
        const url = new URL(target, 'http://x');
        if (o.token && url.searchParams.get('token') !== o.token) {
          socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
          return;
        }
        if (!headers['sec-websocket-key']) {
          socket.end('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
          return;
        }
        const accept = crypto.createHash('sha1').update(headers['sec-websocket-key'] + GUID).digest('base64');
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
        upgraded = true;
        clients.add(client);
        log('client connected');
        if (o.onConnect) o.onConnect(client);
      }
      for (;;) {
        const f = readFrame(buf);
        if (!f) break;
        buf = buf.subarray(f.used);
        if (f.opcode === 8) {
          socket.end(encodeFrame(8, Buffer.alloc(0)));
          return;
        }
        if (f.opcode === 9) {
          socket.write(encodeFrame(10, f.data));
          continue;
        }
        if (f.opcode === 1 || f.opcode === 0) {
          partial.push(f.data);
          if (f.fin) {
            const text = Buffer.concat(partial).toString('utf8');
            partial = [];
            handle(client, text);
          }
        }
      }
    });

    socket.on('close', function () {
      clients.delete(client);
      log('client disconnected');
      if (o.onDisconnect) o.onDisconnect(client);
    });
    socket.on('error', function () {});
  });

  function handle(client, text) {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch (e) {
      log('bad json: ' + text.slice(0, 100));
      return;
    }
    client.received.push(msg);
    const d = msg.data || {};
    if (msg.command === 'startup') {
      client.game = msg.game;
      client.actions.clear();
      client.send({ command: 'startup', data: { session: { sessionId: 'mock-1', characterId: 'cinder', displayName: 'Cinder' } } });
    } else if (msg.command === 'actions/register') {
      (d.actions || []).forEach(function (a) { client.actions.set(a.name, a); });
    } else if (msg.command === 'actions/unregister') {
      (d.action_names || []).forEach(function (n) { client.actions.delete(n); });
    }
    log('<- ' + text.slice(0, 600));
    if (o.onMessage) o.onMessage(client, msg);
  }

  return {
    server: server,
    clients: clients,
    listen: function (port, host) {
      return new Promise(function (resolve) {
        server.listen(port || 0, host || '127.0.0.1', function () { resolve(server.address().port); });
      });
    },
    close: function () {
      clients.forEach(function (c) { c.socket.destroy(); });
      return new Promise(function (resolve) { server.close(resolve); });
    }
  };
}

function runCli() {
  const args = process.argv.slice(2);
  const port = Number(args[args.indexOf('--port') + 1]) || 8000;
  const token = args.indexOf('--token') !== -1 ? args[args.indexOf('--token') + 1] : '';
  let nextId = 1;
  const mock = createMockServer({ token: token, log: function (s) { console.log(s); } });
  mock.listen(port, '127.0.0.1').then(function (p) {
    console.log('mock bridge on ws://127.0.0.1:' + p + (token ? ' (token required)' : ''));
    console.log('commands: list | call <action> [json] | quit');
  });
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', function (line) {
    const [cmd, name, ...rest] = line.trim().split(/\s+/);
    const clients = Array.from(mock.clients);
    if (cmd === 'quit') process.exit(0);
    if (cmd === 'list') {
      clients.forEach(function (c) { console.log((c.game || '?') + ': ' + Array.from(c.actions.keys()).join(', ')); });
      return;
    }
    if (cmd === 'call' && name) {
      const data = rest.join(' ');
      clients.forEach(function (c) {
        c.send({ command: 'action', data: { id: 'a' + nextId++, name: name, data: data || undefined } });
      });
      return;
    }
    console.log('unknown command');
  });
}

if (require.main === module) runCli();

module.exports = { createMockServer, encodeFrame, readFrame };
