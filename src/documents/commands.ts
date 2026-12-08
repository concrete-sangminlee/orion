/**
 * 세무 › 문서 텍스트 추출 / AI 문서 검토. Each takes a path (explorer menu)
 * or uses the active tab, else asks for a file. Extraction is local; the
 * review goes to the chat, and so through the main process's privacy gate.
 */
import { useEditorStore } from '@/store/editor'
import { useToastStore } from '@/store/toast'
import { extractWorkspaceDocument, isExtractable } from './extract'

export const EXTRACT_EVENT = 'orion:extract-document'
export const REVIEW_EVENT = 'orion:review-document'

export const REVIEW_PROMPT = `다음은 세무 사건 자료에서 추출한 텍스트입니다. 세무 전문가의 검토를 돕기 위해:
1. 문서의 종류와 요지(처분청, 처분일, 세목, 귀속연도, 금액 등)를 정리하고,
2. 쟁점이 될 수 있는 사항과 확인이 필요한 사실관계를 목록으로 제시하세요.
모든 사실 주장 뒤에는 근거 위치를 [p.3], [¶12], [시트 '매출' 5행]처럼 위 텍스트의 표기 그대로 인용하세요.
문서에 없는 내용은 "문서에 없음" 또는 "추정"이라고 밝히고, 법령 조문은 확인이 필요하다고 표시하세요.`

const baseName = (path: string) => path.replace(/\\/g, '/').split('/').pop() ?? path

async function choosePath(given: unknown): Promise<string | null> {
  if (typeof given === 'string' && given) return given
  const active = useEditorStore.getState().activeFilePath
  if (active && isExtractable(active)) return active
  const picked = await window.api.openFileDialog()
  return picked[0] ?? null
}

function toastError(err: unknown) {
  useToastStore.getState().addToast({ type: 'error', message: `문서 추출 실패: ${err instanceof Error ? err.message : String(err)}` })
}

export async function extractToNewTab(path: string): Promise<void> {
  const { markdown } = await extractWorkspaceDocument(path)
  const id = Date.now()
  useEditorStore.getState().openFile({
    path: `untitled-${id}`,
    name: `${baseName(path)} (추출).md`,
    content: markdown,
    language: 'markdown',
    isModified: false,
    aiModified: false,
  })
}

/** About 40K tokens of Korean: a long return or ruling fits, a whole ledger does not. */
export const MAX_REVIEW_CHARS = 120_000

/**
 * The text to send for review. A longer document is cut at the last section or
 * paragraph boundary before the limit, and the cut is stated in the text, so
 * the model cannot present a partial reading as the whole document.
 */
export function reviewText(markdown: string, max = MAX_REVIEW_CHARS): { text: string; truncated: boolean } {
  if (markdown.length <= max) return { text: markdown, truncated: false }
  const head = markdown.slice(0, max)
  const cut = Math.max(head.lastIndexOf('\n## '), head.lastIndexOf('\n\n'))
  const kept = head.slice(0, cut > max / 2 ? cut : max).trimEnd()
  const note = `\n\n> [이하 생략] 문서가 길어 앞부분 ${kept.length.toLocaleString('ko-KR')}자(전체 ${markdown.length.toLocaleString('ko-KR')}자)만 보냈습니다. 생략된 부분에 대해서는 판단하지 말고 "확인 필요"로 표시하세요.`
  return { text: kept + note, truncated: true }
}

export async function reviewInChat(path: string): Promise<void> {
  const { markdown } = await extractWorkspaceDocument(path)
  const { text, truncated } = reviewText(markdown)
  if (truncated) {
    useToastStore.getState().addToast({ type: 'warning', message: '문서가 길어 앞부분만 검토를 요청했습니다. 전체는 "문서 텍스트 추출"로 여세요.' })
  }
  window.dispatchEvent(new CustomEvent('orion:ai-context-action', {
    detail: { action: 'review-document', selectedText: text, filePath: path, language: 'markdown' },
  }))
}

/** Listen for the two commands; returns the unsubscribe. */
export function listenForDocumentCommands(): () => void {
  const run = (action: (path: string) => Promise<void>) => (event: Event) => {
    void (async () => {
      try {
        const path = await choosePath((event as CustomEvent<{ path?: unknown } | undefined>).detail?.path)
        if (path) await action(path)
      } catch (err) {
        toastError(err)
      }
    })()
  }
  const extract = run(extractToNewTab)
  const review = run(reviewInChat)
  window.addEventListener(EXTRACT_EVENT, extract)
  window.addEventListener(REVIEW_EVENT, review)
  return () => {
    window.removeEventListener(EXTRACT_EVENT, extract)
    window.removeEventListener(REVIEW_EVENT, review)
  }
}
