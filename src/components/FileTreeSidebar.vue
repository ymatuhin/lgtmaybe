<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useVirtualizer } from "@tanstack/vue-virtual";

import type {
  AiStage,
  DiffFileEntry,
  FileStatus,
  MechanicalCategory,
} from "../types/ipc";
import {
  resolveDirIconUrl,
  resolveFileIconUrl,
  type IconThemeMode,
} from "../utils/fileIcons";
import {
  collectFullyReviewedDirIds,
  findAncestorDirIds,
  flattenVisibleTree,
  type TreeNode,
  type VisibleTreeRow,
} from "../utils/fileTree";

const props = defineProps<{
  entries: DiffFileEntry[];
  treeData: {
    mainTree: TreeNode[];
    visibleMainCount: number;
  };
  selectedFilePath: string | null;
  selectedStage?: AiStage | null;
  selectedStageNumber?: number | null;
  nextStage?: AiStage | null;
  totalAdditions: number;
  totalDeletions: number;
  searchQuery: string;
  hideReviewed: boolean;
  hideAutoAccepted: boolean;
  onlyUpdated: boolean;
  onlyWithComments: boolean;
  commentedPaths: Set<string>;
  isSwitching: boolean;
  iconThemeMode: IconThemeMode;
  width: number;
}>();

const emit = defineEmits<{
  "update:searchQuery": [value: string];
  "update:hideReviewed": [value: boolean];
  "update:hideAutoAccepted": [value: boolean];
  "update:onlyUpdated": [value: boolean];
  "update:onlyWithComments": [value: boolean];
  selectFile: [path: string];
  toggleReviewed: [path: string];
  togglePathsReviewed: [paths: string[], reviewed: boolean];
  clearStageSelection: [];
  selectNextStage: [];
}>();

const collapsedDirs = ref(new Set<string>());
const scrollContainerRef = ref<HTMLElement | null>(null);
let skipNextAutoScrollForPath: string | null = null;
let prevFullyReviewedDirs = new Set<string>();
let prevSearchQuery = props.searchQuery;

const reviewedCount = computed(
  () => props.entries.filter((e) => e.reviewStatus === "reviewed").length,
);

const autoAcceptedCount = computed(
  () =>
    props.entries.filter(
      (e) => e.autoAccepted && e.reviewStatus === "reviewed",
    ).length,
);

const updatedCount = computed(
  () => props.entries.filter((e) => e.reviewStatus === "updated").length,
);

const commentedCount = computed(
  () =>
    props.entries.filter((e) => props.commentedPaths.has(e.path)).length,
);

const showHideReviewed = computed(
  () => reviewedCount.value > 0 || props.hideReviewed,
);
const showHideAutoAccepted = computed(
  () => autoAcceptedCount.value > 0 || props.hideAutoAccepted,
);
const showOnlyUpdated = computed(
  () => updatedCount.value > 0 || props.onlyUpdated,
);
const showOnlyWithComments = computed(
  () => commentedCount.value > 0 || props.onlyWithComments,
);
const hasVisibleFilters = computed(
  () =>
    showHideReviewed.value ||
    showHideAutoAccepted.value ||
    showOnlyUpdated.value ||
    showOnlyWithComments.value,
);

const stageReviewedCount = computed(() =>
  props.selectedStage
    ? props.entries.filter((e) => e.reviewStatus === "reviewed").length
    : 0,
);

const isStageAllReviewed = computed(
  () =>
    Boolean(props.selectedStage) &&
    props.entries.length > 0 &&
    stageReviewedCount.value === props.entries.length,
);

function resetTreeCollapseState() {
  collapsedDirs.value = new Set();
  prevFullyReviewedDirs = new Set();
  skipNextAutoScrollForPath = null;
}

function handleToggleStageReviewed() {
  if (props.entries.length === 0) return;
  emit(
    "togglePathsReviewed",
    props.entries.map((e) => e.path),
    !isStageAllReviewed.value,
  );
}

const visibleRows = computed(() =>
  flattenVisibleTree(props.treeData.mainTree, collapsedDirs.value),
);

