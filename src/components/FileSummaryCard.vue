<script setup lang="ts">
import type { FileDiffDetail } from "../types/ipc";
import { formatBytes } from "../utils/format";

defineProps<{
  detail: FileDiffDetail;
  mode: "mechanical" | "large" | "binary" | "pureFileRename";
}>();

const emit = defineEmits<{
  showFullDiff: [];
}>();
</script>

<template>
  <div class="summary-card-wrap">
    <section class="summary-card">
      <template v-if="mode === 'pureFileRename'">
        <span class="badge badge-mechanical">перенос</span>
        <h2 class="card-title mono">
          {{ detail.oldPath }} → {{ detail.path }}
        </h2>
        <p class="card-desc">
          Файл перенесён или переименован без изменений содержимого.
        </p>
      </template>

      <template v-else-if="mode === 'mechanical' && detail.mechanical">
        <span class="badge badge-mechanical">механическая правка</span>
        <h2 class="card-title">{{ detail.mechanical.headline }}</h2>
        <p v-if="detail.mechanical.details" class="card-desc">
          {{ detail.mechanical.details }}
        </p>
        <div class="card-actions">
          <button type="button" class="btn-subtle" @click="emit('showFullDiff')">
            Показать полный дифф
          </button>
        </div>
      </template>

      <template v-else-if="mode === 'large'">
        <span class="badge badge-updated">
          {{ detail.isMinified ? "минифицированный файл" : "большой файл" }}
        </span>
        <h2 class="card-title">
          Дифф скрыт по умолчанию для сохранения отзывчивости
        </h2>
        <p class="card-desc">
          Строк: {{ detail.beforeLineCount }} → {{ detail.afterLineCount }}.
        </p>
        <div class="card-actions">
          <button type="button" class="btn-subtle" @click="emit('showFullDiff')">
            Показать всё равно
          </button>
        </div>
      </template>

      <template v-else-if="mode === 'binary' && detail.binaryInfo">
        <span class="badge">бинарный файл · {{ detail.binaryInfo.format }}</span>
        <h2 class="card-title mono">{{ detail.path }}</h2>
        <p class="card-desc tabular">
          Размер: {{ formatBytes(detail.binaryInfo.beforeSizeBytes) }} →
          {{ formatBytes(detail.binaryInfo.afterSizeBytes) }}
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
