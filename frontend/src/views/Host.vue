<template>
  <div class="pair-page">
    <button class="back" @click="$router.push('/')">← Home</button>
    <h1>Host a game</h1>

    <!-- Not hosting yet: choose what to host -->
    <section v-if="net.role !== 'host'" class="card">
      <div v-if="saved" class="resume">
        <p>
          A game is in progress ({{ saved.playerCount }} players, {{ languageName(saved.language) }}).
        </p>
        <button
          class="primary"
          data-testid="host-relay-resume"
          :disabled="busy"
          @click="start(true, 'relay')"
        >
          Continue with cellular room code (4G/5G)
        </button>
        <button class="secondary" data-testid="host-resume" :disabled="busy" @click="start(true, 'webrtc')">
          Continue it
        </button>
        <p class="or">or start a new one</p>
      </div>

      <label class="field">Language</label>
      <div class="choices">
        <button
          v-for="lang in languages"
          :key="lang.id"
          class="choice"
          :class="{ active: setup.language === lang.id }"
          @click="setup.language = lang.id"
        >
          {{ lang.code }} {{ lang.label }}
        </button>
      </div>

      <template v-if="setup.language !== 'slovenian' && availableEnglishIds.length > 0">
        <label class="field">English dictionaries (any checked list counts)</label>
        <div class="choices">
          <button
            v-for="id in availableEnglishIds"
            :key="id"
            type="button"
            class="choice"
            :class="{ active: Boolean(englishDicts[id]) }"
            :data-testid="`host-dict-${id}`"
            @click="toggleHostDict(id)"
          >
            {{ dictLabel(id) }}
          </button>
        </div>
      </template>

      <label class="field">Players</label>
      <div class="choices">
        <button
          v-for="n in [2, 3, 4]"
          :key="n"
          class="choice"
          :class="{ active: setup.playerCount === n }"
          @click="setup.playerCount = n"
        >
          {{ n }}
        </button>
      </div>

      <label class="check">
        <input type="checkbox" v-model="setup.funMode" data-testid="host-fun-mode" />
        <span>
          Beach fun bonuses ({{
            setup.language === 'english'
              ? '+10 beach words'
              : '+5/+15 Šumnik Č/Š/Ž & +10 Poletna beseda'
          }})
        </span>
      </label>

      <label class="check">
        <input type="checkbox" v-model="setup.friendlyRules" data-testid="host-friendly-rules" />
        <span>Friendly rules (typos stay on board, allow words by agreement, 6 passes to end)</span>
      </label>

      <label class="check">
        <input type="checkbox" v-model="setup.online" />
        <span>Offline QR across different networks (STUN)</span>
      </label>

      <button
        class="primary"
        data-testid="host-relay-start"
        :disabled="busy"
        @click="start(false, 'relay')"
      >
        Host with cellular room code (4G/5G)
      </button>
      <p class="hint">
        Works across 4G/5G cellular with a 6-character code and auto-syncs after screen lock.
      </p>

      <button
        class="secondary"
        data-testid="host-start"
        :disabled="busy"
        @click="start(false, 'webrtc')"
      >
        Start hosting
      </button>
      <p class="hint">Offline two-way QR pairing (same Wi-Fi or hotspot, zero internet).</p>

      <p v-if="error" class="error" data-testid="host-error">{{ error }}</p>
      <button class="secondary" @click="$router.push('/words')">
        Settings &amp; word lists (import CSW21 / NWL2023)
      </button>
    </section>

    <!-- Hosting via Cellular Room Code (encrypted WSS MQTT relay) -->
    <template v-else-if="net.transport === 'relay'">
      <section class="card">
        <div class="room-code-box">
          <span class="room-code-label">CELLULAR ROOM CODE</span>
          <span class="room-code-value" data-testid="relay-room-code">{{ formattedRoom }}</span>
          <p class="ok" v-if="net.relayStatus === 'connected'">
            ✓ Encrypted relay live ({{ net.relayBrokers }}/{{ net.relayTotal }} servers)
          </p>
          <p class="warn" v-else-if="net.relayStatus === 'offline'">
            Offline — waiting for cellular data
          </p>
          <p class="hint" v-else>Connecting to cellular relays…</p>
        </div>

        <div v-if="guestSeats.length > 1" class="choices">
          <button
            v-for="seat in guestSeats"
            :key="seat"
            class="choice"
            :class="{ active: relayInviteSeat === seat }"
            @click="relayInviteSeat = seat"
          >
            Player {{ seat }}{{ status(seat) === 'open' ? ' ✓' : '' }}
          </button>
        </div>

        <p v-if="status(relayInviteSeat) === 'open'" class="ok" data-testid="relay-seat-connected">
          ✓ Player {{ relayInviteSeat }} joined the room
        </p>

        <SignalBox
          :text="relayInviteLink"
          :link="relayInviteLink"
          :label="`Player ${relayInviteSeat} scans this QR, opens the link, or enters code ${formattedRoom} in Join`"
          share-title="Join Beach Scrabble"
        />

        <button class="secondary" @click="resync">Resync room</button>
        <button class="secondary" @click="$router.push('/words')">
          Settings &amp; word lists
        </button>
      </section>

      <div class="footer">
        <button class="primary" @click="$router.push('/rack/1')">Open my rack (Player 1)</button>
        <button class="link" @click="stop">Stop hosting</button>
      </div>
    </template>

    <!-- Hosting via offline WebRTC QR: one card per guest seat -->
    <template v-else>
      <p class="hint">
        This device hosts as Player 1. Invite each other player below; the invite works by QR code,
        link or copy &amp; paste.
      </p>

      <section
        v-for="seat in guestSeats"
        :key="seat"
        class="card"
        :data-testid="`host-seat-${seat}`"
      >
        <h2>Player {{ seat }}</h2>
        <p v-if="status(seat) === 'open'" class="ok" data-testid="host-seat-status">✓ Connected</p>

        <template v-else>
          <p v-if="status(seat) === 'closed'" class="warn" data-testid="host-seat-status">
            Connection lost. Invite again to reconnect.
          </p>

          <button
            v-if="!ui[seat]?.token"
            class="primary"
            data-testid="host-invite-btn"
            :disabled="ui[seat]?.busy"
            @click="invite(seat)"
          >
            {{ ui[seat]?.busy ? 'Preparing…' : `Invite player ${seat}` }}
          </button>

          <template v-else>
            <p v-if="status(seat) === 'connecting'" class="hint">
              Connecting… waiting for the guest's phone.
            </p>
            <SignalBox
              :text="ui[seat].token"
              :link="ui[seat].link"
              :label="`1. Player ${seat} opens the app and scans this, or you send them the link`"
            />
            <label class="field">2. Scan their answer, or paste it here</label>
            <button class="secondary" data-testid="host-scan-btn" @click="scanning = seat">
              Scan their answer
            </button>
            <textarea
              v-model="ui[seat].answer"
              rows="3"
              class="paste"
              data-testid="host-answer"
              placeholder="OXY1…"
              aria-label="Answer from the other player"
            ></textarea>
            <button
              class="primary"
              data-testid="host-connect"
              :disabled="!ui[seat].answer || ui[seat].connecting"
              @click="connect(seat)"
            >
              {{ ui[seat].connecting ? 'Connecting…' : 'Connect' }}
            </button>
            <button class="link" @click="reset(seat)">Start over</button>
          </template>
          <p v-if="ui[seat]?.error" class="error" data-testid="host-seat-error">
            {{ ui[seat].error }}
          </p>
        </template>
      </section>

      <div class="footer">
        <button class="primary" @click="$router.push('/rack/1')">Open my rack (Player 1)</button>
        <button class="link" @click="stop">Stop hosting</button>
      </div>
    </template>
    <QrScanner
      v-if="scanning"
      title="Scan the other player's answer"
      @scan="onScan"
      @cancel="scanning = null"
    />
  </div>
