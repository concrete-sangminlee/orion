import { expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: any[]) => any>()
const bridge = vi.hoisted(() => ({
  abortAllTurns: vi.fn(), startOmo: vi.fn(async () => {}), sendToOmo: vi.fn(), stopOmo: vi.fn(), setApiKeys: vi.fn(), setPrompts: vi.fn(),
}))
vi.mock('../omo-bridge/bridge', () => bridge)
vi.mock('../secrets', () => ({ getApiKeyStore: () => ({ ready: async () => {}, keys: () => ({}) }) }))
vi.mock('./typed-ipc', () => ({
  handle: (channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler),
  listen: () => {},
  emit: () => {},
}))

const { registerOmoHandlers } = await import('./omo')

it('stops the chat turns of a page that reloads or closes, with one set of hooks per window', async () => {
  registerOmoHandlers(() => null)
  const hooks = new Map<string, () => void>()
  const add = vi.fn((name: string, hook: () => void) => hooks.set(name, hook))
  const event = { sender: { on: add, once: add } }
  await handlers.get('omo:start')!(event)
  await handlers.get('omo:start')!(event)
  expect(add).toHaveBeenCalledTimes(2)
  expect(bridge.abortAllTurns).not.toHaveBeenCalled()
  hooks.get('did-navigate')!()
  hooks.get('destroyed')!()
  expect(bridge.abortAllTurns).toHaveBeenCalledTimes(2)
})
