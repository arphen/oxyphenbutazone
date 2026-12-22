// App-level peer-to-peer state: one reactive object the screens read, plus the actions that drive
// both offline WebRTC pairing (hostSession/guestSession) and cellular WSS relay rooms (relaySession).

import { reactive } from 'vue';
import { setBackend } from './api.js';
import { createHostSession } from './hostSession.js';
import { acceptInvite } from './guestSession.js';
import {
  createRelayHostSession,
  createRelayGuestSession,
  generateRoomCode,
  normalizeRoomCode,
} from './relaySession.js';
import { keepAwake } from '../utils/wakeLock.js';
import { ProtocolError } from '../shared/protocol.js';

export const net = reactive({
  role: 'none', // 'none' | 'host' | 'guest'
  transport: 'none', // 'none' | 'webrtc' | 'relay'
  room: null,
  seats: {}, // host: seat -> 'inviting' | 'waiting' | 'connecting' | 'open' | 'closed'
  seat: null, // guest: my seat
  guestStatus: 'idle', // guest: 'connecting' | 'open' | 'closed'
  relayStatus: 'idle', // 'idle' | 'connecting' | 'connected' | 'offline'
  relayBrokers: 0,
  relayTotal: 3,
});

let local = null;
let host = null;
let guest = null;
let joinSeq = 0;

const LAST_GUEST_KEY = 'oxyphenbutazone_last_guest_v1';
const LAST_RELAY_HOST_KEY = 'oxyphenbutazone_last_relay_host_v1';

function rememberGuest(seat, roomCode = null) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LAST_GUEST_KEY, JSON.stringify({ v: 1, seat, roomCode, at: Date.now() }));
  } catch {
    /* storage unavailable */
  }
}

function forgetGuest() {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(LAST_GUEST_KEY);
  } catch {
    /* ignore */
  }
}

function rememberRelayHostRoom(roomCode) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LAST_RELAY_HOST_KEY, JSON.stringify({ v: 1, roomCode, at: Date.now() }));
  } catch {
    /* ignore */
  }
}

export function lastRelayHostRoom() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LAST_RELAY_HOST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.v !== 1 || typeof parsed.roomCode !== 'string') return null;
    const clean = normalizeRoomCode(parsed.roomCode);
    return clean.length >= 4 ? clean : null;
  } catch {
    return null;
  }
}

/** The seat (and optional relay roomCode) this device last played as a guest, or null. */
export function lastGuestSeat() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LAST_GUEST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || parsed.v !== 1) return null;
    if (!Number.isInteger(parsed.seat) || parsed.seat < 2 || parsed.seat > 4) return null;
    const roomCode = typeof parsed.roomCode === 'string' ? normalizeRoomCode(parsed.roomCode) || null : null;
    return roomCode ? { seat: parsed.seat, roomCode } : { seat: parsed.seat };
  } catch {
    return null;
  }
}

export function initNet(localBackend) {
  local = localBackend;
}

export const hasLocalBackend = () => local !== null;

export function startHosting({ online = false } = {}) {
  if (!local) {
    throw new Error('Phone-to-phone hosting needs the standalone app. With the laptop dev server, open the page with ?mode=local.');
  }
  host?.close();
  guest?.close();
  guest = null;
  setBackend(local);
  host = createHostSession(local, {
    online,
    onChange: (snapshot) => {
      net.room = snapshot.room;
      net.seats = { ...snapshot.seats };
    },
  });
  keepAwake(true);
  net.role = 'host';
  net.transport = 'webrtc';
  net.room = host.room;
  net.seats = {};
  net.seat = 1;
  net.relayStatus = 'idle';
  net.relayBrokers = 0;
}

