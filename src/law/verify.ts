/**
 * Check the statute citations in a text against the 국가법령정보센터 source:
 * does the law exist, does the article exist (in the version in force), and
 * do the cited 항·호·목 exist. Whether the article *supports* the claim is
 * left to the reader, who gets the article text next to each citation.
 */
import { citationLabel, findCitations, type Citation } from '@shared/law/citations'
import { missingPart, type LawArticle } from '@shared/law/api'
import type { LawLookupResult } from '@shared/ipc-contract'

export type CitationStatus = 'verified' | 'missing-part' | 'not-found' | 'unknown-law' | 'error'

export interface CheckedCitation {
  citation: Citation
  label: string
  status: CitationStatus
  /** Why it is not verified. */
  detail?: string
  article?: LawArticle
  fetchedAt?: string
  stale?: boolean
}

/** More than this many distinct articles are not looked up in one run. */
export const MAX_LOOKUPS = 60

export const STATUS_LABELS: Record<CitationStatus, string> = {
  verified: '조문 확인',
  'missing-part': '항·호 없음',
  'not-found': '법령·조문 없음',
  'unknown-law': '법령명 불명',
  error: '조회 실패',
}

type Lookup = (request: { law: string; article: number; branch: number }) => Promise<LawLookupResult<LawArticle>>

export async function verifyCitations(text: string, lookup: Lookup): Promise<{ results: CheckedCitation[]; skipped: number }> {
  const citations = findCitations(text)
  const answers = new Map<string, LawLookupResult<LawArticle>>()
  let skipped = 0
  const results: CheckedCitation[] = []
  for (const citation of citations) {
    const label = citationLabel(citation)
    if (!citation.law) {
      results.push({ citation, label, status: 'unknown-law', detail: '어느 법령의 조문인지 글에 적혀 있지 않습니다.' })
      continue
    }
    const key = `${citation.law.replace(/\s+/g, '')}:${citation.article}:${citation.branch}`
    let answer = answers.get(key)
    if (!answer) {
      if (answers.size >= MAX_LOOKUPS) {
        skipped++
        results.push({ citation, label, status: 'error', detail: `한 번에 ${MAX_LOOKUPS}개 조문까지만 조회합니다.` })
        continue
      }
      // One request at a time (the loop awaits each): the API is a public service.
      answer = await lookup({ law: citation.law, article: citation.article, branch: citation.branch })
      answers.set(key, answer)
    }
    if (!answer.ok) {
      results.push({ citation, label, status: answer.code === 'not-found' ? 'not-found' : 'error', detail: answer.error })
      continue
    }
    const missing = missingPart(answer.value, citation)
    results.push({
      citation,
      label,
      status: missing ? 'missing-part' : 'verified',
      ...(missing ? { detail: `${citation.law} ${missing} (현행 기준)` } : {}),
      article: answer.value,
      fetchedAt: answer.fetchedAt,
      stale: answer.stale,
    })
  }
  return { results, skipped }
}
