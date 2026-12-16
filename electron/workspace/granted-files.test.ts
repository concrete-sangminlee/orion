import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearGrantedFiles, grantFileAccess, initGrantedFiles, isGrantedFile } from './granted-files'

let dir: string
let store: string

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-files-')))
  fs.writeFileSync(path.join(dir, 'notes.md'), '')
  fs.writeFileSync(path.join(dir, 'other.md'), '')
  store = path.join(dir, 'user-data', 'granted-files.json')
  initGrantedFiles(store)
})

afterEach(() => {
  clearGrantedFiles()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('granted files', () => {
  it('grants exactly the opened file', () => {
    grantFileAccess(path.join(dir, 'notes.md'))
    expect(isGrantedFile(path.join(dir, 'notes.md'))).toBe(true)
    expect(isGrantedFile(path.join(dir, 'other.md'))).toBe(false)
    expect(isGrantedFile(dir)).toBe(false)
  })

  it('remembers grants across a restart', () => {
    grantFileAccess(path.join(dir, 'notes.md'))
    clearGrantedFiles()
    expect(isGrantedFile(path.join(dir, 'notes.md'))).toBe(false)
    initGrantedFiles(store)
    expect(isGrantedFile(path.join(dir, 'notes.md'))).toBe(true)
  })

  it('keeps grants made before the store was loaded', () => {
    clearGrantedFiles()
    grantFileAccess(path.join(dir, 'other.md'))
    initGrantedFiles(store)
    expect(isGrantedFile(path.join(dir, 'other.md'))).toBe(true)
    clearGrantedFiles()
    initGrantedFiles(store)
    expect(isGrantedFile(path.join(dir, 'other.md'))).toBe(true)
  })

  it('refuses a remembered path that now resolves to a different file', () => {
    if (process.platform === 'win32') return
    const link = path.join(dir, 'link.md')
    fs.symlinkSync(path.join(dir, 'notes.md'), link)
    grantFileAccess(link)
    clearGrantedFiles()
    fs.unlinkSync(link)
    fs.symlinkSync(path.join(dir, 'other.md'), link)
    initGrantedFiles(store)
    expect(isGrantedFile(link)).toBe(false)
  })

  it('ignores a corrupt or hand-edited store', () => {
    fs.mkdirSync(path.dirname(store), { recursive: true })
    for (const content of ['not json', '{}', JSON.stringify([['relative', '/x'], [1, 2], [path.join(dir, 'notes.md')]])]) {
      fs.writeFileSync(store, content)
      initGrantedFiles(store)
      expect(isGrantedFile(path.join(dir, 'notes.md'))).toBe(false)
    }
  })

  it('forgets the oldest grants beyond the limit', () => {
    for (let i = 0; i < 60; i++) {
      const file = path.join(dir, `f${i}.md`)
      fs.writeFileSync(file, '')
      grantFileAccess(file)
    }
    expect(isGrantedFile(path.join(dir, 'f0.md'))).toBe(false)
    expect(isGrantedFile(path.join(dir, 'f59.md'))).toBe(true)
    expect(JSON.parse(fs.readFileSync(store, 'utf8'))).toHaveLength(50)
  })
})

describe('missing granted files', () => {
  it('tells a deleted granted file from one that was never granted', async () => {
    const { isMissingGrantedFile } = await import('./granted-files')
    grantFileAccess(path.join(dir, 'notes.md'))
    expect(isMissingGrantedFile(path.join(dir, 'notes.md'))).toBe(false)
    fs.unlinkSync(path.join(dir, 'notes.md'))
    expect(isMissingGrantedFile(path.join(dir, 'notes.md'))).toBe(true)
    expect(isMissingGrantedFile(path.join(dir, 'never.md'))).toBe(false)
  })
})
