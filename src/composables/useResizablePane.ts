import { onUnmounted, ref } from "vue";

export interface ResizablePaneOptions {
  initialWidth: number;
  minWidth: number;
  maxWidth: number;
  edge: "left" | "right";
}

/**
 * Pointer-capture horizontal resize handler for left or right sidebars.
 * - `edge: "right"`: handle sits on the right border (left sidebar).
 * - `edge: "left"`: handle sits on the left border (right sidebar).
 */
export function useResizablePane(options: ResizablePaneOptions) {
  const width = ref(options.initialWidth);
  const isDragging = ref(false);

  let startX = 0;
  let startWidth = 0;

  function resetDrag() {
    if (!isDragging.value) return;
    isDragging.value = false;
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
  }

  function onPointerDown(event: PointerEvent) {
    if (event.button !== 0) return;
    const target = event.currentTarget as HTMLElement | null;
    target?.setPointerCapture(event.pointerId);
    isDragging.value = true;
    startX = event.clientX;
    startWidth = width.value;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
  }

  function onPointerMove(event: PointerEvent) {
    if (!isDragging.value) return;
    const delta =
      options.edge === "right"
        ? event.clientX - startX
        : startX - event.clientX;
    width.value = Math.min(
      options.maxWidth,
      Math.max(options.minWidth, startWidth + delta),
    );
  }

  function onPointerUp(event: PointerEvent) {
    const target = event.currentTarget as HTMLElement | null;
    if (target?.hasPointerCapture(event.pointerId)) {
      target.releasePointerCapture(event.pointerId);
    }
    resetDrag();
  }

  onUnmounted(resetDrag);

  return {
    width,
    isDragging,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onLostPointerCapture: resetDrag,
  };
}
