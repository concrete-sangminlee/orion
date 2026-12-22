/**
 * Which installed Ollama models run on this machine.
 *
 * `ollama pull gpt-oss:120b-cloud` installs a stub: the server on localhost
 * forwards its requests to ollama.com. `/api/tags` lists such models next to
 * the local ones, marked with `remote_host` and `remote_model`.
 */
import { isCloudModelName } from '../privacy/gate'

interface OllamaTag {
  name?: unknown
  model?: unknown
  remote_host?: unknown
  remote_model?: unknown
}

/** The names in an `/api/tags` reply that run on this machine, in its order. */
export function localOllamaModels(tags: unknown): string[] {
  const models = (tags as { models?: unknown } | null)?.models
  if (!Array.isArray(models)) return []
  return (models as Array<OllamaTag | null>).flatMap((tag) => {
    const name = tag?.name || tag?.model
    if (typeof name !== 'string') return []
    return tag?.remote_host || tag?.remote_model || isCloudModelName(name) ? [] : [name]
  })
}
