// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { render, workspaceFixture } from "./ui-testing";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { Navigation } from "../../features/navigation/controller";
import { soloDraft } from "../../features/channel-navigation/routes";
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
  return { open, navigator };
}

it("opens a Solo draft holding the doc's link at once, granting nothing", async () => {
  const f = await workspaceFixture();
  const doc = f.seed("Plan", "Body", false);
  const { open, navigator } = fakeNavigation();
  render(
    <DocDocument
      address={doc}
      workspace={f.workspace}
      onOpen={vi.fn()}
      navigator={navigator}
    />,
  );
  const user = userEvent.setup();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Doc actions" })).toBeEnabled(),
  );
  await user.click(screen.getByRole("button", { name: "Doc actions" }));
  await user.click(
    await screen.findByRole("menuitem", { name: "Start Solo chat" }),
  );
  await waitFor(() => expect(open).toHaveBeenCalledOnce());
  expect(screen.queryByRole("alertdialog")).toBeNull();
  const destination = open.mock.calls[0]?.[0];
  const draft =
    destination?.kind === "page"
      ? soloDraft(destination.route?.params)
      : undefined;
  expect(draft?.agent).toBeUndefined();
  expect(
    readLinkedChat(f.session.scope, linkedDraftKey(draft?.linked ?? "")),
  ).toEqual({ channelId: doc.channel, link: docUrl(doc, f.origin) });
  expect(f.channels.get(doc.channel)?.roles[f.carl.pubkey]).toBeUndefined();
});

it("says which agents can open a doc, can be given it, or can't", async () => {
  const f = await workspaceFixture();
  const member = f.seed("Shared", "Body", true);
  const own = f.seed("Mine", "Body", false);
  const theirs = f.seed("Theirs", "Body", false);
  const storage = f.channels.get(theirs.channel);
  if (!storage) throw new Error("Missing doc storage");
  storage.roles = { [f.sam.pubkey]: "owner", [f.viewer.pubkey]: "guest" };
  const crowded = f.seed("Crowded", "Body", false);
  const other = f.seed("Other", "Body", false);
  const head = f.heads.get(other.id);
  if (!head) throw new Error("Missing other head");
  f.heads.set(other.id, {
    ...head,
    tags: head.tags.map((tag) =>
      tag[0] === "h" ? ["h", crowded.channel] : [...tag],
    ),
  });
  const access = (doc: typeof own) =>
    f.workspace.agentAccess(doc, f.carl.pubkey);
  expect(await access(member)).toBe("member");
  expect(await access(own)).toBe("grantable");
  expect(await access(theirs)).toBe("blocked");
  expect(await access(crowded)).toBe("blocked");
});

it("shares a doc with your own agent only while the switch still holds at the write", async () => {
  const f = await workspaceFixture();
  const doc = f.seed("Plan", "Body", false);
  const later = f.seed("Later", "Body", false);
  await f.workspace.shareWithAgent(doc, f.carl.pubkey, () => true);
  expect(f.channels.get(doc.channel)?.roles[f.carl.pubkey]).toBe("guest");
  // Already a member counts as shared, with nothing written.
  await f.workspace.shareWithAgent(doc, f.carl.pubkey, () => false);
  await expect(
    f.workspace.shareWithAgent(later, f.carl.pubkey, () => false),
  ).rejects.toThrow(/turned off/);
  expect(f.channels.get(later.channel)?.roles[f.carl.pubkey]).toBeUndefined();
  await expect(
    f.workspace.shareWithAgent(later, f.sam.pubkey, () => true),
  ).rejects.toThrow();
  expect(f.channels.get(later.channel)?.roles[f.sam.pubkey]).toBeUndefined();
});
