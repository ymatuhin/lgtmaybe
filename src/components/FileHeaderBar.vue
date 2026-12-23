<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import { computed } from "vue";
import {
  formatMechanicalSummary,
  localizeAutoAcceptRuleName,
  useI18n,
} from "../i18n";
import type { DiffFileEntry, MechanicalCategory } from "../types/ipc";
import { resolveFileIconUrl, type IconThemeMode } from "../utils/fileIcons";
import { changeBadges, type ReplacementGroup } from "../utils/changeBadges";
import { formatBytes } from "../utils/format";

const props = defineProps<{
  entry: DiffFileEntry;
  replacement?: ReplacementGroup;
  canShowSinceLastReview: boolean;
  isShowingSinceLastReview: boolean;
  commentCount: number;
  collapsed: boolean;
  active: boolean;
  iconPack?: string;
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
  acceptReplacement: [paths: string[]];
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
        <AppIcon name="chevron" class="collapse-chevron" :class="{ 'is-expanded': !collapsed }" />
      </button>

      <span class="file-path mono" :title="entry.path">
        <img
          class="header-file-icon"
          :src="resolveFileIconUrl(entry.path, iconThemeMode, iconPack)"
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

      <span v-for="badge in changeBadges(entry)" :key="badge" class="badge">
        {{ m.fileHeader.changeBadges[badge] }}
      </span>

      <button
        v-if="replacement"
        type="button"
        class="badge badge-mechanical accept-replacement"
        :title="replacement.title"
        @click.stop="emit('acceptReplacement', replacement.paths)"
      >
        <span class="mono">{{ replacement.label }}</span>
        {{ m.fileHeader.acceptReplacement(replacement.paths.length) }}
      </button>
      <span
        v-else-if="entry.mechanical"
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

      <span v-if="!entry.isBinary" class="file-line-stats mono">
        <span class="stat-add">+{{ entry.additions }}</span>
        <span class="stat-del">-{{ entry.deletions }}</span>
      </span>
      <span v-else class="file-line-stats mono muted">
        {{ formatBytes(entry.beforeSizeBytes, locale) }} →
        {{ formatBytes(entry.afterSizeBytes, locale) }}
      </span>

      <span
        class="hover-actions"
        :class="{ 'is-pinned': isExplaining || hasExplanation }"
      >
        <button
          v-if="!entry.isBinary"
          type="button"
          class="header-icon-btn"
          :aria-label="m.fileHeader.explain"
          :aria-pressed="Boolean(hasExplanation)"
          :disabled="Boolean(isExplaining)"
          :title="m.fileHeader.explainTitle"
          @click.stop="emit('explainFile')"
        >
          <span v-if="isExplaining" class="spinner spinner-sm" aria-hidden="true" />
          <AppIcon v-else name="question" />
        </button>

        <button
          type="button"
          class="header-icon-btn"
          :aria-label="m.fileHeader.copyPath"
          :title="m.fileHeader.copyPath"
          @click.stop="emit('copyPath')"
        >
          <AppIcon name="copy" />
        </button>

        <button
          type="button"
          class="header-icon-btn"
          :aria-label="m.fileHeader.openInEditor"
          :title="m.fileHeader.openInEditor"
          @click.stop="emit('openInEditor')"
        >
          <AppIcon name="external" />
        </button>
      </span>

      <button
        type="button"
        class="comment-icon-btn"
        :class="{ 'has-comments': commentCount > 0 }"
        :aria-label="m.fileHeader.fileCommentsAria"
        :title="m.fileHeader.fileCommentsTitle"
        @click.stop="emit('toggleFileComments')"
      >
        <AppIcon name="comment" />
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
        <span class="reviewed-box" aria-hidden="true"><AppIcon v-if="isReviewed" name="check" /></span>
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
  padding-top: 6px;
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
  border: 1px solid var(--file-border);
  border-radius: var(--radius-md) var(--radius-md) 0 0;
  cursor: pointer;
  transition: background-color 0.12s ease;
}

.file-header-bar.is-collapsed:hover {
  background-color: var(--bg-hover);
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

.accept-replacement {
  cursor: pointer;
}

.accept-replacement:hover {
  border-color: currentColor;
}

.accept-replacement span {
  overflow-wrap: anywhere;
}

.file-header-right {
  margin-inline-start: auto;
  gap: 4px;
}

.reviewed-toggle::before {
  content: "";
  height: 16px;
  border-inline-start: 1px solid var(--border-strong);
  position: absolute;
  inset-inline-start: -7px;
}

.reviewed-toggle {
  position: relative;
  margin-inline-start: 8px;
  min-block-size: 24px;
  padding: 2px 6px;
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
  width: 16px;
  height: 16px;
  border: 1px solid currentColor;
  border-radius: 3px;
}

.reviewed-box svg {
  width: 12px;
  height: 12px;
}

/* Secondary file actions appear on hover, keyboard focus or for the active file */
.hover-actions {
  display: none;
  align-items: center;
  gap: 4px;
}

.file-header-bar:hover .hover-actions,
.file-header-bar:focus-within .hover-actions,
.file-header-bar.is-active .hover-actions,
.hover-actions.is-pinned {
  display: inline-flex;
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
  margin-inline-end: 6px;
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
  padding: 0 4px;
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

.header-icon-btn {
  min-block-size: 24px;
  width: 24px;
  padding: 0;
  justify-content: center;
  color: var(--text-secondary);
}
</style>
