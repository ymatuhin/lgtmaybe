<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import AppIcon from "./AppIcon.vue";
import type { WorkspaceTab } from "../composables/useWorkspaceTabs";
import { useI18n } from "../i18n";

const props = defineProps<{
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
const stripRef = ref<HTMLElement | null>(null);

watch(
  () => props.activeTabId,
  () => {
    void nextTick(() => {
      stripRef.value
        ?.querySelector<HTMLElement>(".tab-item.is-active")
        ?.scrollIntoView({ inline: "nearest", block: "nearest" });
    });
  },
  { flush: "post" },
);

function onAuxClick(event: MouseEvent, tabId: string) {
  if (event.button === 1) {
    event.preventDefault();
    emit("close", tabId);
  }
}

function onTabListKeyDown(event: KeyboardEvent) {
  const count = props.tabs.length;
  if (count <= 1) return;
  const currentIdx = props.tabs.findIndex((t) => t.id === props.activeTabId);
  if (currentIdx < 0) return;
  let nextIdx = -1;
  if (event.key === "ArrowRight") {
    nextIdx = (currentIdx + 1) % count;
  } else if (event.key === "ArrowLeft") {
    nextIdx = (currentIdx - 1 + count) % count;
  } else if (event.key === "Home") {
    nextIdx = 0;
  } else if (event.key === "End") {
    nextIdx = count - 1;
  }
  if (nextIdx < 0) return;
  event.preventDefault();
  const nextTab = props.tabs[nextIdx];
  if (!nextTab) return;
  emit("select", nextTab.id);
  void nextTick(() => {
    stripRef.value
      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
      [nextIdx]?.focus();
  });
}
</script>

<template>
  <nav
    class="tab-bar"
    :class="{ 'has-overlay-titlebar': overlayTitlebar }"
    :aria-label="m.tabs.tablistAria"
    data-tauri-drag-region="deep"
  >
    <div
      ref="stripRef"
      class="tab-strip"
      role="tablist"
      @keydown="onTabListKeyDown"
    >
      <div
        v-for="tab in tabs"
        :key="tab.id"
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
      >
        <button
          type="button"
          role="tab"
          class="tab-select-btn"
          :aria-selected="tab.id === activeTabId"
          :tabindex="tab.id === activeTabId ? 0 : -1"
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
        </button>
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
  flex: 0 1 auto;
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
  gap: 8px;
  height: 30px;
  min-width: 170px;
  max-width: 260px;
  padding: 0 8px 0 0;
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

.tab-select-btn {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  min-block-size: 0;
  flex: 1;
  height: 100%;
  padding: 0 4px 0 12px;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

button.tab-select-btn:hover:not(:disabled):not([aria-disabled="true"]) {
  background: transparent;
}

button.tab-select-btn:focus-visible {
  outline: none;
}

.tab-item:has(> .tab-select-btn:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.tab-item.is-active {
  background: var(--bg-header);
  color: var(--text-primary);
  border-color: var(--border-subtle);
}

.tab-item:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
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
  min-block-size: 0;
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

button.tab-close-btn:hover:not(:disabled):not([aria-disabled="true"]) {
  background: color-mix(in srgb, var(--text-primary) 12%, transparent);
  color: var(--text-primary);
}

.tab-new-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin-left: 4px;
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
