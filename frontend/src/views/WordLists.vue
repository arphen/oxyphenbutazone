<template>
  <div class="pair-page">
    <button class="back" @click="goBack">← Back</button>
    <h1>Word lists &amp; settings</h1>

    <p v-if="!backend" class="hint">
      The word lists are managed by the laptop host in this mode, so there is nothing to import
      here.
    </p>

    <template v-else>
      <p class="hint">
        Some lists cannot be shared with this site, so you can import your own copy from a file on
        this device. Imported files stay on this device only: they are never uploaded, and the
        installed offline app remembers them. You can also drag a `.txt` file onto a list below.
      </p>
      <p v-if="status && !persistent && hasImported" class="warn">
        This browser is not saving data (private browsing?), so imported lists will be forgotten
        when you close the app.
      </p>

      <section v-if="availableEnglishIds.length > 1 && selection" class="card" data-testid="english-union-card">
        <h2>English dictionaries in play</h2>
        <p class="detail">
          Combine lists so a word counts if it appears in any checked English list. Changes save
          automatically — just tap Back when done.
        </p>
        <p v-if="activeEnglishSummary" class="status ok" data-testid="active-english-summary">
          Active now: {{ activeEnglishSummary }}
        </p>
        <label v-for="id in availableEnglishIds" :key="id" class="check">
          <input
            type="checkbox"
            :checked="Boolean(selection[id])"
            :disabled="updatingSelection || (Boolean(selection[id]) && selectedEnglishCount <= 1)"
            @change="toggleEnglishList(id, $event.target.checked)"
          />
          <span>{{ labelOf(id) }}</span>
        </label>
        <button
          class="secondary"
          data-testid="combine-english-btn"
          :disabled="updatingSelection || allEnglishSelected"
          @click="combineAllEnglish"
        >
          {{ allEnglishSelected ? 'All installed English lists combined' : 'Combine all installed English lists' }}
        </button>
        <p v-if="selectionMessage" class="ok" role="status">{{ selectionMessage }}</p>
      </section>

      <section
        v-for="list in lists"
        :key="list.id"
        class="card"
        :class="{ dragover: dragging[list.id] }"
        :data-list="list.id"
        @dragover.prevent="dragging = { ...dragging, [list.id]: true }"
        @dragleave="dragging = { ...dragging, [list.id]: false }"
        @drop.prevent="onDrop(list.id, $event)"
      >
        <h2>{{ list.label }}</h2>
        <p class="detail">{{ list.detail }}</p>

        <p class="status" data-testid="word-status" :class="statusOf(list.id).kind">
          {{ statusOf(list.id).text
          }}<template v-if="loadedCount(list.id)">
            · {{ loadedCount(list.id).toLocaleString('en') }} words</template
          >
        </p>

        <input
          :ref="(el) => (inputs[list.id] = el)"
          type="file"
          accept=".txt,text/plain"
          class="file"
          data-testid="word-import"
          :data-list="list.id"
          :aria-label="`Import ${list.label} from a file`"
          @change="onFile(list.id, $event)"
        />
        <button class="secondary" :disabled="busy[list.id]" @click="inputs[list.id]?.click()">
          {{ busy[list.id] ? 'Importing…' : 'Import from file' }}
        </button>

        <template v-if="isImported(list.id)">
          <button
            v-if="confirming !== list.id"
            class="link"
            :disabled="busy[list.id]"
            @click="confirming = list.id"
          >
            Remove
          </button>
          <div v-else class="confirm">
            <span>Remove the imported {{ list.label }} from this device?</span>
            <button class="link" @click="remove(list.id)">Yes, remove</button>
            <button class="link" @click="confirming = null">Cancel</button>
          </div>
        </template>

        <p
          v-if="messages[list.id]"
          :class="messages[list.id].type === 'ok' ? 'ok' : 'error'"
          role="status"
        >
          {{ messages[list.id].text }}
        </p>
      </section>
    </template>
  </div>
</template>

