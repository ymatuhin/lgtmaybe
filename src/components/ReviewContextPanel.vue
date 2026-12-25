<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import { computed, ref, watch } from "vue";

import {
  getOutsideStageEntries,
  OUTSIDE_STAGES_ID,
} from "../composables/useReviewWorkspace";
import { useI18n } from "../i18n";
import type {
  DiffFileEntry,
  ReviewContext,
  ReviewStage,
  ReviewStageFile,
} from "../types/ipc";
import { safeRenderMarkdown } from "../utils/markdownPreview";

interface StageViewItem {
  stage: ReviewStage;
  number: number;
  paths: string[];
  reviewedCount: number;
  allReviewed: boolean;
  indeterminate: boolean;
  files: Array<{ file: ReviewStageFile; entry?: DiffFileEntry }>;
}

const props = defineProps<{
  entries: DiffFileEntry[];
  selectedFilePath: string | null;
  reviewContext: ReviewContext | null;
  selectedStageId: string | null;
}>();

const emit = defineEmits<{
  selectFile: [path: string, stageId: string, symbol?: string | null];
  toggleStageSelection: [stageId: string];
  clearStageSelection: [];
  toggleStageReviewed: [paths: string[], reviewed: boolean, stageId: string];
}>();

const { locale, m } = useI18n();
const collapsedStageIds = ref(new Set<string>());
const summaryRef = ref<HTMLElement | null>(null);

const entriesByPath = computed(() => {
  const map = new Map<string, DiffFileEntry>();
  for (const entry of props.entries) {
    map.set(entry.path, entry);
  }
  return map;
});

const summaryMarkdown = computed(() => props.reviewContext?.summary?.trim() || "");

const stageItems = computed<StageViewItem[]>(() => {
  const stages = props.reviewContext?.stages ?? [];
  const lookup = entriesByPath.value;
  return stages.map((stage, idx) => {
    const paths: string[] = [];
    let reviewedCount = 0;
    const files = stage.files.map((file) => {
      const entry = lookup.get(file.path);
      if (entry) {
        paths.push(file.path);
        if (entry.reviewStatus === "reviewed") {
          reviewedCount += 1;
        }
      }
      return { file, entry };
    });
    const total = paths.length;
    return {
      stage,
      number: idx + 1,
      paths,
      reviewedCount,
      allReviewed: total > 0 && reviewedCount === total,
      indeterminate: reviewedCount > 0 && reviewedCount < total,
      files,
    };
  });
});

const outsideStageItem = computed(() => {
  const outsideEntries = getOutsideStageEntries(
    props.entries,
    props.reviewContext,
  );
  if (outsideEntries.length === 0) return null;
  const paths = outsideEntries.map((e) => e.path);
  let reviewedCount = 0;
  for (const entry of outsideEntries) {
    if (entry.reviewStatus === "reviewed") {
      reviewedCount += 1;
    }
  }
  const total = paths.length;
  return {
    id: OUTSIDE_STAGES_ID,
    paths,
    reviewedCount,
    allReviewed: total > 0 && reviewedCount === total,
    indeterminate: reviewedCount > 0 && reviewedCount < total,
    entries: outsideEntries,
  };
});

function handleToggleOutsideStagesReviewed() {
  const item = outsideStageItem.value;
  if (!item || item.paths.length === 0) return;
  emit("toggleStageReviewed", item.paths, !item.allReviewed, item.id);
}

watch(
  [() => props.reviewContext?.generatedAt, () => props.reviewContext?.scopeKey],
  () => {
    collapsedStageIds.value = new Set();
  },
);

watch(
  [summaryRef, summaryMarkdown, locale],
  ([el, markdown], _prev, onCleanup) => {
    if (!el || !markdown) return;
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    void safeRenderMarkdown(el, markdown, () => cancelled, { mode: "compact" });
  },
  { flush: "post", immediate: true },
);

function isStageCollapsed(stageId: string): boolean {
  return collapsedStageIds.value.has(stageId);
}

