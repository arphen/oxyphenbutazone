<template>
  <div v-if="visible" class="conn-badge" data-testid="conn-badge" :class="tone" role="status">
    <span>{{ text }}</span>
    <button
      v-if="showResync"
      type="button"
      class="conn-link conn-btn"
      data-testid="conn-resync"
      @click="resync"
    >
      Sync
    </button>
    <router-link v-if="action" :to="action.to" class="conn-link" data-testid="conn-action">{{
      action.label
    }}</router-link>
  </div>
</template>

<script>
import { net, resyncRelay } from '../net/session';
import { formatRoomCode } from '../net/relaySession';

export default {
  name: 'ConnectionBadge',
  computed: {
    visible() {
      return net.role !== 'none';
    },
    isRelay() {
      return net.transport === 'relay';
    },
    showResync() {
      return this.isRelay;
    },
    connected() {
      return Object.values(net.seats).filter((s) => s === 'open').length;
    },
    tone() {
      if (this.isRelay) {
        if (net.relayStatus === 'offline' || net.guestStatus === 'closed') return 'bad';
        if (net.relayStatus === 'connected' && (net.role === 'host' || net.guestStatus === 'open'))
          return 'ok';
        return 'wait';
      }
      if (net.role === 'guest')
        return net.guestStatus === 'open' ? 'ok' : net.guestStatus === 'closed' ? 'bad' : 'wait';
      return this.connected > 0 ? 'ok' : 'wait';
    },
    text() {
      if (this.isRelay) {
        const room = formatRoomCode(net.room || '');
        if (net.role === 'guest') {
          if (net.relayStatus === 'offline') return `Room ${room} · Offline`;
          if (net.guestStatus === 'open') return `Room ${room} · Player ${net.seat}`;
          return `Room ${room} · Connecting…`;
        }
        if (net.relayStatus === 'offline') return `Room ${room} · Offline`;
        const live = net.relayBrokers > 0 ? 'Live' : 'Connecting…';
        return `Room ${room} · ${live}`;
      }
      if (net.role === 'guest') {
        if (net.guestStatus === 'open') return `Connected · Player ${net.seat}`;
        if (net.guestStatus === 'closed') return 'Connection to host lost';
        return 'Connecting…';
      }
      const lost = Object.values(net.seats).filter((s) => s === 'closed').length;
      return `Hosting · ${this.connected} connected${lost ? ` · ${lost} lost` : ''}`;
    },
    action() {
      if (net.role === 'guest' && net.guestStatus === 'closed')
        return { to: '/join', label: 'Rejoin' };
      if (net.role === 'host') return { to: '/host', label: this.isRelay ? 'Room' : 'Players' };
      return null;
    },
  },
  methods: {
    resync() {
      resyncRelay();
    },
  },
};
</script>

<style scoped>
.conn-badge {
  position: fixed;
  top: max(8px, env(safe-area-inset-top));
  left: 50%;
  transform: translateX(-50%);
  z-index: 2000;
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 6px 14px;
  border-radius: var(--radius-pill, 999px);
  font-size: 13px;
  color: var(--ink, #fff);
  /* Matte: a 13px status pill spends no blur from the budget (R10). */
  background: var(--surface-3, rgba(15, 23, 42, 0.92));
  border: 1px solid var(--glass-edge, rgba(255, 255, 255, 0.2));
  box-shadow:
    inset 0 1px 0 var(--surface-glint, transparent),
    var(--shadow-sm, none);
}
.conn-badge.ok {
  border-color: var(--success-edge, #22c55e);
}
.conn-badge.wait {
  border-color: var(--warn-edge, #f59e0b);
}
.conn-badge.bad {
  border-color: var(--danger-edge, #ef4444);
}
.conn-link {
  color: var(--accent, #93c5fd);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.conn-btn {
  background: none;
  border: none;
  padding: 0;
  font: inherit;
  cursor: pointer;
}
</style>
