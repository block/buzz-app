import { memo, useContext, useState } from "react";
import { DraggableChannel } from "../../features/channel-navigation/ChannelSidebarDnd";
import { BookmarkTitleDialog } from "../../features/messages/BookmarkTitleDialog";
import type { RelaySession } from "../../features/relay/session";
import type { SidebarGroups } from "../../features/relay/sidebar-preferences";
import {
  BookmarkIcon,
  BookmarkOffIcon,
  ChatCircleIcon,
  DotsThreeIcon,
  FolderSimpleIcon,
  PencilSimpleIcon,
} from "../../shared/design-system/icons/index";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import {
  MenuGroup,
  MenuGroupLabel,
  MenuIcon,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRoot,
  MenuSeparator,
  MenuSubmenu,
  MenuSubmenuPopup,
  MenuSubmenuTrigger,
  MenuTrigger,
} from "../../shared/design-system/ui/Menu";
import { NavigationItem } from "../../shared/design-system/ui/NavigationItem";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import { Tooltip } from "../../shared/design-system/ui/Tooltip";
import { FadingLabel } from "./FadingLabel";
import { SidebarCardDisplayContext } from "./SidebarCardDisplay";
import { SidebarGroupIcon } from "./SidebarGroupIcon";
import {
  BOOKMARK_DRAG_PREFIX,
  bookmarkHome,
  bookmarkRowKind,
  type BookmarkSidebarRow,
} from "./thread-bookmark-rows";
import styles from "./Channels.module.css";
import rowStyles from "./ChannelSidebarRow.module.css";

/**
 * A bookmarked thread among the sidebar's channel rows: its title, with the
 * thread's own unread. Opening it shows the thread, as Activity does. Its
 * menu renames, files and removes the bookmark; the record keeps its place,
 * apart from channel placement.
 */
