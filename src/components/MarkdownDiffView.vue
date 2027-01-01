<script setup lang="ts">
import {
  computed,
  ref,
  shallowRef,
  watch,
  type ComponentPublicInstance,
} from "vue";

import AppIcon from "./AppIcon.vue";
import { loadFileLines } from "../api/tauri";
import { useI18n } from "../i18n";
import type {
  FileDiffDetail,
  FileStatus,
  MarkdownPreviewMode,
} from "../types/ipc";
import {
  buildMarkdownDiffSections,
  mountMarkdownUnits,
  type MarkdownDiffBlockUnit,
  type MarkdownDiffBuildResult,
  type MarkdownDiffRow,
  type MarkdownDiffSection,
} from "../utils/markdownDiff";
import {
  highlightRenderedCodeBlocks,
  safeRenderMarkdown,
} from "../utils/markdownPreview";

interface GapExpansionState {
  top: number;
  bottom: number;
  all: boolean;
}

type DisplayItem =
  | { kind: "hunk-anchor"; id: string }
  | {
      kind: "gap";
      id: string;
      remainingLines: number;
      remainingUnits: number;
      contextHeader: string | null;
      allowDown: boolean;
      allowUp: boolean;
      canStep: boolean;
      isHunkAnchor: boolean;
    }
  | {
      kind: "expanded-gap";
      id: string;
      beforeUnits: MarkdownDiffBlockUnit[];
      afterUnits: MarkdownDiffBlockUnit[];
    }
  | {
      kind: "split-row";
      id: string;
      row: MarkdownDiffRow;
      isFirst: boolean;
      isLast: boolean;
    }
  | {
      kind: "single-band";
      id: string;
      units: MarkdownDiffBlockUnit[];
    };

const EXPAND_STEP_UNITS = 5;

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
const diffRootEl = ref<HTMLElement | null>(null);
const renderVersion = ref(0);
const expansionVersion = ref(0);
const showFullWhenNoDiff = ref(false);
const diffSections = shallowRef<MarkdownDiffSection[]>([]);
const renderedSectionMode = ref<MarkdownPreviewMode>("after");
const expandedGaps = shallowRef<Record<string, GapExpansionState>>({});
let diffRenderResult: MarkdownDiffBuildResult | null = null;
let mountEpoch = 0;
const mountedHostKeys = new WeakMap<HTMLElement, string>();

const hasBeforeText = computed(() => (beforeText.value?.length ?? 0) > 0);
const hasAfterText = computed(() => (afterText.value?.length ?? 0) > 0);
const hasBothSides = computed(
  () => hasBeforeText.value && hasAfterText.value,
);
const effectivePreviewMode = computed<MarkdownPreviewMode>(() =>
  hasBothSides.value ? props.previewMode : "after",
);

const isNoVisibleDiff = computed(
  () =>
    !isLoading.value &&
    hasBothSides.value &&
    props.detail.hunks.length === 0 &&
    !showFullWhenNoDiff.value,
);

const isSectionedDiff = computed(
  () =>
    !isLoading.value &&
    hasBothSides.value &&
    props.detail.hunks.length > 0,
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

const diffIdentity = computed(() => {
  const hunks = props.detail.hunks;
  const hunkSig = `${hunks.length}:${hunks[0]?.header ?? ""}:${hunks[hunks.length - 1]?.header ?? ""}`;
  return `${props.detail.beforeHash}:${props.detail.afterHash}:${hunkSig}`;
});

watch(diffIdentity, () => {
  expandedGaps.value = {};
  showFullWhenNoDiff.value = false;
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
    diffSections.value = [];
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
    isSectionedDiff,
    isNoVisibleDiff,
    () => props.detail.hunks,
    locale,
  ],
  async (
    [bEl, aEl, before, after, mode, sectioned, noDiff, hunks],
    _prev,
    onCleanup,
  ) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });

    if (noDiff) {
      diffSections.value = [];
      diffRenderResult = null;
      return;
    }

    const isCancelled = () => cancelled;

    if (sectioned && before != null && after != null) {
      const result = await buildMarkdownDiffSections({
        beforeMarkdown: before,
        afterMarkdown: after,
        hunks,
        includeBefore: mode === "split",
        includeAfter: true,
        isCancelled,
      });
      if (cancelled) return;
      mountEpoch += 1;
      diffRenderResult = result;
      renderedSectionMode.value = mode;
      diffSections.value = result.sections;
      renderVersion.value += 1;
      return;
    }

    diffSections.value = [];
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

    if (!cancelled) {
      renderVersion.value += 1;
    }
  },
  { immediate: true, flush: "post" },
);

