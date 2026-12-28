# Shared compute

Share this computer's compute with your community and run Mesh helper agents.

## Getting started

1. Open Settings → Shared compute and choose whether this computer shares compute with the current community.
2. Pick a model to serve, or use the community's shared models without serving one yourself.
3. Create a Mesh agent from Agents → New agent → Mesh to answer with the community's shared compute.

## Asking a Mesh plugin before a request runs

Buzz can ask an installed Mesh plugin whether a request may run, but only if you grant it that. With `admission = true` for the `backend_selected` phase, the plugin is asked in both directions: before your machine sends a request to a peer and, when you share compute, before your machine's model runs one, including a peer's. What it allows or refuses on each side is the plugin's own choice. Write `mesh-plugins.toml` in Buzz's app data folder (on macOS, `~/Library/Application Support/xyz.block.buzz.desktop/`), using the entry the plugin's own documentation gives for mesh-llm:

```toml
[[plugin]]
name = "example"

[plugin.openai_exchange_grant]
endpoints = ["chat_completions"]
phases = ["backend_selected"]
admission = true
failure_policy = "required"
deadline_ms = 1000
max_body_bytes = 1048576
max_queue_bytes = 4194304
max_in_flight = 8
```

Each entry takes only `name` and `openai_exchange_grant`; `failure_policy` and `deadline_ms` are keys inside the grant. The grant replaces the one that came with the plugin's installation, so list every permission you still want. Buzz reads the file each time shared compute starts. If the file is invalid, or names a plugin that is not installed and enabled, shared compute does not start and the error names the file. Delete the file and Buzz grants nothing of its own; a plugin whose installation already asks for admission is still asked.

When the plugin says no, the request does not run on that machine; if no other machine can take it, it fails with `plugin_policy_denied`: HTTP 403, or 402 when the plugin says the caller can meet its terms and try again. If the plugin has stopped or does not answer within `deadline_ms`, `failure_policy` decides: by default (`"best_effort"`) the request goes ahead without the plugin's answer, so set `"required"` to refuse it instead, with HTTP 503.
