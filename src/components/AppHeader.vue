<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import { computed, ref, watch } from "vue";

import HeaderPicker from "./HeaderPicker.vue";
import { useI18n } from "../i18n";
import { pickDefaultBaseRef } from "../utils/gitRefs";
import type {
  CommitEntry,
  CompareSource,
  GitRefEntry,
  RepoContext,
  WorktreeInfo,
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
  switchBranch: [payload: { branch: string; isRemote: boolean }];
  browseRepo: [];
  changeSource: [source: CompareSource];
  openPromptExport: [];
  toggleLeftPanel: [];
  toggleRightPanel: [];
  refresh: [];
  openSettings: [];
}>();

const { m } = useI18n();
const selectedBaseRef = ref("main");
const selectedHeadRef = ref("HEAD");

const otherWorktrees = computed(() =>
  (props.repoContext?.worktrees ?? []).filter(
    (wt) => !wt.isBare && !wt.isCurrent && wt.path !== props.repoContext?.rootPath,
  ),
);

const localBranches = computed(() =>
  props.refs.filter((r) => r.kind === "branch"),
);

const localBranchNames = computed(
  () => new Set(localBranches.value.map((r) => r.name)),
);

const remoteOnlyBranches = computed(() =>
  props.refs.filter((r) => {
    if (r.kind !== "remote") return false;
    const slashIndex = r.name.indexOf("/");
    const shortName = slashIndex >= 0 ? r.name.slice(slashIndex + 1) : r.name;
    return !localBranchNames.value.has(shortName);
  }),
);

const otherWorktreeByBranch = computed(() => {
  const map = new Map<string, WorktreeInfo>();
  for (const wt of otherWorktrees.value) {
    if (wt.branch && wt.branch !== "(detached)") {
      map.set(wt.branch, wt);
    }
  }
  return map;
});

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

function folderName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

