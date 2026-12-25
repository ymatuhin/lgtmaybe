import { onMounted, onUnmounted } from "vue";

export interface KeyboardActions {
  nextFile: () => void;
  prevFile: () => void;
  nextHunk: () => void;
  prevHunk: () => void;
  nextUnreviewed: () => void;
  toggleReviewed: () => void;
  copyLocation: () => void;
  toggleViewMode: () => void;
  openQuickSearch: () => void;
  openDiffSearch: () => void;
  openSettings: () => void;
  openShortcutsHelp: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
  newTab?: () => void;
  closeTab?: () => void;
  selectTabIndex?: (index: number) => void;
  nextTab?: () => void;
  prevTab?: () => void;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

export function useKeyboardNavigation(actions: KeyboardActions): void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    const hasMetaOrCtrl = event.metaKey || event.ctrlKey;

    // Cmd+P or Ctrl+P opens quick file/symbol search (EN/RU via event.code)
    if (
      hasMetaOrCtrl &&
      !event.altKey &&
      !event.shiftKey &&
      (event.code === "KeyP" || event.key.toLowerCase() === "p")
    ) {
      event.preventDefault();
      actions.openQuickSearch();
      return;
    }

    // Cmd+F or Ctrl+F opens diff text search (EN/RU via event.code)
    if (
      hasMetaOrCtrl &&
      !event.altKey &&
      !event.shiftKey &&
      !document.querySelector("dialog[open]") &&
      (event.code === "KeyF" || event.key.toLowerCase() === "f")
    ) {
      event.preventDefault();
      actions.openDiffSearch();
      return;
    }

    // Cmd+, or Ctrl+, opens settings (works across EN/RU layouts via event.code)
    if (
      hasMetaOrCtrl &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === "," || event.code === "Comma")
    ) {
      event.preventDefault();
      actions.openSettings();
      return;
    }

    // Cmd/Ctrl + T opens a new tab
    if (
      hasMetaOrCtrl &&
      !event.altKey &&
      !event.shiftKey &&
      !document.querySelector("dialog[open]") &&
      (event.code === "KeyT" || event.key.toLowerCase() === "t")
    ) {
      if (actions.newTab) {
        event.preventDefault();
        actions.newTab();
      }
      return;
    }

    // Cmd/Ctrl + W closes the current tab (or window if last tab)
    if (
      hasMetaOrCtrl &&
      !event.altKey &&
      !event.shiftKey &&
      !document.querySelector("dialog[open]") &&
      (event.code === "KeyW" || event.key.toLowerCase() === "w")
    ) {
      if (actions.closeTab) {
        event.preventDefault();
        actions.closeTab();
      }
      return;
    }

    // Ctrl + Tab / Ctrl + Shift + Tab switches tabs
    if (
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !document.querySelector("dialog[open]") &&
      event.key === "Tab"
    ) {
      if (event.shiftKey ? actions.prevTab : actions.nextTab) {
        event.preventDefault();
        if (event.shiftKey) {
          actions.prevTab?.();
        } else {
          actions.nextTab?.();
        }
      }
      return;
    }

    // Cmd/Ctrl + Shift + [ / ] switches tabs
    if (
      hasMetaOrCtrl &&
      event.shiftKey &&
      !event.altKey &&
      !document.querySelector("dialog[open]")
    ) {
      if (event.code === "BracketLeft") {
        if (actions.prevTab) {
          event.preventDefault();
          actions.prevTab();
        }
        return;
      }
      if (event.code === "BracketRight") {
        if (actions.nextTab) {
          event.preventDefault();
          actions.nextTab();
        }
        return;
      }
    }

    // Cmd/Ctrl + 1..9 activates tab by position (9 = last tab)
    if (
      hasMetaOrCtrl &&
      !event.altKey &&
      !event.shiftKey &&
      !document.querySelector("dialog[open]") &&
      /^Digit[1-9]$/.test(event.code)
    ) {
      if (actions.selectTabIndex) {
        event.preventDefault();
        actions.selectTabIndex(Number(event.code.slice(5)) - 1);
      }
      return;
    }

    // Cmd/Ctrl + '+', '-', '0' adjust UI zoom (works across EN/RU layouts via event.code)
    if (
      hasMetaOrCtrl &&
      !event.altKey &&
      !document.querySelector("dialog[open]")
    ) {
      if (
        event.key === "+" ||
        event.key === "=" ||
        event.code === "Equal" ||
        event.code === "NumpadAdd"
      ) {
        event.preventDefault();
        actions.zoomIn();
        return;
      }
      if (
        event.key === "-" ||
        event.key === "_" ||
        event.code === "Minus" ||
        event.code === "NumpadSubtract"
      ) {
        event.preventDefault();
        actions.zoomOut();
        return;
      }
      if (
        event.key === "0" ||
        event.code === "Digit0" ||
        event.code === "Numpad0"
      ) {
        event.preventDefault();
        actions.resetZoom();
        return;
      }
    }

    if (hasMetaOrCtrl || event.altKey) {
      return;
    }

    // Do not hijack keys while inside a modal dialog, open popover, picker dropdown, or text input
    if (
      document.querySelector("dialog[open]") ||
      document.querySelector(":popover-open") ||
      (event.target instanceof Element && event.target.closest(".picker .menu")) ||
      isEditableElement(event.target)
    ) {
      return;
    }

    if (event.key === "?" || (event.shiftKey && event.code === "Slash")) {
      event.preventDefault();
      actions.openShortcutsHelp();
      return;
    }

    if (event.shiftKey) {
      return;
    }

    if (event.key === "j" || event.key === "ArrowDown" || event.code === "KeyJ") {
      event.preventDefault();
      actions.nextFile();
    } else if (
      event.key === "k" ||
      event.key === "ArrowUp" ||
      event.code === "KeyK"
    ) {
      event.preventDefault();
      actions.prevFile();
    } else if (event.key === "]" || event.code === "BracketRight") {
      event.preventDefault();
      actions.nextHunk();
    } else if (event.key === "[" || event.code === "BracketLeft") {
      event.preventDefault();
      actions.prevHunk();
    } else if (event.key === "n" || event.code === "KeyN") {
      event.preventDefault();
      actions.nextUnreviewed();
    } else if (event.key === "v" || event.code === "KeyV") {
      event.preventDefault();
      actions.toggleReviewed();
    } else if (event.key === "c" || event.code === "KeyC") {
      event.preventDefault();
      actions.copyLocation();
    } else if (event.key === "s" || event.code === "KeyS") {
      event.preventDefault();
      actions.toggleViewMode();
    } else if (event.key === "/" || event.code === "Slash") {
      event.preventDefault();
      actions.openQuickSearch();
    }
  };

  onMounted(() => window.addEventListener("keydown", onKeyDown));
  onUnmounted(() => window.removeEventListener("keydown", onKeyDown));
}
