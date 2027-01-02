<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import { computed, ref, useId, watch } from "vue";

import HeaderPicker from "./HeaderPicker.vue";
import { useI18n } from "../i18n";
import { pickDefaultBaseRef } from "../utils/gitRefs";
import type {
  CommitEntry,
  CompareSource,
  GitRefEntry,
  RepoContext,
  UncommittedScope,
} from "../types/ipc";

const props = defineProps<{
  repoContext: RepoContext | null;
  compareSource: CompareSource;
  commits: CommitEntry[];
  rangeCommits?: CommitEntry[];
  isLoadingRangeCommits?: boolean;
  rangeOrigin?: {
    base: string;
    head: string;
    mergeBase?: boolean;
    commits: CommitEntry[];
  } | null;
  refs: GitRefEntry[];
  isLoading: boolean;
  loadingLabel: string | null;
  leftPanelOpen: boolean;
  rightPanelOpen: boolean;
  defaultRangeMergeBase?: boolean;
}>();

const emit = defineEmits<{
  openRepo: [path: string];
  browseRepo: [];
  changeSource: [source: CompareSource];
  selectRangeCommit: [sha: string];
  returnToRange: [];
  updateRangeMergeBasePreference: [enabled: boolean];
  toggleLeftPanel: [];
  toggleRightPanel: [];
  refresh: [];
  openSettings: [];
}>();

const { m } = useI18n();
const selectedBaseRef = ref("main");
const selectedHeadRef = ref("HEAD");
const useMergeBase = ref(false);

const otherWorktrees = computed(() =>
  (props.repoContext?.worktrees ?? []).filter(
    (wt) => !wt.isBare && !wt.isCurrent && wt.path !== props.repoContext?.rootPath,
  ),
);

const localBranches = computed(() =>
  props.refs.filter((r) => r.kind === "branch"),
);

watch(
  () => props.compareSource,
  (src) => {
    if (src.kind === "range") {
      selectedBaseRef.value = src.base;
      selectedHeadRef.value = src.head;
      useMergeBase.value = Boolean(src.mergeBase);
    }
  },
  { immediate: true },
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

const uncommittedScope = computed<UncommittedScope>(() =>
  props.compareSource.kind === "uncommitted"
    ? (props.compareSource.scope ?? "all")
    : "all",
);

function selectUncommittedScope(scope: UncommittedScope) {
  if (scope === uncommittedScope.value) return;
  if (scope === "all") {
    emit("changeSource", { kind: "uncommitted" });
    return;
  }
  emit("changeSource", { kind: "uncommitted", scope });
}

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
    useMergeBase.value = Boolean(props.defaultRangeMergeBase);
    applyRange();
  }
}

const isInRangeOrigin = computed(() =>
  Boolean(props.rangeOrigin?.commits.some((c) => c.sha === selectedCommitSha.value)),
);

const rangeOriginLabel = computed(() => {
  const origin = props.rangeOrigin;
  if (!origin) return "";
  return origin.mergeBase
    ? `${origin.base}...${origin.head}`
    : `${origin.base}..${origin.head}`;
});

const activeCommits = computed(() =>
  isInRangeOrigin.value ? props.rangeOrigin!.commits : props.commits,
);

function selectCommit(sha: string) {
  if (isInRangeOrigin.value) {
    emit("selectRangeCommit", sha);
  } else {
    emit("changeSource", { kind: "commit", sha });
  }
}

const selectedCommitIndex = computed(() =>
  activeCommits.value.findIndex((c) => c.sha === selectedCommitSha.value),
);

const selectedCommit = computed(() =>
  selectedCommitIndex.value >= 0
    ? (activeCommits.value[selectedCommitIndex.value] ?? null)
    : null,
);

const prevCommit = computed(() =>
  selectedCommitIndex.value >= 0
    ? (activeCommits.value[selectedCommitIndex.value + 1] ?? null)
    : null,
);

