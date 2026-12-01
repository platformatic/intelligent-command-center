// The order of the requests of a polled query. Two things are kept apart:
// - a poll which finds the request of the same query still running is
//   skipped, so that a request slower than the interval completes and is
//   applied, instead of being dropped by the poll which follows it;
// - a change of the query, i.e. of the application or of the window,
//   invalidates the request running: its answer is dropped, and the request of
//   the new query starts at once, without waiting for it.
export function createPoller () {
  let generation = 0
  let running = null

  return {
    // The query changed: the answers of the requests started before are dropped
    invalidate () {
      generation++
    },

    // Runs a request unless the one of the same query is still running. run
    // receives isCurrent(), which tells whether its answer may still be
    // applied. Returns whether the request ran.
    async poll (run) {
      const mine = generation

      if (running === mine) return false

      running = mine

      try {
        await run(() => mine === generation)
      } finally {
        if (running === mine) running = null
      }

      return true
    }
  }
}
