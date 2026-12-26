<script setup lang="ts">
import { computed } from "vue";
import {
  mergeSyntaxAndDiffSpans,
  type RenderedSegment,
} from "../composables/useSyntaxHighlighter";
import { formatMechanicalSummary, useI18n } from "../i18n";
import type { DiffLine, FileDiffDetail } from "../types/ipc";
import { formatBytes } from "../utils/format";

const MAX_PREVIEW_LINES = 6;
const MAX_HUNK_RANGES = 4;

interface PathDiffSide {
  prefix: string;
  changed: string;
  suffix: string;
}

interface PreviewLineItem {
  key: string;
  side: "del" | "add";
  lineNumber: number | null;
  text: string;
  segments: RenderedSegment[];
}

interface EolPair {
  before: string;
  after: string;
}

const props = defineProps<{
  detail: FileDiffDetail;
  mode: "mechanical" | "large" | "binary" | "pureFileRename";
}>();

const emit = defineEmits<{
  showFullDiff: [];
}>();

const { locale, m } = useI18n();

function splitPathDiff(
  oldPath: string,
  newPath: string,
): { oldSide: PathDiffSide; newSide: PathDiffSide } {
  if (oldPath === newPath) {
    return {
      oldSide: { prefix: oldPath, changed: "", suffix: "" },
      newSide: { prefix: newPath, changed: "", suffix: "" },
    };
  }

  const oldParts = oldPath.split("/");
  const newParts = newPath.split("/");
  const minLen = Math.min(oldParts.length, newParts.length);

  let prefixLen = 0;
  while (prefixLen < minLen && oldParts[prefixLen] === newParts[prefixLen]) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    oldParts[oldParts.length - 1 - suffixLen] ===
      newParts[newParts.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const oldMidSegs = oldParts.slice(prefixLen, oldParts.length - suffixLen);
  const newMidSegs = newParts.slice(prefixLen, newParts.length - suffixLen);

  function buildSide(
    parts: string[],
    midSegs: string[],
    otherMidEmpty: boolean,
  ): PathDiffSide {
    const prefixSegs = parts.slice(0, prefixLen);
    const suffixSegs = parts.slice(parts.length - suffixLen);
    if (midSegs.length === 0) {
      if (suffixSegs.length === 0) {
        return { prefix: prefixSegs.join("/"), changed: "", suffix: "" };
      }
      return {
        prefix: prefixSegs.length > 0 ? `${prefixSegs.join("/")}/` : "",
        changed: "",
        suffix: suffixSegs.join("/"),
      };
    }
    const prefix = prefixSegs.length > 0 ? `${prefixSegs.join("/")}/` : "";
    if (suffixSegs.length === 0) {
      return { prefix, changed: midSegs.join("/"), suffix: "" };
    }
    if (otherMidEmpty) {
      return {
        prefix,
        changed: `${midSegs.join("/")}/`,
        suffix: suffixSegs.join("/"),
      };
    }
    return {
      prefix,
      changed: midSegs.join("/"),
      suffix: `/${suffixSegs.join("/")}`,
    };
  }

  return {
    oldSide: buildSide(oldParts, oldMidSegs, newMidSegs.length === 0),
    newSide: buildSide(newParts, newMidSegs, oldMidSegs.length === 0),
  };
}

function effectiveSpansForPreview(line: DiffLine) {
  if (
    line.spans.length === 1 &&
    line.spans[0].startCol === 0 &&
    line.spans[0].endCol >= line.text.length &&
    (line.kind === "added" || line.kind === "deleted")
  ) {
    return [];
  }
  return line.spans;
}

const mechanicalText = computed(() =>
  props.detail.mechanical
    ? formatMechanicalSummary(props.detail.mechanical, locale.value)
    : null,
);

const renamePathDiff = computed(() => {
  if (props.mode !== "pureFileRename") return null;
  const oldPath = props.detail.oldPath ?? props.detail.path;
  return splitPathDiff(oldPath, props.detail.path);
});

const symbolRenameKindLabel = computed(() => {
  const kindKey = props.detail.mechanical?.symbolKind ?? "symbol";
  return (
    m.value.mechanical.symbolKinds[kindKey] ??
    m.value.mechanical.symbolKinds.symbol
  );
});

const isSymbolPairHeader = computed(() => {
  const mech = props.detail.mechanical;
  return (
    (mech?.category === "symbolRename" ||
      mech?.category === "identifierReplace") &&
    Boolean(mech.oldSymbol && mech.newSymbol)
  );
});

const isImportsHeader = computed(() => {
  const mech = props.detail.mechanical;
  return (
    mech?.category === "importsOnly" &&
    mech.importsAdded != null &&
    mech.importsRemoved != null
  );
});

const eolPairs = computed<EolPair[] | null>(() => {
  if (
    props.mode !== "mechanical" ||
    props.detail.mechanical?.category !== "formattingOnly" ||
    props.detail.hunks.length !== 1 ||
    props.detail.hunks[0].id !== "hunk-eol"
  ) {
    return null;
  }
  const lines = props.detail.hunks[0].lines;
  if (lines.length < 2 || lines.length % 2 !== 0) return null;
  const pairs: EolPair[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    if (lines[i].kind !== "deleted" || lines[i + 1].kind !== "added") {
      return null;
    }
    pairs.push({ before: lines[i].text, after: lines[i + 1].text });
  }
  return pairs;
});

const formattingHunkRanges = computed<string | null>(() => {
  if (
    props.mode !== "mechanical" ||
    props.detail.mechanical?.category !== "formattingOnly" ||
    eolPairs.value
  ) {
    return null;
  }
  const ranges: string[] = [];
  for (const hunk of props.detail.hunks) {
    const start = hunk.newCount > 0 ? hunk.newStart : hunk.oldStart;
    const count = hunk.newCount > 0 ? hunk.newCount : hunk.oldCount;
    if (start <= 0) continue;
    ranges.push(count > 1 ? `L${start}–${start + count - 1}` : `L${start}`);
  }
  if (ranges.length === 0) return null;
  if (ranges.length <= MAX_HUNK_RANGES) {
    return ranges.join(", ");
  }
  return `${ranges.slice(0, MAX_HUNK_RANGES).join(", ")} +${ranges.length - MAX_HUNK_RANGES}`;
});

const previewData = computed<{
  lines: PreviewLineItem[];
  remaining: number;
}>(() => {
  if (props.mode !== "mechanical" || eolPairs.value) {
    return { lines: [], remaining: 0 };
  }
  const changed: Array<{ hunkId: string; index: number; line: DiffLine }> = [];
  for (const hunk of props.detail.hunks) {
    hunk.lines.forEach((line, idx) => {
      if (line.kind !== "context") {
        changed.push({ hunkId: hunk.id, index: idx, line });
      }
    });
  }
  if (changed.length === 0) {
    return { lines: [], remaining: 0 };
  }
  const visible = changed.slice(0, MAX_PREVIEW_LINES).map(({ hunkId, index, line }) => {
    const isRemoved =
      line.kind === "deleted" ||
      (line.oldLineNumber != null && line.newLineNumber == null);
    return {
      key: `${hunkId}:${index}`,
      side: isRemoved ? ("del" as const) : ("add" as const),
      lineNumber: line.newLineNumber ?? line.oldLineNumber,
      text: line.text,
      segments: mergeSyntaxAndDiffSpans(
        line.text,
        undefined,
        effectiveSpansForPreview(line),
      ),
    };
  });
  return {
    lines: visible,
    remaining: Math.max(0, changed.length - visible.length),
  };
});

const binaryDelta = computed<{ text: string; isPositive: boolean } | null>(() => {
  if (props.mode !== "binary" || !props.detail.binaryInfo) return null;
  const delta =
    props.detail.binaryInfo.afterSizeBytes -
    props.detail.binaryInfo.beforeSizeBytes;
  if (delta === 0) return null;
  return {
    text: `${delta > 0 ? "+" : "-"}${formatBytes(Math.abs(delta), locale.value)}`,
    isPositive: delta > 0,
  };
});

function previewSpanClass(
  op: RenderedSegment["operation"],
  side: "del" | "add",
): string | undefined {
  if (!op) return undefined;
  if (op === "delete") return "preview-span-del";
  if (op === "insert") return "preview-span-add";
  if (op === "move") return "preview-span-move";
  if (op === "update") {
    return side === "del" ? "preview-span-del" : "preview-span-add";
  }
  return undefined;
}
</script>

<template>
  <section class="file-summary-strip" :class="`is-${mode}`">
    <template v-if="mode === 'pureFileRename' && renamePathDiff">
      <div class="summary-strip-head">
        <div class="summary-strip-main">
          <span class="rename-path mono">
            <span class="path-unchanged">{{ renamePathDiff.oldSide.prefix }}</span>
            <span
              v-if="renamePathDiff.oldSide.changed"
              class="path-diff-token is-del"
            >{{ renamePathDiff.oldSide.changed }}</span>
            <span class="path-unchanged">{{ renamePathDiff.oldSide.suffix }}</span>
          </span>
          <span class="summary-arrow" aria-hidden="true">→</span>
          <span class="rename-path mono">
            <span class="path-unchanged">{{ renamePathDiff.newSide.prefix }}</span>
            <span
              v-if="renamePathDiff.newSide.changed"
              class="path-diff-token is-add"
            >{{ renamePathDiff.newSide.changed }}</span>
            <span class="path-unchanged">{{ renamePathDiff.newSide.suffix }}</span>
          </span>
        </div>
        <div class="summary-strip-actions">
          <span class="summary-meta">{{
            m.summaryCard.pureFileRenameNoContent
          }}</span>
        </div>
      </div>
    </template>

    <template v-else-if="mode === 'mechanical' && detail.mechanical && mechanicalText">
      <div class="summary-strip-head">
        <div class="summary-strip-main">
          <template v-if="isSymbolPairHeader">
            <span class="summary-title">
              {{
                detail.mechanical.category === "symbolRename"
                  ? m.summaryCard.symbolRenamePrefix(symbolRenameKindLabel)
                  : m.summaryCard.identifierReplacePrefix
              }}
            </span>
            <code class="diff-chip is-del mono">{{
              detail.mechanical.oldSymbol
            }}</code>
            <span class="summary-arrow" aria-hidden="true">→</span>
            <code class="diff-chip is-add mono">{{
              detail.mechanical.newSymbol
            }}</code>
            <span
              v-if="detail.mechanical.occurrences != null"
              class="summary-meta tabular"
            >
              · {{ m.summaryCard.occurrencesCount(detail.mechanical.occurrences) }}
            </span>
          </template>

          <template v-else-if="isImportsHeader">
            <span class="summary-title">{{ m.summaryCard.importsUpdated }}</span>
            <span class="summary-delta mono tabular">
              <span
                v-if="(detail.mechanical.importsAdded ?? 0) > 0"
                class="stat-add"
              >+{{ detail.mechanical.importsAdded }}</span>
              <span
                v-if="(detail.mechanical.importsRemoved ?? 0) > 0"
                class="stat-del"
              >-{{ detail.mechanical.importsRemoved }}</span>
            </span>
          </template>

          <template v-else-if="eolPairs">
            <span class="summary-title">{{
              m.summaryCard.lineEndingsChanged
            }}</span>
            <template v-for="(pair, idx) in eolPairs" :key="idx">
              <span v-if="idx > 0" class="summary-meta">·</span>
              <code class="diff-chip is-del mono">{{ pair.before }}</code>
              <span class="summary-arrow" aria-hidden="true">→</span>
              <code class="diff-chip is-add mono">{{ pair.after }}</code>
            </template>
          </template>

          <template v-else>
            <span class="summary-title">{{ mechanicalText.headline }}</span>
            <span
              v-if="formattingHunkRanges"
              class="summary-meta mono tabular"
            >
              · {{ formattingHunkRanges }}
            </span>
          </template>
        </div>

        <div class="summary-strip-actions">
          <button
            type="button"
            class="btn-subtle summary-action-btn"
            @click="emit('showFullDiff')"
          >
            {{ m.summaryCard.showFullDiff }}
          </button>
        </div>
      </div>

      <div v-if="previewData.lines.length > 0" class="summary-preview">
        <div
          v-for="item in previewData.lines"
          :key="item.key"
          class="summary-preview-line"
          :class="`is-${item.side}`"
        >
          <span class="preview-lnum tabular">{{ item.lineNumber ?? "" }}</span>
          <span class="preview-sign" aria-hidden="true">{{
            item.side === "del" ? "−" : "+"
          }}</span>
          <span class="preview-code" :title="item.text">
            <template v-for="(seg, sIdx) in item.segments" :key="sIdx">
              <span
                v-if="previewSpanClass(seg.operation, item.side)"
                :class="previewSpanClass(seg.operation, item.side)"
              >{{ seg.text }}</span>
              <template v-else>{{ seg.text }}</template>
            </template>
          </span>
        </div>

        <button
          v-if="previewData.remaining > 0"
          type="button"
          class="summary-preview-more"
          @click="emit('showFullDiff')"
        >
          {{ m.summaryCard.moreChangedLines(previewData.remaining) }}
        </button>
      </div>
    </template>

    <template v-else-if="mode === 'large'">
      <div class="summary-strip-head">
        <div class="summary-strip-main">
          <span class="badge badge-updated">
            {{
              detail.isMinified
                ? m.summaryCard.minifiedFileBadge
                : m.summaryCard.largeFileBadge
            }}
          </span>
          <span class="summary-title">{{ m.summaryCard.largeFileTitle }}</span>
          <span class="summary-meta tabular">
            {{ m.summaryCard.linesCount(detail.beforeLineCount, detail.afterLineCount) }}
          </span>
        </div>
        <div class="summary-strip-actions">
          <button
            type="button"
            class="btn-subtle summary-action-btn"
            @click="emit('showFullDiff')"
          >
            {{ m.summaryCard.showAnyway }}
          </button>
        </div>
      </div>
    </template>

    <template v-else-if="mode === 'binary' && detail.binaryInfo">
      <div class="summary-strip-head">
        <div class="summary-strip-main">
          <span class="badge">{{
            m.summaryCard.binaryFileBadge(detail.binaryInfo.format)
          }}</span>
          <span class="summary-meta tabular">
            {{
              m.summaryCard.sizeLabel(
                formatBytes(detail.binaryInfo.beforeSizeBytes, locale),
                formatBytes(detail.binaryInfo.afterSizeBytes, locale),
              )
            }}
          </span>
          <span
            v-if="binaryDelta"
            class="summary-delta mono tabular"
            :class="binaryDelta.isPositive ? 'stat-add' : 'stat-del'"
          >
            ({{ binaryDelta.text }})
          </span>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.file-summary-strip {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 14px;
  background: var(--bg-surface);
}

.summary-strip-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.summary-strip-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
  color: var(--text-primary);
}

