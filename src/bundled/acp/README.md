# ACP agents

Create agents that run any harness speaking the Agent Client Protocol (ACP) and answer you in Buzz. Each conversation continues its own agent session.

## Getting started

1. Turn on **ACP agents** in **Settings → Plugins → Manage plugins**. It is off by default.
2. Install and sign in to your harness yourself; Buzz doesn't include it.
3. Go to **Agents** and create an agent with **ACP agent** as its **Harness**.
4. Open the agent's **Settings**, pick a preset or enter the command that starts your harness, and choose **Save**.
5. Review the exact command and choose **Confirm command**. Any later change to the command needs confirming again.
6. Mention your agent in a conversation to give it work.

---

## How it compares with the built-in harnesses

| Buzz feature | ACP agents |
|---|---|
| Plugin tools | Supported: served with the Buzz tools to every session |
| Plugin notes and wakes | Supported: notes are added to each prompt, and wakes run turns |
| Base and plugin prompt sections | Supported: sent as ACP's system prompt when the harness accepts one, otherwise ahead of the first message |
| Protection policies | Not supported: an agent with one refuses to run (fails closed) |
| Memory (`core`) | Supported: included in a new session's prompt |
| Transcripts and resume | Only when the harness can load sessions |
| Model and effort | The options the harness offers |
| Auto models | Not supported |
| Instructions changed mid-session | The next turn starts a new session |
| Voice in huddles | Not supported |
| Device-wide environment list | Not used: only the agent's own environment variables |
| Sign-in | Done outside Buzz; a signed-out harness gets a fresh process on the next message |
| Permission prompts | Answered "allow once" during a turn, refused otherwise |
