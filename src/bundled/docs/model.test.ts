import { fromMarkdown } from "mdast-util-from-markdown";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createArtifactSummaryReader } from "../../features/relay/artifact-summaries";
import {
  admittedApiRequest,
  createApiAdmission,
} from "../../features/relay/http-admission";
import { keypair, signed } from "../../features/relay/testing";
import {
  DocConflict,
  DOC_KIND,
  MAX_DOC_BYTES,
  docTag,
  docTemplate,
  docUrl,
  parseDoc,
  canEditDoc,
  parseDocUrl,
  readDoc,
  readDocHistory,
  saveDoc,
} from "./model";
import { createDocsWorkspace, readDocsPage } from "./workspace";
import { docShareTool, docTools } from "./tools";
import {
  createToolOperation,
  nativeToolClient,
} from "../../features/agents/tool-operation";
import { callSessionTool } from "../../buzz-mcp/session-tools";
import type { BuzzClient } from "../../buzz-mcp/client";
import { docsFixture } from "./testing";
import {
  buzzLinkTarget,
  parseBuzzLink,
} from "../../features/navigation/buzz-links";
import { deepLinkStep } from "../../features/navigation/deep-links";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});
async function fixture(options?: Parameters<typeof docsFixture>[0]) {
  const f = await docsFixture(options);
  cleanup.push(f.dispose);
  const workspace = createDocsWorkspace(f.session);
  cleanup.push(workspace.dispose);
  const tools = docTools(() => workspace);
  return {
    ...f,
    workspace,
    tool(name: string) {
      const tool = tools.find((tool) => tool.name === name);
      if (!tool) throw new Error(`Missing ${name}`);
      return tool;
    },
  };
}

describe("connected doc revisions", () => {
  it.each([false, true])(
    "preserves the conversation anchor through the doc lifecycle (anchored=%s)",
    async (anchored) => {
      const f = await fixture();
      let original = f.seed("Plan", "Original");
      let root: string | undefined;
      if (anchored) {
        const anchor = signed(f.viewer, {
          kind: 9,
          tags: [["h", original.channel]],
          content: "Conversation anchor",
        });
        root = anchor.id;
        f.accepted.push(anchor);
        const event = signed(f.viewer, {
          ...original.event,
          tags: [...original.event.tags.map((tag) => [...tag]), ["root", root]],
        });
        const doc = parseDoc(event);
        if (!doc) throw new Error("Expected anchored doc");
        original = doc;
        f.heads.set(doc.id, event);
        f.revisions.splice(0, 1, event);
        // Losing an unchanged anchor later must not prevent editing the doc.
        f.accepted.splice(f.accepted.indexOf(anchor), 1);
      }
      const updated = await f.workspace.save(original, {
        title: "Plan",
        markdown: "Human edit",
      });
      await f.edit(f.carl, updated, { title: "Plan", markdown: "Agent edit" });
      const current = await readDoc(f.workspace.read, original);
      const deleted = await f.workspace.save(
        current,
        { title: "Plan", markdown: "" },
        "delete",
      );
      const restored = await f.workspace.save(
        deleted,
        { title: "Plan", markdown: original.markdown, restoreFrom: original },
        "restore",
      );
      expect(restored.markdown).toBe("Original");
      expect(f.revisions).toHaveLength(5);
      for (const event of f.revisions) expect(docTag(event, "root")).toBe(root);
      for (const [index, event] of f.revisions.entries())
        expect(docTag(event, "prev")).toBe(f.revisions[index - 1]?.id);
    },
  );
  it("rejects an artifact revision used as a conversation anchor without advancing the head", async () => {
    const f = await fixture(),
      original = f.seed("Plan", "Original");
    f.accepted.push(
      signed(f.viewer, {
        ...original.event,
        tags: original.event.tags.map((tag) => [...tag]),
      }),
    );
    const template = docTemplate(
      original,
      { title: "Plan", markdown: "Edit" },
      original,
    );
    await expect(
      f.client(f.viewer).publish({
        ...template,
        tags: [
          ...template.tags.filter(([key]) => key !== "root"),
          ["root", original.revision],
        ],
      }),
    ).rejects.toThrow("root must be an existing conversation anchor in home");
    expect(f.heads.get(original.id)?.id).toBe(original.revision);
    expect(f.revisions).toHaveLength(1);
  });
  it("reports a competing save accepted between preflight and publication", async () => {
    const f = await fixture(),
      doc = f.seed("Plan", "Original");
    await expect(
      saveDoc(
        f.workspace.read,
        async (template) => {
          await f.edit(f.carl, doc, {
            title: "Plan",
            markdown: "Concurrent change",
          });
          return f.client(f.viewer).publish(template);
        },
        doc,
        { title: "Plan", markdown: "My draft" },
      ),
    ).rejects.toBeInstanceOf(DocConflict);
    expect(f.heads.get(doc.id)?.content).toBe("Concurrent change");
  });
  it("detects a second writer without publishing the first writer’s stale draft", async () => {
    const f = await fixture(),
      doc = f.seed("Plan", "First version");
    const newer = await f.edit(f.carl, doc, {
      title: "Plan",
      markdown: "Carl’s change",
    });
    await expect(
      f.workspace.save(doc, { title: "Plan", markdown: "Unsaved local work" }),
    ).rejects.toBeInstanceOf(DocConflict);
    expect(f.heads.get(doc.id)?.id).toBe(newer.id);
    expect(f.revisions).toHaveLength(2);
  });
  it("keeps the accepted head when its timestamp is older than a retained revision", async () => {
    const f = await fixture(),
      doc = f.seed("Plan", "Original");
    const current = signed(f.carl, {
      ...docTemplate(doc, { title: "Plan", markdown: "Accepted later" }, doc),
      tags: docTemplate(
        doc,
        { title: "Plan", markdown: "Accepted later" },
        doc,
      ).tags.map((tag) => [...tag]),
      created_at: 1,
    });
    f.heads.set(doc.id, current);
    f.revisions.push(current);
    expect((await readDoc(f.workspace.read, doc)).markdown).toBe(
      "Accepted later",
    );
    expect(
      (await readDocHistory(f.workspace.read, doc)).revisions.map(
        (item) => item.markdown,
      ),
    ).toEqual(["Accepted later", "Original"]);
  });
  it("preserves unfamiliar annotations and refuses unknown doc versions", async () => {
    const f = await fixture(),
      doc = f.seed("Plan", "Original");
    const annotated = {
      ...doc,
      event: {
        ...doc.event,
        tags: [...doc.event.tags, ["custom", "keep", "all fields"]],
      },
    };
    expect(doc.event.tags).toContainEqual(["preview", "Original", ""]);
    const edited = docTemplate(
      doc,
      { title: "Renamed", markdown: "Edit" },
      annotated,
    );
    expect(edited.tags).toContainEqual(["custom", "keep", "all fields"]);
    expect(edited.tags.filter(([key]) => key === "preview")).toEqual([
      ["preview", "Edit", doc.revision],
    ]);
    const tombstone = parseDoc({
      ...doc.event,
      ...docTemplate(doc, { title: doc.title, markdown: "" }, doc, "delete"),
    });
    if (!tombstone) throw new Error("Expected deletion head");
    expect(
      docTemplate(
        doc,
        { title: "Plan", markdown: "Restored", restoreFrom: annotated },
        tombstone,
        "restore",
      ).tags,
    ).toContainEqual(["custom", "keep", "all fields"]);
    const future = parseDoc({
      ...doc.event,
      tags: doc.event.tags.map((tag) =>
        tag[0] === "doc" ? ["doc", "2"] : tag,
      ),
    });
    expect(future?.editable).toBe(false);
    if (!future) throw new Error("Expected readable future doc");
    expect(() =>
      docTemplate(future, { title: "Plan", markdown: "Edit" }, future),
    ).toThrow(/unsupported/);
  });
  it("deletes with an envelope-only tombstone and restores against that exact head", async () => {
    const f = await fixture(),
      original = f.seed("Plan", "Keep history");
    const deleted = await f.workspace.save(
      original,
      { title: "Plan", markdown: "" },
      "delete",
    );
    expect(deleted.deleted).toBe(true);
    expect(deleted.event.content).toBe("");
    expect(
      deleted.event.tags.some(([tag]) =>
        ["title", "doc", "custom", "preview"].includes(tag ?? ""),
      ),
    ).toBe(false);
    const listed = await f.workspace.list();
    expect(listed.docs).toMatchObject([{ id: original.id, deleted: true }]);
    const get = f.tool("doc_get");
    for (const args of [{}, { q: "Deleted" }])
      expect(
        JSON.parse((await get.call(f.client(), {}, args)) as string).docs,
      ).toEqual([]);
    expect(
      JSON.parse((await get.call(f.client(), {}, original)) as string).deleted,
    ).toBe(true);
    const restored = await f.workspace.save(
      deleted,
      { title: "Plan", markdown: original.markdown },
      "restore",
    );
    expect(restored.markdown).toBe("Keep history");
    expect(restored.event.tags).toContainEqual(["prev", deleted.revision]);
    expect(restored.event.tags).toContainEqual([
      "preview",
      "Keep history",
      deleted.revision,
    ]);
    expect((await f.workspace.history(original)).revisions).toHaveLength(3);
  });
  it("requires read and write permission for current content and retained history", async () => {
    const f = await fixture(),
      doc = f.seed("Private plan", "Private", false);
    const outsider = (filters: Parameters<typeof f.workspace.read>[0]) =>
      f.client(f.sam).query(filters);
    await expect(readDoc(outsider, doc)).rejects.toThrow(/unavailable/);
    expect((await readDocHistory(outsider, doc)).revisions).toEqual([]);
    await f.workspace.setMember(doc, f.sam.pubkey, "read");
    expect((await readDoc(outsider, doc)).markdown).toBe("Private");
    expect((await readDocHistory(outsider, doc)).revisions).toHaveLength(1);
    await expect(
      saveDoc(outsider, (template) => f.client(f.sam).publish(template), doc, {
        title: "Plan",
        markdown: "No",
      }),
    ).rejects.toThrow(/denied/);
    await f.workspace.setMember(doc, f.sam.pubkey, "remove");
    await expect(readDoc(outsider, doc)).rejects.toThrow(/unavailable/);
  });
});

