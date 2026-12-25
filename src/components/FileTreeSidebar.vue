<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import { computed, nextTick, ref, watch } from "vue";
import { useVirtualizer } from "@tanstack/vue-virtual";

import {
  formatMechanicalSummary,
  localizeAutoAcceptRuleName,
  useI18n,
} from "../i18n";
import type {
  DiffFileEntry,
  FileStatus,
  MechanicalCategory,
  ReviewStage,
} from "../types/ipc";
import {
  resolveDirIconUrl,
  resolveFileIconUrl,
  type IconThemeMode,
} from "../utils/fileIcons";
import {
  collectFullyReviewedDirIds,
  flattenVisibleTree,
  matchesFileFilter,
  type FileFilter,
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
  selectedStage?: ReviewStage | null;
  selectedStageNumber?: number | null;
  nextStage?: ReviewStage | null;
  totalAdditions: number;
  totalDeletions: number;
  searchQuery: string;
  fileFilter: FileFilter;
  isSwitching: boolean;
  iconPack?: string;
  iconThemeMode: IconThemeMode;
  width: number;
}>();

const emit = defineEmits<{
  "update:searchQuery": [value: string];
  "update:fileFilter": [value: FileFilter];
  selectFile: [path: string];
  toggleReviewed: [path: string];
  togglePathsReviewed: [paths: string[], reviewed: boolean];
  toggleStageReviewed: [paths: string[], reviewed: boolean, stageId: string];
  clearStageSelection: [];
  selectNextStage: [];
}>();

const { locale, m } = useI18n();
const collapsedDirs = ref(new Set<string>());
const focusedRowId = ref<string | null>(null);
const pendingFocusRowId = ref<string | null>(null);
const scrollContainerRef = ref<HTMLElement | null>(null);
let skipNextAutoScrollForPath: string | null = null;
let prevFullyReviewedDirs = new Set<string>();
let prevSearchQuery = props.searchQuery;

const autoAcceptedCount = computed(
  () =>
    props.entries.filter(
      (e) => e.autoAccepted && e.reviewStatus === "reviewed",
    ).length,
);

const filterLabels = computed<Record<FileFilter, string>>(
  () => m.value.sidebar.filters,
);

// Show only segments that actually narrow the list; keep the active one visible
const filterOptions = computed(() => {
  const total = props.entries.length;
  if (total === 0) return [];
  const narrowing = (["unreviewed", "updated"] as const)
    .map((value) => ({
      value,
      count: props.entries.filter((e) => matchesFileFilter(e, value)).length,
    }))
    .filter(
      (o) => (o.count > 0 && o.count < total) || o.value === props.fileFilter,
    );
  if (narrowing.length === 0) return [];
  const allOption = { value: "all" as const, count: total };
  return [allOption, ...narrowing];
});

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
  focusedRowId.value = null;
  pendingFocusRowId.value = null;
  prevFullyReviewedDirs = new Set();
  skipNextAutoScrollForPath = null;
}

