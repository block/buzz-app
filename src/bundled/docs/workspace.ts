import {
  isArtifactSummaryUnsupported,
  type ArtifactSummaryReader,
} from "../../features/relay/artifact-summaries";
import { attestedOwner } from "../../features/agents/owner-attestation";
import {
  memberAuthority,
  memberChangeConfirmed,
  type MemberAuthority,
  type MemberChange,
} from "../../features/channel-members/administration-protocol";
import type { ChannelDetailsCapability } from "../../features/relay/channel-details";
import type { RelaySession } from "../../features/relay/session";
import { hasEventProof, type RelayEvent } from "../../features/relay/events";
import { channelIdentity } from "../../features/relay/channel-labels";
import { channelJoinRole } from "../../features/relay/channel-details-protocol";
import {
  generalAccessPolicy,
  generalAccessValue,
} from "../../features/channels/general-access";
import { PublishRejected } from "../../features/relay/outbox";
import { createDocLinkTitles } from "./doc-link-titles";
import {
  DocConflict,
  DOC_BODY_PAGE,
  DOC_KIND,
  DOC_LABEL,
  DOC_PAGE,
  DOC_TYPE,
  PUBKEY,
  UUID,
  docAddress,
  docKey,
  docCardFromSummary,
  independentDocStorage,
  docTag,
  docTemplate,
  parseDoc,
  readDoc,
  readDocHistory,
  readDocHistorySummaries,
  readDocRevision,
  saveDoc,
  validateDraft,
  type Doc,
  type DocAddress,
  type DocCard,
  type DocDraft,
  type DocPublish,
  type DocRead,
} from "./model";

type Cursor = { until: number; before_id: string };
export type DocsPage<T extends DocCard = Doc> = {
  docs: T[];
  more: boolean;
  cursor?: Cursor | undefined;
};
type NewDoc = DocDraft & { id: string };
type CreatingAgent = {
  key: string;
  read: DocRead;
  publish: DocPublish;
};
/** How agents name general access and each member's access. */
export const GENERAL_ACCESS = ["private", "view-only", "edit"] as const;
export const MEMBER_ACCESS = ["read", "edit", "admin", "remove"] as const;
export const MAX_SHARE_MEMBERS = 20;
export type DocSharingChange = {
  general?: (typeof GENERAL_ACCESS)[number] | undefined;
  members?:
    | readonly { pubkey: string; access: (typeof MEMBER_ACCESS)[number] }[]
    | undefined;
};
export class DocCreationUnconfirmed extends Error {}

const documentLabel = (id: string) => `${DOC_LABEL}.${id}`;

// How much each access allows, to tell widening from narrowing.
const communityReach = (policy: Parameters<typeof generalAccessValue>[0]) =>
  ["private", "view-only", "public"].indexOf(generalAccessValue(policy));
const memberReach = (role: string | undefined) =>
  role === "guest"
    ? 1
    : role === "member" || role === "bot"
      ? 2
      : role === "admin" || role === "owner"
        ? 3
        : 0;
const communityAccess = (access: (typeof GENERAL_ACCESS)[number]) =>
  access === "edit" ? "public" : access;
const memberRole = (access: (typeof MEMBER_ACCESS)[number]) =>
  access === "read" ? "guest" : access === "admin" ? "admin" : "member";
const widensMember = (
  access: (typeof MEMBER_ACCESS)[number],
  previous: string | undefined,
) =>
  access !== "remove" &&
  memberReach(memberRole(access)) > memberReach(previous);