const nextCommit = computed(() =>
  selectedCommitIndex.value > 0
    ? (activeCommits.value[selectedCommitIndex.value - 1] ?? null)
    : null,
);

const selectedCommitBody = computed(() =>
  modeKind.value === "commit" ? (selectedCommit.value?.body?.trim() ?? "") : "",
);

const commitItems = computed(() =>
  activeCommits.value.map((commit) => ({
    label: `${commit.shortSha} · ${commit.summary}`,
    detail: `${commit.author} · ${commit.relativeDate}`,
    current: commit.sha === selectedCommitSha.value,
    select: () => selectCommit(commit.sha),
  })),
);

const commitLabel = computed(() =>
  commitItems.value.find(item => item.current)?.label ?? selectedCommitSha.value,
);

const rangeCommitItems = computed(() =>
  (props.rangeCommits ?? []).map((commit) => ({
    label: `${commit.shortSha} · ${commit.summary}`,
    detail: `${commit.author} · ${commit.relativeDate}`,
    select: () => emit("selectRangeCommit", commit.sha),
  })),
);

const rangeCommitsLabel = computed(() =>
  props.isLoadingRangeCommits
    ? m.value.header.rangeCommitsLoading
    : m.value.header.rangeCommitsCount((props.rangeCommits ?? []).length),
);

function applyRange() {
  emit("changeSource", {
    kind: "range",
    base: selectedBaseRef.value,
    head: selectedHeadRef.value,
    ...(useMergeBase.value ? { mergeBase: true } : {}),
  });
}

function swapRangeRefs() {
  if (selectedBaseRef.value === selectedHeadRef.value) return;
  const nextBase = selectedHeadRef.value;
  selectedHeadRef.value = selectedBaseRef.value;
  selectedBaseRef.value = nextBase;
  applyRange();
}

function setRangeMergeBase(enabled: boolean) {
  if (useMergeBase.value === enabled) return;
  useMergeBase.value = enabled;
  emit("updateRangeMergeBasePreference", enabled);
  applyRange();
}

const rangeHelpBaseId = useId();
const rangeHelpPopoverId = `range-mode-help-${rangeHelpBaseId}`;
const rangeHelpTitleId = `range-mode-help-title-${rangeHelpBaseId}`;
const rangeHelpOpen = ref(false);

function onRangeHelpToggle(event: Event) {
  const toggleEvent = event as ToggleEvent;
  rangeHelpOpen.value = toggleEvent.newState === "open";
}

function makeRangeRefItems(current: string, onSelect: (name: string) => void) {
  const repo = props.repoContext;
  const headItem = {
    label: "HEAD",
    detail: [repo?.currentBranch, repo?.headSha?.slice(0, 7)].filter(Boolean).join(" · ") || undefined,
    current: current === "HEAD",
    select: () => onSelect("HEAD"),
  };
  const groupedRefs = [
    ...localBranches.value,
    ...props.refs.filter((r) => r.kind === "tag"),
    ...props.refs.filter((r) => r.kind === "remote"),
  ];
  const refItems = groupedRefs.map((ref) => ({
    label: ref.name,
    group:
      ref.kind === "branch"
        ? m.value.header.localBranchesGroup
        : ref.kind === "tag"
          ? m.value.header.tagsGroup
          : m.value.header.remoteBranchesGroup,
    detail: [ref.author, ref.date, ref.subject].filter(Boolean).join(" · ") || ref.sha,
    current: ref.name === current,
    select: () => onSelect(ref.name),
  }));
  const items = [headItem, ...refItems];
  if (current && !items.some((item) => item.label === current)) {
    return [{ label: current, current: true }, ...items];
  }
  return items;
}

const baseRefItems = computed(() =>
  makeRangeRefItems(selectedBaseRef.value, (name) => {
    selectedBaseRef.value = name;
    applyRange();
  }),
);