const virtualizer = useVirtualizer(
  computed(() => ({
    count: visibleRows.value.length,
    getScrollElement: () => scrollContainerRef.value,
    estimateSize: () => 28,
    overscan: 16,
    scrollPaddingStart: 28,
    scrollPaddingEnd: 28,
  })),
);

watch(
  [() => props.isSwitching, () => props.selectedStage?.id ?? null],
  ([switching, stageId], [, prevStageId]) => {
    if (switching || stageId !== prevStageId) {
      resetTreeCollapseState();
    }
  },
);

watch(
  [() => props.treeData.mainTree, () => props.searchQuery],
  ([mainTree, query]) => {
    const nextFullyReviewed = collectFullyReviewedDirIds(mainTree);
    if (query !== prevSearchQuery) {
      prevSearchQuery = query;
      prevFullyReviewedDirs = nextFullyReviewed;
      return;
    }

    let nextCollapsed: Set<string> | null = null;
    for (const dirId of nextFullyReviewed) {
      if (
        !prevFullyReviewedDirs.has(dirId) &&
        !collapsedDirs.value.has(dirId)
      ) {
        if (!nextCollapsed) {
          nextCollapsed = new Set(collapsedDirs.value);
        }
        nextCollapsed.add(dirId);
      }
    }
    prevFullyReviewedDirs = nextFullyReviewed;
    if (nextCollapsed) {
      collapsedDirs.value = nextCollapsed;
    }
  },
  { immediate: true },
);

watch(
  [() => props.selectedFilePath, () => props.isSwitching],
  async ([path, switching]) => {
    if (!path || switching) return;

    const shouldSkip = skipNextAutoScrollForPath === path;
    skipNextAutoScrollForPath = null;
    if (shouldSkip) return;

    const ancestors = findAncestorDirIds(props.treeData.mainTree, path);
    if (ancestors && ancestors.some((id) => collapsedDirs.value.has(id))) {
      const next = new Set(collapsedDirs.value);
      for (const id of ancestors) {
        next.delete(id);
      }
      collapsedDirs.value = next;
      await nextTick();
    }

    if (path !== props.selectedFilePath) return;

    const idx = visibleRows.value.findIndex(
      (r) => r.kind === "file" && r.fullPath === path,
    );
    const container = scrollContainerRef.value;
    if (idx >= 0 && container && container.clientHeight > 0) {
      const rowTop = idx * 28;
      const rowBottom = rowTop + 28;
      const viewTop = container.scrollTop;
      const viewBottom = viewTop + container.clientHeight;
      if (rowTop < viewTop || rowBottom > viewBottom) {
        virtualizer.value.scrollToIndex(idx, { align: "auto" });
      }
    }
  },
  { flush: "post", immediate: true },
);

function handleSelectFile(path: string) {
  if (path !== props.selectedFilePath) {
    skipNextAutoScrollForPath = path;
  }
  emit("selectFile", path);
}

function toggleDir(dirId: string) {
  if (collapsedDirs.value.has(dirId)) {
    collapsedDirs.value.delete(dirId);
  } else {
    collapsedDirs.value.add(dirId);
  }
}

function isEntryAutoAccepted(entry: DiffFileEntry): boolean {
  return entry.autoAccepted && entry.reviewStatus === "reviewed";
}

function isDirAllReviewed(row: VisibleTreeRow): boolean {
  const total = row.fileCount ?? 0;
  return total > 0 && (row.reviewedCount ?? 0) === total;
}

function isDirAllAutoAccepted(row: VisibleTreeRow): boolean {
  const total = row.fileCount ?? 0;
  return isDirAllReviewed(row) && (row.autoAcceptedCount ?? 0) === total;
}

function isDirIndeterminate(row: VisibleTreeRow): boolean {
  const reviewed = row.reviewedCount ?? 0;
  const total = row.fileCount ?? 0;
  return reviewed > 0 && reviewed < total;
}

function handleToggleDirReviewed(row: VisibleTreeRow) {
  const paths = row.descendantPaths ?? [];
  if (paths.length === 0) return;
  emit("togglePathsReviewed", paths, !isDirAllReviewed(row));
}

function statusLetter(status: FileStatus): string {
  switch (status) {
    case "added":
      return "A";
    case "deleted":
      return "D";
    case "renamed":
      return "R";
    case "untracked":
      return "?";
    case "typeChanged":
      return "T";
    default:
      return "M";
  }
}

