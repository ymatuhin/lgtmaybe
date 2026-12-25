<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import { computed, nextTick, ref, watch } from "vue";

import { useModalDialog } from "../composables/useModalDialog";
import { useI18n } from "../i18n";
import type { DiffFileEntry } from "../types/ipc";
import { fuzzyScore } from "../utils/fuzzyMatch";

const props = defineProps<{
  open: boolean;
  mode: "search" | "shortcuts";
  entries: DiffFileEntry[];
}>();

const emit = defineEmits<{
  close: [];
  selectFile: [path: string];
  selectSymbol: [
    path: string,
    line: number | null,
    side: "before" | "after" | null,
  ];
}>();

type QuickMatchItem =
  | {
      kind: "file";
      key: string;
      path: string;
      additions: number;
      deletions: number;
    }
  | {
      kind: "symbol";
      key: string;
      path: string;
      symbolName: string;
      symbolKind: string;
      line: number | null;
      side: "before" | "after" | null;
    };

const { m } = useI18n();
const dialogRef = ref<HTMLDialogElement | null>(null);
const inputRef = ref<HTMLInputElement | null>(null);
const listRef = ref<HTMLUListElement | null>(null);
const query = ref("");
const activeIndex = ref(0);

const matches = computed<QuickMatchItem[]>(() => {
  const q = query.value.trim();
  if (!q) {
    return props.entries.slice(0, 40).map((e) => ({
      kind: "file",
      key: `file:${e.path}`,
      path: e.path,
      additions: e.additions,
      deletions: e.deletions,
    }));
  }

  const scored: Array<{
    item: QuickMatchItem;
    score: number;
    kindRank: number;
    order: number;
  }> = [];
  let order = 0;

  for (const e of props.entries) {
    const fileScore = fuzzyScore(e.path, q);
    if (fileScore != null) {
      scored.push({
        item: {
          kind: "file",
          key: `file:${e.path}`,
          path: e.path,
          additions: e.additions,
          deletions: e.deletions,
        },
        score: fileScore,
        kindRank: 0,
        order: order++,
      });
    }
    const queryTokens = q.split(/\s+/).filter(Boolean);
    for (const def of e.changedDefinitions) {
      const nameScore = fuzzyScore(def.name, q);
      const qualScore = fuzzyScore(def.qualifiedName, q);
      let symScore =
        nameScore != null && qualScore != null
          ? Math.max(nameScore, qualScore)
          : (nameScore ?? qualScore);
      if (
        symScore == null &&
        queryTokens.length > 1 &&
        queryTokens.some(
          (tok) =>
            fuzzyScore(def.name, tok) != null ||
            fuzzyScore(def.qualifiedName, tok) != null,
        )
      ) {
        const combined = fuzzyScore(`${def.qualifiedName || def.name} ${e.path}`, q);
        if (combined != null) {
          symScore = combined - 40;
        }
      }
      if (symScore != null) {
        scored.push({
          item: {
            kind: "symbol",
            key: `sym:${e.path}:${def.qualifiedName}:${def.line ?? 0}`,
            path: e.path,
            symbolName: def.qualifiedName || def.name,
            symbolKind: def.kind,
            line: def.line ?? null,
            side: def.side ?? "after",
          },
          score: symScore,
          kindRank: 1,
          order: order++,
        });
      }
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score || a.kindRank - b.kindRank || a.order - b.order,
  );
  return scored.slice(0, 40).map((entry) => entry.item);
});

watch(query, () => {
  activeIndex.value = 0;
});

watch(
  () => props.mode,
  (mode) => {
    if (props.open && mode === "search") {
      query.value = "";
      activeIndex.value = 0;
      void nextTick(() => {
        inputRef.value?.focus();
      });
    }
  },
);

watch(activeIndex, () => {
  void nextTick(() => {
    listRef.value
      ?.querySelector<HTMLElement>(".quick-item.active")
      ?.scrollIntoView({ block: "nearest" });
  });
});

const { onDialogClick } = useModalDialog(
  dialogRef,
  () => props.open,
  () => {
    query.value = "";
    activeIndex.value = 0;
    queueMicrotask(() => {
      if (props.mode === "search") inputRef.value?.focus();
    });
  },
);

function choose(item: QuickMatchItem) {
  if (item.kind === "symbol") {
    emit("selectSymbol", item.path, item.line, item.side);
  } else {
    emit("selectFile", item.path);
  }
  emit("close");
}

function onInputKeyDown(event: KeyboardEvent) {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    if (matches.value.length > 0) {
      activeIndex.value = (activeIndex.value + 1) % matches.value.length;
    }
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    if (matches.value.length > 0) {
      activeIndex.value =
        (activeIndex.value - 1 + matches.value.length) % matches.value.length;
    }
  } else if (event.key === "Enter") {
    event.preventDefault();
    const target = matches.value[activeIndex.value];
    if (target) choose(target);
  }
}

