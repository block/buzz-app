import { Service, type Context } from "@deepseek-ai/cordis";
import type { OpenTarget } from "../../features/navigation/targets";
import { isBundledOwner, isIssuedOwner } from "../../plugins/provenance";
import { pluginCallerActive, pluginCallerLive } from "../../plugins/status";
import {
  validInstructions,
  type AgentClient,
  type RemoteAgentSettings,
} from "./agents/client";
import type { Proposals } from "./proposals";
import type { BuilderlabSession } from "./session";

/** What any plugin may use, each call checked against the caller's own
 * manifest and provenance. */
export type RemoteGlobalInstructions = Readonly<{
  /** Reads the signed-in account's global instructions, which every remote
   * agent carries. Needs `host.agentInstructionReads`. */
  globalInstructions(signal: AbortSignal): Promise<RemoteAgentSettings>;
  /** Opens Settings → Builderlab → Remote agents → Instructions with `draft`
   * ready to review. Nothing is saved until the user chooses Save there. */
  proposeGlobalInstructions(draft: string): Promise<void>;
}>;

/** The hosted-agent settings bundled consumers such as Bestie may change with
 * the hosted type's login, plus the global-instructions calls any plugin may
 * make. It never exposes the login's credential or the Beekeeper client.
 * Provided only while the hosted type is registered. Everything but the
 * global-instructions calls refuses a caller that is not a bundled plugin. */
export type Builderlab = RemoteGlobalInstructions &
  Readonly<{
    ensureSignedIn(signal: AbortSignal): Promise<void>;
    /** The signed-in account. A new sign-in returns a new object, so identity
     * comparison tells whether the login changed. */
    account(): Readonly<{ subject: string }>;
    list: AgentClient["list"];
    modelCatalog: AgentClient["modelCatalog"];
    updateModel: AgentClient["updateModel"];
    updateInstructions: AgentClient["updateInstructions"];
  }>;

export const INSTRUCTIONS_TARGET = (token: string): OpenTarget => ({
  version: 1,
  kind: "settings",
  section: "block.builderlab/login",
  route: { version: 1, params: { view: "instructions", proposal: token } },
});

/** A Cordis service, so each caller reaches it with its own `ctx` and the
 * checks read that plugin's owner, not the one that provided the service. */
class BuilderlabService extends Service implements Builderlab {
  private readonly accounts = new WeakMap<
    object,
    Readonly<{ subject: string }>
  >();
  constructor(
    ctx: Context,
    private readonly session: BuilderlabSession,
    private readonly agents: AgentClient,
    private readonly proposals: Proposals,
    private readonly open: (target: OpenTarget) => Promise<unknown>,
  ) {
    super(ctx, "builderlab");
  }
  /** Bundled plugins only: an installed one must not change agents' settings,
   * even by claiming a "bundled" revision (provenance.ts). */
  private bundledOnly() {
    const owner = this.ctx.pluginOwner;
    if (!owner || !isBundledOwner(owner) || !pluginCallerLive(this.ctx))
      throw new Error("Builderlab agent settings are for bundled plugins");
  }
  ensureSignedIn(signal: AbortSignal) {
    this.bundledOnly();
    return this.session.ensureSignedIn(signal);
  }
  account() {
    this.bundledOnly();
    const credential = this.session.credential();
    const known = this.accounts.get(credential);
    if (known) return known;
    const token = Object.freeze({ subject: credential.account.subject });
    this.accounts.set(credential, token);
    return token;
  }
  list(signal: AbortSignal) {
    this.bundledOnly();
    return this.agents.list(signal);
  }
  modelCatalog(signal: AbortSignal) {
    this.bundledOnly();
    return this.agents.modelCatalog(signal);
  }
  updateModel(...args: Parameters<AgentClient["updateModel"]>) {
    this.bundledOnly();
    return this.agents.updateModel(...args);
  }
  updateInstructions(...args: Parameters<AgentClient["updateInstructions"]>) {
    this.bundledOnly();
    return this.agents.updateInstructions(...args);
  }
  /** A bundled plugin, or a plugin the runtime issued whose manifest declares
   * `host.agentInstructionReads`. A scope without an owner is refused: any
   * plugin can drop its own with ctx.extend. */
  private readsInstructions() {
    const owner = this.ctx.pluginOwner;
    return (
      !!owner &&
      (isBundledOwner(owner) ||
        (isIssuedOwner(owner) && owner.agentInstructionReads === true)) &&
      pluginCallerLive(this.ctx)
    );
  }
  async globalInstructions(signal: AbortSignal) {
    if (!this.readsInstructions())
      throw new Error(
        "Declare host.agentInstructionReads in the plugin manifest to read global instructions",
      );
    return this.agents.getRemoteAgentSettings(signal);
  }
  async proposeGlobalInstructions(draft: string) {
    const owner = this.ctx.pluginOwner;
    if (!owner || !pluginCallerActive(this.ctx))
      throw new Error("Only a running plugin can propose global instructions");
    if (!validInstructions(draft))
      throw new Error(
        "Global instructions must be empty or contain up to 20000 characters of nonblank text.",
      );
    if (this.session.snapshot().status !== "signed-in")
      throw new Error("Sign in to Builderlab first.");
    const { account } = this.session.credential();
    if (!account.canUseRemoteAgents)
      throw new Error(
        "Builderlab remote agents are unavailable for this account.",
      );
    const by = this.ctx.pluginStatus?.name?.(owner.id) ?? owner.id;
    const token = this.proposals.add({
      draft,
      by,
      subject: account.subject,
    });
    try {
      await this.open(INSTRUCTIONS_TARGET(token));
    } catch (reason) {
      this.proposals.resolve(token);
      throw reason;
    }
  }
}

export function hostedAgentSettings(
  ctx: Context,
  session: BuilderlabSession,
  agents: AgentClient,
  proposals: Proposals,
  open: (target: OpenTarget) => Promise<unknown>,
): Builderlab {
  return new BuilderlabService(ctx, session, agents, proposals, open);
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    builderlab: Builderlab;
  }
}
