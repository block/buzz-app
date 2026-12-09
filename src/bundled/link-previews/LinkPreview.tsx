import { useEffect, useLayoutEffect, useState } from "react";
import type { DraftLinkPreviewProps } from "../../features/conversation/contracts";
import { SmallCard } from "../../features/messages/SmallCard";
import { GlobeIcon } from "../../shared/design-system/icons";
import type { Loader, Page } from "./loader";
import { domainOf, splitHost } from "./safety";
import styles from "./LinkPreview.module.css";

/** The page's picture once it loads; the card shows the site mark until
 * then or when there is none. */
function useImage(loader: Loader, image: string | undefined) {
  const [src, setSrc] = useState(() =>
    image ? loader.peekImage(image) : null,
  );
  useEffect(() => {
    if (!image) {
      setSrc(null);
      return;
    }
    let live = true;
    setSrc(loader.peekImage(image));
    const lease = loader.image(image);
    void lease.src.then((blob) => live && setSrc(blob));
    return () => {
      live = false;
      lease.release();
    };
  }, [loader, image]);
  return image ? (src ?? undefined) : undefined;
}

/** Every card has the same height from its first frame, whether its page
 * is loading, read, or unreadable, so a preview never moves the reader. */
export function LinkPreview({
  url,
  open,
  dismiss,
  report,
  loader,
}: DraftLinkPreviewProps & { loader: Loader }) {
  const [page, setPage] = useState<Page | null | undefined>(() =>
    loader.peek(url),
  );
  useEffect(() => {
    let live = true;
    setPage(loader.peek(url));
    const lease = loader.page(url);
    void lease.value.then((found) => live && setPage(found));
    return () => {
      live = false;
      lease.release();
    };
  }, [loader, url]);
  // Before paint, so a card the host hides never flashes. A page with only a
  // title, as sign-in walls give, adds nothing the link doesn't say.
  useLayoutEffect(() => {
    report?.(
      page === undefined
        ? "loading"
        : page?.description || page?.image
          ? "found"
          : "empty",
    );
  }, [report, page]);
  const image = useImage(loader, page?.image);
  const domain = domainOf(url);
  const siteName =
    page?.siteName && page.siteName.toLowerCase() !== domain.toLowerCase()
      ? page.siteName
      : undefined;
  return (
    <SmallCard
      url={url}
      open={open}
      dismiss={dismiss}
      loading={page === undefined}
      image={image}
      icon={<GlobeIcon size={20} aria-hidden="true" />}
      title={
        page ? (
          page.title
        ) : (
          <span className={styles.fallback}>{bareUrl(url)}</span>
        )
      }
      caption={
        <span className={styles.site}>
          {siteName && (
            <span className={styles.siteName}>
              <bdi>{siteName}</bdi>
              <span>{"\u00a0·\u00a0"}</span>
            </span>
          )}
          <Domain domain={domain} />
        </span>
      }
    />
  );
}

const bareUrl = (url: string) => url.replace(/^https:\/\//i, "");

function Domain({ domain }: { domain: string }) {
  const { subdomains, name, suffix } = splitHost(domain);
  return (
    <bdi className={styles.domain} dir="ltr" title={domain}>
      {subdomains && <span className={styles.subdomains}>{subdomains}</span>}
      <span className={styles.registered}>
        <span>{name}</span>
        <span>{suffix}</span>
      </span>
    </bdi>
  );
}
