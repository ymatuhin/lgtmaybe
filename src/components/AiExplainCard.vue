<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import { computed, ref, watch } from "vue";

import type { FileExplanationState } from "../composables/useReviewWorkspace";
import { useI18n } from "../i18n";
import { safeRenderMarkdown } from "../utils/markdownPreview";

const props = defineProps<{
  state: FileExplanationState;
}>();

const emit = defineEmits<{
  toggleCollapse: [];
  refresh: [];
  close: [];
}>();

const { locale, m } = useI18n();
const contentRef = ref<HTMLElement | null>(null);

const lineLabel = computed(() => {
  const { startLine, endLine } = props.state;
  if (startLine == null) return null;
  return endLine != null && endLine !== startLine
    ? m.value.workspace.explainLinesLabel(startLine, endLine)
    : m.value.workspace.explainLineLabel(startLine);
});

watch(
  [contentRef, () => props.state.result?.explanation, () => props.state.collapsed, locale],
  async ([el, markdown, collapsed], _prev, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    if (!el || !markdown || collapsed) return;
    await safeRenderMarkdown(el, markdown, () => cancelled);
  },
  { immediate: true, flush: "post" },
);
</script>

<template>
  <section class="explain-card" :aria-label="m.aiExplain.sectionAria">
    <header class="explain-header">
      <button
        type="button"
        class="explain-toggle"
        :aria-expanded="!state.collapsed"
        @click="emit('toggleCollapse')"
      >
        <AppIcon name="chevron" class="explain-chevron" :class="{ 'is-expanded': !state.collapsed }" />
        <span class="explain-title">{{ m.aiExplain.title }}</span>
        <span v-if="lineLabel" class="badge">{{ lineLabel }}</span>
        <span v-if="state.result?.presetName" class="explain-meta">
          {{ state.result.presetName }}
        </span>
      </button>

      <div class="explain-actions">
        <button
          type="button"
          class="tiny-btn btn-subtle"
          :disabled="state.loading"
          :aria-label="m.aiExplain.refreshAria"
          :title="m.aiExplain.refreshAria"
          @click="emit('refresh')"
        >
          <AppIcon name="refresh" />
        </button>
        <button
          type="button"
          class="tiny-btn"
          :aria-label="m.aiExplain.closeAria"
          :title="m.common.close"
          @click="emit('close')"
        >
          <AppIcon name="close" />
        </button>
      </div>
    </header>

    <div v-if="!state.collapsed" class="explain-body">
      <strong v-if="state.question" class="question">{{ state.question }}</strong>
      <div v-if="state.loading" class="explain-status" role="status">
        <span class="spinner spinner-sm" aria-hidden="true" />
        <span>{{ m.aiExplain.analyzing }}</span>
      </div>
      <div v-else-if="state.error" class="explain-error" role="alert">
        {{ state.error }}
      </div>
      <div v-else-if="state.result" ref="contentRef" class="markdown-prose" />
    </div>
  </section>
</template>

<style scoped>
.question {
  display: block;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin-bottom: 8px;
}

.explain-card {
  margin: 8px 12px;
  border: 1px solid color-mix(in srgb, var(--accent) 38%, var(--border-subtle));
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--accent-soft) 24%, var(--bg-surface));
  overflow: hidden;
}

.explain-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--border-subtle);
  background: color-mix(in srgb, var(--bg-surface) 85%, var(--bg-canvas));
}

.explain-toggle {
  flex: 1;
  min-width: 0;
  justify-content: flex-start;
  padding: 2px 4px;
  min-block-size: 22px;
  gap: 6px;
}

.explain-chevron {
  color: var(--text-muted);
  transition: rotate 0.14s ease;
}

.explain-chevron.is-expanded {
  rotate: 90deg;
}

.explain-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.explain-meta {
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
}

.explain-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.tiny-btn {
  min-block-size: 22px;
  padding: 1px 6px;
  font-size: 11px;
}

.explain-body {
  padding: 10px 14px;
  font-size: 12px;
  line-height: 1.5;
}

.explain-status {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-secondary);
}

.explain-error {
  color: var(--diff-del-text);
  white-space: pre-wrap;
  word-break: break-word;
}

.markdown-prose :deep(p:first-child),
.markdown-prose :deep(ul:first-child),
.markdown-prose :deep(ol:first-child) {
  margin-top: 0;
}

.markdown-prose :deep(p:last-child),
.markdown-prose :deep(ul:last-child),
.markdown-prose :deep(ol:last-child) {
  margin-bottom: 0;
}

.markdown-prose :deep(ul),
.markdown-prose :deep(ol) {
  padding-left: 20px;
}

.markdown-prose :deep(code) {
  font-family: var(--font-code);
  font-size: 11px;
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
}

.markdown-prose :deep(pre) {
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  overflow: auto;
}

.markdown-prose :deep(pre code) {
  padding: 0;
  border: none;
  background: transparent;
}
</style>
