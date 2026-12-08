import { useEffect } from 'react'
import { useFileStore } from '@/store/files'
import { useEditorStore } from '@/store/editor'

/** Quiet time after the last file-system event before the explorer re-lists the workspace. */
export const FILE_TREE_REFRESH_DELAY_MS = 150

export function useFileWatcher() {
  const rootPath = useFileStore((s) => s.rootPath)
  const setFileTree = useFileStore((s) => s.setFileTree)

  useEffect(() => {
    if (!rootPath || !window.api) return

    // One refresh per burst: a checkout or an install fires hundreds of
    // events, and each refresh lists the whole workspace.
    let timer: ReturnType<typeof setTimeout> | null = null
    let disposed = false
    const cleanup = window.api.onFsChange((kind) => {
      // A file's content changing leaves the tree as it is; re-listing the
      // whole workspace for it ran after every save, about once a second
      // while typing with auto-save on.
      if (kind === 'change') return
      if (timer) clearTimeout(timer)
      timer = setTimeout(async () => {
        timer = null
        try {
          const tree = await window.api.readDir(rootPath)
          if (!disposed) setFileTree(tree)
        } catch {
          // Transient (for example the folder is being replaced): keep the last tree.
        }
      }, FILE_TREE_REFRESH_DELAY_MS)
    })

    return () => {
      disposed = true
      if (timer) clearTimeout(timer)
      cleanup()
    }
  }, [rootPath, setFileTree])
}

export function useExternalFileWatcher() {
  useEffect(() => {
    if (!window.api?.onExternalFileChange) return

    const cleanup = window.api.onExternalFileChange(async (data) => {
      const { path: changedPath, type } = data
      const store = useEditorStore.getState()
      const openFile = store.openFiles.find(
        (f) => f.path.replace(/\\/g, '/') === changedPath
      )

      // Only act on files that are currently open in the editor
      if (!openFile) return

      if (type === 'delete') {
        store.markDeletedOnDisk(openFile.path)
        return
      }

      if (type === 'change' || type === 'add') {
        // Unsaved edits: never replace them, and never let a save silently
        // overwrite the new disk content. Flag the tab for the user to decide.
        if (openFile.isModified) {
          store.markExternalChange(openFile.path)
          return
        }
        try {
          const result = await window.api.readFile(openFile.path)
          if (result.binary) return
          // Typed into while the file was being read: keep those edits and
          // flag the tab instead of replacing them.
          const now = useEditorStore.getState().openFiles.find((f) => f.path === openFile.path)
          if (!now) return
          if (now.isModified) useEditorStore.getState().markExternalChange(openFile.path)
          else useEditorStore.getState().reloadFileContent(openFile.path, result.content)
        } catch {
          // The new content cannot be shown (unreadable, or no longer text).
          // The tab is stale, so it must not be saved over the file unnoticed.
          store.markExternalChange(openFile.path)
        }
      }
    })

    return cleanup
  }, [])
}
