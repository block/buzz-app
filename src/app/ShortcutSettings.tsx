import { SettingsGroup } from "../shared/design-system/ui/SettingsGroup";
import { IconButton } from "../shared/design-system/ui/IconButton";
import { PencilSimpleIcon, XIcon } from "../shared/design-system/icons";
import { PreferenceRow } from "../shared/design-system/ui/PreferenceRow";
import { SwitchPreferenceRow } from "../shared/design-system/ui/SwitchPreferenceRow";
import { Header, InlineHeader } from "../shared/design-system/ui/Header";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { i18n } from "../features/localization/service";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Button } from "../shared/design-system/ui/Button";
import {
  sameBinding,
  type KeyBinding,
  type NormalizedShortcut,
} from "../features/shortcuts/bindings";
import { formatBinding, isApplePlatform } from "../features/shortcuts/format";
import {
  composerFormats,
  formatBindings,
  linkBindings,
} from "../features/messages/composer-dom";
import { KeyCombo } from "../features/shortcuts/KeyCombo";
import {
  KeyCaptureControl,
  type CapturedChord,
} from "../features/shortcuts/KeyCaptureControl";
import type { ShortcutBindings } from "../features/shortcuts/preferences";
import type { ShortcutsService } from "../features/shortcuts/service";
import {
  sendKeyPreference,
  useSendWithModEnterPreference,
} from "../features/messages/send-key-preference";
import type { PluginManager } from "../plugins/manager";
import { ownerName } from "../plugins/owner";
import { editKeyPreference } from "../features/messages/edit-key-preference";

type Row = Readonly<{
  key: string;
  title: string;
  owner: string;
  /** Construction provenance: host-built row vs third-party plugin row. */
  origin: "host" | "plugin";
  /** Owner-defined presentation order within the Settings category. */
  order: number;
  /** Native close/quit defaults are reserved, not user-rebindable. */
  readOnly: boolean;
  /** Matched by its own field, which accepts Control alone on Apple platforms. */
  local: boolean;
  defaults: readonly KeyBinding[];
  override: KeyBinding | undefined;
  effective: readonly KeyBinding[];
}>;
type Group = Readonly<{
  id: string;
  label: string;
  /** Stable owner identity for equal display labels. */
  sortKey: string;
  /** Said once under the heading; its read-only rows then need no note each. */
  description?: string;
  rows: readonly Row[];
}>;
type Notice = Readonly<{
  key: string;
  tone: "error" | "warning";
  message: string;
}>;

/** The message editor's own keys, shown read-only: it handles them before any shortcut. */
const editorRows = (
  sendWithModEnter: boolean,
  t: (message: MessageDescriptor) => string,
): readonly Row[] =>
  [
    ...composerFormats.map((format) => ({
      title: format.label,
      bindings: formatBindings(format),
    })),
    { title: t(msg`Add or edit link`), bindings: linkBindings },
    { title: t(msg`Undo`), bindings: [{ key: "z", mod: true }] },
    {
      title: t(msg`Redo`),
      bindings: [
        { key: "z", mod: true, shift: true },
        { key: "y", mod: true },
      ],
    },
    {
      title: t(msg`Send message`),
      bindings: sendWithModEnter
        ? [{ key: "Enter", mod: true }]
        : [{ key: "Enter" }, { key: "Enter", mod: true }],
    },
    {
      title: t(msg`New line`),
      bindings: sendWithModEnter
        ? [{ key: "Enter" }, { key: "Enter", shift: true }]
        : [{ key: "Enter", shift: true }],
    },
  ].map(({ title, bindings }, order) => ({
    key: `editor:${title}`,
    title,
    owner: "Message formatting",
    origin: "host",
    order,
    readOnly: true,
    local: false,
    defaults: bindings,
    override: undefined,
    effective: bindings,
  }));
