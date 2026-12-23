<script lang="ts">
const frame = "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z";

const paths = {
  sidebarLeft: `${frame}M9 3v18`,
  sidebarRight: `${frame}M15 3v18`,
  worktree: "M3 12h4q2 0 4-2l9-7m-7 0h7v7M7 12q2 0 4 2l9 7m-7 0h7v-7",
  commit: "M2 12h5m10 0h5M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0Z",
  branch: "M6 3v12M6 15q0-9 9-9M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM21 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  refresh: "M21 10a9 9 0 1 0-1.2 7M21 4v6h-6",
  settings: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  unified: `${frame}M8 9h8M8 15h8`,
  split: `${frame}M12 3v18`,
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6",
  expand: "m6 9 6-6 6 6M6 15l6 6 6-6",
  collapse: "m6 3 6 6 6-6M6 21l6-6 6 6",
  more: "M4 12h.01M12 12h.01M20 12h.01",
  chevron: "m9 6 6 6-6 6",
  question: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9.1 9a3 3 0 1 1 4.5 3.2Q12 13 12 14M12 17h.01",
  copy: "M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2ZM5 16q-2 0-2-2V5q0-2 2-2h9q2 0 2 2",
  external: "M10 4H5q-2 0-2 2v13q0 2 2 2h13q2 0 2-2v-5M14 3h7v7M21 3l-10 10",
  comment: "M5 3h14q2 0 2 2v11q0 2-2 2H9l-6 4V5q0-2 2-2Z",
  close: "M5 5l14 14M19 5 5 19",
  up: "M12 21V3m-7 7 7-7 7 7",
  down: "M12 3v18m-7-7 7 7 7-7",
  check: "m4 12 5 5L20 6",
};
</script>

<script setup lang="ts">
defineProps<{ name: keyof typeof paths; small?: boolean }>();
</script>

<template>
  <svg
    :class="{ small }"
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="name === 'more' ? 3 : 1.875"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path :d="paths[name]" />
  </svg>
</template>

<style scoped>
svg {
  flex-shrink: 0;
  vertical-align: middle;
}

.small {
  padding: 1px;
}
</style>