export const BookmarkSidebarItem = memo(function BookmarkSidebarItem({
  row,
  session,
  sectionKey,
  selected,
  workspaces,
  homeTitle,
  writable,
  onOpen,
}: {
  row: BookmarkSidebarRow;
  session: RelaySession;
  sectionKey: string;
  selected: boolean;
  workspaces: SidebarGroups["sections"];
  homeTitle: string;
  /** Filing waits on the sidebar preferences that name workspaces. */
  writable: boolean;
  onOpen(row: BookmarkSidebarRow): void;
}) {
  const { bookmark, channel } = row;
  const [renaming, setRenaming] = useState(false);
  const notify = useToastNotification();
  const store = session.threadBookmarks;
  const fail = (fallback: string) => (cause: unknown) =>
    notify(cause instanceof Error ? cause.message : fallback, "error");
  const file = (workspace: string | null) =>
    store
      ?.setWorkspace(bookmark.rootId, workspace)
      .catch(fail("Could not move the bookmark. Try again."));
  const home = bookmarkHome(channel);
  const current = sectionKey.startsWith("group:") ? sectionKey : home;
  const tiled = useContext(SidebarCardDisplayContext) === "icons";
  const unreadLabel = row.needsYou
    ? "Needs you"
    : row.unread
      ? "Unread replies"
      : undefined;
  const select = (
    <NavigationItem
      type="button"
      data-bookmark-id={bookmark.rootId}
      aria-current={selected ? "page" : undefined}
      onClick={() => onOpen(row)}
      selected={selected}
      variant={tiled ? "avatar" : "row"}
      label={
        <span className={rowStyles.nameContent}>
          {/* The icon is decorative; this names the row as a bookmark. */}
          <span className="sr-only">Bookmark: </span>
          <FadingLabel className={rowStyles.label}>
            {bookmark.title}
          </FadingLabel>
        </span>
      }
      icon={
        tiled ? (
          <span className={rowStyles.tile} aria-hidden="true">
            <BookmarkIcon size={16} />
          </span>
        ) : (
          <span className={rowStyles.iconSpace} data-channel-row-icon="">
            <BookmarkIcon size={16} aria-hidden="true" />
          </span>
        )
      }
      trailing={
        unreadLabel && (
          <span className={tiled ? rowStyles.tileBadge : rowStyles.badges}>
            <span
              className={styles.unreadState}
              data-bookmark-unread=""
              role="img"
              aria-label={unreadLabel}
            />
            {row.needsYou && (
              <span className={styles.needsYouDot} aria-hidden="true" />
            )}
          </span>
        )
      }
    />
  );
  const frame = (
    <DraggableChannel
      channelId={`${BOOKMARK_DRAG_PREFIX}${bookmark.rootId}`}
      sectionKey={sectionKey}
      rowKind={bookmarkRowKind(channel)}
    >
      {select}
    </DraggableChannel>
  );
  const dialog = renaming && store && (
    <BookmarkTitleDialog
      heading="Rename bookmark"
      submitLabel="Rename"
      initialTitle={bookmark.title}
      fallbackError="Could not rename the bookmark. Try again."
      save={(title) => store.rename(bookmark.rootId, title)}
      close={() => setRenaming(false)}
    />
  );
  if (tiled)
    return (
      <div
        className={rowStyles.tileRow}
        data-channel-sidebar-row=""
        data-ordinary={row.unread || undefined}
        data-selected={selected || undefined}
      >
        <Tooltip content={bookmark.title} hint="dock">
          <span className={rowStyles.tileTarget}>{frame}</span>
        </Tooltip>
        {dialog}
      </div>
    );
  return (
    <div
      className={rowStyles.row}
      data-channel-sidebar-row=""
      data-ordinary={row.unread || undefined}
      data-selected={selected || undefined}
      data-row-action="channel"
    >
      <div className={rowStyles.select}>{frame}</div>
      {store && (
        <MenuRoot>
          <MenuTrigger
            render={(props) => (
              <IconButton
                {...props}
                variant="bare"
                size="compact"
                aria-label={`${bookmark.title} actions`}
                data-channel-row-action=""
                icon={<DotsThreeIcon size={15} strokeWidth={2.5} />}
              />
            )}
          />
          <MenuPopup align="start">
            <MenuItem onClick={() => setRenaming(true)}>
              <MenuIcon>
                <PencilSimpleIcon size={14} />
              </MenuIcon>
              Rename…
            </MenuItem>
            <MenuSubmenu>
              <MenuSubmenuTrigger>
                <MenuIcon>
                  <FolderSimpleIcon size={14} />
                </MenuIcon>
                Move to…
              </MenuSubmenuTrigger>
              <MenuSubmenuPopup
                aria-label={`Move ${bookmark.title} to workspace`}
              >
                <MenuGroup>
                  <MenuGroupLabel>Move to…</MenuGroupLabel>
                </MenuGroup>
                <MenuRadioGroup
                  value={current}
                  onValueChange={(destination: string) => {
                    if (destination === current) return;
                    void file(
                      destination.startsWith("group:")
                        ? destination.slice("group:".length)
                        : null,
                    );
                  }}
                >
                  {workspaces.map((group) => (
                    <MenuRadioItem
                      key={group.id}
                      disabled={!writable}
                      value={`group:${group.id}`}
                    >
                      <MenuIcon>
                        {group.icon ? (
                          <SidebarGroupIcon
                            icon={group.icon}
                            session={session}
                          />
                        ) : (
                          <FolderSimpleIcon size={14} />
                        )}
                      </MenuIcon>
                      {group.name}
                    </MenuRadioItem>
                  ))}
                  <MenuRadioItem value={home} disabled={!writable}>
                    <MenuIcon>
                      <ChatCircleIcon size={14} />
                    </MenuIcon>
                    {homeTitle}
                  </MenuRadioItem>
                </MenuRadioGroup>
              </MenuSubmenuPopup>
            </MenuSubmenu>
            <MenuSeparator />
            <MenuItem
              onClick={() => {
                // Removing a bookmark leaves the thread's follow alone.
                void store
                  .remove(bookmark.rootId)
                  .catch(fail("Could not remove the bookmark. Try again."));
              }}
            >
              <MenuIcon>
                <BookmarkOffIcon size={14} />
              </MenuIcon>
              Remove bookmark
            </MenuItem>
          </MenuPopup>
        </MenuRoot>
      )}
      {dialog}
    </div>
  );
});
