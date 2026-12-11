import type { ChannelMessage } from "../../features/relay/contracts";
import type { Reminders } from "../../features/relay/reminders";
import type { RelaySession } from "../../features/relay/session";
import { messagePreview } from "../../features/notifications/content";
import { AlarmIcon } from "../../shared/design-system/icons/index";
import {
  MenuIcon,
  MenuItem,
  MenuSubmenu,
  MenuSubmenuPopup,
  MenuSubmenuTrigger,
  MenuTrailing,
} from "../../shared/design-system/ui/Menu";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import { TIME_PRESETS, nowSeconds, presetHint } from "./model";

/** Messages with a save still in flight, per reminder store. The menu closes on
 * choice, so without this a reopened menu could save the same message twice. */
const saving = new WeakMap<Reminders, Set<string>>();
const savingFor = (reminders: Reminders) => {
  const ids = saving.get(reminders) ?? new Set<string>();
  saving.set(reminders, ids);
  return ids;
};

/** "Remind me" for one message: a submenu of preset times, saved on choice. */
export function RemindMenu({
  message,
  session,
}: {
  message: ChannelMessage;
  session: RelaySession;
}) {
  const notify = useToastNotification();
  const reminders = session.reminders;
  if (!reminders) return null;
  const now = nowSeconds();
  const inFlight = savingFor(reminders);
  const remind = (at: number) => {
    if (inFlight.has(message.id)) return;
    inFlight.add(message.id);
    // The menu closes on choice, so a toast reports the outcome.
    void reminders
      .create(
        {
          eventId: message.id,
          channelId: message.channelId,
          preview: messagePreview(message.content),
          authorPubkey: message.authorId,
        },
        at,
      )
      .then(
        () =>
          notify(`Reminder set for ${presetHint(at, nowSeconds())}`, "success"),
        () => notify("The reminder could not be saved. Try again.", "error"),
      )
      .finally(() => inFlight.delete(message.id));
  };
  return (
    <MenuSubmenu>
      <MenuSubmenuTrigger disabled={inFlight.has(message.id)}>
        <MenuIcon>
          <AlarmIcon size={16} aria-hidden="true" />
        </MenuIcon>
        Remind me
      </MenuSubmenuTrigger>
      <MenuSubmenuPopup aria-label="Remind me">
        {TIME_PRESETS.map((preset) => {
          // Save the time shown; recompute only if it has already passed.
          const at = preset.at();
          return (
            <MenuItem
              key={preset.label}
              onClick={() => remind(at > nowSeconds() ? at : preset.at())}
            >
              {preset.label}
              <MenuTrailing>{presetHint(at, now)}</MenuTrailing>
            </MenuItem>
          );
        })}
      </MenuSubmenuPopup>
    </MenuSubmenu>
  );
}
