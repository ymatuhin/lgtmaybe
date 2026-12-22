<script setup lang="ts">
import { ref, useId } from "vue";

import type { DiffEngineMode, ViewMode } from "../types/ipc";

defineProps<{
  engineMode: DiffEngineMode;
  viewMode: ViewMode;
  ignoreWhitespace: boolean;
  collapseImports: boolean;
  wordWrap: boolean;
  allFilesCollapsed: boolean;
  hasComments: boolean;
}>();

const emit = defineEmits<{
  changeEngine: [engine: DiffEngineMode];
  changeViewMode: [mode: ViewMode];
  toggleIgnoreWhitespace: [];
  toggleCollapseImports: [];
  toggleWordWrap: [];
  toggleCollapseAll: [];
  openDiffSearch: [];
  clearComments: [];
  resetSession: [];
}>();

type FilterHelpKey = "whitespace" | "imports" | "wordWrap";

const baseId = useId();
const helpIds: Record<FilterHelpKey, { popover: string; title: string }> = {
  whitespace: {
    popover: `diff-filter-help-whitespace-${baseId}`,
    title: `diff-filter-help-whitespace-title-${baseId}`,
  },
  imports: {
    popover: `diff-filter-help-imports-${baseId}`,
    title: `diff-filter-help-imports-title-${baseId}`,
  },
  wordWrap: {
    popover: `diff-filter-help-wordwrap-${baseId}`,
    title: `diff-filter-help-wordwrap-title-${baseId}`,
  },
};
const openHelpKey = ref<FilterHelpKey | null>(null);
const moreMenuId = `diff-more-menu-${baseId}`;

function onHelpToggle(key: FilterHelpKey, event: Event) {
  const toggleEvent = event as ToggleEvent;
  if (toggleEvent.newState === "open") {
    openHelpKey.value = key;
  } else if (openHelpKey.value === key) {
    openHelpKey.value = null;
  }
}
</script>

