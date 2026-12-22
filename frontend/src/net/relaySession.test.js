import { describe, it, expect } from 'vitest';
import {
  encodeRemainingLength,
  decodeRemainingLength,
  buildConnectPacket,
  buildPublishPacket,
  buildSubscribePacket,
  parseMqttPackets,
} from './mqttClient.js';
import {
  generateRoomCode,
  normalizeRoomCode,
  formatRoomCode,
  createRelayHostSession,
  createRelayGuestSession,
} from './relaySession.js';
import { createLocalBackend } from './localBackend.js';

/** In-memory MQTT broker mock supporting retain: true and multiple brokers. */
function makeMockBrokerHub() {
  const retained = new Map(); // topic -> payload
  const subs = new Map(); // topic -> Set<client>

  const createClient = (_url, handlers) => {
    const client = {
      connected: false,
      topics: new Set(),
      connect() {
        this.connected = true;
        queueMicrotask(() => handlers.onConnect?.());
      },
      reconnectNow() {
        if (!this.connected) this.connect();
        for (const t of this.topics) {
          if (retained.has(t)) queueMicrotask(() => handlers.onMessage?.(t, retained.get(t), true));
        }
      },
      subscribe(topic) {
        this.topics.add(topic);
        if (!subs.has(topic)) subs.set(topic, new Set());
        subs.get(topic).add(client);
        if (retained.has(topic)) {
          const payload = retained.get(topic);
          queueMicrotask(() => handlers.onMessage?.(topic, payload, true));
        }
      },
      publish(topic, payload, { retain = false } = {}) {
        if (retain) retained.set(topic, payload);
        const listeners = subs.get(topic);
        if (listeners) {
          for (const target of listeners) {
            queueMicrotask(() => target._deliver(topic, payload, retain));
          }
        }
        return true;
      },
      _deliver(topic, payload, retain) {
        if (this.connected) handlers.onMessage?.(topic, payload, retain);
      },
      close() {
        this.connected = false;
        for (const t of this.topics) subs.get(t)?.delete(client);
        this.topics.clear();
      },
    };
    return client;
  };

  return { createClient, retained };
}

describe('mqttClient binary framing', () => {
  it('encodes and decodes multi-byte remaining lengths cleanly', () => {
    for (const n of [0, 127, 128, 16383, 16384, 65000]) {
      const enc = new Uint8Array(encodeRemainingLength(n));
      expect(decodeRemainingLength(enc, 0).length).toBe(n);
    }
  });

  it('parses split large retained PUBLISH packets', () => {
    const big = JSON.stringify({ data: 'a'.repeat(5000) });
    const pub = buildPublishPacket('oxyphenbutazone/v4/room/state', big, { retain: true, qos: 1, packetId: 7 });
    expect(buildConnectPacket('oxy_test').length).toBeGreaterThan(10);
    expect(buildSubscribePacket(1, 'oxyphenbutazone/v4/room/state').length).toBeGreaterThan(10);

    const p1 = parseMqttPackets(pub.subarray(0, 120));
    expect(p1.packets).toHaveLength(0);
    const merged = new Uint8Array(p1.remaining.length + pub.length - 120);
    merged.set(p1.remaining, 0);
    merged.set(pub.subarray(120), p1.remaining.length);
    const p2 = parseMqttPackets(merged);
    expect(p2.packets).toHaveLength(1);
    expect(p2.packets[0].retain).toBe(true);
    expect(p2.packets[0].qos).toBe(1);
    expect(p2.packets[0].packetId).toBe(7);
    expect(p2.packets[0].payload).toBe(big);
  });
});

describe('relaySession cellular sync', () => {
  it('generates clean 6-char room codes without ambiguous characters', () => {
    const code = generateRoomCode(6);
    expect(code).toHaveLength(6);
    expect(code).not.toMatch(/[01OI]/);
    expect(formatRoomCode(code)).toMatch(/^[A-Z2-9]{3} [A-Z2-9]{3}$/);
    expect(normalizeRoomCode('sun-482')).toBe('SUN482');
  });

  it('syncs encrypted state, deduplicates actions across redundant brokers, and allows late guest join via retained state', async () => {
    const hub = makeMockBrokerHub();
    const backend = createLocalBackend({
      persist: false,
      listIds: async () => ['enable', 'slovenian'],
      loadList: async (id) => (id === 'enable' ? 'cat\ndog\nto' : 'plaža\nmorje'),
    });
    await backend.ready;
    await backend.dispatch({ type: 'restart', playerCount: 2, language: 'english', friendlyRules: true });
    backend.engine.debugSetRack(1, ['c', 'a', 't', 'x', 'y', 'z', 'q']);
    backend.engine.debugSetRack(2, ['o', 'd', 'g', 'e', 'i', 'n', 'r']);

    const roomCode = generateRoomCode(6);
    const host = createRelayHostSession(backend, {
      roomCode,
      brokers: ['mock://1', 'mock://2'],
      createClient: hub.createClient,
    });
    await host.ready;

    // Host plays CAT before guest even joins!
    for (const col of [6, 7, 8]) {
      expect((await backend.dispatch({ type: 'place-tile', playerId: 1, rackIndex: 0, row: 7, col })).success).toBe(true);
    }
    expect((await backend.dispatch({ type: 'play-word', playerId: 1 })).success).toBe(true);

    // Wait a tick for retained publish
    await new Promise((r) => setTimeout(r, 30));

    // Guest joins late and IMMEDIATELY gets the retained state with CAT already played!
    const guest = createRelayGuestSession(roomCode, 2, {
      brokers: ['mock://1', 'mock://2'],
      createClient: hub.createClient,
    });
    const stateOnJoin = await guest.backend.getState();
    expect(stateOnJoin.player1.score).toBe(10);
    expect(stateOnJoin.currentPlayer).toBe(2);

    // Guest plays TO vertically through T at (7,8) using O at (8,8)
    const placeRes = await guest.backend.dispatch({ type: 'place-tile', playerId: 2, rackIndex: 0, row: 8, col: 8 });
    expect(placeRes.success).toBe(true);
    const playRes = await guest.backend.dispatch({ type: 'play-word', playerId: 2 });
    expect(playRes.success).toBe(true);
    expect(playRes.score).toBe(3);

    // Seat-pinning: guest cannot act as Player 1
    const hijack = await guest.backend.dispatch({ type: 'pass', playerId: 1 });
    expect(hijack.success).toBe(false);
    expect(hijack.error).toMatch(/seat/i);

    host.close();
    guest.close();
  });
});