const headRefItems = computed(() =>
  makeRangeRefItems(selectedHeadRef.value, (name) => {
    selectedHeadRef.value = name;
    applyRange();
  }),
);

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

const hasMultipleWorktrees = computed(() => treeItems.value.length > 1);

</script>

<template>
  <div class="header-wrap">
  <header
    class="app-header"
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
          v-if="hasMultipleWorktrees"
          :label="m.header.worktree"
          :value="repoContext.rootPath === mainPath ? m.header.mainTree : repoContext.displayName"
          :placeholder="m.header.searchTrees"
          :items="treeItems"
          :disabled="Boolean(loadingLabel)"
        >
          <AppIcon name="worktree" small />
        </HeaderPicker>
        <span class="separator">/</span>
        <span
          class="branch-badge"
          :title="`${m.header.branchAria}: ${repoContext.currentBranch}`"
        >
          <AppIcon name="branch" small />
          <span class="branch-badge-name">{{ repoContext.currentBranch }}</span>
        </span>
      </template>
    </div>

    <div v-if="repoContext" class="header-center">
      <div role="group" :aria-label="m.header.compareModeAria" class="segmented">
        <button
          type="button"
          :aria-pressed="modeKind === 'uncommitted'"
          :disabled="Boolean(loadingLabel)"
          @click="switchMode('uncommitted')"
        >
          {{ m.header.uncommitted }}
        </button>
        <button
          type="button"
          :aria-pressed="modeKind === 'commit'"
          :disabled="Boolean(loadingLabel) || commits.length === 0"
          @click="switchMode('commit')"
        >
          {{ m.header.commit }}
        </button>
        <button
          type="button"
          :aria-pressed="modeKind === 'range'"
          :disabled="Boolean(loadingLabel)"
          @click="switchMode('range')"
        >
          {{ m.header.range }}
        </button>
      </div>

      <div
        v-if="modeKind === 'uncommitted'"
        role="group"
        :aria-label="m.header.uncommittedScopeAria"
        class="segmented uncommitted-scope"
      >
        <button
          type="button"
          :aria-pressed="uncommittedScope === 'all'"
          :disabled="Boolean(loadingLabel)"
          @click="selectUncommittedScope('all')"
        >
          {{ m.header.uncommittedAll }}
        </button>
        <button
          type="button"
          :aria-pressed="uncommittedScope === 'staged'"
          :disabled="Boolean(loadingLabel)"
          @click="selectUncommittedScope('staged')"
        >
          {{ m.header.uncommittedStaged }}
        </button>
        <button
          type="button"
          :aria-pressed="uncommittedScope === 'worktree'"
          :disabled="Boolean(loadingLabel)"
          @click="selectUncommittedScope('worktree')"
        >
          {{ m.header.uncommittedWorktree }}
        </button>
      </div>

      <div v-if="modeKind === 'commit'" class="commit-nav">
        <button
          v-if="isInRangeOrigin"
          type="button"
          class="range-back-btn"
          :title="m.header.backToRangeTitle(rangeOriginLabel)"
          :disabled="Boolean(loadingLabel)"
          @click="emit('returnToRange')"
        >
          <AppIcon name="arrowLeft" small />
          <span>{{ m.header.backToRange(rangeOriginLabel) }}</span>
        </button>
        <button
          type="button"
          class="icon-btn commit-step-btn"
          :aria-label="m.header.prevCommit"
          :title="
            prevCommit
              ? `${m.header.prevCommit}: ${prevCommit.shortSha} · ${prevCommit.summary}`
              : m.header.prevCommit
          "
          :disabled="Boolean(loadingLabel) || !prevCommit"
          @click="prevCommit && selectCommit(prevCommit.sha)"
        >
          <AppIcon name="arrowLeft" small />
        </button>
        <HeaderPicker
          class="commit-select"
          :label="m.header.selectCommitAria"
          :value="commitLabel"
          :placeholder="m.header.searchCommits"
          :items="commitItems"
          :disabled="Boolean(loadingLabel)"
        >
          <AppIcon name="commit" small />
        </HeaderPicker>
        <button
          type="button"
          class="icon-btn commit-step-btn"
          :aria-label="m.header.nextCommit"
          :title="
            nextCommit
              ? `${m.header.nextCommit}: ${nextCommit.shortSha} · ${nextCommit.summary}`
              : m.header.nextCommit
          "
          :disabled="Boolean(loadingLabel) || !nextCommit"
          @click="nextCommit && selectCommit(nextCommit.sha)"
        >
          <AppIcon name="arrowRight" small />
        </button>
      </div>

      <div v-if="modeKind === 'range'" class="range-form">
        <span class="range-field">
          <span class="range-label">{{ m.header.base }}</span>
          <HeaderPicker
            class="range-picker"
            :label="m.header.base"
            :value="selectedBaseRef"
            :placeholder="m.header.searchRefs"
            :items="baseRefItems"
            :disabled="Boolean(loadingLabel)"
          >
            <AppIcon name="branch" small />
          </HeaderPicker>
        </span>
        <button
          type="button"
          class="icon-btn range-swap-btn"
          :aria-label="m.header.swapRefs"
          :title="m.header.swapRefs"
          :disabled="Boolean(loadingLabel) || selectedBaseRef === selectedHeadRef"
          @click="swapRangeRefs"
        >
          <AppIcon name="swap" small />
        </button>
        <span class="range-field" :title="m.header.headTooltip">
          <span class="range-label">{{ m.header.compareWith }}</span>
          <HeaderPicker
            class="range-picker range-picker-head"
            :label="m.header.compareWith"
            :value="selectedHeadRef"
            :placeholder="m.header.searchRefs"
            :items="headRefItems"
            :disabled="Boolean(loadingLabel)"
          >
            <AppIcon name="branch" small />
          </HeaderPicker>
        </span>
        <div class="range-merge-base-control">
          <label
            class="range-check-toggle"
            :class="{ 'is-disabled': Boolean(loadingLabel) }"
            :title="m.header.rangeMergeBaseTitle(selectedBaseRef, selectedHeadRef)"
          >
            <input
              type="checkbox"
              :checked="useMergeBase"
              :disabled="Boolean(loadingLabel)"
              @change="
                setRangeMergeBase(($event.target as HTMLInputElement).checked)
              "
            />
            <span>{{ m.header.rangeMergeBaseCheckbox }}</span>
          </label>
          <button
            type="button"
            class="filter-help-btn"
            :popovertarget="rangeHelpPopoverId"
            :aria-expanded="rangeHelpOpen"
            :aria-controls="rangeHelpPopoverId"
            :aria-label="m.header.rangeModeHelpAria"
            :title="m.header.rangeModeHelpAria"
          >
            ?
          </button>
          <div
            :id="rangeHelpPopoverId"
            popover="auto"
            class="range-help-popover"
            :aria-labelledby="rangeHelpTitleId"
            @toggle="onRangeHelpToggle"
          >
            <div class="range-help-header">
              <span :id="rangeHelpTitleId" class="range-help-title">
                {{ m.header.rangeModeHelpTitle }}
              </span>
              <button
                type="button"
                class="range-help-close"
                :popovertarget="rangeHelpPopoverId"
                popovertargetaction="hide"
                :aria-label="m.diffBar.closeHelpAria"
              >
                <AppIcon name="close" />
              </button>
            </div>
            <p class="range-help-body">
              {{ m.header.rangeHelpOnBefore }}<code>{{ selectedBaseRef }}...{{ selectedHeadRef }}</code>{{ m.header.rangeHelpOnAfter }}
            </p>
            <p class="range-help-body">
              {{ m.header.rangeHelpOffBefore }}<code>{{ selectedBaseRef }}..{{ selectedHeadRef }}</code>{{ m.header.rangeHelpOffAfter }}
            </p>
          </div>
        </div>
        <HeaderPicker
          class="range-commits-picker"
          :label="m.header.rangeCommitsAria"
          :value="rangeCommitsLabel"
          :placeholder="m.header.searchCommits"
          :items="rangeCommitItems"
          :disabled="
            Boolean(loadingLabel) ||
            Boolean(isLoadingRangeCommits) ||
            (rangeCommits?.length ?? 0) === 0
          "
        >
          <AppIcon name="commit" small />
        </HeaderPicker>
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
  <div
    v-if="repoContext && selectedCommitBody"
    class="commit-body-bar"
    role="region"
    :aria-label="m.header.commitBodyAria"
  >
    <pre class="commit-body-text">{{ selectedCommitBody }}</pre>
  </div>
  </div>
