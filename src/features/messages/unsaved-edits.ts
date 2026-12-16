import { useEffect, useState } from "react";

/** Composers showing edits that exist only in their editor: the save to this
 * device failed, or the saved draft changed elsewhere. An app restart would
 * lose them. Closing the composer discards them, so it drops out. */
const composers = new Set<object>();

export function unsavedEditsHeld() {
  return composers.size > 0;
}

export function useUnsavedEdits(held: boolean) {
  const [token] = useState(() => ({}));
  useEffect(() => {
    if (!held) return;
    composers.add(token);
    return () => {
      composers.delete(token);
    };
  }, [held, token]);
}