// Only the chords are read from this; message ids stand in for the unused titles.
const EDITOR_FORMAT_CHORDS = editorRows(false, (message) => message.id).flatMap(
  (row) => row.effective,
);
/** Display labels for titles and owners registered by other owners; functional ids and plugin names stay as-is. */
const SHORTCUT_LABELS = {
  "Focus message box": msg`Focus message box`,
  "Focus main pane": msg`Focus main pane`,
  "Focus side pane": msg`Focus side pane`,
  "Focus next pane": msg`Focus next pane`,
  "Set a status": msg`Set a status`,
  "Open Settings": msg`Open Settings`,
  "Reload Buzz": msg`Reload Buzz`,
  "Close tab": msg`Close tab`,
  "Edit selected message": msg`Edit selected message`,
  "React to selected message": msg`React to selected message`,
  "Reply in thread to selected message": msg`Reply in thread to selected message`,
  "Mark unread from selected message": msg`Mark unread from selected message`,
  "Delete selected message": msg`Delete selected message`,
  "React to latest message": msg`React to latest message`,
  Home: msg`Home`,
  "Show keyboard shortcuts": msg`Show keyboard shortcuts`,
  "Go back": msg`Go back`,
  "Go forward": msg`Go forward`,
  "Message formatting": msg`Message formatting`,
  Bold: msg`Bold`,
  Italic: msg`Italic`,
  Strikethrough: msg`Strikethrough`,
  Spoiler: msg`Spoiler`,
  Code: msg`Code`,
  "Code block": msg`Code block`,
  "Bullet list": msg`Bullet list`,
  "Ordered list": msg`Ordered list`,
  Quote: msg`Quote`,
  "Increase interface size": msg`Increase interface size`,
  "Decrease interface size": msg`Decrease interface size`,
  "Reset interface size": msg`Reset interface size`,
  "Show next tab": msg`Show next tab`,
  "Show previous tab": msg`Show previous tab`,
} as const;
const shortLabel = (label: string): string =>
  Object.hasOwn(SHORTCUT_LABELS, label)
    ? i18n._(SHORTCUT_LABELS[label as keyof typeof SHORTCUT_LABELS])
    : label;

/** Chords the message editor handles locally before the window dispatcher: undo/redo and line/document jumps. */
const EDITOR_CHORDS: readonly KeyBinding[] = [
  { key: "z", mod: true },
  { key: "z", mod: true, shift: true },
  { key: "y", mod: true },
  { key: "y", mod: true, shift: true },
  { key: "Home", mod: true },
  { key: "Home", mod: true, shift: true },
  { key: "End", mod: true },
  { key: "End", mod: true, shift: true },
];
/** Copy, paste, cut and select all: a matching shortcut would preventDefault them everywhere. */
const CLIPBOARD_CHORDS: readonly KeyBinding[] = [
  { key: "c", mod: true },
  { key: "v", mod: true },
  { key: "v", mod: true, shift: true },
  { key: "x", mod: true },
  { key: "a", mod: true },
];
/** Switch tab, close tab, quit and, on Mac, Settings: the desktop shell owns these, so they stay fixed. */
const DESKTOP_CHORDS: readonly KeyBinding[] = [
  { key: "q", mod: true },
  { key: "w", mod: true },
  { key: "Tab", mod: true },
  { key: "Tab", mod: true, shift: true },
];
/** The Mac menu's Settings… accelerator fires whenever the page doesn't take ⌘,. */
const MAC_MENU_CHORDS: readonly KeyBinding[] = [{ key: ",", mod: true }];
const MAC_DESKTOP_CHORDS = [...DESKTOP_CHORDS, ...MAC_MENU_CHORDS];
// Common shifted pairs. Aliases for one physical key (⌘= and ⌘+) exist so
// the chord works on every layout; the row shows that key once.
const SHIFTED: Readonly<Record<string, string>> = {
  "=": "+",
  "-": "_",
  "\\": "|",
  "/": "?",
  ",": "<",
  ".": ">",
  ";": ":",
  "'": '"',
  "[": "{",
  "]": "}",
  "`": "~",
};
const physicalKey = (key: string) =>
  Object.entries(SHIFTED).find((pair) => pair.includes(key))?.[0];
const sameKeyOnLayout = (a: KeyBinding, b: KeyBinding) =>
  !!a.mod === !!b.mod &&
  !!a.ctrl === !!b.ctrl &&
  !!a.alt === !!b.alt &&
  physicalKey(a.key) !== undefined &&
  physicalKey(a.key) === physicalKey(b.key);
/** The distinct chords to show: each physical key once, in registration order. */
const shownChords = (chords: readonly KeyBinding[]) =>
  chords.filter(
    (chord, index) =>
      !chords
        .slice(0, index)
        .some((earlier) => sameKeyOnLayout(earlier, chord)),
  );
