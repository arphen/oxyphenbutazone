<template>
  <div class="pair-page">
    <button class="back" @click="$router.push('/')">← Home</button>
    <h1>Join a game</h1>

    <!-- Active Cellular Relay Join Wait -->
    <section v-if="relayJoining" class="card">
      <h2>Joining room {{ formattedRelayCode }}</h2>
      <p class="wait" data-testid="join-relay-wait">
        <template v-if="net.relayStatus === 'offline'">
          Offline — check cellular data.
        </template>
        <template v-else-if="net.guestStatus === 'open'">
          Connected — opening your rack…
        </template>
        <template v-else>
          Connected to {{ net.relayBrokers }}/{{ net.relayTotal }} relays. Waiting for host state…
        </template>
      </p>
      <button class="secondary" @click="resync">Retry sync</button>
      <button class="link" @click="cancelRelay">Cancel</button>
    </section>

    <template v-else-if="!answer">
      <!-- Cellular Room Code Join (4G/5G) -->
      <section class="card">
        <h2>Cellular room code (4G/5G)</h2>
        <div v-if="lastRelay" class="resume">
          <button
            class="primary"
            data-testid="join-relay-rejoin"
            @click="joinRelay(lastRelay.roomCode, lastRelay.seat)"
          >
            Reconnect to room {{ formatCode(lastRelay.roomCode) }} (Player {{ lastRelay.seat }})
          </button>
          <p class="or">or enter a room code</p>
        </div>
        <label class="field">6-character code from the host</label>
        <input
          v-model="relayCode"
          type="text"
          maxlength="8"
          class="code-input"
          data-testid="join-relay-code"
          placeholder="SUN 482"
          aria-label="Room code from the host"
          @keyup.enter="joinRelay()"
        />
        <label class="field">Your seat</label>
        <div class="choices">
          <button
            v-for="s in [2, 3, 4]"
            :key="s"
            class="choice"
            :class="{ active: relaySeat === s }"
            @click="relaySeat = s"
          >
            Player {{ s }}
          </button>
        </div>
        <button
          class="primary"
          data-testid="join-relay-submit"
          :disabled="cleanRelayCode.length < 4"
          @click="joinRelay()"
        >
          Enter room
        </button>
        <button class="secondary" data-testid="join-relay-scan-btn" @click="scanning = true">
          Scan room QR
        </button>
        <p v-if="relayError" class="error" data-testid="join-relay-error">{{ relayError }}</p>
      </section>

      <!-- Offline WebRTC QR / Paste Join -->
      <section class="card">
        <h2>Offline QR invite</h2>
        <button class="secondary" data-testid="join-scan-btn" @click="scanning = true">
          Scan the host's invite
        </button>
        <label class="field">Or paste the host's invite (or open their link)</label>
        <textarea
          v-model="invite"
          rows="4"
          class="paste"
          data-testid="join-invite"
          placeholder="OXY1…"
          aria-label="Invite from the host"
        ></textarea>
        <p v-if="wasGuestHint" class="hint" data-testid="join-was-guest-hint">{{ wasGuestHint }}</p>

        <label class="check">
          <input type="checkbox" v-model="online" />
          <span>We are on different networks (uses the internet)</span>
        </label>

        <button
          class="primary"
          data-testid="join-submit"
          :disabled="busy || !invite.trim()"
          @click="join"
        >
          {{ busy ? 'Connecting…' : 'Join' }}
        </button>
        <p v-if="error" class="error" data-testid="join-error">{{ error }}</p>
      </section>
    </template>

    <section v-else class="card">
      <p v-if="net.guestStatus !== 'open'" class="hint">
        Now give this answer to the host: they scan it, or paste it into their screen. This page
        will continue by itself once they connect.
      </p>
      <SignalBox
        :text="answer"
        label="Your answer"
        share-title="Game answer"
        data-testid="join-answer"
      />
      <p class="wait" data-testid="join-wait">
        {{ net.guestStatus === 'open' ? 'Connected' : 'Waiting for the host…' }}
      </p>
      <p v-if="waitingLong" class="hint" data-testid="join-stale-hint">
        Still waiting? Make sure the host scanned this answer. If the host restarted the app, ask
        them for a fresh invite: an invite stops working when the host restarts.
      </p>
      <button class="link" data-testid="join-cancel" @click="cancel">Cancel</button>
    </section>

    <QrScanner
      v-if="scanning"
      title="Scan the host's invite"
      @scan="onScan"
      @cancel="scanning = false"
    />
  </div>