function computeSliceLineCount(
  beforeSlice: MarkdownDiffBlockUnit[],
  afterSlice: MarkdownDiffBlockUnit[],
): number {
  const units = afterSlice.length > 0 ? afterSlice : beforeSlice;
  if (units.length === 0) return 0;
  return Math.max(1, units[units.length - 1].maxLine - units[0].minLine + 1);
}

const displayItems = computed<DisplayItem[]>(() => {
  const items: DisplayItem[] = [];
  const mode = renderedSectionMode.value;

  for (const section of diffSections.value) {
    if (section.kind === "gap") {
      const exp = expandedGaps.value[section.id];
      const totalUnits =
        mode === "split"
          ? Math.max(section.beforeUnits.length, section.afterUnits.length)
          : section.afterUnits.length;
      if (totalUnits === 0) continue;

      const canStep =
        mode === "after" ||
        section.beforeUnits.length === section.afterUnits.length;

      if (
        exp?.all ||
        (exp && !canStep && (exp.top > 0 || exp.bottom > 0)) ||
        (exp && exp.top + exp.bottom >= totalUnits)
      ) {
        items.push({
          kind: "expanded-gap",
          id: `${section.id}:all`,
          beforeUnits: section.beforeUnits,
          afterUnits: section.afterUnits,
        });
        if (section.isHunkAnchor) {
          items.push({ kind: "hunk-anchor", id: `anchor:${section.id}` });
        }
        continue;
      }

      const topCount = exp?.top ?? 0;
      const bottomCount = exp?.bottom ?? 0;

      if (topCount > 0) {
        items.push({
          kind: "expanded-gap",
          id: `${section.id}:top:${topCount}`,
          beforeUnits: section.beforeUnits.slice(0, topCount),
          afterUnits: section.afterUnits.slice(0, topCount),
        });
      }

      const remBefore = section.beforeUnits.slice(
        topCount,
        Math.max(topCount, section.beforeUnits.length - bottomCount),
      );
      const remAfter = section.afterUnits.slice(
        topCount,
        Math.max(topCount, section.afterUnits.length - bottomCount),
      );
      const remainingUnits = Math.max(0, totalUnits - topCount - bottomCount);

      if (remainingUnits > 0) {
        items.push({
          kind: "gap",
          id: section.id,
          remainingLines: computeSliceLineCount(remBefore, remAfter),
          remainingUnits,
          contextHeader: section.contextHeader,
          allowDown: section.allowDown,
          allowUp: section.allowUp,
          canStep,
          isHunkAnchor: section.isHunkAnchor && bottomCount === 0,
        });
      }

      if (bottomCount > 0) {
        items.push({
          kind: "expanded-gap",
          id: `${section.id}:bot:${bottomCount}`,
          beforeUnits: section.beforeUnits.slice(
            Math.max(0, section.beforeUnits.length - bottomCount),
          ),
          afterUnits: section.afterUnits.slice(
            Math.max(0, section.afterUnits.length - bottomCount),
          ),
        });
      }
      continue;
    }

    const prev = items[items.length - 1];
    const hasPrecedingAnchor =
      prev?.kind === "hunk-anchor" ||
      (prev?.kind === "gap" && prev.isHunkAnchor);
    if (!hasPrecedingAnchor) {
      items.push({ kind: "hunk-anchor", id: `anchor:${section.id}` });
    }

    if (mode === "split") {
      section.rows.forEach((row, idx) => {
        items.push({
          kind: "split-row",
          id: row.id,
          row,
          isFirst: idx === 0,
          isLast: idx === section.rows.length - 1,
        });
      });
    } else {
      const units: MarkdownDiffBlockUnit[] = [];
      for (const row of section.rows) {
        if (row.afterUnits.length > 0) {
          units.push(...row.afterUnits);
        } else if (row.beforeUnits.length > 0) {
          units.push(...row.beforeUnits);
        }
      }
      if (units.length > 0) {
        items.push({
          kind: "single-band",
          id: section.id,
          units,
        });
      }
    }
  }

  return items;
});