function toggleStageCollapse(stageId: string) {
  const next = new Set(collapsedStageIds.value);
  if (next.has(stageId)) {
    next.delete(stageId);
  } else {
    next.add(stageId);
  }
  collapsedStageIds.value = next;
}

function handleToggleStageReviewed(item: StageViewItem) {
  if (item.paths.length === 0) return;
  emit("toggleStageReviewed", item.paths, !item.allReviewed, item.stage.id);
}
</script>

<template>
  <div class="review-panel">
    <div v-if="!reviewContext" class="review-empty">
      <p>{{ m.reviewContext.emptyMain }}</p>
      <p class="muted mono">{{ m.reviewContext.emptyHint }}</p>
    </div>

    <div v-else class="review-scroll">
      <section v-if="summaryMarkdown" class="summary-card">
        <h2 class="section-heading">{{ m.reviewContext.summaryTitle }}</h2>
        <div ref="summaryRef" class="summary-markdown md-prose md-prose--compact" />
      </section>

      <div v-if="stageItems.length > 0" class="stages-section">
        <div class="stages-meta">
          <h2 class="section-heading">{{ m.reviewContext.stagesTitle }}</h2>
          <button
            v-if="selectedStageId"
            type="button"
            class="clear-stage-btn"
            @click="emit('clearStageSelection')"
          >
            {{ m.reviewContext.allFiles }}
          </button>
        </div>

        <section
          v-for="item in stageItems"
          :key="item.stage.id"
          class="stage-card"
          :class="{
            'stage-card-selected': item.stage.id === selectedStageId,
            'stage-card-reviewed': item.allReviewed,
          }"
        >
          <header class="stage-header">
            <button
              type="button"
              class="stage-collapse-btn"
              :aria-expanded="!isStageCollapsed(item.stage.id)"
              :aria-label="
                isStageCollapsed(item.stage.id)
                  ? m.reviewContext.expandStageAria(item.stage.title)
                  : m.reviewContext.collapseStageAria(item.stage.title)
              "
              :title="
                isStageCollapsed(item.stage.id)
                  ? m.reviewContext.expandStageTitle
                  : m.reviewContext.collapseStageTitle
              "
              @click="toggleStageCollapse(item.stage.id)"
            >
              <AppIcon
                name="chevron"
                class="stage-chevron"
                :class="{ 'is-expanded': !isStageCollapsed(item.stage.id) }"
              />
            </button>

            <button
              type="button"
              class="stage-select-btn"
              :aria-pressed="item.stage.id === selectedStageId"
              :title="
                item.stage.id === selectedStageId
                  ? m.reviewContext.clearStageTitle
                  : m.reviewContext.selectStageTitle
              "
              @click="emit('toggleStageSelection', item.stage.id)"
            >
              <span class="stage-num tabular">{{ item.number }}</span>
              <span class="stage-title">{{ item.stage.title }}</span>
            </button>

            <div class="stage-header-actions">
              <span
                class="stage-progress tabular"
                :title="
                  m.reviewContext.stageProgressTitle(
                    item.reviewedCount,
                    item.paths.length,
                  )
                "
              >
                {{ item.reviewedCount }}/{{ item.paths.length }}
              </span>
              <input
                type="checkbox"
                class="review-check"
                :disabled="item.paths.length === 0"
                :checked="item.allReviewed"
                :indeterminate.prop="item.indeterminate"
                :title="
                  item.allReviewed
                    ? m.reviewContext.unmarkStageTitle
                    : m.reviewContext.markStageTitle
                "
                :aria-label="
                  item.allReviewed
                    ? m.reviewContext.unmarkStageAria(item.stage.title)
                    : m.reviewContext.markStageAria(item.stage.title)
                "
                @change="handleToggleStageReviewed(item)"
              />
            </div>
          </header>

          <div v-if="!isStageCollapsed(item.stage.id)" class="stage-body">
            <p v-if="item.stage.description" class="stage-desc">
              {{ item.stage.description }}
            </p>

            <ul class="stage-files">
              <li
                v-for="{ file, entry } in item.files"
                :key="`${item.stage.id}-${file.path}`"
              >
                <button
                  type="button"
                  class="stage-file-btn"
                  :class="{
                    'stage-file-selected': file.path === selectedFilePath,
                    'stage-file-reviewed': entry?.reviewStatus === 'reviewed',
                  }"
                  @click="
                    emit('selectFile', file.path, item.stage.id, file.symbol)
                  "
                >
                  <span class="stage-file-top">
                    <span class="stage-file-path mono">{{ file.path }}</span>
                    <span
                      v-if="
                        entry && (entry.additions > 0 || entry.deletions > 0)
                      "
                      class="stage-file-stats mono"
                    >
                      <span v-if="entry.additions > 0" class="stat-add">
                        +{{ entry.additions }}
                      </span>
                      <span v-if="entry.deletions > 0" class="stat-del">
                        -{{ entry.deletions }}
                      </span>
                    </span>
                  </span>
                  <span v-if="file.symbol" class="stage-symbol mono">{{
                    file.symbol
                  }}</span>
                  <span v-if="file.note" class="stage-note">{{
                    file.note
                  }}</span>
                </button>
              </li>
            </ul>
          </div>
        </section>

        <section
          v-if="outsideStageItem"
          class="stage-card stage-card-outside"
          :class="{
            'stage-card-selected': outsideStageItem.id === selectedStageId,
            'stage-card-reviewed': outsideStageItem.allReviewed,
          }"
        >
          <header class="stage-header">
            <button
              type="button"
              class="stage-collapse-btn"
              :aria-expanded="!isStageCollapsed(outsideStageItem.id)"
              :aria-label="
                isStageCollapsed(outsideStageItem.id)
                  ? m.reviewContext.expandOutsideStagesAria
                  : m.reviewContext.collapseOutsideStagesAria
              "
              :title="
                isStageCollapsed(outsideStageItem.id)
                  ? m.reviewContext.expandStageTitle
                  : m.reviewContext.collapseStageTitle
              "
              @click="toggleStageCollapse(outsideStageItem.id)"
            >
              <AppIcon
                name="chevron"
                class="stage-chevron"
                :class="{ 'is-expanded': !isStageCollapsed(outsideStageItem.id) }"
              />
            </button>

            <button
              type="button"
              class="stage-select-btn"
              :aria-pressed="outsideStageItem.id === selectedStageId"
              :title="
                outsideStageItem.id === selectedStageId
                  ? m.reviewContext.clearStageTitle
                  : m.reviewContext.selectOutsideStagesTitle
              "
              @click="emit('toggleStageSelection', outsideStageItem.id)"
            >
              <span class="stage-title">
                {{ m.reviewContext.outsideStagesTitle(outsideStageItem.paths.length) }}
              </span>
            </button>

            <div class="stage-header-actions">
              <span
                class="stage-progress tabular"
                :title="
                  m.reviewContext.stageProgressTitle(
                    outsideStageItem.reviewedCount,
                    outsideStageItem.paths.length,
                  )
                "
              >
                {{ outsideStageItem.reviewedCount }}/{{ outsideStageItem.paths.length }}
              </span>
              <input
                type="checkbox"
                class="review-check"
                :disabled="outsideStageItem.paths.length === 0"
                :checked="outsideStageItem.allReviewed"
                :indeterminate.prop="outsideStageItem.indeterminate"
                :title="
                  outsideStageItem.allReviewed
                    ? m.reviewContext.unmarkStageTitle
                    : m.reviewContext.markStageTitle
                "
                :aria-label="
                  outsideStageItem.allReviewed
                    ? m.reviewContext.unmarkOutsideStagesAria
                    : m.reviewContext.markOutsideStagesAria
                "
                @change="handleToggleOutsideStagesReviewed"
              />
            </div>
          </header>

          <div v-if="!isStageCollapsed(outsideStageItem.id)" class="stage-body">
            <ul class="stage-files">
              <li
                v-for="entry in outsideStageItem.entries"
                :key="`${outsideStageItem.id}-${entry.path}`"
              >
                <button
                  type="button"
                  class="stage-file-btn"
                  :class="{
                    'stage-file-selected': entry.path === selectedFilePath,
                    'stage-file-reviewed': entry.reviewStatus === 'reviewed',
                  }"
                  @click="emit('selectFile', entry.path, outsideStageItem.id, null)"
                >
                  <span class="stage-file-top">
                    <span class="stage-file-path mono">{{ entry.path }}</span>
                    <span
                      v-if="entry.additions > 0 || entry.deletions > 0"
                      class="stage-file-stats mono"
                    >
                      <span v-if="entry.additions > 0" class="stat-add">
                        +{{ entry.additions }}
                      </span>
                      <span v-if="entry.deletions > 0" class="stat-del">
                        -{{ entry.deletions }}
                      </span>
                    </span>
                  </span>
                </button>
              </li>
            </ul>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.review-panel {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.review-empty {
  padding: 14px 12px;
  color: var(--text-secondary);
  font-size: 12px;
}

.review-empty p {
  margin: 0 0 8px;
  line-height: 1.45;
}

.review-empty .muted {
  color: var(--text-muted);
  font-size: 11px;
  word-break: break-word;
}

.review-scroll {
  flex: 1;
  overflow: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.section-heading {
  margin: 0;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}

.summary-card {
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.stages-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.stages-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 0 2px;
}

.clear-stage-btn {
  min-block-size: 20px;
  padding: 1px 6px;
  font-size: 11px;
  color: var(--accent);
  flex-shrink: 0;
}

.stage-card {
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 6px 8px;
}

.stage-card-selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent-soft) 42%, var(--bg-canvas));
}

