<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { loadFileLines } from "../api/tauri";
import { useI18n } from "../i18n";
import type {
  FileDiffDetail,
  FileStatus,
  MarkdownPreviewMode,
} from "../types/ipc";
import {
  safeRenderMarkdownDiff,
  type MarkdownDiffRenderResult,
} from "../utils/markdownDiff";
import {
  highlightRenderedCodeBlocks,
  safeRenderMarkdown,
} from "../utils/markdownPreview";

const props = defineProps<{
  detail: FileDiffDetail;
  status?: FileStatus;
  previewMode: MarkdownPreviewMode;
  shikiTheme?: string;
}>();

const { locale, m } = useI18n();
const beforeText = ref<string | null>(null);
const afterText = ref<string | null>(null);
const isLoading = ref(false);
const beforeEl = ref<HTMLElement | null>(null);
const afterEl = ref<HTMLElement | null>(null);
const renderVersion = ref(0);
let diffRenderResult: MarkdownDiffRenderResult | null = null;

const hasBeforeText = computed(() => (beforeText.value?.length ?? 0) > 0);
const hasAfterText = computed(() => (afterText.value?.length ?? 0) > 0);
const hasBothSides = computed(
  () => hasBeforeText.value && hasAfterText.value,
);
const effectivePreviewMode = computed<MarkdownPreviewMode>(() =>
  hasBothSides.value ? props.previewMode : "after",
);

const wholeDocumentTone = computed<"added" | "deleted" | null>(() => {
  if (isLoading.value || hasBothSides.value) return null;
  if (!props.detail.isShowingSinceLastReview) {
    if (props.status === "deleted") return "deleted";
    if (props.status === "added" || props.status === "untracked") {
      return "added";
    }
  }
  if (hasBeforeText.value && !hasAfterText.value) return "deleted";
  if (!hasBeforeText.value && hasAfterText.value) return "added";
  return null;
});

watch(
  () => [props.detail.beforeHash, props.detail.afterHash],
  async ([beforeHash, afterHash], _prev, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    isLoading.value = true;
    renderVersion.value = 0;
    diffRenderResult = null;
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
    } finally {
      if (!cancelled) {
        isLoading.value = false;
      }
    }
  },
  { immediate: true },
);

watch(
  [
    beforeEl,
    afterEl,
    beforeText,
    afterText,
    effectivePreviewMode,
    () => props.detail.hunks,
    locale,
  ],
  async ([bEl, aEl, before, after, mode, hunks], _prev, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });

    const isCancelled = () => cancelled;
    const canDiff =
      before != null &&
      before.length > 0 &&
      after != null &&
      after.length > 0 &&
      hunks.length > 0;

    if (canDiff) {
      const targetBefore = mode === "split" ? bEl : null;
      const targetAfter = aEl;
      if (!targetBefore && !targetAfter) return;
      const result = await safeRenderMarkdownDiff({
        beforeEl: targetBefore,
        afterEl: targetAfter,
        beforeMarkdown: before,
        afterMarkdown: after,
        hunks,
        isCancelled,
      });
      if (cancelled) return;
      diffRenderResult = result;
    } else {
      diffRenderResult = null;
      const tasks: Promise<void>[] = [];
      if (mode === "split" && bEl && before != null) {
        tasks.push(safeRenderMarkdown(bEl, before, isCancelled));
      }
      const afterContent = mode === "after" ? (after ?? before) : after;
      if (aEl && afterContent != null) {
        tasks.push(safeRenderMarkdown(aEl, afterContent, isCancelled));
      }
      if (tasks.length === 0) return;
      await Promise.all(tasks);
    }

    if (!cancelled) {
      renderVersion.value += 1;
    }
  },
  { immediate: true, flush: "post" },
);

