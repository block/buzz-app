export type CreateTrigger = ReturnType<typeof createTrigger>;

export function createTrigger() {
  let handler: (() => void) | undefined;
  let pending = false;
  return {
    available: () => !!handler,
    /** Opens the form now, or as soon as the page that shows it mounts. */
    fire() {
      if (handler) handler();
      else pending = true;
    },
    cancel() {
      pending = false;
    },
    listen(next: () => void) {
      handler = next;
      if (pending) {
        pending = false;
        next();
      }
      return () => {
        if (handler === next) handler = undefined;
      };
    },
  };
}
