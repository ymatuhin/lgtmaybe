<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import { computed, nextTick, onUnmounted, ref, watch } from "vue";

import { formatError, searchDiffText } from "../api/tauri";
import { useI18n } from "../i18n";
import type {
  CompareSource,
  DiffSearchMatch,
  DiffSearchResponse,
} from "../types/ipc";

const props = defineProps<{
  open: boolean;
  repoPath: string;
  source: CompareSource;
  scopePaths: string[] | null;
}>();

const emit = defineEmits<{
  close: [];
  jumpToMatch: [match: DiffSearchMatch];
}>();

const { m } = useI18n();
const inputRef = ref<HTMLInputElement | null>(null);
const resultsListRef = ref<HTMLUListElement | null>(null);
const query = ref("");
const isSearching = ref(false);
const error = ref<string | null>(null);
const response = ref<DiffSearchResponse | null>(null);
const activeIndex = ref(0);
const listExpanded = ref(true);
const hasJumpedForResponse = ref(false);

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let searchSeq = 0;

const scopeKey = computed(() => props.scopePaths?.join("\0") ?? "");

const matches = computed(() => response.value?.matches ?? []);

const highlightedMatches = computed(() =>
  matches.value.map((match) => {
    const start = Math.max(0, Math.min(match.matchStartCol, match.text.length));
    const end = Math.max(start, Math.min(match.matchEndCol, match.text.length));
    return {
      match,
      before: match.text.slice(0, start),
      hit: match.text.slice(start, end),
      after: match.text.slice(end),
    };
  }),
);

function focusInput() {
  void nextTick(() => {
    inputRef.value?.focus();
    inputRef.value?.select();
  });
}

function cancelPendingSearch() {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  searchSeq += 1;
  isSearching.value = false;
}

onUnmounted(() => {
  cancelPendingSearch();
});

watch(
  () => props.open,
  (open) => {
    if (open) {
      focusInput();
      const trimmed = query.value.trim();
      if (trimmed) {
        void runSearch(trimmed);
      }
    } else {
      cancelPendingSearch();
    }
  },
  { immediate: true },
);

watch(
  () => props.repoPath,
  () => {
    cancelPendingSearch();
    query.value = "";
    error.value = null;
    response.value = null;
    activeIndex.value = 0;
    hasJumpedForResponse.value = false;
  },
);

watch(
  () => props.source,
  () => {
    cancelPendingSearch();
    error.value = null;
    response.value = null;
    activeIndex.value = 0;
    hasJumpedForResponse.value = false;
  },
);

watch(
  [query, () => props.repoPath, () => props.source, scopeKey],
  ([q]) => {
    if (!props.open) {
      cancelPendingSearch();
      return;
    }
    if (debounceTimer) clearTimeout(debounceTimer);
    const trimmed = q.trim();
    if (!trimmed) {
      cancelPendingSearch();
      error.value = null;
      response.value = null;
      activeIndex.value = 0;
      hasJumpedForResponse.value = false;
      return;
    }
    debounceTimer = setTimeout(() => {
      if (props.open) {
        void runSearch(trimmed);
      }
    }, 150);
  },
);

async function runSearch(trimmed: string) {
  if (!props.open) return;
  const seq = ++searchSeq;
  isSearching.value = true;
  error.value = null;
  try {
    const res = await searchDiffText(
      props.repoPath,
      props.source,
      trimmed,
      props.scopePaths,
    );
    if (seq !== searchSeq || !props.open) return;
    response.value = res;
    activeIndex.value = 0;
    hasJumpedForResponse.value = false;
  } catch (err) {
    if (seq !== searchSeq || !props.open) return;
    error.value = formatError(err);
    response.value = null;
  } finally {
    if (seq === searchSeq) {
      isSearching.value = false;
    }
  }
}

defineExpose({ focusInput });

watch(activeIndex, () => {
  void nextTick(() => {
    resultsListRef.value
      ?.querySelector<HTMLElement>(".result-item.active")
      ?.scrollIntoView({ block: "nearest" });
  });
});

function stepMatch(delta: 1 | -1) {
  if (matches.value.length === 0) return;
  if (!hasJumpedForResponse.value) {
    hasJumpedForResponse.value = true;
    emit("jumpToMatch", matches.value[activeIndex.value]);
    return;
  }
  activeIndex.value =
    (activeIndex.value + delta + matches.value.length) % matches.value.length;
  emit("jumpToMatch", matches.value[activeIndex.value]);
}