/** Feature-owned orchestration; the session and host retain all signing/access authority. */
export function createDocsWorkspace(session: RelaySession) {
  const lifetime = new AbortController();
  // Unsaved work belongs to this identity/session, never a URL or relay record.
  const drafts = new Map<
    string,
    {
      base: Doc;
      title: string;
      markdown: string;
      restoreFrom?: Doc;
      awaitingReceipt?: true;
      settlement?: Promise<Doc>;
    }
  >();
  const signal = (caller?: AbortSignal) =>
    AbortSignal.any([
      lifetime.signal,
      AbortSignal.timeout(30_000),
      ...(caller ? [caller] : []),
    ]);
  const snapshot = async (
    filters: Parameters<DocRead>[0],
    caller?: AbortSignal,
    priority?: "background",
  ) => {
    const active = signal(caller);
    const options = { signal: active, ...(priority ? { priority } : {}) };
    active.throwIfAborted();
    if (!session.snapshotRead)
      throw new Error("Connect to your community to use working docs.");
    let events: readonly RelayEvent[];
    try {
      events = await session.snapshotRead(filters, options);
    } catch (error) {
      // Initial signed roster discovery can invalidate a concurrent finite read.
      // Retry that read once under the new access epoch; caller cancellation,
      // timeouts and terminal relay refusals never authorize a retry.
      if (
        active.aborted ||
        !(error instanceof DOMException) ||
        error.name !== "AbortError"
      )
        throw error;
      events = await session.snapshotRead(filters, options);
    }
    active.throwIfAborted();
    return events;
  };
  const read: DocRead = snapshot;
  const publish = async (
    template: Parameters<DocPublish>[0],
    caller?: AbortSignal,
    onDelivery?: () => void,
  ) => {
    const active = signal(caller);
    const writer = session.configArtifactWriter;
    if (!writer)
      throw new Error("Saving working docs is unavailable on this connection.");
    const event = await writer.sign(
      {
        ...template,
        tags: template.tags.map((tag) => [...tag]),
        created_at: Math.floor(Date.now() / 1000),
      },
      active,
    );
    active.throwIfAborted();
    onDelivery?.();
    await writer.publish(event, active);
    active.throwIfAborted();
    return event;
  };
  async function resolve(address: DocAddress, caller?: AbortSignal) {
    docAddress(address);
    const active = signal(caller);
    await session.channels.resolve?.([address.channel], {
      signal: active,
      consistency: "strong",
    });
    active.throwIfAborted();
  }
  async function sharing(channel: string, caller?: AbortSignal) {
    if (!session.relayAuthor || !session.viewer)
      throw new Error("Connect to read doc sharing.");
    const relayAuthor = session.relayAuthor;
    const events = await snapshot(
      [39000, 39001, 39002].map((kind) => ({
        kinds: [kind],
        authors: [relayAuthor],
        "#d": [channel],
        limit: 1,
        consistency: "strong" as const,
      })),
      caller,
    );
    const authority = memberAuthority(
      events,
      channel,
      session.viewer,
      relayAuthor,
    );
    const metadata = events.find(
      (event) =>
        event.kind === 39000 &&
        event.pubkey === relayAuthor &&
        docTag(event, "d") === channel,
    );
    if (!metadata) throw new Error("Doc sharing is unavailable.");
    const identity = channelIdentity(metadata);
    return {
      authority,
      metadata,
      labels: identity.labels,
      type: identity.type,
      private: metadata.tags.some(
        (tag) => tag.length === 1 && tag[0] === "private",
      ),
    };
  }
  const authority = async (
    channel: string,
    caller?: AbortSignal,
  ): Promise<MemberAuthority> => (await sharing(channel, caller)).authority;
  const independent = (
    address: DocAddress,
    state: Awaited<ReturnType<typeof sharing>>,
  ) => independentDocStorage(address, state.metadata);
  // Required only to widen access. Anyone who joins a "Can edit" doc could add
  // another doc to its storage, which must never stop its owner from narrowing
  // access or removing people.
  async function singleDoc(address: DocAddress, caller?: AbortSignal) {
    const heads = await read(
      [
        {
          kinds: [DOC_KIND],
          "#h": [address.channel],
          limit: 2,
          consistency: "strong",
        },
      ],
      caller,
    );
    const [head] = heads;
    if (heads.length !== 1 || !head || docTag(head, "d") !== address.id)
      throw new Error(
        "This storage contains other docs. Create a separate working copy before sharing this doc.",
      );
  }
  const currentReach = (state: Awaited<ReturnType<typeof sharing>>) =>
    communityReach({
      visibility: state.private ? "private" : "public",
      joinRole: channelJoinRole(state.metadata),
    });
  function generalAccess(
    address: DocAddress,
    options: { requireOwner?: boolean } = {},
  ): ChannelDetailsCapability {
    const details = session.channelDetails;
    async function guard(channel: string, caller?: AbortSignal) {
      if (channel !== address.channel) throw new Error("Invalid doc channel.");
      await resolve(address, caller);
      const state = await sharing(channel, caller);
      if (!independent(address, state))
        throw new Error("This doc does not have independent sharing settings.");
      if (
        options.requireOwner &&
        state.authority.roles[session.viewer ?? ""] !== "owner"
      )
        throw new Error("Agents can share only docs their owner owns.");
      return state;
    }
    return {
      available: details.available,
      subscribe: details.subscribe,
      snapshot: details.snapshot,
      async load(channel, caller) {
        await guard(channel, caller);
        return details.load(channel, caller);
      },
      async save(base, draft, caller, active) {
        // An open doc states its admission; it never inherits one.
        if (draft.visibility !== "private" && !draft.joinRole)
          throw new Error("Choose view-only or edit access for the community.");
        const state = await guard(base.channelId, caller);
        if (communityReach(draft) > currentReach(state))
          await singleDoc(address, caller);
        return details.save(base, draft, caller, active);
      },
      async check(channel, caller) {
        await guard(channel, caller);
        return details.check(channel, caller);
      },
    };
  }
  /** The caller is one of the owner's current agents, by its own signed
   * attestation. */
  async function verifyOwnedAgent(key: string, caller?: AbortSignal) {
    if (!PUBKEY.test(key)) throw new Error("Choose a valid agent.");
    session.agentChoices.ensure(true, true);
    if (
      !session.agentChoices.snapshot().complete ||
      session.agentChoices.snapshot().pending
    )
      await session.agentChoices.refresh(true);
    signal(caller).throwIfAborted();
    const choices = session.agentChoices.snapshot();
    if (!choices.complete || choices.pending)
      throw new Error(
        "The owner's agent list is incomplete. Refresh it, then try again.",
      );
    if (!choices.selectable.some((agent) => agent.pubkey === key))
      throw new Error("This agent is unavailable.");
    const [profile] = await snapshot(
      [{ kinds: [0], authors: [key], limit: 1, consistency: "strong" }],
      caller,
    );
    if (
      !profile ||
      !hasEventProof(profile) ||
      (await attestedOwner(profile)) !== session.viewer
    )
      throw new Error("This caller’s ownership could not be verified.");
  }
  async function setMember(
    address: DocAddress,
    key: string,
    access: "read" | "edit" | "admin" | "remove",
    caller?: AbortSignal,
    options: {
      expectedRole?: MemberChange["expectedRole"];
      /** Checked right before publishing; false or a throw publishes nothing. */
      active?: () => boolean;
      requireOwner?: boolean;
      onPublish?: () => void;
      onNotPublished?: () => void;
    } = {},
  ) {
    if (!PUBKEY.test(key)) throw new Error("Choose a valid public key.");
    await resolve(address, caller);
    const state = await sharing(address.channel, caller);
    if (!independent(address, state))
      throw new Error("This doc does not use independent doc sharing.");
    const roles = state.authority;
    if (options.requireOwner && roles.roles[session.viewer ?? ""] !== "owner")
      throw new Error("Agents can share only docs their owner owns.");
    if (
      !roles.canManage ||
      key === session.viewer ||
      roles.roles[key] === "owner"
    )
      throw new Error("You cannot change this person’s doc access.");
    const previous = roles.roles[key];
    if (
      options.expectedRole !== undefined &&
      (options.expectedRole === "absent"
        ? !!previous
        : previous !== options.expectedRole)
    )
      throw new Error(
        "This person’s access changed. Refresh access before retrying.",
      );
    const role = memberRole(access);
    if (widensMember(access, previous)) await singleDoc(address, caller);
    if (previous) {
      if (access === "remove" || previous !== role) {
        if (
          session.memberAdministration.snapshot(address.channel).operation
            ?.status === "uncertain"
        ) {
          await session.memberAdministration.refresh(address.channel);
          signal(caller).throwIfAborted();
        }
        options.onPublish?.();
        try {
          await session.memberAdministration.run(
            address.channel,
            {
              pubkey: key,
              expectedRole: previous,
              role: access === "remove" ? "remove" : role,
            },
            caller,
            options.active,
          );
        } catch (error) {
          if (
            session.memberAdministration.snapshot(address.channel).operation
              ?.status !== "uncertain"
          )
            options.onNotPublished?.();
          throw error;
        }
        const result = session.memberAdministration.snapshot(address.channel);
        if (result.operation?.status === "failed") {
          options.onNotPublished?.();
          throw new Error(
            result.error ??
              "The sharing change could not be completed. Refresh access before retrying.",
          );
        }
        if (
          result.operation?.status === "uncertain" ||
          result.operation?.status === "requested"
        )
          throw new Error(
            result.error ??
              "The sharing change could not be confirmed. Refresh access before retrying.",
          );
        signal(caller).throwIfAborted();
      }
    } else if (access !== "remove") {
      if (!session.outbox?.supports(9000))
        throw new Error("Sharing is unavailable on this connection.");
      if (options.active?.() === false)
        throw new DOMException("Sharing change cancelled", "AbortError");
      // A reader is admitted directly as guest, never briefly as an editor.
      const id = session.outbox.send(
        {
          kind: 9000,
          content: "",
          tags: [
            ["h", address.channel],
            ["p", key],
            ["role", role],
          ],
        },
        undefined,
        options.active,
      );
      options.onPublish?.();
      try {
        await session.channelWrites.delivered(id, options.active);
      } catch (error) {
        if (
          session.outbox
            .snapshot()
            .some((item) => item.event.id === id && item.delivery === "failed")
        )
          options.onNotPublished?.();
        throw error;
      }
      await session.channels.refreshRoster?.(address.channel, {
        signal: signal(caller),
        consistency: "strong",
      });
    }
    const confirmed = await authority(address.channel, caller);
    if (
      !memberChangeConfirmed(confirmed, session.viewer ?? "", {
        pubkey: key,
        expectedRole: previous ?? "absent",
        role: access === "remove" ? "remove" : role,
      })
    )
      throw new Error(
        "The sharing change could not be confirmed. Refresh access before retrying.",
      );
    return confirmed;
  }
  /** Reads or changes a doc's sharing as its owner, for one of the owner's
   * agents. The agent needs no access to the doc, so the answer carries none
   * of its content. `check` throws once the agent's call has ended. */
  async function share(
    address: DocAddress,
    change: DocSharingChange,
    agent: { key: string; check(): void },
    caller?: AbortSignal,
  ) {
    await verifyOwnedAgent(agent.key, caller);
    const owned = async () => {
      await resolve(address, caller);
      const state = await sharing(address.channel, caller);
      if (!independent(address, state))
        throw new Error("This doc does not use independent doc sharing.");
      if (state.authority.roles[session.viewer ?? ""] !== "owner")
        throw new Error("Agents can share only docs their owner owns.");
      return state;
    };
    const before = await owned();
    const { general, members = [] } = change;
    if (members.length > MAX_SHARE_MEMBERS)
      throw new Error(`Name at most ${MAX_SHARE_MEMBERS} members.`);
    for (const { pubkey, access } of members) {
      if (!PUBKEY.test(pubkey) || before.authority.roles[pubkey] === "owner")
        throw new Error(
          "Each member needs a valid public key, and an owner’s access can’t change.",
        );
      if (pubkey === agent.key && access !== "remove")
        throw new Error(
          "An agent can’t grant or change its own doc access. Ask the owner to change it in Share doc.",
        );
    }
    if (new Set(members.map(({ pubkey }) => pubkey)).size !== members.length)
      throw new Error("Name each member once.");
    // Refuse before saving anything, not partway through.
    if (
      (general &&
        communityReach(
          generalAccessPolicy(communityAccess(general), undefined),
        ) > currentReach(before)) ||
      members.some(({ pubkey, access }) =>
        widensMember(access, before.authority.roles[pubkey]),
      )
    )
      await singleDoc(address, caller);
    const active = () => {
      agent.check();
      return true;
    };
    const applied: string[] = [];
    let pending: string | undefined;
    const setGeneral = async (target: (typeof GENERAL_ACCESS)[number]) => {
      const access = generalAccess(address, { requireOwner: true });
      if (access.snapshot(address.channel)?.status === "unconfirmed")
        await access.check(address.channel, caller);
      const base = await access.load(address.channel, caller);
      const next = communityAccess(target);
      if (generalAccessValue(base) !== next) {
        pending = `general access to ${target}`;
        try {
          await access.save(
            base,
            { ...base, ...generalAccessPolicy(next, base.joinRole) },
            caller,
            active,
          );
        } catch (error) {
          if (access.snapshot(address.channel)?.status !== "unconfirmed")
            pending = undefined;
          throw error;
        }
        pending = undefined;
        applied.push(`general access is ${target}`);
      }
    };
    const applyMembers = async (
      entries: readonly NonNullable<DocSharingChange["members"]>[number][],
    ) => {
      for (const { pubkey, access } of entries) {
        const step = `${pubkey} to ${access}`;
        await setMember(address, pubkey, access, caller, {
          expectedRole: before.authority.roles[pubkey] ?? "absent",
          active,
          requireOwner: true,
          onPublish: () => {
            pending = step;
          },
          onNotPublished: () => {
            pending = undefined;
          },
        });
        pending = undefined;
        applied.push(`${pubkey} is set to ${access}`);
      }
    };
    let finalState = before;
    try {
      const restricting = members.filter(
        ({ access }) => access === "read" || access === "remove",
      );
      const remaining = members.filter(
        ({ access }) => access !== "read" && access !== "remove",
      );
      if (general === "edit" && restricting.length) {
        // Restrict members before opening community edits so nobody being
        // limited to read can briefly edit. A private doc must open as
        // view-only first because the relay won't open it after adding others.
        if (before.private) await setGeneral("view-only");
        await applyMembers(restricting);
        await setGeneral("edit");
        await applyMembers(remaining);
      } else {
        // First: the relay won't open a private channel once it has held
        // anyone but its owner and the owner's agents.
        if (general) await setGeneral(general);
        await applyMembers(members);
      }
      if (general || members.length) finalState = await owned();
    } catch (error) {
      if (!applied.length && !pending) throw error;
      const detail = error instanceof Error ? error.message : "";
      const summary = [
        ...(applied.length
          ? [`Only part of this change was saved: ${applied.join("; ")}`]
          : []),
        ...(pending
          ? [
              applied.length
                ? `${pending} may have been saved`
                : `This change may have been saved: ${pending}`,
            ]
          : []),
      ].join("; ");
      throw new Error(
        `${summary}. ${detail} Read the current sharing before retrying.`,
        { cause: error },
      );
    }
    const { authority, metadata } = finalState;
    const role = docTag(metadata, "join_role");
    return {
      general: finalState.private
        ? "private"
        : role === "guest"
          ? "view-only"
          : "edit",
      members: Object.entries(authority.roles).map(([pubkey, role]) => ({
        pubkey,
        access:
          role === "guest"
            ? "read"
            : role === "member" || role === "bot"
              ? "edit"
              : role,
      })),
    };
  }
  async function create(
    input: NewDoc,
    caller?: AbortSignal,
    agent?: CreatingAgent,
  ) {
    if (!session.configArtifactWriter)
      throw new Error(
        "This connection does not advertise support for working-doc revisions.",
      );
    validateDraft(input);
    if (!UUID.test(input.id))
      throw new Error("Use a new doc UUID and reuse it when retrying.");
    // Agent creation admits only its verified caller, never the owner’s inventory.
    if (agent) await verifyOwnedAgent(agent.key, caller);
    if (!session.viewer || !session.relayAuthor)
      throw new Error("Connect to create a doc.");
    const label = documentLabel(input.id);
    const found = await read(
      [
        {
          kinds: [39000],
          authors: [session.relayAuthor],
          "#P": [session.viewer],
          "#t": [label],
          limit: 2,
          consistency: "strong",
        },
      ],
      caller,
    );
    if (found.length > 1)
      throw new Error(
        "Multiple storage channels match this doc. Resolve them before creating another.",
      );
    let channel = found[0] ? docTag(found[0], "d") : undefined;
    if (found[0] && (!channel || !UUID.test(channel)))
      throw new Error("The doc’s storage identity is invalid.");
    if (
      found[0] &&
      (!found[0].tags.some((tag) => tag.length === 1 && tag[0] === "private") ||
        found[0].tags.find(([key]) => key === "t")?.[1] !== "system")
    )
      throw new Error(
        "The doc’s storage channel has unexpected access settings.",
      );
    if (!channel)
      channel = await session.channelCreation.create({
        name: `Doc ${input.id.slice(0, 8)}`,
        visibility: "private",
        system: true,
        labels: [DOC_LABEL, label],
      });
    const address = docAddress({ id: input.id, channel });
    await resolve(address, caller);
    const state = await sharing(channel, caller);
    if (
      !independent(address, state) ||
      state.authority.roles[session.viewer] !== "owner"
    )
      throw new Error(
        "The doc’s storage channel has unexpected access settings.",
      );
    const existing = await read(
      [
        {
          kinds: [DOC_KIND],
          "#h": [channel],
          "#d": [input.id],
          limit: 1,
          consistency: "strong",
        },
      ],
      caller,
    );
    if (existing[0]) {
      // Owner access can establish that storage is occupied. Only the caller's
      // read can supply content, including the current revision in a conflict.
      const doc = await readDoc(agent?.read ?? read, address, signal(caller));
      if (
        doc.deleted ||
        doc.title !== input.title.trim() ||
        doc.markdown !== input.markdown
      )
        throw new DocConflict(doc);
      return doc;
    }
    const otherDocuments = await read(
      [
        {
          kinds: [DOC_KIND],
          "#h": [channel],
          limit: 1,
          consistency: "strong",
        },
      ],
      caller,
    );
    if (otherDocuments.length)
      throw new Error(
        "This storage already contains another doc. Use a new doc ID.",
      );
    const template = docTemplate(address, input);
    // NIP-MA: a stored request adds nobody yet, so the agent cannot publish as
    // a member. Say so rather than fail on its write.
    if (
      agent &&
      (await session.memberAdditions.add(channel, agent.key)) === "requested"
    )
      throw new Error(
        "The agent's addition to this doc's channel was requested; the channel's membership manager decides. Try again once it is a member.",
      );
    const active = signal(caller);
    active.throwIfAborted();
    let deliveryStarted = !!agent;
    try {
      const event = agent
        ? await agent.publish(template, active)
        : await publish(template, active, () => {
            deliveryStarted = true;
          });
      const current = await readDoc(agent?.read ?? read, address, active);
      if (current.revision !== event.id)
        throw new Error(
          "The doc has changed. Open its latest revision before editing.",
        );
      return current;
    } catch (error) {
      if (!deliveryStarted) throw error;
      const message = `Reuse doc ID ${input.id} to recover its storage and check the result. ${error instanceof Error ? error.message : ""}`;
      if (error instanceof PublishRejected) throw new Error(message);
      throw new DocCreationUnconfirmed(
        `Doc creation was not confirmed. ${message}`,
      );
    }
  }
  const summaries = session.artifactSummaries;
  async function reconcile(
    addresses: readonly DocAddress[],
    caller: AbortSignal,
  ) {
    const active = signal(caller);
    await session.channels.resolve?.(
      [...new Set(addresses.map((address) => address.channel))],
      { signal: active, consistency: "strong", priority: "background" },
    );
    const readable = addresses.filter((address) =>
      session.channels.get?.(address.channel),
    );
    return readSummaryOrLegacy(
      summaries &&
        (() => readDocSummaries(summaries, readable, active, "background")),
      () =>
        readDocHeads(
          (filters, caller) =>
            snapshot(filters, caller ?? active, "background"),
          readable,
          active,
        ),
      active,
    );
  }
  const list = (cursor?: Cursor, caller?: AbortSignal) =>
    listDocCards(
      read,
      session.viewer ?? "",
      session.relayAuthor ?? "",
      cursor,
      signal(caller),
      summaries,
    );
  return {
    session,
    read,
    publish,
    list,
    reconcile,
    matchBodies: summaries
      ? (addresses: readonly DocAddress[], term: string, caller: AbortSignal) =>
          readSummaryOrLegacy(
            () =>
              readDocSummaries(
                summaries,
                addresses,
                signal(caller),
                "background",
                term,
              ),
            async () => {
              const docs = await readDocHeads(
                (filters, active) =>
                  snapshot(filters, active ?? caller, "background"),
                addresses,
                signal(caller),
              );
              const match = term.toLowerCase();
              return docs.filter(
                (doc) =>
                  !doc.deleted && doc.markdown.toLowerCase().includes(match),
              );
            },
            caller,
          )
      : undefined,
    linkTitles: createDocLinkTitles(session, reconcile, lifetime.signal),
    create,
    resolve,
    sharing,
    generalAccess,
    drafts,
    setMember,
    share,
    open: async (address: DocAddress, caller?: AbortSignal) => {
      await resolve(address, caller);
      return readDoc(read, address, caller);
    },
    save: (
      base: Doc,
      draft: DocDraft,
      op?: "update" | "delete" | "restore",
      caller?: AbortSignal,
    ) => saveDoc(read, publish, base, draft, op, caller),
    revision: (address: DocAddress, revision: string, caller?: AbortSignal) =>
      readDocRevision(read, address, revision, signal(caller)),
    ...(summaries
      ? {
          historySummaries: (
            address: DocAddress,
            cursor?: string,
            caller?: AbortSignal,
            offset = 0,
          ) =>
            readSummaryOrLegacy(
              (offset === 0 || cursor !== undefined) &&
                (() =>
                  readDocHistorySummaries(
                    summaries,
                    address,
                    cursor,
                    signal(caller),
                    DOC_BODY_PAGE,
                  )),
              () => readDocHistory(read, address, offset, signal(caller)),
              caller,
            ),
        }
      : {}),
    history: (address: DocAddress, offset = 0, caller?: AbortSignal) =>
      readDocHistory(read, address, offset, caller),
    dispose: () => {
      lifetime.abort();
      drafts.clear();
    },
  };
}
export type DocsWorkspace = ReturnType<typeof createDocsWorkspace>;

