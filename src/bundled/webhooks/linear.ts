// Linear webhook deliveries reach the gateway with `event.type` set to the
// resource type, lowercased, a dot and the action: `issue.create`,
// `comment.create`, `projectupdate.create`. The payload is Linear's body.

export const LINEAR_MESSAGE = `"Linear " + event.type + (payload.type == "Issue" ? ": " + payload.data.identifier + " " + payload.data.title : "")`;

// An issue's comments share its ID, so they reply in the issue's thread.
export const LINEAR_GROUP_ID = `payload.type == "Comment" && has(payload.data.issueId) && payload.data.issueId != null ? payload.data.issueId : payload.type == "Issue" ? payload.data.id : payload.type + ":" + payload.data.id`;

// The gateway limits an expression to 4 KiB, and CEL has no variables, so
// `[payload.data].map(d, …)[0]` stands in for one.
export const LINEAR_CARD_LAYOUT = String.raw`[payload.data].map(d, {
  "schema": "card-layout",
  "version": "2",
  "payload": {
    "label": "Linear " + payload.type,
    "accent": payload.type == "Issue" ? (
        has(d.state) && d.state.type == "completed" ? "success"
        : has(d.priority) && d.priority == 1 ? "danger" : "neutral")
      : has(d.health) ? (d.health == "onTrack" ? "success" : d.health == "atRisk" ? "warning" : "danger")
      : "neutral",
    "settled": payload.type == "Issue" && has(d.state) && d.state.type in ["completed", "canceled"],
    "blocks": [
      {
        "type": "header",
        "text": "Linear",
        "reference": payload.type == "Issue" && has(d.identifier) ? d.identifier
          : payload.type == "Comment" && has(d.issue) && has(d.issue.identifier) ? d.issue.identifier : null,
        "status": payload.action == "create" ? "New" : payload.action == "update" ? "Updated"
          : payload.action == "remove" ? "Removed" : payload.action
      },
      {
        "type": "title",
        "text": payload.type == "Issue" && has(d.title) ? d.title
          : payload.type == "Comment" && has(d.issue) && has(d.issue.title) ? d.issue.title
          : payload.type == "ProjectUpdate" && has(d.project) ? d.project.name
          : payload.type + " " + payload.action,
        "url": has(payload.url) ? payload.url : null
      },
      {
        "type": "fields",
        "items": (payload.type == "Issue" ?
          (has(d.state) ? [{"label": "State", "value": d.state.name}] : [])
          + (has(d.assignee) && d.assignee != null ? [{"label": "Assignee", "value": d.assignee.name}] : [])
          + (has(d.labels) && size(d.labels) > 0 ? [{"label": "Labels", "value":
              d.labels[0].name + (size(d.labels) > 1 ? ", " + d.labels[1].name : "")
              + (size(d.labels) > 2 ? ", " + d.labels[2].name : "")
              + (size(d.labels) > 3 ? " +" + string(size(d.labels) - 3) : "")}] : [])
          + (has(d.project) && d.project != null ? [{"label": "Project", "value": d.project.name}] : [])
          : has(d.health) ? [{"label": "Health", "value": d.health == "onTrack" ? "On track" : d.health == "atRisk" ? "At risk" : "Off track"}] : [])
      },
      {
        "type": "context",
        "items": (has(d.team) ? [d.team.name] : [])
          + (has(payload.actor) && payload.actor != null && has(payload.actor.name) ? [payload.actor.name] : [])
      }
    ] + (has(d.body) && type(d.body) == string && size(d.body) <= 6000 && d.body.matches("\\S")
      ? [{"type": "text", "text": d.body}] : [])
  }
})[0]`;

const ISSUE_EVENTS = '["issue.create", "issue.update"]';
const STATE_CHANGED =
  'event.type == "issue.update" && has(payload.updatedFrom) && has(payload.updatedFrom.stateId)';

