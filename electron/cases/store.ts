/**
 * Case files in the open workspace: `<root>/.orion/cases/<id>.json`. The main
 * process reads and writes them (the renderer only names a case by ID), and
 * the privacy gate asks it which AI policy and mask terms the open cases set.
 *
 * The folder gets a `.gitignore` of `*` when it is created, so client data in
 * a case does not end up in the workspace's repository by accident.
 */
import fs from 'fs'
import path from 'path'
import { CASE_ID, CaseFormatError, casePrivacy, normalizeCase, type CasePrivacy, type TaxCase } from '../../shared/cases/model'

export const CASES_DIR = path.join('.orion', 'cases')
export const MAX_CASE_FILES = 2_000
/** External edits to case files are picked up within this long. */
export const PRIVACY_CACHE_MS = 3_000

export interface CaseList {
  root: string | null
  cases: TaxCase[]
  /** Files that could not be read, with why. */
  errors: string[]
}

export interface CaseStore {
  list(): CaseList
  save(raw: unknown): TaxCase
  remove(id: unknown): void
  /** What the open cases ask of the privacy gate (cached briefly; never throws). */
  privacy(): CasePrivacy
}

const NONE: CasePrivacy = { policy: null, policyCase: null, terms: [] }

export function createCaseStore(getRoot: () => string | null, now: () => Date = () => new Date()): CaseStore {
  let cached: { root: string | null; at: number; value: CasePrivacy } | null = null

  const dirOf = (root: string) => path.join(root, CASES_DIR)

  const list = (): CaseList => {
    const root = getRoot()
    if (!root) return { root: null, cases: [], errors: [] }
    const dir = dirOf(root)
    let names: string[]
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).slice(0, MAX_CASE_FILES)
    } catch (err: any) {
      return { root, cases: [], errors: err?.code === 'ENOENT' ? [] : [`사건 폴더를 읽지 못했습니다: ${err?.message}`] }
    }
    const cases: TaxCase[] = []
    const errors: string[] = []
    for (const name of names.sort()) {
      try {
        const stored = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as { updatedAt?: unknown }
        const { value, dropped } = normalizeCase(stored)
        if (`${value.id}.json` !== name) throw new CaseFormatError(`파일 이름과 사건 ID(${value.id})가 다릅니다.`)
        // Reading must not bump updatedAt.
        if (typeof stored.updatedAt === 'string') value.updatedAt = stored.updatedAt
        cases.push(value)
        for (const d of dropped) errors.push(`${name}: ${d}`)
      } catch (err) {
        errors.push(`${name}: ${(err as Error).message}`)
      }
    }
    return { root, cases, errors }
  }

  return {
    list,
    save(raw) {
      const root = getRoot()
      if (!root) throw new CaseFormatError('작업공간을 먼저 여세요. 사건 파일은 작업공간 안에 저장됩니다.')
      const { value } = normalizeCase(raw, now().toISOString())
      const dir = dirOf(root)
      fs.mkdirSync(dir, { recursive: true })
      const ignore = path.join(dir, '.gitignore')
      if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '# 사건 파일에는 고객 정보가 들어 있습니다. 저장소에 올리지 않습니다.\n*\n')
      const file = path.join(dir, `${value.id}.json`)
      const temp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
      fs.renameSync(temp, file)
      cached = null
      return value
    },
    remove(id) {
      const root = getRoot()
      if (!root) throw new CaseFormatError('작업공간이 열려 있지 않습니다.')
      if (typeof id !== 'string' || !CASE_ID.test(id)) throw new CaseFormatError('사건 ID가 올바르지 않습니다.')
      fs.rmSync(path.join(dirOf(root), `${id}.json`), { force: true })
      cached = null
    },
    privacy() {
      const root = getRoot()
      const t = now().getTime()
      if (cached && cached.root === root && t - cached.at < PRIVACY_CACHE_MS) return cached.value
      let value = NONE
      try {
        value = casePrivacy(list().cases)
      } catch {
        // A case that cannot be read sets nothing; the global settings still apply.
      }
      cached = { root, at: t, value }
      return value
    },
  }
}
