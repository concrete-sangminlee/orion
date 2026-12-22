/**
 * Inline AI edits: the editor's Ctrl+K widget and its Refactor / Add Comments /
 * Fix Issues actions.
 *
 * One request/response call per edit, through the chat's provider layer
 * (ai-client.ts completeAI) with the model picked in the chat and no chat history.
 */
import type { InlineEditRequest, InlineEditResult } from '../../shared/ipc-contract'
import { findPii, headAtBoundary, PII_LABELS, tailAtBoundary, type MaskOptions } from '../../shared/pii'
import { completeAI, ollamaLacksLocalModel, type AICompletion } from '../omo-bridge/ai-client'
import { getPrivacyGate, PrivacyBlockedError } from '../privacy/gate'
import { handle } from '../ipc/typed-ipc'
import { getApiKeyStore } from '../secrets'

export const MAX_INSTRUCTION_CHARS = 4_000
/** The selection is never truncated: a reply to part of it would replace all of it. */
export const MAX_CODE_CHARS = 60_000
/** File text kept on each side of the selection. */
export const MAX_CONTEXT_CHARS = 8_000
/** Ends the spinner if the provider never answers; thinking models can take minutes. */
export const INLINE_EDIT_TIMEOUT_MS = 180_000

export class InvalidInlineEditRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidInlineEditRequestError'
  }
}

/** Validate an untrusted request from the renderer and bound its size. */
export function normalizeInlineEditRequest(raw: unknown): Required<InlineEditRequest> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InvalidInlineEditRequestError('Inline edit request must be an object')
  }
  const { instruction, code, language, fileName, before, after, model } = raw as Record<string, unknown>
  if (typeof instruction !== 'string' || !instruction.trim()) {
    throw new InvalidInlineEditRequestError('An instruction is required')
  }
  if (instruction.length > MAX_INSTRUCTION_CHARS) {
    throw new InvalidInlineEditRequestError(`The instruction is longer than ${MAX_INSTRUCTION_CHARS} characters`)
  }
  if (typeof code !== 'string') throw new InvalidInlineEditRequestError('Code must be a string')
  if (code.length > MAX_CODE_CHARS) {
    throw new InvalidInlineEditRequestError(`The selection is too large for an inline edit (over ${MAX_CODE_CHARS} characters)`)
  }
  return {
    instruction: instruction.trim(),
    code,
    language: typeof language === 'string' && language ? language.slice(0, 40) : 'plaintext',
    fileName: typeof fileName === 'string' && fileName ? fileName.replace(/[\r\n]/g, ' ').slice(0, 200) : 'untitled',
    // Keep the text nearest the selection, cut at a line break so no half of
    // an identifier (which the masking could not recognize) is sent.
    before: typeof before === 'string' ? tailAtBoundary(before, MAX_CONTEXT_CHARS) : '',
    after: typeof after === 'string' ? headAtBoundary(after, MAX_CONTEXT_CHARS) : '',
    model: typeof model === 'string' && model ? model.slice(0, 100) : 'Ollama',
  }
}

/** Appended to the chat's system prompt for this call only. */
/**
 * A personal identifier cut by the selection's edge, e.g. `900101-12` before
 * the selection and `34567` inside it. The message puts a `<selection>` tag
 * between the halves, so the privacy gate would see neither half as an
 * identifier and send both; and masking it whole would put the placeholder on
 * one side of the edge. The user is asked to select the whole value instead.
 */
export function identifierCutBySelection(request: Pick<InlineEditRequest, 'code'> & { before: string; after: string }, options: MaskOptions = getPrivacyGate().maskOptions()): string | null {
  const text = request.before + request.code + request.after
  const edges = [request.before.length, request.before.length + request.code.length]
  const cut = findPii(text, options.customTerms, options.kinds).find((m) => edges.some((edge) => m.start < edge && edge < m.end))
  return cut ? PII_LABELS[cut.kind] : null
}

export const INLINE_EDIT_SYSTEM_PROMPT = `This request comes from the editor's inline edit, not the chat. The user message is a file in which <selection> and </selection> mark the code to change, or <cursor/> marks where new code goes, followed by an instruction. Reply with ONLY the code that replaces the selection (or is inserted at the cursor), exactly as it should appear in the file: no explanation, no markdown fences, and nothing from outside the selection. Keep the surrounding indentation and code style.`

export function buildInlineEditUserMessage(request: Required<InlineEditRequest>): string {
  const marked = request.code ? `<selection>${request.code}</selection>` : '<cursor/>'
  return `File: ${request.fileName} (${request.language})\n<file>\n${request.before}${marked}${request.after}\n</file>\n\nInstruction: ${request.instruction}`
}

