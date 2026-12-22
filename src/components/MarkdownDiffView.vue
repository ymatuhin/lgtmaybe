<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { loadFileLines } from "../api/tauri";
import type { FileDiffDetail } from "../types/ipc";
import { safeRenderMarkdown } from "../utils/markdownPreview";

const props = defineProps<{
  detail: FileDiffDetail;
}>();

const previewMode = ref<"after" | "split">("after");
const beforeText = ref<string | null>(null);
const afterText = ref<string | null>(null);
const isLoading = ref(false);
const beforeEl = ref<HTMLElement | null>(null);
const afterEl = ref<HTMLElement | null>(null);

const hasBothSides = computed(
  () =>
    (beforeText.value?.length ?? 0) > 0 && (afterText.value?.length ?? 0) > 0,
);

watch(
  () => [props.detail.beforeHash, props.detail.afterHash],
  async ([beforeHash, afterHash], _prev, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    isLoading.value = true;
    try {
      const [beforeLines, afterLines] = await Promise.all([
        beforeHash && props.detail.beforeLineCount > 0
          ? loadFileLines(beforeHash).catch(() => null)
          : Promise.resolve(null),
        afterHash && props.detail.afterLineCount > 0
          ? loadFileLines(afterHash).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (cancelled) return;
      beforeText.value = beforeLines ? beforeLines.join("\n") : null;
      afterText.value = afterLines ? afterLines.join("\n") : null;
      if (!hasBothSides.value && previewMode.value === "split") {
        previewMode.value = "after";
      }
    } finally {
      if (!cancelled) {
        isLoading.value = false;
      }
    }
  },
  { immediate: true },
);

watch(
  [beforeEl, beforeText, previewMode],
  async ([el, text, mode], _prev, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    if (!el || mode !== "split" || text == null) return;
    await safeRenderMarkdown(el, text, () => cancelled);
  },
  { immediate: true, flush: "post" },
);

watch(
  [afterEl, afterText, beforeText, previewMode],
  async ([el, after, before, mode], _prev, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    if (!el) return;
    const text = mode === "after" ? (after ?? before) : after;
    if (text == null) return;
    await safeRenderMarkdown(el, text, () => cancelled);
  },
  { immediate: true, flush: "post" },
);
</script>

<template>
  <div class="md-preview">
    <div v-if="hasBothSides" class="md-controls">
      <div role="group" aria-label="Режим превью Markdown" class="btn-group">
        <button
          type="button"
          :aria-pressed="previewMode === 'after'"
          @click="previewMode = 'after'"
        >
          Стало
        </button>
        <button
          type="button"
          :aria-pressed="previewMode === 'split'"
          @click="previewMode = 'split'"
        >
          Было / Стало
        </button>
      </div>
    </div>

    <div v-if="isLoading" class="md-status">
      <span class="spinner spinner-sm" aria-hidden="true" />
      <span>Подготовка превью…</span>
    </div>

    <div
      v-else-if="previewMode === 'split' && hasBothSides"
      class="md-split"
    >
      <article class="md-pane">
        <header class="md-pane-title">Было</header>
        <div ref="beforeEl" class="md-prose" />
      </article>
      <article class="md-pane">
        <header class="md-pane-title">Стало</header>
        <div ref="afterEl" class="md-prose" />
      </article>
    </div>

    <article v-else class="md-single">
      <div
        v-if="afterText != null || beforeText != null"
        ref="afterEl"
        class="md-prose"
      />
      <p v-else class="md-empty">Файл пуст.</p>
    </article>
  </div>
</template>

<style scoped>
.md-preview {
  display: flex;
  flex-direction: column;
}

.md-controls {
  display: flex;
  align-items: center;
  padding: 6px 14px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-surface);
}

.btn-group {
  display: inline-flex;
  background: var(--bg-canvas);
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

.md-status {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 20px;
  color: var(--text-secondary);
}

.md-single {
  --md-content-width: 860px;
  padding: 24px 28px;
}

.md-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
  padding: 12px 16px;
}

.md-pane {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  overflow: hidden;
}

.md-pane-title {
  padding: 5px 12px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
}

.md-pane .md-prose {
  padding: 16px 18px;
}

.md-empty {
  color: var(--text-muted);
  margin: 0;
}

.md-single .md-empty {
  max-inline-size: var(--md-content-width);
  margin-inline: auto;
}

.md-prose {
  font-size: 15px;
  line-height: 1.65;
  color: var(--text-primary);
  overflow-wrap: break-word;
}

.md-prose :deep(h1),
.md-prose :deep(h2),
.md-prose :deep(h3),
.md-prose :deep(h4) {
  margin-block: 1.15em 0.45em;
  line-height: 1.3;
}

.md-prose :deep(h1:first-child),
.md-prose :deep(h2:first-child),
.md-prose :deep(p:first-child),
.md-prose :deep(.md-table-wrapper:first-child) {
  margin-block-start: 0;
}

.md-prose :deep(h1) {
  font-size: 1.45em;
  padding-bottom: 0.25em;
  border-bottom: 1px solid var(--border-subtle);
}

.md-prose :deep(h2) {
  font-size: 1.2em;
  padding-bottom: 0.2em;
  border-bottom: 1px solid var(--border-subtle);
}

.md-prose :deep(code) {
  font-family: var(--font-code);
  font-size: 0.9em;
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--bg-elevated);
}

.md-prose :deep(pre) {
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  overflow: auto;
}

.md-prose :deep(pre code) {
  padding: 0;
  background: transparent;
}

.md-prose :deep(blockquote) {
  margin: 0.85em 0;
  padding: 2px 12px;
  border-left: 3px solid var(--border-strong);
  color: var(--text-secondary);
}

.md-prose :deep(.md-table-wrapper) {
  max-inline-size: 100%;
  overflow-x: auto;
  margin-block: 0.9em;
}

.md-prose :deep(.md-table-wrapper:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}

.md-prose :deep(table) {
  border-collapse: collapse;
  inline-size: 100%;
  margin: 0;
  font-size: 14px;
}

.md-prose :deep(th),
.md-prose :deep(td) {
  border: 1px solid var(--border-subtle);
  padding: 6px 10px;
  text-align: left;
  word-break: normal;
  overflow-wrap: normal;
}

.md-prose :deep(th) {
  background: var(--bg-elevated);
}

.md-prose :deep(a) {
  color: var(--accent);
}

.md-prose :deep(img) {
  max-inline-size: 100%;
}

.md-single .md-prose :deep(> *) {
  max-inline-size: var(--md-content-width);
  margin-inline: auto;
}

.md-single .md-prose :deep(> .md-table-wrapper) {
  inline-size: max-content;
  min-inline-size: min(100%, var(--md-content-width));
  max-inline-size: 100%;
  margin-inline: auto;
}
</style>
