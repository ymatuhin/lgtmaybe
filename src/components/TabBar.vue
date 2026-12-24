<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import type { WorkspaceTab } from "../composables/useWorkspaceTabs";
import { useI18n } from "../i18n";

defineProps<{
  tabs: WorkspaceTab[];
  activeTabId: string;
  overlayTitlebar?: boolean;
}>();

const emit = defineEmits<{
  select: [tabId: string];
  close: [tabId: string];
  newTab: [];
}>();

const { m } = useI18n();

function onAuxClick(event: MouseEvent, tabId: string) {
  if (event.button === 1) {
    event.preventDefault();
    emit("close", tabId);
  }
}
</script>

<template>
  <nav
    class="tab-bar"
    :class="{ 'has-overlay-titlebar': overlayTitlebar }"
    :aria-label="m.tabs.tablistAria"
    data-tauri-drag-region="deep"
  >
    <div class="tab-strip" role="tablist">
      <div
        v-for="tab in tabs"
        :key="tab.id"
        role="tab"
        :aria-selected="tab.id === activeTabId"
        :tabindex="tab.id === activeTabId ? 0 : -1"
        class="tab-item"
        :class="{
          'is-active': tab.id === activeTabId,
          'has-update': tab.hasUpdate,
        }"
        :title="
          tab.repoPath
            ? tab.branch
              ? `${tab.title ?? tab.repoPath} (${tab.branch}) — ${tab.repoPath}`
              : `${tab.title ?? tab.repoPath} — ${tab.repoPath}`
            : m.tabs.untitledTab
        "
        @click="emit('select', tab.id)"
        @auxclick="onAuxClick($event, tab.id)"
        @keydown.enter.prevent="emit('select', tab.id)"
        @keydown.space.prevent="emit('select', tab.id)"
      >
        <span class="tab-label">
          <span
            v-if="tab.hasUpdate"
            class="tab-update-dot"
            :title="m.tabs.updatedBadgeTitle"
            aria-hidden="true"
          />
          <span class="tab-title">
            {{ tab.title || m.tabs.untitledTab }}
          </span>
          <span v-if="tab.branch" class="tab-branch">
            {{ tab.branch }}
          </span>
        </span>
        <button
          type="button"
          class="tab-close-btn"
          :aria-label="m.tabs.closeTabAria(tab.title || m.tabs.untitledTab)"
          :title="m.tabs.closeTab"
          @click.stop="emit('close', tab.id)"
        >
          <AppIcon name="close" small />
        </button>
      </div>

      <button
        type="button"
        class="tab-new-btn"
        :aria-label="m.tabs.newTab"
        :title="m.tabs.newTabTitle"
        @click="emit('newTab')"
      >
        <AppIcon name="plus" />
      </button>
    </div>
  </nav>
</template>

<style scoped>
.tab-bar {
  display: flex;
  align-items: center;
  min-height: 38px;
  padding: 4px 10px;
  background: var(--bg-canvas);
  border-bottom: 1px solid var(--border-subtle);
  user-select: none;
  flex-shrink: 0;
}

.tab-bar.has-overlay-titlebar {
  min-height: calc(44px / var(--ui-zoom));
  padding-block: clamp(
    0px,
    calc((44px / var(--ui-zoom) - 30px) / 2),
    calc(7px / var(--ui-zoom))
  );
  padding-left: calc(92px / var(--ui-zoom));
}

.tab-strip {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex: 1;
  overflow-x: auto;
  scrollbar-width: none;
}

.tab-strip::-webkit-scrollbar {
  display: none;
}

.tab-item {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 30px;
  min-width: 170px;
  max-width: 260px;
  padding: 0 8px 0 12px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.tab-item:hover {
  background: color-mix(in srgb, var(--bg-header) 65%, transparent);
  color: var(--text-primary);
}

.tab-item.is-active {
  background: var(--bg-header);
  color: var(--text-primary);
  border-color: var(--border-subtle);
}

.tab-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.tab-update-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--accent);
  flex-shrink: 0;
}

.tab-title {
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tab-branch {
  color: var(--text-muted);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex-shrink: 1;
  min-width: 0;
}

.tab-close-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  opacity: 0;
  flex-shrink: 0;
}

.tab-item:hover .tab-close-btn,
.tab-item.is-active .tab-close-btn,
.tab-close-btn:focus-visible {
  opacity: 1;
}

.tab-close-btn:hover {
  background: var(--bg-elevated);
  color: var(--text-primary);
}

.tab-new-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin-left: 2px;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  flex-shrink: 0;
}

.tab-new-btn:hover {
  background: var(--bg-elevated);
  color: var(--text-primary);
}
</style>
