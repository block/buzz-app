import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import type { RelaySession } from "../relay/session";
import { WorkspaceNameConflict } from "../relay/sidebar-edits";
import type { Lineup } from "../channel-templates/model";
import { useChannelTemplates } from "../channel-templates/local";
import { useTemplateAgents } from "../channel-templates/useTemplateAgents";
import { TemplateAgentsStatus } from "../channel-templates/TemplateAgentsStatus";
import { emptyLineup, parseLineup } from "../channel-templates/model";
import { Button } from "../../shared/design-system/ui/Button";
import type { Dialog } from "../../shared/design-system/ui/Dialog";
import { Select } from "../../shared/design-system/ui/Select";
import { Input } from "../../shared/design-system/ui/Input";
import { Field } from "../../shared/design-system/ui/Field";
import { readView, writeView } from "../../shared/view-state";
import {
  emptyWorkspace,
  readWorkspace,
  projectTemplateId,
  projectDefault,
  projectTemplate,
  workspaceCanvas,
  type Workspace,
  appliedTemplate,
} from "./workspace";
import { useLifetime } from "./Lifetime";
import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";

const draftClearFailed = msg`Saved settings loaded, but the old draft couldn’t be cleared on this device.`;
const draftSaveFailed = msg`Your draft couldn’t be saved on this device. No new changes were sent.`;
const confirmedNameRetainFailed = msg`The confirmed workspace name couldn’t be retained on this device. Keep this dialog open to retry.`;
const confirmedCanvasWriteFailed = msg`The confirmed Canvas revision couldn’t be saved on this device. Name and lifetime were not sent; keep this dialog open to retry.`;
const projectDraftClearFailed = msg`Workspace defaults are confirmed, but the saved draft couldn’t be cleared on this device.`;
const chatDraftClearFailed = msg`Changes are confirmed, but the saved draft couldn’t be cleared on this device. Retry to finish without resending confirmed changes.`;
const defaultsUnavailable = msg`Workspace defaults are unavailable.`;
import {
  ChatInstructions,
  ChatSettingsDialog,
  instructionsCanvas,
} from "./ChatSettingsDialog";
import { ChannelDurationField } from "../../bundled/channels/ChannelDurationField";
import { SidebarSectionEmojiInput } from "../../bundled/channels/SidebarSectionEmojiInput";

type Target =
  | { kind: "project"; id: string; name: string; icon?: string | undefined }
  | { kind: "chat"; id: string; name: string };
class CanvasSettingsError extends Error {}

type SettingsError =
  | string
  | MessageDescriptor
  | { confirmedFailure: string | MessageDescriptor }
  | { savedNameFailure: string | MessageDescriptor };

/** The raw failure a partial-confirmation error carries behind its prefix. */
function carriedFailureText(error: SettingsError | null): string {
  if (!error || typeof error === "string") return error ?? "";
  if ("confirmedFailure" in error && typeof error.confirmedFailure === "string")
    return error.confirmedFailure;
  if ("savedNameFailure" in error && typeof error.savedNameFailure === "string")
    return error.savedNameFailure;
  return "";
}

