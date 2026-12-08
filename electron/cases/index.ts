import { getProjectPath } from '../workspace/project-path'
import { createCaseStore, type CaseStore } from './store'

let store: CaseStore | null = null

/** The case store for whichever workspace is open. */
export function getCaseStore(): CaseStore {
  store ??= createCaseStore(getProjectPath)
  return store
}
