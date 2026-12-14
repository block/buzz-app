// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { render, workspaceFixture, advance, gate } from "./ui-testing";
import { act, fireEvent, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { expect, it, vi } from "vitest";
import { docKey, MAX_DOC_BYTES } from "./model";
import type { RelaySession } from "../../features/relay/session";
import { setDefaultAgent } from "../../features/solo/default-agent";
import { NewDocDocument, type NewDraft } from "./NewDocDocument";

async function fixture(
  initial: Partial<NewDraft> = {},
  sessionForWorkspace?: (session: RelaySession) => RelaySession,
) {
  const f = await workspaceFixture(undefined, sessionForWorkspace);
  const { workspace } = f;
  const realCreate = workspace.create;
  const create = vi.spyOn(workspace, "create");
  const onCreated = vi.fn();
  const onDraftChange = vi.fn();
  const props = {
    workspace,
    active: true,
    initial: {
      id: crypto.randomUUID(),
      title: "",
      markdown: "",
      ...initial,
    },
    onCreated,
    onDraftChange,
  };
  vi.useFakeTimers();
  const view = render(
    <StrictMode>
      <NewDocDocument {...props} />
    </StrictMode>,
  );
  return {
    ...f,
    workspace,
    create,
    realCreate,
    onCreated,
    onDraftChange,
    async finishCreate() {
      await act(async () => {
        await create.mock.results.at(-1)?.value;
      });
    },
    props,
    view,
    title: screen.getByRole("textbox", { name: "Title" }),
  };
}

it("opens a fresh editor without allocating storage, then auto-saves after idle", async () => {
  const f = await fixture();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Share doc" })).toBeNull();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  await advance(16);
  expect(f.title).toHaveFocus();
  expect(screen.getByRole("textbox", { name: "Doc body" })).toBeVisible();
  await advance(15_000);
  expect(f.create).not.toHaveBeenCalled();
  fireEvent.change(f.title, { target: { value: "Final plan" } });
  await advance(1499);
  expect(f.create).not.toHaveBeenCalled();
  await advance(1);
  await f.finishCreate();
  expect(f.create).toHaveBeenCalledOnce();
  expect(f.create.mock.calls[0]?.[0]).toMatchObject({
    title: "Final plan",
    id: f.props.initial.id,
  });
  expect(f.onCreated).toHaveBeenCalledOnce();
  expect(f.onDraftChange).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: "Final plan" }),
  );
});

