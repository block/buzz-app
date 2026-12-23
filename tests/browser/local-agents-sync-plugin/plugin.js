// Compares ~/AGENTS.md with the account's remote global instructions and, on
// request, proposes the file's text. Buzz opens Builderlab Settings with it
// as a draft; nothing is saved until the user chooses Save there.
export const inject = ["react", "settingsCards", "host", "builderlab", "ui"];

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;
  const { Button, Badge, SettingsGroup } = ctx.ui;
  const hex = (bytes) =>
    [...new Uint8Array(bytes)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  const sha256 = async (text) =>
    hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  const lines = (text) => text.split("\n").filter(Boolean);
  const changes = (local, remote) => {
    const a = new Set(lines(local));
    const b = new Set(lines(remote));
    return (
      [...a].filter((line) => !b.has(line)).length +
      [...b].filter((line) => !a.has(line)).length
    );
  };

  function Card({ active }) {
    const [state, setState] = React.useState({ status: "loading" });
    const refresh = React.useCallback(async () => {
      try {
        const local = new TextDecoder().decode(
          await ctx.host.readFile("~/AGENTS.md"),
        );
        const remote = (
          await ctx.builderlab.globalInstructions(new AbortController().signal)
        ).globalInstructions;
        const [localHash, remoteHash] = await Promise.all([
          sha256(local),
          sha256(remote),
        ]);
        setState({
          status: localHash === remoteHash ? "in-sync" : "drifted",
          local,
          localHash,
          remoteHash,
          count: changes(local, remote),
        });
      } catch (error) {
        setState({ status: "error", message: String(error?.message ?? error) });
      }
    }, []);
    React.useEffect(() => {
      if (active()) void refresh();
    }, [active, refresh]);
    const short = (hash) => hash.slice(0, 12);

    const body = h(
      "div",
      { style: { display: "flex", flexDirection: "column", gap: "12px" } },
      h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: "8px" } },
        h("strong", { style: { fontSize: "15px" } }, "AGENTS.md sync"),
        Badge &&
          state.status === "drifted" &&
          h(Badge, { tone: "warning" }, "Drifted"),
        Badge &&
          state.status === "in-sync" &&
          h(Badge, { tone: "success" }, "In sync"),
      ),
      state.status === "loading" &&
        h("p", { role: "status", style: { margin: 0 } }, "Checking…"),
      state.status === "error" &&
        h("p", { role: "alert", style: { margin: 0 } }, state.message),
      state.status === "in-sync" &&
        h(
          "p",
          { role: "status", style: { margin: 0 } },
          "In sync: local AGENTS.md matches Remote Agents.",
        ),
      state.status === "drifted" &&
        h(
          "p",
          { role: "status", style: { margin: 0 } },
          `Drifted: local AGENTS.md out of sync with Remote Agents — ${state.count} change${state.count === 1 ? "" : "s"} detected`,
        ),
      state.status !== "loading" &&
        state.status !== "error" &&
        h(
          "p",
          {
            style: {
              margin: 0,
              opacity: 0.72,
              fontSize: "13px",
              fontFamily: "ui-monospace, monospace",
            },
          },
          `Local ${short(state.localHash)} · Remote ${short(state.remoteHash)}`,
        ),
      state.status === "drifted" &&
        h(
          "div",
          null,
          h(
            Button,
            {
              variant: "prominent",
              onClick: () =>
                void ctx.builderlab.proposeGlobalInstructions(state.local),
            },
            "Review & Sync to Remote Agents",
          ),
        ),
    );

    return h(
      "section",
      { "aria-label": "AGENTS.md sync" },
      SettingsGroup ? h(SettingsGroup, { layout: "form" }, body) : body,
    );
  }
  ctx.settingsCards.register({
    id: "sync",
    title: "AGENTS.md sync",
    group: "Plugins",
    component: Card,
  });
}