describe("channel orchestration", () => {
  it("verifies only the creating agent and rejects an unattested creator before allocating storage", async () => {
    const f = await fixture();
    f.profiles.push(
      signed(f.carl, {
        kind: 0,
        content: "{}",
        tags: [],
        created_at: 2_000_000_000,
      }),
    );
    const set = f.tool("doc_set");
    const doc = JSON.parse(
      (await set.call(
        f.client(f.ned),
        {},
        {
          id: crypto.randomUUID(),
          title: "Plan",
          text: "Work",
        },
      )) as string,
    );
    expect(f.channels.get(doc.channel)?.roles).toEqual({
      [f.viewer.pubkey]: "owner",
      [f.ned.pubkey]: "bot",
    });
    const before = f.channels.size;
    await expect(
      set.call(
        f.client(),
        {},
        {
          id: crypto.randomUUID(),
          title: "No",
          text: "Work",
        },
      ),
    ).rejects.toThrow(/ownership could not be verified/);
    expect(f.channels.size).toBe(before);
  });
  it("stops a creating agent's doc when its addition is requested of the membership authority, instead of publishing as a member", async () => {
    const f = await fixture();
    f.storeMembershipsForAuthority();
    await expect(
      f
        .tool("doc_set")
        .call(
          f.client(f.ned),
          {},
          { id: crypto.randomUUID(), title: "Plan", text: "Work" },
        ),
    ).rejects.toThrow(/requested/);
    // The agent never got to publish a revision.
    expect(f.revisions.length).toBe(0);
  });
  it("does not regrant revoked agent access on reads", async () => {
    const f = await fixture(),
      doc = f.seed("Plan", "Selected access");
    await f.workspace.resolve(doc);
    const channel = f.channels.get(doc.channel);
    if (!channel) throw new Error("Missing channel");
    delete channel.roles[f.ned.pubkey];
    channel.updated++;
    const get = f.tool("doc_get");
    await expect(get.call(f.client(f.ned), {}, doc)).rejects.toThrow(
      /unavailable/,
    );
    expect(channel.roles[f.ned.pubkey]).toBeUndefined();
    expect(f.accepted.filter((event) => event.kind === 9000)).toEqual([]);
  });
  it("refuses sharing a channel that also contains another doc’s deletion head", async () => {
    const f = await fixture(),
      doc = f.seed("Plan", "Private", false),
      other = f.seed("Other", "Unrelated", false);
    const tombstone = signed(f.viewer, {
      ...docTemplate(
        other,
        { title: other.title, markdown: "" },
        other,
        "delete",
      ),
      tags: docTemplate(
        other,
        { title: other.title, markdown: "" },
        other,
        "delete",
      ).tags.map((tag) => (tag[0] === "h" ? ["h", doc.channel] : [...tag])),
    });
    f.heads.set(other.id, tombstone);
    await expect(
      f.workspace.setMember(doc, f.sam.pubkey, "read"),
    ).rejects.toThrow(/other docs/);
    const channel = f.channels.get(doc.channel);
    if (!channel) throw new Error("Missing channel");
    expect(channel.roles[f.sam.pubkey]).toBeUndefined();
  });
  it("still narrows access and removes people once someone adds another doc to a community doc's storage", async () => {
    const f = await fixture(),
      doc = f.seed("Plan", "Shared", false);
    const access = f.workspace.generalAccess(doc);
    const set = async (
      visibility: "public" | "private",
      joinRole?: "guest" | "member",
    ) => {
      const base = await access.load(doc.channel);
      return access.save(base, {
        ...base,
        visibility,
        ...(joinRole ? { joinRole } : {}),
      });
    };
    await set("public", "member");
    const channel = f.channels.get(doc.channel);
    if (!channel) throw new Error("Missing channel");
    channel.roles[f.sam.pubkey] = "member";
    channel.updated++;
    const other = f.seed("Other", "Added by Sam", false);
    f.heads.set(
      other.id,
      signed(f.sam, {
        ...other.event,
        tags: other.event.tags.map((tag) =>
          tag[0] === "h" ? ["h", doc.channel] : [...tag],
        ),
      }),
    );

    await set("public", "guest");
    expect(channel.joinRole).toBe("guest");
    await expect(set("public", "member")).rejects.toThrow(/other docs/);
    await set("private");
    expect(channel.visibility).toBe("private");
    await expect(set("public", "guest")).rejects.toThrow(/other docs/);
    expect(channel.visibility).toBe("private");

    await f.workspace.setMember(doc, f.sam.pubkey, "read");
    expect(channel.roles[f.sam.pubkey]).toBe("guest");
    await expect(
      f.workspace.setMember(doc, f.sam.pubkey, "edit"),
    ).rejects.toThrow(/other docs/);
    await f.workspace.setMember(doc, f.sam.pubkey, "remove");
    expect(channel.roles[f.sam.pubkey]).toBeUndefined();
  });
  it("refuses creation recovery in storage already containing another doc", async () => {
    const f = await fixture(),
      doc = f.seed("Existing", "Private", false),
      id = crypto.randomUUID();
    const channel = f.channels.get(doc.channel);
    if (!channel) throw new Error("Missing channel");
    channel.labels = ["buzz.docs", `buzz.docs.${id}`];
    channel.updated++;
    await expect(
      f.tool("doc_set").call(
        f.client(),
        {},
        {
          id,
          title: "New",
          text: "Draft",
        },
      ),
    ).rejects.toThrow(/another doc/);
    expect(channel.roles[f.carl.pubkey]).toBeUndefined();
    expect(f.accepted.filter((event) => event.kind === 9000)).toEqual([]);
  });
  it("checks the creating agent's current read access on every recovery", async () => {
    const f = await fixture();
    const doc = f.seed("Private title", "Private draft", false);
    const args = { id: doc.id, title: doc.title, text: doc.markdown };
    const set = f.tool("doc_set");
    const client = f.client();
    for (const text of [doc.markdown, "New draft"]) {
      await expect(set.call(client, {}, { ...args, text })).rejects.toThrow(
        /^This doc is unavailable or you no longer have access\.$/,
      );
    }
    expect(f.accepted.filter((event) => event.kind === 9000)).toEqual([]);

    const channel = f.channels.get(doc.channel);
    if (!channel) throw new Error("Missing channel");
    channel.roles[f.carl.pubkey] = "guest";
    channel.updated++;
    await expect(set.call(client, {}, args)).resolves.toContain(
      "Private draft",
    );
    await expect(
      set.call(client, {}, { ...args, text: "New draft" }),
    ).rejects.toThrow(/Current doc:.*Private draft/);
  });

  it("resumes an empty storage channel and confirms the revision as the creating agent", async () => {
    const f = await fixture();
    const args = { id: crypto.randomUUID(), title: "Plan", text: "Draft" };
    const set = f.tool("doc_set");
    f.failNextArtifact();
    await expect(set.call(f.client(), {}, args)).rejects.toThrow(
      /Reuse doc ID/,
    );
    expect(f.heads.size).toBe(0);
    const channel = [...f.channels.values()][0];
    if (!channel) throw new Error("Missing channel");
    await expect(set.call(f.client(), {}, args)).resolves.toContain("Draft");
    expect(f.channels.size).toBe(1);
    expect(channel.roles[f.carl.pubkey]).toBe("bot");
    expect(f.heads.get(args.id)?.pubkey).toBe(f.carl.pubkey);
  });

  it("refuses creation before allocating storage on an unsupported connection", async () => {
    const f = await fixture();
    const unsupported = createDocsWorkspace({
      ...f.session,
      configArtifactWriter: undefined,
    });
    cleanup.push(unsupported.dispose);
    await expect(
      unsupported.create({
        id: crypto.randomUUID(),
        title: "Plan",
        markdown: "Work",
      }),
    ).rejects.toThrow(/does not advertise/);
    expect(f.channels.size).toBe(0);
  });
  it("preserves existing memberships when discovery runs after the agent inventory changes", async () => {
    const f = await fixture(),
      doc = f.seed("Plan", "Shared work");
    const channel = f.channels.get(doc.channel);
    if (!channel) throw new Error("Missing channel");
    const roles = { ...channel.roles };
    f.setAgentKeys([]);
    const listed = await f.workspace.list();
    expect(listed.docs).toContainEqual(expect.objectContaining({ id: doc.id }));
    await f.workspace.open(doc);
    expect(channel.roles).toEqual(roles);
    expect(
      f.accepted.filter((event) => [9000, 9001, 9002].includes(event.kind)),
    ).toEqual([]);
  });
  it("rejects a cursor that could overwrite the discovery identity filter", async () => {
    const read = vi.fn(async () => []);
    await expect(
      readDocsPage(read, "a".repeat(64), "b".repeat(64), {
        until: 1,
        before_id: "c".repeat(64),
        authors: ["d".repeat(64)],
      } as Parameters<typeof readDocsPage>[3]),
    ).rejects.toThrow(/cursor/);
    expect(read).not.toHaveBeenCalled();
  });
  it("creates a private human-only system channel without requiring the agent inventory", async () => {
    const f = await fixture();
    f.unavailableInventory();
    const doc = await f.workspace.create({
      id: crypto.randomUUID(),
      title: "Agent plan",
      markdown: "Shared work",
    });
    const channel = f.channels.get(doc.channel);
    expect(channel?.type).toBe("system");
    expect(channel?.roles).toEqual({
      [f.viewer.pubkey]: "owner",
    });
    expect(
      f.accepted.find((event) => event.kind === 9007)?.tags,
    ).toContainEqual(["visibility", "private"]);
    expect(channel?.labels).not.toContain("buzz.docs.agents");
    expect(f.accepted.filter((event) => event.kind === 9000)).toEqual([]);
  });
  it.each(["refused", "lost receipt"])(
    "recovers a %s first revision using the same doc and channel",
    async (failure) => {
      const f = await fixture();
      const draft = {
        id: crypto.randomUUID(),
        title: "Plan",
        markdown: "Work",
      };
      if (failure === "refused") f.failNextArtifact();
      else f.loseNextReceipt();
      await expect(f.workspace.create(draft)).rejects.toThrow(
        failure === "refused" ? /Reuse doc ID/ : /not confirmed/,
      );
      expect(f.channels.size).toBe(1);
      expect(f.revisions).toHaveLength(failure === "refused" ? 0 : 1);
      expect(await f.workspace.create(draft)).toMatchObject({
        id: draft.id,
        markdown: "Work",
      });
      expect(f.channels.size).toBe(1);
      expect(f.revisions).toHaveLength(1);
    },
  );
  it("adds a reader as guest in one operation, with no intervening edit grant", async () => {
    const f = await fixture(),
      doc = f.seed("Plan", "Work", false);
    await f.workspace.setMember(doc, f.sam.pubkey, "read");
    const invitations = f.accepted.filter((event) => event.kind === 9000);
    expect(invitations).toHaveLength(1);
    expect(invitations[0]?.tags).toContainEqual(["role", "guest"]);
    expect(f.channels.get(doc.channel)?.roles[f.sam.pubkey]).toBe("guest");
  });
  it("keeps role confirmations current and supports explicit administrators", async () => {
    const f = await fixture(),
      doc = f.seed("Plan", "Work", false);
    await f.workspace.setMember(doc, f.sam.pubkey, "admin", undefined, {
      expectedRole: "absent",
    });
    expect(f.channels.get(doc.channel)?.roles[f.sam.pubkey]).toBe("admin");
    const before = f.accepted.length;
    await expect(
      f.workspace.setMember(doc, f.sam.pubkey, "read", undefined, {
        expectedRole: "member",
      }),
    ).rejects.toThrow(/access changed/);
    expect(f.accepted).toHaveLength(before);
    await f.workspace.setMember(doc, f.sam.pubkey, "read", undefined, {
      expectedRole: "admin",
    });
    expect(f.channels.get(doc.channel)?.roles[f.sam.pubkey]).toBe("guest");
  });
  it("confirms participating agent access when the relay stores the bot role", async () => {
    const f = await fixture(),
      doc = f.seed("Plan", "Work", false);
    const state = await f.workspace.setMember(doc, f.carl.pubkey, "edit");
    expect(state.roles[f.carl.pubkey]).toBe("bot");
  });
  it("keeps doc access administration unavailable to an editor", async () => {
    const f = await fixture(),
      doc = f.seed("Plan", "Work", false);
    const channel = f.channels.get(doc.channel);
    if (!channel) throw new Error("Missing doc channel");
    channel.roles[f.viewer.pubkey] = "member";
    channel.updated++;
    await expect(
      f.workspace.setMember(doc, f.sam.pubkey, "admin"),
    ).rejects.toThrow(/cannot change/);
    expect(channel.roles[f.sam.pubkey]).toBeUndefined();
  });
  it("keeps deliberate restrictions when a new owned agent asks for access", async () => {
    const f = await fixture(),
      restricted = f.seed("Restricted", "Only owner", false);
    const get = f.tool("doc_get");
    await expect(get.call(f.client(), {}, restricted)).rejects.toThrow(
      /unavailable/,
    );
    expect(
      f.channels.get(restricted.channel)?.roles[f.carl.pubkey],
    ).toBeUndefined();
  });
  it("pages system-channel discovery without claiming a capped result is complete", async () => {
    const f = await fixture();
    for (let index = 0; index < 101; index++)
      f.seed(`Plan ${index}`, "Text", false);
    const page = await f.workspace.list();
    const headReads = f.queries
      .flat()
      .filter((filter) => filter.kinds?.includes(DOC_KIND));
    expect(headReads.map((filter) => filter.limit)).toEqual(Array(10).fill(10));
    expect(page.docs).toHaveLength(100);
    expect(page.more).toBe(true);
    const next = await f.workspace.list(page.cursor);
    expect(next.docs).toHaveLength(1);
    expect(next.more).toBe(false);
    expect(
      new Set([...page.docs, ...next.docs].map((doc) => doc.id)).size,
    ).toBe(101);
  });
});