it("auto-saves body-only docs with an untitled fallback", async () => {
  const f = await fixture({ markdown: "First thought" });
  fireEvent.click(screen.getByRole("button", { name: "Doc actions" }));
  await advance(0);
  expect(
    screen.getByRole("menuitem", { name: "Markdown source" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("menuitem", { name: "Revision history" }),
  ).toBeNull();
  expect(f.create).not.toHaveBeenCalled();
  await advance(1500);
  await f.finishCreate();
  expect(f.create.mock.calls[0]?.[0]).toMatchObject({
    title: "Untitled doc",
    markdown: "First thought",
  });
});

it("waits for an oversized new draft to fit before creating it", async () => {
  const f = await fixture({ markdown: "x".repeat(MAX_DOC_BYTES + 1) });
  expect(screen.getByRole("status")).toHaveTextContent("Save paused");
  await advance(1500);
  expect(f.create).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Doc actions" }));
  await advance(0);
  fireEvent.click(screen.getByRole("menuitem", { name: "Markdown source" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Markdown" }), {
    target: { value: "Shortened draft" },
  });
  await advance(1500);
  await f.finishCreate();
  expect(f.create).toHaveBeenCalledOnce();
  expect(f.onCreated).toHaveBeenCalledOnce();
});

it("disables retry while a failed new draft is oversized", async () => {
  const f = await fixture({ markdown: "First thought" });
  f.create.mockRejectedValueOnce(new Error("Relay unavailable"));
  await advance(1500);
  const retry = screen.getByRole("button", { name: "Retry save" });
  expect(retry).toBeEnabled();

  fireEvent.click(screen.getByRole("button", { name: "Doc actions" }));
  await advance(0);
  fireEvent.click(screen.getByRole("menuitem", { name: "Markdown source" }));
  const source = screen.getByRole("textbox", { name: "Markdown" });
  fireEvent.change(source, {
    target: { value: "x".repeat(MAX_DOC_BYTES + 1) },
  });
  expect(retry).toBeDisabled();

  fireEvent.change(source, { target: { value: "Shortened draft" } });
  expect(retry).toBeEnabled();
  fireEvent.click(retry);
  await f.finishCreate();
  expect(f.create).toHaveBeenCalledTimes(2);
  expect(f.onCreated).toHaveBeenCalledOnce();
});

it("requests uncached media before a new doc has a channel", async () => {
  const relayImage = `https://docs.example.test/media/${"a".repeat(64)}.png`;
  const proxy = "https://proxy.example.test/image.png";
  const f = await fixture(
    { markdown: `![Diagram](${relayImage})` },
    (session) => ({
      ...session,
      media: (url, _size, channel) =>
        url === relayImage && channel === null ? proxy : undefined,
    }),
  );
  expect(screen.getByRole("img", { name: "Diagram" })).toHaveAttribute(
    "src",
    proxy,
  );
  expect(f.create).not.toHaveBeenCalled();
});

it.each(["typing", "composition"])(
  "defers first-save handoff through %s and retains selection",
  async (input) => {
    const f = await fixture({ title: "First title" });
    const pending = gate();
    f.create.mockImplementationOnce(async (...args) => {
      await pending.promise;
      return f.realCreate(...args);
    });
    try {
      await advance(1500);
      expect(f.create).toHaveBeenCalledOnce();
      if (input === "composition") fireEvent.compositionStart(f.title);
      fireEvent.change(f.title, { target: { value: "Newer title" } });
      f.title.focus();
      if (!(f.title instanceof HTMLTextAreaElement))
        throw new Error("Missing title field");
      f.title.setSelectionRange(2, 5);
      expect(f.title).toBeEnabled();
      pending.release();
      await f.finishCreate();
      expect(f.onCreated).not.toHaveBeenCalled();
      if (input === "composition") {
        await advance(15_000);
        expect(f.onCreated).not.toHaveBeenCalled();
        fireEvent.compositionEnd(f.title);
      }
      await advance(1000);
      fireEvent.change(f.title, { target: { value: "Still typing" } });
      f.title.setSelectionRange(2, 5);
      await advance(1499);
      expect(f.onCreated).not.toHaveBeenCalled();
      expect(f.title).toHaveFocus();
      await advance(1);
      expect(f.onCreated).toHaveBeenCalledOnce();
      const created = f.onCreated.mock.calls[0]?.[0];
      if (!created) throw new Error("Missing first-save handoff");
      const { doc, focus } = created;
      expect(f.workspace.drafts.get(docKey(doc))?.title).toBe("Still typing");
      expect(focus).toMatchObject({ target: "title", start: 2, end: 5 });
    } finally {
      pending.release();
    }
  },
);

it("pauses on an uncertain receipt and retries the original identity and payload", async () => {
  const f = await fixture({ title: "First title" });
  f.loseNextReceipt();
  await advance(1500);
  await act(async () => {
    await f.create.mock.results[0]?.value.catch(() => {});
  });
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Doc creation was not confirmed",
  );
  fireEvent.change(f.title, { target: { value: "Edited after failure" } });
  await advance(15_000);
  expect(f.create).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Retry save" }));
  await f.finishCreate();
  expect(f.create.mock.calls[1]?.[0]).toEqual(f.create.mock.calls[0]?.[0]);
  const doc = f.onCreated.mock.calls[0]?.[0]?.doc;
  expect(f.workspace.drafts.get(docKey(doc))?.title).toBe(
    "Edited after failure",
  );
  expect(f.heads.size).toBe(1);
});

it("retries a locally rejected first draft with corrected text and the same ID", async () => {
  const f = await fixture({ title: "x".repeat(513) });
  await advance(1500);
  await act(async () => {
    await f.create.mock.results[0]?.value.catch(() => {});
  });
  expect(screen.getByRole("alert")).toBeVisible();
  expect(f.channels.size).toBe(0);
  fireEvent.change(f.title, { target: { value: "Shorter title" } });
  fireEvent.click(screen.getByRole("button", { name: "Retry save" }));
  await f.finishCreate();
  expect(f.onCreated.mock.calls[0]?.[0]?.doc).toMatchObject({
    id: f.props.initial.id,
    title: "Shorter title",
  });
});

it("defers first save while a draft is hidden or the user is still typing", async () => {
  const f = await fixture();
  fireEvent.change(f.title, { target: { value: "Hidden draft" } });
  f.view.rerender(
    <StrictMode>
      <NewDocDocument {...f.props} active={false} />
    </StrictMode>,
  );
  await advance(15_000);
  expect(f.create).not.toHaveBeenCalled();
  f.view.rerender(
    <StrictMode>
      <NewDocDocument {...f.props} active />
    </StrictMode>,
  );
  const title = screen.getByRole("textbox", { name: "Title" });
  for (let index = 0; index < 12; index++) {
    fireEvent.change(title, { target: { value: `Plan ${index}` } });
    await advance(1000);
    expect(f.create).not.toHaveBeenCalled();
  }
  await advance(499);
  expect(f.create).not.toHaveBeenCalled();
  await advance(1);
  await f.finishCreate();
  expect(f.create).toHaveBeenCalledOnce();
  expect(f.create.mock.calls[0]?.[0].title).toBe("Plan 11");
});

it("cancels first-save authority when the creation surface unmounts", async () => {
  const f = await fixture({ title: "Scoped draft" });
  const pending = gate();
  f.create.mockImplementationOnce(async (input, signal) => {
    await pending.promise;
    signal?.throwIfAborted();
    return f.realCreate(input, signal);
  });
  try {
    await advance(1500);
    expect(f.create).toHaveBeenCalledOnce();
    f.view.unmount();
    expect(f.create.mock.calls[0]?.[1]?.aborted).toBe(true);
    pending.release();
    await act(async () => {
      await f.create.mock.results[0]?.value.catch(() => {});
    });
    expect(f.heads.size).toBe(0);
    expect(f.onCreated).not.toHaveBeenCalled();
  } finally {
    pending.release();
  }
});

it.each([
  [true, "guest"],
  [false, undefined],
])(
  "with Bestie can read my docs %s, a doc you create gives Bestie %s access",
  async (reads, role) => {
    localStorage.setItem("buzz-docs-agent-reads.v1", reads ? "on" : "off");
    const f = await fixture();
    setDefaultAgent(f.session.scope, f.carl.pubkey);
    await advance(100);
    fireEvent.change(f.title, { target: { value: "Plan" } });
    await advance(1500);
    await f.finishCreate();
    const doc = f.create.mock.results.at(-1)?.value;
    const channel = (await doc)?.channel;
    await vi.waitFor(() =>
      expect(f.channels.get(channel)?.roles[f.carl.pubkey]).toBe(role),
    );
    await advance(100);
    expect(f.channels.get(channel)?.roles[f.carl.pubkey]).toBe(role);
  },
);

it("gives no agent access when no Bestie is saved, even with agents to fall back on", async () => {
  const f = await fixture();
  fireEvent.change(f.title, { target: { value: "Plan" } });
  await advance(1500);
  await f.finishCreate();
  const channel = (await f.create.mock.results.at(-1)?.value)?.channel;
  await advance(500);
  const roles = f.channels.get(channel)?.roles ?? {};
  expect(roles[f.carl.pubkey]).toBeUndefined();
  expect(roles[f.ned.pubkey]).toBeUndefined();
});

it("grants nothing when the setting is turned off while the first save is in flight", async () => {
  const f = await fixture();
  setDefaultAgent(f.session.scope, f.carl.pubkey);
  const held = gate();
  f.create.mockImplementation(async (...args) => {
    await held.promise;
    return f.realCreate(...args);
  });
  fireEvent.change(f.title, { target: { value: "Plan" } });
  await advance(1500);
  act(() => void f.view.agentAccess.set(false));
  held.release();
  await f.finishCreate();
  const channel = (await f.create.mock.results.at(-1)?.value)?.channel;
  await advance(500);
  expect(f.channels.get(channel)?.roles[f.carl.pubkey]).toBeUndefined();
});

it("shares a doc with your saved Bestie only while the switch still holds at the write", async () => {
  let hold: Promise<void> | undefined;
  let resolving = 0;
  const f = await workspaceFixture(undefined, (session) => ({
    ...session,
    channels: {
      ...session.channels,
      async resolve(
        ...args: Parameters<NonNullable<typeof session.channels.resolve>>
      ) {
        resolving++;
        await hold;
        return session.channels.resolve?.(...args);
      },
    },
  }));
  const doc = f.seed("Plan", "Private", false),
    later = f.seed("Later", "Private", false);
  setDefaultAgent(f.session.scope, f.carl.pubkey);
  expect(await f.workspace.shareWithBestie(doc, () => true)).toMatchObject({
    status: "granted",
  });
  expect(f.channels.get(doc.channel)?.roles[f.carl.pubkey]).toBe("guest");

  let on = true;
  const held = gate();
  hold = held.promise;
  const before = resolving;
  const sharing = f.workspace.shareWithBestie(later, () => on);
  await vi.waitFor(() => expect(resolving).toBeGreaterThan(before));
  on = false;
  held.release();
  expect(await sharing).toMatchObject({ status: "off" });
  expect(f.channels.get(later.channel)?.roles[f.carl.pubkey]).toBeUndefined();
});
