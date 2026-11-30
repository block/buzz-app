// Self-contained external plugin: runtime services come only from the host.
export const inject = ["react", "host"];
export function apply(ctx) {
  const React = ctx.react;
  // Read through reflect so older hosts without row menu items still load it.
  const rows = ctx.reflect.get("sidebarRows");
  if (!rows) {
    console.warn(
      "Copy channel name: this Buzz version has no channel menu items for plugins",
    );
    return;
  }

  // Tabler's "copy" outline icon. 0.875rem matches the host's size={14} menu
  // icons, which scale with the user's text size.
  const icon = React.createElement(
    "svg",
    {
      width: "0.875rem",
      height: "0.875rem",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 2,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
    },
    React.createElement("path", {
      d: "M7 9.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667z",
    }),
    React.createElement("path", {
      d: "M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1",
    }),
  );

  // On macOS the host writes the clipboard natively; WebKit often rejects
  // navigator.clipboard writes from a menu click.
  const copy = (text) =>
    ctx.host.writeClipboardText
      ? ctx.host.writeClipboardText(text)
      : navigator.clipboard.writeText(text);

  rows.register({
    version: 1,
    id: "copy-channel-name",
    // Team channels only: DM and Solo rows are named after people and agents.
    menuItems: (row) =>
      row.kind !== "team"
        ? []
        : [
            {
              id: "copy-name",
              label: "Copy channel name",
              icon,
              onSelect: () => copy(row.label),
            },
          ],
  });
}