it("runs the human–agent editing loop on the same records with caller-authored writes", async () => {
  const f = await fixture();
  const set = f.tool("doc_set"),
    get = f.tool("doc_get");
  const largeMarkdown = "é".repeat(MAX_DOC_BYTES / 2);
  await expect(
    set.call(
      f.client(),
      {},
      {
        id: crypto.randomUUID(),
        title: "Too large",
        text: `${largeMarkdown}x`,
      },
    ),
  ).rejects.toThrow(/256 KiB/);
  const first = JSON.parse(
    (await set.call(
      f.client(),
      {},
      { id: crypto.randomUUID(), title: "Plan", text: largeMarkdown },
    )) as string,
  );
  expect(first.message).toBe(`[Plan](<${first.link}>)`);
  const opened = await f.workspace.open(first);
  expect(opened.markdown).toBe(largeMarkdown);
  expect(opened.event.pubkey).toBe(f.carl.pubkey);
  const human = await f.workspace.save(opened, {
    title: "Plan",
    markdown: "Taylor’s changes",
  });
  f.seed("Other reference", "Unrelated content");
  f.seed("Plan private", "Not shared with this agent", false);
  const found = JSON.parse(
    (await get.call(f.client(), {}, { q: "PLAN" })) as string,
  );
  expect(found.docs).toMatchObject([{ id: first.id, title: "Plan" }]);
  expect(found.docs).toHaveLength(1);
  const agentRead = JSON.parse(
    (await get.call(f.client(), {}, { url: found.docs[0].link })) as string,
  );
  expect(agentRead.revision).toBe(human.revision);
  expect(agentRead.markdown).toBe("Taylor’s changes");
  await set.call(
    f.client(),
    {},
    {
      ...first,
      revision: human.revision,
      title: "Plan",
      text: "Carl’s update",
    },
  );
  await expect(get.call(f.client(f.ned), {}, first)).rejects.toThrow(
    /unavailable/,
  );
  await f.workspace.setMember(first, f.ned.pubkey, "edit");
  const other = JSON.parse(
    (await get.call(f.client(f.ned), {}, first)) as string,
  );
  expect(other.markdown).toBe("Carl’s update");
  expect(f.heads.get(first.id)?.pubkey).toBe(f.carl.pubkey);
  expect(
    f.revisions.filter((event) => docTag(event, "d") === first.id),
  ).toHaveLength(3);
  const saved = JSON.parse(
    (await get.call(f.client(), {}, { url: first.link })) as string,
  );
  expect(saved.markdown).toBe("Carl’s update");
  expect(saved.revision).not.toBe(human.revision);
});