</template>

<script>
import QrScanner from '../components/QrScanner.vue';
import SignalBox from '../components/SignalBox.vue';
import {
  net,
  startHosting,
  startRelayHosting,
  stopHosting,
  hostInvite,
  hostAcceptAnswer,
  resyncRelay,
  lastRelayHostRoom,
} from '../net/session';
import { formatRoomCode } from '../net/relaySession';
import { getBackend } from '../net/api';
import { ENGLISH_IDS, DICTIONARY_LABELS } from '../shared/dictionary';
import { appUrl } from '../utils/url';

const ENGLISH_PREF_KEY = 'oxyphenbutazone_english_dicts_v1';

function readEnglishPref() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(ENGLISH_PREF_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.filter((id) => ENGLISH_IDS.includes(id));
    return valid.length ? valid : null;
  } catch {
    return null;
  }
}

function saveEnglishPref(dictMap) {
  try {
    if (typeof localStorage === 'undefined') return;
    const chosen = ENGLISH_IDS.filter((id) => dictMap[id]);
    if (chosen.length) localStorage.setItem(ENGLISH_PREF_KEY, JSON.stringify(chosen));
  } catch {
    /* ignore */
  }
}

export default {
  name: 'Host',
  components: { SignalBox, QrScanner },
  data() {
    return {
      net,
      setup: {
        language: 'english',
        playerCount: 2,
        online: false,
        funMode: false,
        friendlyRules: false,
      },
      languages: [
        { id: 'english', code: 'EN', label: 'English' },
        { id: 'slovenian', code: 'SL', label: 'Slovenščina' },
        { id: 'bilingual', code: 'BI', label: 'EN + SL' },
      ],
      saved: null,
      playerCount: 2,
      relayInviteSeat: 2,
      busy: false,
      error: '',
      ui: {},
      scanning: null,
      availableEnglishIds: [],
      englishDicts: {},
    };
  },
  computed: {
    guestSeats() {
      return Array.from({ length: this.playerCount - 1 }, (_, i) => i + 2);
    },
    formattedRoom() {
      return formatRoomCode(this.net.room || '');
    },
    relayInviteLink() {
      return appUrl(`/join?room=${encodeURIComponent(this.net.room || '')}&seat=${this.relayInviteSeat}`);
    },
  },
  async created() {
    try {
      const state = await (await fetch('/api/game-state')).json();
      this.playerCount = state.playerCount;
      const moves = [1, 2, 3, 4].some((i) => state[`player${i}`]?.history?.length);
      if (moves && !state.gameOver) {
        this.saved = { playerCount: state.playerCount, language: state.language };
      }
      if (!this.saved) this.setup.language = state.language;
      await this.loadEnglishDicts(state.dictionaries);
    } catch {
      /* no game yet */
    }
  },
  methods: {
    dictLabel(id) {
      return DICTIONARY_LABELS[id] || id.toUpperCase();
    },
    async loadEnglishDicts(currentDicts) {
      const backend = getBackend();
      if (!backend?.listStatus) return;
      const status = await backend.listStatus();
      const avail = ENGLISH_IDS.filter((id) => status?.[id]?.imported || status?.[id]?.shipped);
      this.availableEnglishIds = avail;
      const pref = readEnglishPref()?.filter((id) => avail.includes(id));
      const activeFromState = ENGLISH_IDS.filter((id) => currentDicts?.[id] && avail.includes(id));
      const chosen = activeFromState.length ? activeFromState : pref?.length ? pref : avail.slice(0, 1);
      this.englishDicts = Object.fromEntries(avail.map((id) => [id, chosen.includes(id)]));
    },
    async toggleHostDict(id) {
      const next = { ...this.englishDicts, [id]: !this.englishDicts[id] };
      if (!this.availableEnglishIds.some((k) => next[k])) return; // keep at least one English list selected
      this.englishDicts = next;
      saveEnglishPref(next);
      const backend = getBackend();
      if (backend?.dispatch) {
        const state = await backend.getState();
        const dicts = {
          ...(state?.dictionaries || {}),
          ...Object.fromEntries(ENGLISH_IDS.map((k) => [k, Boolean(next[k])])),
        };
        await backend.dispatch({ type: 'update-dictionary', dictionaries: dicts });
      }
    },
    languageName(lang) {
      if (lang === 'slovenian') return 'Slovenščina';
      if (lang === 'bilingual') return 'Bilingual EN + SL';
      return 'English';
    },
    status(seat) {
      return this.net.seats[seat];
    },
    async start(keepGame, transport = 'webrtc') {
      this.busy = true;
      this.error = '';
      try {
        if (!keepGame) {
          const result = await (
            await fetch('/api/action', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                type: 'restart',
                playerCount: this.setup.playerCount,
                language: this.setup.language,
                funMode: this.setup.funMode,
                friendlyRules: this.setup.friendlyRules,
              }),
            })
          ).json();
          if (!result.success) throw new Error(result.error || 'Could not start a game');
          if (
            (this.setup.language === 'english' || this.setup.language === 'bilingual') &&
            this.availableEnglishIds.some((id) => this.englishDicts[id])
          ) {
            const dicts = {
              ...(result.gameState?.dictionaries || {}),
              ...Object.fromEntries(ENGLISH_IDS.map((id) => [id, Boolean(this.englishDicts[id])])),
              slovenian: this.setup.language === 'bilingual',
            };
            await fetch('/api/action', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ type: 'update-dictionary', dictionaries: dicts }),
            });
          }
          this.playerCount = this.setup.playerCount;
        }
        if (transport === 'relay') {
          const reuseRoom = keepGame ? lastRelayHostRoom() : null;
          startRelayHosting({ roomCode: reuseRoom });
          this.relayInviteSeat = 2;
        } else {
          startHosting({ online: this.setup.online });
        }
        this.ui = {};
      } catch (error) {
        this.error = error.message;
      } finally {
        this.busy = false;
      }
    },
    resync() {
      resyncRelay();
    },
    async invite(seat) {
      this.ui[seat] = { busy: true };
      try {
        const token = await hostInvite(seat);
        this.ui[seat] = { token, link: appUrl(`/join?c=${token}`), answer: '', error: '' };
      } catch (error) {
        this.ui[seat] = { error: error.message };
      }
    },
    async connect(seat) {
      const entry = this.ui[seat];
      if (!entry?.answer || entry.connecting) return;
      entry.connecting = true;
      entry.error = '';
      try {
        await hostAcceptAnswer(entry.answer);
      } catch (error) {
        entry.error = this.friendlyConnectError(error);
      } finally {
        entry.connecting = false;
      }
    },
    friendlyConnectError(error) {
      const message = error?.message || 'Could not connect';
      if (/wrong state|stable|InvalidState/i.test(message)) {
        return 'That answer was already applied, still connecting. Wait a moment for “✓ Connected”.';
      }
      return message;
    },
    onScan(code) {
      const seat = this.scanning;
      this.scanning = null;
      if (!seat || !this.ui[seat]?.token) return;
      this.ui[seat].answer = code;
      this.connect(seat);
    },
    reset(seat) {
      this.ui[seat] = {};
    },
    stop() {
      stopHosting();
      this.ui = {};
    },
  },
};
</script>

<style scoped src="./pair.css"></style>
