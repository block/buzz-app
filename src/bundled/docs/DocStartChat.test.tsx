// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { gate, render, workspaceFixture } from "./ui-testing";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { Navigation } from "../../features/navigation/controller";
import { soloDraft } from "../../features/channel-navigation/routes";
import { setDefaultAgent } from "../../features/solo/default-agent";
import {
  linkedDraftKey,
  readLinkedChat,
} from "../../features/solo/linked-chat";
import { docUrl } from "./model";
import { DocDocument } from "./DocDocument";

function fakeNavigation() {
  let attempt = 0;
  const open = vi.fn<Navigation["open"]>(async () => {
    attempt++;
    return { status: "opened" };
  });
  const navigator = {
    ...({} as Navigation),
    open,
    snapshot: () =>
      ({ attempt: { id: `attempt-${attempt}` } }) as ReturnType<
        Navigation["snapshot"]
      >,
  };
  return {
    open,
    navigator,
    /** Another destination wins without going through this action. */
    elsewhere: () => {
      attempt++;
    },
  };
}

async function setup(
  agentsInDoc: boolean,
  before?: (f: Awaited<ReturnType<typeof workspaceFixture>>) => void,
) {
  const f = await workspaceFixture();
  const doc = f.seed("Plan", "Body", agentsInDoc);
  setDefaultAgent(f.session.scope, f.carl.pubkey);
  before?.(f);
  const { open, navigator, elsewhere } = fakeNavigation();
  render(
    <DocDocument
      address={doc}
      workspace={f.workspace}
      onOpen={vi.fn()}
      navigator={navigator}
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Doc actions" })).toBeEnabled(),
  );
  const user = userEvent.setup();
  const start = async () => {
    await user.click(screen.getByRole("button", { name: "Doc actions" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Start Solo chat" }),
    );
  };
  const opened = () => {
    const destination = open.mock.calls.at(-1)?.[0];
    const draft =
      destination?.kind === "page"
        ? soloDraft(destination.route?.params)
        : undefined;
    return {
      draft,
      source: readLinkedChat(
        f.session.scope,
        linkedDraftKey(draft?.linked ?? ""),
      ),
    };
  };
  return { f, doc, open, user, start, opened, elsewhere };
}

it("asks before letting Bestie read your doc, then starts a Solo chat with Bestie and the doc's link", async () => {
  const { f, doc, open, user, start, opened } = await setup(false);
  const roles = () => f.channels.get(doc.channel)?.roles ?? {};

  await start();
  let dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveTextContent(/read this doc\?/);
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(open).not.toHaveBeenCalled();
  expect(roles()[f.carl.pubkey]).toBeUndefined();

  await start();
  dialog = await screen.findByRole("alertdialog");
  await user.click(
    within(dialog).getByRole("button", { name: "Allow reading" }),
  );
  await waitFor(() => expect(open).toHaveBeenCalledOnce());
  expect(roles()[f.carl.pubkey]).toBe("guest");
  const { draft, source } = opened();
  expect(draft?.agent).toBe(f.carl.pubkey);
  expect(source).toEqual({
    channelId: doc.channel,
    link: docUrl(doc, f.origin),
  });
});

it("starts the chat at once when Bestie can already read the doc", async () => {
  const { f, open, start, opened } = await setup(true);
  await start();
  await waitFor(() => expect(open).toHaveBeenCalledOnce());
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(opened().draft?.agent).toBe(f.carl.pubkey);
});

it("tells a reader who can't share the doc that Bestie can't read it, and grants nothing", async () => {
  const { f, doc, open, user, start, opened } = await setup(false);
  const storage = f.channels.get(doc.channel);
  if (!storage) throw new Error("Missing doc storage");
  storage.roles = { [f.sam.pubkey]: "owner", [f.viewer.pubkey]: "guest" };

  await start();
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveTextContent(/can’t read this doc yet/);
  expect(
    within(dialog).queryByRole("button", { name: "Allow reading" }),
  ).toBeNull();
  await user.click(
    within(dialog).getByRole("button", { name: "Start chat anyway" }),
  );
  await waitFor(() => expect(open).toHaveBeenCalledOnce());
  expect(storage.roles[f.carl.pubkey]).toBeUndefined();
  expect(opened().source?.link).toBe(docUrl(doc, f.origin));
});

it.each([
  ["is labelled for another doc", "label"],
  ["holds another doc's head", "head"],
])("offers no grant when the doc's storage %s", async (_label, shape) => {
  const { f, doc, user, start } = await setup(false);
  if (shape === "label")
    f.channels
      .get(doc.channel)
      ?.labels.push(`buzz.docs.${crypto.randomUUID()}`);
  else {
    const other = f.seed("Other", "Unrelated", false);
    const head = f.heads.get(other.id);
    if (!head) throw new Error("Missing other head");
    f.heads.set(other.id, {
      ...head,
      tags: head.tags.map((tag) =>
        tag[0] === "h" ? ["h", doc.channel] : [...tag],
      ),
    });
  }
  await start();
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveTextContent(/can’t read this doc yet/);
  expect(
    within(dialog).queryByRole("button", { name: "Allow reading" }),
  ).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
});

it("leaves a newer destination alone when the access check finishes late", async () => {
  const { f, open, start, elsewhere } = await setup(true);
  const held = gate();
  const sharing = f.workspace.sharing;
  vi.spyOn(f.workspace, "sharing").mockImplementation(async (...args) => {
    await held.promise;
    return sharing(...args);
  });
  await start();
  await waitFor(() => expect(f.workspace.sharing).toHaveBeenCalledOnce());
  elsewhere();
  held.release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(open).not.toHaveBeenCalled();
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("waits for the agent list before offering a chat", async () => {
  await setup(true, (f) => f.unavailableInventory());
  await userEvent.click(screen.getByRole("button", { name: "Doc actions" }));
  expect(
    await screen.findByRole("menuitem", { name: "Start Solo chat" }),
  ).toHaveAttribute("aria-disabled", "true");
});
