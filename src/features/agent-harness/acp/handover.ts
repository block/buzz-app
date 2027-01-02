const TIMEOUT_ERROR = "TimeoutError";

export function handoverLimit(delivery: AbortSignal, limitMs: number) {
  const controller = new AbortController();
  let waited = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const follow = () => {
    const { reason } = delivery;
    if (waited && (reason as Error | undefined)?.name === TIMEOUT_ERROR) return;
    controller.abort(reason);
  };
  if (delivery.aborted) follow();
  else delivery.addEventListener("abort", follow, { once: true });
  return {
    signal: controller.signal,
    queued() {
      waited = true;
      clearTimeout(timer);
    },
    reached() {
      if (!waited) return;
      clearTimeout(timer);
      timer = setTimeout(
        () =>
          controller.abort(
            new DOMException("The hand-over timed out", TIMEOUT_ERROR),
          ),
        limitMs,
      );
    },
  };
}
