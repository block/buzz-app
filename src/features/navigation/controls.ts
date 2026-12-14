import { type Context, Service } from "@deepseek-ai/cordis";
import { isValidElement, type ComponentType, type ReactElement } from "react";
import {
  createContributions,
  type Contribution,
} from "../../plugins/contributions";

export type NavigationControlContentProps = Readonly<{ close(): void }>;

export type NavigationControl = Readonly<{
  id: string;
  title: string;
  icon: ReactElement;
  content: ComponentType<NavigationControlContentProps>;
}>;

export type NavigationControls = Readonly<{
  register(control: NavigationControl): () => void;
}>;

export type RegisteredNavigationControl = Contribution<NavigationControl>;

export class NavigationControlsService
  extends Service
  implements NavigationControls
{
  private readonly controls;

  constructor(ctx: Context) {
    super(ctx, "navigationToolbar");
    this.controls = createContributions<NavigationControl>(ctx);
  }

  snapshot = () => this.controls.snapshot();
  subscribe = (listener: () => void) => this.controls.subscribe(listener);

  register(control: NavigationControl) {
    if (
      !control ||
      typeof control.id !== "string" ||
      !/^[a-z0-9][a-z0-9._-]*$/.test(control.id) ||
      typeof control.title !== "string" ||
      !control.title.trim() ||
      !isValidElement(control.icon) ||
      typeof control.content !== "function"
    )
      throw new Error(
        "A navigation control needs an id, title, icon and popover content",
      );
    return this.controls.register(this.ctx, {
      ...control,
      title: control.title.trim(),
    });
  }
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Read with `ctx.reflect.get("navigationToolbar")` on older hosts. */
    navigationToolbar?: NavigationControls;
  }
}
