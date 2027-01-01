/**
 * Contract between the relay staff plugin and the native admin client.
 *
 * Only native code talks to a relay's admin API: it validates the admin
 * origin, connects only to vetted public addresses, builds every URL from
 * the closed request union below and signs each request with NIP-98. The
 * webview supplies typed fields, never a URL, path or method.
 */

import { abbreviatedPublicKey } from "../../shared/identity/public-key";

/** Wire shapes. Field names match the relay's `/api/admin/v1` JSON. */
export type StaffRole = "operator" | "moderator";
export type StaffRoleSource = "config" | "owner_fallback" | "db";

export type ProbeDto = {
  status: string;
  authMode: "nip98" | "disabled";
  role: StaffRole | null;
  source: StaffRoleSource | null;
  canAct: boolean;
  canStaff: boolean;
};

export type ReportAction =
  | "delete"
  | "kick"
  | "ban"
  | "timeout"
  | "dismiss"
  | "escalate";

export type ActionRecordDto = {
  id: string;
  requestId: string;
  actorPubkey: string;
  actorRole: StaffRole;
  action: ReportAction;
  status: "pending" | "enforcing" | "succeeded" | "failed" | "cancelled";
  reason: string | null;
  expiresAt: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ReportStatus =
  | "open"
  | "processing"
  | "resolved"
  | "dismissed"
  | "escalated";

export type ReportDto = {
  id: string;
  communityId: string;
  communityHost: string;
  reportEventId: string;
  reporterPubkey: string;
  targetKind: string;
  target: string;
  targetAuthorPubkey?: string | null;
  channelId?: string | null;
  reportType: string;
  note?: string | null;
  status: ReportStatus;
  resolvedBy?: string | null;
  resolvedAt?: string | null;
  actionId?: string | null;
  activeAction?: ActionRecordDto | null;
  createdAt: string;
};

export type ReportDetailDto = ReportDto & {
  message?: {
    authorPubkey: string;
    content: string;
    createdAt: string;
    deletedAt?: string | null;
  } | null;
};

export type ReportResolution = {
  status: ReportStatus;
  activeAction: ActionRecordDto | null;
};

export type FeedbackStatus = "new" | "reviewed" | "archived";

export type FeedbackSummaryDto = {
  id: string;
  communityId: string | null;
  communityHost: string | null;
  submitterPubkey: string;
  category?: string | null;
  bodySummary: string;
  status: FeedbackStatus;
  receivedAt: string;
};

export type FeedbackDto = {
  id: string;
  communityId: string | null;
  communityHost: string | null;
  eventId: string;
  submitterPubkey: string;
  category?: string | null;
  body: string;
  status: FeedbackStatus;
  /** Source event tags; `imeta` tags describe attachments. */
  tags: unknown;
  eventCreatedAt: string;
  receivedAt: string;
};

export type OperatorDto = {
  pubkey: string;
  effectiveRole: StaffRole;
  sources: StaffRoleSource[];
};

export type RestrictionDto = {
  pubkey: string;
  banned: boolean;
  banExpiresAt: string | null;
  banReason: string | null;
  mutedUntil: string | null;
  muteReason: string | null;
  actorPubkey: string;
  updatedAt: string;
};

export type Page<T> = { items: T[]; nextCursor: string | null };

export type CommunityDto = { id: string; host: string; icon: string | null };

export type MemberSearchDto = {
  pubkey: string;
  displayName: string | null;
  nip05: string | null;
  avatarUrl: string | null;
};

export type MemberDetailDto = {
  pubkey: string;
  profile: {
    displayName: string | null;
    nip05: string | null;
    avatarUrl: string | null;
    about: string | null;
  } | null;
  role: "owner" | "admin" | "member" | null;
  banned: boolean;
  mutedUntil: string | null;
  isStaff: boolean | null;
};

export type EventPreviewDto = {
  id: string;
  authorPubkey: string;
  kind: number;
  content: string;
  createdAt: string;
  deletedAt: string | null;
  channelId: string | null;
};

/** `pending`: the relay accepted the action but has not finished it. */
export type DirectActionDto =
  | { state: "succeeded"; actionId: string; replayed: boolean }
  | { state: "pending"; actionId: string; replayed: boolean };

export type BackfillState =
  | "pending"
  | "running"
  | "paused"
  | "blocked"
  | "failed"
  | "validating"
  | "completed";

export type BackfillAction =
  | "start"
  | "pause"
  | "resume"
  | "retry"
  | "validate";

/** One backfill as the relay reads it from PostgreSQL on every request. */
export type BackfillDto = {
  id: string;
  description: string;
  state: BackfillState;
  /** Opaque source position captured by `start`; null before it. */
  upperBound: unknown;
  /** Opaque greatest committed source position; null before the first. */
  checkpoint: unknown;
  generation: number;
  claim: { owner: string; until: string | null } | null;
  attempts: number;
  retryAt: string | null;
  retryEligible: boolean;
  batches: number;
  items: number;
  lastError: string | null;
  /** The worker's completing validation. */
  validation: {
    outcome: "success" | "failure";
    detail: string | null;
    at: string | null;
  } | null;
  /** The latest operator-requested validation. */
  diagnosticValidation: {
    outcome: "success" | "failure" | "current_state";
    detail: string | null;
    at: string;
    requestId: string;
  } | null;
  registeredAt: string;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  /** The answering relay's build has this definition. Pods may disagree. */
  inBuild: boolean;
  /** This backfill gates the answering relay's readiness. */
  gatesReadiness: boolean;
};

export type BackupVerifyState = "never" | "running" | "passed" | "failed";

/** A backup `buzz-admin backup create` made, from its folder's manifest. */
export type BackupDto = {
  /** The UTC timestamp `YYYYMMDDTHHMMSSZ` that names its folder. */
  id: string;
  createdAt: string;
  buzzVersion: string;
  postgresVersion: string;
  sizeBytes: number;
  objectCount: number;
  /** Relative to the relay's backup folder. */
  location: string;
  verify: {
    state: BackupVerifyState;
    requestId?: string | null;
    startedAt?: string | null;
    finishedAt?: string | null;
    error?: string | null;
  };
};

export type BackupDetailDto = BackupDto & {
  /** Flat values, plus `keepSeparately`: the secrets the backup leaves out. */
  manifest: Record<string, string | number | string[]>;
  verify: BackupDto["verify"] & {
    /** At most 100, sanitized by the relay. */
    findings: { kind: string; detail: string }[];
    truncated: boolean;
  };
};

export type BackupVerifyDto = {
  id: string;
  requestId: string;
  /** A verify the relay accepts only ever starts a run. */
  outcome: "started";
  replayed: boolean;
  backup?: BackupDto | null;
};

/**
 * A settled control. Refusals (`conflict`, `missing`, `reused`) arrive as a
 * `rejected` failure with codes `backfill_conflict`, `backfill_not_found` and
 * `request_id_reused`, whose message names the row's state at the refusal.
 * A `validate` answered `current_state` is not settled; see `unresolved`.
 */
export type BackfillControlDto = {
  id: string;
  action: BackfillAction;
  requestId: string;
  outcome:
    | "applied"
    | "unchanged"
    | "failed"
    | "success"
    | "failure"
    | "current_state";
  replayed: boolean;
  detail: string | null;
  backfill: BackfillDto | null;
};

/**
 * An operator command this app proposes, as the relay's command API takes it
 * (`{ kind, intent }`). Under dual control (`signers: 2`) the relay holds it
 * until a second operator approves; with one signer it runs on propose.
 */
export type CommandProposal =
  | { kind: "operator_upsert"; intent: { pubkey: string; role: StaffRole } }
  | { kind: "operator_remove"; intent: { pubkey: string } }
  | { kind: "backfill_start"; intent: { id: string } };

/**
 * A command as the relay returns it. snake_case, unlike the admin DTOs.
 * `kind` stays open: other operators' tools propose kinds this app doesn't.
 */
export type CommandDto = {
  id: string;
  kind: string;
  intent: Record<string, unknown>;
  target_community: string | null;
  proposed_by: string;
  proposed_at: string;
  approved_by: string | null;
  approved_at: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  executed_at: string | null;
  receipt: unknown;
  status: "pending" | "executed" | "cancelled";
  signers_required: number;
  /** What a pending deletion deletes; see `deletionTarget`. */
  target?: unknown;
};

const DELETIONS = ["community_deletion_approve", "user_deletion_approve"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOST = /^[a-z0-9.:[\]-]{1,261}$/i;

/** A deletion command's kind: its intent holds only a request ID and digest. */
export const isDeletion = (kind: string) => DELETIONS.includes(kind);

export type DeletionTarget =
  | { community_id: string; community_host: string }
  | { pubkey: string };

/**
 * What a deletion command deletes, as the relay reports it on a pending
 * command, or null when it's missing, malformed or for the other kind. Only
 * a named target can be approved: the intent alone doesn't say what goes.
 */
export function deletionTarget(
  command: Pick<CommandDto, "kind" | "target">,
): DeletionTarget | null {
  const target = command.target as Record<string, unknown> | null | undefined;
  if (!target || typeof target !== "object") return null;
  if (command.kind === "community_deletion_approve") {
    const { community_id: id, community_host: host } = target;
    return typeof id === "string" &&
      UUID.test(id) &&
      typeof host === "string" &&
      HOST.test(host)
      ? { community_id: id, community_host: host.toLowerCase() }
      : null;
  }
  if (command.kind === "user_deletion_approve") {
    const pubkey = normalizedPubkey(target.pubkey);
    return pubkey ? { pubkey } : null;
  }
  return null;
}

/**
 * An executed `backfill_start`'s receipt: the body the direct start route
 * answers. Executed is not success; its `outcome` may be `failed`.
 */
export function startReceipt(command: CommandDto): BackfillControlDto | null {
  const receipt = command.receipt as Partial<BackfillControlDto> | null;
  return command.kind === "backfill_start" &&
    command.status === "executed" &&
    typeof receipt?.outcome === "string"
    ? (receipt as BackfillControlDto)
    : null;
}

export type CommandListDto = { signers: 1 | 2; commands: CommandDto[] };

const KIND_LABELS: Record<string, string> = {
  operator_upsert: "Set staff role",
  operator_remove: "Remove staff",
  service_operator_grant: "Grant service operator",
  service_operator_revoke: "Revoke service operator",
  signer_mode: "Change approval mode",
  backfill_start: "Start backfill",
  nip_fi_policy: "Change NIP-FI policy",
  membership_policy: "Change membership policy",
  community_transfer: "Transfer community",
  community_deletion_approve: "Delete community",
  user_deletion_approve: "Delete user",
  channel_rename: "Rename channel",
  nip_fi_allowlist: "Change NIP-FI allowlist",
};

/** A readable name for a command kind; unknown kinds show as sent. */
export function commandLabel(kind: string) {
  return KIND_LABELS[kind] ?? kind;
}

const str = (value: unknown) => (typeof value === "string" ? value : null);

/** Control and bidirectional formatting characters, which could forge or
 * reorder the text around them. */
export const UNSAFE_TEXT =
  /[\p{Cc}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufff9-\ufffb]/u;

/** `text` with every unsafe character written as a `\uXXXX` escape. */
export const escapeUnsafe = (text: string) =>
  text.replace(
    new RegExp(UNSAFE_TEXT.source, "gu"),
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

/** The longest self-published name a summary repeats. */
const NAME_BOUND = 40;

/** A name someone else chose: capped, quoted and escaped. */
export function quotedName(name: string) {
  const points = [...name];
  return escapeUnsafe(
    JSON.stringify(
      points.length > NAME_BOUND
        ? `${points.slice(0, NAME_BOUND).join("")}…`
        : name,
    ),
  );
}

/** A lowercase hex key, or null for anything else. */
export function normalizedPubkey(value: unknown) {
  return typeof value === "string" && /^[0-9a-f]{64}$/i.test(value)
    ? value.toLowerCase()
    : null;
}

/**
 * One line naming what a command will do. The action and role come first;
 * `name` gives a target's display name (if any), shown quoted and capped
 * before their abbreviated npub. Kinds without a known intent fall back to
 * its JSON, with each pubkey in it rendered the same way.
 */
export function commandSummary(
  command: Pick<CommandDto, "kind" | "intent" | "target">,
  name: (pubkey: string) => string | null | undefined = () => undefined,
) {
  const intent = command.intent ?? {};
  const person = (pubkey: string) => {
    const key = abbreviatedPublicKey(pubkey) ?? pubkey;
    const known = name(pubkey);
    return known ? `${quotedName(known)} (${key})` : key;
  };
  const pubkey = normalizedPubkey(intent.pubkey);
  if (isDeletion(command.kind)) {
    const target = deletionTarget(command);
    const label = commandLabel(command.kind);
    if (target)
      return escapeUnsafe(
        `${label}: ${"pubkey" in target ? person(target.pubkey) : target.community_host}`,
      );
    const request = str(intent.request_id);
    return escapeUnsafe(request ? `${label} (request ${request})` : label);
  }
  switch (command.kind) {
    case "operator_upsert":
      if (pubkey && str(intent.role))
        return `Set role ${escapeUnsafe(String(intent.role))}: ${person(pubkey)}`;
      break;
    case "operator_remove":
      if (pubkey) return `Remove from staff: ${person(pubkey)}`;
      break;
    case "service_operator_grant":
      if (pubkey) return `Grant service operator: ${person(pubkey)}`;
      break;
    case "service_operator_revoke":
      if (pubkey) return `Revoke service operator: ${person(pubkey)}`;
      break;
    case "signer_mode":
      if (intent.signers === 1) return "Let one operator act alone";
      if (intent.signers === 2) return "Require a second operator's approval";
      break;
    case "backfill_start":
      if (str(intent.id))
        return `Start backfill ${escapeUnsafe(String(intent.id))}`;
      break;
    case "channel_rename": {
      const [from, to, host, channel] = [
        intent.expected_name,
        intent.new_name,
        intent.community_host,
        intent.channel_id,
      ].map(str);
      if (from !== null && to !== null && host && channel)
        return escapeUnsafe(
          `Rename channel ${channel} from ${JSON.stringify(from)} to ${JSON.stringify(to)} on ${host}`,
        );
      break;
    }
  }
  return escapeUnsafe(
    JSON.stringify(intent, (field, value) =>
      isPubkey(field, value) ? person(value.toLowerCase()) : value,
    ),
  );
}

/** A key field (`pubkey` or `*_pubkey`) holding a hex key. Digests and other
 * 64-hex values stay verbatim. */
const isPubkey = (field: string, value: unknown): value is string =>
  (field === "pubkey" || field.endsWith("_pubkey")) &&
  normalizedPubkey(value) !== null;

/** Every person a command's intent names at any depth, as lowercase hex,
 * with the field that names them. */
export function intentPeople(intent: Record<string, unknown> | null) {
  const found: [string, string][] = [];
  const walk = (value: unknown, field: string) => {
    if (isPubkey(field, value)) found.push([field, value.toLowerCase()]);
    else if (value && typeof value === "object")
      for (const [key, inner] of Object.entries(value))
        walk(inner, Array.isArray(value) ? field : key);
  };
  walk(intent ?? {}, "");
  return found;
}

/**
 * What a request is bound to. Native code refuses to send (`notSent`) unless
 * the signed-in identity is `signer` and a fresh discovery on `relay` still
 * advertises `origin`. A retry reuses the same context; it never retargets.
 */
export type StaffContext = {
  /** The community relay whose NIP-11 advertised the admin host (https origin). */
  relay: string;
  /** The validated admin origin returned by discovery. */
  origin: string;
  /** Hex pubkey that must sign. */
  signer: string;
};

export type ReportsQuery = {
  communityId?: string;
  status?: ReportDto["status"];
  limit?: number;
  /** Omit for the relay's escalated-only default; the console sends `"all"`. */
  scope?: "all";
};

/**
 * Every admin call the app can make. Writes carry their full frozen intent,
 * including `requestId`: mint it once per operation and reuse it on every
 * retry of an ambiguous outcome. Report writes follow three relay rules: an
 * enforcement resolve replays its `requestId` only while the report is
 * `processing`; a reopen replays its original success even after the report
 * is resolved again; Dismiss and Escalate don't deduplicate, so an uncertain
 * one is dropped and the user decides again.
 */
export type StaffRequest =
  | { route: "probe" }
  | { route: "listReports"; query: ReportsQuery }
  | { route: "getReport"; id: string }
  | {
      route: "resolveReport";
      id: string;
      action: ReportAction;
      requestId: string;
      /** Only for `timeout`. */
      expirationSecs?: number;
      reason?: string;
    }
  | { route: "reopenReport"; id: string; requestId: string; reason?: string }
  | { route: "cancelReport"; id: string; actionId: string }
  | { route: "listFeedback" }
  | { route: "getFeedback"; id: string }
  | { route: "setFeedbackStatus"; id: string; status: FeedbackStatus }
  | { route: "listOperators" }
  | { route: "putOperator"; pubkey: string; role: StaffRole }
  | { route: "deleteOperator"; pubkey: string }
  | {
      route: "listRestrictions";
      communityHost: string;
      cursor?: string;
      limit?: number;
    }
  | {
      route: "liftRestriction";
      communityHost: string;
      kind: "ban" | "timeout";
      pubkey: string;
    }
  | {
      route: "directAction";
      communityHost: string;
      action: "ban" | "timeout" | "delete";
      /** Hex pubkey for ban/timeout, hex event ID for delete. */
      target: string;
      requestId: string;
      reason?: string;
      /** Timeout only: required for timeout, absent for ban and delete. */
      expirationSecs?: number;
    }
  | { route: "listCommunities"; q?: string; cursor?: string; limit?: number }
  | {
      route: "searchMembers";
      communityHost: string;
      q: string;
      limit?: number;
    }
  | { route: "getMember"; communityHost: string; pubkey: string }
  | { route: "getEvent"; communityHost: string; id: string }
  | { route: "listBackfills" }
  | {
      route: "controlBackfill";
      id: string;
      action: BackfillAction;
      requestId: string;
    }
  | { route: "listCommands" }
  | {
      route: "proposeCommand";
      /** The command ID: a UUID v4 per user action, reused on every retry. */
      requestId: string;
      command: CommandProposal;
    }
  | { route: "approveCommand"; id: string }
  | { route: "cancelCommand"; id: string }
  | { route: "listBackups"; cursor?: string }
  | { route: "getBackup"; id: string }
  | { route: "verifyBackup"; id: string; requestId: string };

export type StaffResults = {
  probe: ProbeDto;
  listReports: ReportDto[];
  getReport: ReportDetailDto;
  resolveReport: ReportResolution;
  reopenReport: { status: "open" };
  cancelReport: ReportResolution;
  listFeedback: FeedbackSummaryDto[];
  getFeedback: FeedbackDto;
  setFeedbackStatus: { status: FeedbackStatus };
  listOperators: OperatorDto[];
  putOperator: OperatorDto;
  deleteOperator: { deleted: string };
  listRestrictions: Page<RestrictionDto>;
  liftRestriction: null;
  directAction: DirectActionDto;
  listCommunities: Page<CommunityDto>;
  searchMembers: { items: MemberSearchDto[] };
  getMember: MemberDetailDto;
  getEvent: EventPreviewDto;
  listBackfills: { backfills: BackfillDto[] };
  controlBackfill: BackfillControlDto;
  listCommands: CommandListDto;
  proposeCommand: CommandDto;
  approveCommand: CommandDto;
  cancelCommand: CommandDto;
  listBackups: { backups: BackupDto[]; cursor?: string | null };
  getBackup: BackupDetailDto;
  verifyBackup: BackupVerifyDto;
};

/**
 * Presentation category. The raw facts beside it are authoritative.
 * - `notSent`: refused before any byte left the app (bad input, context
 *   changed, address policy, DNS failure, signer locked). Safe to rebuild.
 * - `unauthorized`: 401, the relay did not accept the signature or roster.
 *   After a sent write, only beta's own error envelope (with its
 *   `WWW-Authenticate: Nostr` challenge) counts; otherwise `ambiguous`.
 * - `forbidden`: 403 (not staff, read-only mode). A staff target is refused
 *   with 409 `target_is_staff`, which is `rejected`.
 *   After a sent write, only beta's `forbidden` envelope counts.
 * - `unsupported`: a complete, zero-byte 404 or 405. The route is absent.
 * - `rejected`: any other complete 4xx (including coded 404, 409, 422). After
 *   a sent write, only with beta's exact error envelope; otherwise `ambiguous`.
 * - `intercepted`: an HTML page or redirect, such as an SSO or VPN gateway.
 * - `ambiguous`: transport error, 5xx, truncated or unreadable body. A write
 *   may have committed: retry with the same request.
 */
export type StaffFailureCategory =
  | "notSent"
  | "unauthorized"
  | "forbidden"
  | "unsupported"
  | "rejected"
  | "intercepted"
  | "ambiguous";

export type StaffFailure = {
  category: StaffFailureCategory;
  /** HTTP status, or null when no response arrived. */
  status: number | null;
  /** The whole response body was read within its cap. */
  bodyComplete: boolean;
  /** The body was read completely and was zero bytes. */
  bodyEmpty: boolean;
  /** The relay's `error.code`, e.g. `request_id_conflict`, `conflict`. */
  code: string | null;
  /** True only when native code refused before sending anything. */
  notSent: boolean;
  /**
   * The response was a 401 or 403 from anyone (relay or gateway): re-check
   * access. Independent of `category`; a sent write may still be ambiguous.
   */
  authLost: boolean;
  /** Plain-language detail, safe to show. */
  message: string;
};

export type StaffOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; failure: StaffFailure };

/** Only a fully read, empty 404/405 means the relay lacks the route. */
export function unsupported(failure: StaffFailure) {
  return (
    (failure.status === 404 || failure.status === 405) &&
    failure.bodyComplete &&
    failure.bodyEmpty
  );
}

/**
 * The write may have landed. Keep the frozen request (same `requestId`) and
 * offer a retry instead of minting a new operation.
 */
export function ambiguous(failure: StaffFailure) {
  return failure.category === "ambiguous";
}

/**
 * The `current_state` detail for a backfill validation that may still be
 * running (relay `buzz-db` `store/backfill/operator.rs` `VALIDATION_BUSY`).
 * A resend of a running validation gets this answer. Any other detail (never
 * started, not in the build, a step error, the time bound) repeats on every
 * resend, so it settles the request.
 */
const VALIDATION_RUNNING = "another validation of this backfill is running";

/**
 * Also unresolved, so retried with the same request: a `pending` direct
 * action, a backfill validation answered `current_state` while it may
 * still be running, which the relay does not settle.
 */
export function unresolved(outcome: StaffOutcome<unknown>) {
  if (!outcome.ok) return ambiguous(outcome.failure);
  const value = outcome.value as {
    state?: unknown;
    action?: unknown;
    outcome?: unknown;
    detail?: unknown;
  } | null;
  return (
    value?.state === "pending" ||
    (value?.action === "validate" &&
      value.outcome === "current_state" &&
      value.detail === VALIDATION_RUNNING)
  );
}

/** The feedback attachment named by an `imeta` tag. */
export type AttachmentRef = {
  feedbackId: string;
  /** Lowercase hex SHA-256 of the blob. */
  sha256: string;
  mime: string;
  size: number;
};

export type SaveResult =
  | { state: "saved" }
  | { state: "cancelled" }
  | { state: "failed"; failure: StaffFailure };

export interface RelayStaffBackend {
  /** False in browser and dev-broker builds, where the console stays hidden. */
  readonly available: boolean;
  /**
   * Unsigned. Reads `admin_api` from `relay`'s NIP-11 and returns the
   * validated https public origin, or null when absent or invalid. Never
   * sends `/probe`.
   */
  discover(relay: string): Promise<string | null>;
  request<R extends StaffRequest>(
    context: StaffContext,
    request: R,
  ): Promise<StaffOutcome<StaffResults[R["route"]]>>;
  /** Image preview bytes, checked against the expected hash, type and size. */
  attachment(
    context: StaffContext,
    ref: AttachmentRef,
  ): Promise<StaffOutcome<Uint8Array>>;
  /** Native save dialog, then a validated fetch written to the chosen file. */
  saveAttachment(
    context: StaffContext,
    ref: AttachmentRef,
  ): Promise<SaveResult>;
}
