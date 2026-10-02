// Runs `fn` at most once per `interval` ms however often `trigger()` is
// called. A trigger that arrives inside the window schedules one trailing
// run at the end of it, and a trigger that arrives while `fn` is running
// schedules one run after it, so the last change is never lost.
export function createCoalescedRunner (fn, {
  interval = 5000,
  now = () => Date.now(),
  setTimer = (cb, ms) => setTimeout(cb, ms),
  clearTimer = (id) => clearTimeout(id)
} = {}) {
  let lastRun = -Infinity
  let timer = null
  let running = null
  let rerun = false

  function schedule () {
    if (timer !== null) return
    const wait = Math.max(0, lastRun + interval - now())
    timer = setTimer(() => {
      timer = null
      trigger()
    }, wait)
  }

  function run () {
    lastRun = now()
    running = (async () => {
      try {
        await fn()
      } catch (err) {
        console.error('Coalesced refresh failed', err)
      } finally {
        running = null
        if (rerun) {
          rerun = false
          schedule()
        }
      }
    })()
    return running
  }

  function trigger () {
    if (running) {
      rerun = true
      return running
    }
    if (now() - lastRun >= interval) {
      if (timer !== null) {
        clearTimer(timer)
        timer = null
      }
      return run()
    }
    schedule()
    return null
  }

  // Drops any pending run and forgets the last one (e.g. on logout).
  function reset () {
    if (timer !== null) clearTimer(timer)
    timer = null
    rerun = false
    lastRun = -Infinity
  }

  return { trigger, reset }
}
