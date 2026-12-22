import { describe, expect, it } from 'vitest'
import {
  BREADCRUMB_SYMBOL_MAX_CHARS,
  BREADCRUMB_SYMBOL_MAX_LINES,
  extractBreadcrumbSymbols,
  findSymbolChainAtLine,
} from './breadcrumbSymbols'

const SAMPLE = [
  'export function top() {',
  '  return 1',
  '}',
  'export class Widget {',
  '  constructor() {}',
  '  render() {',
  '    const inner = () => 2',
  '    helper(3)',
  '  }',
  '  save: async () => {},',
  '}',
  'interface Props { a: string }',
  'type Id = string',
  'enum Mode { A, B }',
].join('\n')

describe('extractBreadcrumbSymbols', () => {
  it('finds top-level and nested symbols with their ranges', () => {
    const syms = extractBreadcrumbSymbols(SAMPLE, 'typescript')
    expect(syms.map(s => [s.name, s.kind, s.line])).toEqual([
      ['top', 'function', 1],
      ['Widget', 'class', 4],
      ['constructor', 'method', 5],
      ['render', 'method', 6],
      ['inner', 'function', 7],
      ['save', 'method', 10],
      ['Props', 'interface', 12],
      ['Id', 'type', 13],
      ['Mode', 'class', 14],
    ])
    // A class runs until the next symbol at its own indent, covering its members.
    expect(syms[0].endLine).toBe(3)
    expect(syms[1].endLine).toBe(11)
    expect(syms[syms.length - 1].endLine).toBe(14)
  })

  it('nests members under their class', () => {
    const syms = extractBreadcrumbSymbols(SAMPLE, 'typescript')
    const widget = syms.find(s => s.name === 'Widget')!
    expect(widget.children.map(s => s.name)).toEqual(['constructor', 'render', 'save'])
    expect(syms.find(s => s.name === 'render')!.children.map(s => s.name)).toEqual(['inner'])
    expect(syms.find(s => s.name === 'Props')!.parent).toBeNull()
    for (const s of syms) for (const c of s.children) expect(c.parent).toBe(s)
  })

  it('tells method definitions from calls', () => {
    const syms = extractBreadcrumbSymbols([
      'class Store {',
      '  load(',
      '    path: string,',
      '    ...rest: string[]',
      '  ): void {',
      '    setCount(1)',
      '    useEffect(() => {',
      '      run()',
      '    }, [])',
      '    const after = 1',
      '  }',
      "  save(sep = ')') {}",
      '  abstract size(): number',
      '  allman()',
      '  {',
      '  }',
      '}',
    ].join('\n'), 'typescript')
    expect(syms.map(s => s.name)).toEqual(['Store', 'load', 'save', 'size', 'allman'])
    // Was "Store > load > useEffect".
    expect(findSymbolChainAtLine(syms, 10).map(s => s.name)).toEqual(['Store', 'load'])
  })

  it('picks up python defs and classes', () => {
    const syms = extractBreadcrumbSymbols('class A:\n    def run(self):\n        pass\n', 'python')
    expect(syms.map(s => s.name)).toEqual(['A', 'run'])
  })

  it('skips huge content instead of stalling typing', () => {
    expect(extractBreadcrumbSymbols('function f() {}\n'.repeat(BREADCRUMB_SYMBOL_MAX_LINES + 1), 'typescript')).toEqual([])
    expect(extractBreadcrumbSymbols(`function f() {}${' '.repeat(BREADCRUMB_SYMBOL_MAX_CHARS)}`, 'typescript')).toEqual([])
  })

  it('handles many symbols quickly', () => {
    const big = Array.from({ length: 15_000 }, (_, i) => `function f${i}() {}`).join('\n')
    const t = performance.now()
    expect(extractBreadcrumbSymbols(big, 'typescript')).toHaveLength(15_000)
    expect(performance.now() - t).toBeLessThan(1000)
  })
})

describe('findSymbolChainAtLine', () => {
  it('returns the symbol whose range covers the line', () => {
    const syms = extractBreadcrumbSymbols(SAMPLE, 'typescript')
    expect(findSymbolChainAtLine(syms, 2).map(s => s.name)).toEqual(['top'])
    expect(findSymbolChainAtLine(syms, 8).map(s => s.name)).toEqual(['Widget', 'render', 'inner'])
    expect(findSymbolChainAtLine(syms, 10).map(s => s.name)).toEqual(['Widget', 'save'])
    expect(findSymbolChainAtLine([], 1)).toEqual([])
  })
})
