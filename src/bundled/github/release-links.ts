import { releaseAsset } from "./attachments";
import type { GitHubCli } from "./gh";

/** A release asset's signed link, which loads without a GitHub sign-in, or
 * undefined when GitHub has none for it. */
export type SignReleaseAsset = (source: string) => Promise<string | undefined>;

// GitHub's signed links last about an hour; renew well before that.
const TTL_MS = 30 * 60_000;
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

/** Signs release asset links through `gh`, one read per asset while its
 * link lasts, shared by every body `gh` reads. */
export function releaseLinks(gh: GitHubCli): SignReleaseAsset {
  const found = signers.get(gh);
  if (found) return found;
  const links = new Map<
    string,
    { link: Promise<string | undefined>; at: number }
  >();
  const sign: SignReleaseAsset = (source) => {
    const asset = releaseAsset(source);
    if (!asset) return Promise.resolve(undefined);
    const cached = links.get(source);
    if (cached && Date.now() - cached.at < TTL_MS) return cached.link;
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
    const entry = { link, at: Date.now() };
    links.delete(source);
    links.set(source, entry);
    // A failed read is not kept, so the next body read tries again.
    void link.then((found) => {
      if (!found && links.get(source) === entry) links.delete(source);
    });
    if (links.size > MAX_LINKS)
      links.delete(links.keys().next().value ?? source);
    return link;
  };
  signers.set(gh, sign);
  return sign;
}
