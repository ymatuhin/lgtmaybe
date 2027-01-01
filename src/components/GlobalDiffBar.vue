<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import { ref, useId } from "vue";

import { useI18n } from "../i18n";
import type { ViewMode } from "../types/ipc";

defineProps<{
  viewMode: ViewMode;
  ignoreWhitespace: boolean;
  collapseImports: boolean;
  wordWrap: boolean;
  compactSplit?: boolean;
  allFilesCollapsed: boolean;
}>();

const emit = defineEmits<{
  changeViewMode: [mode: ViewMode];
  toggleIgnoreWhitespace: [];
  toggleCollapseImports: [];
  toggleWordWrap: [];
  toggleCompactSplit: [];
  toggleCollapseAll: [];
  openDiffSearch: [];
  resetSession: [];
}>();

type FilterHelpKey = "whitespace" | "imports";

const { m } = useI18n();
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
    :aria-label="m.diffBar.toolbarAria"
  >
    <div class="bar-left">
      <div role="group" :aria-label="m.diffBar.viewModeAria" class="segmented btn-group">
        <button
          type="button"
          :aria-pressed="viewMode === 'unified'"
          :aria-label="m.diffBar.unified"
          :title="`${m.diffBar.unified} (${m.diffBar.shortcutS})`"
          @click="emit('changeViewMode', 'unified')"
        >
          <AppIcon name="unified" small />
        </button>
        <button
          type="button"
          :aria-pressed="viewMode === 'split'"
          :aria-label="m.diffBar.split"
          :title="`${m.diffBar.split} (${m.diffBar.shortcutS})`"
          @click="emit('changeViewMode', 'split')"
        >
          <AppIcon name="split" small />
        </button>
      </div>

      <span role="separator" aria-orientation="vertical" class="bar-sep" />

      <div role="group" class="filter-checks" :aria-label="m.diffBar.filtersAria">
        <div class="filter-item">
          <label class="check-toggle">
            <input
              type="checkbox"
              :checked="ignoreWhitespace"
              @change="emit('toggleIgnoreWhitespace')"
            />
            <span>{{ m.diffBar.ignoreWhitespace }}</span>
          </label>
          <button
            type="button"
            class="filter-help-btn"
            :popovertarget="helpIds.whitespace.popover"
            :aria-expanded="openHelpKey === 'whitespace'"
            :aria-controls="helpIds.whitespace.popover"
            :aria-label="m.diffBar.ignoreWhitespaceHelpAria"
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
                {{ m.diffBar.ignoreWhitespace }}
              </span>
              <button
                type="button"
                class="filter-help-close"
                :popovertarget="helpIds.whitespace.popover"
                popovertargetaction="hide"
                :aria-label="m.diffBar.closeHelpAria"
              >
                <AppIcon name="close" />
              </button>
            </div>
            <p class="filter-help-body">
              {{ m.diffBar.ignoreWhitespaceHelpBeforeStructural
              }}<strong>{{ m.diffBar.structuralModeLabel }}</strong
              >{{ m.diffBar.ignoreWhitespaceHelpBetween
              }}<strong>{{ m.diffBar.lineModeLabel }}</strong
              >{{ m.diffBar.ignoreWhitespaceHelpAfterLine }}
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
            <span>{{ m.diffBar.collapseImports }}</span>
          </label>
          <button
            type="button"
            class="filter-help-btn"
            :popovertarget="helpIds.imports.popover"
            :aria-expanded="openHelpKey === 'imports'"
            :aria-controls="helpIds.imports.popover"
            :aria-label="m.diffBar.collapseImportsHelpAria"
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
                {{ m.diffBar.collapseImports }}
              </span>
              <button
                type="button"
                class="filter-help-close"
                :popovertarget="helpIds.imports.popover"
                popovertargetaction="hide"
                :aria-label="m.diffBar.closeHelpAria"
              >
                <AppIcon name="close" />
              </button>
            </div>
            <p class="filter-help-body">
              {{ m.diffBar.collapseImportsHelpBeforeCodes }}<code>import</code>,
              <code>export</code>, <code>use</code>, <code>#include</code
              >{{ m.diffBar.collapseImportsHelpAfterCodes }}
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
            <span>{{ m.diffBar.wordWrap }}</span>
          </label>
        </div>

        <div v-if="viewMode === 'split'" class="filter-item">
          <label class="check-toggle">
            <input
              type="checkbox"
              :checked="Boolean(compactSplit)"
              @change="emit('toggleCompactSplit')"
            />
            <span>{{ m.diffBar.compactSplit }}</span>
          </label>
        </div>
      </div>
    </div>

    <div class="bar-right">
      <button
        type="button"
        :aria-label="m.diffBar.search"
        :title="m.diffBar.searchTitle"
        @click="emit('openDiffSearch')"
      >
        <AppIcon name="search" />
      </button>
      <button
        type="button"
        :aria-label="allFilesCollapsed ? m.diffBar.expandAll : m.diffBar.collapseAll"
        :title="
          allFilesCollapsed
            ? m.diffBar.expandAllFilesTitle
            : m.diffBar.collapseAllFilesTitle
        "
        @click="emit('toggleCollapseAll')"
      >
        <AppIcon :name="allFilesCollapsed ? 'expand' : 'collapse'" />
      </button>
      <button
        type="button"
        :popovertarget="moreMenuId"
        :aria-label="m.diffBar.moreActions"
        :title="m.diffBar.moreActions"
      >
        <AppIcon name="more" />
      </button>
      <div :id="moreMenuId" popover="auto" class="more-menu">
        <button
          type="button"
          class="more-menu-item"
          :popovertarget="moreMenuId"
          popovertargetaction="hide"
          @click="emit('resetSession')"
        >
          {{ m.diffBar.resetSession }}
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
  gap: 8px;
  padding: 4px 12px;
  background: var(--bg-toolbar);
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

.bar-right {
  gap: 4px;
}

.bar-right > button,
.btn-group > button {
  width: 28px;
  padding: 0;
  justify-content: center;
}

.bar-right > button {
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
</style>
