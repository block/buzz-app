import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { MessageComposer } from "../../../features/messages/MessageComposer";
import { Select } from "../../../shared/design-system/ui/Select";
import { useComposerFixture } from "./fixture";

const CONTEXTS = [
  {
    group: "Channel",
    value: "channel-start",
    label: msg`Channel · New message`,
    copy: "buzz-design",
    threadRootId: undefined,
  },
  {
    group: "Channel",
    value: "channel-reply",
    label: msg`Channel · Reply`,
    copy: "buzz-design",
    threadRootId: "preview-thread",
  },
  {
    group: "Chat",
    value: "session-reply",
    label: msg`Chat · Reply`,
    copy: "this chat",
    threadRootId: "preview-session",
  },
] as const;
const GROUPS = [
  { key: "Channel", label: msg`Channel` },
  { key: "Chat", label: msg`Chat` },
].map((group) => ({
  label: group.label,
  options: CONTEXTS.filter((context) => context.group === group.key),
}));

export function ComposerCopyPreview() {
  const { t } = useLingui();
  const [value, setValue] = useState<string>("channel-start");
  const context =
    CONTEXTS.find((candidate) => candidate.value === value) ?? CONTEXTS[0];
  const props = useComposerFixture({
    channelName: context.copy,
    ...(context.threadRootId ? { threadRootId: context.threadRootId } : {}),
  });
  return (
    <div className="product-specimen">
      <Select
        label={t`Preview context`}
        value={value}
        groups={GROUPS.map((group) => ({
          label: t(group.label),
          options: group.options.map((context) => ({
            value: context.value,
            label: t(context.label),
          })),
        }))}
        onValueChange={setValue}
      />
      <p className="text-body-sm text-subtle">
        {t`Try mentioning both people named Alice or both agents named Honey. Adding the second namesake reveals a short public key on both chips.`}
      </p>
      <div className="composer-playground-stage">
        <MessageComposer key={context.value} {...props} />
      </div>
    </div>
  );
}
