/**
 * Run `poll` now and then `intervalMs` after each run finishes, but only while
 * the window is visible: the git status polls used to run every 5 seconds
 * whether or not anyone could see the result, minimized windows included
 * (background throttling is off), and could overlap in a slow repository.
 * Coming back into view (or into focus) polls at once.
 *
 * Returns a function that stops polling.
 */
export function startVisiblePoll(poll: () => Promise<unknown>, intervalMs: number): () => void {
  let stopped = false
  let running = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const schedule = () => {
    if (stopped) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(run, intervalMs)
  }

  const run = async () => {
    timer = null
    if (stopped || running) return
    // Hidden: wait for the visibilitychange handler instead of polling.
    if (typeof document !== 'undefined' && document.hidden) return
    running = true
    try {
      await poll()
    } catch {
      // The poll reports its own errors; keep polling.
    } finally {
      running = false
      schedule()
    }
  }

  const wake = () => {
    if (stopped || running) return
    if (typeof document !== 'undefined' && document.hidden) return
    if (timer) clearTimeout(timer)
    void run()
  }

  document.addEventListener('visibilitychange', wake)
  window.addEventListener('focus', wake)
  void run()

  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    document.removeEventListener('visibilitychange', wake)
    window.removeEventListener('focus', wake)
  }
}