it("falls back to signed Doc reads when an older relay rejects the advertised summary view", async () => {
  const f = await fixture({ artifactReadMode: "compact" });
  const doc = f.seed("Shared plan", "Original body");
  const lane = createApiAdmission();
  const response = {
    status: 400,
    error: 'artifact must be "current", "history" or "head"',
  };
  const reader = createArtifactSummaryReader((_filter, signal) =>
    admittedApiRequest(
      lane,
      async () =>
        Response.json({ error: response.error }, { status: response.status }),
      signal,
    ),
  );
  const workspace = createDocsWorkspace({
    ...f.session,
    artifactSummaries: reader,
  });
  cleanup.push(workspace.dispose);
  const signal = new AbortController().signal;
  await expect(workspace.list()).resolves.toMatchObject({
    docs: [{ id: doc.id, markdown: doc.markdown }],
  });
  await expect(workspace.reconcile([doc], signal)).resolves.toMatchObject([
    { id: doc.id, title: doc.title },
  ]);
  await expect(
    workspace.matchBodies?.([doc], "ORIGINAL", signal),
  ).resolves.toMatchObject([{ id: doc.id }]);
  await expect(
    workspace.historySummaries?.(doc, undefined, signal),
  ).resolves.toMatchObject({
    revisions: [{ revision: doc.revision }],
  });

  const agent = {
    ...f.client(),
    artifactSummaries: async () =>
      Promise.reject(`The community refused the agent read: ${response.error}`),
  };
  const metadata = JSON.parse(
    String(
      await f
        .tool("doc_history")
        .call(
          agent,
          {},
          { id: doc.id, channel: doc.channel, metadataOnly: true },
        ),
    ),
  );
  expect(metadata.revisions).toEqual([
    expect.objectContaining({ revision: doc.revision, title: doc.title }),
  ]);
  expect(metadata.revisions[0]).not.toHaveProperty("markdown");

  response.error = "invalid summary filter";
  await expect(workspace.list()).rejects.toMatchObject({ status: 400 });
  response.status = 503;
  await expect(workspace.list()).rejects.toMatchObject({ status: 503 });
});

