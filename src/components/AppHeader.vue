<script setup lang="ts">
import { computed, ref, watch } from "vue";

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
  reviewedCount: number;
  totalFileCount: number;
  draftCommentCount: number;
  totalCommentCount: number;
  isLoading: boolean;
  loadingLabel: string | null;
  isRunningAi: boolean;
  rightPanelOpen: boolean;
  rightPanelTab: "ai" | "comments";
  aiStageCount: number;
  overlayTitlebar?: boolean;
}>();

const emit = defineEmits<{
  openRepo: [path: string];
  browseRepo: [];
  changeSource: [source: CompareSource];
  openPromptExport: [];
  toggleRightPanel: [tab: "ai" | "comments"];
  refresh: [];
}>();

const repoSelectRef = ref<HTMLSelectElement | null>(null);
const worktreeSelectRef = ref<HTMLSelectElement | null>(null);
const selectedBaseRef = ref("main");
const selectedHeadRef = ref("HEAD");

watch(
  () => [props.loadingLabel, props.repoContext?.rootPath],
  ([label, rootPath]) => {
    if (label === null && rootPath) {
      if (repoSelectRef.value) repoSelectRef.value.value = rootPath;
      if (worktreeSelectRef.value) worktreeSelectRef.value.value = rootPath;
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

const usableWorktrees = computed(() =>
  (props.repoContext?.worktrees ?? []).filter((wt) => !wt.isBare),
);

const otherRecentRepos = computed(() =>
  (props.repoContext?.recentRepos ?? []).filter(
    (r) => r.path !== props.repoContext?.rootPath,
  ),
);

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
    const defaultBase =
      props.refs.find((r) => r.name === "main" || r.name === "master")?.name ??
      props.refs[0]?.name ??
      "HEAD~1";
    selectedBaseRef.value = defaultBase;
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

function applyRange() {
  if (selectedBaseRef.value && selectedHeadRef.value) {
    emit("changeSource", {
      kind: "range",
      base: selectedBaseRef.value.trim(),
      head: selectedHeadRef.value.trim(),
    });
  }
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

function onWorktreeSelect(event: Event) {
  const val = (event.target as HTMLSelectElement).value;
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
      <div class="repo-picker">
        <select
          v-if="repoContext"
          ref="repoSelectRef"
          aria-label="Репозиторий"
          class="header-select repo-select"
          :value="repoContext.rootPath"
          @change="onRepoSelect"
        >
          <option :value="repoContext.rootPath">
            {{ repoContext.displayName }}
          </option>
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

      <select
        v-if="repoContext && usableWorktrees.length > 1"
        ref="worktreeSelectRef"
        aria-label="Рабочее дерево Git"
        class="header-select worktree-select"
        :value="repoContext.rootPath"
        @change="onWorktreeSelect"
      >
        <option
          v-for="wt in usableWorktrees"
          :key="wt.path"
          :value="wt.path"
        >
          worktree: {{ wt.branch }}
        </option>
      </select>

      <span v-if="repoContext" class="branch-pill mono" :title="repoContext.rootPath">
        {{ repoContext.currentBranch }}
      </span>
    </div>

    <div v-if="repoContext" class="header-center">
      <div role="group" aria-label="Режим сравнения" class="segmented">
        <button
          type="button"
          :aria-pressed="modeKind === 'uncommitted'"
          @click="switchMode('uncommitted')"
        >
          Uncommitted
        </button>
        <button
          type="button"
          :aria-pressed="modeKind === 'commit'"
          :disabled="commits.length === 0"
          @click="switchMode('commit')"
        >
          History
        </button>
        <button
          type="button"
          :aria-pressed="modeKind === 'range'"
          @click="switchMode('range')"
        >
          Compare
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

      <form
        v-if="modeKind === 'range'"
        class="range-form"
        @submit.prevent="applyRange"
      >
        <input
          v-model="selectedBaseRef"
          type="text"
          list="diffreview-refs"
          aria-label="Базовая ссылка"
          placeholder="base"
          class="range-input mono"
        />
        <span class="range-sep">..</span>
        <input
          v-model="selectedHeadRef"
          type="text"
          list="diffreview-refs"
          aria-label="Целевая ссылка"
          placeholder="HEAD"
          class="range-input mono"
        />
        <datalist id="diffreview-refs">
          <option value="HEAD" />
          <option v-for="r in refs" :key="r.name" :value="r.name" />
        </datalist>
        <button type="submit" class="btn-subtle">Сравнить</button>
      </form>
    </div>

    <div v-if="repoContext" class="header-right">
      <span class="progress-pill tabular" title="Прогресс ревью">
        {{ reviewedCount }} / {{ totalFileCount }} просмотрено
      </span>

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
        class="btn-subtle"
        :aria-pressed="rightPanelOpen && rightPanelTab === 'ai'"
        title="Показать или скрыть вкладку «НейроГруппировка»"
        @click="emit('toggleRightPanel', 'ai')"
      >
        <span v-if="isRunningAi" class="spinner spinner-sm" aria-hidden="true" />
        <span>НейроГруппировка</span>
        <span v-if="aiStageCount > 0" class="stage-chip tabular">
          {{ aiStageCount }}
        </span>
      </button>

      <button
        type="button"
        class="btn-subtle"
        :aria-pressed="rightPanelOpen && rightPanelTab === 'comments'"
        title="Показать или скрыть список всех комментариев"
        @click="emit('toggleRightPanel', 'comments')"
      >
        <span>Комментарии</span>
        <span v-if="totalCommentCount > 0" class="stage-chip tabular">
          {{ totalCommentCount }}
        </span>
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
    </div>
  </header>
</template>

<style scoped>
.app-header {
  min-height: var(--header-height);
  display: flex;
  align-items: center;
  justify-content: space-between;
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

.branch-pill {
  font-size: 11.5px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.segmented {
  display: inline-flex;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 2px;
  gap: 2px;
}

.segmented button {
  min-block-size: 22px;
  padding: 2px 9px;
  font-size: 12px;
  border-radius: var(--radius-sm);
}

.range-form {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.range-input {
  width: 110px;
  height: 26px;
  font-size: 12px;
}

.range-sep {
  color: var(--text-muted);
}

.progress-pill {
  display: inline-flex;
  align-items: center;
  height: 28px;
  font-size: 12px;
  color: var(--text-secondary);
  padding: 0 8px;
  border-radius: var(--radius-sm);
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  white-space: nowrap;
}

.header-right > button {
  height: 28px;
  padding-block: 0;
}

.refresh-btn {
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

.stage-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
}

.refresh-glyph {
  display: inline-block;
  line-height: 1;
}

.refresh-glyph.is-spinning {
  animation: diffreview-spin 0.8s linear infinite;
}
</style>
