/**
 * Which installed Ollama models run on this machine and can write text.
 *
 * `ollama pull gpt-oss:120b-cloud` installs a stub: the server on localhost
 * forwards its requests to ollama.com. `/api/tags` lists such models next to
 * the local ones, marked with `remote_host` and `remote_model`.
 *
 * Embedding models are listed too, newest first like all others, so the first
 * model was often one that rejects every chat ("does not support chat").
 */
import { isCloudModelName } from '../privacy/gate'

interface OllamaTag {
  name?: unknown
  model?: unknown
  remote_host?: unknown
  remote_model?: unknown
  /** Newer servers only; e.g. `['completion', 'tools']` or `['embedding']`. */
  capabilities?: unknown
  details?: { family?: unknown } | null
}

/** Encoder architectures: Ollama uses them for embedding models only. */
const EMBEDDING_FAMILIES = new Set(['bert', 'nomic-bert', 'nomic-bert-moe'])
/** Embedding models on a chat architecture say so in their name: `qwen3-embedding`, `embeddinggemma`. */
const EMBEDDING_NAME = /(?:^|[/_-])embed(?:ding(?:s|gemma)?)?(?=\d*(?:$|[:_-]))/i

function onlyEmbeds(name: string, tag: OllamaTag): boolean {
  if (Array.isArray(tag.capabilities) && tag.capabilities.length > 0) return !tag.capabilities.includes('completion')
  const family = tag.details?.family
  return (typeof family === 'string' && EMBEDDING_FAMILIES.has(family.toLowerCase())) || EMBEDDING_NAME.test(name)
}

/** The names in an `/api/tags` reply that can chat or complete on this machine, in its order. */
export function localChatModels(tags: unknown): string[] {
  const models = (tags as { models?: unknown } | null)?.models
  if (!Array.isArray(models)) return []
  return (models as Array<OllamaTag | null>).flatMap((tag) => {
    const name = tag?.name || tag?.model
    if (typeof name !== 'string') return []
    return tag?.remote_host || tag?.remote_model || isCloudModelName(name) || onlyEmbeds(name, tag ?? {}) ? [] : [name]
  })
}
