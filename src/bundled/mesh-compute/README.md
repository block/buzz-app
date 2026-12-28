# Shared compute

Share this computer's compute with your community and run Mesh helper agents.

## Getting started

1. Open Settings → Shared compute and choose whether this computer shares compute with the current community.
2. Pick a model to serve, or use the community's shared models without serving one yourself.
3. Create a Mesh agent from Agents → New agent → Mesh to answer with the community's shared compute.

## Asking a Mesh plugin before routing

Buzz can ask an installed Mesh plugin whether a request may go to a peer, but only if you grant it that. Write `mesh-plugins.toml` in Buzz's app data folder (on macOS, `~/Library/Application Support/xyz.block.buzz.desktop/`), using the entry the plugin's own documentation gives for mesh-llm:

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

Each entry takes only `name` and `openai_exchange_grant`. The grant replaces the one that came with the plugin's installation, so list every permission you still want. Buzz reads the file each time shared compute starts. If the file is invalid or names a plugin that is not installed, shared compute does not start and the error names the file. A plugin you name must be installed and enabled. Delete the file to go back to the permissions that came with each installation.

When the plugin says no to a peer, the request is not sent to that peer; if no other peer can take it, it fails with HTTP 403 (`plugin_policy_denied`). With `failure_policy = "required"`, a plugin that has stopped or does not answer within `deadline_ms` refuses the request with HTTP 503.