/**
 * Turn the model's reply into the replacement text: unwrap a markdown fence or
 * echoed markers, and end it with the selection's own trailing whitespace so
 * accepting neither adds nor removes a line break.
 */
export function cleanInlineEditReply(raw: string, original: string): string {
  let text = raw.replace(/\r\n/g, '\n')
  const fenced = /^\s*```[\w+-]*\n([\s\S]*?)\n?```\s*$/.exec(text)
  if (fenced) text = fenced[1]
  else if (!original.includes('```')) {
    // The chat's base system prompt asks for markdown and explanations, so a
    // model may put prose around the code. With one code block, that block is
    // the edit. (Skipped when the selection has fences of its own: markdown.)
    const blocks = [...text.matchAll(/^```[\w+-]*\n([\s\S]*?)\n?^```[ \t]*$/gm)]
    if (blocks.length === 1) text = blocks[0][1]
  }
  const marked = /^\s*<selection>([\s\S]*)<\/selection>\s*$/.exec(text)
  if (marked) text = marked[1]
  const body = text.replace(/\s+$/, '')
  if (!body) return ''
  return body + original.slice(original.replace(/\s+$/, '').length)
}

/** One request to the model named in the chat's picker; null when no model can answer. */
export type CallModel = (
  model: string,
  message: string,
  options: { signal: AbortSignal; systemPrompt: string },
) => Promise<AICompletion | null>

export interface InlineEditorDeps {
  callModel: CallModel
  timeoutMs?: number
}

export interface InlineEditor {
  /** `key` identifies the caller (a window): its newer request cancels its older one. */
  edit(rawRequest: unknown, key?: string | number): Promise<InlineEditResult>
}

export function createInlineEditor(deps: InlineEditorDeps): InlineEditor {
  const timeoutMs = deps.timeoutMs ?? INLINE_EDIT_TIMEOUT_MS
  const inFlight = new Map<string | number, AbortController>()

  return {
    async edit(rawRequest, key = 'default') {
      let request: Required<InlineEditRequest>
      try {
        request = normalizeInlineEditRequest(rawRequest)
      } catch (err) {
        return { error: (err as Error).message }
      }
      const cutKind = identifierCutBySelection(request)
      if (cutKind) {
        return { error: `The selection starts or ends inside a ${cutKind}. Select all of it, or none of it, so it can be masked before it is sent.` }
      }

      inFlight.get(key)?.abort()
      const controller = new AbortController()
      inFlight.set(key, controller)
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, timeoutMs)
      try {
        const reply = await deps.callModel(request.model, buildInlineEditUserMessage(request), {
          signal: controller.signal,
          systemPrompt: INLINE_EDIT_SYSTEM_PROMPT,
        })
        controller.signal.throwIfAborted()
        if (!reply) {
          if (ollamaLacksLocalModel()) {
            return { error: 'Ollama has no local chat model installed. Run "ollama pull llama3.2", or add an API key in Settings.' }
          }
          if (request.model === 'Ollama') return { error: 'Ollama is not running. Start it, or add an API key in Settings.' }
          return { error: `No API key for ${request.model}. Add one in Settings, or run Ollama for a free local model.` }
        }
        // Accepted, a cut-off reply would delete the rest of the selection.
        if (reply.truncated) {
          return { error: 'The reply was cut off before its end, so it is not offered as an edit. Try a smaller selection or another model.' }
        }
        const text = cleanInlineEditReply(reply.content, request.code)
        return text ? { text } : { error: 'The model returned no code' }
      } catch (err) {
        if (timedOut) return { error: `The AI did not answer within ${Math.round(timeoutMs / 1000)} seconds` }
        if (controller.signal.aborted) return { error: 'Cancelled by a newer inline edit' }
        if (err instanceof PrivacyBlockedError) return { error: err.message }
        return { error: `AI request failed: ${err instanceof Error ? err.message : String(err)}` }
      } finally {
        clearTimeout(timer)
        if (inFlight.get(key) === controller) inFlight.delete(key)
      }
    },
  }
}

/** Register `ai:edit`. Call once, after app 'ready' (the key store needs safeStorage). */
export function registerInlineEditHandlers(): void {
  const editor = createInlineEditor({
    // No `history`: an edit neither sees the chat nor becomes part of it.
    callModel: async (model, message, options) => {
      await getApiKeyStore().ready()
      return completeAI(model, message, getApiKeyStore().keys() as Record<string, string>, null, { ...options, feature: 'inline-edit' })
    },
  })
  handle('ai:edit', (event, request: unknown) => editor.edit(request, event.sender.id))
}
