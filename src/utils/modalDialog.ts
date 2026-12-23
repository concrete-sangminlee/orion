/**
 * Whether a modal dialog is open. Behind one the app's commands stay quiet:
 * Ctrl+W typed in Settings must not close the tab underneath.
 */
export function modalDialogOpen(): boolean {
  return document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]') !== null
}