<script>
import { getBackend } from '../net/api';
import { ENGLISH_IDS, DICTIONARY_LABELS } from '../shared/dictionary';
import { MAX_LIST_BYTES } from '../shared/wordlist';

const ENGLISH_PREF_KEY = 'oxyphenbutazone_english_dicts_v1';

function saveEnglishPref(selection) {
  try {
    if (typeof localStorage === 'undefined' || !selection) return;
    const chosen = ENGLISH_IDS.filter((id) => selection[id]);
    if (chosen.length) localStorage.setItem(ENGLISH_PREF_KEY, JSON.stringify(chosen));
  } catch {
    /* ignore storage errors */
  }
}

const LISTS = [
  {
    id: 'csw21',
    label: 'CSW21',
    detail: 'Collins word list 2021 (UK and international tournament play).',
  },
  {
    id: 'nwl2023',
    label: 'NWL2023',
    detail: 'NASPA Word List 2023 (North American tournament play).',
  },
  { id: 'enable', label: 'ENABLE (open list)', detail: 'A free word list, built in.' },
  {
    id: 'friendly',
    label: 'Friendly (casual shorts)',
    detail:
      'Built in: 2–3 letter words for between-friends play. New English games use ENABLE + Friendly together.',
  },
  { id: 'slovenian', label: 'Slovenian', detail: 'For games with Slovenian tiles, built in.' },
];

