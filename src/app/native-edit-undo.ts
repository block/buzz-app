import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect } from "react";

const selector = "[data-buzz-undo-available]";

export function useNativeEditUndo() {
  useEffect(() => {
    if (!isTauri() || !/Mac/.test(navigator.platform)) return;
    let current: boolean | null = null;
    let frame = 0;
    const sync = () => {
      frame = 0;
      const target = document.hasFocus() ? document.activeElement : null;
      const owned =
        target instanceof HTMLElement &&
        !target.isContentEditable &&
        !target.closest("input, textarea, select")
          ? target.closest(selector)?.getAttribute("data-buzz-undo-available")
          : undefined;
      const available = owned == null ? null : owned === "true";
      if (available === current) return;
      current = available;
      void invoke("set_view_undo", { available }).catch(console.error);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(sync);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributeFilter: ["data-buzz-undo-available"],
    });
    window.addEventListener("focus", schedule);
    window.addEventListener("blur", schedule);
    document.addEventListener("focusin", schedule);
    document.addEventListener("focusout", schedule);
    sync();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("focus", schedule);
      window.removeEventListener("blur", schedule);
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("focusout", schedule);
      if (current !== null) {
        void invoke("set_view_undo", { available: null }).catch(console.error);
      }
    };
  }, []);
}
