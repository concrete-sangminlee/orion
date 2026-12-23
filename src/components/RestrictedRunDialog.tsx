import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { ShieldAlert } from 'lucide-react'
import type { TaskScript } from '@shared/ipc-contract'

interface Props {
  folder: string
  /** The script asked for. */
  script: string
  /** All scripts of the folder; npm also runs the pre and post ones. */
  scripts: TaskScript[]
  onRun: (trustFolder: boolean) => void
  onCancel: () => void
}

/** Asks before a package.json script runs in a folder the user chose not to trust. */
export default function RestrictedRunDialog({ folder, script, scripts, onRun, onCancel }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  // On the window: a key pressed while the focus is not in the dialog must not
  // reach the app behind it either.
  const onKeyDownRef = useRef<(e: KeyboardEvent) => void>(() => {})
  useLayoutEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => onKeyDownRef.current(e)
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  // At once: a key pressed meanwhile would still reach the editor.
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null
    cancelRef.current?.focus()
    return () => {
      if (before?.isConnected && before !== document.body) before.focus()
      else window.dispatchEvent(new Event('orion:focus-editor'))
    }
  }, [])

  const runs = [`pre${script}`, script, `post${script}`]
    .map((name) => scripts.find((s) => s.name === name))
    .filter((s): s is TaskScript => s !== undefined)

  onKeyDownRef.current = (e) => {
    // The app's shortcuts stay quiet behind the dialog; preventDefault also
    // keeps them from the native menu. Copying the command still works.
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      onCancel()
    } else if (e.key === 'Tab') {
      e.preventDefault()
      const buttons = Array.from(dialogRef.current?.querySelectorAll('button') ?? [])
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
      // On the dialog itself (its text was clicked) `at` is -1.
      const next = e.shiftKey ? (at <= 0 ? buttons.length - 1 : at - 1) : (at + 1) % buttons.length
      buttons[next]?.focus()
    } else if (e.ctrlKey || e.metaKey) {
      if (e.key.toLowerCase() !== 'c') e.preventDefault()
    } else if (!dialogRef.current?.contains(e.target as Node)) {
      e.preventDefault()
      cancelRef.current?.focus()
    }
  }

  const button: React.CSSProperties = {
    padding: '5px 14px', fontSize: 12, borderRadius: 4, cursor: 'pointer',
    border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-primary)',
  }

  // In <body>: the bottom panel is hidden in zen mode, and this must not be.
  return createPortal(
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 10001, background: 'rgba(0,0,0,0.5)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
      onClick={onCancel}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="restricted-run-title"
        aria-describedby="restricted-run-text"
        // Its text can be selected: clicking it must not drop the focus.
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 480, maxWidth: '90vw', padding: 18, outline: 'none', borderRadius: 8, fontSize: 13,
          background: 'var(--bg-secondary)', color: 'var(--text-primary)',
          border: '1px solid var(--border)', boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
        }}
      >
        <div id="restricted-run-title" style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
          <ShieldAlert size={16} style={{ color: 'var(--accent-orange)', flexShrink: 0 }} />
          Run &quot;npm run {script}&quot; in a folder you do not trust?
        </div>
        <div id="restricted-run-text" style={{ margin: '10px 0', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
          <span style={{ overflowWrap: 'anywhere' }}>{folder}</span> is restricted. This runs its commands with your permissions:
        </div>
        <pre
          style={{
            margin: '0 0 14px', padding: 10, maxHeight: 200, overflow: 'auto', borderRadius: 4, fontSize: 12,
            background: 'var(--bg-primary)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text',
          }}
        >
          {runs.map((s) => `${s.name}: ${s.command}`).join('\n')}
        </pre>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button ref={cancelRef} type="button" style={button} onClick={onCancel}>Cancel</button>
          <button type="button" style={button} onClick={() => onRun(false)}>Run Once</button>
          <button type="button" style={button} onClick={() => onRun(true)}>Trust Folder and Run</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