function selectMatch(idx: number) {
  const target = matches.value[idx];
  if (!target) return;
  activeIndex.value = idx;
  hasJumpedForResponse.value = true;
  emit("jumpToMatch", target);
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    event.preventDefault();
    emit("close");
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    stepMatch(event.shiftKey ? -1 : 1);
  }
}
</script>

<template>
  <section
    v-if="open"
    class="diff-search-bar"
    :aria-label="m.diffSearch.sectionAria"
  >
    <div class="search-row">
      <input
        ref="inputRef"
        v-model="query"
        type="search"
        class="search-field mono"
        :placeholder="m.diffSearch.placeholder"
        :aria-label="m.diffSearch.inputAria"
        @keydown="onKeyDown"
      />

      <span v-if="isSearching" class="spinner spinner-sm" aria-hidden="true" />
      <span v-else-if="response" class="search-counter tabular" aria-live="polite">
        <template v-if="matches.length > 0">
          {{ activeIndex + 1 }} / {{ response.totalMatches
          }}{{ response.truncated ? "+" : "" }}
        </template>
        <template v-else>{{ m.diffSearch.zeroMatches }}</template>
      </span>

      <button
        type="button"
        class="btn-subtle nav-btn"
        :disabled="matches.length === 0"
        :title="m.diffSearch.prevMatchTitle"
        :aria-label="m.diffSearch.prevMatchAria"
        @click="stepMatch(-1)"
      >
        <AppIcon name="up" />
      </button>
      <button
        type="button"
        class="btn-subtle nav-btn"
        :disabled="matches.length === 0"
        :title="m.diffSearch.nextMatchTitle"
        :aria-label="m.diffSearch.nextMatchAria"
        @click="stepMatch(1)"
      >
        <AppIcon name="down" />
      </button>
      <button
        v-if="matches.length > 0"
        type="button"
        class="btn-subtle nav-btn"
        :aria-expanded="listExpanded"
        @click="listExpanded = !listExpanded"
      >
        {{ listExpanded ? m.diffSearch.hideList : m.diffSearch.showList }}
      </button>
      <button
        type="button"
        class="nav-btn"
        :aria-label="m.diffSearch.closeAria"
        :title="m.diffSearch.closeTitle"
        @click="emit('close')"
      >
        <AppIcon name="close" />
      </button>
    </div>

    <p v-if="error" class="search-error" role="alert">{{ error }}</p>

    <ul
      v-if="listExpanded && highlightedMatches.length > 0"
      ref="resultsListRef"
      class="search-results"
      :aria-label="m.diffSearch.resultsAria"
    >
      <li
        v-for="(item, idx) in highlightedMatches"
        :key="`${item.match.path}:${item.match.side}:${item.match.lineNumber}:${idx}`"
      >
        <button
          type="button"
          class="result-item"
          :class="{ active: idx === activeIndex }"
          @click="selectMatch(idx)"
        >
          <span class="result-loc mono">
            {{ item.match.path }}:{{ item.match.lineNumber }}
          </span>
          <span class="result-code mono">
            <span>{{ item.before }}</span>
            <mark>{{ item.hit }}</mark>
            <span>{{ item.after }}</span>
          </span>
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.diff-search-bar {
  display: flex;
  flex-direction: column;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-strong);
  flex-shrink: 0;
}

.search-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
}

.search-field {
  flex: 1;
  min-width: 180px;
  height: 28px;
  font-size: 12px;
}

.search-counter {
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.nav-btn {
  min-block-size: 24px;
  padding: 2px 7px;
  font-size: 12px;
}

.search-error {
  margin: 0;
  padding: 4px 12px 8px;
  font-size: 12px;
  color: var(--diff-del-text);
}

.search-results {
  list-style: none;
  margin: 0;
  padding: 4px 8px 6px;
  max-height: 210px;
  overflow: auto;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.result-item {
  width: 100%;
  justify-content: flex-start;
  gap: 10px;
  padding: 4px 8px;
  font-size: 12px;
  text-align: left;
}

.result-item.active {
  background: var(--bg-active);
}

.result-loc {
  color: var(--accent);
  font-size: 11px;
  flex-shrink: 0;
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.result-code {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--text-secondary);
}

.result-code mark {
  background: var(--diff-upd-span);
  color: var(--text-primary);
  border-radius: 2px;
  padding: 0 1px;
}
</style>
