/** Ollama's own default port, used when OLLAMA_HOST names no scheme and no port. */
export const OLLAMA_DEFAULT_PORT = 11434

/**
 * OLLAMA_HOST as a URL root, read the way Ollama reads it: `127.0.0.1:11500` →
 * `http://127.0.0.1:11500`, a bare `0.0.0.0` → `http://0.0.0.0:11434`. With a
 * scheme the URL is taken as written (its own default port when it names none).
 */
export function ollamaHostFromEnv(value: string | undefined): string | undefined {
  const host = value?.trim()
  if (!host) return undefined
  if (/^https?:\/\//i.test(host)) return host
  // No scheme: add the default port unless one is given. "[::1]:8080" and
  // "host:8080" carry a port; a bare IPv6 address ("::1") does not.
  const authority = host.split('/')[0]
  const hasPort = authority.startsWith('[')
    ? /\]:\d+$/.test(authority)
    : (authority.match(/:/g) ?? []).length === 1 && /:\d+$/.test(authority)
  if (hasPort) return `http://${host}`
  const bareIpv6 = !authority.startsWith('[') && authority.includes(':')
  const rest = host.slice(authority.length)
  return `http://${bareIpv6 ? `[${authority}]` : authority}:${OLLAMA_DEFAULT_PORT}${rest}`
}

/** Where the local Ollama server listens: OLLAMA_HOST, else the default port on this machine. */
export function ollamaRoot(env: NodeJS.ProcessEnv = process.env): string {
  return (ollamaHostFromEnv(env.OLLAMA_HOST) ?? `http://localhost:${OLLAMA_DEFAULT_PORT}`).replace(/\/+$/, '')
}