function handleToggleStageReviewed() {
  if (!props.selectedStage || props.entries.length === 0) return;
  emit(
    "toggleStageReviewed",
    props.entries.map((e) => e.path),
    !isStageAllReviewed.value,
    props.selectedStage.id,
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

const activeTabRowId = computed<string | null>(() => {
  const rows = visibleRows.value;
  if (rows.length === 0) return null;
  let candidateId = rows[0].id;
  if (focusedRowId.value && rows.some((r) => r.id === focusedRowId.value)) {
    candidateId = focusedRowId.value;
  } else if (props.selectedFilePath) {
    const selectedRow = rows.find(
      (r) => r.kind === "file" && r.fullPath === props.selectedFilePath,
    );
    if (selectedRow) candidateId = selectedRow.id;
  }
  const virtualItems = virtualizer.value.getVirtualItems();
  if (
    virtualItems.length > 0 &&
    !virtualItems.some((item) => rows[item.index]?.id === candidateId)
  ) {
    return rows[virtualItems[0].index]?.id ?? candidateId;
  }
  return candidateId;
});

watch(
  () => virtualizer.value.getVirtualItems(),
  () => {
    if (pendingFocusRowId.value) {
      tryFocusPendingRow();
    }
  },
  { flush: "post" },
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

const ancestorsByPath = computed(() => {
  const map = new Map<string, string[]>();
  const walk = (nodes: TreeNode[], trail: string[]) => {
    for (const node of nodes) {
      if (node.kind === "file") {
        map.set(node.fullPath, trail);
      } else {
        walk(node.children, [...trail, node.id]);
      }
    }
  };
  walk(props.treeData.mainTree, []);
  return map;
});

const rowIndexByPath = computed(() => {
  const map = new Map<string, number>();
  visibleRows.value.forEach((row, idx) => {
    if (row.kind === "file") {
      map.set(row.fullPath, idx);
    }
  });
  return map;
});

watch(
  [() => props.selectedFilePath, () => props.isSwitching],
  async ([path, switching]) => {
    if (!path || switching) return;

    const shouldSkip = skipNextAutoScrollForPath === path;
    skipNextAutoScrollForPath = null;
    if (shouldSkip) return;

    const ancestors = ancestorsByPath.value.get(path);
    if (ancestors && ancestors.some((id) => collapsedDirs.value.has(id))) {
      const next = new Set(collapsedDirs.value);
      for (const id of ancestors) {
        next.delete(id);
      }
      collapsedDirs.value = next;
      await nextTick();
    }

    if (path !== props.selectedFilePath) return;

    const idx = rowIndexByPath.value.get(path) ?? -1;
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
  const next = new Set(collapsedDirs.value);
  if (next.has(dirId)) {
    next.delete(dirId);
  } else {
    next.add(dirId);
  }
  collapsedDirs.value = next;
}

function findRowElement(rowId: string): HTMLElement | null {
  const container = scrollContainerRef.value;
  if (!container) return null;
  const rows = container.querySelectorAll<HTMLElement>("[data-row-id]");
  for (const el of rows) {
    if (el.dataset.rowId === rowId) return el;
  }
  return null;
}

function tryFocusPendingRow(): boolean {
  const targetId = pendingFocusRowId.value;
  if (!targetId) return false;
  if (!visibleRows.value.some((r) => r.id === targetId)) {
    pendingFocusRowId.value = null;
    return false;
  }
  const el = findRowElement(targetId);
  if (!el) return false;
  pendingFocusRowId.value = null;
  el.focus();
  return true;
}

function handleRowFocus(rowId: string) {
  focusedRowId.value = rowId;
  if (pendingFocusRowId.value && pendingFocusRowId.value !== rowId) {
    pendingFocusRowId.value = null;
  }
}

async function focusRowByIndex(index: number) {
  const rows = visibleRows.value;
  if (index < 0 || index >= rows.length) return;
  const target = rows[index];
  focusedRowId.value = target.id;
  pendingFocusRowId.value = target.id;
  const container = scrollContainerRef.value;
  if (container && container.clientHeight > 0) {
    virtualizer.value.scrollToIndex(index, { align: "auto" });
  }
  await nextTick();
  tryFocusPendingRow();
}

function handleRowKeydown(
  event: KeyboardEvent,
  row: VisibleTreeRow,
  index: number,
) {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  switch (event.key) {
    case "ArrowDown":
      event.preventDefault();
      event.stopPropagation();
      if (index + 1 < visibleRows.value.length) {
        void focusRowByIndex(index + 1);
      }
      break;
    case "ArrowUp":
      event.preventDefault();
      event.stopPropagation();
      if (index - 1 >= 0) {
        void focusRowByIndex(index - 1);
      }
      break;
    case "ArrowRight":
      event.preventDefault();
      event.stopPropagation();
      if (row.kind === "dir") {
        if (!row.isExpanded) {
          toggleDir(row.id);
        } else {
          const next = visibleRows.value[index + 1];
          if (next && next.parentId === row.id) {
            void focusRowByIndex(index + 1);
          }
        }
      }
      break;
    case "ArrowLeft":
      event.preventDefault();
      event.stopPropagation();
      if (row.kind === "dir" && row.isExpanded) {
        toggleDir(row.id);
      } else if (row.parentId) {
        const parentIndex = visibleRows.value.findIndex(
          (r) => r.id === row.parentId,
        );
        if (parentIndex >= 0) {
          void focusRowByIndex(parentIndex);
        }
      }
      break;
    case "Home":
      event.preventDefault();
      event.stopPropagation();
      void focusRowByIndex(0);
      break;
    case "End":
      event.preventDefault();
      event.stopPropagation();
      void focusRowByIndex(visibleRows.value.length - 1);
      break;
    case "Enter":
      event.preventDefault();
      event.stopPropagation();
      if (row.kind === "dir") {
        toggleDir(row.id);
      } else {
        handleSelectFile(row.fullPath);
      }
      break;
    case " ":
      event.preventDefault();
      event.stopPropagation();
      if (row.kind === "dir") {
        handleToggleDirReviewed(row);
      } else {
        emit("toggleReviewed", row.fullPath);
      }
      break;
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

function statusLabel(status: FileStatus): string {
  return m.value.sidebar.fileStatus[status] ?? m.value.sidebar.fileStatus.modified;
}

function mechanicalShortLabel(category: MechanicalCategory): string {
  return m.value.sidebar.mechanicalShort[category];
}

function autoAcceptTooltip(entry: DiffFileEntry): string {
  const parts: string[] = [];
  if (entry.autoAcceptRuleName) {
    parts.push(
      m.value.sidebar.autoAcceptRulePrefix(
        localizeAutoAcceptRuleName(
          entry.autoAcceptRuleId,
          entry.autoAcceptRuleName,
          locale.value,
        ),
      ),
    );
  }
  if (entry.mechanical) {
    parts.push(formatMechanicalSummary(entry.mechanical, locale.value).headline);
  }
  return parts.join(" · ") || m.value.sidebar.autoAcceptFallback;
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
      return "";
  }
}
</script>

<template>
  <aside class="sidebar" :style="{ width: `${width}px` }">
    <div class="sidebar-header">
      <span class="sidebar-title">
        {{ m.sidebar.filesTitle }}
        <span
          v-if="!isSwitching"
          class="tab-count tabular"
          :title="
            autoAcceptedCount > 0
              ? m.sidebar.shownCountWithAuto(
                  treeData.visibleMainCount,
                  entries.length,
                  autoAcceptedCount,
                )
              : m.sidebar.shownCount(treeData.visibleMainCount, entries.length)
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
        <span
          v-if="selectedStageNumber != null"
          class="stage-filter-pill tabular"
        >
          {{ m.sidebar.stagePill(selectedStageNumber) }}
        </span>
        <span class="stage-filter-title" :title="selectedStage.title">
          {{ selectedStage.title }}
        </span>
        <button
          type="button"
          class="stage-filter-clear"
          :aria-label="m.sidebar.clearStageAria"
          :title="m.sidebar.showAllFilesTitle"
          @click="emit('clearStageSelection')"
        >
          <AppIcon name="close" />
        </button>
      </div>
      <div class="stage-filter-foot">
        <span class="stage-filter-progress tabular">
          {{ m.sidebar.stageReviewedProgress(stageReviewedCount, entries.length) }}
        </span>
        <button
          type="button"
          class="btn-subtle stage-accept-btn"
          :class="{ 'is-accepted': isStageAllReviewed }"
          :disabled="entries.length === 0"
          @click="handleToggleStageReviewed()"
        >
          {{
            isStageAllReviewed
              ? m.sidebar.stageReviewedDone
              : m.sidebar.markStageReviewed
          }}
        </button>
      </div>
      <button
        v-if="nextStage"
        type="button"
        class="btn-subtle stage-next-btn"
        :class="{ 'is-ready': isStageAllReviewed }"
        :title="
          selectedStageNumber != null
            ? m.sidebar.stageNextTitle(selectedStageNumber + 1, nextStage.title)
            : nextStage.title
        "
        @click="emit('selectNextStage')"
      >
        <span>{{ m.sidebar.nextStage }}</span>
        <span aria-hidden="true">→</span>
      </button>
    </div>

    <div class="sidebar-controls">
      <input
        type="search"
        class="search-input"
        :placeholder="m.sidebar.filterPlaceholder"
        :aria-label="m.sidebar.searchFileAria"
        :value="searchQuery"
        @input="
          emit('update:searchQuery', ($event.target as HTMLInputElement).value)
        "
      />

      <div
        v-if="filterOptions.length > 0"
        role="group"
        :aria-label="m.sidebar.showFilesAria"
        class="segmented filter-segments"
      >
        <button
          v-for="option in filterOptions"
          :key="option.value"
          type="button"
          :aria-pressed="fileFilter === option.value"
          @click="emit('update:fileFilter', option.value)"
        >
          {{ filterLabels[option.value] }}
          <span class="filter-count tabular">{{ option.count }}</span>
        </button>
      </div>
    </div>

    <div ref="scrollContainerRef" class="tree-scroll">
      <div v-if="isSwitching" class="tree-loading">
        <span class="spinner spinner-sm" aria-hidden="true" />
        <span>{{ m.sidebar.loadingFiles }}</span>
      </div>

      <div v-else-if="visibleRows.length === 0" class="tree-empty">
        {{ m.sidebar.noFilesToDisplay }}
      </div>

      <div
        v-else
        role="tree"
        :aria-label="m.sidebar.filesTitle"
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
            role="treeitem"
            :tabindex="visibleRows[vRow.index].id === activeTabRowId ? 0 : -1"
            :data-row-id="visibleRows[vRow.index].id"
            class="tree-row tree-dir"
            :aria-level="visibleRows[vRow.index].depth + 1"
            :aria-setsize="visibleRows[vRow.index].setSize"
            :aria-posinset="visibleRows[vRow.index].posInSet"
            :aria-expanded="Boolean(visibleRows[vRow.index].isExpanded)"
            aria-selected="false"
            :class="{
              'tree-dir-reviewed': isDirAllReviewed(visibleRows[vRow.index]),
            }"
            :style="{ '--tree-depth': visibleRows[vRow.index].depth }"
            @focus="handleRowFocus(visibleRows[vRow.index].id)"
            @click="toggleDir(visibleRows[vRow.index].id)"
            @keydown="handleRowKeydown($event, visibleRows[vRow.index], vRow.index)"
          >
            <input
              type="checkbox"
              tabindex="-1"
              class="review-check"
              :class="{
                'review-check-auto': isDirAllAutoAccepted(visibleRows[vRow.index]),
              }"
              :checked="isDirAllReviewed(visibleRows[vRow.index])"
              :indeterminate.prop="isDirIndeterminate(visibleRows[vRow.index])"
              :title="
                isDirAllAutoAccepted(visibleRows[vRow.index])
                  ? m.sidebar.allDirAutoAcceptedTitle
                  : undefined
              "
              :aria-label="
                isDirAllReviewed(visibleRows[vRow.index])
                  ? m.sidebar.unmarkDirAria(visibleRows[vRow.index].name)
                  : m.sidebar.markDirReviewedAria(visibleRows[vRow.index].name)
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
                  iconPack,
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
            role="treeitem"
            :tabindex="visibleRows[vRow.index].id === activeTabRowId ? 0 : -1"
            :data-row-id="visibleRows[vRow.index].id"
            class="tree-row tree-file"
            :aria-level="visibleRows[vRow.index].depth + 1"
            :aria-setsize="visibleRows[vRow.index].setSize"
            :aria-posinset="visibleRows[vRow.index].posInSet"
            :aria-selected="visibleRows[vRow.index].fullPath === selectedFilePath"
            :aria-label="`${visibleRows[vRow.index].name}, ${statusLabel(visibleRows[vRow.index].entry!.status)}`"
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
            @focus="handleRowFocus(visibleRows[vRow.index].id)"
            @click="handleSelectFile(visibleRows[vRow.index].fullPath)"
            @keydown="handleRowKeydown($event, visibleRows[vRow.index], vRow.index)"
          >
            <input
              type="checkbox"
              tabindex="-1"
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
              :aria-label="
                visibleRows[vRow.index].entry!.reviewStatus === 'reviewed'
                  ? m.sidebar.unmarkFileReviewedAria(visibleRows[vRow.index].name)
                  : m.sidebar.markFileReviewedAria(visibleRows[vRow.index].name)
              "
              @click.stop
              @keydown.space.stop
              @keydown.enter.stop
              @change="emit('toggleReviewed', visibleRows[vRow.index].fullPath)"
            />
            <img
              class="tree-icon"
              :src="resolveFileIconUrl(visibleRows[vRow.index].fullPath, iconThemeMode, iconPack)"
              width="16"
              height="16"
              alt=""
              aria-hidden="true"
            />
            <span
              class="row-name"
              :class="statusClass(visibleRows[vRow.index].entry!.status)"
              :title="`${visibleRows[vRow.index].fullPath} · ${statusLabel(visibleRows[vRow.index].entry!.status)}`"
            >
              {{ visibleRows[vRow.index].name }}
            </span>
            <span
              v-if="visibleRows[vRow.index].entry!.reviewStatus === 'updated'"
              class="badge badge-updated mini-badge"
              :title="m.sidebar.updatedBadgeTitle"
            >
              {{ m.sidebar.updatedBadge }}
            </span>
            <span
              v-else-if="visibleRows[vRow.index].entry!.mechanical"
              class="badge badge-mechanical mini-badge"
              :title="
                formatMechanicalSummary(
                  visibleRows[vRow.index].entry!.mechanical!,
                  locale,
                ).headline
              "
            >
              {{
                mechanicalShortLabel(
                  visibleRows[vRow.index].entry!.mechanical!.category,
                )
              }}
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
  max-width: min(540px, 38vw);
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
  background: var(--bg-toolbar);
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
  color: var(--text-muted);
}

.sidebar-controls {
  padding: 8px;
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
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--text-on-accent);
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
  font-size: 11px;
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
  font-size: 11px;
}

.stage-next-btn.is-ready {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  background: var(--accent-soft);
}

.search-input {
  width: 100%;
  height: 28px;
  font-size: 12px;
}

.filter-segments {
  display: flex;
  flex-wrap: wrap;
}

.filter-segments button {
  flex: 1 1 auto;
  min-width: 0;
  justify-content: center;
  gap: 4px;
  padding-inline: 6px;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.filter-count {
  color: var(--text-muted);
}

.total-stats {
  display: inline-flex;
  gap: 6px;
  font-size: 11px;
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
  font-size: 12px;
}

.tree-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 28px 12px;
  color: var(--text-secondary);
  font-size: 12px;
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
  font-size: 12px;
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

.tree-row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.tree-dir {
  cursor: pointer;
  color: var(--text-secondary);
  font-weight: 500;
}

.tree-dir:hover {
  background: var(--bg-hover);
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
  --checkbox-accent: var(--diff-add-text);
  accent-color: var(--diff-add-text);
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

.file-stats {
  display: inline-flex;
  gap: 4px;
  font-size: 11px;
  flex-shrink: 0;
}

.mini-badge {
  font-size: 11px;
  padding: 0 4px;
}
</style>
