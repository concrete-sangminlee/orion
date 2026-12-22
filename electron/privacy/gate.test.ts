import { describe, expect, it } from 'vitest'
import type { AiTransmissionRecord, PrivacySettings } from '../../shared/privacy'
import { DEFAULT_PRIVACY_SETTINGS, PrivacyBlockedError, createPrivacyGate, isCloudModelName, isLocalEndpoint } from './gate'
import { MAX_LOG_BYTES, createPrivacyStore, type PrivacyFiles } from './store'

const RRN = '900101-1234568'
const request = (texts: string[], endpoint?: string) => ({ feature: 'chat' as const, provider: 'anthropic', model: 'claude-opus-5-5', endpoint, texts })

function gateWith(settings: Partial<PrivacySettings> = {}) {
  const log: AiTransmissionRecord[] = []
  const gate = createPrivacyGate({
    getSettings: () => ({ ...DEFAULT_PRIVACY_SETTINGS, ...settings }),
    record: (entry) => log.push(entry),
    now: () => new Date('2026-12-08T10:00:00Z'),
  })
  return { gate, log }
}

describe('isLocalEndpoint', () => {
  it('treats loopback hosts as this machine and everything else as remote', () => {
    for (const url of ['http://localhost:11434/v1', 'http://127.0.0.1:11434', 'http://127.1.2.3', 'http://[::1]:11434', 'http://0.0.0.0:11434']) expect(isLocalEndpoint(url)).toBe(true)
    for (const url of [undefined, '', 'https://api.anthropic.com', 'http://192.168.0.10:11434', 'http://localhost.example.com', 'not a url']) expect(isLocalEndpoint(url)).toBe(false)
  })
})

describe('privacy gate', () => {
  it('masks every text of a cloud request, records it without content, and restores the reply', () => {
    const { gate, log } = gateWith({ customTerms: ['홍길동'] })
    const out = gate.prepare(request(['system', `홍길동 ${RRN}`, `${RRN} 다시`]))
    expect(out.texts).toEqual(['system', '[지정어-1] [주민등록번호-1]', '[주민등록번호-1] 다시'])
    expect(out.restore('[지정어-1]님([주민등록번호-1])')).toBe(`홍길동님(${RRN})`)
    expect(log).toEqual([{
      at: '2026-12-08T10:00:00.000Z', feature: 'chat', provider: 'anthropic', model: 'claude-opus-5-5',
      policy: 'mask', outcome: 'sent', chars: out.texts.join('').length, masked: { custom: 1, rrn: 2 },
    }])
    expect(JSON.stringify(log)).not.toContain('900101')
    expect(JSON.stringify(log)).not.toContain('홍길동')
  })

  it('restores a streamed reply', () => {
    const { gate } = gateWith()
    const out = gate.prepare(request([RRN]))
    const restorer = out.streamRestorer()
    expect(restorer.push('[주민등') + restorer.push('록번호-1] 확인') + restorer.flush()).toBe(`${RRN} 확인`)
  })

  it('leaves requests to this machine untouched and unrecorded', () => {
    const { gate, log } = gateWith({ cloudAi: 'block' })
    const out = gate.prepare(request([RRN], 'http://localhost:11434/v1'))
    expect(out.texts).toEqual([RRN])
    expect(log).toEqual([])
  })

  it('treats a remote Ollama host as a cloud provider', () => {
    const { gate } = gateWith()
    expect(gate.prepare(request([RRN], 'http://10.0.0.5:11434/v1')).texts).toEqual(['[주민등록번호-1]'])
  })

  it('treats a cloud model behind the local Ollama as a cloud provider, by its name or its remote mark', () => {
    const local = 'http://localhost:11434/v1'
    for (const model of [{ model: 'gpt-oss:120b-cloud' }, { model: 'kimi-k2:cloud' }, { model: 'my-alias', remote: true }]) {
      const { gate, log } = gateWith()
      expect(gate.prepare({ ...request([RRN], local), provider: 'ollama', ...model }).texts).toEqual(['[주민등록번호-1]'])
      expect(log).toMatchObject([{ provider: 'ollama', model: model.model, outcome: 'sent' }])
      const blocked = gateWith({ cloudAi: 'block' })
      expect(() => blocked.gate.prepare({ ...request([RRN], local), ...model })).toThrow(PrivacyBlockedError)
      expect(blocked.log).toMatchObject([{ outcome: 'blocked' }])
    }
    for (const name of ['llama3.2:latest', 'cloudy:7b', 'cloud-coder:latest']) expect(isCloudModelName(name)).toBe(false)
  })

  it('refuses cloud requests under block, and records the refusal', () => {
    const { gate, log } = gateWith({ cloudAi: 'block' })
    expect(() => gate.prepare(request([RRN]))).toThrow(PrivacyBlockedError)
    expect(log).toMatchObject([{ outcome: 'blocked', policy: 'block', chars: 0 }])
  })

  it('sends as is under allow, and still records it', () => {
    const { gate, log } = gateWith({ cloudAi: 'allow' })
    expect(gate.prepare(request([RRN])).texts).toEqual([RRN])
    expect(log).toMatchObject([{ outcome: 'sent', policy: 'allow', masked: {} }])
  })

  it('masks only the chosen kinds, but always the custom terms', () => {
    const { gate } = gateWith({ kinds: ['email'], customTerms: ['오리온상사'] })
    expect(gate.prepare(request([`${RRN} a@b.io 오리온상사`])).texts).toEqual([`${RRN} [이메일-1] [지정어-1]`])
  })

  it('does not issue a placeholder that is already written in any text of the request', () => {
    const { gate } = gateWith()
    const out = gate.prepare(request([`${RRN} a@b.io`, '참고: [이메일-1]은 예시']))
    expect(out.texts).toEqual(['[주민등록번호-1] [이메일-2]', '참고: [이메일-1]은 예시'])
    expect(out.restore('[이메일-1] / [이메일-2]')).toBe('[이메일-1] / a@b.io')
  })

  it('masks the text around a caret as one, so an identifier split by the caret is still found', () => {
    const { gate, log } = gateWith()
    const out = gate.prepare({ ...request(['header']), caret: { prefix: 'id: 900101-12', suffix: '34568\nnext' } })
    expect(out.caret).toEqual({ prefix: 'id: [주민등록번호-1]', suffix: '\nnext' })
    expect(out.restore('[주민등록번호-1]')).toBe(RRN)
    expect(log[0].masked).toEqual({ rrn: 1 })
    expect(log[0].chars).toBe('header'.length + out.caret!.prefix.length + out.caret!.suffix.length)
    // Local requests get the caret back unchanged.
    const local = gate.prepare({ ...request([], 'http://localhost:11434'), caret: { prefix: 'a', suffix: 'b' } })
    expect(local.caret).toEqual({ prefix: 'a', suffix: 'b' })
  })

  it('still sends when the log cannot be written', () => {
    const gate = createPrivacyGate({ getSettings: () => DEFAULT_PRIVACY_SETTINGS, record: () => { throw new Error('disk full') } })
    expect(gate.prepare(request([RRN])).texts).toEqual(['[주민등록번호-1]'])
  })
})

