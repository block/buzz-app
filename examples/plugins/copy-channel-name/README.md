# Copy channel name

Copy a team channel's name from its menu.

Import this folder from desktop Settings → Plugins, then enable **Copy channel
name**. The prebuilt `plugin.js` has no runtime imports or build step. Requires a
host with plugin row menu items (`sidebarRows`); on an older host it logs a
warning and adds nothing.

## Getting started

1. Open a team channel's ••• menu in the sidebar, or the channel header menu.
2. Choose **Copy channel name**, right after **Mute**.
3. Paste: you get the plain name, without the `#`.

DMs and Solo chats don't get the item, since those rows are named after people
and agents. On macOS the copy goes through the host's
`host.writeClipboardText`, because WebKit often rejects `navigator.clipboard`
writes from a menu click.
