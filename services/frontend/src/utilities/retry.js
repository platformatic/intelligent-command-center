// Runs `fn`, and once more after `delay` ms if it throws. List reloads use it
// so a request that fails while a service restarts does not leave stale rows
// on screen behind an error.
export async function retryOnce (fn, delay = 1000) {
  try {
    return await fn()
  } catch {
    await new Promise((resolve) => setTimeout(resolve, delay))
    return fn()
  }
}
