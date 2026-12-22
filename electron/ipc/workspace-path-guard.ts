import fs from 'fs/promises'
import path from 'path'
import { getProjectPath } from '../workspace/project-path'

const CONTROL_CHARACTER_RE = /[\x00-\x1F\x7F]/

export class WorkspacePathAccessError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkspacePathAccessError'
  }
}

export function isPathInside(parentPath: string, candidatePath: string): boolean {
  const relative = path.relative(parentPath, candidatePath)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

function normalizePathInput(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new WorkspacePathAccessError(`Invalid ${label}: expected a string`)
  }

  if (!value.trim()) {
    throw new WorkspacePathAccessError(`Invalid ${label}: empty path`)
  }

  if (CONTROL_CHARACTER_RE.test(value)) {
    throw new WorkspacePathAccessError(`Invalid ${label}: control characters are not allowed`)
  }

  // Not trimmed: `notes ` and `notes` are different files on macOS and Linux,
  // and deleting or saving the first acted on the second.
  return value
}

async function realpathIfPresent(targetPath: string): Promise<string | null> {
  try {
    return await fs.realpath(targetPath)
  } catch (err: any) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
      return null
    }
    throw err
  }
}

async function nearestExistingAncestor(targetPath: string): Promise<string> {
  let current = targetPath

  while (true) {
    const real = await realpathIfPresent(current)
    if (real) return path.resolve(real)

    const parent = path.dirname(current)
    if (parent === current) return path.resolve(current)
    current = parent
  }
}

/** Walk from the candidate up to the first component that resolves, refusing dangling symlinks. */
async function assertNoDanglingSymlinks(rootLexicalPath: string, candidatePath: string, label: string): Promise<void> {
  let current = candidatePath
  while (isPathInside(rootLexicalPath, current)) {
    if (await realpathIfPresent(current)) return
    let isLink = false
    try {
      isLink = (await fs.lstat(current)).isSymbolicLink()
    } catch (err: any) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw err
    }
    if (isLink) {
      throw new WorkspacePathAccessError(`Refused ${label}: dangling symlink`)
    }
    const parent = path.dirname(current)
    if (parent === current) return
    current = parent
  }
}

async function resolveWorkspaceRoot(
  workspaceRoot: unknown,
): Promise<{ lexicalPath: string; realPath: string }> {
  const rootInput = normalizePathInput(workspaceRoot, 'workspace root')
  if (!path.isAbsolute(rootInput)) {
    throw new WorkspacePathAccessError('Invalid workspace root: absolute path required')
  }

  const lexicalPath = path.resolve(rootInput)
  const realPath = await realpathIfPresent(lexicalPath)

  if (!realPath) {
    throw new WorkspacePathAccessError('No workspace root is open')
  }

  return { lexicalPath, realPath: path.resolve(realPath) }
}

export async function resolveWorkspaceRootPath(workspaceRoot: unknown): Promise<string> {
  const { lexicalPath, realPath } = await resolveWorkspaceRoot(workspaceRoot)
  const stat = await fs.stat(realPath)
  if (!stat.isDirectory()) {
    throw new WorkspacePathAccessError('Invalid workspace root: directory required')
  }
  return lexicalPath
}

export async function resolveWorkspacePath(
  workspaceRoot: unknown,
  candidatePath: unknown,
  label = 'path',
): Promise<string> {
  const { lexicalPath: rootLexicalPath, realPath: rootRealPath } = await resolveWorkspaceRoot(workspaceRoot)

  const candidateInput = normalizePathInput(candidatePath, label)
  if (!path.isAbsolute(candidateInput)) {
    throw new WorkspacePathAccessError(`Invalid ${label}: absolute path required`)
  }

  const resolvedCandidate = path.resolve(candidateInput)

  if (!isPathInside(rootLexicalPath, resolvedCandidate)) {
    throw new WorkspacePathAccessError(`Refused ${label}: outside workspace root`)
  }

  const candidateRealPath = await realpathIfPresent(resolvedCandidate)
  if (candidateRealPath) {
    if (!isPathInside(rootRealPath, path.resolve(candidateRealPath))) {
      throw new WorkspacePathAccessError(`Refused ${label}: resolves outside workspace root`)
    }
    return resolvedCandidate
  }

  // realpath failed, so the candidate (or a component on the way to it) does
  // not exist. A dangling symlink also fails realpath; writing through it would
  // create its target, which may be outside the workspace. Refuse any missing
  // component that is itself a symlink.
  await assertNoDanglingSymlinks(rootLexicalPath, resolvedCandidate, label)

  const ancestorRealPath = await nearestExistingAncestor(path.dirname(resolvedCandidate))
  if (!isPathInside(rootRealPath, ancestorRealPath)) {
    throw new WorkspacePathAccessError(`Refused ${label}: parent resolves outside workspace root`)
  }

  return resolvedCandidate
}

export async function resolveActiveWorkspacePath(rawPath: unknown, label: string): Promise<string> {
  const rootPath = getProjectPath()
  if (!rootPath) {
    throw new WorkspacePathAccessError('No workspace root is open')
  }
  return resolveWorkspacePath(rootPath, rawPath, label)
}
