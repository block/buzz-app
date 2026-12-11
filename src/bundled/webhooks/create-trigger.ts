export type CreateTrigger = ReturnType<typeof createTrigger>;

export function createTrigger() {
  let handler: (() => void) | undefined;
  return {
    available: () => !!handler,
    fire: () => handler?.(),
    listen(next: () => void) {
      handler = next;
      return () => {
        if (handler === next) handler = undefined;
      };
    },
  };
}
