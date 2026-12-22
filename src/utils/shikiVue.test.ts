import { describe, expect, it } from "vitest";
import { createHighlighter } from "shiki";

import {
  loadPatchedVueGrammars,
  VUE_PRELOADED_EMBEDDED_LANGS,
} from "./shikiVue";

const SAMPLE_VUE_SFC = `<script setup lang="ts">
const emit = defineEmits<{
  "author-click": [event: MouseEvent];
}>();
</script>

<template>
  <AvatarAuthorTopic
    :class="$style.subtitle"
    @click="$emit('topic-click', $event)"
  >
    {{ subtitle }}
  </AvatarAuthorTopic>
</template>

<style module lang="scss">
.subtitle {
  color: v-bind(accentColor);
  &:hover {
    color: $primary;
  }
}
</style>`;

describe("shikiVue", () => {
  it("highlights TS script, template directives/interpolations, and SCSS style blocks", async () => {
    const hl = await createHighlighter({
      themes: ["one-dark-pro"],
      langs: ["typescript", "javascript", "css", "html", ...VUE_PRELOADED_EMBEDDED_LANGS],
    });
    const vueGrammars = await loadPatchedVueGrammars();
    await hl.loadLanguage(...vueGrammars);

    const { tokens } = hl.codeToTokens(SAMPLE_VUE_SFC, {
      lang: "vue",
      theme: "one-dark-pro",
    });

    // <script setup lang="ts">
    expect(tokens[1].some((t) => t.content === "defineEmits" && t.color === "#61AFEF")).toBe(true);
    expect(tokens[2].some((t) => t.content === "MouseEvent" && t.color === "#E5C07B")).toBe(true);

    // <template> directives & expressions
    expect(tokens[8].some((t) => t.content === "$style" && t.color === "#E5C07B")).toBe(true);
    expect(tokens[9].some((t) => t.content === "$emit" && t.color === "#61AFEF")).toBe(true);
    expect(tokens[9].some((t) => t.content === "'topic-click'" && t.color === "#98C379")).toBe(true);

    // <template> mustache interpolation
    expect(tokens[11].some((t) => t.content === "subtitle" && t.color === "#E06C75")).toBe(true);

    // <style module lang="scss"> + v-bind
    expect(tokens[17].some((t) => t.content === "v-bind" && t.color === "#61AFEF")).toBe(true);
    expect(tokens[17].some((t) => t.content === "accentColor" && t.color === "#E06C75")).toBe(true);
    expect(tokens[19].some((t) => t.content === "$primary" && t.color === "#E06C75")).toBe(true);

    // Loading markdown/yaml afterward must not strip Vue template injections
    await hl.loadLanguage("markdown");
    await hl.loadLanguage("yaml");
    const afterLazyLoad = hl.codeToTokens(SAMPLE_VUE_SFC, {
      lang: "vue",
      theme: "one-dark-pro",
    });
    expect(
      afterLazyLoad.tokens[8].some((t) => t.content === "$style" && t.color === "#E5C07B"),
    ).toBe(true);
    expect(
      afterLazyLoad.tokens[11].some((t) => t.content === "subtitle" && t.color === "#E06C75"),
    ).toBe(true);

    hl.dispose();
  });
});
