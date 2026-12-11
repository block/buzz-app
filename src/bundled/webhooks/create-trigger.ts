export type CreateTrigger = ReturnType<typeof createTrigger>;

export function createTrigger() {
  // The shell can hold more than one mounted page at a time, so each one
  // listens and all of them open the form.
  const handlers = new Set<() => void>();
  let pending = false;
  return {
    available: () => handlers.size > 0,
    /** Opens the form now, or as soon as the page that shows it mounts. */
    fire() {
      if (handlers.size) for (const handler of [...handlers]) handler();
      else pending = true;
    },
    cancel() {
      pending = false;
    },
    listen(next: () => void) {
      handlers.add(next);
      if (pending) {
        pending = false;
        next();
      }
      return () => {
        handlers.delete(next);
      };
    },
  };
}