watch(
  [beforeEl, afterEl, renderVersion, () => props.shikiTheme],
  async ([bEl, aEl, version, theme], _prev, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    if (version === 0 || !theme) return;
    const isCancelled = () => cancelled;
    const tasks: Promise<void>[] = [];
    if (bEl && effectivePreviewMode.value === "split") {
      tasks.push(
        highlightRenderedCodeBlocks(bEl, {
          shikiTheme: theme,
          cacheKeyPrefix: `${props.detail.beforeHash ?? props.detail.path}:before`,
          isCancelled,
        }).then(() => {
          if (!cancelled) diffRenderResult?.reapplyBefore();
        }),
      );
    }
    if (aEl) {
      const showingBeforeInAfterPane =
        effectivePreviewMode.value === "after" && afterText.value == null;
      const hash = showingBeforeInAfterPane
        ? props.detail.beforeHash || props.detail.path
        : props.detail.afterHash ||
          props.detail.beforeHash ||
          props.detail.path;
      const side = showingBeforeInAfterPane ? "before" : "after";
      tasks.push(
        highlightRenderedCodeBlocks(aEl, {
          shikiTheme: theme,
          cacheKeyPrefix: `${hash}:${side}`,
          isCancelled,
        }).then(() => {
          if (!cancelled) diffRenderResult?.reapplyAfter();
        }),
      );
    }
    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
  },
  { flush: "post" },
);
</script>

<template>
  <div
    class="md-preview"
    :class="{
      'is-whole-added': wholeDocumentTone === 'added',
      'is-whole-deleted': wholeDocumentTone === 'deleted',
    }"
  >
    <div v-if="isLoading" class="md-status">
      <span class="spinner spinner-sm" aria-hidden="true" />
      <span>{{ m.markdownDiff.preparingPreview }}</span>
    </div>

    <div
      v-else-if="effectivePreviewMode === 'split'"
      class="md-split"
    >
      <article class="md-pane">
        <header class="md-pane-title">{{ m.markdownDiff.before }}</header>
        <div ref="beforeEl" class="md-prose md-prose--split" />
      </article>
      <article class="md-pane">
        <header class="md-pane-title">{{ m.markdownDiff.after }}</header>
        <div ref="afterEl" class="md-prose md-prose--split" />
      </article>
    </div>

    <article v-else class="md-single">
      <div
        v-if="afterText != null || beforeText != null"
        ref="afterEl"
        class="md-prose"
      />
      <p v-else class="md-empty">{{ m.markdownDiff.emptyFile }}</p>
    </article>
  </div>
</template>

<style scoped>
.md-preview {
  position: relative;
  display: flex;
  flex-direction: column;
}

.md-preview.is-whole-added {
  --md-whole-accent: var(--diff-add-text);
  background: color-mix(in srgb, var(--diff-add-bg) 62%, transparent);
}

.md-preview.is-whole-deleted {
  --md-whole-accent: var(--diff-del-text);
  background: color-mix(in srgb, var(--diff-del-bg) 72%, transparent);
}

.md-preview:is(.is-whole-added, .is-whole-deleted)::before {
  content: "";
  position: absolute;
  inset-block: 0;
  inset-inline-start: 0;
  width: 3px;
  background: var(--md-whole-accent);
  pointer-events: none;
  z-index: 1;
}

.md-preview.is-whole-deleted .md-single .md-prose {
  opacity: 0.78;
}

.md-preview:is(.is-whole-added, .is-whole-deleted)
  .md-single
  .md-prose
  :deep(h1) {
  border-block-end-color: color-mix(
    in srgb,
    var(--md-whole-accent) 26%,
    var(--border-subtle)
  );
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
  --md-content-width: 760px;
  padding: 28px clamp(20px, 4%, 56px) 48px;
}

.md-split {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  padding: 12px 16px 20px;
}

.md-pane {
  min-inline-size: 0;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  overflow: clip;
}

.md-pane-title {
  padding: 6px 14px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
}

.md-pane .md-prose {
  padding: 18px 20px 24px;
}

.md-empty {
  color: var(--text-muted);
  margin: 0;
}

.md-single .md-empty {
  max-inline-size: var(--md-content-width);
  margin-inline: auto;
}

.md-single .md-prose :deep(> *) {
  max-inline-size: var(--md-content-width);
  margin-inline: auto;
}

.md-single .md-prose :deep(> .md-table-wrapper) {
  inline-size: max-content;
  min-inline-size: min(100%, var(--md-content-width));
  max-inline-size: min(100%, calc(var(--md-content-width) * 1.45));
  margin-inline: auto;
}
</style>
