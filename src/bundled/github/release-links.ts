import { releaseAsset } from "./attachments";
import type { GitHubCli } from "./gh";

/** A release asset's signed link, which loads without a GitHub sign-in, or
 * undefined when GitHub has none for it. */
export type SignReleaseAsset = (source: string) => Promise<string | undefined>;

// Cap retention, but respect shorter JWTs and leave time for the image to load.
const TTL_MS = 30 * 60_000;
const EXPIRY_MARGIN_MS = 30_000;
const MAX_LINKS = 200;

const QUERY = `query($owner:String!,$name:String!,$tag:String!,$file:String!){
  repository(owner:$owner,name:$name){release(tagName:$tag){
    releaseAssets(first:1,name:$file){nodes{name url}}}}}`;

type Answer = {
  repository?: {
    release?: {
      releaseAssets?: {
        nodes?: ({ name?: unknown; url?: unknown } | null)[];
      } | null;
    } | null;
  } | null;
};

const signers = new WeakMap<GitHubCli, SignReleaseAsset>();

function cacheUntil(link: string): number {
  try {
    const payload = new URL(link).searchParams.get("jwt")?.split(".")[1];
    if (!payload) return 0;
    const { exp }: { exp?: unknown } = JSON.parse(
      atob(payload.replace(/-/g, "+").replace(/_/g, "/")),
    );
    if (typeof exp === "number" && Number.isFinite(exp))
      return Math.min(Date.now() + TTL_MS, exp * 1000 - EXPIRY_MARGIN_MS);
  } catch {}
  // Without a known expiry, use the link for this read but do not retain it.
  return 0;
}

/** Signs release asset links through `gh`, one read per asset while its
 * link lasts, shared by every body `gh` reads. */
export function releaseLinks(gh: GitHubCli): SignReleaseAsset {
  const found = signers.get(gh);
  if (found) return found;
  const links = new Map<
    string,
    { link: Promise<string | undefined>; expiresAt: number }
  >();
  const sign: SignReleaseAsset = (source) => {
    const asset = releaseAsset(source);
    if (!asset) return Promise.resolve(undefined);
    const cached = links.get(source);
    if (cached && Date.now() < cached.expiresAt) return cached.link;
    const link = gh<Answer>(QUERY, asset).then(
      (answer) => {
        const node = answer.repository?.release?.releaseAssets?.nodes?.[0];
        return node?.name === asset.file &&
          typeof node.url === "string" &&
          node.url.startsWith("https://")
          ? node.url
          : undefined;
      },
      () => undefined,
    );
    // Share an in-flight read until GitHub supplies the link and its expiry.
    const entry = { link, expiresAt: Number.POSITIVE_INFINITY };
    links.delete(source);
    links.set(source, entry);
    // Failed or already-expiring links are not kept for the next body read.
    void link.then((found) => {
      entry.expiresAt = found ? cacheUntil(found) : 0;
      if (entry.expiresAt <= Date.now() && links.get(source) === entry)
        links.delete(source);
    });
    if (links.size > MAX_LINKS)
      links.delete(links.keys().next().value ?? source);
    return link;
  };
  signers.set(gh, sign);
  return sign;
}
