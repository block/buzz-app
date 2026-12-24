import { SidebarNavigation } from "../shared/design-system/ui/SidebarNavigation";
import { CommunityAddress } from "./CommunityAddress";
import { memo, useMemo, useSyncExternalStore } from "react";
import { NavigationItem } from "../shared/design-system/ui/NavigationItem";
import { NavigationSection } from "../shared/design-system/ui/NavigationSection";
import { ChatCircleIcon } from "../shared/design-system/icons";
import type { Communities } from "../features/communities/service";
import type { SettingsCards } from "../features/settings/service";
import { RecommendationCount } from "./RecommendationCount";
import { settingsSections, type SettingsSection } from "./settings-sections";
import { useLingui } from "@lingui/react/macro";

const MemoCommunityAddress = memo(CommunityAddress);

const SettingsSidebarItem = memo(function SettingsSidebarItem({
  id,
  label,
  lang,
  icon: Icon = ChatCircleIcon,
  selected,
  recommendations,
  onSection,
}: {
  id: string;
  label: string;
  lang?: string | undefined;
  icon?: SettingsSection["icon"];
  selected: boolean;
  recommendations: number;
  onSection: (section: string) => void;
}) {
  return (
    <NavigationItem
      label={label}
      lang={lang}
      icon={<Icon aria-hidden="true" size={18} />}
      selected={selected}
      {...(recommendations > 0
        ? { trailing: <RecommendationCount count={recommendations} /> }
        : {})}
      aria-current={selected ? "page" : undefined}
      onClick={() => onSection(id)}
    />
  );
});

export function SettingsSidebar({
  cards,
  communities,
  selected,
  recommendations = 0,
  onSection,
}: {
  cards: SettingsCards;
  communities: Communities;
  selected?: string;
  /** Managed plugin recommendations awaiting review. */
  recommendations?: number;
  onSection: (section: string) => void;
}) {
  const contributed = useSyncExternalStore(cards.subscribe, cards.snapshot);
  const client = useSyncExternalStore(
    communities.subscribe,
    communities.snapshot,
  );
  const selectedCommunity = client.memberships.find(
    (membership) => membership.id === client.selected,
  );
  const { i18n } = useLingui();
  const lang = i18n.locale;
  // biome-ignore lint/correctness/useExhaustiveDependencies: The shared i18n object is stable; its locale identifies the translation.
  const { groups, defaultSection } = useMemo(
    () => settingsSections(contributed, selectedCommunity, i18n),
    [contributed, selectedCommunity, i18n, lang],
  );
  const current = selected ?? defaultSection;

  return (
    <SidebarNavigation wrapSections>
      {selectedCommunity && (
        <NavigationSection>
          <MemoCommunityAddress
            communities={communities}
            community={selectedCommunity}
          />
        </NavigationSection>
      )}
      {groups.map((group) => (
        <NavigationSection key={group.id} label={group.label} lang={group.lang}>
          {group.sections.map(({ id, label, icon, lang: sectionLang }) => (
            <SettingsSidebarItem
              key={id}
              id={id}
              label={label}
              lang={sectionLang}
              icon={icon}
              selected={current === id}
              recommendations={id === "plugins" ? recommendations : 0}
              onSection={onSection}
            />
          ))}
        </NavigationSection>
      ))}
    </SidebarNavigation>
  );
}