async function readDocSummaries(
  read: ArtifactSummaryReader,
  addresses: readonly DocAddress[],
  signal: AbortSignal,
  priority?: "foreground" | "background",
  bodyContains?: string,
): Promise<DocCard[]> {
  if (!addresses.length) return [];
  const expected = new Set(addresses.map(docKey));
  const rows = await read(
    {
      artifact: "summary",
      query: {
        artifact: "head",
        kinds: [DOC_KIND],
        "#type": [DOC_TYPE],
        "#h": [...new Set(addresses.map((address) => address.channel))],
        "#d": [...new Set(addresses.map((address) => address.id))],
        limit: addresses.length,
      },
      ...(bodyContains === undefined ? {} : { bodyContains }),
    },
    signal,
    priority,
  );
  return rows.flatMap((row) => {
    const card = docCardFromSummary(row);
    return row.artifactType === DOC_TYPE && expected.delete(docKey(card))
      ? [card]
      : [];
  });
}

export async function listDocCards(
  read: DocRead,
  viewer: string,
  relayAuthor: string,
  cursor: Cursor | undefined,
  signal: AbortSignal,
  summaries?: ArtifactSummaryReader,
): Promise<DocsPage<DocCard>> {
  const { addresses, ...page } = await discoverDocs(
    read,
    viewer,
    relayAuthor,
    cursor,
    signal,
  );
  return {
    ...page,
    docs: await readSummaryOrLegacy(
      summaries && (() => readDocSummaries(summaries, addresses, signal)),
      () => readDocHeads(read, addresses, signal),
      signal,
    ),
  };
}

