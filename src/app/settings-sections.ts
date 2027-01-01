// One Settings section policy for the standalone and shell presentations and
// route classification. Visibility and authorization stay with settingsCards.
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { isTauri } from "@tauri-apps/api/core";
import { nativeBuilderlab } from "../bundled/builderlab/session";
import { developerMode } from "../features/developer/mode";
import { sourceLocale } from "../features/localization/locales";
import {
  DeviceMobileIcon,
  BellIcon,
  BrainIcon,
  MicrophoneIcon,
  ShieldIcon,
  ChatCircleIcon,
  DownloadIcon,
  GlobeIcon,
  KeyboardIcon,
  PaletteIcon,
  RobotIcon,
  SignOutIcon,
  SquaresFourIcon,
  UserIcon,
  UsersIcon,
  WrenchIcon,
  GearIcon,
  LockIcon,
} from "../shared/design-system/icons/index";
import type { SettingsCard } from "../features/settings/service";
import type { Contribution } from "../plugins/contributions";

type Community = {
  name: string;
  publishedName?: string | undefined;
};
export type SettingsSection = {
  id: string;
  label: string;
  /** Locale the label was resolved for; presentation sets `lang` from it. */
  lang?: string;
  /** Contributed groups leave the icon to each presentation. */
  icon?: typeof UserIcon;
};
export type SettingsGroup = {
  id: string;
  label: string;
  lang?: string;
  sections: readonly SettingsSection[];
};

export { developerMode };

type BuiltIn = Omit<SettingsSection, "label"> & { label: MessageDescriptor };
const profile: BuiltIn = {
  id: "profile",
  label: msg`Profile`,
  icon: UserIcon,
};
const app: readonly BuiltIn[] = [
  { id: "appearance", label: msg`Appearance`, icon: PaletteIcon },
  { id: "language", label: msg`Language`, icon: GlobeIcon },
  { id: "notifications", label: msg`Notifications`, icon: BellIcon },
  { id: "shortcuts", label: msg`Shortcuts`, icon: KeyboardIcon },
  { id: "agents", label: msg`Agent setup`, icon: RobotIcon },
  { id: "decisions", label: msg`Decisions API`, icon: BrainIcon },
  { id: "speech", label: msg`Speech to text`, icon: MicrophoneIcon },
  { id: "updates", label: msg`Software updates`, icon: DownloadIcon },
];
const plugins: BuiltIn = {
  id: "plugins",
  label: msg`Manage plugins`,
  icon: SquaresFourIcon,
};
const developer: BuiltIn = {
  id: "developer",
  label: msg`Developer`,
  icon: WrenchIcon,
};
const departure: BuiltIn = {
  id: "leave-community",
  label: msg`Leave or remove`,
  icon: SignOutIcon,
};
const identity: BuiltIn = {
  id: "identity",
  label: msg`Identity`,
  icon: ShieldIcon,
};
const security: BuiltIn = {
  id: "security",
  label: msg`Security`,
  icon: LockIcon,
};
const local: BuiltIn = {
  id: "local-settings",
  label: msg`Local settings`,
  icon: GearIcon,
};
// Keep existing Settings links and history entries working.
export const mobileSection: BuiltIn = {
  id: "buzz.pairing/mobile",
  label: nativeBuilderlab() ? msg`Mobile app` : msg`Pair mobile`,
  icon: DeviceMobileIcon,
};
// Keep frequent destinations first, regardless of plugin activation order.
// Other community contributions stay together before pairing.
const communityOrder: Readonly<Record<string, number>> = {
  "buzz.emoji/custom-emoji": 1,
};
const builtIn = new Set(
  [
    profile,
    mobileSection,
    identity,
    security,
    local,
    departure,
    plugins,
    ...app,
    ...(developerMode ? [developer] : []),
  ].map(({ id }) => id),
);

/** Host-owned sections; any other section is a plugin card contribution key. */
export const isBuiltInSettingsSection = (id: string) => builtIn.has(id);

export function settingsSections(
  cards: readonly Contribution<SettingsCard>[],
  community: Community | undefined,
  i18n?: I18n,
) {
  const translated = (descriptor: MessageDescriptor) => ({
    label: i18n ? i18n._(descriptor) : (descriptor.message ?? descriptor.id),
    lang: i18n?.locale ?? sourceLocale,
  });
  const label = (item: BuiltIn): SettingsSection => ({
    ...item,
    ...translated(item.label),
  });
  const section = (
    card: Contribution<SettingsCard>,
    icon?: typeof UserIcon,
  ): SettingsSection => {
    const resolvedIcon = card.icon ?? icon;
    return {
      id: card.key,
      // Plugin copy must not inherit the language of a translated group.
      label: card.title,
      lang: sourceLocale,
      ...(resolvedIcon ? { icon: resolvedIcon } : {}),
    };
  };
  const administration = community
    ? cards
        .filter((card) => card.section === "administration")
        .map((card) => section(card, UsersIcon))
    : [];
  const groups: SettingsGroup[] = [
    ...(community
      ? [
          {
            id: "community",
            ...translated(msg`Community`),
            sections: [
              label(profile),
              label(local),
              ...[
                ...cards
                  .filter((card) => !card.group && !card.section)
                  .map((card) => section(card, ChatCircleIcon)),
              ].sort(
                (a, b) =>
                  (communityOrder[a.id] ?? 2) - (communityOrder[b.id] ?? 2),
              ),
              label(mobileSection),
              label(departure),
            ],
          },
        ]
      : [
          // Personal space keeps the local default profile with the community
          // cards that supply their own address, such as Pair mobile.
          {
            id: "personal",
            ...translated(msg`Personal space`),
            sections: [
              label(profile),
              ...cards
                .filter((card) => card.personal && !card.group && !card.section)
                .map((card) => section(card, ChatCircleIcon)),
              label(mobileSection),
            ],
          },
        ]),
    ...(administration.length > 0
      ? [
          {
            id: "administration",
            ...translated(msg`Community admin`),
            sections: administration,
          },
        ]
      : []),
    {
      id: "app",
      ...translated(msg`Buzz`),
      sections: [
        label(identity),
        // Paired command-line tools exist only in the desktop app.
        ...(isTauri() ? [label(security)] : []),
        ...app.filter((item) => item.id !== "updates").map(label),
        ...cards
          .filter((card) => card.group === "App")
          .map((card) => section(card)),
        ...app.filter((item) => item.id === "updates").map(label),
        ...(developerMode ? [label(developer)] : []),
      ],
    },
    {
      id: "plugins",
      ...translated(msg`Plugins`),
      sections: [
        label(plugins),
        ...cards
          .filter((card) => card.group === "Plugins")
          .map((card) => section(card))
          .sort((a, b) => a.label.localeCompare(b.label)),
      ],
    },
    ...[
      ...new Set(
        cards.flatMap((card) =>
          card.group && card.group !== "App" && card.group !== "Plugins"
            ? [card.group]
            : [],
        ),
      ),
    ].map((groupLabel) => ({
      id: `group:${groupLabel}`,
      label: groupLabel,
      lang: sourceLocale,
      sections: cards
        .filter((card) => card.group === groupLabel)
        .map((card) => section(card)),
    })),
  ];
  return {
    groups,
    sections: groups.flatMap((group) => group.sections),
    defaultSection: community ? "profile" : "appearance",
  };
}
