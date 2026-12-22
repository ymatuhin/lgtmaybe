<script setup lang="ts">
import { computed } from "vue";
import {
  formatMechanicalSummary,
  localizeAutoAcceptRuleName,
  useI18n,
} from "../i18n";
import type { DiffFileEntry, MechanicalCategory } from "../types/ipc";
import { resolveFileIconUrl, type IconThemeMode } from "../utils/fileIcons";
import { formatBytes } from "../utils/format";

const props = defineProps<{
  entry: DiffFileEntry;
  canShowSinceLastReview: boolean;
  isShowingSinceLastReview: boolean;
  commentCount: number;
  collapsed: boolean;
  active: boolean;
  iconThemeMode: IconThemeMode;
  isSvg?: boolean;
  isSvgCodeView?: boolean;
  isMarkdown?: boolean;
  isMarkdownPreview?: boolean;
  isExplaining?: boolean;
  hasExplanation?: boolean;
}>();

const emit = defineEmits<{
  toggleReviewed: [];
  toggleFileComments: [];
  toggleSinceLastReview: [];
  toggleCollapse: [];
  toggleSvgCodeView: [];
  toggleMarkdownPreview: [];
  explainFile: [];
  copyPath: [];
  openInEditor: [];
  select: [];
}>();

const { locale, m } = useI18n();
const isReviewed = computed(() => props.entry.reviewStatus === "reviewed");
const localizedRuleName = computed(() =>
  props.entry.autoAcceptRuleName
    ? localizeAutoAcceptRuleName(
        props.entry.autoAcceptRuleId,
        props.entry.autoAcceptRuleName,
        locale.value,
      )
    : null,
);
const mechanicalHeadline = computed(() =>
  props.entry.mechanical
    ? formatMechanicalSummary(props.entry.mechanical, locale.value).headline
    : "",
);

const pathParts = computed(() => {
  const idx = props.entry.path.lastIndexOf("/");
  if (idx < 0) {
    return { dir: "", name: props.entry.path };
  }
  return {
    dir: props.entry.path.slice(0, idx + 1),
    name: props.entry.path.slice(idx + 1),
  };
});

function categoryLabel(cat: MechanicalCategory): string {
  return m.value.fileHeader.mechanicalBadge[cat];
}

function onHeaderClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  if (target?.closest("button, a")) return;
  if (typeof window !== "undefined" && window.getSelection()?.toString()) return;
  emit("select");
  emit("toggleCollapse");
}
</script>

