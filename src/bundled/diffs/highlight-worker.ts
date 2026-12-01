import { WorkerPoolManager } from "@pierre/diffs/worker";
import workerUrl from "@pierre/diffs/worker/worker.js?worker&url";

/** How long the worker stays after its last highlight. It holds its own
 * Shiki and grammars, about 70 MB, so it leaves while no diff needs it. */
const WORKER_IDLE_MS = 45_000;

let pool: WorkerPoolManager | null | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;

const isIdle = (stats: ReturnType<WorkerPoolManager["getStats"]>) =>
  stats.managerState === "initialized" &&
  !stats.queuedTasks &&
  !stats.activeTasks &&
  !stats.busyWorkers;

function scheduleIdle(manager: WorkerPoolManager) {
  clearTimeout(idle);
  idle = undefined;
  if (!isIdle(manager.getStats())) return;
  idle = setTimeout(() => {
    idle = undefined;
    // Re-check live stats: stat broadcasts wait for rAF, so a task can be
    // queued right before this timer fires.
    if (isIdle(manager.getStats())) manager.terminate();
  }, WORKER_IDLE_MS);
}

/** The app's one highlighting worker, shared by every diff and code view
 * (@pierre/diffs components read it from `WorkerPoolContext`). Each new view
 * calls this, which starts the worker again after it left. Undefined where
 * workers don't exist, as in tests; where one fails to start, @pierre/diffs
 * highlights on the main thread as it would without one. */
export function highlightWorker(): WorkerPoolManager | undefined {
  if (pool === undefined) pool = typeof Worker === "undefined" ? null : start();
  if (!pool) return undefined;
  clearTimeout(idle);
  idle = undefined;
  if (!pool.isWorkingPool() && !pool.getStats().workersFailed)
    // Only a worker that left on its own restarts; a failed one stays down.
    pool.initialize().catch(() => {});
  else scheduleIdle(pool);
  return pool;
}

function start() {
  const manager = new WorkerPoolManager(
    {
      // One worker: each more costs its own Shiki and grammars.
      poolSize: 1,
      workerFactory: () => new Worker(workerUrl, { type: "module" }),
    },
    {
      theme: { light: "pierre-light", dark: "pierre-dark" },
      preferredHighlighter: "shiki-js",
      tokenizeMaxLineLength: 2_000,
    },
  );
  manager.subscribeToStatChanges(() => scheduleIdle(manager));
  return manager;
}
