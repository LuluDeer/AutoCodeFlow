const POLL_INTERVAL_MS = 2_000;
// Larger delays overflow Node's timer and fire after 1 ms instead.
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export const TASK_WAIT_DEADLINE = Symbol('task wait deadline');

/** Wait one poll interval, then race a single status read against the same local deadline. */
export async function pollBeforeDeadline<T>(
  deadline: number,
  readStatus: (signal: AbortSignal) => Promise<T>,
): Promise<T | typeof TASK_WAIT_DEADLINE> {
  const nextPollAt = performance.now() + POLL_INTERVAL_MS;
  const wakeAt = Math.min(nextPollAt, deadline);
  let remaining = wakeAt - performance.now();
  while (remaining > 0) {
    await new Promise<void>((resolve) => setTimeout(resolve, Math.ceil(remaining)));
    remaining = wakeAt - performance.now();
  }
  if (performance.now() >= deadline) return TASK_WAIT_DEADLINE;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A fresh race per GET bounds waiting on shared auth refresh (which can
  // outlive the GET signal) without accumulating handlers on a shared promise.
  const expired = new Promise<typeof TASK_WAIT_DEADLINE>((resolve) => {
    const checkDeadline = () => {
      const delay = deadline - performance.now();
      if (delay <= 0) {
        resolve(TASK_WAIT_DEADLINE);
        controller.abort();
      } else {
        timer = setTimeout(checkDeadline, Math.min(MAX_TIMER_DELAY_MS, Math.ceil(delay)));
      }
    };
    checkDeadline();
  });
  try {
    if (performance.now() >= deadline) return TASK_WAIT_DEADLINE;
    return await Promise.race([expired, readStatus(controller.signal)]);
  } finally {
    clearTimeout(timer);
  }
}
