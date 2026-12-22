import { computed, onUnmounted, ref } from "vue";

export interface ResizablePaneOptions {
  getWidth: () => number;
  minWidth: number;
  maxWidth: number;
  edge: "left" | "right";
  onCommit: (width: number) => void;
}

/**
 * Pointer-capture horizontal resize handler for left or right sidebars.
 * - `edge: "right"`: handle sits on the right border (left sidebar).
 * - `edge: "left"`: handle sits on the left border (right sidebar).
 */
export function useResizablePane(options: ResizablePaneOptions) {
  const dragWidth = ref<number | null>(null);

  let startX = 0;
  let startWidth = 0;

  function clamp(value: number): number {
    return Math.min(
      options.maxWidth,
      Math.max(options.minWidth, Math.round(value)),
    );
  }

  const isDragging = computed(() => dragWidth.value !== null);
  const width = computed(() => dragWidth.value ?? clamp(options.getWidth()));

  function finishDrag(commit: boolean) {
    const finalWidth = dragWidth.value;
    if (finalWidth === null) return;
    dragWidth.value = null;
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    if (commit && finalWidth !== startWidth) {
      options.onCommit(finalWidth);
    }
  }

  function releaseCapture(event: PointerEvent) {
    const target = event.currentTarget as HTMLElement | null;
    if (target?.hasPointerCapture?.(event.pointerId)) {
      target.releasePointerCapture(event.pointerId);
    }
  }

  function onPointerDown(event: PointerEvent) {
    if (event.button !== 0) return;
    const target = event.currentTarget as HTMLElement | null;
    target?.setPointerCapture?.(event.pointerId);
    startX = event.clientX;
    startWidth = width.value;
    dragWidth.value = startWidth;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
  }

  function onPointerMove(event: PointerEvent) {
    if (dragWidth.value === null) return;
    const delta =
      options.edge === "right"
        ? event.clientX - startX
        : startX - event.clientX;
    dragWidth.value = clamp(startWidth + delta);
  }

  function onPointerUp(event: PointerEvent) {
    releaseCapture(event);
    finishDrag(true);
  }

  function onPointerCancel(event: PointerEvent) {
    releaseCapture(event);
    finishDrag(false);
  }

  onUnmounted(() => finishDrag(false));

  return {
    width,
    isDragging,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onLostPointerCapture: () => finishDrag(true),
  };
}
