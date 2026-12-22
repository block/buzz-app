# buzz-agent-host

`buzz-agent-host` runs your Buzz agents on a computer that stays on, with no
Buzz window and no display: a Mac mini, a Linux box or a container. Each
agent connects to its community as itself and answers mentions, follows its
watches and runs its timers while your own computer is off.

It runs agents you add for it from the Buzz app (**Agents → New agent → Add
remote agents**). An agent that already runs on your computer stays there;
it can't be moved to the host.

For a container, see the [Dockerfile](Dockerfile) and the
[example chart](chart/README.md). The rest of this page is for a Mac or a
Linux computer you are signed in to.

## Set it up

You need Node 24 or later, and each agent tool you will use (`claude`,
`codex`, `goose`) installed and signed in for your user. buzz-agent-host
never downloads or updates them.

1. Build the host and put the one file it needs where it will stay:

   ```sh
   pnpm install --frozen-lockfile && pnpm run buzz-agent-host
   mkdir -p ~/.local/lib && cp dist-headless/buzz-agent-host.mjs ~/.local/lib/
   ```

2. Add agents. In the Buzz app, choose **Add remote agents**, name them, and
   run the command it shows on this computer, with your community's relay:

   ```sh
   export BUZZ_RELAY_URL=wss://relay.example.org
   node ~/.local/lib/buzz-agent-host.mjs pair '<link from the Buzz app>'
   ```

   Check that both sides show the same code before you confirm.

3. Keep it running:

   ```sh
   node ~/.local/lib/buzz-agent-host.mjs install
   ```

   This starts `buzz-agent-host run` in the background, now and every time
   you log in, and restarts it if it stops. Run `install` again after you
   pair more agents, change `host.env` or replace the file; it restarts the
   host. `uninstall` stops it and keeps your agents.

`status` lists the agents and whether each one's tool is ready.

## What install sets up

| | Linux | macOS |
| --- | --- | --- |
| Service | systemd user unit `~/.config/systemd/user/buzz-agent-host.service` | launchd agent `~/Library/LaunchAgents/xyz.block.buzz.agent-host.plist` |
| Output | `journalctl --user -u buzz-agent-host` | `logs/host.log` in the data folder |
| Agents, keys, settings | `~/.local/share/buzz-agent-host` | `~/Library/Application Support/buzz-agent-host` |

Neither needs root. `BUZZ_AGENT_HOST_DATA` names another data folder; set it
for every command, `install` included.

The service starts when you log in. To have it start when the computer
does:

- **Linux:** run `loginctl enable-linger` once. Your services then start at
  boot and keep running after you log out.
- **macOS:** turn on automatic login for your user (**System Settings →
  Users & Groups**). A launchd agent runs only while its user is logged in.

The service finds the agent tools on the `PATH` of the shell that ran
`install`, so run it from a shell where `claude`, `codex` or `goose` works.

## Settings and credentials

`install` saves `BUZZ_RELAY_URL` in `host.env` in the data folder. Every
command reads that file, and a variable set in the environment overrides
it. Add the credentials your tools need there, one `NAME=value` per line,
for example `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`. Only you can read the
file. Every tool gets all of these variables except `BUZZ_*` and `NOSTR_*`
ones.

A tool you signed in to yourself needs nothing here: Claude Code uses the
sign-in in `~/.claude`, Codex the one in `~/.codex` and goose its own
config.