function formatLocalBranchLabel(branch: string): string {
  const otherWorktree = otherWorktreeByBranch.value.get(branch);
  return otherWorktree
    ? m.value.header.worktreeBranchLabel(branch, folderName(otherWorktree.path))
    : branch;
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

const commitItems = computed(() => props.commits.map(commit => ({
  label: `${commit.shortSha} · ${commit.summary}`,
  detail: `${commit.author} · ${commit.relativeDate}`,
  current: commit.sha === selectedCommitSha.value,
  select: () => emit("changeSource", { kind: "commit", sha: commit.sha }),
})));

const commitLabel = computed(() =>
  commitItems.value.find(item => item.current)?.label ?? selectedCommitSha.value,
);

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

const mainPath = computed(() => props.repoContext?.worktrees[0]?.path ?? props.repoContext?.rootPath ?? "");

const projectItems = computed(() => [
  { label: folderName(mainPath.value), detail: mainPath.value, current: true },
  ...otherRecentRepos.value.map(repo => ({
    label: repo.name,
    detail: repo.path,
    group: m.value.header.recentReposGroup,
    select: () => emit("openRepo", repo.path),
  })),
]);

const treeItems = computed(() => {
  const repo = props.repoContext!;
  const trees = repo.worktrees.filter(tree => !tree.isBare);
  if (!trees.some(tree => tree.isCurrent || tree.path === repo.rootPath)) {
    trees.unshift({ path: repo.rootPath, branch: repo.currentBranch, headSha: repo.headSha ?? "", isCurrent: true, isBare: false });
  }
  return trees.map(tree => ({
    label: tree.path === mainPath.value ? m.value.header.mainTree : folderName(tree.path),
    detail: [tree.branch, tree.headSha.slice(0, 7), tree.path].filter(Boolean).join(" · "),
    current: tree.isCurrent || tree.path === repo.rootPath,
    select: () => emit("openRepo", tree.path),
  }));
});

const branchItems = computed(() => {
  const repo = props.repoContext!;
  const items = [...localBranches.value, ...remoteOnlyBranches.value].map(ref => {
    const isRemote = ref.kind === "remote";
    const tree = !isRemote && otherWorktreeByBranch.value.get(ref.name);
    return {
      label: isRemote ? ref.name : formatLocalBranchLabel(ref.name),
      group: isRemote ? m.value.header.remoteBranchesGroup : m.value.header.localBranchesGroup,
      detail: [ref.author, ref.date, ref.subject].filter(Boolean).join(" · ") || ref.sha,
      current: !isRemote && ref.name === repo.currentBranch,
      select: () => tree ? emit("openRepo", tree.path) : emit("switchBranch", { branch: ref.name, isRemote }),
    };
  });
  if (localBranchNames.value.has(repo.currentBranch)) return items;
  return [{ label: repo.currentBranch, current: true }, ...items];
});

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
        class="icon-btn"
        :aria-label="m.header.leftPanelAria"
        :aria-expanded="leftPanelOpen"
        :title="leftPanelOpen ? m.header.hideLeftPanel : m.header.showLeftPanel"
        @click="emit('toggleLeftPanel')"
      >
        <AppIcon name="sidebarLeft" />
      </button>
      <template v-if="repoContext">
        <HeaderPicker
          :label="m.header.project"
          :value="folderName(mainPath)"
          :placeholder="m.header.searchProjects"
          :items="projectItems"
          :disabled="Boolean(loadingLabel)"
          compact
        >
          <template #footer>
            <button type="button" @click="emit('browseRepo')">{{ m.header.openFolder }}</button>
          </template>
        </HeaderPicker>
        <HeaderPicker
          :label="m.header.worktree"
          :value="repoContext.rootPath === mainPath ? 'main' : repoContext.displayName"
          :placeholder="m.header.searchTrees"
          :items="treeItems"
          :disabled="Boolean(loadingLabel)"
        >
          <AppIcon name="worktree" small />
        </HeaderPicker>
        <span class="separator">/</span>
        <HeaderPicker
          :label="m.header.branchAria"
          :value="repoContext.currentBranch"
          :placeholder="m.header.searchBranches"
          :items="branchItems"
          :disabled="Boolean(loadingLabel)"
        >
          <AppIcon name="branch" small />
        </HeaderPicker>
      </template>
      <button v-else type="button" class="btn-subtle" @click="emit('browseRepo')">
        {{ m.header.openRepo }}
      </button>
    </div>

    <div v-if="repoContext" class="header-center">
      <div role="group" :aria-label="m.header.compareModeAria" class="segmented">
        <button
          type="button"
          :aria-pressed="modeKind === 'uncommitted'"
          @click="switchMode('uncommitted')"
        >
          {{ m.header.uncommitted }}
        </button>
        <button
          type="button"
          :aria-pressed="modeKind === 'commit'"
          :disabled="commits.length === 0"
          @click="switchMode('commit')"
        >
          {{ m.header.commit }}
        </button>
        <button
          type="button"
          :aria-pressed="modeKind === 'range'"
          @click="switchMode('range')"
        >
          {{ m.header.range }}
        </button>
      </div>

      <HeaderPicker
        v-if="modeKind === 'commit'"
        class="commit-select"
        :label="m.header.selectCommitAria"
        :value="commitLabel"
        :placeholder="m.header.searchCommits"
        :items="commitItems"
        :disabled="Boolean(loadingLabel)"
      >
        <AppIcon name="commit" small />
      </HeaderPicker>

      <div v-if="modeKind === 'range'" class="range-form">
        <label class="range-field">
          <span class="range-label">{{ m.header.base }}</span>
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
        <label class="range-field" :title="m.header.headTooltip">
          <span class="range-label">{{ m.header.compareWith }}</span>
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
        class="refresh-btn"
        :aria-label="m.header.refreshRepo"
        :aria-busy="isLoading"
        :title="m.header.refreshRepo"
        @click="emit('refresh')"
      >
        <AppIcon name="refresh" :class="{ 'is-spinning': isLoading }" />
      </button>

      <button
        type="button"
        class="icon-btn"
        :aria-label="m.header.settings"
        :title="m.header.settingsTitle"
        @click="emit('openSettings')"
      >
        <AppIcon name="settings" />
      </button>

      <button
        v-if="draftCommentCount > 0"
        type="button"
        class="btn-primary"
        @click="emit('openPromptExport')"
      >
        {{ m.header.copyPrompt }}
        <span class="count-chip tabular">
          {{ draftCommentCount }}
        </span>
      </button>

      <button
        type="button"
        class="icon-btn"
        :aria-label="m.header.rightPanelAria"
        :aria-expanded="rightPanelOpen"
        :title="rightPanelOpen ? m.header.hideRightPanel : m.header.showRightPanel"
        @click="emit('toggleRightPanel')"
      >
        <AppIcon name="sidebarRight" />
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
  background: var(--bg-header);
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

.header-center .commit-select {
  display: flex;
  align-self: stretch;
  max-width: 300px;
}

.commit-select :deep(.menu) {
  left: auto;
  right: 0;
}

.header-left {
  gap: 2px;
}

.separator {
  color: var(--text-muted);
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
  color: var(--text-secondary);
  width: 28px;
  padding: 0;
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

.is-spinning {
  animation: lgtmaybe-spin 0.8s linear infinite;
}
</style>
