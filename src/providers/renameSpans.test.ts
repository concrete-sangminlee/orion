import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { findRenameSpans, type RenameWorker } from './renameSpans'

/** The spans of a rename at §, and how many questions it took. */
async function spansOf(sources: Record<string, string>) {
  const [asked] = Object.keys(sources)
  const position = sources[asked].indexOf('§')
  const files: Record<string, string> = { ...sources, [asked]: sources[asked].replace('§', '') }
  const service = ts.createLanguageService({
    getScriptFileNames: () => Object.keys(files),
    getScriptVersion: () => '1',
    getScriptSnapshot: (name) => (name in files ? ts.ScriptSnapshot.fromString(files[name]) : undefined),
    getCurrentDirectory: () => '/w',
    getCompilationSettings: () => ({ module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Node10, noLib: true }),
    getDefaultLibFileName: () => 'lib.d.ts',
    fileExists: (name) => name in files,
    readFile: (name) => files[name],
  })
  let questions = 0
  const worker = {
    getDefinitionAtPosition: async (name: string, at: number) => { questions++; return service.getDefinitionAtPosition(name, at) },
    findRenameLocations: async (name: string, at: number, inStrings: boolean, inComments: boolean, affixes: boolean) => {
      questions++
      return service.findRenameLocations(name, at, inStrings, inComments, affixes as never)
    },
  } as unknown as RenameWorker
  const spans = await findRenameSpans(worker, asked, position, (name) => files[name] ?? '')
  return { files: new Set(spans.map((s) => s.fileName)).size, questions }
}

const importers = (n: number, from: string) =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`/w/m${i}.ts`, `import { old } from '${from}'\nexport const v${i} = { old }\n`]))

describe('a rename from a file that imports the symbol', () => {
  // One question per importer made this take minutes with hundreds of them.
  it.each([
    ['directly', './a', {}],
    ['through a barrel', './index', { '/w/index.ts': "export { old } from './a'\n" }],
  ])('asks no more questions when more files import it %s', async (_how, from, barrel) => {
    const rename = (n: number) => spansOf({
      '/w/shown.ts': `import { old } from '${from}'\nexport const shown = §old\n`,
      ...importers(n, from),
      ...barrel,
      '/w/a.ts': 'export const old = 1\n',
    })
    const [few, many] = [await rename(2), await rename(12)]
    const rest = 2 + Object.keys(barrel).length
    expect(few.files).toBe(2 + rest)
    expect(many.files).toBe(12 + rest)
    expect(many.questions).toBe(few.questions)
  }, 120_000)
})