it("lists and browses compact Docs as the agent, then reads one signed version", async () => {
  const f = await fixture({ artifactReadMode: "compact" });
  const doc = f.seed("Shared plan", "Original body");
  const ownerOnly = f.seed("Owner-only plan", "Private body", false);
  const agent = f.client();
  const list = JSON.parse(
    String(await f.tool("doc_get").call(agent, {}, { q: "plan" })),
  );
  expect(list.docs.map(({ title }: { title: string }) => title)).toEqual([
    doc.title,
  ]);
  const history = f.tool("doc_history");
  const address = { id: doc.id, channel: doc.channel };
  const meta = JSON.parse(
    String(await history.call(agent, {}, { ...address, metadataOnly: true })),
  );
  expect(meta.revisions).toEqual([
    expect.objectContaining({ revision: doc.revision, title: doc.title }),
  ]);
  expect(meta.revisions[0]).not.toHaveProperty("markdown");
  const privateHistory = JSON.parse(
    String(
      await history.call(
        agent,
        {},
        {
          id: ownerOnly.id,
          channel: ownerOnly.channel,
          metadataOnly: true,
        },
      ),
    ),
  );
  expect(privateHistory.revisions).toEqual([]);
  const largeReads = f.queries
    .flat()
    .filter((filter) => filter.kinds?.includes(45010));
  expect(largeReads).toEqual([]);
  const selected = JSON.parse(
    String(
      await history.call(
        agent,
        {},
        {
          ...address,
          revision: doc.revision,
        },
      ),
    ),
  );
  expect(selected.markdown).toBe("Original body");
  expect(f.queries.at(-1)?.[0]?.ids).toEqual([doc.revision]);
});

it("offers the Docs guide without a connected workspace or relay calls", async () => {
  const f = await fixture();
  const help = docTools(() => undefined).find(
    (tool) => tool.name === "doc_help",
  );
  if (!help) throw new Error("Missing doc_help");
  const client = f.client();
  const query = vi.spyOn(client, "query");
  const publish = vi.spyOn(client, "publish");
  const guide = await help.call(client, {}, {});
  expect(guide).toContain("buzz://plugin?id=buzz.docs");
  expect(guide).toContain("doc_get");
  expect(guide).toContain("doc_set");
  expect(guide).toContain("revision");
  expect(query).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});

it("rejects foreign-community and malformed doc links before querying", async () => {
  const f = await fixture();
  const original = f.seed("Plan", "Content");
  const get = f.tool("doc_get");
  const client = f.client();
  const query = vi.spyOn(client, "query");
  for (const args of [
    { url: docUrl(original, "https://other.example.test") },
    { url: "buzz://page?id=bad" },
    { url: docUrl(original, f.origin), id: original.id },
    { url: docUrl(original, f.origin), q: "Plan" },
    { q: "x".repeat(513) },
  ])
    await expect(get.call(client, {}, args)).rejects.toThrow();
  expect(query).not.toHaveBeenCalled();
  const channel = f.channels.get(original.channel);
  if (!channel) throw new Error("Missing channel");
  delete channel.roles[client.pubkey];
  await expect(
    get.call(
      client,
      {},
      {
        url: docUrl(original, f.origin).replace(
          "id=buzz.docs",
          "id=com.squareup.docs",
        ),
      },
    ),
  ).rejects.toThrow(/unavailable/);
});

it("gives agents an actionable deleted-doc restore path", async () => {
  const f = await fixture();
  const doc = f.seed("Plan", "Retained text");
  const deleted = await f.workspace.save(
    doc,
    { title: doc.title, markdown: "" },
    "delete",
  );
  const set = f.tool("doc_set"),
    restore = f.tool("doc_delete");
  await expect(
    set.call(
      f.client(),
      {},
      { ...deleted, title: "Plan", text: "Proposed text" },
    ),
  ).rejects.toThrow(/doc_history.*doc_delete.*restore:true/);
  const saved = JSON.parse(
    (await restore.call(
      f.client(),
      {},
      { ...deleted, restore: true, title: "Plan", text: "Retained text" },
    )) as string,
  );
  expect(saved).toMatchObject({ deleted: false, markdown: "Retained text" });
});

it("reports current content and merge instructions for an agent conflict", async () => {
  const f = await fixture();
  const doc = f.seed("Plan", "Original");
  const current = await f.edit(f.carl, doc, {
    title: "Plan",
    markdown: "Concurrent content",
  });
  const set = f.tool("doc_set");
  const failure = await set
    .call(f.client(), {}, { ...doc, title: "Plan", text: "Proposed text" })
    .catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toContain("call doc_get, merge");
  expect((failure as Error).message).toContain(current.id);
  expect((failure as Error).message).toContain("Concurrent content");
  expect((failure as Error).message).not.toContain("Your draft is kept");
  expect(f.heads.get(doc.id)?.content).toBe("Concurrent content");
});

it("rejects a revision without its edit channel before reading a file or allocating storage", async () => {
  const f = await fixture();
  const client = f.client();
  const read = vi.spyOn(client, "read");
  const set = f.tool("doc_set");
  await expect(
    set.call(
      client,
      {},
      {
        id: crypto.randomUUID(),
        revision: "a".repeat(64),
        title: "Plan",
        path: "draft.md",
      },
    ),
  ).rejects.toThrow(/channel and id from doc_get/);
  expect(read).not.toHaveBeenCalled();
  expect(f.channels.size).toBe(0);
});

it("uses stable, community-bound doc links across chat and OS ingress", () => {
  const doc = {
    id: "11111111-1111-4111-8111-111111111111",
    channel: "22222222-2222-4222-8222-222222222222",
  };
  const origin = "https://docs.example.test";
  const viewer = "a".repeat(64);
  const url = docUrl(doc, "wss://docs.example.test");
  expect(parseDocUrl(url)).toEqual({
    id: doc.id,
    channel: doc.channel,
    community: origin,
  });
  expect(parseBuzzLink(url)?.format).toBe("plugin");
  const target = buzzLinkTarget(url, {
    viewer,
    communityOrigin: origin,
  });
  expect(target).toMatchObject({
    kind: "plugin",
    pluginId: "buzz.docs",
    pageId: "docs",
    params: {
      id: doc.id,
      channel: doc.channel,
      community: origin,
      view: "doc",
    },
  });
  expect(deepLinkStep(url, { viewer, selected: origin })).toEqual({
    open: target,
  });

  const old = url.replace("id=buzz.docs", "id=com.squareup.docs");
  expect(parseDocUrl(old)).toEqual(parseDocUrl(url));
  expect(buzzLinkTarget(old, { viewer, communityOrigin: origin })).toEqual(
    target,
  );
  expect(deepLinkStep(old, { viewer, selected: origin })).toEqual({
    open: target,
  });

  const marketplace = `buzz://plugin?id=com.squareup.docs&page=docs&route.d=${doc.id}`;
  expect(parseDocUrl(marketplace)).toBeUndefined();
  expect(
    buzzLinkTarget(marketplace, { viewer, communityOrigin: origin }),
  ).toMatchObject({
    pluginId: "com.squareup.docs",
    params: { d: doc.id },
  });
  expect(parseDocUrl(`${url}&id=${doc.id}`)).toBeUndefined();
  expect(
    parseDocUrl(
      url.replace(
        "https%3A%2F%2Fdocs.example.test",
        "https%3A%2F%2Fevil%40docs.example.test",
      ),
    ),
  ).toBeUndefined();

  const viewUrl = docUrl(doc, "wss://docs.example.test", { edit: false });
  expect(viewUrl).toBe(`${url}&route.edit=false`);
  expect(parseDocUrl(viewUrl)).toEqual({
    id: doc.id,
    channel: doc.channel,
    community: origin,
    edit: false,
  });
  expect(
    parseDocUrl(viewUrl.replace("id=buzz.docs", "id=com.squareup.docs")),
  ).toEqual({
    id: doc.id,
    channel: doc.channel,
    community: origin,
    edit: false,
  });
  expect(
    buzzLinkTarget(viewUrl, { viewer, communityOrigin: origin }),
  ).toMatchObject({
    kind: "plugin",
    pluginId: "buzz.docs",
    pageId: "docs",
    params: {
      id: doc.id,
      channel: doc.channel,
      community: origin,
      view: "doc",
      edit: "false",
    },
  });
  expect(parseDocUrl(`${url}&route.edit=true`)).toEqual({
    id: doc.id,
    channel: doc.channel,
    community: origin,
  });
  expect(parseDocUrl(`${url}&route.edit=view`)).toBeUndefined();
  expect(parseDocUrl(`${viewUrl}&route.edit=true`)).toBeUndefined();
});