/** Filters a channel manager can pick, each a CEL expression over `event` and `payload`. */
export const LINEAR_FILTERS: readonly Readonly<{
  label: string;
  expression: string;
}>[] = [
  {
    label: "New issues",
    expression: 'event.provider == "linear" && event.type == "issue.create"',
  },
  {
    label: "Issue status changes",
    expression: `event.provider == "linear" && ${STATE_CHANGED}`,
  },
  {
    label: "Issues completed or canceled",
    expression: `event.provider == "linear" && ${STATE_CHANGED} && has(payload.data.state) && payload.data.state.type in ["completed", "canceled"]`,
  },
  {
    // Priority 0 means none, so 1 (Urgent) and 2 (High) are the ones to keep.
    label: "Urgent or High priority issues",
    expression: `event.provider == "linear" && event.type in ${ISSUE_EVENTS} && has(payload.data.priority) && payload.data.priority in [1, 2]`,
  },
  {
    label: "Issues labeled Bug (edit the label)",
    expression: `event.provider == "linear" && event.type in ${ISSUE_EVENTS} && has(payload.data.labels) && payload.data.labels.exists(l, l.name == "Bug")`,
  },
  {
    label: "Issues in project Website (edit the project)",
    expression: `event.provider == "linear" && event.type in ${ISSUE_EVENTS} && has(payload.data.project) && payload.data.project != null && payload.data.project.name == "Website"`,
  },
  {
    label: "New project updates",
    expression:
      'event.provider == "linear" && event.type == "projectupdate.create"',
  },
  {
    // Linear's `actor.type` is "user" for a person. The actor is missing when its account was deleted.
    label: "Changes made by people, not integrations",
    expression:
      'event.provider == "linear" && (!has(payload.actor) || payload.actor == null || payload.actor.type == "user")',
  },
];

export function summarizeLinearFilter(source: string) {
  const expression = source.trim();
  return LINEAR_FILTERS.find((filter) => filter.expression === expression)
    ?.label;
}

const user = { id: "u1", type: "user", name: "Grace Sample" };
const team = { id: "t1", key: "ENG", name: "Engineering" };
const issue = {
  id: "5b1d2c3e-0000-4000-8000-000000000001",
  identifier: "ENG-142",
  title: "Fix login redirect loop",
  priority: 2,
  priorityLabel: "High",
  state: { id: "s1", name: "In Progress", type: "started", color: "#f2c94c" },
  assignee: { id: "u2", name: "Ada Example" },
  labels: [
    { id: "l1", name: "Bug", color: "#eb5757" },
    { id: "l2", name: "Auth", color: "#5e6ad2" },
  ],
  project: { id: "p1", name: "Website" },
  team,
  url: "https://linear.app/example/issue/ENG-142/fix-login-redirect-loop",
};
const envelope = {
  createdAt: "2026-01-15T10:00:00.000Z",
  organizationId: "o1",
  webhookId: "w1",
  webhookTimestamp: 1768471200000,
};

/** One sample delivery for each kind of event the card handles. */
export const LINEAR_SAMPLES: readonly Readonly<{
  id: string;
  label: string;
  payload: Record<string, unknown>;
}>[] = [
  {
    id: "issue.update",
    label: "Issue updated",
    payload: {
      action: "update",
      type: "Issue",
      actor: user,
      data: {
        ...issue,
        state: { id: "s2", name: "Done", type: "completed", color: "#5e6ad2" },
      },
      updatedFrom: { stateId: "s1", updatedAt: "2026-01-15T09:00:00.000Z" },
      url: issue.url,
      ...envelope,
    },
  },
  {
    id: "issue.create",
    label: "Issue created",
    payload: {
      action: "create",
      type: "Issue",
      actor: user,
      data: issue,
      url: issue.url,
      ...envelope,
    },
  },
  {
    id: "comment.create",
    label: "Comment added",
    payload: {
      action: "create",
      type: "Comment",
      actor: user,
      data: {
        id: "c1",
        body: "I can reproduce this on the staging site. It loops after the second redirect.",
        issueId: issue.id,
        issue: {
          id: issue.id,
          identifier: issue.identifier,
          title: issue.title,
          url: issue.url,
        },
        user,
        url: `${issue.url}#comment-c1`,
      },
      url: `${issue.url}#comment-c1`,
      ...envelope,
    },
  },
  {
    id: "projectupdate.create",
    label: "Project update posted",
    payload: {
      action: "create",
      type: "ProjectUpdate",
      actor: user,
      data: {
        id: "pu1",
        body: "The new sign-in flow is behind schedule. We expect to ship next week.",
        health: "atRisk",
        project: {
          id: "p1",
          name: "Website",
          url: "https://linear.app/example/project/website",
        },
        user,
        url: "https://linear.app/example/project/website/updates",
      },
      url: "https://linear.app/example/project/website/updates",
      ...envelope,
    },
  },
];

export const LINEAR_SETUP =
  "Only a Linear workspace admin can add the webhook: in Linear, open Settings → API and create a webhook with this URL. Linear generates the signing secret, so paste it here. You can replace it later with Reset secret.";
