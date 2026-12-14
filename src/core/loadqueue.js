// Bounded-concurrency queue for network work.
//
// The boot prefetch used to fire every download at once. The Hugging Face CDN throttles
// clients it does not know, and dozens of parallel GLB requests on a phone made every one
// of them slower, so requests now go through this queue instead: at most `concurrency`
// in flight, the rest wait in FIFO order. The queue also exposes live counts and the labels
// of what is running/waiting so the loading card can say what the network is doing.

/**
 * @param {{ concurrency?: number }} [options] Maximum number of tasks in flight.
 * @returns {{
 *   run: <T>(task: () => Promise<T> | T, options?: { label?: string }) => Promise<T>,
 *   onChange: (fn: (stats: { active: number, queued: number }) => void) => () => void,
 *   stats: () => { active: number, queued: number, activeLabels: string[], queuedLabels: string[] },
 *   readonly active: number,
 *   readonly queued: number,
 * }}
 */
export function createLoadQueue({ concurrency = 4 } = {}) {
  const waiting = [];
  const running = [];
  const listeners = new Set();
  let active = 0;

  const stats = () => ({
    active,
    queued: waiting.length,
    // Labels are human names ("character body"), one per job: the loading card shows the
    // first of each list when it explains a stalled boot.
    activeLabels: running.map((job) => job.label),
    queuedLabels: waiting.map((job) => job.label),
  });
  const emit = () => {
    for (const fn of listeners) {
      try {
        fn(stats());
      } catch {
        // A broken listener must never stall the queue.
      }
    }
  };

  function pump() {
    while (active < concurrency && waiting.length > 0) {
      const job = waiting.shift();
      active += 1;
      running.push(job);
      emit();
      Promise.resolve()
        .then(job.task)
        .then(job.resolve, job.reject)
        .finally(() => {
          active -= 1;
          const i = running.indexOf(job);
          if (i >= 0) running.splice(i, 1);
          emit();
          pump();
        });
    }
  }

  /**
   * Queue a task. It starts when a slot is free; the promise settles with the task's result.
   * @template T
   * @param {() => Promise<T> | T} task
   * @param {{ label?: string }} [options] `label` names the work for progress UI.
   * @returns {Promise<T>}
   */
  function run(task, { label = '' } = {}) {
    return new Promise((resolve, reject) => {
      waiting.push({ task, resolve, reject, label });
      emit();
      pump();
    });
  }

  /**
   * Subscribe to active/queued changes. Fires once immediately. Returns an unsubscribe.
   * @param {(stats: { active: number, queued: number }) => void} fn
   */
  function onChange(fn) {
    listeners.add(fn);
    fn(stats());
    return () => listeners.delete(fn);
  }

  return {
    run,
    onChange,
    stats,
    get active() {
      return active;
    },
    get queued() {
      return waiting.length;
    },
  };
}
