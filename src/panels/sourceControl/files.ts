export interface GitFile {
  path: string
  state: 'modified' | 'added' | 'deleted' | 'untracked' | 'renamed'
  /** For a rename, the path it came from. */
  origPath?: string
}

export function sameFiles(a: GitFile[], b: GitFile[]): boolean {
  return a.length === b.length && a.every((f, i) => f.path === b[i].path && f.state === b[i].state && f.origPath === b[i].origPath)
}

export const inlineDiffKey = (filePath: string, isStaged: boolean) => `${isStaged ? 'staged' : 'unstaged'}:${filePath}`

export const STATUS_COLORS: Record<GitFile['state'], string> = {
  modified: '#d29922',
  added: '#3fb950',
  deleted: '#f85149',
  untracked: '#8b949e',
  renamed: '#d2a8ff',
}

export const STATUS_LABELS: Record<GitFile['state'], string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  untracked: 'U',
  renamed: 'R',
}

/** Rows shown per list, and added by each click on "Show more". */
export const ROWS_PER_PAGE = 500

export const fileName = (filePath: string) => {
  const parts = filePath.split('/')
  return parts[parts.length - 1]
}

export const dirName = (filePath: string) => {
  const parts = filePath.split('/')
  if (parts.length <= 1) return ''
  return parts.slice(0, -1).join('/') + '/'
}
