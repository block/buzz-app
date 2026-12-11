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

/** Opens the form on a mounted page, or opens the page and shows it there. */
export function requestCreate(
  create: CreateTrigger,
  openPage: () => PromiseLike<Readonly<{ status: string }>>,
) {
  const mounted = create.available();
  create.fire();
  if (mounted) return;
  // An opening that doesn't finish must not leave the form waiting for the
  // next visit to the page.
  void Promise.resolve()
    .then(openPage)
    .then((result) => {
      if (result.status !== "opened") create.cancel();
    }, create.cancel);
}
