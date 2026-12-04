import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useIsPresent } from "motion/react";
import { SidebarListPage } from "../../features/channel-navigation/SidebarListPage";
import { CaretLeftIcon } from "../../shared/design-system/icons";
import { NavigationSectionHeading } from "../../shared/design-system/ui/NavigationSection";
import { useScrollEdges } from "../../shared/design-system/ui/useScrollEdges";
import styles from "./Channels.module.css";

type SidebarSubnav = {
  card: string | undefined;
  rowOwner: string | undefined;
  rows: RefObject<HTMLElement | null>;
  show(card: string, opener: HTMLElement): void;
  back(): void;
  forget(card: string): void;
  finishExit(card: string): void;
  host: HTMLElement | null;
  setHost(host: HTMLElement | null): void;
};

const SidebarSubnavContext = createContext<SidebarSubnav | undefined>(
  undefined,
);
export const useSidebarSubnav = () => useContext(SidebarSubnavContext);

export function SidebarSubnavScope({
  list,
  children,
}: {
  list: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState<{
    card: string;
    opener: HTMLElement;
    leaving?: boolean;
  }>();
  const [host, setHost] = useState<HTMLElement | null>(null);
  const previousOpener = useRef<HTMLElement | undefined>(undefined);
  const rowOwner = opened?.card;
  const card = opened?.leaving ? undefined : rowOwner;
  const rows = useMemo<RefObject<HTMLElement | null>>(
    () => ({
      get current() {
        return (
          list.current?.querySelector<HTMLElement>(
            ":scope > [data-sidebar-list-content]",
          ) ?? null
        );
      },
    }),
    [list],
  );
  useLayoutEffect(() => {
    const content = rows.current;
    if (!content || !host) return;
    content.inert = !!card;
    const opener = previousOpener.current;
    previousOpener.current = card ? opened?.opener : undefined;
    if (
      !card &&
      opener &&
      (document.activeElement === document.body ||
        document.activeElement?.closest("[data-sidebar-page]"))
    ) {
      const target =
        opener.isConnected && !opener.closest("[hidden], [inert]")
          ? opener
          : content.querySelector<HTMLElement>(
              "[data-sidebar-section] details > summary",
            );
      target?.focus({ preventScroll: true });
    }
    return () => {
      content.inert = false;
    };
  }, [card, opened, rows, host]);
  const forget = useCallback(
    (gone: string) =>
      setOpened((current) => (current?.card === gone ? undefined : current)),
    [],
  );
  const finishExit = useCallback(
    (gone: string) =>
      setOpened((current) =>
        current?.card === gone && current.leaving ? undefined : current,
      ),
    [],
  );
  const value = useMemo<SidebarSubnav>(
    () => ({
      card,
      rowOwner,
      rows,
      host,
      setHost,
      show: (card, opener) => {
        setOpened((current) =>
          !current || (current.leaving && current.card === card)
            ? { card, opener }
            : current,
        );
      },
      back: () =>
        setOpened((current) => current && { ...current, leaving: true }),
      forget,
      finishExit,
    }),
    [card, rowOwner, rows, host, forget, finishExit],
  );
  return <SidebarSubnavContext value={value}>{children}</SidebarSubnavContext>;
}

export function SidebarSubnavHost() {
  const subnav = useSidebarSubnav();
  return subnav ? (
    <div ref={subnav.setHost} className={styles.subnavHost} />
  ) : null;
}

export function SidebarSectionSubnav({
  card,
  title,
  label,
  actions,
  editor,
  children,
}: {
  card: string;
  title: string;
  label: ReactNode;
  actions: ReactNode;
  editor?: ReactNode;
  children: ReactNode;
}) {
  const subnav = useSidebarSubnav();
  const forget = subnav?.forget;
  useLayoutEffect(() => () => forget?.(card), [card, forget]);
  if (!subnav?.host) return null;
  return createPortal(
    <SidebarListPage
      id={subnav.card === card ? card : undefined}
      list={subnav.rows}
      onBack={subnav.back}
      onExitComplete={() => subnav.finishExit(card)}
    >
      <CardPage
        card={card}
        title={title}
        label={label}
        actions={actions}
        editor={editor}
        back={subnav.back}
      >
        {children}
      </CardPage>
    </SidebarListPage>,
    subnav.host,
  );
}

function CardPage({
  card,
  title,
  label,
  actions,
  editor,
  back,
  children,
}: {
  card: string;
  title: string;
  label: ReactNode;
  actions: ReactNode;
  editor: ReactNode;
  back(): void;
  children: ReactNode;
}) {
  const backButton = useRef<HTMLButtonElement>(null);
  const edges = useScrollEdges("block");
  const present = useIsPresent();
  useLayoutEffect(() => {
    if (present) backButton.current?.focus({ preventScroll: true });
  }, [present]);
  return (
    <section
      className={`${styles.channelSection} ${styles.cardPage}`}
      aria-label={title}
      data-sidebar-card=""
      data-sidebar-section={card}
    >
      <NavigationSectionHeading
        disclosure
        actions={present ? actions : undefined}
      >
        <button
          ref={backButton}
          data-sidebar-subnav-back=""
          type="button"
          className={styles.subnavBack}
          aria-label={`Back from ${title}`}
          onClick={back}
        >
          <CaretLeftIcon strokeWidth={2.5} size={15} aria-hidden="true" />
          {editor ? null : label}
        </button>
        {present && editor}
      </NavigationSectionHeading>
      <div
        ref={edges}
        className={styles.cardPageRows}
        data-scroll-fade="scrolled"
      >
        {children}
      </div>
    </section>
  );
}