function mechanicalShortLabel(category: MechanicalCategory): string {
  switch (category) {
    case "pureFileRename":
      return "Перенос";
    case "formattingOnly":
      return "Формат";
    case "importsOnly":
      return "Импорты";
    case "commentsOnly":
      return "Комментарии";
    case "symbolRename":
      return "Символ";
    case "identifierReplace":
      return "Замена";
    case "typesOnly":
      return "Типы";
  }
}

function autoAcceptTooltip(entry: DiffFileEntry): string {
  const parts: string[] = [];
  if (entry.autoAcceptRuleName) {
    parts.push(`Правило: ${entry.autoAcceptRuleName}`);
  }
  if (entry.mechanical?.headline) {
    parts.push(entry.mechanical.headline);
  }
  return parts.join(" · ") || "Автопринято по правилу";
}

function statusClass(status: FileStatus): string {
  switch (status) {
    case "added":
    case "untracked":
      return "status-added";
    case "deleted":
      return "status-deleted";
    case "renamed":
      return "status-renamed";
    default:
      return "status-modified";
  }
}
</script>

<template>
  <aside class="sidebar" :style="{ width: `${width}px` }">
    <div class="sidebar-header">
      <span class="sidebar-title">
        Файлы
        <span
          v-if="!isSwitching"
          class="tab-count tabular"
          :title="
            autoAcceptedCount > 0
              ? `Показано: ${treeData.visibleMainCount} из ${entries.length} · автопринято: ${autoAcceptedCount}`
              : `Показано: ${treeData.visibleMainCount} из ${entries.length}`
          "
        >
          {{
            treeData.visibleMainCount !== entries.length
              ? `${treeData.visibleMainCount}/${entries.length}`
              : entries.length
          }}
        </span>
      </span>
      <span v-if="isSwitching" class="spinner spinner-sm" aria-hidden="true" />
      <span v-else class="total-stats mono">
        <span class="stat-add">+{{ totalAdditions }}</span>
        <span class="stat-del">-{{ totalDeletions }}</span>
      </span>
    </div>

    <div v-if="selectedStage && !isSwitching" class="stage-filter-banner">
      <div class="stage-filter-head">
        <span class="stage-filter-pill tabular">
          Этап {{ selectedStageNumber ?? "" }}
        </span>
        <span class="stage-filter-title" :title="selectedStage.title">
          {{ selectedStage.title }}
        </span>
        <button
          type="button"
          class="stage-filter-clear"
          aria-label="Отменить выбор этапа"
          title="Показать все файлы"
          @click="emit('clearStageSelection')"
        >
          ✕
        </button>
      </div>
      <div class="stage-filter-foot">
        <span class="stage-filter-progress tabular">
          {{ stageReviewedCount }}/{{ entries.length }} просмотрено
        </span>
        <button
          type="button"
          class="btn-subtle stage-accept-btn"
          :class="{ 'is-accepted': isStageAllReviewed }"
          :disabled="entries.length === 0"
          @click="handleToggleStageReviewed()"
        >
          {{ isStageAllReviewed ? "Этап принят ✓" : "Принять этап" }}
        </button>
      </div>
      <button
        v-if="nextStage"
        type="button"
        class="btn-subtle stage-next-btn"
        :class="{ 'is-ready': isStageAllReviewed }"
        :title="
          selectedStageNumber != null
            ? `Этап ${selectedStageNumber + 1}: ${nextStage.title}`
            : nextStage.title
        "
        @click="emit('selectNextStage')"
      >
        <span>Следующий этап</span>
        <span aria-hidden="true">→</span>
      </button>
    </div>

    <div class="sidebar-controls">
      <input
        type="search"
        class="search-input"
        placeholder="Фильтр файлов… (/)"
        aria-label="Поиск файла по имени"
        :value="searchQuery"
        @input="
          emit('update:searchQuery', ($event.target as HTMLInputElement).value)
        "
      />

      <div v-if="hasVisibleFilters" class="sidebar-filter-checks">
        <label v-if="showHideReviewed" class="checkbox-label">
          <input
            type="checkbox"
            :checked="hideReviewed"
            @change="
              emit(
                'update:hideReviewed',
                ($event.target as HTMLInputElement).checked,
              )
            "
          />
          <span>Скрыть просмотренные</span>
        </label>

        <label v-if="showHideAutoAccepted" class="checkbox-label">
          <input
            type="checkbox"
            :checked="hideAutoAccepted"
            @change="
              emit(
                'update:hideAutoAccepted',
                ($event.target as HTMLInputElement).checked,
              )
            "
          />
          <span>Скрыть автопринятые</span>
        </label>

        <label v-if="showOnlyUpdated" class="checkbox-label">
          <input
            type="checkbox"
            :checked="onlyUpdated"
            @change="
              emit(
                'update:onlyUpdated',
                ($event.target as HTMLInputElement).checked,
              )
            "
          />
          <span>Только обновлённые ({{ updatedCount }})</span>
        </label>

        <label v-if="showOnlyWithComments" class="checkbox-label">
          <input
            type="checkbox"
            :checked="onlyWithComments"
            @change="
              emit(
                'update:onlyWithComments',
                ($event.target as HTMLInputElement).checked,
              )
            "
          />
          <span>Только с комментариями ({{ commentedCount }})</span>
        </label>
      </div>
    </div>

    <div ref="scrollContainerRef" class="tree-scroll">
      <div v-if="isSwitching" class="tree-loading">
        <span class="spinner spinner-sm" aria-hidden="true" />
        <span>Загрузка файлов…</span>
      </div>

      <div v-else-if="visibleRows.length === 0" class="tree-empty">
        Нет файлов для отображения
      </div>

      <div
        v-else
        class="tree-virtual-container"
        :style="{ height: `${virtualizer.getTotalSize()}px` }"
      >
        <div
          v-for="vRow in virtualizer.getVirtualItems()"
          :key="visibleRows[vRow.index].id"
          class="tree-row-wrapper"
          :style="{
            transform: `translateY(${vRow.start}px)`,
            height: `${vRow.size}px`,
          }"
        >
          <div
            v-if="visibleRows[vRow.index].kind === 'dir'"
            role="button"
            tabindex="0"
            class="tree-row tree-dir"
            :aria-expanded="visibleRows[vRow.index].isExpanded"
            :class="{
              'tree-dir-reviewed': isDirAllReviewed(visibleRows[vRow.index]),
            }"
            :style="{ '--tree-depth': visibleRows[vRow.index].depth }"
            @click="toggleDir(visibleRows[vRow.index].id)"
            @keydown.enter.prevent="toggleDir(visibleRows[vRow.index].id)"
            @keydown.space.prevent="toggleDir(visibleRows[vRow.index].id)"
          >
            <input
              type="checkbox"
              class="review-check"
              :class="{
                'review-check-auto': isDirAllAutoAccepted(visibleRows[vRow.index]),
              }"
              :checked="isDirAllReviewed(visibleRows[vRow.index])"
              :indeterminate.prop="isDirIndeterminate(visibleRows[vRow.index])"
              :title="
                isDirAllAutoAccepted(visibleRows[vRow.index])
                  ? 'Все файлы в папке приняты автоматически'
                  : undefined
              "
              :aria-label="
                isDirAllReviewed(visibleRows[vRow.index])
                  ? `Снять отметку со всех файлов в папке ${visibleRows[vRow.index].name}`
                  : `Отметить все файлы в папке ${visibleRows[vRow.index].name} просмотренными`
              "
              @click.stop
              @keydown.space.stop
              @keydown.enter.stop
              @change="handleToggleDirReviewed(visibleRows[vRow.index])"
            />
            <img
              class="tree-icon"
              :src="
                resolveDirIconUrl(
                  visibleRows[vRow.index].name,
                  Boolean(visibleRows[vRow.index].isExpanded),
                  iconThemeMode,
                )
              "
              width="16"
              height="16"
              alt=""
              aria-hidden="true"
            />
            <span class="row-name" :title="visibleRows[vRow.index].fullPath">
              {{ visibleRows[vRow.index].name }}
            </span>
            <span class="dir-count tabular">
              {{ visibleRows[vRow.index].reviewedCount }}/{{
                visibleRows[vRow.index].fileCount
              }}
            </span>
          </div>

          <div
            v-else-if="visibleRows[vRow.index].entry"
            role="button"
            tabindex="0"
            class="tree-row tree-file"
            :aria-current="
              visibleRows[vRow.index].fullPath === selectedFilePath
                ? 'true'
                : undefined
            "
            :class="{
              'tree-file-selected':
                visibleRows[vRow.index].fullPath === selectedFilePath,
              'tree-file-reviewed':
                visibleRows[vRow.index].entry!.reviewStatus === 'reviewed',
            }"
            :style="{ '--tree-depth': visibleRows[vRow.index].depth }"
            @click="handleSelectFile(visibleRows[vRow.index].fullPath)"
            @keydown.enter.prevent="
              handleSelectFile(visibleRows[vRow.index].fullPath)
            "
            @keydown.space.prevent="
              handleSelectFile(visibleRows[vRow.index].fullPath)
            "
          >
            <input
              type="checkbox"
              class="review-check"
              :class="{
                'review-check-auto': isEntryAutoAccepted(
                  visibleRows[vRow.index].entry!,
                ),
              }"
              :checked="
                visibleRows[vRow.index].entry!.reviewStatus === 'reviewed'
              "
              :title="
                isEntryAutoAccepted(visibleRows[vRow.index].entry!)
                  ? autoAcceptTooltip(visibleRows[vRow.index].entry!)
                  : undefined
              "
              :aria-label="`Отметить ${visibleRows[vRow.index].name} просмотренным`"
              @click.stop
              @keydown.space.stop
              @keydown.enter.stop
              @change="emit('toggleReviewed', visibleRows[vRow.index].fullPath)"
            />
            <img
              class="tree-icon"
              :src="resolveFileIconUrl(visibleRows[vRow.index].fullPath, iconThemeMode)"
              width="16"
              height="16"
              alt=""
              aria-hidden="true"
            />
            <span class="row-name" :title="visibleRows[vRow.index].fullPath">
              {{ visibleRows[vRow.index].name }}
            </span>
            <span
              v-if="visibleRows[vRow.index].entry!.reviewStatus === 'updated'"
              class="badge badge-updated mini-badge"
              title="Файл изменился после прошлого просмотра"
            >
              Обн
            </span>
            <span
              v-else-if="visibleRows[vRow.index].entry!.mechanical"
              class="badge badge-mechanical mini-badge"
              :title="visibleRows[vRow.index].entry!.mechanical!.headline"
            >
              {{
                mechanicalShortLabel(
                  visibleRows[vRow.index].entry!.mechanical!.category,
                )
              }}
            </span>
            <span
              class="status-letter mono"
              :class="statusClass(visibleRows[vRow.index].entry!.status)"
            >
              {{ statusLetter(visibleRows[vRow.index].entry!.status) }}
            </span>
            <span class="file-stats mono">
              <span
                v-if="visibleRows[vRow.index].entry!.additions > 0"
                class="stat-add"
              >
                +{{ visibleRows[vRow.index].entry!.additions }}
              </span>
              <span
                v-if="visibleRows[vRow.index].entry!.deletions > 0"
                class="stat-del"
              >
                -{{ visibleRows[vRow.index].entry!.deletions }}
              </span>
            </span>
          </div>
        </div>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.sidebar {
  display: flex;
  flex-direction: column;
  background: var(--bg-surface);
  flex-shrink: 0;
  overflow: hidden;
}

