/**
 * "Focus the chat box" asked for while the chat panel is not mounted yet. The
 * panel is loaded lazily, so it misses the `orion:show-chat` event that opens
 * it; it reads this on mount instead. A panel merely restored at startup finds
 * no request and leaves the focus alone.
 */
let requested = false

export function requestChatFocus(): void {
  requested = true
}

/** Whether focus was asked for. The request is used up. */
export function consumeChatFocus(): boolean {
  const wasRequested = requested
  requested = false
  return wasRequested
}
