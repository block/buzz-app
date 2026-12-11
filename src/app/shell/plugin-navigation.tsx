import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { RegisteredPage } from "../../features/pages/service";
import type { PluginManager } from "../../plugins/manager";
import {
  pinPluginsTurnedOn,
  savePluginOverflowOrder,
  savePluginPins,
  savedPluginPins,
  useSavedPluginPins,
} from "./plugin-pins";
import {
  addPinsByLabel,
  orderPages,
  listsInSidebar,
  resolvePluginPins,
} from "./presentation";

/** The Plugins card's saved pins. */
export function usePluginNavigation({
  plugins,
  pages,
}: {
  plugins: PluginManager;
  pages: readonly RegisteredPage[];
}) {
  const { configuration, activation } = useSyncExternalStore(
    plugins.subscribe,
    plugins.snapshot,
  );
  const catalog =
    configuration.status === "ready"
      ? configuration.catalog.plugins
      : undefined;
  const saved = useSavedPluginPins();

  const sidebarPages = useMemo(
    () => orderPages(pages.filter(listsInSidebar)),
    [pages],
  );
  const available = useMemo(
    () => new Set(sidebarPages.map(({ pluginId }) => pluginId)),
    [sidebarPages],
  );
  const pins = useMemo(() => {
    const resolved = resolvePluginPins(
      saved,
      catalog
        ?.filter((plugin) => plugin.source === "bundled" && plugin.enabled)
        .map((plugin) => plugin.manifest.id),
      sidebarPages,
    );
    const first = sidebarPages[0]?.pluginId;
    // Earlier versions allowed an empty card. Keep one available plugin in view.
    return resolved && first && !resolved.some((id) => available.has(id))
      ? [...resolved, first]
      : resolved;
  }, [catalog, saved, sidebarPages, available]);

  // Turning a plugin on pins it, wherever it was turned on. Waits for the
  // pages, so pins shown by default are known before any are saved.
  const ready = pages.length > 0;
  useEffect(() => {
    if (!catalog || !pins || !ready) return;
    pinPluginsTurnedOn(
      catalog
        .filter((plugin) => plugin.enabled)
        .map((plugin) => plugin.manifest.id)
        .sort(),
      pins,
      (pins, ids) => addPinsByLabel(pins, ids, sidebarPages),
      // Only a running plugin with a page here can show as a pin.
      (id) =>
        activation[id]?.status === "active" &&
        sidebarPages.some((page) => page.pluginId === id),
    );
  }, [catalog, activation, pins, ready, sidebarPages]);

  const pin = useCallback(
    (id: string, on: boolean) => {
      const saved = savedPluginPins() ?? pins ?? [];
      const current = saved.some((pin) => available.has(pin))
        ? saved
        : (pins ?? saved);
      if (on === current.includes(id)) return;
      const next = on ? [...current, id] : current.filter((pin) => pin !== id);
      if (!on && !next.some((pin) => available.has(pin))) return;
      savePluginPins(next);
    },
    [available, pins],
  );
  const reorder = useCallback(
    (ids: readonly string[]) => {
      // Reorder the visible pins. Pins of plugins that are off
      // or not installed here keep their places after them.
      const shown = new Set(ids);
      savePluginPins([...ids, ...(pins ?? []).filter((id) => !shown.has(id))]);
    },
    [pins],
  );
  const resizePins = useCallback(
    (order: readonly string[], shown: readonly string[]) => {
      const current = savedPluginPins() ?? pins ?? [];
      const available = new Set(order);
      const visible = shown.length === 0 ? order.slice(0, 1) : shown;
      const next = [...visible, ...current.filter((id) => !available.has(id))];
      if (
        next.length === current.length &&
        next.every((id, i) => id === current[i])
      )
        return;
      if (savePluginPins(next)) {
        // A row that crosses below the grip stays ahead of the existing
        // overflow, so reversing the gesture brings back the same row.
        savePluginOverflowOrder(order.slice(visible.length));
      }
    },
    [pins],
  );
  return { pins, pin, reorder, resizePins };
}