export default {
  name: 'WordLists',
  data() {
    return {
      backend: getBackend(),
      lists: LISTS,
      status: null,
      inputs: {},
      busy: {},
      messages: {},
      confirming: null,
      dragging: {},
      selection: null,
      updatingSelection: false,
      selectionMessage: '',
    };
  },
  computed: {
    persistent() {
      return this.status ? Object.values(this.status).every((entry) => entry.persistent) : true;
    },
    hasImported() {
      return this.status ? Object.values(this.status).some((entry) => entry.imported) : false;
    },
    availableEnglishIds() {
      if (!this.status) return [];
      return ENGLISH_IDS.filter((id) => this.status[id]?.imported || this.status[id]?.shipped);
    },
    selectedEnglishCount() {
      if (!this.selection) return 0;
      return this.availableEnglishIds.filter((id) => this.selection[id]).length;
    },
    allEnglishSelected() {
      return (
        this.availableEnglishIds.length > 0 &&
        this.availableEnglishIds.every((id) => Boolean(this.selection?.[id]))
      );
    },
    activeEnglishSummary() {
      if (!this.selection) return '';
      const active = this.availableEnglishIds.filter((id) => this.selection[id]);
      return active.map((id) => DICTIONARY_LABELS[id] || id.toUpperCase()).join(' + ');
    },
  },
  async created() {
    await this.refresh();
  },
  methods: {
    goBack() {
      if (typeof window !== 'undefined' && window.history.length > 1) {
        this.$router.back();
      } else {
        this.$router.push('/');
      }
    },
    labelOf(id) {
      return LISTS.find((l) => l.id === id)?.label || id.toUpperCase();
    },
    async refresh() {
      if (this.backend?.listStatus) this.status = await this.backend.listStatus();
      if (this.backend?.getState) {
        const state = await this.backend.getState();
        this.selection = state?.dictionaries ? { ...state.dictionaries } : null;
      }
    },
    async applySelection(next) {
      if (!this.backend?.dispatch) return;
      this.updatingSelection = true;
      this.selectionMessage = '';
      try {
        const res = await this.backend.dispatch({ type: 'update-dictionary', dictionaries: next });
        if (res?.gameState?.dictionaries) {
          this.selection = { ...res.gameState.dictionaries };
          saveEnglishPref(this.selection);
          const names = ENGLISH_IDS.filter((id) => this.selection[id])
            .map((id) => DICTIONARY_LABELS[id] || id.toUpperCase())
            .join(' + ');
          this.selectionMessage = names
            ? `Saved (${names}) — applies immediately.`
            : res.gameState.message || 'Dictionaries updated.';
        }
      } finally {
        this.updatingSelection = false;
        await this.refresh();
      }
    },
    async toggleEnglishList(id, checked) {
      if (!this.selection) return;
      const next = { ...this.selection, [id]: checked };
      await this.applySelection(next);
    },
    async combineAllEnglish() {
      if (!this.selection) return;
      const next = { ...this.selection };
      for (const id of this.availableEnglishIds) next[id] = true;
      await this.applySelection(next);
    },
    isImported(id) {
      return Boolean(this.status?.[id]?.imported);
    },
    loadedCount(id) {
      const entry = this.status?.[id];
      return entry?.loaded ? entry.count : 0;
    },
    statusOf(id) {
      const entry = this.status?.[id];
      if (!entry) return { kind: 'pending', text: 'Checking…' };
      if (entry.imported)
        return {
          kind: 'ok',
          text: entry.shipped ? 'Imported (replaces the built-in copy)' : 'Imported',
        };
      if (entry.shipped) return { kind: 'ok', text: 'Built in' };
      return { kind: 'missing', text: 'Not installed' };
    },
    async onFile(id, event) {
      const input = event.target;
      const file = input.files?.[0];
      input.value = ''; // so choosing the same file again still fires a change
      if (!file) return;
      await this.importFile(id, file);
    },
    async onDrop(id, event) {
      this.dragging = { ...this.dragging, [id]: false };
      const file = event.dataTransfer?.files?.[0];
      if (!file) return;
      await this.importFile(id, file);
    },
    async importFile(id, file) {
      this.messages = { ...this.messages, [id]: null };
      this.busy = { ...this.busy, [id]: true };
      try {
        if (file.size > MAX_LIST_BYTES) {
          this.setMessage(
            id,
            'error',
            `That file is too big for a word list (the limit is ${Math.round(MAX_LIST_BYTES / (1024 * 1024))} MB).`
          );
          return;
        }
        const text = await file.text();
        await new Promise((resolve) => setTimeout(resolve, 0)); // let "Importing…" paint before the heavy work
        const result = await this.backend.importList(id, text, file.name);
        if (result.ok) {
          const skipped = result.skipped
            ? ` (${result.skipped} lines that were not words were skipped)`
            : '';
          this.setMessage(
            id,
            'ok',
            `Imported ${result.count.toLocaleString('en')} words${skipped}.`
          );
          try {
            await navigator.storage?.persist?.(); // ask the browser not to evict it when space runs low
          } catch {
            /* not supported */
          }
        } else {
          this.setMessage(id, 'error', result.error);
        }
      } catch {
        this.setMessage(id, 'error', 'Could not read that file.');
      } finally {
        this.busy = { ...this.busy, [id]: false };
        await this.refresh();
      }
    },
    async remove(id) {
      this.confirming = null;
      this.busy = { ...this.busy, [id]: true };
      try {
        const result = await this.backend.removeList(id);
        this.setMessage(
          id,
          result.ok ? 'ok' : 'error',
          result.ok ? 'Removed from this device.' : result.error
        );
      } catch (error) {
        this.setMessage(id, 'error', error.message || 'Could not remove the list.');
      } finally {
        this.busy = { ...this.busy, [id]: false };
        await this.refresh();
      }
    },
    setMessage(id, type, text) {
      this.messages = { ...this.messages, [id]: { type, text } };
    },
  },
};
</script>

<style scoped src="./pair.css"></style>
<style scoped>
.detail {
  margin: 0;
  color: var(--ink-muted);
  font-size: 14px;
}
.status {
  margin: 0;
  font-weight: 600;
}
.status.ok {
  color: var(--success);
}
.status.missing {
  color: var(--warn);
}
.status.pending {
  color: var(--ink-muted);
}
.file {
  display: none;
}
.card.dragover {
  outline: 2px dashed var(--accent-edge);
  outline-offset: 4px;
}
.confirm {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  align-items: center;
  font-size: 14px;
  color: var(--ink-muted);
}
.hint {
  text-align: left;
  margin-bottom: 14px;
}
</style>
