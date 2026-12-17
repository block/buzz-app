import { managedBy } from "../../plugins/managed";
import type { ManagedPlugins, PluginInfo } from "../../plugins/types";
import type { PublisherMarketplaceListing } from "./publisher-catalog";

type Artifact = PublisherMarketplaceListing["artifact"];
export type InstalledPackage = {
  artifact: Artifact;
  installed: { url: string; sha256: string };
};

export function installedPackages<
  T extends Pick<PublisherMarketplaceListing, "artifact">,
>(
  plugins: readonly PluginInfo[],
  managed: ManagedPlugins | undefined,
  listings: readonly T[],
  checkPackages = true,
) {
  const releases = new Map<string, T | null>();
  for (const listing of listings) {
    const id = listing.artifact.id;
    releases.set(id, releases.has(id) ? null : listing);
  }
  const matched = new Map<string, T>();
  const updates = new Map<string, InstalledPackage>();
  const current = new Map<string, InstalledPackage>();
  let incomplete = false;
  for (const plugin of plugins) {
    const id = plugin.manifest.id;
    const source = plugin.updateSource;
    if (plugin.source !== "external" || !source || !("url" in source)) continue;
    const listing = releases.get(id);
    const artifact = listing?.artifact;
    // A matching ID alone must never redirect a private download to the catalog.
    // Accept the saved URL or its content-addressed sibling from the same publisher.
    const verified =
      artifact &&
      !plugin.error &&
      !plugin.publisher &&
      !plugin.hasSignature &&
      /^[0-9a-f]{64}$/.test(source.sha256) &&
      source.sha256 === plugin.revision &&
      (artifact.url === source.url ||
        (artifact.url.includes(artifact.sha256) &&
          artifact.url.replace(artifact.sha256, source.sha256) === source.url));
    // Managed releases can show the publisher's listing while policy alone
    // determines whether to offer an update.
    if (
      listing &&
      (verified ||
        (artifact?.url === source.url && artifact.sha256 === source.sha256))
    )
      matched.set(id, listing);
    if (!checkPackages || managedBy(managed, id)) continue;
    if (!verified) {
      incomplete = true;
      continue;
    }
    const destination = source.sha256 === artifact.sha256 ? current : updates;
    destination.set(id, { artifact, installed: source });
  }
  return { matched, updates, current, incomplete };
}