export async function readSummaryOrLegacy<T>(
  summary: (() => Promise<T>) | false | undefined,
  legacy: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (summary) {
    try {
      return await summary();
    } catch (error) {
      if (!isArtifactSummaryUnsupported(error)) throw error;
    }
  }
  signal?.throwIfAborted();
  return legacy();
}

/** The same paged discovery for people and agents, always as its actual reader. */
export async function readDocsPage(
  read: DocRead,
  viewer: string,
  relayAuthor: string,
  cursor?: Cursor,
  caller?: AbortSignal,
): Promise<DocsPage> {
  const { addresses, ...page } = await discoverDocs(
    read,
    viewer,
    relayAuthor,
    cursor,
    caller,
  );
  return { ...page, docs: await readDocHeads(read, addresses, caller) };
}

async function readDocHeads(
  read: DocRead,
  addresses: readonly DocAddress[],
  signal?: AbortSignal,
): Promise<Doc[]> {
  const docs: Doc[] = [];
  for (let offset = 0; offset < addresses.length; offset += DOC_BODY_PAGE) {
    const batch = addresses.slice(offset, offset + DOC_BODY_PAGE);
    const expected = new Set(batch.map(docKey));
    const events = await read(
      [
        {
          kinds: [DOC_KIND],
          "#h": batch.map((address) => address.channel),
          "#d": batch.map((address) => address.id),
          limit: batch.length,
          consistency: "strong",
        },
      ],
      signal,
    );
    for (const event of events) {
      const doc = parseDoc(event);
      if (doc && expected.delete(docKey(doc))) docs.push(doc);
    }
  }
  return docs;
}