.sidebar-header {
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 10px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
  user-select: none;
  flex-shrink: 0;
}

.sidebar-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.tab-count {
  font-size: 11px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--bg-elevated);
  color: var(--text-muted);
}

.sidebar-controls {
  padding: 8px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}

.stage-filter-banner {
  padding: 7px 8px;
  border-bottom: 1px solid var(--border-subtle);
  background: color-mix(in srgb, var(--accent-soft) 55%, var(--bg-canvas));
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}

.stage-filter-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.stage-filter-pill {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent);
  color: #ffffff;
  flex-shrink: 0;
}

.stage-filter-title {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stage-filter-clear {
  min-block-size: 20px;
  padding: 1px 5px;
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.stage-filter-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}

.stage-filter-progress {
  font-size: 11px;
  color: var(--text-secondary);
}

.stage-accept-btn {
  min-block-size: 22px;
  padding: 2px 8px;
  font-size: 11.5px;
}

.stage-accept-btn.is-accepted {
  color: var(--diff-add-text);
  border-color: color-mix(in srgb, var(--diff-add-text) 40%, transparent);
  background: var(--diff-add-bg);
}

.stage-next-btn {
  width: 100%;
  justify-content: center;
  min-block-size: 24px;
  padding: 2px 8px;
  font-size: 11.5px;
}

.stage-next-btn.is-ready {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  background: var(--accent-soft);
}

.search-input {
  width: 100%;
  height: 28px;
  font-size: 12.5px;
}

.sidebar-filter-checks {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
}

.checkbox-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--text-secondary);
  cursor: pointer;
}

