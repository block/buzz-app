import { useState } from "react";
import type { ComposerSession } from "./composer-session";
import type { InaccessibleLink } from "./inaccessible-links";
import { channelText } from "../channels/channel-icon";
import { canAddMembers } from "../channel-members/members";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { Button } from "../../shared/design-system/ui/Button";

type Pending = {
  links: readonly InaccessibleLink[];
  finish(send: boolean): void;
  known?: ReadonlyMap<string, string> | undefined;
};

/** One decision for a captured send whose links some readers can't open.
 * Send anyway sends as written; Escape and Close keep the draft unsent. Adding
 * people stays with the linked conversation's own member list. */
export function useInaccessibleLinks(
  session: ComposerSession,
  restoreFocus: () => void,
  /** Opens a Buzz link where this conversation opens links; absent where none can. */
  openLink?: ((target: string) => boolean) | undefined,
) {
  const [pending, setPending] = useState<Pending>();
  const name = (key: string) =>
    session.profiles.snapshot().get(key)?.name ||
    pending?.known?.get(key) ||
    `${key.slice(0, 8)}…`;
  // The first linked channel whose member list can take additions. DMs and
  // Solo chats have none to open.
  const openable = pending?.links.find(
    ({ target }) =>
      target.channelType !== "dm" && target.channelType !== "solo",
  )?.target;
  return {
    prepare(
      links: readonly InaccessibleLink[],
      signal: AbortSignal,
      /** Names the caller already shows, for people without a loaded profile. */
      known?: ReadonlyMap<string, string>,
    ) {
      signal.throwIfAborted();
      return new Promise<boolean>((resolve) => {
        const finish = (send: boolean) => {
          signal.removeEventListener("abort", abort);
          setPending(undefined);
          resolve(send);
        };
        const abort = () => finish(false);
        signal.addEventListener("abort", abort, { once: true });
        setPending({ links, finish, known });
      });
    },
    dialog: (
      <Dialog
        size="compact"
        open={!!pending}
        onOpenChange={(open) => {
          if (!open) pending?.finish(false);
        }}
        title="Some people here can't open your link"
        description={
          pending &&
          describe(pending.links, name, (target) =>
            canAddMembers(session, target),
          )
        }
        finalFocus={() => {
          restoreFocus();
          return false;
        }}
        actions={
          <>
            {openable && openLink ? (
              <Button
                type="button"
                onClick={() => {
                  // The draft stays unsent here; adding people happens there.
                  pending?.finish(false);
                  openLink(`buzz://channel/${encodeURIComponent(openable.id)}`);
                }}
              >
                {`Open ${channelText(openable)}`}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="prominent"
              onClick={() => pending?.finish(true)}
            >
              Send anyway
            </Button>
          </>
        }
      />
    ),
  };
}

function list(names: readonly string[]) {
  if (names.length <= 3)
    return names.length < 2
      ? (names[0] ?? "")
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const rest = names.length - 3;
  return `${names.slice(0, 3).join(", ")} and ${rest} ${rest === 1 ? "other" : "others"}`;
}

/** Name who can't open each link, then where adding them happens. */
export function describe(
  links: readonly InaccessibleLink[],
  name: (key: string) => string,
  canAdd: (target: InaccessibleLink["target"]) => boolean,
) {
  return links
    .map(({ target, people }) => {
      const place =
        target.channelType === "dm"
          ? "that direct message"
          : target.channelType === "solo"
            ? "that Solo chat"
            : channelText(target);
      const verb = people.length === 1 ? "isn't" : "aren't";
      const where =
        target.channelType === "dm" || target.channelType === "solo"
          ? ""
          : canAdd(target)
            ? ` To share it, add them from ${place}'s member list.`
            : ` To share it, ask an admin of ${place} to add them.`;
      return `${list(people.map(name))} ${verb} in ${place}.${where}`;
    })
    .join(" ");
}
