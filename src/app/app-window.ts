/**
 * Extra windows run the whole app on their own page, beside the main window.
 * What happens once per app stays in the main window: local agents, OS deep
 * links, message notifications, the Dock badge and update checks. The host
 * names an extra window before the app starts (src-tauri/src/app_windows.rs).
 */
declare global {
  interface Window {
    __BUZZ_WINDOW__?: Readonly<{ label: string }>;
  }
}

export function extraWindow(): boolean {
  return typeof window !== "undefined" && !!window.__BUZZ_WINDOW__;
}