.stage-card-reviewed .stage-title {
  opacity: 0.7;
}

.stage-card-reviewed .stage-num {
  background: var(--diff-add-bg);
  color: var(--diff-add-text);
}

.stage-header {
  display: flex;
  align-items: flex-start;
  gap: 4px;
}

.stage-collapse-btn {
  min-block-size: 28px;
  width: 28px;
  padding: 0;
  justify-content: center;
  color: var(--text-secondary);
  flex-shrink: 0;
}

.stage-collapse-btn:hover {
  color: var(--text-primary);
}

.stage-chevron {
  display: block;
}

.stage-chevron.is-expanded {
  transform: rotate(90deg);
}

@media (prefers-reduced-motion: no-preference) {
  .stage-chevron {
    transition: transform 0.14s ease;
  }
}

.stage-select-btn {
  flex: 1;
  min-width: 0;
  min-block-size: 28px;
  padding: 4px 4px;
  align-items: flex-start;
  gap: 6px;
  white-space: normal;
  text-align: left;
  border-color: transparent;
}

.stage-select-btn[aria-pressed="true"] {
  background: transparent;
  border-color: transparent;
}

.stage-num {
  width: 18px;
  height: 18px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.stage-title {
  font-size: 12px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--text-primary);
}

.stage-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  min-block-size: 28px;
}

.stage-progress {
  font-size: 11px;
  color: var(--text-muted);
}

.review-check {
  margin: 0;
  cursor: pointer;
  flex-shrink: 0;
}

.stage-body {
  margin-top: 4px;
}

.stage-desc {
  margin: 2px 0 6px;
  font-size: 12px;
  color: var(--text-secondary);
}

.stage-files {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.stage-file-btn {
  width: 100%;
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
  padding: 5px 6px;
  border-radius: var(--radius-sm);
  white-space: normal;
  text-align: left;
}

.stage-file-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
}

.stage-file-selected {
  background: var(--bg-active);
}

.stage-file-reviewed {
  opacity: 0.65;
}

.stage-file-path {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  word-break: break-all;
}

.stage-file-stats {
  display: inline-flex;
  gap: 4px;
  font-size: 11px;
  flex-shrink: 0;
}

.stage-symbol {
  font-size: 11px;
  color: var(--accent);
}

.stage-note {
  font-size: 11px;
  color: var(--text-muted);
}
</style>
