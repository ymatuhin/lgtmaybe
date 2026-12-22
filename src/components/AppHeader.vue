<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { pickDefaultBaseRef } from "../utils/gitRefs";
import type {
  CommitEntry,
  CompareSource,
  GitRefEntry,
  RepoContext,
} from "../types/ipc";

const props = defineProps<{
  repoContext: RepoContext | null;
  compareSource: CompareSource;
  commits: CommitEntry[];
  refs: GitRefEntry[];
  draftCommentCount: number;
  isLoading: boolean;
  loadingLabel: string | null;
  leftPanelOpen: boolean;
  rightPanelOpen: boolean;
  overlayTitlebar?: boolean;
}>();

const emit = defineEmits<{
  openRepo: [path: string];
  browseRepo: [];
  changeSource: [source: CompareSource];
  openPromptExport: [];
  toggleLeftPanel: [];
  toggleRightPanel: [];
  refresh: [];
  openSettings: [];
  openShortcuts: [];
}>();

const repoSelectRef = ref<HTMLSelectElement | null>(null);
const selectedBaseRef = ref("main");
const selectedHeadRef = ref("HEAD");

watch(
  () => [props.loadingLabel, props.repoContext?.rootPath],
  ([label, rootPath]) => {
    if (label === null && rootPath) {
      if (repoSelectRef.value) repoSelectRef.value.value = rootPath;
    }
  },
);

watch(
  () => props.compareSource,
  (src) => {
    if (src.kind === "range") {
      selectedBaseRef.value = src.base;
      selectedHeadRef.value = src.head;
    }
  },
  { immediate: true },
);

const otherWorktrees = computed(() =>
  (props.repoContext?.worktrees ?? []).filter(
    (wt) => !wt.isBare && wt.path !== props.repoContext?.rootPath,
  ),
);

function folderName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

const otherRecentRepos = computed(() => {
  const worktreePaths = new Set(otherWorktrees.value.map((wt) => wt.path));
  return (props.repoContext?.recentRepos ?? []).filter(
    (r) => r.path !== props.repoContext?.rootPath && !worktreePaths.has(r.path),
  );
});

const modeKind = computed(() => props.compareSource.kind);

const selectedCommitSha = computed(() =>
  props.compareSource.kind === "commit" ? props.compareSource.sha : "",
);

function switchMode(kind: CompareSource["kind"]) {
  if (kind === "uncommitted") {
    emit("changeSource", { kind: "uncommitted" });
    return;
  }
  if (kind === "commit") {
    const first = props.commits[0];
    if (first) {
      emit("changeSource", { kind: "commit", sha: first.sha });
    }
    return;
  }
  if (kind === "range") {
    selectedBaseRef.value = pickDefaultBaseRef(props.refs);
    selectedHeadRef.value = "HEAD";
    emit("changeSource", {
      kind: "range",
      base: selectedBaseRef.value,
      head: selectedHeadRef.value,
    });
  }
}

function onSelectCommit(event: Event) {
  const sha = (event.target as HTMLSelectElement).value;
  if (sha) {
    emit("changeSource", { kind: "commit", sha });
  }
}

// Текущее значение может отсутствовать в списке веток (например, SHA из сессии),
// поэтому добавляем его отдельной опцией, чтобы select его показал.
const refNames = computed(() =>
  ["HEAD", ...props.refs.map((r) => r.name)].filter(
    (name, idx, all) => all.indexOf(name) === idx,
  ),
);

function refOptions(current: string): string[] {
  return refNames.value.includes(current)
    ? refNames.value
    : [current, ...refNames.value];
}

function applyRange() {
  emit("changeSource", {
    kind: "range",
    base: selectedBaseRef.value,
    head: selectedHeadRef.value,
  });
}

function onRepoSelect(event: Event) {
  const val = (event.target as HTMLSelectElement).value;
  if (val === "__browse__") {
    emit("browseRepo");
    if (props.repoContext) {
      (event.target as HTMLSelectElement).value = props.repoContext.rootPath;
    }
    return;
  }
  if (val && val !== props.repoContext?.rootPath) {
    emit("openRepo", val);
  }
}

</script>

