/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatHistoryStore, type Conversation } from './chatHistory'
import { useToastStore } from './toast'

const STORAGE_KEY = 'orion-chat-history'

const convo = (id: string, updatedAt: number, favorite = false): Conversation => ({
  id,
  title: id,
  messages: [],
  model: 'Ollama',
  createdAt: updatedAt,
  updatedAt,
  favorite,
  tokenUsage: { totalInputTokens: 0, totalOutputTokens: 0, estimatedCost: 0 },
})

const quotaError = () => Object.assign(new Error('quota'), { name: 'QuotaExceededError' })

const storedIds = () =>
  (JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}').conversations ?? []).map((c: Conversation) => c.id)

describe('chat history persistence when storage is full', () => {
  const realSetItem = Storage.prototype.setItem

  beforeEach(() => {
    localStorage.clear()
    useToastStore.setState({ toasts: [] })
    const now = Date.now()
    useChatHistoryStore.setState({
      conversations: [convo('old', now - 3000), convo('fav', now - 4000, true), convo('mid', now - 2000), convo('new', now - 1000)],
      activeConversationId: 'new',
    })
  })

  afterEach(() => {
    Storage.prototype.setItem = realSetItem
  })

  it('drops the oldest non-favorite conversations from storage until it fits, and says so', () => {
    // Fits once 3 or fewer conversations are stored.
    Storage.prototype.setItem = vi.fn(function (this: Storage, key: string, value: string) {
      if (JSON.parse(value).conversations.length > 3) throw quotaError()
      realSetItem.call(this, key, value)
    })

    useChatHistoryStore.getState().renameConversation('mid', 'renamed')

    expect(storedIds().sort()).toEqual(['fav', 'mid', 'new'])
    // The session still has every conversation.
    expect(useChatHistoryStore.getState().conversations).toHaveLength(4)
    expect(useToastStore.getState().toasts.some((t) => t.type === 'warning' && /full/.test(t.message))).toBe(true)
  })

  it('keeps favorites and the active chat, and warns when even pruning cannot make room', () => {
    Storage.prototype.setItem = vi.fn(() => {
      throw quotaError()
    })

    useChatHistoryStore.getState().renameConversation('mid', 'renamed')

    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
    expect(useToastStore.getState().toasts.some((t) => /will be lost on restart/.test(t.message))).toBe(true)
  })
})
