# Quick reactions

Add 👍 ❤️ 😂 immediately before the full emoji picker in desktop message
toolbars. Choose an emoji to add your reaction; choose it again to remove it.

## Getting started

1. Use a Buzz build that provides `conversation.registerQuickReactions`. API
   version 1 alone does not guarantee that method. Older builds report
   **Quick reactions require a newer version of Buzz** during activation.
2. In **Settings → Plugins → Manage plugins**, choose **Add**, then **Browse**
   under Add from folder, and select this `quick-reactions` folder. Install and
   enable **Quick reactions**.
3. Hover a message or focus its toolbar with the keyboard. The three emoji are
   direct toggle buttons; **Add reaction** still opens the full picker.
4. Disable the plugin to restore the compact toolbar without changing reactions
   already sent.

This is an unbundled example, not installed or enabled by Buzz by default. It
requires a hover-capable fine pointer; touch keeps the existing picker and More
menu. Inline reaction rows and video review do not gain shortcuts. The choices
are fixed, not recent or personalized. Another quick-reaction plugin with lower
`order` (or an earlier contribution key at equal order) can supply the winning
list instead.

The module supplies only bounded Unicode emoji data. It registers no mutation
callbacks and uses no storage, catalog reads, network requests or host commands.
The host owns target selection, permissions, add/remove operations and delivery
recovery. Like all plugins, the module runs as trusted, unsandboxed code.