.checkbox-label input[type="checkbox"] {
  margin: 0;
  cursor: pointer;
}

.total-stats {
  display: inline-flex;
  gap: 6px;
  font-size: 11.5px;
}

.tree-scroll {
  flex: 1;
  overflow: auto;
  position: relative;
}

.tree-empty {
  padding: 20px 12px;
  color: var(--text-muted);
  text-align: center;
  font-size: 12.5px;
}

.tree-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 28px 12px;
  color: var(--text-secondary);
  font-size: 12.5px;
}

.tree-virtual-container {
  position: relative;
  width: 100%;
}

.tree-row-wrapper {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
}

.tree-row {
  --tree-indent-base: 10px;
  --tree-indent-step: 14px;
  --tree-indent-guide: color-mix(in srgb, var(--text-muted) 32%, transparent);
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  gap: 5px;
  padding-left: calc(
    var(--tree-indent-base) + var(--tree-depth, 0) * var(--tree-indent-step)
  );
  padding-right: 8px;
  font-size: 12.5px;
  border-radius: 0;
  user-select: none;
}

.tree-row::before {
  content: "";
  position: absolute;
  inset-block: 0;
  left: var(--tree-indent-base);
  width: calc(var(--tree-depth, 0) * var(--tree-indent-step));
  pointer-events: none;
  background-image: linear-gradient(
    to right,
    transparent 6px,
    var(--tree-indent-guide) 6px,
    var(--tree-indent-guide) 7px,
    transparent 7px
  );
  background-size: var(--tree-indent-step) 100%;
  background-repeat: repeat-x;
}