<template>
  <div
    role="toolbar"
    class="global-diff-bar"
    aria-label="Общие настройки просмотра диффа"
  >
    <div class="bar-left">
      <div role="group" aria-label="Движок диффа" class="btn-group">
        <button
          type="button"
          :aria-pressed="engineMode === 'structural'"
          title="Сравнение по синтаксическому дереву (OmniDiff)"
          @click="emit('changeEngine', 'structural')"
        >
          Структурный
        </button>
        <button
          type="button"
          :aria-pressed="engineMode === 'line'"
          @click="emit('changeEngine', 'line')"
        >
          Построчный
        </button>
      </div>

      <div role="group" aria-label="Режим отображения" class="btn-group">
        <button
          type="button"
          :aria-pressed="viewMode === 'unified'"
          title="Клавиша s"
          @click="emit('changeViewMode', 'unified')"
        >
          Одна колонка
        </button>
        <button
          type="button"
          :aria-pressed="viewMode === 'split'"
          title="Клавиша s"
          @click="emit('changeViewMode', 'split')"
        >
          Две колонки
        </button>
      </div>

      <span role="separator" aria-orientation="vertical" class="bar-sep" />

      <div role="group" class="filter-checks" aria-label="Фильтры антишума">
        <div class="filter-item">
          <label class="check-toggle">
            <input
              type="checkbox"
              :checked="ignoreWhitespace"
              @change="emit('toggleIgnoreWhitespace')"
            />
            <span>Без пробелов</span>
          </label>
          <button
            type="button"
            class="filter-help-btn"
            :popovertarget="helpIds.whitespace.popover"
            :aria-expanded="openHelpKey === 'whitespace'"
            :aria-controls="helpIds.whitespace.popover"
            aria-label="Пояснение к фильтру «Без пробелов»"
          >
            ?
          </button>
          <div
            :id="helpIds.whitespace.popover"
            popover="auto"
            class="filter-help-popover"
            :aria-labelledby="helpIds.whitespace.title"
            @toggle="onHelpToggle('whitespace', $event)"
          >
            <div class="filter-help-header">
              <span :id="helpIds.whitespace.title" class="filter-help-title">
                Без пробелов
              </span>
              <button
                type="button"
                class="filter-help-close"
                :popovertarget="helpIds.whitespace.popover"
                popovertargetaction="hide"
                aria-label="Закрыть пояснение"
              >
                ✕
              </button>
            </div>
            <p class="filter-help-body">
              В <strong>Структурном</strong> режиме скрывает правки без изменения
              структуры кода (пробелы, отступы, переносы строк). В
              <strong>Построчном</strong> режиме игнорирует отступы и лишние
              пробелы внутри строк. Статус просмотра файлов не меняется.
            </p>
          </div>
        </div>

        <div class="filter-item">
          <label class="check-toggle">
            <input
              type="checkbox"
              :checked="collapseImports"
              @change="emit('toggleCollapseImports')"
            />
            <span>Свернуть импорты</span>
          </label>
          <button
            type="button"
            class="filter-help-btn"
            :popovertarget="helpIds.imports.popover"
            :aria-expanded="openHelpKey === 'imports'"
            :aria-controls="helpIds.imports.popover"
            aria-label="Пояснение к фильтру «Свернуть импорты»"
          >
            ?
          </button>
          <div
            :id="helpIds.imports.popover"
            popover="auto"
            class="filter-help-popover"
            :aria-labelledby="helpIds.imports.title"
            @toggle="onHelpToggle('imports', $event)"
          >
            <div class="filter-help-header">
              <span :id="helpIds.imports.title" class="filter-help-title">
                Свернуть импорты
              </span>
              <button
                type="button"
                class="filter-help-close"
                :popovertarget="helpIds.imports.popover"
                popovertargetaction="hide"
                aria-label="Закрыть пояснение"
              >
                ✕
              </button>
            </div>
            <p class="filter-help-body">
              Сворачивает внутри диффа блоки, где изменились только инструкции
              импорта и экспорта (<code>import</code>, <code>export</code>,
              <code>use</code>, <code>#include</code> и др.). Каждый свёрнутый
              блок можно раскрыть кнопкой «Раскрыть импорты».
            </p>
          </div>
        </div>

        <div class="filter-item">
          <label class="check-toggle">
            <input
              type="checkbox"
              :checked="wordWrap"
              @change="emit('toggleWordWrap')"
            />
            <span>Перенос строк</span>
          </label>
          <button
            type="button"
            class="filter-help-btn"
            :popovertarget="helpIds.wordWrap.popover"
            :aria-expanded="openHelpKey === 'wordWrap'"
            :aria-controls="helpIds.wordWrap.popover"
            aria-label="Пояснение к фильтру «Перенос строк»"
          >
            ?
          </button>
          <div
            :id="helpIds.wordWrap.popover"
            popover="auto"
            class="filter-help-popover"
            :aria-labelledby="helpIds.wordWrap.title"
            @toggle="onHelpToggle('wordWrap', $event)"
          >
            <div class="filter-help-header">
              <span :id="helpIds.wordWrap.title" class="filter-help-title">
                Перенос строк
              </span>
              <button
                type="button"
                class="filter-help-close"
                :popovertarget="helpIds.wordWrap.popover"
                popovertargetaction="hide"
                aria-label="Закрыть пояснение"
              >
                ✕
              </button>
            </div>
            <p class="filter-help-body">
              Переносит длинные строки на следующую строку. При отключении
              включается горизонтальная прокрутка кода без переноса.
            </p>
          </div>
        </div>
      </div>
    </div>

    <div class="bar-right">
      <button
        type="button"
        class="btn-subtle btn-reset"
        title="Поиск по тексту диффа (⌘F)"
        @click="emit('openDiffSearch')"
      >
        Поиск
      </button>
      <button
        type="button"
        class="btn-subtle btn-reset"
        :title="
          allFilesCollapsed
            ? 'Развернуть все файлы в ленте'
            : 'Свернуть все файлы в ленте'
        "
        @click="emit('toggleCollapseAll')"
      >
        {{ allFilesCollapsed ? "Развернуть все" : "Свернуть все" }}
      </button>
      <button
        type="button"
        class="btn-subtle more-btn"
        :popovertarget="moreMenuId"
        aria-label="Другие действия"
        title="Другие действия"
      >
        ⋯
      </button>
      <div :id="moreMenuId" popover="auto" class="more-menu">
        <button
          v-if="hasComments"
          type="button"
          class="more-menu-item"
          :popovertarget="moreMenuId"
          popovertargetaction="hide"
          @click="emit('clearComments')"
        >
          Сбросить комментарии…
        </button>
        <button
          type="button"
          class="more-menu-item"
          :popovertarget="moreMenuId"
          popovertargetaction="hide"
          @click="emit('resetSession')"
        >
          Сбросить сессию…
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.global-diff-bar {
  min-height: 36px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 4px 12px;
  background: var(--bg-canvas);
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
  user-select: none;
}

.bar-left,
.bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.btn-group {
  display: inline-flex;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 1px;
  gap: 1px;
}

.btn-group button {
  font-size: 11px;
  min-block-size: 22px;
  padding: 1px 8px;
}

.bar-sep {
  width: 1px;
  height: 18px;
  border-left: 1px solid var(--border-subtle);
}

.filter-checks {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.filter-item {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.check-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
  padding: 2px 4px;
  border-radius: var(--radius-sm);
}

.check-toggle:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.check-toggle input[type="checkbox"] {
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

.filter-help-popover {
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
  .filter-help-popover {
    inset: auto;
    margin-block: 6px;
    margin-inline: 0;
    position-area: block-end span-inline-end;
    position-try-fallbacks: flip-inline, flip-block, flip-block flip-inline;
  }
}

.filter-help-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  margin-bottom: 8px;
  border-bottom: 1px solid var(--border-subtle);
}

.filter-help-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.filter-help-close {
  width: 22px;
  height: 22px;
  min-block-size: 22px;
  padding: 0;
  justify-content: center;
  font-size: 11px;
  color: var(--text-muted);
}

.filter-help-body {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-secondary);
}

.filter-help-body code {
  font-family: var(--font-code);
  font-size: 11px;
  padding: 0 4px;
  border-radius: 3px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  color: var(--text-primary);
}

.more-btn {
  min-inline-size: 26px;
  justify-content: center;
  font-size: 13px;
  line-height: 1;
  color: var(--text-secondary);
}

.more-menu {
  min-width: 200px;
  padding: 4px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.34);
}

@supports (position-area: block-end) {
  .more-menu {
    inset: auto;
    margin-block: 4px;
    margin-inline: 0;
    position-area: block-end span-inline-start;
    position-try-fallbacks: flip-block;
  }
}

.more-menu-item {
  display: flex;
  width: 100%;
  justify-content: flex-start;
  padding: 5px 8px;
  border: 0;
  background: transparent;
  font-size: 12px;
  color: var(--diff-del-text);
}

.more-menu-item:hover,
.more-menu-item:focus-visible {
  background: var(--bg-hover);
}

.btn-reset {
  font-size: 11px;
  color: var(--text-secondary);
}
</style>
