/**
 * Opening a workspace needs App's layout state (sidebar, explorer), so App
 * registers how; code outside React (crash recovery) awaits it through here.
 */
type Opener = (folderPath: string) => Promise<boolean>

let opener: Opener | null = null

export function setWorkspaceOpener(fn: Opener | null): void {
  opener = fn
}

/** Open a folder as the workspace. False when nothing is registered or opening failed. */
export async function openWorkspaceFolder(folderPath: string): Promise<boolean> {
  return opener ? opener(folderPath) : false
}
