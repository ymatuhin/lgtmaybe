<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import { computed, ref } from "vue";

import { copyTextToClipboard, formatError } from "../api/tauri";
import { useModalDialog } from "../composables/useModalDialog";
import { useI18n } from "../i18n";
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

const { locale, m } = useI18n();
const dialogRef = ref<HTMLDialogElement | null>(null);
const copied = ref(false);
const generalNote = ref("");

const exportData = computed(() =>
  formatDraftCommentsAsMarkdown(
    props.comments,
    props.repoName,
    props.sourceLabel,
    generalNote.value,
    locale.value,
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
    emit("notify", m.value.promptExport.copiedToast);
  } catch (err) {
    emit("notify", m.value.promptExport.copyError(formatError(err)));
  }
}

async function copyAndMarkSent() {
  try {
    await copyTextToClipboard(exportData.value.markdown);
    emit("markAsSent", exportData.value.draftIds);
    generalNote.value = "";
    emit("notify", m.value.promptExport.copiedAndMarkedToast);
    emit("close");
  } catch (err) {
    emit("notify", m.value.promptExport.copyError(formatError(err)));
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
        {{ m.promptExport.title(exportData.draftIds.length) }}
      </h1>
      <button type="button" :aria-label="m.common.close" @click="emit('close')"><AppIcon name="close" /></button>
    </header>

    <div class="dialog-body">
      <p v-if="exportData.draftIds.length === 0" class="muted">
        {{ m.promptExport.noDrafts }}
      </p>
      <template v-else>
        <label class="note-field">
          <span>{{ m.promptExport.generalNoteLabel }}</span>
          <textarea
            v-model="generalNote"
            rows="2"
            :placeholder="m.promptExport.generalNotePlaceholder"
          />
        </label>
        <pre class="prompt-preview mono">{{ exportData.markdown }}</pre>
        <div v-if="copied" class="copied-banner">
          <span>
            {{ m.promptExport.copiedBanner(exportData.draftIds.length) }}
          </span>
          <button type="button" class="btn-primary" @click="confirmMarkSent">
            {{ m.promptExport.markAsSentBtn }}
          </button>
        </div>
      </template>
    </div>

    <footer class="dialog-footer">
      <button type="button" class="btn-subtle" @click="emit('close')">
        {{ m.common.close }}
      </button>
      <button
        v-if="exportData.draftIds.length > 0"
        type="button"
        class="btn-subtle"
        @click="copyPrompt"
      >
        {{ copied ? m.promptExport.copyAgainBtn : m.promptExport.copyBtn }}
      </button>
      <button
        v-if="exportData.draftIds.length > 0"
        type="button"
        class="btn-primary"
        @click="copyAndMarkSent"
      >
        {{ m.promptExport.copyAndMarkSentBtn }}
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
  font-size: 12px;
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
  font-size: 12px;
}

.muted {
  color: var(--text-muted);
}
</style>
