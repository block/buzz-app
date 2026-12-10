import { IconButton } from "../../shared/design-system/ui/IconButton";
import { useSyncExternalStore } from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
} from "../../shared/design-system/icons/index";
import type { Navigation } from "../../features/navigation/controller";
import type { NavigationControlsService } from "../../features/navigation/controls";
import {
  ContributionBoundary,
  contributionKey,
} from "../../features/conversation/ContributionBoundary";

export function NavigationControls({
  navigation,
  controls,
}: {
  navigation: Navigation;
  controls: NavigationControlsService;
}) {
  const state = useSyncExternalStore(navigation.subscribe, navigation.snapshot);
  const entries = useSyncExternalStore(controls.subscribe, controls.snapshot);
  return (
    <nav
      className="flex shrink-0 items-center gap-0"
      aria-label="Navigation history"
    >
      <IconButton
        hint="familiar"
        type="button"
        variant="ghost"
        aria-label="Go back"
        title="Go back"
        disabled={!state.canGoBack}
        onClick={navigation.back}
        icon={<ArrowLeftIcon size={16} aria-hidden="true" />}
      />
      <IconButton
        hint="familiar"
        type="button"
        variant="ghost"
        aria-label="Go forward"
        title="Go forward"
        disabled={!state.canGoForward}
        onClick={navigation.forward}
        icon={<ArrowRightIcon size={16} aria-hidden="true" />}
      />
      {entries.map((entry) => (
        <ContributionBoundary key={contributionKey(entry)} fallback={null}>
          <entry.component />
        </ContributionBoundary>
      ))}
    </nav>
  );
}
