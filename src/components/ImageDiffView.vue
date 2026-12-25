<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { useI18n } from "../i18n";
import type { ImageDiffDetail, ImageSideInfo } from "../types/ipc";
import { formatBytes } from "../utils/format";

const props = defineProps<{
  imageDiff: ImageDiffDetail;
}>();

const { locale, m } = useI18n();
const compareMode = ref<"side-by-side" | "onion">("side-by-side");
const overlayOpacityPercent = ref(50);

function isRenderableSide(side: ImageSideInfo | null): side is ImageSideInfo {
  return side != null && !side.isTooLarge && Boolean(side.dataUrl);
}

const canRenderBefore = computed(() => isRenderableSide(props.imageDiff.before));
const canRenderAfter = computed(() => isRenderableSide(props.imageDiff.after));
const canOverlay = computed(() => canRenderBefore.value && canRenderAfter.value);

watch(
  canOverlay,
  (allowed) => {
    if (!allowed && compareMode.value === "onion") {
      compareMode.value = "side-by-side";
    }
  },
  { immediate: true },
);

function formatDimensions(w: number | null, h: number | null): string {
  if (w == null || h == null) return "—";
  return `${w} × ${h}`;
}
</script>

<template>
  <div class="image-diff">
    <div class="image-controls">
      <div role="group" :aria-label="m.imageDiff.modeAria" class="segmented">
        <button
          type="button"
          :aria-pressed="compareMode === 'side-by-side'"
          @click="compareMode = 'side-by-side'"
        >
          {{ m.imageDiff.sideBySide }}
        </button>
        <button
          type="button"
          :aria-pressed="compareMode === 'onion'"
          :disabled="!canOverlay"
          @click="compareMode = 'onion'"
        >
          {{ m.imageDiff.overlay }}
        </button>
      </div>

      <label v-if="compareMode === 'onion'" class="opacity-slider">
        <span>{{ m.imageDiff.overlayOpacity(overlayOpacityPercent) }}</span>
        <input
          v-model.number="overlayOpacityPercent"
          type="range"
          min="0"
          max="100"
        />
      </label>

      <div class="image-meta-summary tabular">
        <span v-if="imageDiff.before">
          {{ m.imageDiff.beforeLabel }} {{ imageDiff.before.format }},
          {{ formatDimensions(imageDiff.before.width, imageDiff.before.height) }},
          {{ formatBytes(imageDiff.before.sizeBytes, locale) }}
        </span>
        <span v-if="imageDiff.before && imageDiff.after">→</span>
        <span v-if="imageDiff.after">
          {{ m.imageDiff.afterLabel }} {{ imageDiff.after.format }},
          {{ formatDimensions(imageDiff.after.width, imageDiff.after.height) }},
          {{ formatBytes(imageDiff.after.sizeBytes, locale) }}
        </span>
        <span
          class="delta"
          :class="
            imageDiff.sizeDeltaBytes > 0
              ? 'stat-del'
              : imageDiff.sizeDeltaBytes < 0
                ? 'stat-add'
                : ''
          "
        >
          ({{ imageDiff.sizeDeltaBytes >= 0 ? "+" : ""
          }}{{ formatBytes(imageDiff.sizeDeltaBytes, locale) }})
        </span>
      </div>
    </div>

    <div v-if="compareMode === 'side-by-side'" class="image-side-by-side">
      <figure class="image-pane">
        <figcaption>
          <span>{{ m.imageDiff.before }}</span>
          <span v-if="imageDiff.before" class="muted tabular">
            {{ formatDimensions(imageDiff.before.width, imageDiff.before.height) }}
            · {{ formatBytes(imageDiff.before.sizeBytes, locale) }}
          </span>
        </figcaption>
        <div class="checkerboard">
          <img
            v-if="imageDiff.before && canRenderBefore"
            :src="imageDiff.before.dataUrl"
            :alt="m.imageDiff.beforeAlt(imageDiff.path)"
          />
          <span v-else-if="imageDiff.before" class="muted">
            {{ m.imageDiff.tooLarge(formatBytes(imageDiff.before.sizeBytes, locale)) }}
          </span>
          <span v-else class="muted">{{ m.imageDiff.fileAdded }}</span>
        </div>
      </figure>

      <figure class="image-pane">
        <figcaption>
          <span>{{ m.imageDiff.after }}</span>
          <span v-if="imageDiff.after" class="muted tabular">
            {{ formatDimensions(imageDiff.after.width, imageDiff.after.height) }}
            · {{ formatBytes(imageDiff.after.sizeBytes, locale) }}
          </span>
        </figcaption>
        <div class="checkerboard">
          <img
            v-if="imageDiff.after && canRenderAfter"
            :src="imageDiff.after.dataUrl"
            :alt="m.imageDiff.afterAlt(imageDiff.path)"
          />
          <span v-else-if="imageDiff.after" class="muted">
            {{ m.imageDiff.tooLarge(formatBytes(imageDiff.after.sizeBytes, locale)) }}
          </span>
          <span v-else class="muted">{{ m.imageDiff.fileDeleted }}</span>
        </div>
      </figure>
    </div>

    <div v-else class="image-onion-wrap">
      <div class="onion-stage checkerboard">
        <img
          v-if="imageDiff.before"
          :src="imageDiff.before.dataUrl"
          :alt="m.imageDiff.baseAlt(imageDiff.path)"
          class="onion-base"
        />
        <img
          v-if="imageDiff.after"
          :src="imageDiff.after.dataUrl"
          :alt="m.imageDiff.overlayAlt(imageDiff.path)"
          class="onion-overlay"
          :style="{ opacity: overlayOpacityPercent / 100 }"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.image-diff {
  display: flex;
  flex-direction: column;
  background: transparent;
}

.image-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-surface);
}

.opacity-slider {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.image-meta-summary {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
}

.image-side-by-side {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  padding: 16px;
  flex: 1;
}

.image-pane {
  margin: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--bg-surface);
}

.image-pane figcaption {
  display: flex;
  justify-content: space-between;
  padding: 6px 10px;
  font-size: 12px;
  border-bottom: 1px solid var(--border-subtle);
}

.checkerboard {
  flex: 1;
  min-height: 260px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background-image:
    linear-gradient(45deg, var(--bg-elevated) 25%, transparent 25%),
    linear-gradient(-45deg, var(--bg-elevated) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, var(--bg-elevated) 75%),
    linear-gradient(-45deg, transparent 75%, var(--bg-elevated) 75%);
  background-size: 16px 16px;
  background-position: 0 0, 0 8px, 8px -8px, -8px 0;
}

.checkerboard img {
  max-width: 100%;
  max-height: 68vh;
  object-fit: contain;
}

.image-onion-wrap {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.onion-stage {
  position: relative;
  display: inline-grid;
  place-items: center;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  overflow: hidden;
}

.onion-base,
.onion-overlay {
  grid-area: 1 / 1;
  max-width: 80vw;
  max-height: 70vh;
  object-fit: contain;
}

.muted {
  color: var(--text-muted);
}
</style>