it("emits and reads view-mode links through doc_set and doc_get", async () => {
  const f = await fixture();
  const client = f.client(f.ned);
  const set = f.tool("doc_set");
  const get = f.tool("doc_get");
  const id = "99999999-9999-4999-8999-999999999999";

  const created = JSON.parse(
    String(
      await set.call(
        client,
        {},
        { id, title: "Weekly summary", text: "Digest body", mode: "view" },
      ),
    ),
  );
  const expected = docUrl(
    { id: created.id, channel: created.channel },
    f.origin,
    { edit: false },
  );
  expect(created.link).toBe(expected);
  expect(created.message).toBe(`[Weekly summary](<${expected}>)`);

  const verified = JSON.parse(
    String(await get.call(client, {}, { url: created.link })),
  );
  expect(verified.link).toBe(expected);
  expect(verified.message).toBe(`[Weekly summary](<${expected}>)`);
  expect(verified.markdown).toBe("Digest body");

  const updated = JSON.parse(
    String(
      await set.call(
        client,
        {},
        {
          id: created.id,
          channel: created.channel,
          revision: created.revision,
          title: "Weekly summary",
          text: "Updated digest body",
          mode: "view",
        },
      ),
    ),
  );
  expect(updated.link).toBe(expected);
  expect(updated.message).toBe(`[Weekly summary](<${expected}>)`);

  await expect(
    set.call(
      client,
      {},
      {
        id: created.id,
        channel: created.channel,
        revision: updated.revision,
        title: "Weekly summary",
        text: "Invalid mode",
        mode: "read",
      },
    ),
  ).rejects.toThrow(/mode must be "edit" or "view"/);
});

it("lists community docs for nonmembers, who can write only once the community can edit", async () => {
  const f = await fixture();
  const doc = f.seed("Community plan", "Public history", false);
  const access = f.workspace.generalAccess(doc);
  const base = await access.load(doc.channel);
  await access.save(base, { ...base, visibility: "public", joinRole: "guest" });
  const reader = f.client(f.carl);
  const page = await readDocsPage(
    (filters) => reader.query(filters),
    reader.pubkey,
    f.relay.pubkey,
  );
  expect(page.docs.map((entry) => entry.id)).toContain(doc.id);
  expect(f.channels.get(doc.channel)?.roles[f.carl.pubkey]).toBeUndefined();
  const set = f.tool("doc_set");
  await expect(
    set.call(
      reader,
      {},
      { ...doc, revision: doc.revision, title: "Tampered", text: "Denied" },
    ),
  ).rejects.toThrow(/write denied/);
  await f.workspace.save(doc, {
    title: doc.title,
    markdown: "Owner still edits",
  });
  expect((await f.workspace.open(doc)).markdown).toBe("Owner still edits");
  const latest = await access.load(doc.channel);
  await access.save(latest, { ...latest, joinRole: "member" });
  const listed = await readDocsPage(
    (filters) => reader.query(filters),
    reader.pubkey,
    f.relay.pubkey,
  );
  const [open] = listed.docs;
  if (!open) throw new Error("Community-editable doc is not listed");
  await set.call(
    reader,
    {},
    {
      id: open.id,
      channel: open.channel,
      revision: open.revision,
      title: open.title,
      text: "Edited by a nonmember",
    },
  );
  expect((await f.workspace.open(doc)).markdown).toBe("Edited by a nonmember");
  const editable = await access.load(doc.channel);
  await access.save(editable, { ...editable, visibility: "private" });
  expect(
    (
      await readDocsPage(
        (filters) => reader.query(filters),
        reader.pubkey,
        f.relay.pubkey,
      )
    ).docs,
  ).toEqual([]);
});

it("keeps a nonmember read-only on a community doc only admins can add people to", () => {
  const tags = [["public"], ["join_role", "member"]];
  const metadata = (...extra: string[][]) =>
    signed(keypair(), { kind: 39000, content: "", tags: [...tags, ...extra] });
  expect(canEditDoc(undefined, metadata())).toBe(true);
  expect(canEditDoc(undefined, metadata(["restricted"]))).toBe(false);
  expect(canEditDoc("member", metadata(["restricted"]))).toBe(true);
});

