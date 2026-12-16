import { beforeEach, describe, expect, it } from 'vitest'
import { useOutputStore } from './output'

beforeEach(() => {
  useOutputStore.setState({ appendedCounts: new Map() })
  useOutputStore.getState().clearChannel('Git')
})

describe('output store', () => {
  it('keeps at most 1000 lines but keeps counting appended lines for unread badges', () => {
    const { appendOutput } = useOutputStore.getState()
    for (let i = 0; i < 1050; i++) appendOutput('Git', `line ${i}`)

    const state = useOutputStore.getState()
    expect(state.channels.get('Git')).toHaveLength(1000)
    expect(state.channels.get('Git')?.at(-1)?.text).toBe('line 1049')
    expect(state.appendedCounts.get('Git')).toBe(1050)
  })

  it('counts each line of a multi-line append', () => {
    useOutputStore.getState().appendOutput('Git', 'a\nb\nc')
    expect(useOutputStore.getState().appendedCounts.get('Git')).toBe(3)
  })
})
