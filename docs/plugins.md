# Plugins

## What they're for

Plugins let people and agents build new product experiences in Buzz with code,
without changing the app. A designer can build an experimental Channels page on
real data, a team can add a rich integration to conversations, and someone with
the installed app can extend it on the fly, with no upstream contribution and no
dev server.

A plugin can be substantial: several pages, panels, settings and agent tools. It
builds with ordinary React components, the session's shared data (channels,
messages, profiles, agents) and a small set of extension points. The app keeps
navigation, Settings, installation and error boundaries, so a plugin whose page
fails to render doesn't take the rest of the app with it.

Bundled plugins and installed ones use the same contracts. Much of the app
(Channels, Agents, Inbox, GitHub, the agent harnesses) is built as bundled
plugins, and those are the best examples.

## Cordis in brief

Plugins run on Cordis (`@deepseek-ai/cordis`), a small library for services and
lifetimes. Each plugin gets a Cordis context, `ctx`:

- **Services.** The app provides everything through named services: `pages`,
  `react`, `shortcuts`, `commands`, `uiContext`, `notifications`, and so on. A plugin lists the ones it
  needs in `inject`, and its `apply(ctx)` runs only once all of them are
  available.
- **Lifetimes.** Everything a plugin registers through `ctx` belongs to it. When
  the plugin is disabled or replaced, or a service it needs goes away, Cordis
  cleans all of it up. Wrap anything else you start (timers, listeners,
  processes) in `ctx.effect(() => cleanup)`, and it's cleaned up the same way.

So a plugin never has to track its own teardown, and an update can swap it out
while the app runs.

## Stability

**Treat every specific as unstable.** The API is a preview tied to the host
version, nothing is promised across versions, and the author types are versioned
`0.0.0-preview.2`. The code is the reference: the author types in
[`src/plugins/author.ts`](../src/plugins/author.ts) and the bundled plugins in
`src/bundled/`.

A plugin that needs a newer host can say so: a manifest's `minBuzzVersion` stops
an older Buzz from installing it, updating to it or running it (see the
[authoring guide](plugin-authoring-guide.md#contract-rules)).

Some parts change less often than others:

- **Steadier:** the envelope (manifest, `inject`/`apply`, `ctx.effect`), owning a
  whole page or panel, host access grants, agent tools (`addTool`), shortcuts,
  notifications, settings cards, the host's UI controls, and opening plugin pages,
  Home and Settings.
- **In between:** decisions, and renderers for links and code blocks.
- **Expect breakage:** the relay session read model, conversation contributions,
  sidebar sections and rows, the conversation in view (`conversationFocus`),
  the Solo region and backdrops, agent hooks and the
  harness kit, artifact storage, the plugin installer, federated identity, the
  browser view, and where pages and panels are placed.

## Trust

**Installing a plugin means trusting its author completely.** Plugins aren't
sandboxed. They run as ordinary JavaScript inside the app, with the same reach as
the app's own code. A plugin can read anything the app can, act as you on the
relay, and reach your machine through the app. The manifest's access list
(commands, processes, network origins, files) says what a plugin means to use so
the host can wire it up. It isn't a boundary, and a plugin that wants to get
around it can. Install only plugins from authors you'd trust with your account
and your computer.

By default, unsigned plugins can run and supplied signatures are always verified.
Set `BUZZ_REQUIRE_PLUGIN_SIGNATURES=1` to require signatures, or use a
[plugin trust file](plugin-trust.md) to allow only signed plugins from specific
publishers. Manage the file with `buzzodz plugin trust`.

Being in the same process also means a React error boundary can't contain an
infinite loop or undo a side effect. If a plugin freezes startup, launch with
`BUZZODZ_SAFE_MODE=1` to pause installed plugins for that launch.

## Updates without review

Buzz offers each update of a plugin installed from a folder or Git for review. To let
Buzz apply some updates on its own, launch it with `BUZZ_AUTOMATIC_PLUGIN_UPDATES` set to
plugin ids separated by commas, with no spaces:
`BUZZ_AUTOMATIC_PLUGIN_UPDATES=example.notes,example.tasks`. An unset, empty or malformed
value turns this off. Release builds honor it.

A listed plugin updates with no review only when all of these hold:

- It was installed from a named Git branch, not a folder, a URL, a bundle, a tag or the
  repository's default branch, and no tag on the remote has the branch's name. It is on,
  and it checks for updates.
- Its install saved no commit. Installing or updating at a commit, including an agent's
  plugin request that names one, saves it, and Buzz never moves a saved commit. That
  plugin's updates wait for review, and the log says so, until you reinstall it from its
  branch without a commit.
- The new version is the branch's tip, read from the same repository and path, with no
  HTTPS redirects followed.
- The new version declares the same host access and has the same publisher, so an
  unsigned plugin stays unsigned. Signed [managed policies](managed-plugins.md#version-2-automatic-installs-and-updates)
  use the same rule for their automatic updates.
- It isn't the version you last rolled back from. After **Roll back**, Buzz waits for a
  different version on the branch. A Roll back in a Buzz that doesn't honor the variable,
  such as another build sharing the same data folder, isn't remembered, so the next read
  can move the plugin to the tip again.
- No managed policy entry names the plugin, and Buzz has read the policy if there is one.
  Buzz checks the policy again just before it saves the update. Another app or profile
  that stores a new policy at that moment isn't waited for.

Every install check still runs: the [plugin trust file](plugin-trust.md),
`BUZZ_REQUIRE_PLUGIN_SIGNATURES` and `minBuzzVersion`. Safe mode applies nothing. Any
other update, or one that fails, stays an update to review. Buzz reads each listed
plugin's branch at startup and then hourly, logs each update with the plugin id, commit
and revisions, and keeps the previous version for **Roll back**. Repositories that need a
community sign-in aren't read.

Anyone who can write to the branch now ships to you with no click, also by rewriting
(force-pushing) its history. So can whoever controls the repository's address and its
references: Buzz doesn't save whether your install came from a branch or a tag, or the
address a redirect led to, so a tag replaced by a branch with the same name, or an address
that now serves another repository directly, also moves the plugin. List only plugins
whose repository you trust as much as the plugin. On macOS, an app opened from Finder or the Dock doesn't see your shell's
environment; `launchctl setenv` sets a variable for apps opened after it, until you log
out.

## Writing one

Start with the [plugin authoring guide](plugin-authoring-guide.md). Agents also
get it as a tool inside Buzz. For a quick start without the app, see
[`examples/plugins`](../examples/plugins/README.md).

To add to the plugin API itself, or to decide whether a feature belongs in the
app or in a plugin, read [designing plugin APIs](plugin-api-design.md).
