import { getCaseStore } from '../cases'
import { handle } from './typed-ipc'

/** Register the case (사건) handlers. */
export function registerCaseHandlers(): void {
  const store = getCaseStore()
  handle('cases:list', () => store.list())
  handle('cases:save', (_event, raw: unknown) => {
    try {
      return { success: true, case: store.save(raw) }
    } catch (err) {
      return { success: false, error: (err as Error).message }
    }
  })
  handle('cases:delete', (_event, id: unknown) => {
    try {
      store.remove(id)
      return { success: true }
    } catch (err) {
      return { success: false, error: (err as Error).message }
    }
  })
}