.summary-strip-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.summary-action-btn {
  min-block-size: 24px;
  padding: 2px 10px;
  font-size: 12px;
}

.summary-title {
  font-weight: 600;
  color: var(--text-primary);
}

.summary-meta {
  color: var(--text-secondary);
  font-size: 12px;
}

.summary-arrow {
  color: var(--text-muted);
  user-select: none;
}

.summary-delta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
}

.diff-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  line-height: 1.4;
  word-break: break-all;
}

.diff-chip.is-del,
.path-diff-token.is-del {
  background: var(--diff-del-bg);
  color: var(--diff-del-text);
}

.diff-chip.is-add,
.path-diff-token.is-add {
  background: var(--diff-add-bg);
  color: var(--diff-add-text);
}

.rename-path {
  font-size: 12px;
  word-break: break-all;
}

.path-unchanged {
  color: var(--text-secondary);
}

.path-diff-token {
  padding: 1px 4px;
  border-radius: var(--radius-sm);
  font-weight: 500;
}

.summary-preview {
  display: flex;
  flex-direction: column;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  overflow: hidden;
  font-family: var(--font-code);
  font-size: 12px;
  line-height: 1.5;
}

.summary-preview-line {
  display: grid;
  grid-template-columns: 38px 16px minmax(0, 1fr);
  align-items: baseline;
  padding: 1px 10px 1px 4px;
}

