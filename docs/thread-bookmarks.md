# Thread bookmarks

A **bookmark** keeps one thread in your sidebar, under a name you choose, so
you can find it again and follow it without hunting through its channel. Terms
are defined in [CONTEXT.md](../CONTEXT.md).

## What can be bookmarked

- Any message in a channel or direct message. Bookmarking a message bookmarks
  the thread rooted at that message, so a reply bookmarks its own subthread,
  and a message with no replies yet can be bookmarked before anyone answers.
- Not a channel itself, a chat (Solo), or a message in a chat.

## Bookmarking and removing

- **Bookmark thread** is in every eligible message's ⋯ menu. It asks for a
  bookmark title, prefilled from the root message's text (which is the
  thread title when the author set one).
- Bookmarking a thread also follows it, so its replies count as unread and
  appear in Activity. A reply's subthread is part of the thread it replies
  in, so bookmarking a reply follows that whole thread. Removing the bookmark
  leaves the follow as it is.
- A bookmark's sidebar row has **Rename** and **Remove bookmark** in its ⋯ menu.
- Removing deletes the bookmark and its title. There is no hidden or archived
  state; bookmark the thread again to bring it back.

## In the sidebar

- A bookmark is a sidebar row in the community its thread belongs to, mixed
  in with channel rows. It shows a bookmark icon and the bookmark title.
- You file a bookmark into any workspace by dragging it or with **Move to…**,
  as with channels. A bookmark in no workspace sits beside its conversation:
  in **Team** for a thread in a channel, in **Direct messages** for a thread
  in a DM. There is no separate Bookmarks card.
- Rows sort and filter by the rules of the channels around them, using the
  thread's activity, not the channel's.
- A row shows unread and mention state for its thread only, and clears once
  you have read the thread.
- Selecting a row opens the thread view, the same view Activity opens for a
  reply.
- If you lose access to the thread, the bookmark stays and its row looks the
  same. You find out when you open it.

## Forwarding to a bookmark

The Forward picker lists your bookmarks by bookmark title alongside channels,
with a bookmark icon. It lists only bookmarks in a channel or DM you can still
post in. Forwarding to a bookmark posts the forwarded message as a reply to
the bookmarked message, in its thread.

## Privacy and sync

Bookmarks are your own data. They are stored on the community's relay,
encrypted to you, so only you can read them and they follow you to your other
devices. The format is readable by other Buzz clients, so mobile can show the
same bookmarks later.

## Later

- Show the bookmark title as the heading of Activity rows, notifications and
  the open thread.
- Mark the row of a bookmark you can no longer open.
- Bookmarks in the mobile app.
