// Encrypted multi-broker WSS MQTT relay for two-phone play over 4G/5G cellular networks.
// Uses the exact same host-authoritative trust model as hostSession/guestSession (every guest
// action is sanitized & seat-pinned by the host; every host state is sanitized by the guest),
// plus MQTT retain: true so phones waking from screen-lock or swimming immediately resync.

import { MiniMqttClient } from './mqttClient.js';
import { sanitizeResult } from './guestSession.js';
import { safeJsonParse, trySanitizeGameState, MAX_ACTION_BYTES, MAX_STATE_BYTES } from '../shared/protocol.js';

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const RELAY_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://mqtt.eclipseprojects.io:443/mqtt',
];

const REQUEST_TIMEOUT_MS = 10000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function generateRoomCode(length = 6) {
  let code = '';
  const bytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
    for (let i = 0; i < length; i++) code += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  } else {
    for (let i = 0; i < length; i++) code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  }
  return code;
}

export function normalizeRoomCode(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);
}

export function formatRoomCode(code) {
  const c = normalizeRoomCode(code);
  return c.length === 6 ? `${c.slice(0, 3)} ${c.slice(3)}` : c;
}

function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromBase64(str) {
  const bin = atob(str);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function fallbackHashHex(input) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export async function deriveRoomChannel(roomCode) {
  const code = normalizeRoomCode(roomCode);
  const seed = `oxyphenbutazone-relay-v4:${code}`;

  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(seed)));
    const hash = Array.from(digest.slice(0, 10))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const key = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    return { prefix: `oxyphenbutazone/v4/${hash}`, key };
  }

  return { prefix: `oxyphenbutazone/v4/${fallbackHashHex(seed)}`, key: null };
}

export async function sealMessage(obj, key) {
  const plaintext = JSON.stringify(obj);
  if (!key || typeof crypto === 'undefined' || !crypto.subtle) {
    return JSON.stringify({ v: 1, enc: false, p: plaintext });
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(plaintext));
  return JSON.stringify({ v: 1, enc: true, iv: toBase64(iv), ct: toBase64(new Uint8Array(cipher)) });
}

export async function openMessage(rawPayload, key, maxBytes = MAX_STATE_BYTES) {
  const outer = safeJsonParse(rawPayload, maxBytes + 4096);
  if (!outer || outer.v !== 1) return null;
  let plaintext;
  if (outer.enc) {
    if (!key || typeof crypto === 'undefined' || !crypto.subtle) return null;
    const iv = fromBase64(outer.iv);
    const ct = fromBase64(outer.ct);
    const buf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    plaintext = decoder.decode(buf);
  } else {
    plaintext = outer.p;
  }
  return safeJsonParse(plaintext, maxBytes);
}

function attachVisibilityResync(onWake) {
  const onVis = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') onWake();
  };
  const onOnline = () => onWake();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);
  if (typeof window !== 'undefined') window.addEventListener('online', onOnline);
  return () => {
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
    if (typeof window !== 'undefined') window.removeEventListener('online', onOnline);
  };
}

/**
 * Host relay session: serves the host's local backend over encrypted WSS MQTT relays.
 */
