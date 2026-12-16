import { create } from 'zustand'

interface RecentFile {
  path: string
  name: string
  timestamp: number
}

interface RecentFilesStore {
  recentFiles: RecentFile[]
  addRecentFile: (path: string, name: string) => void
  /** Drop a file that no longer exists. */
  removeRecentFile: (path: string) => void
  clearRecent: () => void
  getRecent: (limit?: number) => RecentFile[]
}

const STORAGE_KEY = 'orion-recent-files'

/** Read the persisted list; a corrupt or hand-edited value must not stop the app from starting. */
export function loadRecentFiles(): RecentFile[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed
    .filter((f): f is Partial<RecentFile> & { path: string } => !!f && typeof f === 'object' && typeof f.path === 'string' && f.path !== '')
    .map((f) => ({
      path: f.path,
      name: typeof f.name === 'string' ? f.name : f.path.split(/[\\/]/).pop() || f.path,
      timestamp: typeof f.timestamp === 'number' && Number.isFinite(f.timestamp) ? f.timestamp : 0,
    }))
}

function persist(recentFiles: RecentFile[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(recentFiles))
  } catch {
    // Storage full or unavailable: the list still works for this session.
  }
}

export const useRecentFilesStore = create<RecentFilesStore>((set, get) => ({
  recentFiles: loadRecentFiles(),

  addRecentFile: (path, name) =>
    set((state) => {
      const filtered = state.recentFiles.filter((f) => f.path !== path)
      const updated = [{ path, name, timestamp: Date.now() }, ...filtered].slice(0, 30)
      persist(updated)
      return { recentFiles: updated }
    }),

  removeRecentFile: (path) =>
    set((state) => {
      const updated = state.recentFiles.filter((f) => f.path !== path)
      if (updated.length === state.recentFiles.length) return state
      persist(updated)
      return { recentFiles: updated }
    }),

  clearRecent: () => {
    try {
      localStorage.removeItem(STORAGE_KEY)
    } catch {
      // Storage unavailable: clearing in memory is enough.
    }
    set({ recentFiles: [] })
  },

  getRecent: (limit = 10) => get().recentFiles.slice(0, limit),
}))
