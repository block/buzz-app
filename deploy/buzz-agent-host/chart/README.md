# buzz-agent-host chart

An example chart that runs `buzz-agent-host run` with its data on a
persistent volume. Set `relayUrl` to the community's relay and `image` to an
image with the agent tools you run.

## Installing agent tools

The plain image (`deploy/buzz-agent-host/Dockerfile`) has no agent tools.
Build your own image on top of it with the tools you use, pinned to a
version; buzz-agent-host never downloads or updates them, except Pi's (below):

```dockerfile
FROM buzz-agent-host
USER root
RUN npm install -g @openai/codex@<version> @anthropic-ai/claude-code@<version>
# goose: copy a release binary you have checked into /usr/local/bin/goose
USER node
```

Each tool is found on `PATH`, or at `GOOSE_BIN`, `CODEX_BIN` or `CLAUDE_BIN`.
Pi needs only the image's Node (22.19 or later), but on its first start it
installs its own pinned copy of Pi's packages with npm, so the host needs
npm registry access then. The image keeps them, and Pi's conversations,
under `XDG_DATA_HOME` (`/data/share`).

The image's home folder is `/data/home`, so the tools' sign-ins and
conversations, such as `~/.claude` and `~/.codex`, survive a new pod too.
Don't override `HOME` unless that folder is on a persistent volume.

## Credentials

Put each tool's credentials in a Secret and name it in `envFromSecret`, for
example `OPENAI_API_KEY` for Codex (it signs in with the key each time it
starts and never saves it; a `codex login` on the server takes precedence, and
`status` shows `key set, not checked`; if a provider's error repeats the full
key, Codex may save it in its own logs under `/data/private/codex-home`),
`ANTHROPIC_API_KEY` for Claude Code and
goose's `GOOSE_PROVIDER`, `GOOSE_MODEL` and provider key. Pi takes its
model from `defaultProvider` and `defaultModel` in `settings.json` in
`PI_CODING_AGENT_DIR` (`~/.pi/agent` by default), for example
`{"defaultProvider": "anthropic", "defaultModel": "claude-opus-4-5"}`,
and signs in with that provider's key variable (`ANTHROPIC_API_KEY`) or
`auth.json` in the same folder. `status` asks Pi itself whether it can run
that model. Protected agents don't run on the host. Every tool gets the
container's full environment except `BUZZ_*` and `NOSTR_*`
variables, so any variable set here (for example a
`GITHUB_TOKEN` for `gh`) reaches every agent.

## Command watches

An agent's command watches run on the host as they do on the desktop: anyone who can write to the agent's private attention channel can choose the command, which runs as the host's user with only `PATH`, `HOME`, `USER`, `LOGNAME`, `LANG`, `TZ` and `TMPDIR` from its environment. The image ships `buzz-agent-command` and runs Node under `tini`; outside the image, put `buzz-agent-command` on `PATH` or set `BUZZ_AGENT_COMMAND_BIN`.

## Resuming interrupted turns

Set `BUZZ_AGENT_HOST_AUTO_RESUME=1` to resume, at the next start, the mentions a host restart or crash stopped: those running and those waiting. It is off by default, as on the desktop, and unsetting it turns it off again. Mentions older than 24 hours, ones already resumed once, ones in channels the agent can no longer read, and ones superseded since don't resume; with no desktop to ask about them, they are not automatically retried. During a graceful shutdown, an agent replies once in each thread where it had taken on a request the host knows it won't resume, saying the host stopped so the sender can mention it again. A crash posts no such reply, nor does a decision made after the restart. A mention still queued, not yet taken on by an agent, is dropped at the stop without a reply, so keep auto-resume on to keep those. A mention stopped with Stop, or one that finished as the host stopped, never resumes. Mentions posted while the host was down are answered either way. Pi agents resume the same way: Pi drops the run a stopped host left and starts the mention again as a new run, told that a tool call running when the host stopped may already have taken effect.

After a restart, a goose agent picks its session up again if its last request finished cleanly and its setup didn't change. Otherwise it opens a new session and is shown the thread again, so it keeps the conversation's messages but not its earlier tool calls and their results.

## Decisions (Jev)

Message watches can carry a classifier that filters matches for relevance.
On this host it runs on TypeSafe's Jev only when the Secret sets
`BUZZ_TYPESAFE_API_KEY`, a TypeSafe key separate from the agents' model
keys. The host answers only for `relayUrl`'s community, removes the
variable from its environment at startup, and never passes it to an agent
tool. With it set, the host sends TypeSafe each classified message's text,
its context and the classifier's instructions, as the Buzz app's Jev does,
and agents also get the `decisions_ask` tool, which sends TypeSafe whatever state and questions the agent passes it, apart from any watch. Without it, or when TypeSafe
fails, a classified watch wakes its agent on every matching message, and the
watch reports why it wasn't filtered.