.tree-dir {
  cursor: pointer;
  color: var(--text-secondary);
  font-weight: 500;
}

.tree-dir:hover {
  background: var(--bg-hover);
}

.tree-dir:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.tree-dir-reviewed .row-name {
  opacity: 0.62;
}

.tree-file {
  cursor: pointer;
  color: var(--text-primary);
}

.tree-file:hover {
  background: var(--bg-hover);
}

.tree-file:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.tree-file-selected {
  background: var(--bg-active) !important;
  color: var(--text-primary);
}

.tree-file-selected::after {
  content: "";
  position: absolute;
  inset-block: 0;
  left: 0;
  width: 2px;
  background: var(--accent);
  pointer-events: none;
}

.tree-file-selected .row-name {
  font-weight: 600;
  opacity: 1;
}

.tree-file-reviewed .row-name {
  opacity: 0.62;
}

.tree-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  display: block;
}

.row-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
}

.dir-count {
  font-size: 11px;
  color: var(--text-muted);
}

.review-check {
  margin: 0;
  cursor: pointer;
  flex-shrink: 0;
}

.review-check-auto {
  accent-color: var(--diff-add-text);
}

.status-letter {
  font-size: 11px;
  font-weight: 600;
  width: 12px;
  text-align: center;
}

.status-added {
  color: var(--diff-add-text);
}

.status-deleted {
  color: var(--diff-del-text);
}

.status-renamed {
  color: var(--diff-move-text);
}

.status-modified {
  color: var(--diff-upd-text);
}

.file-stats {
  display: inline-flex;
  gap: 4px;
  font-size: 11px;
  flex-shrink: 0;
}

.mini-badge {
  font-size: 10px;
  padding: 0 4px;
}
</style>