.summary-preview-line.is-del {
  background: var(--diff-del-bg);
}

.summary-preview-line.is-add {
  background: var(--diff-add-bg);
}

.preview-lnum {
  text-align: right;
  padding-right: 8px;
  color: var(--text-muted);
  font-size: 11px;
  user-select: none;
}

.preview-sign {
  text-align: center;
  font-weight: 600;
  user-select: none;
}

.summary-preview-line.is-del .preview-sign {
  color: var(--diff-del-text);
}

.summary-preview-line.is-add .preview-sign {
  color: var(--diff-add-text);
}

.preview-code {
  white-space: pre;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--text-primary);
}

.preview-span-del {
  background: var(--diff-del-span);
  border-radius: 2px;
}

.preview-span-add {
  background: var(--diff-add-span);
  border-radius: 2px;
}

.preview-span-move {
  background: var(--diff-move-span);
  border-radius: 2px;
}

.summary-preview-more {
  width: 100%;
  justify-content: flex-start;
  border: none;
  border-top: 1px solid var(--border-subtle);
  border-radius: 0;
  padding: 4px 12px;
  min-block-size: 24px;
  font-family: var(--font-ui);
  font-size: 11px;
  color: var(--text-secondary);
  background: color-mix(in srgb, var(--bg-surface) 70%, var(--bg-canvas));
}

.summary-preview-more:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}
</style>