export function startRelayHosting({ roomCode = null } = {}) {
  if (!local) {
    throw new Error('Cellular room hosting needs the standalone app. With the laptop dev server, open the page with ?mode=local.');
  }
  host?.close();
  guest?.close();
  guest = null;
  setBackend(local);
  const code = normalizeRoomCode(roomCode) || generateRoomCode(6);
  rememberRelayHostRoom(code);
  host = createRelayHostSession(local, {
    roomCode: code,
    onChange: (snapshot) => {
      net.room = snapshot.room;
      net.seats = { ...snapshot.seats };
      net.relayStatus = snapshot.relayStatus;
      net.relayBrokers = snapshot.connectedBrokers;
      net.relayTotal = snapshot.totalBrokers;
    },
  });
  keepAwake(true);
  net.role = 'host';
  net.transport = 'relay';
  net.room = code;
  net.seats = {};
  net.seat = 1;
  net.relayStatus = 'connecting';
  net.relayBrokers = 0;
  return code;
}

export const hostInvite = (seat) => host.invite(seat);
export const hostAcceptAnswer = (text) => host.acceptAnswer(text);

export function resyncRelay() {
  if (net.transport !== 'relay') return;
  if (net.role === 'host') host?.resync?.();
  if (net.role === 'guest') guest?.resync?.();
}

export function stopHosting() {
  host?.close();
  host = null;
  keepAwake(false);
  net.role = 'none';
  net.transport = 'none';
  net.room = null;
  net.seats = {};
  net.relayStatus = 'idle';
  net.relayBrokers = 0;
}

/** Returns the answer text to send back to the host (offline WebRTC flow). */
export async function joinWithInvite(text, { online = false, createPeer } = {}) {
  const mySeq = ++joinSeq;
  guest?.close();
  guest = null;
  const { answer, seat, session } = await acceptInvite(text, { online, ...(createPeer ? { createPeer } : {}) });
  if (mySeq !== joinSeq) {
    session.close();
    throw new ProtocolError('A newer join replaced this one');
  }
  guest = session;
  net.role = 'guest';
  net.transport = 'webrtc';
  net.room = null;
  net.seat = seat;
  net.guestStatus = 'connecting';
  net.relayStatus = 'idle';
  session.onStatus((status) => {
    if (guest !== session) return;
    net.guestStatus = status;
    if (status === 'open') {
      setBackend(session.backend);
      rememberGuest(session.seat, null);
      keepAwake(true);
    } else if (status === 'closed') {
      keepAwake(false);
    }
  });
  return answer;
}

/** Join a host's 6-character cellular relay room directly (no two-way answer needed). */
export function joinRelayRoom(roomCode, seat = 2) {
  const code = normalizeRoomCode(roomCode);
  if (code.length < 4) throw new ProtocolError('Enter a valid room code');
  const seatNum = Number(seat);
  if (!Number.isInteger(seatNum) || seatNum < 2 || seatNum > 4) {
    throw new ProtocolError('Seat must be Player 2, 3, or 4');
  }
  joinSeq++;
  host?.close();
  host = null;
  guest?.close();
  guest = null;

  const session = createRelayGuestSession(code, seatNum);
  guest = session;
  net.role = 'guest';
  net.transport = 'relay';
  net.room = code;
  net.seat = seatNum;
  net.guestStatus = 'connecting';
  net.relayStatus = 'connecting';
  net.relayBrokers = 0;

  session.onRelay((info) => {
    if (guest !== session) return;
    net.relayStatus = info.status;
    net.relayBrokers = info.connectedBrokers;
    net.relayTotal = info.totalBrokers;
  });

  session.onStatus((status) => {
    if (guest !== session) return;
    net.guestStatus = status;
    if (status === 'open') {
      setBackend(session.backend);
      rememberGuest(session.seat, code);
      keepAwake(true);
    } else if (status === 'closed') {
      keepAwake(false);
    }
  });

  return session;
}

/** Leave the joined game (or abandon a pairing in progress) and go back to this device's own game. */
export function leaveGame() {
  joinSeq++;
  guest?.close();
  guest = null;
  forgetGuest();
  keepAwake(false);
  net.role = 'none';
  net.transport = 'none';
  net.room = null;
  net.guestStatus = 'idle';
  net.relayStatus = 'idle';
  net.relayBrokers = 0;
  net.seat = null;
  if (local) setBackend(local);
}