function memoryFiles(initial: string | null = null) {
  const state = { settings: initial, log: '', rotated: '' }
  const files: PrivacyFiles = {
    readSettings: () => state.settings,
    writeSettings: (contents) => { state.settings = contents },
    appendLog: (line) => { state.log += line },
    readLog: () => state.log,
    logSize: () => state.log.length,
    rotateLog: () => { state.rotated = state.log; state.log = '' },
  }
  return { state, files }
}

describe('privacy store', () => {
  it('defaults to masking when the file is missing or unreadable', () => {
    expect(createPrivacyStore(memoryFiles().files).settings()).toEqual(DEFAULT_PRIVACY_SETTINGS)
    const warnings: string[] = []
    expect(createPrivacyStore(memoryFiles('{broken').files, (m) => warnings.push(m)).settings().cloudAi).toBe('mask')
    expect(warnings).toHaveLength(1)
  })

  it('validates updates from the renderer and persists them', () => {
    const { state, files } = memoryFiles()
    const store = createPrivacyStore(files)
    const next = store.update({ cloudAi: 'block', kinds: ['rrn', 'bogus', 'custom'], customTerms: [' 홍길동 ', '홍길동', 'x', 42, 'a\nb'] })
    expect(next).toEqual({ cloudAi: 'block', kinds: ['rrn'], customTerms: ['홍길동', 'a b'] })
    expect(JSON.parse(state.settings!)).toEqual(next)
    expect(store.update({ cloudAi: 'everything' }).cloudAi).toBe('block')
    expect(createPrivacyStore(files).settings()).toEqual(next)
  })

  it('returns copies, so callers cannot change the stored settings', () => {
    const store = createPrivacyStore(memoryFiles().files)
    store.settings().customTerms.push('leak')
    expect(store.settings().customTerms).toEqual([])
  })

  it('lists the newest records first, skips damaged lines, and rotates a full log', () => {
    const { state, files } = memoryFiles()
    const store = createPrivacyStore(files)
    const entry = (n: number): AiTransmissionRecord => ({ at: `t${n}`, feature: 'chat', provider: 'p', model: 'm', policy: 'mask', outcome: 'sent', chars: n, masked: {} })
    store.record(entry(1))
    state.log += '{"cut'
    state.log += '\n'
    store.record(entry(2))
    expect(store.recent(10).map((r) => r.at)).toEqual(['t2', 't1'])
    expect(store.recent(1).map((r) => r.at)).toEqual(['t2'])
    state.log += 'x'.repeat(MAX_LOG_BYTES)
    store.record(entry(3))
    expect(state.rotated.length).toBeGreaterThan(MAX_LOG_BYTES)
    expect(store.recent(10).map((r) => r.at)).toEqual(['t3'])
  })
})
