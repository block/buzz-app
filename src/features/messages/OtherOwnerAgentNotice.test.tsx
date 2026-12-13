// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "../relay/contracts";
import type { ComposerSession } from "./composer-session";
import { OtherOwnerAgentNotice } from "./OtherOwnerAgentNotice";

afterEach(cleanup);

const viewer = "a".repeat(64);
const sam = "b".repeat(64);
const pat = "c".repeat(64);
const scout = "d".repeat(64);
const ownBot = "e".repeat(64);
const unattested = "f".repeat(64);

function makeSession(initial?: {
  owners?: ReadonlyMap<string, string>;
  profiles?: ReadonlyMap<string, Profile>;
}) {
  const listeners = new Set<() => void>();
  let owners = new Map(initial?.owners);
  let snapshot: ReadonlyMap<string, Profile> = new Map(initial?.profiles);
  const ensure = vi.fn(async () => {});
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const session = {
    viewer,
    names: undefined,
    profiles: {
      snapshot: () => snapshot,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      ensure,
      owner: (pubkey: string) => owners.get(pubkey),
    },
  } as unknown as Pick<ComposerSession, "viewer" | "profiles" | "names">;
  return {
    session,
    ensure,
    setProfiles(next: ReadonlyMap<string, Profile>) {
      snapshot = next;
      notify();
    },
    setOwners(next: ReadonlyMap<string, string>) {
      owners = new Map(next);
      notify();
    },
  };
}

describe("OtherOwnerAgentNotice", () => {
  it("names the attested owner for another person's agent and ignores own agents and people", () => {
    const h = makeSession({
      owners: new Map([
        [scout, sam],
        [ownBot, viewer],
      ]),
      profiles: new Map([[sam, { name: "Sam" }]]),
    });

    render(
      <OtherOwnerAgentNotice
        session={h.session}
        people={[
          { pubkey: scout, name: "Scout" },
          { pubkey: scout, name: "Scout" },
          { pubkey: ownBot, name: "OwnBot" },
          { pubkey: pat, name: "Pat" },
          { pubkey: unattested, name: "Mystery" },
        ]}
      />,
    );

    const notice = screen.getByRole("status", {
      name: "Agents owned by others",
    });
    expect(notice).toHaveTextContent(
      "Scout is managed by Sam and won't respond to your mention.",
    );
    expect(notice.querySelectorAll("[data-other-owner-agent]")).toHaveLength(1);
    expect(notice).not.toHaveTextContent("OwnBot");
    expect(notice).not.toHaveTextContent("Pat");
    expect(notice).not.toHaveTextContent("Mystery");
  });

  it("renders nothing when only people or the viewer's own agents are tagged", () => {
    const h = makeSession({
      owners: new Map([[ownBot, viewer]]),
    });

    const { container } = render(
      <OtherOwnerAgentNotice
        session={h.session}
        people={[
          { pubkey: ownBot, name: "OwnBot" },
          { pubkey: pat, name: "Pat" },
        ]}
      />,
    );

    expect(container).toBeEmptyDOMElement();
    expect(h.ensure).not.toHaveBeenCalled();
  });

  it("falls back until the owner's profile loads, then updates in place", () => {
    const h = makeSession({
      owners: new Map([[scout, sam]]),
      profiles: new Map([[sam, { name: "sam1234", nameIsFallback: true }]]),
    });

    render(
      <OtherOwnerAgentNotice
        session={h.session}
        people={[{ pubkey: scout, name: "Scout" }]}
      />,
    );

    const notice = screen.getByRole("status", {
      name: "Agents owned by others",
    });
    expect(notice).toHaveTextContent(
      "Scout is managed by someone else and won't respond to your mention.",
    );
    expect(h.ensure).toHaveBeenCalledWith([sam], "background");

    act(() => {
      h.setProfiles(new Map([[sam, { name: "Sam" }]]));
    });
    expect(notice).toHaveTextContent(
      "Scout is managed by Sam and won't respond to your mention.",
    );
  });

  it("appears as soon as owner attestation settles", () => {
    const h = makeSession({
      profiles: new Map([[sam, { name: "Sam" }]]),
    });

    render(
      <OtherOwnerAgentNotice
        session={h.session}
        people={[{ pubkey: scout, name: "Scout" }]}
      />,
    );

    expect(
      screen.queryByRole("status", { name: "Agents owned by others" }),
    ).toBeNull();

    act(() => {
      h.setOwners(new Map([[scout, sam]]));
    });

    expect(
      screen.getByRole("status", { name: "Agents owned by others" }),
    ).toHaveTextContent(
      "Scout is managed by Sam and won't respond to your mention.",
    );
  });
});