</template>

<style scoped>
.header-wrap {
  flex-shrink: 0;
}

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

.header-center .commit-select {
  display: flex;
  align-self: stretch;
  max-width: 300px;
}

.commit-select :deep(.menu),
.range-picker-head :deep(.menu),
.range-commits-picker :deep(.menu) {
  left: auto;
  right: 0;
}

.header-left {
  gap: 2px;
}

.separator {
  color: var(--text-muted);
}

.branch-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 4px;
  font-size: 12px;
  color: var(--text-secondary);
  max-width: 220px;
  min-width: 0;
}

.branch-badge-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.range-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  max-width: 220px;
  min-width: 0;
  padding: 0 8px;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.range-back-btn > span {
  overflow: hidden;
  text-overflow: ellipsis;
}

.range-back-btn:hover:not(:disabled) {
  color: var(--text-primary);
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

.range-swap-btn,
.commit-step-btn {
  height: 24px;
  width: 24px;
  padding: 0;
  justify-content: center;
}

.range-merge-base-control {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: 2px;
}

.range-check-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
  white-space: nowrap;
}

.range-check-toggle:hover:not(.is-disabled) {
  color: var(--text-primary);
}

.range-check-toggle.is-disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.range-check-toggle input[type="checkbox"] {
  margin: 0;
  cursor: pointer;
}

