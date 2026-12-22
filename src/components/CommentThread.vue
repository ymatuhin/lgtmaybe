<script setup lang="ts">
import { nextTick, ref, watch } from "vue";

import { useI18n } from "../i18n";
import type { CommentStatus, ReviewComment } from "../types/ipc";

const props = defineProps<{
  comments: ReviewComment[];
  composerOpen?: boolean;
  filePath: string;
  startLine: number | null;
  endLine: number | null;
  side: "before" | "after" | null;
  codeSnippet: string | null;
}>();

const emit = defineEmits<{
  save: [comment: ReviewComment];
  delete: [commentId: string];
  setStatus: [commentIds: string[], status: CommentStatus];
  closeComposer: [];
}>();

const { m } = useI18n();
const draftBody = ref("");
const editingId = ref<string | null>(null);
const editingBody = ref("");
const composerTextareaRef = ref<HTMLTextAreaElement | null>(null);

watch(
  () => props.composerOpen,
  async (open) => {
    if (open) {
      await nextTick();
      composerTextareaRef.value?.focus();
    }
  },
  { immediate: true },
);

function submitNew() {
  const body = draftBody.value.trim();
  if (!body) return;
  const now = Math.floor(Date.now() / 1000);
  emit("save", {
    id: crypto.randomUUID(),
    filePath: props.filePath,
    startLine: props.startLine,
    endLine: props.endLine,
    side: props.side,
    codeSnippet: props.codeSnippet,
    body,
    status: "draft",
    createdAt: now,
    updatedAt: now,
  });
  draftBody.value = "";
  emit("closeComposer");
}

function startEdit(comment: ReviewComment) {
  editingId.value = comment.id;
  editingBody.value = comment.body;
}

function submitEdit(comment: ReviewComment) {
  const body = editingBody.value.trim();
  if (!body) return;
  emit("save", {
    ...comment,
    body,
    updatedAt: Math.floor(Date.now() / 1000),
  });
  editingId.value = null;
  editingBody.value = "";
}

function locationLabel(comment: ReviewComment): string {
  if (comment.startLine == null) return m.value.commentThread.fileComment;
  if (comment.endLine != null && comment.endLine !== comment.startLine) {
    return m.value.commentThread.linesLocation(comment.startLine, comment.endLine);
  }
  return m.value.commentThread.lineLocation(comment.startLine);
}
function statusLabel(status: CommentStatus): string {
  return m.value.commentThread.status[status];
}

function statusBadgeClass(status: CommentStatus): string {
  if (status === "sent") return "badge-mechanical";
  if (status === "resolved") return "badge-reviewed";
  return "badge-updated";
}
</script>

<template>
  <div class="comment-thread">
    <article
      v-for="comment in comments"
      :key="comment.id"
      class="comment-card"
      :class="{
        'comment-sent': comment.status === 'sent',
        'comment-resolved': comment.status === 'resolved',
      }"
    >
      <header class="comment-header">
        <span class="comment-loc">{{ locationLabel(comment) }}</span>
        <span class="badge" :class="statusBadgeClass(comment.status)">
          {{ statusLabel(comment.status) }}
        </span>
        <div class="comment-actions">
          <button
            v-if="comment.status === 'sent'"
            type="button"
            class="tiny-btn"
            @click="emit('setStatus', [comment.id], 'resolved')"
          >
            {{ m.commentThread.resolveBtn }}
          </button>
          <button
            type="button"
            class="tiny-btn"
            @click="
              emit(
                'setStatus',
                [comment.id],
                comment.status === 'draft' ? 'sent' : 'draft',
              )
            "
          >
            {{
              comment.status === "draft"
                ? m.commentThread.markSentBtn
                : m.commentThread.reopenBtn
            }}
          </button>
          <button
            v-if="comment.status !== 'resolved'"
            type="button"
            class="tiny-btn"
            @click="startEdit(comment)"
          >
            {{ m.common.edit }}
          </button>
          <button
            type="button"
            class="tiny-btn btn-danger"
            @click="emit('delete', comment.id)"
          >
            {{ m.common.delete }}
          </button>
        </div>
      </header>

      <div v-if="editingId === comment.id" class="comment-editor">
        <textarea v-model="editingBody" rows="3" autofocus />
        <div class="editor-actions">
          <button type="button" class="btn-subtle" @click="editingId = null">
            {{ m.common.cancel }}
          </button>
          <button type="button" class="btn-primary" @click="submitEdit(comment)">
            {{ m.common.save }}
          </button>
        </div>
      </div>

      <p v-else class="comment-body">{{ comment.body }}</p>
    </article>

    <form
      v-if="composerOpen"
      class="comment-card comment-composer"
      @submit.prevent="submitNew"
    >
      <header class="comment-header">
        <span class="comment-loc">
          <template v-if="startLine == null">{{
            m.commentThread.newFileComment
          }}</template>
          <template v-else-if="endLine != null && endLine !== startLine">
            {{ m.commentThread.commentForLines(startLine, endLine) }}
          </template>
          <template v-else>{{ m.commentThread.commentForLine(startLine) }}</template>
        </span>
      </header>
      <textarea
        ref="composerTextareaRef"
        v-model="draftBody"
        rows="3"
        :placeholder="m.commentThread.composerPlaceholder"
        @keydown.meta.enter="submitNew"
        @keydown.ctrl.enter="submitNew"
      />
      <div class="editor-actions">
        <button type="button" class="btn-subtle" @click="emit('closeComposer')">
          {{ m.common.cancel }}
        </button>
        <button type="submit" class="btn-primary" :disabled="!draftBody.trim()">
          {{ m.commentThread.addDraftBtn }}
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.comment-thread {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 14px 8px 56px;
  background: var(--bg-surface);
  border-top: 1px solid var(--border-subtle);
  border-bottom: 1px solid var(--border-subtle);
  font-family: var(--font-ui);
}

.comment-card {
  background: var(--bg-canvas);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  padding: 8px 10px;
}

.comment-sent {
  opacity: 0.78;
}

.comment-resolved {
  opacity: 0.58;
}

.comment-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  font-size: 12px;
}

.comment-loc {
  font-weight: 500;
  color: var(--text-secondary);
}

.comment-actions {
  margin-left: auto;
  display: inline-flex;
  gap: 4px;
}

.tiny-btn {
  font-size: 11px;
  padding: 1px 6px;
  min-block-size: 20px;
}

.comment-body {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 13px;
}

.comment-editor,
.comment-composer {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

textarea {
  width: 100%;
  resize: vertical;
  font-size: 13px;
}

.editor-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}
</style>
