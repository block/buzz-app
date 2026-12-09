import { type Context, Service } from "@deepseek-ai/cordis";
import type { ComponentType } from "react";
import { createContributions } from "../../plugins/contributions";

export type NavigationControl = Readonly<{
  id: string;
  component: ComponentType;
}>;

export class NavigationControlsService extends Service {
  private readonly controls;

  constructor(ctx: Context) {
    super(ctx, "navigationControls");
    this.controls = createContributions<NavigationControl>(ctx);
  }

  snapshot = () => this.controls.snapshot();
  subscribe = (listener: () => void) => this.controls.subscribe(listener);

  register(control: NavigationControl) {
    if (
      !control ||
      !/^[a-z0-9][a-z0-9._-]*$/.test(control.id) ||
      typeof control.component !== "function"
    )
      throw new Error("A navigation control needs an id and a React component");
    this.controls.register(this.ctx, control);
  }
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    navigationControls: Pick<NavigationControlsService, "register">;
  }
}
