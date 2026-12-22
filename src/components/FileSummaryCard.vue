<script setup lang="ts">
import { computed } from "vue";
import { formatMechanicalSummary, useI18n } from "../i18n";
import type { FileDiffDetail } from "../types/ipc";
import { formatBytes } from "../utils/format";

const props = defineProps<{
  detail: FileDiffDetail;
  mode: "mechanical" | "large" | "binary" | "pureFileRename";
}>();

const emit = defineEmits<{
  showFullDiff: [];
}>();

const { locale, m } = useI18n();

const mechanicalText = computed(() =>
  props.detail.mechanical
    ? formatMechanicalSummary(props.detail.mechanical, locale.value)
    : null,
);
</script>

<template>
  <div class="summary-card-wrap">
    <section class="summary-card">
      <template v-if="mode === 'pureFileRename'">
        <span class="badge badge-mechanical">{{
          m.summaryCard.pureFileRenameBadge
        }}</span>
        <h2 class="card-title mono">
          {{ detail.oldPath }} → {{ detail.path }}
        </h2>
        <p class="card-desc">
          {{ m.summaryCard.pureFileRenameDesc }}
        </p>
      </template>

      <template v-else-if="mode === 'mechanical' && mechanicalText">
        <span class="badge badge-mechanical">{{
          m.summaryCard.mechanicalBadge
        }}</span>
        <h2 class="card-title">{{ mechanicalText.headline }}</h2>
        <p v-if="mechanicalText.details" class="card-desc">
          {{ mechanicalText.details }}
        </p>
        <div class="card-actions">
          <button type="button" class="btn-subtle" @click="emit('showFullDiff')">
            {{ m.summaryCard.showFullDiff }}
          </button>
        </div>
      </template>

      <template v-else-if="mode === 'large'">
        <span class="badge badge-updated">
          {{
            detail.isMinified
              ? m.summaryCard.minifiedFileBadge
              : m.summaryCard.largeFileBadge
          }}
        </span>
        <h2 class="card-title">
          {{ m.summaryCard.largeFileTitle }}
        </h2>
        <p class="card-desc">
          {{ m.summaryCard.linesCount(detail.beforeLineCount, detail.afterLineCount) }}
        </p>
        <div class="card-actions">
          <button type="button" class="btn-subtle" @click="emit('showFullDiff')">
            {{ m.summaryCard.showAnyway }}
          </button>
        </div>
      </template>

      <template v-else-if="mode === 'binary' && detail.binaryInfo">
        <span class="badge">{{
          m.summaryCard.binaryFileBadge(detail.binaryInfo.format)
        }}</span>
        <h2 class="card-title mono">{{ detail.path }}</h2>
        <p class="card-desc tabular">
          {{
            m.summaryCard.sizeLabel(
              formatBytes(detail.binaryInfo.beforeSizeBytes, locale),
              formatBytes(detail.binaryInfo.afterSizeBytes, locale),
            )
          }}
        </p>
      </template>
    </section>
  </div>
</template>

<style scoped>
.summary-card-wrap {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px 24px;
  background: transparent;
}

.summary-card {
  max-width: 560px;
  width: 100%;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  padding: 20px 24px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.card-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  word-break: break-word;
}

.card-desc {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13px;
}

.card-actions {
  margin-top: 6px;
}
</style>
