// Self-contained external plugin. No runtime imports, assets or host grants.
export const inject = ["react", "relay", "notifications", "conversation"];

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;
  const ui = ctx.reflect.get("ui");
  const notifications = ctx.notifications;
  if (
    typeof notifications.soundSelector !== "function" ||
    typeof notifications.soundNames !== "function" ||
    typeof notifications.previewSound !== "function" ||
    !ui?.Select ||
    typeof ctx.conversation.registerDetailsRow !== "function" ||
    !ui.Button
  ) {
    throw new Error(
      "Conversation sounds needs a Buzz build with the notification sound-selector API, conversation details rows and shared controls.",
    );
  }
  const names = notifications.soundNames();
  const prefix = "local.conversation-sounds.v1:";
  const unsaved = new Map();
  const problems = new Map();
  const listeners = new Set();
  let revision = 0;
  let running = true;
  const changed = () => {
    revision++;
    for (const listener of listeners) listener();
  };
  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const keyFor = (viewer, origin, channelId) =>
    prefix + JSON.stringify([viewer, origin, channelId]);
  function read(key) {
    if (unsaved.has(key))
      return { value: unsaved.get(key), error: problems.get(key) };
    try {
      const stored = localStorage.getItem(key);
      return {
        value: names.includes(stored) ? stored : "default",
        error: null,
      };
    } catch {
      return {
        value: "default",
        error:
          "Could not read saved choices on this device. Try reloading saved choices.",
      };
    }
  }
  function save(key, value) {
    unsaved.set(key, value);
    try {
      if (value === "default") localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      unsaved.delete(key);
      problems.delete(key);
    } catch {
      problems.set(
        key,
        "This choice is active for this session, but could not be saved on this device.",
      );
    }
    changed();
  }
  notifications.soundSelector({
    id: "conversation",
    select({ target }) {
      if (!running || target.kind !== "conversation" || !target.scope)
        return undefined;
      const { viewer, communityOrigin } = target.scope;
      // Host delivery owns access, eligibility, mute, Sound and OS permission.
      const value = read(
        keyFor(viewer, communityOrigin, target.channelId),
      ).value;
      return names.includes(value) ? value : undefined;
    },
  });
  ctx.effect(() => {
    const storage = (event) => {
      if (
        event.storageArea === localStorage &&
        (event.key === null || event.key.startsWith(prefix))
      )
        changed();
    };
    window.addEventListener("storage", storage);
    return () => {
      running = false;
      window.removeEventListener("storage", storage);
      listeners.clear();
      unsaved.clear();
      problems.clear();
    };
  });

  const eligible = (row, viewer) =>
    row &&
    !row.archived &&
    !row.huddle &&
    row.channelType !== "system" &&
    row.members?.includes(viewer);

  function Choices({ owner, channelId }) {
    React.useSyncExternalStore(subscribe, () => revision);
    const channels = owner.session.channels;
    const list = React.useSyncExternalStore(
      channels.subscribeList,
      channels.list,
    );
    const row = list.channels.find(
      (row) => row.id === channelId && eligible(row, owner.viewer),
    );
    const key = keyFor(owner.viewer, owner.origin, channelId);
    const choice = read(key);
    const mounted = React.useRef(false);
    const stopPreview = React.useRef(() => {});
    React.useEffect(() => {
      mounted.current = true;
      return () => {
        mounted.current = false;
        stopPreview.current();
      };
    }, [owner.session]);
    React.useEffect(() => {
      if (!row) stopPreview.current();
    }, [row]);
    const isCurrent = () => {
      const latest = ctx.relay.snapshot();
      return (
        running &&
        mounted.current &&
        latest.viewer === owner.viewer &&
        latest.origin === owner.origin &&
        latest.session === owner.session &&
        latest.session.channels
          .list()
          .channels.some(
            (row) => row.id === channelId && eligible(row, owner.viewer),
          )
      );
    };
    if (!row) return null;
    const isChannel =
      row.channelType === "stream" || row.channelType === "forum";
    return h(
      React.Fragment,
      null,
      h(ui.Select, {
        label: isChannel ? "Custom channel sound" : "Notification sound",
        variant: "preference",
        value: choice.value,
        description:
          "All notifications here, including mentions and thread replies. Choose a sound to preview; only your sounds on this device change.",
        options: [
          {
            value: "default",
            label: "Use default",
            description: "Follow your existing notification sound defaults.",
          },
          ...names.map((name) => ({ value: name, label: name })),
        ],
        onValueChange: (value) => {
          if (!isCurrent() || (value !== "default" && !names.includes(value)))
            return;
          stopPreview.current();
          save(key, value);
          if (names.includes(value))
            stopPreview.current = notifications.previewSound(value);
        },
      }),
      choice.error
        ? h(
            "div",
            null,
            h("p", { role: "alert" }, choice.error),
            unsaved.has(key) &&
              h(
                ui.Button,
                {
                  onClick: () => {
                    if (isCurrent()) save(key, choice.value);
                  },
                },
                "Retry saving",
              ),
            h(
              ui.Button,
              {
                onClick: () => {
                  if (!isCurrent()) return;
                  stopPreview.current();
                  unsaved.delete(key);
                  problems.delete(key);
                  changed();
                },
              },
              "Reload saved choices",
            ),
          )
        : null,
    );
  }
  ctx.conversation.registerDetailsRow({
    id: "sounds",
    title: "Conversation sounds",
    component: function ConversationSounds({ session, channelId }) {
      const owner = React.useSyncExternalStore(
        ctx.relay.subscribe,
        ctx.relay.snapshot,
      );
      return owner.viewer && owner.origin && owner.session === session
        ? h(Choices, {
            key: JSON.stringify([owner.viewer, owner.origin, channelId]),
            owner,
            channelId,
          })
        : null;
    },
  });
}