describe("doc_share", () => {
  async function sharing(
    options?: Parameters<typeof docsFixture>[0] & {
      authority?: Partial<{ viewer: string; community: string }> | undefined;
    },
  ) {
    const f = await fixture(options);
    const provider = createToolOperation("example.docs/share", (client) => ({
      viewer: options?.authority?.viewer ?? client.owner ?? "",
      community: options?.authority?.community ?? f.origin,
      check: () => {},
      release: () => {},
    }));
    const tool = docShareTool(() => f.workspace, provider);
    return {
      ...f,
      share(
        args: Record<string, unknown>,
        client: BuzzClient = f.client(),
        check = () => {},
      ) {
        nativeToolClient(client, {
          signal: new AbortController().signal,
          check,
        });
        return callSessionTool(
          client,
          { channel: crypto.randomUUID() },
          "doc_share",
          args,
          [tool],
        ).then((reply) => JSON.parse(reply as string));
      },
    };
  }
  it("shares an owner's doc its agent can't read, signed by the owner, without revealing the doc", async () => {
    const f = await sharing();
    const doc = f.seed("Secret plan", "Secret body", false);
    const { id, channel } = doc;
    const before = await f.share({ url: docUrl(doc, f.origin) });
    expect(before).toMatchObject({
      general: "private",
      members: [{ pubkey: f.viewer.pubkey, access: "owner" }],
    });
    expect(JSON.stringify(before)).not.toContain("Secret");
    expect(f.accepted).toEqual([]);
    const after = await f.share({
      id,
      channel,
      general: "edit",
      members: [
        { pubkey: f.sam.pubkey, access: "read" },
        { pubkey: f.ned.pubkey, access: "edit" },
      ],
    });
    expect(after.general).toBe("edit");
    expect(after.members).toEqual(
      expect.arrayContaining([
        { pubkey: f.sam.pubkey, access: "read" },
        { pubkey: f.ned.pubkey, access: "edit" },
      ]),
    );
    expect(new Set(f.accepted.map((event) => event.pubkey))).toEqual(
      new Set([f.viewer.pubkey]),
    );
    // Private doc opens view-only first, restricts Sam to guest, then opens
    // community edits so Sam can never briefly edit.
    expect(
      f.accepted.map((event) =>
        event.kind === 9002
          ? [9002, docTag(event, "visibility"), docTag(event, "join_role")]
          : [event.kind, docTag(event, "p"), docTag(event, "role")],
      ),
    ).toEqual([
      [9002, "open", "guest"],
      [9000, f.sam.pubkey, "guest"],
      [9002, undefined, "member"],
      [9000, f.ned.pubkey, "member"],
    ]);
    expect(f.channels.get(channel)?.visibility).toBe("public");
    const narrowed = await f.share({
      id,
      channel,
      general: "private",
      members: [{ pubkey: f.sam.pubkey, access: "remove" }],
    });
    expect(narrowed.general).toBe("private");
    expect(f.channels.get(channel)?.roles).not.toHaveProperty(f.sam.pubkey);
  });
  it("reads and narrows a doc whose storage holds another doc, but won't widen it", async () => {
    const f = await sharing();
    const { id, channel } = f.seed("Plan", "Work", false);
    const other = f.seed("Other", "Added by Sam", false);
    f.heads.set(
      other.id,
      signed(f.sam, {
        ...other.event,
        tags: other.event.tags.map((tag) =>
          tag[0] === "h" ? ["h", channel] : [...tag],
        ),
      }),
    );
    const storage = f.channels.get(channel);
    if (!storage) throw new Error("Missing doc storage");
    storage.visibility = "public";
    storage.joinRole = "guest";
    storage.roles[f.sam.pubkey] = "member";
    expect((await f.share({ id, channel })).general).toBe("view-only");
    // Refused as a whole: the removal isn't saved either.
    await expect(
      f.share({
        id,
        channel,
        general: "edit",
        members: [{ pubkey: f.sam.pubkey, access: "remove" }],
      }),
    ).rejects.toThrow(/other docs/);
    expect(f.accepted).toEqual([]);
    const narrowed = await f.share({
      id,
      channel,
      general: "private",
      members: [{ pubkey: f.sam.pubkey, access: "remove" }],
    });
    expect(narrowed).toMatchObject({
      general: "private",
      members: [{ pubkey: f.viewer.pubkey, access: "owner" }],
    });
  });
  it("restricts read members before raising an already-open doc to community edit", async () => {
    const f = await sharing();
    const { id, channel } = f.seed("Open plan", "Body", false);
    const storage = f.channels.get(channel);
    if (!storage) throw new Error("Missing doc storage");
    storage.visibility = "public";
    storage.joinRole = "guest";
    await f.share({
      id,
      channel,
      general: "edit",
      members: [{ pubkey: f.sam.pubkey, access: "read" }],
    });
    expect(
      f.accepted.map((event) =>
        event.kind === 9002
          ? [9002, docTag(event, "join_role")]
          : [event.kind, docTag(event, "p"), docTag(event, "role")],
      ),
    ).toEqual([
      [9000, f.sam.pubkey, "guest"],
      [9002, "member"],
    ]);
  });
  it.each([
    ["an agent the owner doesn't own", "caller", /unavailable/],
    ["a doc the owner only administers", "admin", /only docs their owner owns/],
    ["a call that ended while access was read", "ended", /ended/],
    ["another owner's access", "owner", /can’t change/],
    ["the calling agent granting itself admin", "self-admin", /can’t grant/],
    ["the calling agent granting itself edit", "self-edit", /can’t grant/],
    ["duplicate members", "duplicate", /once/],
    ["an empty member list", "empty", /1 to 20/],
    ["more than 20 members", "too-many", /1 to 20/],
    ["a mismatched authority viewer", "viewer", /no longer connected/],
    ["a mismatched authority community", "community", /no longer connected/],
  ] as const)("changes nothing for %s", async (_name, refusal, message) => {
    const f = await sharing({
      authority:
        refusal === "viewer"
          ? { viewer: "f".repeat(64) }
          : refusal === "community"
            ? { community: "https://other.example.test" }
            : undefined,
    });
    const { id, channel } = f.seed("Plan", "Work", false);
    const storage = f.channels.get(channel);
    if (!storage) throw new Error("Missing doc storage");
    if (refusal === "admin")
      storage.roles = {
        [f.sam.pubkey]: "owner",
        [f.viewer.pubkey]: "admin",
      };
    if (refusal === "owner") storage.roles[f.sam.pubkey] = "owner";
    const client = f.client(refusal === "caller" ? f.sam : f.carl);
    const members =
      refusal === "self-admin"
        ? [{ pubkey: f.carl.pubkey, access: "admin" }]
        : refusal === "self-edit"
          ? [{ pubkey: f.carl.pubkey, access: "edit" }]
          : refusal === "duplicate"
            ? [
                { pubkey: f.sam.pubkey, access: "read" },
                { pubkey: f.sam.pubkey, access: "edit" },
              ]
            : refusal === "empty"
              ? []
              : refusal === "too-many"
                ? Array.from({ length: 21 }, (_, index) => ({
                    pubkey: index.toString(16).padStart(64, "0"),
                    access: "read",
                  }))
                : [{ pubkey: f.sam.pubkey, access: "read" }];
    const stop = vi.fn();
    const call = f.share(
      {
        id,
        channel,
        ...(refusal === "empty" || refusal === "too-many"
          ? {}
          : { general: "edit" }),
        members,
      },
      client,
      () => {
        // The owner's reads have started, so the call was admitted.
        if (refusal === "ended" && f.queries.length) {
          stop();
          throw new Error("The agent's call has ended");
        }
      },
    );
    await expect(call).rejects.toThrow(message);
    if (refusal === "ended") expect(stop).toHaveBeenCalled();
    expect(f.accepted).toEqual([]);
  });
  it.each(["add", "role"] as const)(
    "publishes nothing when the agent's call ends after signing a member %s",
    async (kind) => {
      let ended = false;
      const f = await sharing({
        onSign(event) {
          if (event.kind === 9000) ended = true;
        },
      });
      const { id, channel } = f.seed("Plan", "Work", false);
      const storage = f.channels.get(channel);
      if (!storage) throw new Error("Missing doc storage");
      if (kind === "role") storage.roles[f.sam.pubkey] = "guest";
      await expect(
        f.share(
          {
            id,
            channel,
            members: [
              {
                pubkey: f.sam.pubkey,
                access: kind === "add" ? "read" : "edit",
              },
            ],
          },
          f.client(),
          () => {
            if (ended) throw new Error("The agent's call has ended");
          },
        ),
      ).rejects.toThrow(/ended/);
      expect(f.accepted).toEqual([]);
      expect(storage.roles[f.sam.pubkey]).toBe(
        kind === "role" ? "guest" : undefined,
      );
    },
  );
  it("reports a possibly saved write when confirmation fails and recovers on the next member removal", async () => {
    let dropNextRead = false;
    const f = await sharing({
      onPublish(event) {
        if (event.kind === 9000) dropNextRead = true;
      },
      onQuery() {
        if (dropNextRead) {
          dropNextRead = false;
          throw new Error("Relay read dropped");
        }
      },
    });
    const { id, channel } = f.seed("Plan", "Work", false);
    const storage = f.channels.get(channel);
    if (!storage) throw new Error("Missing doc storage");
    storage.roles[f.sam.pubkey] = "guest";
    await expect(
      f.share({
        id,
        channel,
        members: [{ pubkey: f.sam.pubkey, access: "edit" }],
      }),
    ).rejects.toThrow(
      new RegExp(`may have been saved: ${f.sam.pubkey} to edit`),
    );
    expect(storage.roles[f.sam.pubkey]).toBe("member");
    expect(
      f.session.memberAdministration.snapshot(channel).operation?.status,
    ).toBe("uncertain");
    const removed = await f.share({
      id,
      channel,
      members: [{ pubkey: f.sam.pubkey, access: "remove" }],
    });
    expect(
      removed.members.some(
        (member: { pubkey: string }) => member.pubkey === f.sam.pubkey,
      ),
    ).toBe(false);
    expect(storage.roles).not.toHaveProperty(f.sam.pubkey);
  });
  it("reports saved changes when the final readback or post-add read fails", async () => {
    let failOnSharingRead = 0;
    let sharingReadsAfterAccept = 0;
    const f = await sharing({
      onQuery(filters) {
        if (
          failOnSharingRead > 0 &&
          f.accepted.length > 0 &&
          filters.some((filter) => filter.kinds?.includes(39000))
        ) {
          sharingReadsAfterAccept++;
          if (sharingReadsAfterAccept >= failOnSharingRead)
            throw new Error("Relay read failed");
        }
      },
    });
    const { id, channel } = f.seed("Plan", "Work", false);
    // Fail the confirmation read right after the first member add is accepted.
    failOnSharingRead = 1;
    await expect(
      f.share({
        id,
        channel,
        members: [{ pubkey: f.sam.pubkey, access: "read" }],
      }),
    ).rejects.toThrow(
      new RegExp(`may have been saved: ${f.sam.pubkey} to read`),
    );
    expect(f.channels.get(channel)?.roles[f.sam.pubkey]).toBe("guest");

    // Reset and let setMember's confirmation read succeed, then fail the final
    // owned() readback.
    f.accepted.length = 0;
    sharingReadsAfterAccept = 0;
    failOnSharingRead = 2;
    await expect(
      f.share({
        id,
        channel,
        members: [{ pubkey: f.ned.pubkey, access: "edit" }],
      }),
    ).rejects.toThrow(
      new RegExp(
        `Only part of this change was saved: ${f.ned.pubkey} is set to edit`,
      ),
    );
  });
  it("checks an unconfirmed general-access change before applying a follow-up", async () => {
    let armDrop = true;
    let dropNextRead = false;
    const f = await sharing({
      onPublish(event) {
        if (armDrop && event.kind === 9002) {
          armDrop = false;
          dropNextRead = true;
        }
      },
      onQuery() {
        if (dropNextRead) {
          dropNextRead = false;
          throw new Error("Relay read dropped");
        }
      },
    });
    const { id, channel } = f.seed("Plan", "Work", false);
    await expect(
      f.share({ id, channel, general: "view-only" }),
    ).rejects.toThrow(/may have been saved: general access to view-only/);
    expect(f.session.channelDetails.snapshot(channel)?.status).toBe(
      "unconfirmed",
    );
    const updated = await f.share({ id, channel, general: "edit" });
    expect(updated.general).toBe("edit");
  });
  it("refuses to overwrite a concurrent member role change or write after losing ownership", async () => {
    let mutateAfterSingleDoc: (() => void) | undefined;
    const f = await sharing({
      onQuery(filters) {
        // singleDoc() runs right after before = owned() and right before
        // setMember()'s fresh sharing() read.
        if (
          mutateAfterSingleDoc &&
          filters.some(
            (filter) => filter.kinds?.includes(DOC_KIND) && filter.limit === 2,
          )
        ) {
          const run = mutateAfterSingleDoc;
          mutateAfterSingleDoc = undefined;
          run();
        }
      },
    });
    const doc1 = f.seed("Plan 1", "Work", false);
    const storage1 = f.channels.get(doc1.channel);
    if (!storage1) throw new Error("Missing doc storage");
    storage1.roles[f.sam.pubkey] = "guest";
    mutateAfterSingleDoc = () => {
      storage1.roles[f.sam.pubkey] = "admin";
    };
    await expect(
      f.share({
        id: doc1.id,
        channel: doc1.channel,
        members: [{ pubkey: f.sam.pubkey, access: "edit" }],
      }),
    ).rejects.toThrow(/access changed/);
    expect(storage1.roles[f.sam.pubkey]).toBe("admin");
    expect(f.accepted).toEqual([]);

    const doc2 = f.seed("Plan 2", "Work", false);
    const storage2 = f.channels.get(doc2.channel);
    if (!storage2) throw new Error("Missing doc storage");
    mutateAfterSingleDoc = () => {
      storage2.roles[f.viewer.pubkey] = "admin";
      storage2.roles[f.ned.pubkey] = "owner";
    };
    await expect(
      f.share({
        id: doc2.id,
        channel: doc2.channel,
        members: [{ pubkey: f.sam.pubkey, access: "read" }],
      }),
    ).rejects.toThrow(/only docs their owner owns/);
    expect(f.accepted).toEqual([]);
  });
});

