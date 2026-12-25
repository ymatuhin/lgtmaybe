// @vitest-environment happy-dom
import { createApp, defineComponent } from "vue";
import { describe, expect, it, vi } from "vitest";

import {
  useKeyboardNavigation,
  type KeyboardActions,
} from "./useKeyboardNavigation";

function createActions(): KeyboardActions {
  return {
    nextFile: vi.fn(),
    prevFile: vi.fn(),
    nextHunk: vi.fn(),
    prevHunk: vi.fn(),
    nextUnreviewed: vi.fn(),
    toggleReviewed: vi.fn(),
    copyLocation: vi.fn(),
    toggleViewMode: vi.fn(),
    openQuickSearch: vi.fn(),
    openDiffSearch: vi.fn(),
    openSettings: vi.fn(),
    openShortcutsHelp: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    resetZoom: vi.fn(),
  };
}

describe("useKeyboardNavigation", () => {
  it("opens settings on Cmd+, and Ctrl+, across EN/RU layouts and ignores Cmd+Shift+,", () => {
    const actions = createActions();
    const Host = defineComponent({
      setup() {
        useKeyboardNavigation(actions);
        return () => null;
      },
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp(Host);
    app.mount(container);

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: ",",
        code: "Comma",
        metaKey: true,
        cancelable: true,
      }),
    );
    expect(actions.openSettings).toHaveBeenCalledTimes(1);

    // Russian macOS layout produces "б" on the physical Comma key
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "б",
        code: "Comma",
        metaKey: true,
        cancelable: true,
      }),
    );
    expect(actions.openSettings).toHaveBeenCalledTimes(2);

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: ",",
        code: "Comma",
        ctrlKey: true,
        cancelable: true,
      }),
    );
    expect(actions.openSettings).toHaveBeenCalledTimes(3);

    // Cmd+Shift+, (Cmd+<) must not trigger settings
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "<",
        code: "Comma",
        metaKey: true,
        shiftKey: true,
        cancelable: true,
      }),
    );
    expect(actions.openSettings).toHaveBeenCalledTimes(3);

    app.unmount();
    container.remove();
  });

  it("supports Russian keyboard layout via event.code for review shortcuts and Cmd+F", () => {
    const actions = createActions();
    const Host = defineComponent({
      setup() {
        useKeyboardNavigation(actions);
        return () => null;
      },
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp(Host);
    app.mount(container);

    // Russian 'м' on physical KeyV
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "м",
        code: "KeyV",
        cancelable: true,
      }),
    );
    expect(actions.toggleReviewed).toHaveBeenCalledTimes(1);

    // Russian 'о' on physical KeyJ
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "о",
        code: "KeyJ",
        cancelable: true,
      }),
    );
    expect(actions.nextFile).toHaveBeenCalledTimes(1);

    // Russian 'а' with Cmd on physical KeyF
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "а",
        code: "KeyF",
        metaKey: true,
        cancelable: true,
      }),
    );
    expect(actions.openDiffSearch).toHaveBeenCalledTimes(1);

    // Russian 'з' with Cmd on physical KeyP
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "з",
        code: "KeyP",
        metaKey: true,
        cancelable: true,
      }),
    );
    expect(actions.openQuickSearch).toHaveBeenCalledTimes(1);

    app.unmount();
    container.remove();
  });

  it("ignores keydown events already handled with preventDefault", () => {
    const actions = createActions();
    const Host = defineComponent({
      setup() {
        useKeyboardNavigation(actions);
        return () => null;
      },
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp(Host);
    app.mount(container);

    const downEvent = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      cancelable: true,
    });
    downEvent.preventDefault();
    window.dispatchEvent(downEvent);

    const upEvent = new KeyboardEvent("keydown", {
      key: "ArrowUp",
      cancelable: true,
    });
    upEvent.preventDefault();
    window.dispatchEvent(upEvent);

    expect(actions.nextFile).not.toHaveBeenCalled();
    expect(actions.prevFile).not.toHaveBeenCalled();

    app.unmount();
    container.remove();
  });
});
