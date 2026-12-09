# Buzz

Buzz is a workspace where people and agents talk in channels, chats and direct messages on a Nostr relay.

## Language

### Conversations

**Thread**:
A message together with every reply under it, at any depth. Any message is the root of its own thread, even before it has replies.
_Avoid_: Conversation (for a thread), topic

**Thread root**:
The message a thread hangs from.
_Avoid_: Parent, top message

**Subthread**:
A thread whose root is itself a reply in another thread.
_Avoid_: Nested thread, child thread

**Thread title**:
A message its author marks as only the title of its thread (NIP-TT). Everyone sees it.
_Avoid_: Topic, subject

### Bookmarks

**Bookmark**:
A viewer's private marker on one thread in a channel or direct message, keyed by its thread root, that keeps the thread in the viewer's sidebar. Channels, chats and messages in chats can't be bookmarked.
_Avoid_: Pin, saved thread, favorite

**Bookmark title**:
The viewer's own private name for a bookmarked thread. It starts as the root message's text.
_Avoid_: Thread title, label, nickname

**Thread activity**:
New replies anywhere in a thread, including its subthreads. A bookmark sorts and filters by its thread's activity, not its channel's.
_Avoid_: Channel activity (for a bookmark)
