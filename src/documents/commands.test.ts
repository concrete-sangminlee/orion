/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { zip } from '@shared/documents/zip.fixture'
import { useEditorStore } from '@/store/editor'
import { useToastStore } from '@/store/toast'
import { EXTRACT_EVENT, listenForDocumentCommands, MAX_REVIEW_CHARS, REVIEW_EVENT, reviewText } from './commands'

const docx = zip({ 'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>처분청: 강남세무서장</w:t></w:r></w:p></w:body></w:document>' }, { store: true })
const base64 = Buffer.from(docx).toString('base64')

const api = {
  fileReadBinary: vi.fn(),
  openFileDialog: vi.fn(),
}

let stop: () => void
beforeEach(() => {
  api.fileReadBinary.mockReset().mockResolvedValue({ success: true, data: base64 })
  api.openFileDialog.mockReset().mockResolvedValue([])
  ;(window as unknown as { api: unknown }).api = api
  useEditorStore.setState({ openFiles: [], activeFilePath: null })
  useToastStore.setState({ toasts: [] })
  stop = listenForDocumentCommands()
})
afterEach(() => stop())

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

describe('document commands', () => {
  it('extracts a given path into a new Markdown tab', async () => {
    window.dispatchEvent(new CustomEvent(EXTRACT_EVENT, { detail: { path: '/ws/고지서.docx' } }))
    await vi.waitFor(() => expect(useEditorStore.getState().openFiles).toHaveLength(1))
    const tab = useEditorStore.getState().openFiles[0]
    expect(api.fileReadBinary).toHaveBeenCalledWith('/ws/고지서.docx')
    expect(tab.name).toBe('고지서.docx (추출).md')
    expect(tab.language).toBe('markdown')
    expect(tab.content).toContain('[¶1] 처분청: 강남세무서장')
  })

  it('asks for a file when no path is given and the active tab is not a document', async () => {
    useEditorStore.setState({ activeFilePath: '/ws/main.ts' })
    window.dispatchEvent(new CustomEvent(EXTRACT_EVENT))
    await settle()
    expect(api.openFileDialog).toHaveBeenCalled()
    expect(api.fileReadBinary).not.toHaveBeenCalled()
  })

  it('uses the active tab when it is a document', async () => {
    useEditorStore.setState({ activeFilePath: '/ws/a.DOCX' })
    window.dispatchEvent(new CustomEvent(EXTRACT_EVENT))
    await vi.waitFor(() => expect(api.fileReadBinary).toHaveBeenCalledWith('/ws/a.DOCX'))
    expect(api.openFileDialog).not.toHaveBeenCalled()
  })

  it('reports failures as a toast', async () => {
    api.fileReadBinary.mockResolvedValue({ success: false, error: 'Access denied: path is outside the workspace' })
    window.dispatchEvent(new CustomEvent(EXTRACT_EVENT, { detail: { path: '/etc/a.pdf' } }))
    await vi.waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.message.includes('outside the workspace'))).toBe(true))
  })

  it('refuses HWP and suggests HWPX', async () => {
    window.dispatchEvent(new CustomEvent(EXTRACT_EVENT, { detail: { path: '/ws/a.hwp' } }))
    await vi.waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.message.includes('HWPX'))).toBe(true))
  })

  it('sends the extracted text to the chat for review', async () => {
    const seen: unknown[] = []
    const listener = (e: Event) => seen.push((e as CustomEvent).detail)
    window.addEventListener('orion:ai-context-action', listener)
    window.dispatchEvent(new CustomEvent(REVIEW_EVENT, { detail: { path: '/ws/고지서.docx' } }))
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    window.removeEventListener('orion:ai-context-action', listener)
    expect(seen[0]).toMatchObject({ action: 'review-document', filePath: '/ws/고지서.docx' })
    expect((seen[0] as { selectedText: string }).selectedText).toContain('[¶1] 처분청: 강남세무서장')
  })
})

describe('reviewText', () => {
  it('passes short documents through', () => {
    expect(reviewText('# a\n\n본문')).toEqual({ text: '# a\n\n본문', truncated: false })
  })

  it('cuts long documents at a boundary and says so', () => {
    const paragraph = '가'.repeat(990)
    const long = Array.from({ length: 200 }, (_, i) => `[¶${i + 1}] ${paragraph}`).join('\n\n')
    const { text, truncated } = reviewText(long)
    expect(truncated).toBe(true)
    expect(text.length).toBeLessThan(MAX_REVIEW_CHARS + 300)
    expect(text).toContain('[이하 생략]')
    expect(text).toMatch(/가\n\n> \[이하 생략\]/)
  })
})