const shortcuts = computed(() => m.value.quickSearch.shortcuts);
</script>

<template>
  <dialog
    ref="dialogRef"
    :aria-labelledby="mode === 'search' ? 'quick-search-title' : 'shortcuts-title'"
    closedby="any"
    class="compact-dialog"
    @close="emit('close')"
    @click="onDialogClick($event, () => emit('close'))"
  >
    <template v-if="mode === 'search'">
      <header class="dialog-header">
        <h1 id="quick-search-title">{{ m.quickSearch.searchTitle }}</h1>
        <button type="button" :aria-label="m.common.close" @click="emit('close')"><AppIcon name="close" /></button>
      </header>
      <div class="dialog-body search-body">
        <input
          ref="inputRef"
          v-model="query"
          type="search"
          class="quick-input mono"
          :placeholder="m.quickSearch.searchPlaceholder"
          :aria-label="m.quickSearch.searchPlaceholder"
          @keydown="onInputKeyDown"
        />
        <ul ref="listRef" class="quick-list">
          <li v-for="(item, idx) in matches" :key="item.key">
            <button
              type="button"
              class="quick-item"
              :class="{ active: idx === activeIndex }"
              @pointerenter="activeIndex = idx"
              @click="choose(item)"
            >
              <template v-if="item.kind === 'file'">
                <span class="mono">{{ item.path }}</span>
                <span class="quick-stats mono">
                  <span class="stat-add">+{{ item.additions }}</span>
                  <span class="stat-del">-{{ item.deletions }}</span>
                </span>
              </template>
              <template v-else>
                <span class="quick-symbol">
                  <span class="badge">{{ item.symbolKind }}</span>
                  <span class="mono">{{ item.symbolName }}</span>
                </span>
                <span class="quick-symbol-path mono">
                  {{ item.path }}{{ item.line != null ? `:${item.line}` : "" }}
                </span>
              </template>
            </button>
          </li>
          <li v-if="matches.length === 0" class="quick-empty">
            {{ m.quickSearch.nothingFound }}
          </li>
        </ul>
      </div>
    </template>

    <template v-else>
      <header class="dialog-header">
        <h1 id="shortcuts-title">{{ m.quickSearch.shortcutsTitle }}</h1>
        <button type="button" :aria-label="m.common.close" @click="emit('close')"><AppIcon name="close" /></button>
      </header>
      <div class="dialog-body">
        <dl class="shortcuts-list">
          <div v-for="item in shortcuts" :key="item.keys" class="shortcut-row">
            <dt><kbd class="mono">{{ item.keys }}</kbd></dt>
            <dd>{{ item.desc }}</dd>
          </div>
        </dl>
      </div>
    </template>
  </dialog>
</template>

<style scoped>
.compact-dialog {
  width: 520px;
}

.search-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.quick-input {
  width: 100%;
  height: 34px;
}

.quick-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 340px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.quick-item {
  width: 100%;
  justify-content: space-between;
  padding: 6px 8px;
  font-size: 12px;
}

.quick-item.active {
  background: var(--bg-active);
}

.quick-stats {
  display: inline-flex;
  gap: 6px;
  font-size: 11px;
}

.quick-symbol {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.quick-symbol-path {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.quick-empty {
  padding: 16px;
  text-align: center;
  color: var(--text-muted);
}

.shortcuts-list {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 0;
  border-bottom: 1px solid var(--border-subtle);
}

.shortcut-row dd {
  margin: 0;
  color: var(--text-secondary);
}

kbd {
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  font-size: 12px;
}
</style>