export function createRelayHostSession(
  backend,
  {
    roomCode = generateRoomCode(6),
    brokers = RELAY_BROKERS,
    createClient = (url, handlers) => new MiniMqttClient(url, handlers),
    onChange = () => {},
  } = {}
) {
  const code = normalizeRoomCode(roomCode) || generateRoomCode(6);
  const seats = new Map(); // seat -> 'open'
  const seenReqIds = new Set();
  const seenQueue = [];
  let seq = 0;
  let closed = false;
  let clients = [];
  let channel = null;
  let latestSealedState = null;

  const connectedCount = () => clients.filter((c) => c.connected).length;
  const relayStatus = () => {
    const n = connectedCount();
    if (n > 0) return 'connected';
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
    return 'connecting';
  };

  const emit = () =>
    onChange({
      room: code,
      seats: Object.fromEntries(seats),
      relayStatus: relayStatus(),
      connectedBrokers: connectedCount(),
      totalBrokers: brokers.length,
    });

  const rememberReq = (key) => {
    if (seenReqIds.has(key)) return false;
    seenReqIds.add(key);
    seenQueue.push(key);
    if (seenQueue.length > 400) seenReqIds.delete(seenQueue.shift());
    return true;
  };

  const publishAll = (topic, payload, opts) => {
    for (const c of clients) {
      if (c.connected) c.publish(topic, payload, opts);
    }
  };

  async function publishState(state) {
    if (closed || !channel) return;
    seq += 1;
    const envelope = { t: 'state', seq, at: Date.now(), state };
    latestSealedState = await sealMessage(envelope, channel.key);
    publishAll(`${channel.prefix}/state`, latestSealedState, { retain: true, qos: 1 });
  }

  async function onIncoming(topic, rawPayload) {
    if (closed || !channel || topic !== `${channel.prefix}/req`) return;
    let msg;
    try {
      msg = await openMessage(rawPayload, channel.key, MAX_ACTION_BYTES + 512);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    const seat = msg.seat;
    if (!Number.isInteger(seat) || seat < 2 || seat > 4) return;

    if (msg.t === 'join') {
      const state = await backend.getState();
      if (seat > state.playerCount) return;
      seats.set(seat, 'open');
      emit();
      await publishState(state);
      return;
    }

    if (msg.t === 'action' && Number.isInteger(msg.id) && msg.id >= 0 && msg.id <= 1e9) {
      const dedupeKey = `${seat}:${msg.clientId || ''}:${msg.id}`;
      if (!rememberReq(dedupeKey)) return;
      seats.set(seat, 'open');
      emit();
      let result;
      try {
        result = await backend.dispatch(msg.action, { playerId: seat });
      } catch {
        result = { success: false, error: 'Action failed' };
      }
      const rest = { ...result };
      delete rest.gameState;
      const sealedRes = await sealMessage({ t: 'result', id: msg.id, seat, result: rest }, channel.key);
      publishAll(`${channel.prefix}/res/${seat}`, sealedRes, { retain: false, qos: 1 });
    }
  }

  const stopBackend = backend.onChange((state) => {
    publishState(state);
  });

  const stopWake = attachVisibilityResync(() => {
    if (closed) return;
    for (const c of clients) c.reconnectNow();
    backend.getState().then((s) => publishState(s)).catch(() => {});
  });

  const ready = (async () => {
    channel = await deriveRoomChannel(code);
    if (closed) return;
    const initial = await backend.getState();
    await publishState(initial);

    clients = brokers.map((url) => {
      const client = createClient(url, {
        onConnect: () => {
          if (closed) return;
          client.subscribe(`${channel.prefix}/req`);
          if (latestSealedState) {
            client.publish(`${channel.prefix}/state`, latestSealedState, { retain: true, qos: 1 });
          }
          emit();
        },
        onMessage: (topic, payload) => {
          onIncoming(topic, payload);
        },
        onClose: () => emit(),
      });
      client.connect();
      return client;
    });
    emit();
  })();

  return {
    room: code,
    ready,
    resync() {
      for (const c of clients) c.reconnectNow();
      backend.getState().then((s) => publishState(s)).catch(() => {});
    },
    close() {
      closed = true;
      stopBackend();
      stopWake();
      for (const c of clients) c.close();
      clients = [];
      seats.clear();
      emit();
    },
  };
}

/**
 * Guest relay session: subscribes to host's retained encrypted state and sends seat-pinned actions.
 */
export function createRelayGuestSession(
  roomCode,
  seat,
  {
    brokers = RELAY_BROKERS,
    createClient = (url, handlers) => new MiniMqttClient(url, handlers),
  } = {}
) {
  const code = normalizeRoomCode(roomCode);
  const clientTag = Math.random().toString(36).slice(2, 8);
  let state = null;
  let lastSeq = 0;
  let lastGameId = '';
  let status = 'connecting'; // connecting | open | closed
  let nextId = 1;
  let closed = false;
  let channel = null;
  let clients = [];
  const pending = new Map(); // id -> { resolve, timer }
  const stateWaiters = [];
  const statusListeners = new Set();
  const stateListeners = new Set();
  const relayListeners = new Set();

  const connectedCount = () => clients.filter((c) => c.connected).length;
  const emitRelay = () => {
    const count = connectedCount();
    const st = count > 0 ? 'connected' : typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'connecting';
    relayListeners.forEach((fn) => fn({ status: st, connectedBrokers: count, totalBrokers: brokers.length }));
  };

  const setStatus = (next) => {
    if (status === next) return;
    status = next;
    statusListeners.forEach((fn) => fn(status));
    if (next === 'closed') {
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.resolve({ success: false, error: 'Connection to the host was lost' });
      }
      pending.clear();
    }
  };

  const publishAll = (topic, payload) => {
    let sent = false;
    for (const c of clients) {
      if (c.connected && c.publish(topic, payload, { retain: false, qos: 1 })) sent = true;
    }
    return sent;
  };

  async function announceJoin() {
    if (closed || !channel) return;
    const sealed = await sealMessage({ t: 'join', seat, clientId: clientTag }, channel.key);
    publishAll(`${channel.prefix}/req`, sealed);
  }

  async function onIncoming(topic, rawPayload) {
    if (closed || !channel) return;
    let msg;
    try {
      msg = await openMessage(rawPayload, channel.key, MAX_STATE_BYTES);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (topic === `${channel.prefix}/state` && msg.t === 'state') {
      const checked = trySanitizeGameState(msg.state);
      if (!checked.ok) return;
      const incomingSeq = Number.isInteger(msg.seq) ? msg.seq : 0;
      const sameGame = checked.state.gameId && checked.state.gameId === lastGameId;
      if (sameGame && incomingSeq > 0 && incomingSeq < lastSeq) return;
      lastGameId = checked.state.gameId || '';
      lastSeq = incomingSeq;
      state = checked.state;
      setStatus('open');
      stateListeners.forEach((fn) => fn(state));
      while (stateWaiters.length) stateWaiters.shift()(state);
      return;
    }

    if (topic === `${channel.prefix}/res/${seat}` && msg.t === 'result') {
      const entry = Number.isInteger(msg.id) ? pending.get(msg.id) : undefined;
      if (!entry) return;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      entry.resolve({ ...sanitizeResult(msg.result), gameState: state });
    }
  }

  const stopWake = attachVisibilityResync(() => {
    if (closed) return;
    for (const c of clients) c.reconnectNow();
    emitRelay();
  });

  const ready = (async () => {
    channel = await deriveRoomChannel(code);
    if (closed) return;

    clients = brokers.map((url) => {
      const client = createClient(url, {
        onConnect: () => {
          if (closed) return;
          client.subscribe(`${channel.prefix}/state`);
          client.subscribe(`${channel.prefix}/res/${seat}`);
          announceJoin();
          emitRelay();
        },
        onMessage: (topic, payload) => {
          onIncoming(topic, payload);
        },
        onClose: () => emitRelay(),
      });
      client.connect();
      return client;
    });
    emitRelay();
  })();

  return {
    room: code,
    seat,
    ready,
    get status() {
      return status;
    },
    onStatus(fn) {
      statusListeners.add(fn);
      return () => statusListeners.delete(fn);
    },
    onState(fn) {
      stateListeners.add(fn);
      return () => stateListeners.delete(fn);
    },
    onRelay(fn) {
      relayListeners.add(fn);
      return () => relayListeners.delete(fn);
    },
    resync() {
      for (const c of clients) c.reconnectNow();
      announceJoin();
      emitRelay();
    },
    close() {
      closed = true;
      stopWake();
      for (const c of clients) c.close();
      clients = [];
      setStatus('closed');
    },
    backend: {
      kind: 'guest',
      seat,
      getState: () => (state ? Promise.resolve(state) : new Promise((resolve) => stateWaiters.push(resolve))),
      async dispatch(action) {
        if (closed || status === 'closed') {
          return { success: false, error: 'Connection to the host was lost', gameState: state };
        }
        await ready;
        const id = nextId++;
        const sealed = await sealMessage({ t: 'action', seat, clientId: clientTag, id, action }, channel.key);
        if (sealed.length > MAX_ACTION_BYTES + 2048) {
          return { success: false, error: 'Action too large', gameState: state };
        }
        return new Promise((resolve) => {
          const timer = setTimeout(() => {
            pending.delete(id);
            resolve({ success: false, error: 'The host phone did not answer in time — make sure their screen is open', gameState: state });
          }, REQUEST_TIMEOUT_MS);
          pending.set(id, { resolve, timer });
          const sent = publishAll(`${channel.prefix}/req`, sealed);
          if (!sent) {
            clearTimeout(timer);
            pending.delete(id);
            resolve({ success: false, error: 'Reconnecting to relay — try again in a moment', gameState: state });
          }
        });
      },
      words: async () => ({ words: [], count: 0, error: 'Word practice is not available while joined to a game' }),
    },
  };
}
