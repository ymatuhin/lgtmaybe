import { watch, type Ref } from "vue";

/**
 * Syncs a native <dialog> element with an `open` prop and provides WebKit/Safari
 * light-dismiss on backdrop clicks (where `closedby="any"` is not yet supported).
 */
export function useModalDialog(
  dialogRef: Ref<HTMLDialogElement | null>,
  isOpen: () => boolean,
  onOpen?: () => void,
) {
  watch(
    isOpen,
    (open) => {
      const el = dialogRef.value;
      if (!el) return;
      if (open) {
        onOpen?.();
        if (!el.open) el.showModal();
      } else if (el.open) {
        el.close();
      }
    },
    { flush: "post" },
  );

  let pointerDownOnBackdrop = false;

  watch(
    dialogRef,
    (el, _prev, onCleanup) => {
      if (!el) return;
      const onMouseDown = (event: MouseEvent) => {
        pointerDownOnBackdrop = event.target === el;
      };
      el.addEventListener("mousedown", onMouseDown);
      onCleanup(() => {
        el.removeEventListener("mousedown", onMouseDown);
      });
    },
    { flush: "post" },
  );

  function onDialogClick(event: MouseEvent, onClose: () => void) {
    const shouldClose =
      event.target === dialogRef.value && pointerDownOnBackdrop;
    pointerDownOnBackdrop = false;
    if (shouldClose) {
      onClose();
    }
  }

  return { onDialogClick };
}
