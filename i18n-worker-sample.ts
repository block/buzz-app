import { msg, plural } from "@lingui/core/macro";
import { i18n } from "../../features/localization/service";

const minutes = 5;
const intervalText = "1 minute";
const label = "Minute";
const atom = "60";
const min = 0;
const max = 59;
const values = ["a", "b"];
const found = values.length;
const first = "send a message";
const second = "wait";
const rest = "send a message, wait";
const last = "call a webhook";
const triggerLabel = "When a message is posted";
const actionText = "send a message and wait";

const a = i18n._(msg`It is scheduled to run every ${intervalText}. Review the schedule before turning it on.`);
const b = i18n._(msg`It is scheduled to run every ${plural(minutes, { one: "# minute", other: "# minutes" })}. Review the schedule before turning it on.`);
const c = plural(minutes, { one: "# minute", other: "# minutes" });
const d = i18n._(msg`Paste a 5-field cron expression. Found ${plural(found, { one: "# field", other: "# fields" })}.`);
const e = i18n._(msg`${label} contains “${atom}”, which is not a supported value.`);
const f = i18n._(msg`${label} must be between ${min} and ${max}.`);
const g = i18n._(msg`${first} and ${second}`);
const h = i18n._(msg`${rest}, and ${last}`);
const i = i18n._(msg`${triggerLabel}, ${actionText}.`);
const j = i18n._(msg`This workflow may run often`);
console.log(a, b, c, d, e, f, g, h, i, j);