function expandGap(gapId: string, direction: "all" | "down" | "up") {
  const prev = expandedGaps.value[gapId] ?? { top: 0, bottom: 0, all: false };
  const next: GapExpansionState =
    direction === "all"
      ? { ...prev, all: true }
      : direction === "down"
        ? { ...prev, top: prev.top + EXPAND_STEP_UNITS }
        : { ...prev, bottom: prev.bottom + EXPAND_STEP_UNITS };
  expandedGaps.value = { ...expandedGaps.value, [gapId]: next };
  expansionVersion.value += 1;
}

function syncUnitsHost(
  el: Element | ComponentPublicInstance | null,
  key: string,
  units: MarkdownDiffBlockUnit[],
) {
  if (!(el instanceof HTMLElement)) return;
  const fullKey = `${mountEpoch}:${key}`;
  if (mountedHostKeys.get(el) === fullKey) return;
  mountMarkdownUnits(el, units);
  mountedHostKeys.set(el, fullKey);
}

watch(
  [
    diffRootEl,
    beforeEl,
    afterEl,
    renderVersion,
    expansionVersion,
    () => props.shikiTheme,
  ],
  async ([rootEl, bEl, aEl, version, _exp, theme], _prev, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    if (version === 0 || !theme) return;
    const isCancelled = () => cancelled;
    const tasks: Promise<void>[] = [];

    if (isSectionedDiff.value) {
      if (!rootEl) return;
      if (renderedSectionMode.value === "split") {
        const beforeCells = Array.from(
          rootEl.querySelectorAll<HTMLElement>('[data-side="before"]'),
        );
        const afterCells = Array.from(
          rootEl.querySelectorAll<HTMLElement>('[data-side="after"]'),
        );
        const beforePrefix = `${props.detail.beforeHash || props.detail.path}:before`;
        const afterPrefix = `${props.detail.afterHash || props.detail.path}:after`;

        if (beforeCells.length > 0) {
          tasks.push(
            Promise.all(
              beforeCells.map((cell) =>
                highlightRenderedCodeBlocks(cell, {
                  shikiTheme: theme,
                  cacheKeyPrefix: beforePrefix,
                  isCancelled,
                }),
              ),
            ).then(() => {
              if (!cancelled) diffRenderResult?.reapplyBefore();
            }),
          );
        }
        if (afterCells.length > 0) {
          tasks.push(
            Promise.all(
              afterCells.map((cell) =>
                highlightRenderedCodeBlocks(cell, {
                  shikiTheme: theme,
                  cacheKeyPrefix: afterPrefix,
                  isCancelled,
                }),
              ),
            ).then(() => {
              if (!cancelled) diffRenderResult?.reapplyAfter();
            }),
          );
        }
      } else {
        const afterPrefix = `${props.detail.afterHash || props.detail.path}:after`;
        tasks.push(
          highlightRenderedCodeBlocks(rootEl, {
            shikiTheme: theme,
            cacheKeyPrefix: afterPrefix,
            isCancelled,
          }).then(() => {
            if (!cancelled) diffRenderResult?.reapplyAfter();
          }),
        );
      }
    } else {
      if (bEl && effectivePreviewMode.value === "split") {
        tasks.push(
          highlightRenderedCodeBlocks(bEl, {
            shikiTheme: theme,
            cacheKeyPrefix: `${props.detail.beforeHash ?? props.detail.path}:before`,
            isCancelled,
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
          }),
        );
      }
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

    <div v-else-if="isNoVisibleDiff" class="md-no-diff">
      <span>{{ m.codeDiff.noVisibleDiff }}</span>
      <button
        type="button"
        class="btn-subtle"
        @click="showFullWhenNoDiff = true"
      >
        {{ m.markdownDiff.showFullDocument }}
      </button>
    </div>

    <div
      v-else-if="isSectionedDiff && renderedSectionMode === 'split'"
      ref="diffRootEl"
      class="md-split-diff"
    >
      <div class="md-split-header">
        <div class="md-split-header-cell">{{ m.markdownDiff.before }}</div>
        <div class="md-split-header-cell">{{ m.markdownDiff.after }}</div>
      </div>

      <template v-for="item in displayItems" :key="item.id">
        <div v-if="item.kind === 'hunk-anchor'" class="diff-hunk-header" />

        <div
          v-else-if="item.kind === 'gap'"
          class="diff-gap-row md-diff-gap-row"
          :class="{ 'diff-hunk-header': item.isHunkAnchor }"
        >
          <div class="gap-controls">
            <button
              type="button"
              :aria-label="m.codeDiff.expandLines(item.remainingLines)"
              :title="m.codeDiff.expandAll(item.remainingLines)"
              @click="expandGap(item.id, 'all')"
            >
              <AppIcon name="expand" small />{{
                m.codeDiff.lineCount(item.remainingLines)
              }}
            </button>
            <template
              v-if="item.canStep && item.remainingUnits > EXPAND_STEP_UNITS"
            >
              <button
                v-if="item.allowDown"
                type="button"
                class="gap-step"
                :aria-label="m.markdownDiff.expandMoreDown(EXPAND_STEP_UNITS)"
                :title="m.markdownDiff.expandMoreDown(EXPAND_STEP_UNITS)"
                @click="expandGap(item.id, 'down')"
              >
                <AppIcon name="down" small />
              </button>
              <button
                v-if="item.allowUp"
                type="button"
                class="gap-step"
                :aria-label="m.markdownDiff.expandMoreUp(EXPAND_STEP_UNITS)"
                :title="m.markdownDiff.expandMoreUp(EXPAND_STEP_UNITS)"
                @click="expandGap(item.id, 'up')"
              >
                <AppIcon name="up" small />
              </button>
            </template>
          </div>
          <span
            v-if="item.contextHeader"
            class="hunk-context"
            :title="item.contextHeader"
          >
            {{ item.contextHeader }}
          </span>
        </div>

        <div
          v-else-if="item.kind === 'split-row'"
          class="md-split-row"
          :class="{
            'is-first': item.isFirst,
            'is-last': item.isLast,
          }"
        >
          <div
            v-if="item.row.beforeUnits.length > 0"
            class="md-split-cell"
            data-side="before"
          >
            <div
              class="md-prose md-prose--split"
              :ref="(el) => syncUnitsHost(el, `${item.id}:b`, item.row.beforeUnits)"
            />
          </div>
          <div
            v-else
            class="md-split-cell is-empty diff-split-empty"
            data-side="before"
            aria-hidden="true"
          />

          <div
            v-if="item.row.afterUnits.length > 0"
            class="md-split-cell"
            data-side="after"
          >
            <div
              class="md-prose md-prose--split"
              :ref="(el) => syncUnitsHost(el, `${item.id}:a`, item.row.afterUnits)"
            />
          </div>
          <div
            v-else
            class="md-split-cell is-empty diff-split-empty"
            data-side="after"
            aria-hidden="true"
          />
        </div>

        <div
          v-else-if="item.kind === 'expanded-gap'"
          class="md-split-row is-expanded-gap"
        >
          <div
            v-if="item.beforeUnits.length > 0"
            class="md-split-cell"
            data-side="before"
          >
            <div
              class="md-prose md-prose--split"
              :ref="(el) => syncUnitsHost(el, `${item.id}:b`, item.beforeUnits)"
            />
          </div>
          <div
            v-else
            class="md-split-cell is-empty diff-split-empty"
            data-side="before"
            aria-hidden="true"
          />

          <div
            v-if="item.afterUnits.length > 0"
            class="md-split-cell"
            data-side="after"
          >
            <div
              class="md-prose md-prose--split"
              :ref="(el) => syncUnitsHost(el, `${item.id}:a`, item.afterUnits)"
            />
          </div>
          <div
            v-else
            class="md-split-cell is-empty diff-split-empty"
            data-side="after"
            aria-hidden="true"
          />
        </div>
      </template>
    </div>

    <article
      v-else-if="isSectionedDiff"
      ref="diffRootEl"
      class="md-single md-single--sectioned"
    >
      <template v-for="item in displayItems" :key="item.id">
        <div v-if="item.kind === 'hunk-anchor'" class="diff-hunk-header" />

        <div
          v-else-if="item.kind === 'gap'"
          class="diff-gap-row md-diff-gap-row"
          :class="{ 'diff-hunk-header': item.isHunkAnchor }"
        >
          <div class="gap-controls">
            <button
              type="button"
              :aria-label="m.codeDiff.expandLines(item.remainingLines)"
              :title="m.codeDiff.expandAll(item.remainingLines)"
              @click="expandGap(item.id, 'all')"
            >
              <AppIcon name="expand" small />{{
                m.codeDiff.lineCount(item.remainingLines)
              }}
            </button>
            <template
              v-if="item.canStep && item.remainingUnits > EXPAND_STEP_UNITS"
            >
              <button
                v-if="item.allowDown"
                type="button"
                class="gap-step"
                :aria-label="m.markdownDiff.expandMoreDown(EXPAND_STEP_UNITS)"
                :title="m.markdownDiff.expandMoreDown(EXPAND_STEP_UNITS)"
                @click="expandGap(item.id, 'down')"
              >
                <AppIcon name="down" small />
              </button>
              <button
                v-if="item.allowUp"
                type="button"
                class="gap-step"
                :aria-label="m.markdownDiff.expandMoreUp(EXPAND_STEP_UNITS)"
                :title="m.markdownDiff.expandMoreUp(EXPAND_STEP_UNITS)"
                @click="expandGap(item.id, 'up')"
              >
                <AppIcon name="up" small />
              </button>
            </template>
          </div>
          <span
            v-if="item.contextHeader"
            class="hunk-context"
            :title="item.contextHeader"
          >
            {{ item.contextHeader }}
          </span>
        </div>

        <div
          v-else-if="item.kind === 'single-band' || item.kind === 'expanded-gap'"
          class="md-single-band"
          :class="{ 'is-expanded-gap': item.kind === 'expanded-gap' }"
        >
          <div
            class="md-prose"
            :ref="
              (el) =>
                syncUnitsHost(
                  el,
                  item.id,
                  item.kind === 'single-band' ? item.units : item.afterUnits,
                )
            "
          />
        </div>
      </template>
    </article>

    <div v-else-if="effectivePreviewMode === 'split'" class="md-split">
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

.md-no-diff {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  color: var(--text-muted);
  font-size: 13px;
}

.md-single {
  --md-content-width: 760px;
  padding: 28px clamp(20px, 4%, 56px) 48px;
}

.md-single--sectioned {
  padding: 0;
}

.md-single-band {
  padding: 18px clamp(20px, 4%, 56px);
}

.md-single-band + .md-single-band {
  padding-block-start: 8px;
}

.md-split-diff {
  display: flex;
  flex-direction: column;
}

.md-split-header {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
}

.md-split-header-cell {
  padding: 6px 20px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
}

.md-split-header-cell + .md-split-header-cell {
  border-inline-start: 1px solid var(--border-subtle);
}

.md-split-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.md-split-cell {
  min-inline-size: 0;
  padding: 6px 20px;
}

.md-split-cell + .md-split-cell {
  border-inline-start: 1px solid var(--border-subtle);
}

.md-split-row.is-first .md-split-cell:not(.is-empty),
.md-split-row.is-expanded-gap .md-split-cell:not(.is-empty) {
  padding-block-start: 16px;
}

.md-split-row.is-last .md-split-cell:not(.is-empty),
.md-split-row.is-expanded-gap .md-split-cell:not(.is-empty) {
  padding-block-end: 16px;
}

.md-split-cell.is-empty {
  padding: 0;
  min-block-size: 28px;
}

.md-diff-gap-row {
  grid-template-columns: minmax(140px, max-content) minmax(0, 1fr);
}

.md-split-header + .md-diff-gap-row,
.md-single--sectioned > .md-diff-gap-row:first-child {
  border-top-width: 0;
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