.filter-help-btn {
  width: 20px;
  height: 20px;
  min-block-size: 20px;
  padding: 0;
  justify-content: center;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
}

.filter-help-btn:hover,
.filter-help-btn[aria-expanded="true"] {
  color: var(--text-primary);
  border-color: var(--accent);
  background: var(--accent-soft);
}

.range-help-popover {
  width: min(360px, calc(100vw - 24px));
  max-height: calc(100vh - 80px);
  overflow: auto;
  padding: 12px 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.34);
  text-align: left;
  white-space: normal;
  user-select: text;
}

@supports (position-area: block-end) {
  .range-help-popover {
    inset: auto;
    margin-block: 6px;
    margin-inline: 0;
    position-area: block-end span-inline-start;
    position-try-fallbacks: flip-inline, flip-block, flip-block flip-inline;
  }
}

.range-help-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  margin-bottom: 8px;
  border-bottom: 1px solid var(--border-subtle);
}

.range-help-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.range-help-close {
  width: 22px;
  height: 22px;
  min-block-size: 22px;
  padding: 0;
  justify-content: center;
  font-size: 11px;
  color: var(--text-muted);
}

.range-help-body {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-secondary);
}

.range-help-body + .range-help-body {
  margin-top: 8px;
}

.range-help-body code {
  font-family: var(--font-code);
  font-size: 11px;
  padding: 0 4px;
  border-radius: 3px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  color: var(--text-primary);
}

.commit-nav {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.commit-body-bar {
  padding: 6px 14px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-subtle);
  max-height: 120px;
  overflow-y: auto;
}

.commit-body-text {
  margin: 0;
  font-family: var(--font-ui);
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-secondary);
  white-space: pre-wrap;
  word-break: break-word;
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

.is-spinning {
  animation: lgtmaybe-spin 0.8s linear infinite;
}
</style>
