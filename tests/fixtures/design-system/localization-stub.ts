/**
 * Design-viewer stand-in for the host localization service.
 *
 * The design system's shared controls (SearchField, Tabs, Composer, …) call
 * `useLingui` and `t`…`` through the Lingui macro, which the macro rewrites to
 * import `useLingui`/`i18n` from `#localization` — the real host service. That
 * service pulls in the app's `.po` catalogs, which the design viewer's source
 * boundary forbids. The design configs alias `#localization` here instead: a
 * self-contained module inside the allowed fixture tree that renders the
 * source language, so specimens show real labels without the app graph.
 *
 * The macro renames a destructured `t` to the `_` property and calls it with a
 * `{ id, message, values? }` descriptor, so `_` resolves the readable `message`
 * (substituting placeholders) — the same fallback an en-US lookup uses.
 */

type Descriptor = {
  id?: string;
  message?: string;
  values?: Record<string, unknown>;
};

function translate(
  message: Descriptor | string,
  values?: Record<string, unknown>,
): string {
  if (typeof message === "string") return message;
  const merged = { ...(message.values ?? {}), ...(values ?? {}) };
  let text = message.message ?? message.id ?? "";
  for (const [key, value] of Object.entries(merged)) {
    text = text.split(`{${key}}`).join(String(value));
  }
  return text;
}

/** Minimal `I18n` surface the macro-generated code and specimens touch. */
export const i18n = {
  locale: "en-US",
  _: translate,
  on: (_event: string, _listener: () => void) => () => {},
  messages: {} as Record<string, unknown>,
};

/** Lingui's `useLingui` contract: `{ i18n, _, locale }`, source language. */
export function useLingui() {
  return { i18n, _: translate, locale: i18n.locale };
}
