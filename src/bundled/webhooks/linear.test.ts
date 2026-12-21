import { expect, it } from "vitest";
import { validateCardLayout } from "./card-layout";
import {
  LINEAR_CARD_LAYOUT,
  LINEAR_FILTERS,
  LINEAR_GROUP_ID,
  LINEAR_MESSAGE,
  LINEAR_SAMPLES,
  summarizeLinearFilter,
} from "./linear";
import { evaluatePreview } from "./preview";

type Payload = Record<string, unknown>;

const sample = (id: string): Payload => {
  const found = LINEAR_SAMPLES.find((entry) => entry.id === id);
  if (!found) throw new Error(id);
  return structuredClone(found.payload);
};
const data = (payload: Payload) => payload.data as Payload;

function evaluate(expression: string, payload: Payload, provider = "linear") {
  const result = evaluatePreview({
    provider,
    expression,
    sample: JSON.stringify(payload),
  });
  if ("error" in result) throw new Error(result.error);
  return JSON.parse(result.messageData);
}

function card(payload: Payload) {
  const message = evaluate(LINEAR_CARD_LAYOUT, payload);
  expect(message.schema).toBe("card-layout");
  const layout = validateCardLayout(message.payload, message.version);
  if (!layout) throw new Error("not a valid card");
  return layout;
}

const fields = (payload: Payload) =>
  card(payload).blocks.find((block) => block.type === "fields");

it("fits the gateway's expression size limit", () => {
  for (const expression of [LINEAR_CARD_LAYOUT, LINEAR_GROUP_ID])
    expect(new TextEncoder().encode(expression).length).toBeLessThanOrEqual(
      4096,
    );
});

it("shows an updated issue with its details", () => {
  expect(card(sample("issue.update"))).toEqual({
    label: "Linear Issue",
    accent: "success",
    settled: true,
    blocks: [
      {
        type: "header",
        text: "Linear",
        reference: "ENG-142",
        status: "Updated",
        icon: undefined,
      },
      {
        type: "title",
        text: "Fix login redirect loop",
        url: "https://linear.app/example/issue/ENG-142/fix-login-redirect-loop",
      },
      {
        type: "fields",
        items: [
          { label: "State", value: "Done", url: undefined },
          { label: "Assignee", value: "Ada Example", url: undefined },
          { label: "Labels", value: "Bug, Auth", url: undefined },
          { label: "Project", value: "Website", url: undefined },
        ],
      },
      { type: "context", items: ["Engineering", "Grace Sample"] },
    ],
  });
});

it("leaves out what an issue doesn't have", () => {
  const payload = sample("issue.create");
  Object.assign(data(payload), { labels: [], project: null });
  delete data(payload).assignee;
  delete payload.actor;
  expect(fields(payload)).toMatchObject({
    items: [{ label: "State", value: "In Progress" }],
  });
  expect(card(payload).blocks.at(-1)).toEqual({
    type: "context",
    items: ["Engineering"],
  });
});

it("lists the first three labels and counts the rest", () => {
  const payload = sample("issue.create");
  data(payload).labels = ["A", "B", "C", "D", "E"].map((name) => ({
    id: name,
    name,
  }));
  expect(fields(payload)).toMatchObject({
    items: expect.arrayContaining([{ label: "Labels", value: "A, B, C +2" }]),
  });
});

it("shows a comment under its issue", () => {
  const layout = card(sample("comment.create"));
  expect(layout.blocks).toEqual([
    {
      type: "header",
      text: "Linear",
      reference: "ENG-142",
      status: "New",
      icon: undefined,
    },
    expect.objectContaining({ type: "title", text: "Fix login redirect loop" }),
    { type: "context", items: ["Grace Sample"] },
    {
      type: "text",
      text: "I can reproduce this on the staging site. It loops after the second redirect.",
    },
  ]);
});

it("shows a project update with its project and health", () => {
  const layout = card(sample("projectupdate.create"));
  expect(layout.accent).toBe("warning");
  expect(layout.blocks).toContainEqual(
    expect.objectContaining({ type: "title", text: "Website" }),
  );
  expect(layout.blocks).toContainEqual({
    type: "fields",
    items: [{ label: "Health", value: "At risk", url: undefined }],
  });
});