<template>
  <header
    class="app-header"
    :class="{ 'has-overlay-titlebar': overlayTitlebar }"
    data-tauri-drag-region="deep"
  >
    <div class="header-left">
      <button
        v-if="repoContext"
        type="button"
        class="btn-subtle icon-btn"
        aria-label="Левая панель"
        :aria-expanded="leftPanelOpen"
        :title="leftPanelOpen ? 'Скрыть левую панель' : 'Показать левую панель'"
        @click="emit('toggleLeftPanel')"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <rect width="18" height="18" x="3" y="3" rx="2" />
          <path d="M9 3v18" />
        </svg>
      </button>
      <select
        v-if="repoContext"
        ref="repoSelectRef"
        aria-label="Репозиторий и рабочее дерево"
        class="header-select repo-select"
        :title="repoContext.rootPath"
        :value="repoContext.rootPath"
        @change="onRepoSelect"
      >
        <option :value="repoContext.rootPath">
          {{ repoContext.displayName }} / {{ repoContext.currentBranch }}
        </option>
        <optgroup label="Рабочие деревья">
          <option
            v-for="wt in otherWorktrees"
            :key="wt.path"
            :value="wt.path"
          >
            {{ folderName(wt.path) }} / {{ wt.branch }}
          </option>
          <option v-if="otherWorktrees.length === 0" disabled>
            Других рабочих деревьев нет
          </option>
        </optgroup>
        <optgroup
          v-if="otherRecentRepos.length > 0"
          label="Недавние репозитории"
        >
          <option
            v-for="repo in otherRecentRepos"
            :key="repo.path"
            :value="repo.path"
          >
            {{ repo.name }} — {{ repo.path }}
          </option>
        </optgroup>
        <option value="__browse__">Открыть папку…</option>
      </select>
      <button v-else type="button" class="btn-subtle" @click="emit('browseRepo')">
        Открыть репозиторий…
      </button>
    </div>

    <div v-if="repoContext" class="header-center">
      <div role="group" aria-label="Режим сравнения" class="segmented">
        <button
          type="button"
          :aria-pressed="modeKind === 'uncommitted'"
          @click="switchMode('uncommitted')"
        >
          Незакоммиченное
        </button>
        <button
          type="button"
          :aria-pressed="modeKind === 'commit'"
          :disabled="commits.length === 0"
          @click="switchMode('commit')"
        >
          Коммит
        </button>
        <button
          type="button"
          :aria-pressed="modeKind === 'range'"
          @click="switchMode('range')"
        >
          Сравнение
        </button>
      </div>

      <select
        v-if="modeKind === 'commit'"
        aria-label="Выбрать коммит"
        class="header-select commit-select"
        :value="selectedCommitSha"
        @change="onSelectCommit"
      >
        <option v-for="c in commits" :key="c.sha" :value="c.sha">
          {{ c.shortSha }} · {{ c.summary }} ({{ c.relativeDate }})
        </option>
      </select>

      <div v-if="modeKind === 'range'" class="range-form">
        <label class="range-field">
          <span class="range-label">База</span>
          <select
            v-model="selectedBaseRef"
            class="header-select range-select"
            @change="applyRange"
          >
            <option v-for="name in refOptions(selectedBaseRef)" :key="name">
              {{ name }}
            </option>
          </select>
        </label>
        <span class="range-sep" aria-hidden="true">→</span>
        <label class="range-field" title="HEAD — текущая ветка">
          <span class="range-label">Сравнить с</span>
          <select
            v-model="selectedHeadRef"
            class="header-select range-select"
            @change="applyRange"
          >
            <option v-for="name in refOptions(selectedHeadRef)" :key="name">
              {{ name }}
            </option>
          </select>
        </label>
      </div>
    </div>

    <div v-if="repoContext" class="header-right">
      <button
        type="button"
        class="btn-subtle refresh-btn"
        aria-label="Обновить дифф"
        :aria-busy="isLoading"
        title="Обновить дифф"
        @click="emit('refresh')"
      >
        <span class="refresh-glyph" :class="{ 'is-spinning': isLoading }">↻</span>
      </button>

      <button
        type="button"
        class="btn-subtle icon-btn"
        aria-label="Горячие клавиши"
        title="Горячие клавиши (?)"
        @click="emit('openShortcuts')"
      >
        ?
      </button>
      <button
        type="button"
        class="btn-subtle icon-btn"
        aria-label="Настройки"
        title="Настройки (⌘,)"
        @click="emit('openSettings')"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path
            d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"
          />
          <circle cx="12" cy="12" r="3" />
        </svg>
      </button>

      <button
        v-if="draftCommentCount > 0"
        type="button"
        class="btn-primary"
        @click="emit('openPromptExport')"
      >
        Скопировать промпт
        <span class="count-chip tabular">
          {{ draftCommentCount }}
        </span>
      </button>

      <button
        type="button"
        class="btn-subtle icon-btn"
        aria-label="Правая панель"
        :aria-expanded="rightPanelOpen"
        :title="rightPanelOpen ? 'Скрыть правую панель' : 'Показать правую панель'"
        @click="emit('toggleRightPanel')"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <rect width="18" height="18" x="3" y="3" rx="2" />
          <path d="M15 3v18" />
        </svg>
      </button>
    </div>
  </header>
</template>

<style scoped>
.app-header {
  min-height: var(--header-height);
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
  padding: 6px 12px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-subtle);
  user-select: none;
  flex-shrink: 0;
}

.app-header.has-overlay-titlebar {
  min-height: calc(44px / var(--ui-zoom));
  padding-top: calc(6px / var(--ui-zoom));
  padding-bottom: calc(6px / var(--ui-zoom));
  padding-left: calc(92px / var(--ui-zoom));
}

.header-left,
.header-center,
.header-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.header-right {
  margin-left: auto;
}

.header-select {
  height: 28px;
  padding: 2px 8px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  max-width: 240px;
}

.commit-select {
  max-width: 300px;
}

.repo-select {
  max-width: 280px;
}

.segmented {
  display: inline-flex;
  height: 28px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 2px;
  gap: 2px;
}

.segmented button {
  min-block-size: 0;
  padding: 0 9px;
  font-size: 12px;
  border-radius: var(--radius-sm);
}

.range-form {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.range-field {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.range-label {
  font-size: 11px;
  color: var(--text-muted);
}

.range-select {
  max-width: 180px;
  font-family: var(--font-code);
  font-size: 12px;
}

.range-sep {
  color: var(--text-muted);
}

.header-left > button,
.header-right > button {
  height: 28px;
  padding-block: 0;
}

.refresh-btn,
.icon-btn {
  min-width: 28px;
  justify-content: center;
}

.count-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.22);
  font-size: 11px;
}

.refresh-glyph {
  display: inline-block;
  line-height: 1;
}

.refresh-glyph.is-spinning {
  animation: lgtmaybe-spin 0.8s linear infinite;
}
</style>
