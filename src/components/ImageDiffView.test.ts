// @vitest-environment happy-dom
import { createApp, h, nextTick, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setLanguagePreference } from "../i18n";
import ImageDiffView from "./ImageDiffView.vue";
import type { ImageDiffDetail } from "../types/ipc";

function makeImageDiff(
  overrides: Partial<ImageDiffDetail> = {},
): ImageDiffDetail {
  return {
    path: "assets/logo.png",
    before: {
      dataUrl: "data:image/png;base64,AAAA",
      format: "PNG",
      width: 100,
      height: 100,
      sizeBytes: 1024,
      isTooLarge: false,
    },
    after: {
      dataUrl: "data:image/png;base64,BBBB",
      format: "PNG",
      width: 100,
      height: 100,
      sizeBytes: 2048,
      isTooLarge: false,
    },
    sizeDeltaBytes: 1024,
    canShowSinceLastReview: false,
    isShowingSinceLastReview: false,
    ...overrides,
  };
}

describe("ImageDiffView", () => {
  beforeEach(() => setLanguagePreference("en"));
  afterEach(() => setLanguagePreference("system"));

  it("renders placeholder, disables overlay, and falls back from onion mode when a side is too large", async () => {
    const imageDiff = ref<ImageDiffDetail>(makeImageDiff());
    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(ImageDiffView, { imageDiff: imageDiff.value });
      },
    });
    app.mount(container);

    try {
      const modeButtons = () =>
        Array.from(
          container.querySelectorAll<HTMLButtonElement>(".segmented button"),
        );

      // Initially overlay is enabled and switchable to onion mode
      expect(modeButtons()[1].disabled).toBe(false);
      modeButtons()[1].click();
      await nextTick();
      expect(modeButtons()[1].getAttribute("aria-pressed")).toBe("true");

      // Updating after side to isTooLarge disables overlay, falls back to side-by-side, shows placeholder
      imageDiff.value = makeImageDiff({
        after: {
          dataUrl: "",
          format: "PNG",
          width: null,
          height: null,
          sizeBytes: 12 * 1024 * 1024,
          isTooLarge: true,
        },
      });
      await nextTick();

      expect(modeButtons()[0].getAttribute("aria-pressed")).toBe("true");
      expect(modeButtons()[1].disabled).toBe(true);
      expect(container.textContent).toContain("Image too large to preview");
      expect(container.querySelectorAll("img")).toHaveLength(1);
    } finally {
      app.unmount();
      container.remove();
    }
  });
});
