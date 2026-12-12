import { useSyncExternalStore } from "react";
import { Header } from "../../shared/design-system/ui/Header";
import { SettingsGroup } from "../../shared/design-system/ui/SettingsGroup";
import { SwitchPreferenceRow } from "../../shared/design-system/ui/SwitchPreferenceRow";
import type {
  AgentAccessPreference,
  ImagePreference,
} from "./image-preference";

export function DocsSettings({
  preference,
  agentAccess,
  active,
}: {
  preference: ImagePreference;
  agentAccess: AgentAccessPreference;
  active(): boolean;
}) {
  const { loadExternal, error } = useSyncExternalStore(
    preference.subscribe,
    preference.snapshot,
  );
  const reads = useSyncExternalStore(
    agentAccess.subscribe,
    agentAccess.snapshot,
  );
  return (
    <section aria-label="Docs settings">
      <Header title="Docs" />
      <SettingsGroup>
        <SwitchPreferenceRow
          label="Load external images automatically"
          description="Load images hosted outside Buzz in all Docs."
          checked={loadExternal}
          onCheckedChange={(checked) => {
            if (active()) preference.set(checked);
          }}
          feedback={error && <span role="alert">{error}</span>}
        />
        <SwitchPreferenceRow
          label="Bestie can read my docs"
          description="On this device, docs you create add your Bestie as a viewer. Change it per doc with the Share button."
          checked={reads.on}
          onCheckedChange={(checked) => {
            if (active()) agentAccess.set(checked);
          }}
          feedback={reads.error && <span role="alert">{reads.error}</span>}
        />
      </SettingsGroup>
    </section>
  );
}
