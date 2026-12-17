import { useEffect, useState, useId, type ReactNode } from "react";
import { useClockPreference } from "../../shared/clock-preference";
import { profileTimeZone } from "../../features/profiles/local-time";
import { ProfileLocalTime } from "../../features/profiles/ProfileLocalTime";
import {
  AtIcon,
  GlobeIcon,
  ClockIcon,
  CopyIcon,
  CheckIcon,
} from "../../shared/design-system/icons";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import { writeClipboardText } from "../../shared/clipboard";
import styles from "./ProfileInfoBento.module.css";
import { InlineHeader } from "../../shared/design-system/ui/Header";

function CopyTile({
  label,
  value,
  icon,
}: {
  label: string;
  value: string;
  icon: ReactNode;
}) {
  const valueId = useId();
  const notify = useToastNotification();
  const [status, setStatus] = useState<"idle" | "copied" | "error">("idle");
  useEffect(() => {
    if (status !== "copied") return;
    const timer = setTimeout(() => setStatus("idle"), 1500);
    return () => clearTimeout(timer);
  }, [status]);
  return (
    <button
      type="button"
      className={`${styles.tile} ${styles.copyTile}`}
      aria-describedby={valueId}
      aria-label={`Copy ${label.toLowerCase()}`}
      onClick={() => {
        setStatus("idle");
        void writeClipboardText(value).then(
          () => {
            setStatus("copied");
            notify(`${label} copied`, "success");
          },
          () => setStatus("error"),
        );
      }}
    >
      <span className={styles.icon}>{icon}</span>
      <span className={styles.content}>
        <span className={styles.label}>
          <span className="text-body">{label}</span>
        </span>
        <span id={valueId} className={`${styles.value} text-body-sm`}>
          {value}
        </span>
      </span>
      <span className={styles.copyAction}>
        <span
          className={status === "error" ? "text-caption" : "sr-only"}
          role="status"
        >
          {status === "copied"
            ? "Copied"
            : status === "error"
              ? "Copy failed — try again"
              : "Copy"}
        </span>
        <span
          className={styles.copyGlyph}
          data-copied={status === "copied"}
          aria-hidden="true"
        >
          <CopyIcon size={16} />
          <CheckIcon size={16} />
        </span>
      </span>
    </button>
  );
}

export function ProfileTimeRows({
  timeZone,
}: {
  timeZone: string | undefined;
}) {
  const { localTimeDetails } = useClockPreference();
  const zone = profileTimeZone(timeZone);
  if (!zone) return null;
  return (
    <>
      {localTimeDetails && (
        <div className={styles.tile}>
          <span className={styles.icon} aria-hidden="true">
            <GlobeIcon size={24} />
          </span>
          <span className="sr-only">Time zone</span>
          <span className="text-body-sm">{zone.replaceAll("_", " ")}</span>
        </div>
      )}
      <div className={styles.tile}>
        <span className={styles.icon} aria-hidden="true">
          <ClockIcon size={24} />
        </span>
        <span className="sr-only">Local time</span>
        <ProfileLocalTime
          timeZone={zone}
          className="text-body-sm"
          inlineDetails
        />
      </div>
    </>
  );
}

export function ProfileInfoBento({
  username,
  about,
  timeZone,
}: {
  username: string | undefined;
  about: string | undefined;
  timeZone: string | undefined;
}) {
  if (!username && !about?.trim() && !profileTimeZone(timeZone)) return null;
  return (
    <section className={styles.grid} aria-label="Profile information">
      <section aria-label="About">
        <InlineHeader title="About" />
        {about?.trim() && <p className="text-body">{about}</p>}
        <div className={styles.aboutFacts}>
          {username && (
            <CopyTile
              label="Username"
              value={username.replace(/^@/, "")}
              icon={<AtIcon size={24} />}
            />
          )}
          <ProfileTimeRows timeZone={timeZone} />
        </div>
      </section>
    </section>
  );
}
