(function (root) {
  const S = typeof module === 'object' && module.exports ? require('./schemas.js') : root.CinderSchemas;

  const ACTION_TIMEOUT_MS = 18000;
  const FORCE_TIMEOUT_MS = 60000;

  class Refusal extends Error {}
  class Fail extends Error {}

  function createDispatcher(opts) {
    const handlers = opts.handlers;
    const limiter = opts.rateLimiter;
    return async function dispatch(name, rawData) {
      const action = S.findAction(name);
      if (!action || !handlers[name]) {
        return { success: false, message: 'I do not know an action called ' + name + '.' };
      }
      const parsed = S.parseActionData(rawData);
      if (!parsed.ok) return { success: false, message: parsed.error + '. Send the arguments as a JSON object.' };
      const checked = S.validateArgs(action.schema, parsed.value);
      if (!checked.ok) return { success: false, message: 'Bad arguments for ' + name + ': ' + checked.error + '.' };
      if (limiter && !limiter.tryTake()) {
        return { success: false, message: 'Too many actions too fast. Wait a second and try again.' };
      }
      try {
        const message = await handlers[name](checked.value);
        return { success: true, message: message === undefined ? '' : String(message) };
      } catch (e) {
        if (e instanceof Refusal) return { success: true, message: e.message };
        if (e instanceof Fail) return { success: false, message: e.message };
        return { success: false, message: 'Something went wrong: ' + (e && e.message ? e.message : 'unknown error') + '.' };
      }
    };
  }

  class Bridge {
    constructor(o) {
      this.game = o.game || 'Cinder Browser';
      this.createSocket = o.createSocket;
      this.getUrl = o.getUrl;
      this.getActions = o.getActions;
      this.onAction = o.onAction;
      this.onStatus = o.onStatus || function () {};
      this.setTimer = o.setTimeout || setTimeout;
      this.clearTimer = o.clearTimeout || clearTimeout;
      this.random = o.random || Math.random;
      this.minDelay = o.minDelay || 1000;
      this.maxDelay = o.maxDelay || 30000;
      this.actionTimeout = o.actionTimeout || ACTION_TIMEOUT_MS;
      this.paused = !!o.paused;
      this.socket = null;
      this.connected = false;
      this.stopped = true;
      this.attempt = 0;
      this.retryTimer = null;
      this.registered = new Set();
      this.session = null;
      this.forcing = null;
    }

    get status() {
      return { connected: this.connected, paused: this.paused, session: this.session, attempt: this.attempt };
    }

    start() {
      this.stopped = false;
      this.connect();
    }

    stop() {
      this.stopped = true;
      this.clearRetry();
      this.dropSocket();
      this.setConnected(false);
    }

    reconnect() {
      this.stopped = false;
      this.clearRetry();
      this.dropSocket();
      this.setConnected(false);
      this.attempt = 0;
      this.connect();
    }

    ensureConnected() {
      if (!this.stopped && !this.socket && !this.retryTimer) this.connect();
    }

    clearRetry() {
      if (this.retryTimer !== null) this.clearTimer(this.retryTimer);
      this.retryTimer = null;
    }

    dropSocket() {
      const s = this.socket;
      this.socket = null;
      if (!s) return;
      s.onopen = s.onmessage = s.onclose = s.onerror = null;
      try {
        s.close();
      } catch (e) {
        return;
      }
    }

    setConnected(v) {
      const changed = this.connected !== v;
      this.connected = v;
      if (!v) {
        this.registered.clear();
        this.clearForce();
      }
      if (changed) this.onStatus(this.status);
    }

    connect() {
      if (this.socket) return;
      let sock;
      try {
        sock = this.createSocket(this.getUrl());
      } catch (e) {
        this.scheduleRetry();
        return;
      }
      this.socket = sock;
      sock.onopen = () => {
        if (this.socket !== sock) return;
        this.attempt = 0;
        this.setConnected(true);
        this.send({ command: 'startup' });
        if (!this.paused) this.registerAll();
      };
      sock.onmessage = (ev) => {
        if (this.socket !== sock) return;
        this.handleMessage(ev && ev.data !== undefined ? ev.data : ev);
      };
      sock.onclose = () => {
        if (this.socket !== sock) return;
        this.socket = null;
        this.setConnected(false);
        if (!this.stopped) this.scheduleRetry();
      };
      sock.onerror = () => {};
    }

    scheduleRetry() {
      if (this.stopped || this.retryTimer !== null) return;
      const base = Math.min(this.maxDelay, this.minDelay * Math.pow(2, this.attempt));
      const delay = Math.round(base * (0.5 + this.random() * 0.5));
      this.attempt += 1;
      this.retryTimer = this.setTimer(() => {
        this.retryTimer = null;
        this.connect();
      }, delay);
      this.nextDelay = delay;
    }

    send(msg) {
      const s = this.socket;
      if (!s || s.readyState !== 1) return false;
      const out = { command: msg.command, game: this.game };
      if (msg.data !== undefined) out.data = msg.data;
      s.send(JSON.stringify(out));
      return true;
    }

    registerAll() {
      const actions = this.getActions();
      if (!actions.length) return;
      this.registered = new Set(actions.map((a) => a.name));
      this.send({ command: 'actions/register', data: { actions: actions } });
    }

    unregisterAll() {
      const names = Array.from(this.registered);
      this.registered.clear();
      if (names.length) this.send({ command: 'actions/unregister', data: { action_names: names } });
    }

    setPaused(p) {
      const next = !!p;
      if (next === this.paused) return;
      this.paused = next;
      this.clearForce();
      if (!this.connected) {
        this.onStatus(this.status);
        return;
      }
      if (next) this.unregisterAll();
      else this.registerAll();
      this.onStatus(this.status);
    }

    ping() {
      return this.send({ command: 'cinder-browser/ping' });
    }

    sendContext(message, silent) {
      if (!this.connected || this.paused) return false;
      return this.send({ command: 'context', data: { message: String(message), silent: silent !== false } });
    }

    force(o) {
      if (!this.connected) return { ok: false, reason: 'not connected' };
      if (this.paused) return { ok: false, reason: 'paused' };
      if (this.forcing) return { ok: false, reason: 'a force is already running' };
      const names = o.action_names || [];
      if (!names.length || !names.every((n) => this.registered.has(n))) {
        return { ok: false, reason: 'those actions are not registered' };
      }
      const data = { query: String(o.query), action_names: names };
      if (o.state !== undefined) data.state = o.state;
      if (o.priority) data.priority = o.priority;
      if (o.silent !== undefined) data.silent = !!o.silent;
      if (o.ephemeral_context !== undefined) data.ephemeral_context = !!o.ephemeral_context;
      this.send({ command: 'actions/force', data: data });
      this.forcing = {
        names: names,
        timer: this.setTimer(() => {
          this.forcing = null;
        }, FORCE_TIMEOUT_MS)
      };
      return { ok: true };
    }

    clearForce() {
      if (this.forcing) this.clearTimer(this.forcing.timer);
      this.forcing = null;
    }

    handleMessage(raw) {
      let msg;
      try {
        msg = JSON.parse(typeof raw === 'string' ? raw : String(raw));
      } catch (e) {
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.command !== 'string') return;
      const data = msg.data && typeof msg.data === 'object' ? msg.data : {};
      if (msg.command === 'startup') {
        if (data.session && typeof data.session === 'object') this.session = data.session;
        this.onStatus(this.status);
      } else if (msg.command === 'action') {
        this.handleAction(data);
      }
    }

    result(id, success, message) {
      const data = { id: id, success: !!success };
      if (message) data.message = message;
      this.send({ command: 'action/result', data: data });
    }

    async handleAction(data) {
      if (typeof data.id !== 'string' || !data.id) return;
      const id = data.id;
      const name = typeof data.name === 'string' ? data.name : '';
      if (this.paused) {
        this.result(id, false, 'Cinder browser is paused by the owner. Nothing was done.');
        return;
      }
      if (!this.registered.has(name)) {
        this.result(id, false, 'I do not know an action called ' + name + '.');
        return;
      }
      let timer;
      const timeout = new Promise((resolve) => {
        timer = this.setTimer(() => resolve({ success: false, message: 'That took too long and was given up on.' }), this.actionTimeout);
      });
      let res;
      try {
        res = await Promise.race([this.onAction(name, data.data), timeout]);
      } catch (e) {
        res = { success: false, message: 'Something went wrong: ' + (e && e.message ? e.message : 'unknown error') + '.' };
      }
      this.clearTimer(timer);
      if (this.paused) {
        this.result(id, false, 'Cinder browser was paused by the owner while this ran.');
        return;
      }
      this.result(id, res.success, res.message);
      if (res.success && this.forcing && this.forcing.names.indexOf(name) !== -1) this.clearForce();
    }
  }

  const api = { Bridge: Bridge, Refusal: Refusal, Fail: Fail, createDispatcher: createDispatcher };

  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CinderProtocol = api;
})(globalThis);
