import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
const listeners = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({ shell: {}, clipboard: {} }))
vi.mock('./typed-ipc', () => ({
  handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler),
  listen: (channel: string, handler: (...args: unknown[]) => unknown) => listeners.set(channel, handler),
}))
vi.mock('../filesystem/watcher', () => ({ startWatching: () => {}, stopWatching: () => {}, recordKnownContent: () => {} }))

const { registerFilesystemHandlers } = await import('./filesystem')
const { setProjectPath } = await import('../workspace/project-path')

let tmp: string
let workspace: string
let outside: string

const copy = (src: string, destDir: string) =>
  handlers.get('fs:copy-file')!({}, src, destDir) as Promise<{ success: boolean; newPath?: string; error?: string }>
const dropped = (itemPath: string) => listeners.get('fs:grant-dropped-path')!({}, itemPath)

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-drop-')))
  workspace = path.join(tmp, 'workspace')
  outside = path.join(tmp, 'outside')
  fs.mkdirSync(workspace)
  fs.mkdirSync(path.join(outside, 'assets', 'icons'), { recursive: true })
  fs.writeFileSync(path.join(outside, 'assets', 'icons', 'a.svg'), '<svg/>')
  fs.writeFileSync(path.join(outside, 'notes.md'), 'notes')
  setProjectPath(workspace)
  registerFilesystemHandlers(() => null)
})

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('copying items dropped from the OS into the workspace', () => {
  it('copies a dropped folder with its contents', async () => {
    dropped(path.join(outside, 'assets'))
    const result = await copy(path.join(outside, 'assets'), workspace)
    expect(result).toMatchObject({ success: true, newPath: path.join(workspace, 'assets') })
    expect(fs.readFileSync(path.join(workspace, 'assets', 'icons', 'a.svg'), 'utf8')).toBe('<svg/>')
  })

  it('copies a dropped file', async () => {
    dropped(path.join(outside, 'notes.md'))
    await expect(copy(path.join(outside, 'notes.md'), workspace)).resolves.toMatchObject({ success: true })
    expect(fs.readFileSync(path.join(workspace, 'notes.md'), 'utf8')).toBe('notes')
  })

  it('refuses a source outside the workspace that was not dropped', async () => {
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'x')
    await expect(copy(path.join(outside, 'secret.txt'), workspace)).resolves.toMatchObject({ success: false })
    expect(fs.existsSync(path.join(workspace, 'secret.txt'))).toBe(false)
  })

  it('refuses to copy a folder into itself or its own subfolder', async () => {
    fs.mkdirSync(path.join(workspace, 'src', 'components'), { recursive: true })
    fs.writeFileSync(path.join(workspace, 'src', 'index.ts'), 'x')
    await expect(copy(path.join(workspace, 'src'), path.join(workspace, 'src', 'components'))).resolves.toMatchObject({ success: false, error: expect.stringContaining('into itself') })
    await expect(copy(path.join(workspace, 'src'), path.join(workspace, 'src'))).resolves.toMatchObject({ success: false })
    expect(fs.readdirSync(path.join(workspace, 'src', 'components'))).toEqual([])
  })

  it('copies links inside a folder as links, including links to folders', async () => {
    const pkg = path.join(workspace, 'pkg')
    fs.mkdirSync(path.join(pkg, 'real'), { recursive: true })
    fs.writeFileSync(path.join(pkg, 'real', 'f.txt'), 'f')
    fs.symlinkSync(process.platform === 'win32' ? path.join(pkg, 'real') : 'real', path.join(pkg, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
    const result = await copy(pkg, path.join(workspace, 'src'))
    expect(result).toMatchObject({ success: true })
    const copiedLink = path.join(result.newPath!, 'link')
    expect(fs.lstatSync(copiedLink).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(path.join(copiedLink, 'f.txt'), 'utf8')).toBe('f')
  })
})
