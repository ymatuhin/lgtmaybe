<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "../i18n";

interface Item {
  label: string;
  detail?: string;
  group?: string;
  current?: boolean;
  select?: () => void;
}

const props = defineProps<{
  label: string;
  value: string;
  placeholder: string;
  items: Item[];
  disabled: boolean;
  compact?: boolean;
}>();

const { m } = useI18n();
const root = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const search = ref<HTMLInputElement>();
const list = ref<HTMLElement>();
const open = ref(false);
const query = ref("");
const active = ref(0);
const results = computed(() => {
  const term = query.value.trim().toLowerCase();
  return term ? props.items.filter(item =>
    [item.label, item.detail].some(text => text?.toLowerCase().includes(term)),
  ) : props.items;
});

watch(results, () => { active.value = 0; });
watch(() => props.disabled, () => { open.value = false; });
watch(open, (isOpen, _, onCleanup) => {
  if (!isOpen) return;
  const onOutsidePointerDown = (event: Event) => {
    const target = event.target as Node | null;
    if (target && root.value?.contains(target)) return;
    open.value = false;
  };
  window.addEventListener("pointerdown", onOutsidePointerDown, true);
  window.addEventListener("mousedown", onOutsidePointerDown, true);
  onCleanup(() => {
    window.removeEventListener("pointerdown", onOutsidePointerDown, true);
    window.removeEventListener("mousedown", onOutsidePointerDown, true);
  });
});

async function toggle() {
  open.value = !open.value;
  if (!open.value) return;
  query.value = "";
  active.value = 0;
  await nextTick();
  search.value?.focus();
}

function close() {
  open.value = false;
  trigger.value?.focus();
}

function choose(item?: Item) {
  if (!item) return;
  close();
  if (!item.current) item.select?.();
}

async function move(step: number) {
  const count = results.value.length;
  if (!count) return;
  active.value = (active.value + step + count) % count;
  await nextTick();
  list.value?.querySelector(".active")?.scrollIntoView({ block: "nearest" });
}

function leave(event: FocusEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) {
    open.value = false;
  }
}
</script>

<template>
  <div
    ref="root"
    class="picker"
    :class="{ compact }"
    @focusout="leave"
    @keydown.esc.stop="close"
    @keydown.down="open && ($event.preventDefault(), $event.stopPropagation(), move(1))"
    @keydown.up="open && ($event.preventDefault(), $event.stopPropagation(), move(-1))"
    @keydown.enter="open && ($event.preventDefault(), $event.stopPropagation(), choose(results[active]))"
  >
    <button
      ref="trigger" class="trigger" type="button" :disabled="disabled"
      :aria-label="label" :aria-expanded="open" :title="value"
      @mousedown.prevent @click="toggle"
    >
      <slot /><span>{{ value }}</span>
    </button>
    <div v-if="open" class="menu" data-tauri-drag-region="false" @mousedown.prevent>
      <input
        ref="search" v-model="query" type="search" :placeholder="placeholder" :aria-label="placeholder"
        @mousedown.stop
        @keydown.down.prevent.stop="move(1)" @keydown.up.prevent.stop="move(-1)"
        @keydown.enter.prevent.stop="choose(results[active])"
      />
      <div ref="list" class="list">
        <template v-for="(item, i) in results" :key="i">
          <div v-if="item.group && item.group !== results[i - 1]?.group" class="group">
            {{ item.group }}
          </div>
          <button
            type="button" class="row" :class="{ active: active === i }"
            :aria-current="item.current" :title="item.detail"
            @pointerenter="active = i" @click="choose(item)"
          >
            <span class="mark"><AppIcon v-if="item.current" name="check" small /></span>
            <span>{{ item.label }}<small v-if="item.detail">{{ item.detail }}</small></span>
          </button>
        </template>
        <div v-if="!results.length" class="group">{{ m.header.noMatches }}</div>
      </div>
      <div v-if="$slots.footer" class="footer" @click="close"><slot name="footer" /></div>
    </div>
  </div>
</template>

<style scoped>
.picker {
  font-size: 12px;
  position: relative;
  min-width: 0;
  max-width: 16vw;
}

.picker:last-child {
  max-width: 260px;
}

.trigger {
  max-width: 100%;
  padding: 1px 5px;
  gap: 4px;
}

.trigger[aria-expanded="true"] {
  color: var(--accent);
  background: var(--accent-soft);
}

span, small {
  overflow: hidden;
  text-overflow: ellipsis;
}

.menu {
  position: absolute;
  top: calc(100% + 3px);
  left: 0;
  z-index: 20;
  width: min(400px, 50vw);
  background: var(--bg-surface);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  box-shadow: 0 6px 20px #0003;
  overflow: hidden;
}

.compact .menu {
  width: min(300px, 70vw);
}

.menu input {
  width: 100%;
  height: 32px;
  padding: 0 9px;
  background: transparent;
  border: none;
  border-radius: 0;
  border-bottom: 1px solid var(--border-subtle);
  outline: none;
}

.menu input:focus-visible {
  border-bottom-color: var(--accent);
  box-shadow: inset 0 -1px 0 var(--accent);
}

.list {
  padding: 4px;
  max-height: 48vh;
  overflow: auto;
}

.group, small {
  display: block;
  font-size: 11px;
  color: var(--text-secondary);
}

.group {
  padding: 4px 6px;
}

.group:not(:first-child), .footer {
  border-top: 1px solid var(--border-subtle);
  padding-top: 6px;
  margin-top: 4px;
}

.footer {
  padding: 4px;
}

.row, .footer :slotted(button) {
  width: 100%;
  text-align: left;
  padding: 4px 6px;
  line-height: 1.35;
}

.row.active {
  background: var(--bg-active);
}

.mark {
  flex: 0 0 16px;
  color: var(--accent);
}

small {
  margin-top: 1px;
}
</style>
