import type { UnreadCapability } from "./unread";

// Host-internal; plugins cannot import it. A synced store keeps room for choices
// the person makes with Buzz's own controls, and plugins share their session, so
// the mark lives here rather than on the session.
let marked = false;

/** `unread.follow` for a person's own choice. */
export function followAsPerson(
  unread: Pick<UnreadCapability, "follow">,
  ...choice: Parameters<UnreadCapability["follow"]>
) {
  marked = true;
  try {
    return unread.follow(...choice);
  } finally {
    marked = false;
  }
}

/** `follow` takes the mark before it awaits anything, so no other call sees it. */
export function takePersonMark() {
  const person = marked;
  marked = false;
  return person;
}