</template>

<script>
import QrScanner from '../components/QrScanner.vue';
import SignalBox from '../components/SignalBox.vue';
import { net, joinWithInvite, joinRelayRoom, resyncRelay, leaveGame, lastGuestSeat } from '../net/session';
import { normalizeRoomCode, formatRoomCode } from '../net/relaySession';

const STALE_WAIT_MS = 20000;

export default {
  name: 'Join',
  components: { SignalBox, QrScanner },
  data() {
    return {
      net,
      invite: '',
      online: false,
      answer: '',
      busy: false,
      error: '',
      scanning: false,
      waitingLong: false,
      waitTimer: null,
      wasGuestHint: '',
      relayCode: '',
      relaySeat: 2,
      relayJoining: false,
      relayError: '',
      lastRelay: null,
    };
  },
  computed: {
    cleanRelayCode() {
      return normalizeRoomCode(this.relayCode);
    },
    formattedRelayCode() {
      return formatRoomCode(this.relayCode);
    },
  },
  watch: {
    'net.guestStatus'(status) {
      if (status === 'open' && (this.answer || this.relayJoining)) {
        this.$router.push(`/rack/${net.seat}`);
      }
      if (status !== 'connecting') this.clearWaitTimer();
    },
  },
  created() {
    // Arriving via cellular room link (?room=SUN482&seat=2)
    if (typeof this.$route.query.room === 'string' && normalizeRoomCode(this.$route.query.room).length >= 4) {
      this.relayCode = normalizeRoomCode(this.$route.query.room);
      const qSeat = Number(this.$route.query.seat);
      if (Number.isInteger(qSeat) && qSeat >= 2 && qSeat <= 4) this.relaySeat = qSeat;
      this.joinRelay(this.relayCode, this.relaySeat);
      return;
    }

    // Arriving through an offline WebRTC invite link
    if (typeof this.$route.query.c === 'string') this.invite = this.$route.query.c;

    if (!this.invite) {
      const last = lastGuestSeat();
      if (last?.roomCode) {
        this.lastRelay = last;
      } else if (last) {
        this.wasGuestHint = `You were Player ${last.seat} before. Ask the host for a fresh invite to rejoin as Player ${last.seat}.`;
      }
    }
  },
  beforeUnmount() {
    this.clearWaitTimer();
  },
  methods: {
    formatCode(code) {
      return formatRoomCode(code);
    },
    clearWaitTimer() {
      this.waitingLong = false;
      if (this.waitTimer) {
        clearTimeout(this.waitTimer);
        this.waitTimer = null;
      }
    },
    armWaitTimer() {
      this.clearWaitTimer();
      this.waitTimer = setTimeout(() => {
        if (this.answer && net.guestStatus !== 'open') this.waitingLong = true;
      }, STALE_WAIT_MS);
    },
    joinRelay(codeArg = null, seatArg = null) {
      const code = normalizeRoomCode(codeArg || this.relayCode);
      const seat = seatArg || this.relaySeat;
      this.relayError = '';
      if (code.length < 4) {
        this.relayError = 'Enter the 6-character room code from the host.';
        return;
      }
      try {
        this.relayCode = code;
        this.relaySeat = seat;
        this.relayJoining = true;
        joinRelayRoom(code, seat);
      } catch (error) {
        this.relayJoining = false;
        this.relayError = error.message || 'Could not join room';
      }
    },
    resync() {
      resyncRelay();
    },
    cancelRelay() {
      this.relayJoining = false;
      leaveGame();
    },
    async join() {
      this.busy = true;
      this.error = '';
      try {
        this.answer = await joinWithInvite(this.invite, { online: this.online });
        this.armWaitTimer();
      } catch (error) {
        this.error = error.message || 'Could not use that invite';
      } finally {
        this.busy = false;
      }
    },
    onScan(code) {
      this.scanning = false;
      // Recognize cellular room link if scanned with the QR scanner
      const roomMatch = String(code || '').match(/[?&]room=([A-Za-z0-9]+)/i);
      if (roomMatch) {
        const seatMatch = String(code).match(/[?&]seat=([2-4])/i);
        this.joinRelay(roomMatch[1], seatMatch ? Number(seatMatch[1]) : 2);
        return;
      }
      this.invite = code;
      this.error = '';
    },
    cancel() {
      this.clearWaitTimer();
      leaveGame();
      this.answer = '';
    },
  },
};
</script>

<style scoped src="./pair.css"></style>