async function discoverDocs(
  read: DocRead,
  viewer: string,
  relayAuthor: string,
  cursor?: Cursor,
  caller?: AbortSignal,
) {
  if (!PUBKEY.test(viewer) || !PUBKEY.test(relayAuthor))
    throw new Error("Connect to read docs.");
  if (
    cursor !== undefined &&
    (!cursor ||
      typeof cursor !== "object" ||
      Array.isArray(cursor) ||
      Object.keys(cursor).sort().join() !== "before_id,until" ||
      !Number.isSafeInteger(cursor.until) ||
      cursor.until < 0 ||
      typeof cursor.before_id !== "string" ||
      !PUBKEY.test(cursor.before_id))
  )
    throw new Error("Invalid doc-list cursor.");
  // One paged stream includes private memberships and community-readable docs.
  // Explicit system opt-in keeps ordinary channel discovery unchanged.
  const metadata = await read(
    [
      {
        kinds: [39000],
        authors: [relayAuthor],
        "#t": ["system"],
        limit: DOC_PAGE,
        ...cursor,
      },
    ],
    caller,
  );
  const ordered = [...metadata].sort(
    (a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id),
  );
  const last = ordered.at(-1);
  if (
    cursor &&
    last &&
    !(
      last.created_at < cursor.until ||
      (last.created_at === cursor.until && last.id > cursor.before_id)
    )
  )
    throw new Error("The doc list did not advance. Refresh to try again.");
  const addresses = metadata.flatMap((event) => {
    const channel = docTag(event, "d");
    const label = event.tags.find(
      ([key, value]) => key === "t" && value?.startsWith(`${DOC_LABEL}.`),
    );
    const id = label?.[1]?.slice(DOC_LABEL.length + 1);
    const address =
      channel && UUID.test(channel) && id && UUID.test(id)
        ? { id, channel }
        : undefined;
    return address && independentDocStorage(address, event) ? [address] : [];
  });
  return {
    addresses,
    more: metadata.length === DOC_PAGE,
    ...(last ? { cursor: { until: last.created_at, before_id: last.id } } : {}),
  };
}
