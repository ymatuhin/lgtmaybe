<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import { computed, ref } from "vue";

import { useI18n } from "../i18n";
import type { CommentStatus, ReviewComment } from "../types/ipc";

type FilterKind = "all" | CommentStatus;

const props = defineProps<{
  comments: ReviewComment[];
}>();

const emit = defineEmits<{
  jumpToComment: [
    filePath: string,
    line: number | null,
    side: "before" | "after" | null,
  ];
  setStatus: [commentIds: string[], status: CommentStatus];
  deleteComment: [commentId: string];
  openPromptExport: [];
}>();

const { m } = useI18n();
const activeFilter = ref<FilterKind>("all");

const counts = computed(() => {
  let draft = 0;
  let sent = 0;
  let resolved = 0;
  for (const c of props.comments) {
    if (c.status === "draft") draft += 1;
    else if (c.status === "sent") sent += 1;
    else if (c.status === "resolved") resolved += 1;
  }
  return { all: props.comments.length, draft, sent, resolved };
});

const filteredComments = computed(() => {
  const list =
    activeFilter.value === "all"
      ? props.comments
      : props.comments.filter((c) => c.status === activeFilter.value);
  return [...list].sort((a, b) => {
    const byFile = a.filePath.localeCompare(b.filePath);
    if (byFile !== 0) return byFile;
    return (a.startLine ?? 0) - (b.startLine ?? 0);
  });
});

function locationLabel(comment: ReviewComment): string {
  if (comment.startLine == null) return m.value.commentsPanel.wholeFile;
  if (comment.endLine != null && comment.endLine !== comment.startLine) {
    return `L${comment.startLine}–${comment.endLine}`;
  }
  return `L${comment.startLine}`;
}

function statusLabel(status: CommentStatus): string {
  return m.value.commentThread.status[status];
}

function statusBadgeClass(status: CommentStatus): string {
  if (status === "draft") return "badge-updated";
  if (status === "sent") return "badge-mechanical";
  return "badge-reviewed";
}
</script>

<template>
  <div class="comments-panel">
    <div v-if="counts.draft > 0" class="comments-cta">
      <button
        type="button"
        class="btn-primary export-btn"
        @click="emit('openPromptExport')"
      >
        {{ m.commentsPanel.copyPromptCount(counts.draft) }}
      </button>
    </div>

    <div class="comments-filters" role="group" :aria-label="m.commentsPanel.filterAria">
      <button
        type="button"
        class="filter-chip"
        :aria-pressed="activeFilter === 'all'"
        @click="activeFilter = 'all'"
      >
        {{ m.commentsPanel.filterAll }} <span class="tabular">{{ counts.all }}</span>
      </button>
      <button
        type="button"
        class="filter-chip"
        :aria-pressed="activeFilter === 'draft'"
        @click="activeFilter = 'draft'"
      >
        {{ m.commentsPanel.filterDraft }} <span class="tabular">{{ counts.draft }}</span>
      </button>
      <button
        type="button"
        class="filter-chip"
        :aria-pressed="activeFilter === 'sent'"
        @click="activeFilter = 'sent'"
      >
        {{ m.commentsPanel.filterSent }} <span class="tabular">{{ counts.sent }}</span>
      </button>
      <button
        type="button"
        class="filter-chip"
        :aria-pressed="activeFilter === 'resolved'"
        @click="activeFilter = 'resolved'"
      >
        {{ m.commentsPanel.filterResolved }} <span class="tabular">{{ counts.resolved }}</span>
      </button>
    </div>

    <div v-if="comments.length === 0" class="comments-empty">
      <p>{{ m.commentsPanel.emptyTitle }}</p>
      <p class="muted">
        {{ m.commentsPanel.emptyHintBeforePlus }} <code>+</code>
        {{ m.commentsPanel.emptyHintBetween }} <code>c</code
        >{{ m.commentsPanel.emptyHintAfterKey }}
      </p>
    </div>

    <div v-else-if="filteredComments.length === 0" class="comments-empty">
      <p>{{ m.commentsPanel.emptyFiltered }}</p>
    </div>

    <ul v-else class="comments-list">
      <li
        v-for="comment in filteredComments"
        :key="comment.id"
        class="comment-item"
        :class="{ 'is-resolved': comment.status === 'resolved' }"
      >
        <button
          type="button"
          class="comment-jump-btn"
          @click="
            emit(
              'jumpToComment',
              comment.filePath,
              comment.startLine,
              comment.side,
            )
          "
        >
          <span class="comment-item-head">
            <span class="comment-file mono" :title="comment.filePath">
              {{ comment.filePath }}
            </span>
            <span class="comment-loc mono">{{ locationLabel(comment) }}</span>
          </span>
          <span class="comment-snippet">{{ comment.body }}</span>
        </button>

        <div class="comment-item-foot">
          <span class="badge" :class="statusBadgeClass(comment.status)">
            {{ statusLabel(comment.status) }}
          </span>
          <div class="comment-item-actions">
            <button
              v-if="comment.status === 'sent'"
              type="button"
              class="tiny-btn"
              @click="emit('setStatus', [comment.id], 'resolved')"
            >
              {{ m.commentThread.resolveBtn }}
            </button>
            <button
              v-if="comment.status !== 'draft'"
              type="button"
              class="tiny-btn"
              @click="emit('setStatus', [comment.id], 'draft')"
            >
              {{ m.commentThread.reopenBtn }}
            </button>
            <button
              v-if="comment.status === 'draft'"
              type="button"
              class="tiny-btn"
              @click="emit('setStatus', [comment.id], 'sent')"
            >
              {{ m.commentThread.status.sent }}
            </button>
            <button
              type="button"
              class="tiny-btn btn-danger"
              :aria-label="m.commentsPanel.deleteCommentAria"
              @click="emit('deleteComment', comment.id)"
            >
              <AppIcon name="close" />
            </button>
          </div>
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.comments-panel {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.comments-cta {
  padding: 8px 10px 0;
}

.export-btn {
  width: 100%;
  justify-content: center;
}

.comments-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 8px;
  border-bottom: 1px solid var(--border-subtle);
}

.filter-chip {
  font-size: 11px;
  min-block-size: 22px;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
  color: var(--text-secondary);
  gap: 4px;
}

.comments-empty {
  padding: 18px 12px;
  color: var(--text-secondary);
  font-size: 12px;
}

.comments-empty .muted {
  color: var(--text-muted);
  font-size: 12px;
}

.comments-empty code {
  font-family: var(--font-code);
  font-size: 11px;
  padding: 0 4px;
  border-radius: 3px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
}

.comments-list {
  flex: 1;
  overflow: auto;
  list-style: none;
  margin: 0;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.comment-item {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
  overflow: hidden;
}

.comment-item.is-resolved {
  opacity: 0.68;
}

.comment-jump-btn {
  width: 100%;
  flex-direction: column;
  align-items: stretch;
  gap: 4px;
  padding: 7px 8px;
  border-radius: 0;
  white-space: normal;
  text-align: left;
}

.comment-item-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}

.comment-file {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--text-primary);
  font-weight: 500;
  word-break: break-all;
}

.comment-loc {
  font-size: 11px;
  color: var(--accent);
  flex-shrink: 0;
}

.comment-snippet {
  font-size: 12px;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  white-space: pre-wrap;
  word-break: break-word;
}

.comment-item-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 8px 6px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-surface);
}

.comment-item-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.tiny-btn {
  min-block-size: 20px;
  padding: 1px 6px;
  font-size: 11px;
}
</style>