<template>
  <div class="file-header-sticky">
    <div
      class="file-header-bar"
      :class="{ 'is-active': active, 'is-collapsed': collapsed }"
      :aria-label="m.fileHeader.headerAria"
      @click="onHeaderClick"
    >
    <div class="file-header-left">
      <button
        type="button"
        class="collapse-btn"
        :aria-expanded="!collapsed"
        :aria-label="collapsed ? m.fileHeader.expandFile : m.fileHeader.collapseFile"
        :title="collapsed ? m.fileHeader.expandFile : m.fileHeader.collapseFile"
        @click.stop="emit('toggleCollapse')"
      >
        <svg
          class="collapse-chevron"
          :class="{ 'is-expanded': !collapsed }"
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

      <span class="file-path mono" :title="entry.path">
        <img
          class="header-file-icon"
          :src="resolveFileIconUrl(entry.path, iconThemeMode)"
          width="16"
          height="16"
          alt=""
          aria-hidden="true"
        />
        <template v-if="entry.oldPath && entry.oldPath !== entry.path">
          <span class="old-path">{{ entry.oldPath }}</span>
          <span class="arrow"> → </span>
        </template>
        <span class="file-name">{{ pathParts.name }}</span>
        <span v-if="pathParts.dir" class="file-dir">{{ pathParts.dir }}</span>
      </span>

      <span
        v-if="entry.mechanical"
        class="badge badge-mechanical"
        :title="mechanicalHeadline"
      >
        {{ categoryLabel(entry.mechanical.category) }}
      </span>

      <span v-if="entry.reviewStatus === 'updated'" class="badge badge-updated">
        {{ m.fileHeader.updatedBadge }}
      </span>

      <span
        v-if="entry.autoAccepted && entry.reviewStatus === 'reviewed'"
        class="badge badge-reviewed"
        :title="localizedRuleName ?? m.fileHeader.autoAcceptedFallback"
      >
        {{ m.fileHeader.autoAcceptedBadge }}
      </span>

      <button
        v-if="canShowSinceLastReview"
        type="button"
        class="btn-subtle since-btn"
        :aria-pressed="isShowingSinceLastReview"
        :title="m.fileHeader.sinceLastReviewTitle"
        @click.stop="emit('toggleSinceLastReview')"
      >
        {{ m.fileHeader.sinceLastReview }}
      </button>
    </div>

    <div class="file-header-right">
      <div
        v-if="isSvg"
        role="group"
        :aria-label="m.fileHeader.svgViewModeAria"
        class="segmented header-mode-group"
        @click.stop
      >
        <button
          type="button"
          :aria-pressed="!isSvgCodeView"
          @click="isSvgCodeView && emit('toggleSvgCodeView')"
        >
          {{ m.fileHeader.svgView }}
        </button>
        <button
          type="button"
          :aria-pressed="Boolean(isSvgCodeView)"
          @click="!isSvgCodeView && emit('toggleSvgCodeView')"
        >
          {{ m.fileHeader.code }}
        </button>
      </div>

      <div
        v-if="isMarkdown"
        role="group"
        :aria-label="m.fileHeader.markdownViewModeAria"
        class="segmented header-mode-group"
        @click.stop
      >
        <button
          type="button"
          :aria-pressed="!isMarkdownPreview"
          @click="isMarkdownPreview && emit('toggleMarkdownPreview')"
        >
          {{ m.fileHeader.code }}
        </button>
        <button
          type="button"
          :aria-pressed="Boolean(isMarkdownPreview)"
          @click="!isMarkdownPreview && emit('toggleMarkdownPreview')"
        >
          {{ m.fileHeader.preview }}
        </button>
      </div>

      <span
        class="hover-actions"
        :class="{ 'is-pinned': isExplaining || hasExplanation }"
      >
        <button
          v-if="!entry.isBinary"
          type="button"
          class="btn-subtle header-action-btn"
          :aria-pressed="Boolean(hasExplanation)"
          :disabled="Boolean(isExplaining)"
          :title="m.fileHeader.explainTitle"
          @click.stop="emit('explainFile')"
        >
          <span v-if="isExplaining" class="spinner spinner-sm" aria-hidden="true" />
          <span>{{ m.fileHeader.explain }}</span>
        </button>

        <button
          type="button"
          class="btn-subtle header-icon-btn"
          :aria-label="m.fileHeader.copyPath"
          :title="m.fileHeader.copyPath"
          @click.stop="emit('copyPath')"
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="5" y="5" width="8.5" height="8.5" rx="1.5" stroke="currentColor" stroke-width="1.35" />
            <path d="M3 10.5H2.5C1.95 10.5 1.5 10.05 1.5 9.5V2.5C1.5 1.95 1.95 1.5 2.5 1.5H9.5C10.05 1.5 10.5 1.95 10.5 2.5V3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
          </svg>
        </button>

        <button
          type="button"
          class="btn-subtle header-icon-btn"
          :aria-label="m.fileHeader.openInEditor"
          :title="m.fileHeader.openInEditor"
          @click.stop="emit('openInEditor')"
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M6.5 3.5H3.5C2.95 3.5 2.5 3.95 2.5 4.5V12.5C2.5 13.05 2.95 13.5 3.5 13.5H11.5C12.05 13.5 12.5 13.05 12.5 12.5V9.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
            <path d="M9.5 2.5H13.5V6.5M13.5 2.5L7.5 8.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </span>

      <span v-if="!entry.isBinary" class="file-line-stats mono">
        <span class="stat-add">+{{ entry.additions }}</span>
        <span class="stat-del">-{{ entry.deletions }}</span>
      </span>
      <span v-else class="file-line-stats mono muted">
        {{ formatBytes(entry.beforeSizeBytes, locale) }} →
        {{ formatBytes(entry.afterSizeBytes, locale) }}
      </span>

      <button
        type="button"
        class="btn-subtle comment-icon-btn"
        :class="{ 'has-comments': commentCount > 0 }"
        :aria-label="m.fileHeader.fileCommentsAria"
        :title="m.fileHeader.fileCommentsTitle"
        @click.stop="emit('toggleFileComments')"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M2.5 3.5C2.5 2.95 2.95 2.5 3.5 2.5H12.5C13.05 2.5 13.5 2.95 13.5 3.5V10.5C13.5 11.05 13.05 11.5 12.5 11.5H6L3 14V11.5H3.5C2.95 11.5 2.5 11.05 2.5 10.5V3.5Z"
            stroke="currentColor"
            stroke-width="1.35"
            stroke-linejoin="round"
          />
        </svg>
        <span v-if="commentCount > 0" class="comment-count tabular">{{
          commentCount
        }}</span>
      </button>

      <button
        type="button"
        class="reviewed-toggle"
        :aria-pressed="isReviewed"
        :title="
          isReviewed && entry.autoAccepted
            ? localizedRuleName
              ? m.fileHeader.reviewedAutoWithRuleTitle(localizedRuleName)
              : m.fileHeader.reviewedAutoTitle
            : m.fileHeader.reviewedShortcutTitle
        "
        @click.stop="emit('toggleReviewed')"
      >
        <span class="reviewed-box" aria-hidden="true">{{ isReviewed ? "✓" : "" }}</span>
        <span>{{ m.fileHeader.reviewed }}</span>
      </button>
    </div>
    </div>
  </div>
