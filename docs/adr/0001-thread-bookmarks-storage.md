# Thread bookmarks live in their own encrypted sidebar coordinate

Status: proposed

Bookmarks are stored like the other sidebar preferences: one replaceable kind
`30078` event authored by the viewer, encrypted to the viewer with NIP-44, at a
new coordinate `thread-bookmarks`. Each bookmark records its channel, thread
root, bookmark title, creation time and, when filed, the workspace it is filed
in. We use this instead of a new event kind (protocol changes start in
block/buzz, and this is private app data) and instead of one event per
bookmark, since the sidebar preference path already handles strong reads,
serialized writes, live sync and the startup cache.

The workspace filing lives in the bookmark, not in `channel-workspaces`. A
Stable build that predates bookmarks reads and rewrites `channel-workspaces`,
and must not meet keys it doesn't understand there. Unfiled bookmarks appear
in the existing Team and Direct messages sections, so no new section key is
added to the synced home `sectionOrder`, whose allowlist an older build
enforces.

## Consequences

- Deleting a workspace leaves its bookmarks pointing at a missing workspace.
  They show in Team or Direct messages, as unfiled bookmarks do.
- One event holds every bookmark, so it needs a size cap like
  `channel-workspaces` has.