it("still shows a card for an event it has no layout for", () => {
  const payload: Payload = {
    action: "create",
    type: "Reaction",
    actor: { id: "u1", type: "user", name: "Grace Sample" },
    data: { id: "r1", emoji: "thumbsup" },
  };
  expect(card(payload).blocks).toContainEqual(
    expect.objectContaining({ type: "title", text: "Reaction create" }),
  );
  expect(evaluate(LINEAR_GROUP_ID, payload)).toBe("Reaction:r1");
});

it("names the message for the issue", () => {
  expect(evaluate(LINEAR_MESSAGE, sample("issue.update"))).toBe(
    "Linear issue.update: ENG-142 Fix login redirect loop",
  );
  expect(evaluate(LINEAR_MESSAGE, sample("comment.create"))).toBe(
    "Linear comment.create",
  );
});

it("groups an issue and its comments under the issue's ID", () => {
  const issue = evaluate(LINEAR_GROUP_ID, sample("issue.update"));
  expect(issue).toBe(data(sample("issue.create")).id);
  expect(evaluate(LINEAR_GROUP_ID, sample("comment.create"))).toBe(issue);
  expect(evaluate(LINEAR_GROUP_ID, sample("projectupdate.create"))).toBe(
    "ProjectUpdate:pu1",
  );
});

function matching(label: string, payload: Payload) {
  const filter = LINEAR_FILTERS.find((entry) => entry.label.startsWith(label));
  if (!filter) throw new Error(label);
  return evaluate(filter.expression, payload) === true;
}

it("matches each filter example only to the events it names", () => {
  const created = sample("issue.create");
  const done = sample("issue.update");
  const movedOn = sample("issue.update");
  data(movedOn).state = { id: "s3", name: "Todo", type: "unstarted" };
  const edited = sample("issue.update");
  edited.updatedFrom = { title: "Old title" };
  const canceled = sample("issue.update");
  data(canceled).state = { id: "s4", name: "Canceled", type: "canceled" };
  const lowPriority = sample("issue.update");
  data(lowPriority).priority = 0;
  const unlabeled = sample("issue.create");
  data(unlabeled).labels = [];
  const otherProject = sample("issue.create");
  data(otherProject).project = null;
  const comment = sample("comment.create");
  const projectUpdate = sample("projectupdate.create");
  const byIntegration = sample("issue.update");
  byIntegration.actor = { id: "a1", type: "application", name: "Sync" };
  const deletedActor = sample("issue.update");
  deletedActor.actor = null;

  const cases: [string, Payload[], Payload[]][] = [
    ["New issues", [created], [done, comment, projectUpdate]],
    ["Issue status changes", [done, movedOn], [created, edited, comment]],
    [
      "Issues completed or canceled",
      [done, canceled],
      [movedOn, edited, created],
    ],
    ["Urgent or High", [created, done], [lowPriority, comment, projectUpdate]],
    ["Issues labeled", [created], [unlabeled, comment]],
    ["Issues in project", [created], [otherProject, comment]],
    ["New project updates", [projectUpdate], [created, comment]],
    [
      "Changes made by people",
      [created, comment, deletedActor],
      [byIntegration],
    ],
  ];
  expect(cases).toHaveLength(LINEAR_FILTERS.length);
  for (const [label, yes, no] of cases) {
    expect(yes.map((payload) => matching(label, payload))).toEqual(
      yes.map(() => true),
    );
    expect(no.map((payload) => matching(label, payload))).toEqual(
      no.map(() => false),
    );
  }
});

it("doesn't match other providers' events", () => {
  for (const { expression } of LINEAR_FILTERS)
    expect(
      evaluate(
        expression,
        { event: { event_type: "incident.triggered" } },
        "pagerduty",
      ),
    ).toBe(false);
});

it("names a filter example by its label and leaves other filters alone", () => {
  for (const { label, expression } of LINEAR_FILTERS)
    expect(summarizeLinearFilter(` ${expression} `)).toBe(label);
  expect(summarizeLinearFilter("true")).toBeUndefined();
});
