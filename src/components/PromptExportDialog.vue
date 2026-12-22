<script setup lang="ts">
import { computed, ref } from "vue";

import { copyTextToClipboard, formatError } from "../api/tauri";
import { useModalDialog } from "../composables/useModalDialog";
import type { ReviewComment } from "../types/ipc";
import { formatDraftCommentsAsMarkdown } from "../utils/promptExport";

const props = defineProps<{
  open: boolean;
  comments: ReviewComment[];
  repoName: string;
  sourceLabel: string;
}>();

const emit = defineEmits<{
  close: [];
  markAsSent: [commentIds: string[]];
  notify: [message: string];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);
const copied = ref(false);
const generalNote = ref("");

const exportData = computed(() =>
  formatDraftCommentsAsMarkdown(
    props.comments,
    props.repoName,
    props.sourceLabel,
    generalNote.value,
  ),
);

const { onDialogClick } = useModalDialog(
  dialogRef,
  () => props.open,
  () => {
    copied.value = false;
  },
);

async function copyPrompt() {
  try {
    await copyTextToClipboard(exportData.value.markdown);
    copied.value = true;
    emit("notify", "Промпт скопирован в буфер обмена");
  } catch (err) {
    emit("notify", `Не удалось скопировать: ${formatError(err)}`);
  }
}

async function copyAndMarkSent() {
  try {
    await copyTextToClipboard(exportData.value.markdown);
    emit("markAsSent", exportData.value.draftIds);
    generalNote.value = "";
    emit("notify", "Промпт скопирован, замечания отмечены отправленными");
    emit("close");
  } catch (err) {
    emit("notify", `Не удалось скопировать: ${formatError(err)}`);
  }
}

function confirmMarkSent() {
  emit("markAsSent", exportData.value.draftIds);
  generalNote.value = "";
  emit("close");
}
</script>

<template>
  <dialog
    ref="dialogRef"
    aria-labelledby="prompt-export-title"
    closedby="any"
    @close="emit('close')"
    @click="onDialogClick($event, () => emit('close'))"
  >
    <header class="dialog-header">
      <h1 id="prompt-export-title">
        Промпт из черновиков ({{ exportData.draftIds.length }})
      </h1>
      <button type="button" aria-label="Закрыть" @click="emit('close')">✕</button>
    </header>

    <div class="dialog-body">
      <p v-if="exportData.draftIds.length === 0" class="muted">
        Нет комментариев со статусом «Черновик».
      </p>
      <template v-else>
        <label class="note-field">
          <span>Общее замечание к промпту (необязательно)</span>
          <textarea
            v-model="generalNote"
            rows="2"
            placeholder="Например: проверь тесты после правок и не меняй публичный API"
          />
        </label>
        <pre class="prompt-preview mono">{{ exportData.markdown }}</pre>
        <div v-if="copied" class="copied-banner">
          <span>
            Скопировано в буфер обмена. Отметить {{ exportData.draftIds.length }}
            комментариев как «Отправлен»?
          </span>
          <button type="button" class="btn-primary" @click="confirmMarkSent">
            Отметить как «Отправлен»
          </button>
        </div>
      </template>
    </div>

    <footer class="dialog-footer">
      <button type="button" class="btn-subtle" @click="emit('close')">
        Закрыть
      </button>
      <button
        v-if="exportData.draftIds.length > 0"
        type="button"
        class="btn-subtle"
        @click="copyPrompt"
      >
        {{ copied ? "Скопировать ещё раз" : "Скопировать" }}
      </button>
      <button
        v-if="exportData.draftIds.length > 0"
        type="button"
        class="btn-primary"
        @click="copyAndMarkSent"
      >
        Скопировать и отметить отправленными
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
.note-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 10px;
  font-size: 12px;
  color: var(--text-secondary);
}

.note-field textarea {
  width: 100%;
  resize: vertical;
  font-size: 12.5px;
  color: var(--text-primary);
}

.prompt-preview {
  margin: 0;
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 12px;
  max-height: 48vh;
  overflow: auto;
}

.copied-banner {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--diff-add-bg);
  border: 1px solid color-mix(in srgb, var(--diff-add-text) 40%, transparent);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 12.5px;
}

.muted {
  color: var(--text-muted);
}
</style>
