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

const { registerFilesystemHandlers } = await import('./filesystem')
const { setProjectPath } = await import('../workspace/project-path')

let tmp: string
let workspace: string
let outside: string

const copy = (src: string, destDir: string) =>
  handlers.get('fs:copy-file')!({}, src, destDir) as Promise<{ success: boolean; newPath?: string; error?: string }>
const duplicate = (src: string) => handlers.get('fs:duplicate')!({}, src) as Promise<{ success: boolean; newPath?: string; error?: string }>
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

describe('a copy whose name is taken', () => {
  const at = (...parts: string[]) => path.join(workspace, 'taken', ...parts)

  beforeAll(() => {
    fs.mkdirSync(at('into'), { recursive: true })
    fs.writeFileSync(at('setup.sh'), 'new')
  })

  it('takes the next free name for files and folders', async () => {
    fs.writeFileSync(at('a.txt'), 'a')
    fs.writeFileSync(at('a (copy).txt'), 'old')
    await expect(duplicate(at('a.txt'))).resolves.toMatchObject({ success: true, newPath: at('a (copy 2).txt') })
    expect(fs.readFileSync(at('a (copy).txt'), 'utf8')).toBe('old')

    fs.writeFileSync(at('into', 'a.txt'), 'old')
    await expect(copy(at('a.txt'), at('into'))).resolves.toMatchObject({ success: true, newPath: at('into', 'a (2).txt') })
    fs.mkdirSync(at('lib'))
    fs.writeFileSync(at('lib', 'x'), 'x')
    await expect(duplicate(at('lib'))).resolves.toMatchObject({ success: true, newPath: at('lib (copy)') })
    await expect(duplicate(at('lib'))).resolves.toMatchObject({ success: true, newPath: at('lib (copy 2)') })
    expect(fs.readFileSync(at('lib (copy 2)', 'x'), 'utf8')).toBe('x')
  })

  it('does not write through a dangling link to a file outside the workspace', async () => {
    const profile = path.join(outside, 'profile')
    try {
      fs.symlinkSync(profile, at('setup (copy).sh'), 'file')
      fs.symlinkSync(profile, at('into', 'setup.sh'), 'file')
    } catch (err: any) {
      if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(err?.code)) throw err
      console.warn('Skipping dangling link copy test: insufficient privileges')
      return
    }
    await expect(duplicate(at('setup.sh'))).resolves.toMatchObject({ success: true, newPath: at('setup (copy 2).sh') })
    await expect(copy(at('setup.sh'), at('into'))).resolves.toMatchObject({ success: true, newPath: at('into', 'setup (2).sh') })
    expect(fs.existsSync(profile)).toBe(false)
  })
})