export function WorkspaceSettings({
  session,
  scope,
  target,
  close,
  signal,
  finalFocus,
}: {
  session: RelaySession;
  scope: string;
  target: Target;
  close(): void;
  signal?: AbortSignal | undefined;
  finalFocus?: ComponentProps<typeof Dialog>["finalFocus"];
}) {
  const { t } = useLingui();
  const [workspace, setWorkspace] = useState<Workspace>(emptyWorkspace);
  const [raw, setRaw] = useState<string>();
  const [base, setBase] = useState<string>();
  const [recipeId, setRecipeId] = useState("");
  const [savedLineup, setLineup] = useState<Lineup>(emptyLineup);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadingCanvas, setLoadingCanvas] = useState(false);
  // Partial confirmation carries the captured raw failure behind a translated prefix.
  const [error, setError] = useState<SettingsError | null>(null);
  // Semantic feedback, translated at render so a locale change re-renders it.
  const [draftConflict, setDraftConflict] = useState(false);
  const [partialStatus, setPartialStatus] = useState<
    "not-loaded" | "unsaved" | null
  >(null);
  const [canvasError, setCanvasError] = useState(false);
  const [reloadConfirmed, setReloadConfirmed] = useState(false);
  // Untouched until a choice here; until then the list shows the applied one.
  const [selectedTemplate, setSelectedTemplate] = useState<string>();
  const [appliedTemplateId] = useState(() =>
    target.kind === "project"
      ? appliedTemplate.read(session.scope, target.id)
      : "",
  );
  const templates = useChannelTemplates();
  const chosen = templates.find(({ id }) => id === selectedTemplate);
  const templateSetup = useTemplateAgents(session, chosen);
  // A chosen channel template replaces the saved agents with its own here.
  const lineup: Lineup = chosen
    ? { teamIds: [], agents: templateSetup.agents, canvas: savedLineup.canvas }
    : savedLineup;
  const [projectName, setProjectName] = useState(target.name);
  const [nameConflict, setNameConflict] = useState(false);
  const confirmedName = useRef(target.name);
  const renamedName = useRef<string | undefined>(undefined);
  const keptName = useRef(target.name);
  const initialIcon = target.kind === "project" ? (target.icon ?? "") : "";
  const [icon, setIcon] = useState(initialIcon);
  const confirmedIcon = useRef(initialIcon);
  const keptIcon = useRef(initialIcon);
  const nextName = projectName.trim();
  const nameChanged =
    target.kind === "project" && nextName !== confirmedName.current;
  const iconChanged =
    target.kind === "project" && icon !== confirmedIcon.current;
  const nameError =
    target.kind === "project" && (!nextName || nextName.length > 256)
      ? "Use a workspace name of 1–256 characters."
      : undefined;
  const alive = useRef(true);
  const inFlight = useRef(false);
  const confirmedCanvas = useRef("");
  const confirmedWorkspace = useRef("");
  const historical = useRef<{ canvas: string; workspace: string }>(undefined);
  // What reopening would show: the saved settings, or this device's kept draft.
  const kept = useRef("");
  const snapshot = (canvas: string | undefined, { agents, teamIds }: Lineup) =>
    JSON.stringify([canvas, agents, teamIds]);
  const canvasAvailable =
    target.kind === "project" || !!session.canvas?.available;
  const lifetime = useLifetime({
    session,
    id: target.id,
    signal,
    enabled: target.kind === "chat" && !!session.channelDetails?.available,
  });
  const active = () => alive.current && !signal?.aborted;
  // Persisted draft keys predate Solo; a chat's draft keeps its old prefix.
  const key = `solo:workspace-draft:${target.kind}:${target.id}`;
  const adopt = (canvas: string) => {
    try {
      const value = readWorkspace(canvas);
      setWorkspace(value);
      setRaw(undefined);
      const normalized = instructionsCanvas(value, undefined);
      historical.current =
        normalized === undefined
          ? { canvas, workspace: JSON.stringify(value) }
          : undefined;
      // Dirty tracking follows the form's normalized legacy instructions.
      return normalized ?? JSON.stringify(value);
    } catch {
      setRaw(canvas);
      return canvas;
    }
  };
  const load = async (replace = false) => {
    if (inFlight.current || !canvasAvailable || !active()) return;
    inFlight.current = true;
    setLoadingCanvas(true);
    setError(null);
    setDraftConflict(false);
    setCanvasError(false);
    try {
      let content = "",
        revision: string | undefined,
        defaults = emptyLineup();
      if (target.kind === "project") {
        await session.channelKit.refresh();
        if (!active()) return;
        const kit = session.channelKit.snapshot();
        if (kit.status !== "ready") {
          // The raw external state error stays verbatim; the owned message only fills the nullish gap.
          if (alive.current) {
            setError(kit.error ?? defaultsUnavailable);
            setCanvasError(true);
          }
          return;
        }
        await session.sidebarPreferences.refresh();
        if (!active()) return;
        const groups = session.sidebarPreferences.snapshot().data;
        const group = groups?.sections.find(({ id }) => id === target.id);
        if (group) {
          confirmedName.current = group.name;
          confirmedIcon.current = group.icon ?? "";
        }
        const id = await projectTemplateId(target.id);
        if (!active()) return;
        // Tombstones still own the revision even though they supply no defaults.
        const entry = kit.entries.find(
          (entry) =>
            entry.record.value.type === "template" &&
            entry.record.value.id === id,
        );
        const template = projectDefault(
          kit.entries,
          id,
          groups?.legacyTemplates?.[target.id],
        );
        setRecipeId(id);
        defaults = template ?? emptyLineup();
        setLineup(defaults);
        content = template?.canvas ?? "";
        revision = entry?.eventId;
      } else {
        const head = await session.canvas.read(target.id);
        if (!active()) return;
        content = head?.content ?? "";
        revision = head?.id;
      }
      confirmedCanvas.current = content;
      try {
        confirmedWorkspace.current = snapshot(
          workspaceCanvas(readWorkspace(content)),
          defaults,
        );
      } catch {
        confirmedWorkspace.current = snapshot(content, defaults);
      }
      if (target.kind === "project") {
        setProjectName(confirmedName.current);
        keptName.current = confirmedName.current;
        setIcon(confirmedIcon.current);
        keptIcon.current = confirmedIcon.current;
        setNameConflict(false);
      }
      const saved = replace ? null : readView<unknown>(scope, key, null);
      let adopted = content;
      if (
        saved &&
        typeof saved === "object" &&
        "canvas" in saved &&
        typeof saved.canvas === "string" &&
        "base" in saved &&
        (saved.base === null || typeof saved.base === "string")
      ) {
        if (target.kind === "project" && "lineup" in saved) {
          defaults = parseLineup(saved.lineup);
          setLineup(defaults);
        }
        if (
          target.kind === "project" &&
          "icon" in saved &&
          typeof saved.icon === "string" &&
          "iconBase" in saved &&
          saved.icon !== saved.iconBase
        ) {
          setIcon(saved.icon);
          keptIcon.current = saved.icon;
        }
        if (
          target.kind === "project" &&
          "name" in saved &&
          typeof saved.name === "string"
        ) {
          const nameBase =
            "nameBase" in saved && typeof saved.nameBase === "string"
              ? saved.nameBase
              : undefined;
          // An unchanged draft name must not undo a rename made elsewhere.
          if (saved.name.trim() !== nameBase) {
            setProjectName(saved.name);
            keptName.current = saved.name;
            if (
              saved.name.trim() !== confirmedName.current &&
              nameBase !== confirmedName.current
            ) {
              setNameConflict(true);
              setError(new WorkspaceNameConflict().message);
              setCanvasError(true);
            }
          }
        }
        adopted = adopt(saved.canvas);
        setBase(saved.base ?? undefined);
        if ((saved.base ?? undefined) !== revision) {
          setDraftConflict(true);
          setCanvasError(true);
        }
      } else {
        adopted = adopt(content);
        setBase(revision);
      }
      kept.current = snapshot(adopted, defaults);
      setLoaded(true);
      setReloadConfirmed(false);
      if (replace && !writeView(scope, key, null)) {
        // One owned diagnostic; the raw kit/external errors keep their catch.
        if (alive.current) {
          setError(draftClearFailed);
          setCanvasError(true);
        }
        return;
      }
    } catch (reason) {
      if (alive.current) {
        setError(reason instanceof Error ? reason.message : String(reason));
        setCanvasError(true);
      }
    } finally {
      inFlight.current = false;
      if (alive.current) setLoadingCanvas(false);
    }
  };
  // The dialog is keyed by destination; live reads must not rebase a draft.
  // biome-ignore lint/correctness/useExhaustiveDependencies: load runs once for this keyed dialog.
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, []);
  // Preserve an unchanged historical header when its replacement would not fit.
  const rawCanvas =
    raw ??
    (JSON.stringify(workspace) === historical.current?.workspace
      ? historical.current.canvas
      : undefined);
  const draftCanvas =
    instructionsCanvas(workspace, raw) ?? JSON.stringify(workspace);
  const save = async () => {
    if (!active() || inFlight.current || nameConflict) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setDraftConflict(false);
    setPartialStatus(null);
    let canvasConfirmed = false;
    let nameConfirmed =
      target.kind === "project" &&
      !nameChanged &&
      confirmedName.current === renamedName.current;
    try {
      if (lifetime.checkOnly) {
        // Checking an uncertain details write never publishes pending Canvas edits.
        await lifetime.run("check");
        if (!active() || lifetime.checkingAutomatic) return;
        if (canvasAvailable && !loaded) {
          setPartialStatus("not-loaded");
          return;
        }
        if (
          loaded &&
          instructionsCanvas(workspace, rawCanvas) !== confirmedCanvas.current
        ) {
          setPartialStatus("unsaved");
          return;
        }
      } else {
        // Validate both drafts before admitting either publication.
        const canvas = loaded
          ? rawCanvas === undefined
            ? workspaceCanvas(workspace)
            : workspaceCanvas({ folders: [], canvas: rawCanvas })
          : undefined;
        if (nameError) throw new Error(nameError);
        const template =
          target.kind === "project" &&
          canvas !== undefined &&
          snapshot(canvas, lineup) !== confirmedWorkspace.current
            ? projectTemplate(session.scope, recipeId, nextName, {
                ...lineup,
                canvas,
              })
            : undefined;
        if (lifetime.changed && lifetime.blocked)
          throw new Error(
            lifetime.invalid ||
              t`Reload chat details before saving name or lifetime.`,
          );
        if (
          canvas !== undefined &&
          !writeView(scope, key, {
            canvas,
            base: base ?? null,
            lineup,
            ...(target.kind === "project"
              ? {
                  name: projectName,
                  nameBase: confirmedName.current,
                  icon,
                  iconBase: confirmedIcon.current,
                }
              : {}),
          })
        ) {
          // One owned diagnostic; nothing was published, so no saved prefix.
          if (active()) {
            setError(draftSaveFailed);
            setCanvasError(true);
          }
          return;
        }
        if (canvas !== undefined) kept.current = snapshot(draftCanvas, lineup);
        if (target.kind === "project") {
          keptName.current = projectName;
          keptIcon.current = icon;
        }
        if (nameChanged || iconChanged) {
          await session.sidebarPreferences.renameSection(
            target.id,
            {
              ...(nameChanged ? { name: nextName } : {}),
              ...(iconChanged ? { icon: icon || null } : {}),
            },
            nameChanged ? confirmedName.current : undefined,
          );
          confirmedName.current = nextName;
          confirmedIcon.current = icon;
          if (nameChanged) {
            renamedName.current = nextName;
            nameConfirmed = true;
          }
          if (
            !writeView(scope, key, {
              canvas,
              base: base ?? null,
              lineup,
              name: nextName,
              nameBase: nextName,
              icon,
              iconBase: icon,
            })
          ) {
            // The rename is confirmed; only this device's draft write failed.
            if (active()) {
              setError(
                nameConfirmed
                  ? { savedNameFailure: confirmedNameRetainFailed }
                  : confirmedNameRetainFailed,
              );
              setCanvasError(true);
            }
            return;
          }
        }
        if (!active()) return;
        if (canvas !== undefined) {
          if (template) {
            try {
              const id = await session.channelKit.save(template, base);
              confirmedWorkspace.current = snapshot(canvas, lineup);
              setBase(id);
            } catch (reason) {
              throw new CanvasSettingsError(
                reason instanceof Error ? reason.message : String(reason),
              );
            }
          } else if (
            target.kind === "chat" &&
            canvas !== confirmedCanvas.current
          ) {
            const selected = await session.canvas
              .save(target.id, canvas, base)
              .catch((reason) => {
                throw new CanvasSettingsError(
                  reason instanceof Error ? reason.message : String(reason),
                );
              });
            confirmedCanvas.current = selected.content;
            setBase(selected.id);
            canvasConfirmed = true;
            if (
              !writeView(scope, key, {
                canvas: selected.content,
                base: selected.id,
                lineup,
              })
            ) {
              // The confirmed write failed locally; its text renders behind the saved prefix.
              if (active()) {
                setError({ confirmedFailure: confirmedCanvasWriteFailed });
                setCanvasError(true);
              }
              return;
            }
          }
        }
        // Canvas operations remain session-owned; the visit fences only later admission.
        if (!active()) return;
        if (lifetime.changed) await lifetime.run("save");
      }
      if (!active()) return;
      if (loaded && !writeView(scope, key, null)) {
        // One owned diagnostic; the saved prefix applies only when the Canvas was confirmed.
        setError(
          target.kind === "project"
            ? projectDraftClearFailed
            : canvasConfirmed
              ? { confirmedFailure: chatDraftClearFailed }
              : chatDraftClearFailed,
        );
        setCanvasError(true);
        return;
      }
      if (target.kind === "project" && selectedTemplate !== undefined)
        appliedTemplate.write(session.scope, target.id, selectedTemplate);
      close();
    } catch (reason) {
      if (active()) {
        // The raw failure stays verbatim; the saved prefixes translate at render.
        const failure =
          reason instanceof Error ? reason.message : String(reason);
        setError(
          canvasConfirmed
            ? { confirmedFailure: failure }
            : nameConfirmed
              ? { savedNameFailure: failure }
              : failure,
        );
        const conflictedName = reason instanceof WorkspaceNameConflict;
        if (conflictedName) setNameConflict(true);
        setCanvasError(reason instanceof CanvasSettingsError || conflictedName);
      }
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };
  // The lifetime alert would repeat a raw failure the composed error carries.
  const carriesLifetimeError = carriedFailureText(error).includes(
    lifetime.error,
  );
  // The partial-confirmation arm discriminates on `error` itself; one outer alert.
  const renderError = (value: typeof error) => {
    if (!value || typeof value === "string") return value;
    if ("confirmedFailure" in value) {
      const body = value.confirmedFailure;
      const failure = typeof body === "string" ? body : t(body);
      return t`Workspace and Canvas saved. ${failure}`;
    }
    if ("savedNameFailure" in value) {
      const body = value.savedNameFailure;
      const failure = typeof body === "string" ? body : t(body);
      return t`Workspace name saved. ${failure}`;
    }
    return t(value);
  };
  return (
    <ChatSettingsDialog
      // Loading the form must not move Cancel out from under the pointer.
      height="stable-tall"
      finalFocus={finalFocus}
      close={close}
      dirty={
        // An uncertain details save stays with its owner and reopens to be checked.
        (lifetime.changed && !lifetime.checkOnly) ||
        (target.kind === "project" &&
          (projectName !== keptName.current || icon !== keptIcon.current)) ||
        (loaded && snapshot(draftCanvas, lineup) !== kept.current)
      }
      busy={busy || lifetime.busy}
      title={target.kind === "project" ? t`Workspace settings` : undefined}
      saveLabel={lifetime.checkOnly ? t`Check save status` : t`Save changes`}
      saveLoading={busy || lifetime.busy || loadingCanvas}
      saveDisabled={
        loadingCanvas ||
        templateSetup.pending ||
        !!signal?.aborted ||
        (!loaded && !lifetime.eligible) ||
        !!nameError ||
        nameConflict ||
        ((nameChanged || iconChanged) &&
          !session.sidebarPreferences.sectionRenameWritable) ||
        (lifetime.available &&
          !lifetime.checkOnly &&
          (lifetime.changed || !loaded || lifetime.unrelatedAttempt) &&
          (lifetime.blocked || !!lifetime.invalid))
      }
      onSave={() => void save()}
    >
      {target.kind === "project" && (
        <Field label={t`Workspace name`} error={nameError}>
          <SidebarSectionEmojiInput
            session={session}
            scope={scope}
            icon={icon}
            onIconChange={setIcon}
            disabled={
              busy ||
              !loaded ||
              !session.sidebarPreferences.sectionRenameWritable
            }
          >
            <Input
              value={projectName}
              maxLength={256}
              disabled={
                busy ||
                !loaded ||
                !session.sidebarPreferences.sectionRenameWritable
              }
              onChange={(event) => setProjectName(event.target.value)}
            />
          </SidebarSectionEmojiInput>
        </Field>
      )}
      {lifetime.available && lifetime.base && (
        <Field label={t`Chat name`} error={lifetime.nameError}>
          <Input
            value={lifetime.name}
            placeholder={lifetime.base.name}
            disabled={busy || lifetime.busy || lifetime.nameBlocked}
            onChange={(event) => lifetime.changeName(event.target.value)}
          />
        </Field>
      )}
      {loaded && (
        <>
          {target.kind === "project" && templates.length > 0 && (
            <Select
              label={t`Start from a template`}
              variant="field"
              value={
                selectedTemplate ??
                (templates.some(({ id }) => id === appliedTemplateId)
                  ? appliedTemplateId
                  : "")
              }
              groups={[
                {
                  label: "",
                  options: [
                    { value: "", label: t`Custom settings` },
                    ...templates.map((template) => ({
                      value: template.id,
                      label: template.name,
                    })),
                  ],
                },
              ]}
              onValueChange={(id) => {
                const template = templates.find(
                  (template) => template.id === id,
                );
                if (template) adopt(template.canvas);
                if (!id) setLineup(emptyLineup());
                setSelectedTemplate(id);
              }}
            />
          )}
          <TemplateAgentsStatus setup={templateSetup} />
          <ChatInstructions
            workspace={workspace}
            onWorkspaceChange={setWorkspace}
            raw={raw}
            onRawChange={setRaw}
            instructionScope={target.kind === "project" ? "workspace" : "chat"}
          />
          {target.kind === "project" &&
            (lineup.agents.length > 0 || lineup.teamIds.length > 0) && (
              <p className="text-secondary">
                {t`The selected template’s agents and teams are also included in new chats.`}
              </p>
            )}
          {canvasError && (
            <Button
              variant="ghost"
              onClick={() => {
                if (reloadConfirmed) void load(true);
                else setReloadConfirmed(true);
              }}
            >
              {reloadConfirmed
                ? t`Discard draft and reload saved settings`
                : t`Review saved settings`}
            </Button>
          )}
        </>
      )}
      {canvasAvailable && !loaded && !loadingCanvas && (
        <Button onClick={() => void load()}>{t`Retry settings`}</Button>
      )}
      {!canvasAvailable && (
        <p role="status">{t`Workspace and Canvas are unavailable.`}</p>
      )}
      {lifetime.available && (
        <>
          {lifetime.base ? (
            <ChannelDurationField
              label={t`Lifetime`}
              temporary={lifetime.ttl !== undefined}
              ttlSeconds={lifetime.temporaryTtl}
              disabled={busy || lifetime.busy || lifetime.blocked}
              error={lifetime.lifetimeError}
              onChange={lifetime.change}
            />
          ) : (
            !lifetime.error && <p role="status">{t`Loading chat details…`}</p>
          )}
          {lifetime.base && !lifetime.eligible && (
            <p role="status">
              {t`Only a chat you can edit can change its name or lifetime.`}
            </p>
          )}
          {lifetime.unrelatedAttempt && (
            <p role="status">
              {t`Finish the existing channel details change before editing the chat name or lifetime.`}
            </p>
          )}
          {lifetime.error && !carriesLifetimeError && (
            <p role="alert">{lifetime.error}</p>
          )}
          {lifetime.error && !lifetime.checkOnly && (
            <Button
              disabled={busy || lifetime.busy || !!signal?.aborted}
              onClick={() =>
                void lifetime
                  .run("reload")
                  .then(() => {
                    if (!canvasError) setError(null);
                  })
                  .catch(() => {})
              }
            >
              {t`Reload chat details`}
            </Button>
          )}
        </>
      )}
      {partialStatus === "not-loaded" && (
        <p role="status">
          {t`Chat name and lifetime saved. Workspace and Canvas were not loaded; retry settings to review them.`}
        </p>
      )}
      {partialStatus === "unsaved" && (
        <p role="status">
          {t`Chat name and lifetime saved. Workspace and Canvas still have unsaved changes.`}
        </p>
      )}
      {draftConflict && (
        <p role="alert">
          {t`Saved settings changed while this draft was open. Your draft is kept; copy it before reloading.`}
        </p>
      )}
      {error && <p role="alert">{renderError(error)}</p>}
      {canvasAvailable && loadingCanvas && !loaded && (
        <p role="status">{t`Loading settings…`}</p>
      )}
    </ChatSettingsDialog>
  );
}
