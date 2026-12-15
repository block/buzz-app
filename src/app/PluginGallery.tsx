import { useRef, useState } from "react";
import { bundledPluginScreenshots } from "../bundled/screenshots";
import { ImageViewerFrame } from "../features/messages/ImageViewer";
import { CaretLeftIcon, CaretRightIcon } from "../shared/design-system/icons";
import { IconButton } from "../shared/design-system/ui/IconButton";
import styles from "./Settings.module.css";

export function PluginGallery({ id, name }: { id: string; name: string }) {
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const shots = bundledPluginScreenshots(id);
  const shot = shots[index];
  if (!shot) return null;
  const count = shots.length;
  const move = (offset: number) =>
    setIndex((current) => (current + offset + count) % count);
  return (
    <section
      aria-label={`${name} screenshots`}
      className="grid min-w-0 gap-1"
      onKeyDown={(event) => {
        // The viewer is portalled out of Settings, but React still bubbles
        // Escape through both the plugin pane and the Settings dialog.
        if (!open || event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={`Enlarge screenshot: ${shot.caption}`}
        className="dark relative block w-full cursor-pointer overflow-hidden rounded-lg bg-transparent p-0"
        onClick={() => setOpen(true)}
      >
        <img
          key={shot.url}
          src={shot.url}
          alt=""
          width={960}
          height={600}
          className="block h-auto w-full"
        />
        <span className={styles.pluginScreenshotCaption}>{shot.caption}</span>
      </button>
      {count > 1 && (
        <div className="flex items-center justify-center gap-2">
          <IconButton
            size="compact"
            variant="ghost"
            aria-label="Previous screenshot"
            icon={<CaretLeftIcon size={16} />}
            onClick={() => move(-1)}
          />
          <span
            className="text-caption text-secondary"
            aria-live="polite"
            aria-atomic="true"
          >
            {index + 1} / {count}
            <span className="sr-only"> {shot.caption}</span>
          </span>
          <IconButton
            size="compact"
            variant="ghost"
            aria-label="Next screenshot"
            icon={<CaretRightIcon size={16} />}
            onClick={() => move(1)}
          />
        </div>
      )}
      {open && (
        <ImageViewerFrame
          url={shot.url}
          source={shot.url}
          name={shot.caption}
          restoreFocus={trigger}
          onClose={() => setOpen(false)}
        />
      )}
    </section>
  );
}