const includes = (chords: readonly KeyBinding[], binding: KeyBinding) =>
  chords.some((chord) => sameBinding(chord, binding));
/** Every owner supplies order; identity and title make ties deterministic. */
const byPresentation = (a: Row, b: Row) =>
  a.order - b.order ||
  a.key.localeCompare(b.key) ||
  a.title.localeCompare(b.title);

/**
 * Every listed shortcut, grouped as Settings shows them: host,
 * then plugins by name, then the editor's read-only keys. `rows` are only the
 * dispatcher's, which are the ones that can conflict or be rebound.
 */
function useShortcutGroups({
  shortcuts,
  bindings,
  plugins,
  desktop = isTauri(),
  apple = isApplePlatform(navigator.platform),
}: {
  shortcuts: ShortcutsService;
  bindings: ShortcutBindings;
  plugins: Pick<PluginManager, "subscribe" | "snapshot">;
  desktop?: boolean;
  apple?: boolean;
}) {
  const { t } = useLingui();
  const subscribeHost = useCallback(
    (listener: () => void) => shortcuts.hostSubscribe(listener),
    [shortcuts],
  );
  const getHostSnapshot = useCallback(
    () => shortcuts.hostSnapshot(),
    [shortcuts],
  );
  const host = useSyncExternalStore(subscribeHost, getHostSnapshot);
  const contributed = useSyncExternalStore(
    shortcuts.subscribe,
    shortcuts.snapshot,
  );
  const { overrides, error } = useSyncExternalStore(
    bindings.subscribe,
    bindings.snapshot,
  );
  const owners = useSyncExternalStore(plugins.subscribe, plugins.snapshot);
  const sendWithModEnter = useSendWithModEnterPreference();

  const row = (
    key: string,
    shortcut: NormalizedShortcut,
    owner: string,
    readOnly = false,
    origin: "host" | "plugin" = "plugin",
    local = false,
    /** Native chords that keep working beside an override. */
    fixed: readonly KeyBinding[] = [],
  ): Row => {
    const override = overrides[key];
    return {
      key,
      title: shortcut.title,
      owner,
      origin,
      order: shortcut.order,
      readOnly,
      local,
      defaults: shortcut.binding,
      override,
      effective: override ? [...fixed, override] : shortcut.binding,
    };
  };
  // Group ids are namespaced so a plugin whose manifest id is "buzz" or "host"
  // cannot share a React key with the host group.
  const groups: Group[] = [
    {
      id: "host",
      label: "Buzz",
      sortKey: "",
      rows: host.map((shortcut) =>
        row(
          shortcut.id,
          shortcut,
          "Buzz",
          desktop &&
            shortcut.binding.some((binding) =>
              includes(apple ? MAC_DESKTOP_CHORDS : DESKTOP_CHORDS, binding),
            ),
          "host",
          shortcut.local,
          desktop && apple
            ? shortcut.binding.filter((binding) =>
                includes(MAC_MENU_CHORDS, binding),
              )
            : [],
        ),
      ),
    },
    ...[...new Set(contributed.map((shortcut) => shortcut.pluginId))]
      .map((pluginId) => {
        const label = ownerName(owners, pluginId);
        return {
          id: `plugin:${pluginId}`,
          label,
          sortKey: pluginId,
          rows: contributed
            .filter((shortcut) => shortcut.pluginId === pluginId)
            .map((shortcut) =>
              row(shortcut.key, shortcut, label, false, "plugin"),
            ),
        };
      })
      .sort(
        (a, b) =>
          a.label.localeCompare(b.label) || a.sortKey.localeCompare(b.sortKey),
      ),
  ]
    .map((group) => ({
      ...group,
      rows: [...group.rows].sort(byPresentation),
    }))
    .filter((group) => group.rows.length);
  const rows = groups.flatMap((group) => group.rows);
  // Listed after the rows that can conflict: the editor keeps these while typing.
  const shownGroups: Group[] = [
    ...groups,
    {
      id: "editor",
      label: t`Message formatting`,
      sortKey: "editor",
      description: t`Built into the message editor. These work while you type and can't be changed.`,
      rows: editorRows(sendWithModEnter, t),
    },
  ];
  return { overrides, error, rows, shownGroups };
}

