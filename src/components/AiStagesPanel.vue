<script setup lang="ts">
import { computed, ref, watch } from "vue";

import type {
  AiGroupingResult,
  AiStage,
  AiStageFile,
  DiffFileEntry,
} from "../types/ipc";

interface StageViewItem {
  stage: AiStage;
  number: number;
  paths: string[];
  reviewedCount: number;
  allReviewed: boolean;
  indeterminate: boolean;
  files: Array<{ file: AiStageFile; entry?: DiffFileEntry }>;
}

const props = defineProps<{
  entries: DiffFileEntry[];
  selectedFilePath: string | null;
  aiGrouping: AiGroupingResult | null;
  selectedStageId: string | null;
  isRunning: boolean;
  error: string | null;
}>();

const emit = defineEmits<{
  selectFile: [path: string, stageId: string, symbol?: string | null];
  toggleStageSelection: [stageId: string];
  clearStageSelection: [];
  toggleStageReviewed: [paths: string[], reviewed: boolean];
  runGrouping: [];
}>();

const collapsedStageIds = ref(new Set<string>());

const entriesByPath = computed(() => {
  const map = new Map<string, DiffFileEntry>();
  for (const entry of props.entries) {
    map.set(entry.path, entry);
  }
  return map;
});

const stageItems = computed<StageViewItem[]>(() => {
  const stages = props.aiGrouping?.stages ?? [];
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

watch(
  () => props.aiGrouping?.generatedAt,
  () => {
    collapsedStageIds.value = new Set();
  },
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
  emit("toggleStageReviewed", item.paths, !item.allReviewed);
}
</script>

<template>
  <div class="ai-panel">
    <div class="ai-actions">
      <button
        type="button"
        class="btn-primary ai-run-btn"
        :disabled="isRunning || entries.length === 0"
        @click="emit('runGrouping')"
      >
        <span v-if="isRunning" class="spinner spinner-sm" aria-hidden="true" />
        <span>
          {{
            isRunning
              ? "Разбиваю на этапы…"
              : aiGrouping
                ? "Разбить на этапы заново (ИИ)"
                : "Разбить на этапы (ИИ)"
          }}
        </span>
      </button>
    </div>

    <div v-if="error" class="ai-error" role="alert">
      <strong>Не удалось разбить на этапы:</strong>
      <p>{{ error }}</p>
    </div>

    <div v-if="!aiGrouping && isRunning" class="ai-loading" role="status">
      <span class="spinner spinner-sm" aria-hidden="true" />
      <span>ИИ разбивает изменения на этапы…</span>
    </div>

    <div v-else-if="!aiGrouping" class="ai-empty">
      <p>
        Нажмите «Разбить на этапы (ИИ)», чтобы ИИ разделил дифф на смысловые
        этапы.
      </p>
      <p class="muted">
        Режим отправки полного диффа и автозапуск настраиваются в «Настройки →
        Этапы (ИИ)».
      </p>
    </div>

    <div v-else class="stages-list">
      <div class="stages-meta">
        <span class="stages-meta-cli">CLI: {{ aiGrouping.presetName }}</span>
        <button
          v-if="selectedStageId"
          type="button"
          class="clear-stage-btn"
          @click="emit('clearStageSelection')"
        >
          Все файлы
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
                ? `Развернуть этап «${item.stage.title}»`
                : `Свернуть этап «${item.stage.title}»`
            "
            :title="
              isStageCollapsed(item.stage.id)
                ? 'Развернуть этап'
                : 'Свернуть этап'
            "
            @click="toggleStageCollapse(item.stage.id)"
          >
            <svg
              class="stage-chevron"
              :class="{ 'is-expanded': !isStageCollapsed(item.stage.id) }"
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M6 3.5L10.5 8L6 12.5"
                stroke="currentColor"
                stroke-width="1.75"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>

          <button
            type="button"
            class="stage-select-btn"
            :aria-pressed="item.stage.id === selectedStageId"
            :title="
              item.stage.id === selectedStageId
                ? 'Отменить выбор этапа'
                : 'Выбрать этап и показать его файлы'
            "
            @click="emit('toggleStageSelection', item.stage.id)"
          >
            <span class="stage-num tabular">{{ item.number }}</span>
            <span class="stage-title">{{ item.stage.title }}</span>
          </button>

          <div class="stage-header-actions">
            <span
              class="stage-progress tabular"
              :title="`Просмотрено файлов этапа: ${item.reviewedCount} из ${item.paths.length}`"
            >
              {{ item.reviewedCount }}/{{ item.paths.length }}
            </span>
            <input
              type="checkbox"
              class="review-check"
              :checked="item.allReviewed"
              :indeterminate.prop="item.indeterminate"
              :title="
                item.allReviewed
                  ? 'Снять отметку «Просмотрено» со всего этапа'
                  : 'Отметить этап просмотренным'
              "
              :aria-label="
                item.allReviewed
                  ? `Снять отметку со всех файлов этапа «${item.stage.title}»`
                  : `Отметить этап «${item.stage.title}» просмотренным`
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
                @click="emit('selectFile', file.path, item.stage.id, file.symbol)"
              >
                <span class="stage-file-top">
                  <span class="stage-file-path mono">{{ file.path }}</span>
                  <span
                    v-if="entry && (entry.additions > 0 || entry.deletions > 0)"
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
                <span v-if="file.note" class="stage-note">{{ file.note }}</span>
              </button>
            </li>
          </ul>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.ai-panel {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ai-actions {
  padding: 10px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ai-run-btn {
  width: 100%;
  justify-content: center;
}

.ai-error {
  margin: 8px;
  padding: 8px 10px;
  border-radius: var(--radius-md);
  background: var(--diff-del-bg);
  border: 1px solid color-mix(in srgb, var(--diff-del-text) 40%, transparent);
  color: var(--text-primary);
  font-size: 12px;
}

.ai-error p {
  margin: 4px 0 0;
  white-space: pre-wrap;
  word-break: break-word;
}

.ai-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 18px 12px;
  color: var(--text-secondary);
  font-size: 12px;
}

.ai-empty {
  padding: 18px 12px;
  color: var(--text-secondary);
  font-size: 12px;
}

.ai-empty .muted {
  color: var(--text-muted);
  font-size: 12px;
}

.stages-list {
  flex: 1;
  overflow: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.stages-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
  padding: 0 2px;
}

.stages-meta-cli {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
