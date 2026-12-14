# Contributing to Buzz

This repository holds the Buzz desktop app and the web build that shares its
code. Questions are welcome in the [Buzz community](README.md#3-join-a-community),
and bugs go in [GitHub issues](https://github.com/block/buzz-app/issues).

## Set up

Every tool is pinned with [Hermit](https://cashapp.github.io/hermit/), so you
don't need to install anything globally. The desktop app also needs the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
source bin/activate-hermit
rustup toolchain install
just hooks
```

## Run it

- `just web` runs the app in your browser.
- `just desktop` runs the native app with its own development identity.
- `just desktop me` runs it as the account in your installed Buzz.

On macOS, `just desktop me` reads the Keychain through a small helper,
`crates/dev-credential-helper`. Keychain treats every rebuild of a debug build as
a new program and would ask again each time, so the helper is installed once
outside the repository and your approvals stay with it, across rebuilds and
worktrees. The first launch asks once for `codesign` and once for each saved
item; choose **Always Allow** each time. Plain `just desktop` never uses the
helper. Don't use `me` on a shared macOS account: any program running as you
can get through the helper's check.

`me` also starts with your installed Buzz's sign-ins. It only reads them and
saves its own changes separately, in a store plain `just desktop` never opens,
so signing out in `me` leaves Buzz signed in. Once `me` saves anything for a
server (a sign-in, a sign-out, an agent change), it keeps its own copy for that
server, even an expired or signed-out one, and stops reading Buzz's there;
**Sign out of Buzz** in `me` makes the next launch read Buzz's sign-ins again.
A device-bound sign-in is not shared, since its key stays with your installed
Buzz; sign in to that server in `me` itself.
If your installed build was made with other build inputs, such as extra sign-in
servers, put them in `~/.buzz-foundation/desktop-me.env` so `me` finds the same
sign-ins. It is read like `.env.local`, beats it and loses to the shell; a file
that adds sign-in servers must also set `BUZZ_BUILDERLAB_URL=`. It stays outside
the repository so worktrees and agents never get it.

To use your real account in `just web`, sign in to Buzz on this computer, then
put that account's **public** key in `.env.local` at the repository root. Never
put a private key there.

```dotenv
BUZZ_DEV_VIEWER=npub1...
BUZZ_RELAY_URL=wss://your-community-relay   # optional default community
```

The desktop app reads the same pin, so with it set, plain `just desktop` also
runs as that account and some features, such as pairing, are unavailable. Run
`BUZZ_DEV_VIEWER= just desktop` for a separate development identity.

Each worktree gets its own port, so you can run several copies at once. Ports
don't separate identities: every debug build signs with the same development
key, in the same communities.
`just --list` shows the other commands.

## Find your way around

| Path | What's there |
| --- | --- |
| `src/` | The app: UI and feature logic shared by desktop and web |
| `src/features/` | One folder per feature area |
| `src-tauri/` | The native desktop host, in Rust |
| `browser-host/` | The local server that the web build uses in development |
| `crates/` | Shared Rust code, including the plugin manager |
| `tests/browser/` | Whole-app Playwright journeys |
| `docs/` | Design notes and reference |

## Before you start

Check current `main` and search open issues and pull requests for related work.
Link what you find in your PR. Before starting a significant visual or
behavioral change to the core app, describe the problem and proposed change in
the [Buzz community](README.md#3-join-a-community) or a
[GitHub issue](https://github.com/block/buzz-app/issues) for maintainer feedback.

If related work lands while your PR is open, check whether your change is
still needed. Resolve merge conflicts against current `main` and rerun the
checks that cover the affected behavior. Maintainers may close a PR that
overlaps with work underway and link the remaining work.

## Make a change

- Keep each PR to one change, and open it as a draft.
- Sign off every commit with `git commit --signoff`. The DCO check fails
  without it.
- If a new feature fits the [plugin API](docs/plugin-authoring-guide.md),
  build it as a plugin in [buzz-plugins](https://github.com/block/buzz-plugins)
  first. Adding a plugin to this repository needs a core maintainer's agreement.
- If the plugin API is missing a capability, propose the smallest reusable
  host change in its own PR and name another plugin that could use it. Discuss
  changes to shared contracts with a core maintainer early. In the PR, link to
  a public decision when one exists. If the discussion was private, describe
  the proposed API and explain why it is needed in your own words. See
  [Designing plugin APIs](docs/plugin-api-design.md).
- This repository is public, and every feature must work for any community.
  Don't commit anything specific to one company, such as internal hosts, links
  or org names. Put that in a private plugin. For citations, see the
  [exception for ID-only Buzz links](AGENTS.md#open-source-boundary).
- If your change affects how people use the app, update the
  [help guide](docs/buzz-help.md). Agents read it to answer questions.

## Test it

Write tests for behavior a user or another system would notice breaking. Don't
write tests for implementation details or for how the UI looks.

- **Unit and component tests** sit next to the code they test:
  `pnpm exec vitest run <path>`.
- **Browser journeys** are in `tests/browser/`. Install the browsers once with
  `pnpm test:browser:install`, then run one file with `pnpm test:browser <file>`.
- **The git hooks** format and lint your staged files on commit. On push, they
  type-check and run the unit tests related to what you changed.
- **CI** runs everything on every PR, so you don't need to run the full suite
  yourself.

## PR approvals for external contributors

If GitHub Actions says a workflow from your fork is awaiting approval, ask a
maintainer on the PR to approve the run.
See the [GitHub Actions guide](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/approve-runs-from-forks).

If `github-security/external-pr-head-approved` is pending or failed, ask an
organization member with write access to the repository to approve your latest
commit. This check can block merging even when CI passes. Each new commit
needs fresh approval. See
[Block's contributor guide](https://github.com/block/.github/blob/main/CONTRIBUTING.md#approval-of-the-latest-commit).

## Get it reviewed

Try the change in the app before asking for review. For a bug fix, include
the steps to reproduce it, the expected behavior, and the platform or browser
you tested. For a visual change, add before-and-after screenshots to the PR
description, or a short video for a larger change. Show the affected states,
including narrow windows or both themes when relevant. The
[browser testing guide](docs/browser-testing.md) shows how to record a fixture.

Follow the [design guide](src/shared/design-system/DESIGN.md) for UI changes.
Run `just design` to preview shared components and tokens in both themes.
When CI is green and you're happy with the change, mark the PR ready for review.

## More detail

- [AGENTS.md](AGENTS.md)
- [Browser testing](docs/browser-testing.md)
- [Plugins](docs/plugins.md)
- [Desktop releases](docs/releases.md)