/** A row's distinct chords, "⌘K or ⌘T". */
function ShortcutChords({
  chords,
  apple,
}: {
  chords: readonly KeyBinding[];
  apple: boolean;
}) {
  const { t } = useLingui();
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-body-sm text-subtle">
      {shownChords(chords).map((binding, index) => (
        <Fragment key={formatBinding(binding, apple).text}>
          {index > 0 && <span>{t`or`}</span>}
          <KeyCombo binding={binding} apple={apple} />
        </Fragment>
      ))}
    </span>
  );
}

/**
 * Lists every host binding and every active plugin contribution from the live
 * dispatcher registry, so the page cannot drift from what actually fires.
 * Overrides are keyed by the registry's own identity: host id or `pluginId/id`.
 */
export function ShortcutSettings({
  shortcuts,
  bindings,
  plugins,
  apple = isApplePlatform(navigator.platform),
  desktop = isTauri(),
}: {
  shortcuts: ShortcutsService;
  bindings: ShortcutBindings;
  /** Names plugin groups: a host-owned feature's manifest first, then the catalog. */
  plugins: Pick<PluginManager, "subscribe" | "snapshot">;
  apple?: boolean;
  /** Packaged desktop build, where close/quit chords belong to the shell. */
  desktop?: boolean;
}) {
  const { t } = useLingui();
  const { overrides, error, rows, shownGroups } = useShortcutGroups({
    shortcuts,
    bindings,
    plugins,
    desktop,
    apple,
  });
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const sendChord = apple ? "⌘ Enter" : "Ctrl+Enter";
  // A chord can become shared after capture (a plugin enabled later, a new
  // default in a release). The dispatcher then picks one silently, so each
  // affected row names the others.
  // A field-local row and a global one never compete: the field takes the
  // chord while it has focus and the dispatcher everywhere else.
  const competes = (target: Row, other: Row) =>
    other.key !== target.key && other.local === target.local;
  const sharedWith = (target: Row) =>
    rows.filter(
      (other) =>
        competes(target, other) &&
        other.effective.some((binding) =>
          target.effective.some((current) => sameBinding(current, binding)),
        ),
    );
  const modified = Object.keys(overrides).length > 0;

  const start = (key: string) => {
    setEditing(key);
    setNotice(null);
  };
  const cancel = (key: string) => {
    setEditing((current) => (current === key ? null : current));
    setNotice((current) =>
      current?.key === key && current.tone === "error" ? null : current,
    );
  };
  // Conflicts are decided here, not in the dispatcher: host chords always win
  // there, and plugin ties resolve by sorted key, neither of which is a choice.
  const capture = (
    target: Row,
    { binding, otherPrimary, code }: CapturedChord,
  ) => {
    const chord = formatBinding(binding, apple).text;
    const refuse = (message: string) =>
      setNotice({ key: target.key, tone: "error", message });
    if (binding.key === "Dead" || binding.key === "Unidentified")
      return refuse(t`That key can’t be used for a shortcut. Try another.`);
    if (otherPrimary)
      return refuse(
        t`The Windows/Command key isn’t used for shortcuts on this device. Try Control or Alt.`,
      );
    // Control alone stays text editing on Apple outside field-local rows.
    if (!binding.mod && !(binding.ctrl && target.local) && !binding.alt)
      return refuse(
        `Include ${apple ? (target.local ? "Command, Control or Option" : "Command or Option") : "Control or Alt"} so ordinary typing keeps working.`,
      );
    // The search field opens its first nine results with these, by physical digit.
    if (
      target.local &&
      /^Digit[1-9]$/.test(code) &&
      binding.mod &&
      binding.shift &&
      !binding.alt &&
      !binding.ctrl
    )
      return refuse(
        `${formatBinding({ key: "1", mod: true, shift: true }, apple).text} to 9 open search results. Try another.`,
      );
    // Apple's ⌥⇧⌘V browser paste types a layout-specific key, so match the physical V.
    const applePlainPaste =
      apple &&
      code === "KeyV" &&
      binding.mod &&
      binding.shift &&
      binding.alt &&
      !binding.ctrl;
    if (includes(CLIPBOARD_CHORDS, binding) || applePlainPaste)
      return refuse(
        t`${chord} is reserved for copy, cut, paste and select all. Try another.`,
      );
    if (
      desktop &&
      includes(apple ? MAC_DESKTOP_CHORDS : DESKTOP_CHORDS, binding)
    )
      return refuse(`${chord} is reserved by Buzz. Try another.`);
    const conflict = rows.find(
      (row) =>
        competes(target, row) &&
        row.effective.some((current) => sameBinding(current, binding)),
    );
    if (conflict)
      return refuse(
        t`${chord} is already used by ${conflict.origin === "host" ? shortLabel(conflict.title) : conflict.title} (${conflict.origin === "host" ? shortLabel(conflict.owner) : conflict.owner}).`,
      );
    const isDefault =
      target.defaults.length === 1 &&
      target.defaults.every((current) => sameBinding(current, binding));
    bindings.set(target.key, isDefault ? null : binding);
    setEditing(null);
    // EditableInput handles Enter locally regardless of the held modifiers.
    setNotice(
      !target.local &&
        (binding.key === "Enter" ||
          includes(EDITOR_CHORDS, binding) ||
          includes(EDITOR_FORMAT_CHORDS, binding))
        ? {
            key: target.key,
            tone: "warning",
            message: t`Saved. The message editor handles ${chord} itself while you are typing, so it wins there.`,
          }
        : null,
    );
  };

  return (
    <section aria-labelledby="shortcut-settings-title" lang={i18n.locale}>
      <Header id="shortcut-settings-title" title={t`Shortcuts`} />
      <div className="grid gap-5">
        <MessageKeyPreference
          title={t`Sending messages`}
          label={t`Require ${sendChord} to send`}
          description={t`Enter adds a new line. ${sendChord} sends your message.`}
          preference={sendKeyPreference}
        />
        <MessageKeyPreference
          title={t`Editing messages`}
          label={t`Edit last message with Up Arrow`}
          description={t`When the composer is empty, Up Arrow edits your most recent editable message instead of selecting messages.`}
          preference={editKeyPreference}
        />
        {rows.length ? (
          <div className="grid gap-section-gap">
            {shownGroups.map((group) => (
              <section key={group.id}>
                <InlineHeader
                  title={
                    group.id.startsWith("plugin:") ? (
                      <span lang="en">{group.label}</span>
                    ) : (
                      group.label
                    )
                  }
                  subtitle={group.description}
                />
                <SettingsGroup>
                  {group.rows.map((row) => (
                    <ShortcutRow
                      key={row.key}
                      row={row}
                      explained={!!group.description}
                      apple={apple}
                      sharedWith={sharedWith(row)}
                      listening={editing === row.key}
                      notice={notice?.key === row.key ? notice : null}
                      onStart={() => start(row.key)}
                      onCancel={() => cancel(row.key)}
                      onCapture={(chord) => capture(row, chord)}
                      onReset={() => {
                        cancel(row.key);
                        setNotice(null);
                        bindings.set(row.key, null);
                      }}
                    />
                  ))}
                </SettingsGroup>
              </section>
            ))}
          </div>
        ) : (
          <p className="m-0 px-control-inset text-body-sm text-subtle">
            {t`No shortcuts are available yet.`}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            disabled={!modified}
            onClick={() => {
              setEditing(null);
              setNotice(null);
              bindings.reset();
            }}
          >
            {t`Reset all shortcuts`}
          </Button>
        </div>
        {error && (
          <div role="alert" className="grid gap-3 text-body-sm text-standard">
            <p className="m-0" lang="en">
              {error}
            </p>
            <div>
              <Button type="button" onClick={bindings.retry}>
                {t`Retry saving shortcuts`}
              </Button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function MessageKeyPreference({
  title,
  label,
  description,
  preference,
}: {
  title: string;
  label: string;
  description: string;
  preference: typeof sendKeyPreference;
}) {
  const { t } = useLingui();
  const checked = preference.usePreference();
  const [error, setError] = useState<string | null>(null);
  const change = (enabled: boolean) => setError(preference.set(enabled));
  return (
    <section>
      <InlineHeader title={title} />
      <SettingsGroup>
        <SwitchPreferenceRow
          label={label}
          description={description}
          checked={checked}
          onCheckedChange={change}
        />
      </SettingsGroup>
      {error && (
        <div role="alert" className="grid gap-3 text-body-sm text-standard">
          <p className="m-0" lang="en">
            {error}
          </p>
          <div>
            <Button type="button" onClick={() => change(checked)}>
              {t`Retry saving`}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

function ShortcutRow({
  row,
  explained,
  apple,
  sharedWith,
  listening,
  notice,
  onStart,
  onCancel,
  onCapture,
  onReset,
}: {
  row: Row;
  /** Its section already says why read-only rows can't change. */
  explained: boolean;
  apple: boolean;
  /** Other listed shortcuts whose effective chord this row also answers to. */
  sharedWith: readonly Row[];
  listening: boolean;
  notice: Notice | null;
  onStart: () => void;
  onCancel: () => void;
  onCapture: (chord: CapturedChord) => void;
  onReset: () => void;
}) {
  const { t } = useLingui();
  const titleId = useId();
  const noticeId = useId();
  const change = useRef<HTMLButtonElement>(null);
  const wasListening = useRef(listening);
  const resetting = useRef(false);
  // Return focus to the row's action when the capture control or the Reset
  // button goes away without the person having moved focus somewhere else.
  useEffect(() => {
    const stopped = wasListening.current && !listening;
    wasListening.current = listening;
    if (
      (stopped || (resetting.current && !row.override)) &&
      document.activeElement === document.body
    )
      change.current?.focus();
    resetting.current = false;
  }, [listening, row.override]);
  return (
    <article aria-labelledby={titleId}>
      <PreferenceRow
        title={
          <h4
            id={titleId}
            className="m-0 text-label-sm"
            lang={row.origin === "host" ? undefined : "en"}
          >
            {row.origin === "host" ? shortLabel(row.title) : row.title}
          </h4>
        }
        subtitle={
          row.readOnly && explained ? undefined : row.readOnly ||
            row.override ||
            sharedWith.length > 0 ? (
            <>
              {row.readOnly && (
                <span className="block">{t`Reserved by Buzz`}</span>
              )}
              {row.override && <span className="block">{t`Modified`}</span>}
              {sharedWith.length > 0 && (
                <span className="block text-subtle">
                  {t`Also used by ${sharedWith
                    .map(
                      (other) =>
                        `${other.origin === "host" ? shortLabel(other.title) : other.title} (${other.origin === "host" ? shortLabel(other.owner) : other.owner})`,
                    )
                    .join(", ")}`}
                </span>
              )}
            </>
          ) : undefined
        }
        trailing={
          <>
            {listening ? (
              <KeyCaptureControl
                apple={apple}
                label={t`New shortcut for ${row.origin === "host" ? shortLabel(row.title) : row.title}`}
                describedBy={notice ? noticeId : undefined}
                onCapture={onCapture}
                onCancel={onCancel}
              />
            ) : (
              <ShortcutChords chords={row.effective} apple={apple} />
            )}
            {!row.readOnly && (
              <IconButton
                variant="ghost"
                icon={
                  listening ? (
                    <XIcon size={16} aria-hidden="true" />
                  ) : (
                    <PencilSimpleIcon size={16} aria-hidden="true" />
                  )
                }
                title={listening ? t`Cancel` : t`Change shortcut`}
                ref={change}
                type="button"
                size="sm"
                aria-label={
                  listening
                    ? t`Cancel changing ${row.origin === "host" ? shortLabel(row.title) : row.title}`
                    : t`Change shortcut for ${row.origin === "host" ? shortLabel(row.title) : row.title}`
                }
                // Keep focus on the listening control so a click here cancels once.
                onMouseDown={(event) => event.preventDefault()}
                onClick={listening ? onCancel : onStart}
              />
            )}
            {row.override && !listening && (
              <Button
                type="button"
                size="sm"
                aria-label={t`Reset shortcut for ${row.origin === "host" ? shortLabel(row.title) : row.title}`}
                onClick={() => {
                  resetting.current = true;
                  onReset();
                }}
              >
                {t`Reset`}
              </Button>
            )}
          </>
        }
      />
      {notice && (
        <p
          id={noticeId}
          role="alert"
          className="m-0 text-body-sm text-standard"
        >
          {notice.message}
        </p>
      )}
    </article>
  );
}