it("imports a document from a UTF-8 path and returns a safe message reference", async () => {
  const f = await fixture();
  const client = f.client();
  const read = vi
    .spyOn(client, "read")
    .mockResolvedValue(new TextEncoder().encode("# Draft\n\nFrom a file."));
  const set = f.tool("doc_set"),
    get = f.tool("doc_get");
  const title = "A [plan] *with* `code` <b> &amp;\nnext line";
  const created = JSON.parse(
    (await set.call(
      client,
      {},
      { id: crypto.randomUUID(), title, path: "draft.md" },
    )) as string,
  );
  expect(read).toHaveBeenCalledWith("draft.md");
  const verified = JSON.parse(
    (await get.call(client, {}, { url: created.link })) as string,
  );
  expect(verified.markdown).toBe("# Draft\n\nFrom a file.");
  const tree = fromMarkdown(created.message);
  expect(tree.children).toMatchObject([
    {
      type: "paragraph",
      children: [
        {
          type: "link",
          url: created.link,
          children: [{ type: "text", value: title.replace(/\s+/g, " ") }],
        },
      ],
    },
  ]);
  const updated = JSON.parse(
    (await set.call(
      client,
      {},
      {
        id: verified.id,
        channel: verified.channel,
        revision: verified.revision,
        title,
        text: "Updated in place",
      },
    )) as string,
  );
  expect(updated.link).toBe(created.link);
  expect(updated.message).toBe(created.message);
  expect(updated.revision).not.toBe(created.revision);
  expect(f.channels.size).toBe(1);
});
