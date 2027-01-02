import { useEffect, useState, type RefObject } from "react";

/** Whether the element can be seen: not hidden or tucked away, so a tour
 * nobody would see never takes the day's turn. */
export function useOnScreen(
  ref: RefObject<HTMLElement | null>,
  ready: boolean,
) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!ready || !element) return;
    const check = () => setShown(!element.closest("[hidden], [inert]"));
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["hidden", "inert"],
      subtree: true,
    });
    return () => observer.disconnect();
  }, [ref, ready]);
  return shown;
}