</template>

<style scoped>
.file-header-sticky {
  position: sticky;
  top: 0;
  z-index: 4;
  padding: 6px 8px 0;
  background: var(--bg-canvas);
  flex-shrink: 0;
}

.file-header-bar {
  position: relative;
  min-height: 36px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 5px 10px;
  background-color: var(--bg-surface);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.14);
  cursor: pointer;
  transition: border-color 0.12s ease, background-color 0.12s ease;
}

.file-header-bar.is-collapsed:hover {
  background-color: var(--bg-hover);
}

.file-header-bar.is-active {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border-strong));
}

.file-header-bar.is-active::before {
  content: "";
  position: absolute;
  inset-block: 5px;
  left: 0;
  width: 3px;
  border-radius: 0 2px 2px 0;
  background: var(--accent);
  pointer-events: none;
}

.file-header-bar.is-collapsed {
  box-shadow: none;
}

.collapse-btn {
  min-block-size: 24px;
  width: 24px;
  padding: 0;
  justify-content: center;
  flex-shrink: 0;
  color: var(--text-secondary);
}

.collapse-btn:hover,
.file-header-bar.is-collapsed:hover .collapse-btn {
  color: var(--text-primary);
}

.collapse-chevron {
  display: block;
  transition: transform 0.14s ease;
}

.collapse-chevron.is-expanded {
  transform: rotate(90deg);
}

.file-header-left,
.file-header-right {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}

.reviewed-toggle {
  min-block-size: 24px;
  padding: 2px 8px;
  border-color: var(--border-subtle);
  background: var(--bg-elevated);
  font-size: 12px;
  color: var(--text-secondary);
}

.reviewed-toggle[aria-pressed="true"] {
  border-color: color-mix(in srgb, var(--diff-add-text) 45%, transparent);
  background: var(--diff-add-bg);
  color: var(--diff-add-text);
}

.reviewed-box {
  display: inline-grid;
  place-items: center;
  width: 13px;
  height: 13px;
  border: 1px solid currentColor;
  border-radius: 3px;
  font-size: 11px;
  line-height: 1;
}

/* Secondary file actions appear on hover, keyboard focus or for the active file */
.hover-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  visibility: hidden;
}

.file-header-bar:hover .hover-actions,
.file-header-bar:focus-within .hover-actions,
.file-header-bar.is-active .hover-actions,
.hover-actions.is-pinned {
  visibility: visible;
}

.file-path {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
  word-break: break-all;
  cursor: text;
}

.header-file-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  display: block;
}

.file-name {
  font-weight: 600;
  color: var(--text-primary);
}

.file-dir {
  color: var(--text-muted);
  font-size: 12px;
}

.old-path {
  color: var(--text-muted);
}

.arrow {
  color: var(--diff-move-text);
}

.since-btn {
  font-size: 11px;
  min-block-size: 22px;
  padding: 1px 8px;
}

.file-line-stats {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 500;
}

.muted {
  color: var(--text-muted);
}

.comment-icon-btn {
  min-block-size: 24px;
  padding: 2px 7px;
  gap: 5px;
  color: var(--text-secondary);
}

.comment-icon-btn.has-comments {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  background: var(--accent-soft);
}

.comment-count {
  font-size: 11px;
  font-weight: 600;
}

.header-mode-group button {
  font-size: 11px;
  min-block-size: 20px;
  padding: 0 6px;
}

.header-action-btn {
  min-block-size: 24px;
  padding: 1px 7px;
  font-size: 11px;
  color: var(--text-secondary);
}

.header-icon-btn {
  min-block-size: 24px;
  width: 24px;
  padding: 0;
  justify-content: center;
  color: var(--text-secondary);
}
</style>
