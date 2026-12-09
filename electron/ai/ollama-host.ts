/** OLLAMA_HOST as a URL root: `127.0.0.1:11500` → `http://127.0.0.1:11500`. */
export function ollamaHostFromEnv(value: string | undefined): string | undefined {
  const host = value?.trim()
  if (!host) return undefined
  return /^https?:\/\//i.test(host) ? host : `http://${host}`
}

/** Where the local Ollama server listens: OLLAMA_HOST, else the default port on this machine. */
export function ollamaRoot(env: NodeJS.ProcessEnv = process.env): string {
  return (ollamaHostFromEnv(env.OLLAMA_HOST) ?? 'http://localhost:11434').replace(/\/+$/, '')
}
