import { msg, plural } from "@lingui/core/macro";
import { type ComponentProps, createElement } from "react";
import { formatFullTimestamp, formatUsMonthDay } from "./datetime";
import { num, oneOf, pluginProps } from "./design-system/plugin-props";
import { i18n } from "../features/localization/service";

/** A date a week old or older; one outside the current year shows its year. */
const calendarDate = (unixSeconds: number, nowSeconds: number) => {
  const date = new Date(unixSeconds * 1000);
  return formatUsMonthDay(
    date,
    date.getFullYear() !== new Date(nowSeconds * 1000).getFullYear(),
  );
};

/** Buzz desktop's thread-summary recency ladder (dateFormatters.ts), plus the
 * year on a date outside the current year. */
export function relativeTimestamp(
  unixSeconds: number,
  nowSeconds = Date.now() / 1000,
) {
  const age = Math.max(0, nowSeconds - unixSeconds);
  if (age < 60) return i18n._(msg`just now`);
  // Plural-aware so ru-RU can fill its one/few/many/other forms in the catalog.
  if (age < 3600) {
    const minutes = Math.floor(age / 60);
    return plural(minutes, {
      one: "# minute ago",
      other: "# minutes ago",
    });
  }
  if (age < 86400) {
    const hours = Math.floor(age / 3600);
    return plural(hours, {
      one: "# hour ago",
      other: "# hours ago",
    });
  }
  if (age < 604800) {
    const days = Math.floor(age / 86400);
    return plural(days, {
      one: "# day ago",
      other: "# days ago",
    });
  }
  return i18n._(msg`on ${calendarDate(unixSeconds, nowSeconds)}`);
}

/** The same ladder abbreviated for cards too narrow for it, such as the
 * sidebar's activity previews: "now", "5m", "3h", "2d", then the date. */
export function shortRelativeTimestamp(
  unixSeconds: number,
  nowSeconds = Date.now() / 1000,
) {
  const age = Math.max(0, nowSeconds - unixSeconds);
  if (age < 60) return i18n._(msg`now`);
  if (age < 3600) return `${Math.floor(age / 60)}m`;
  if (age < 86400) return `${Math.floor(age / 3600)}h`;
  if (age < 604800) return `${Math.floor(age / 86400)}d`;
  return calendarDate(unixSeconds, nowSeconds);
}

/** A past moment on the recency ladder, with its full date and time on hover. */
export function RelativeTime({
  time,
  format = "long",
}: {
  /** Unix seconds. */
  time: number;
  /** `short` is the abbreviated ladder, for narrow cards. */
  format?: "long" | "short" | undefined;
}) {
  return createElement(
    "time",
    {
      dateTime: new Date(time * 1000).toISOString(),
      title: formatFullTimestamp(time),
    },
    format === "short" ? shortRelativeTimestamp(time) : relativeTimestamp(time),
  );
}

/** Without a valid `time` there is no moment to show; the control renders nothing. */
export const plugin = pluginProps<ComponentProps<typeof RelativeTime>>()({
  time: num.or(0),
  format: oneOf("long", "short").or("long"),
});
