/**
 * Where a rename changes the code, and with what text.
 *
 * TypeScript offers two answers, and neither is right for a whole workspace:
 *  - without prefix and suffix texts it follows imports and re-exports, but
 *    turns `return { x }` into `return { y }`, which renames a property that
 *    others still read as `x`;
 *  - with them it writes `{ x: y }` and `const { x: y } = props`, but stops at
 *    imports and exports (`export { y as x }`).
 * So the second is asked, and asked again beyond every import or export where
 * it stopped, until all that is one symbol has the new name.
 */
import { mayExport } from './projectFiles'

export interface RenameLocation {
  fileName: string
  textSpan: { start: number; length: number }
  prefixText?: string
  suffixText?: string
}

export interface RenameWorker {
  getDefinitionAtPosition(fileName: string, position: number): Promise<readonly unknown[] | undefined>
  findRenameLocations(
    fileName: string, position: number, findInStrings: boolean, findInComments: boolean, providePrefixAndSuffixTextForRename: boolean,
  ): Promise<readonly RenameLocation[] | undefined>
}

const keyOf = ({ fileName, textSpan }: RenameLocation) => `${textSpan.start}:${fileName}`
/** An import or export specifier the answer would give an alias (`x as y`). */
const isAliased = (location: RenameLocation) => location.prefixText?.endsWith(' as ') || location.suffixText?.startsWith(' as ') || false

interface Definition { fileName: string; textSpan: { start: number }; kind: string }

/** `import { x } from`, `export { x } from`: the name is another module's. */
const takesFromModule = (text: string, { textSpan }: { textSpan: { start: number } }) =>
  /^[^{}]*\}\s*from\b/.test(text.slice(textSpan.start, textSpan.start + 10_000).replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, ''))
/** The brace or bracket around the offset, and the text before it. */
function openedAt(text: string, offset: number): { before: string; brace: string } | null {
  let depth = 0
  for (let i = offset - 1; i >= 0; i--) {
    if ('}])'.includes(text[i])) depth++
    else if ('{[('.includes(text[i]) && --depth < 0) return { before: text.slice(0, i), brace: text[i] }
  }
  return null
}
/** Whether the offset is inside the pattern of `export const { x } = …`. */
function isInExportedPattern(text: string, offset: number): boolean {
  for (let at = openedAt(text, offset); at && at.brace !== '('; at = openedAt(text, at.before.length)) {
    if (/\bexport\s+(?:const|let|var)\s*$/.test(at.before.slice(-200))) return true
  }
  return false
}
/**
 * Whether what is at the location can be imported or exported by its name. In
 * a function or a pattern of a file that does neither, it cannot.
 */
function mayMeetSpecifier(text: string, { textSpan: { start, length } }: RenameLocation): boolean {
  return mayExport(text, text.slice(start, start + length)) || openedAt(text, start) === null || isInExportedPattern(text, start)
    || takesFromModule(text, { textSpan: { start } })
}

/**
 * The places to change. `prefixText` and `suffixText` are to be written around
 * the new name. `textOf` gives the text of a file.
 */
export async function findRenameSpans(
  worker: RenameWorker, fileName: string, position: number, textOf: (fileName: string) => string,
): Promise<RenameLocation[]> {
  // For more than the symbol itself. TypeScript throws for a re-export from a
  // module it cannot find; then the import of that keeps its old name.
  const orNone = (answer: Promise<readonly RenameLocation[]>) => answer.catch((): readonly RenameLocation[] => [])
  const askPlain = async (file: string, offset: number) => (await worker.findRenameLocations(file, offset, false, false, false)) ?? []
  const askAll = async (file: string, offset: number): Promise<readonly RenameLocation[]> => {
    const at = (position: number) => worker.findRenameLocations(file, position, false, false, true)
    const locations = (await at(offset)) ?? []
    const isBeforeColon = (l: RenameLocation) => l.prefixText?.endsWith(': ') ?? false
    const isAsked = (l: RenameLocation) => l.fileName === file && l.textSpan.start <= offset && offset <= l.textSpan.start + l.textSpan.length
    if (!locations.some((l) => isAsked(l) && isBeforeColon(l))) return locations
    // Asked at the variable of `{ x }`, TypeScript does not see that an import
    // of it needs an alias: ask at another place of that variable.
    // (Not at `export { x }`, which stands for the export only.)
    const other = locations.find((l) => l.fileName === file && !isBeforeColon(l) && !isAliased(l))
    const better = other && await at(other.textSpan.start)
    return better?.some(isAsked) ? better : locations
  }
  /**
   * In `export const { x } = object`, renaming the property leaves the variable
   * and so the export as they are, but TypeScript lists the export's users too.
   */
  const withoutKeptExports = async (locations: readonly RenameLocation[]) => {
    const kept = new Set<string>()
    for (const l of locations) {
      if (!l.suffixText?.startsWith(': ') || !isInExportedPattern(textOf(l.fileName), l.textSpan.start)) continue
      for (const user of await askAll(l.fileName, l.textSpan.start)) kept.add(keyOf(user))
      kept.delete(keyOf(l))
    }
    return kept.size > 0 ? locations.filter((l) => !kept.has(keyOf(l))) : locations
  }
  const ask = async (file: string, offset: number) => withoutKeptExports(await askAll(file, offset))
  const found = new Map<string, RenameLocation>()
  const specifiers = new Map<string, RenameLocation>()
  /** Specifiers whose name also changes where they take it from. */
  const linked = new Set<string>()

  const add = (locations: readonly RenameLocation[]) => {
    for (const location of locations) {
      const key = keyOf(location)
      const before = found.get(key)
      const { fileName: file, textSpan } = location
      if (isAliased(location) || specifiers.has(key)) {
        // A prefix (`x as y`) is for the users of the specifier, not for its source.
        if (!location.prefixText) linked.add(key)
        found.set(key, { fileName: file, textSpan })
        if (!specifiers.has(key)) specifiers.set(key, location)
      } else if (!before) {
        found.set(key, location)
      } else if (before.prefixText !== location.prefixText || before.suffixText !== location.suffixText) {
        // `{ x }` of which both the property and the variable get the new name.
        found.set(key, { fileName: file, textSpan })
      }
    }
  }

  add(await ask(fileName, position))
  // `constructor(readonly x)` also declares a property. From a use of the
  // parameter TypeScript only looks inside the constructor for it.
  const definitions = ((await worker.getDefinitionAtPosition(fileName, position)) ?? []) as readonly Definition[]
  for (const d of definitions) if (d.kind === 'parameter') add(await ask(d.fileName, d.textSpan.start))
  // Every place that may be the same symbol. It also goes through `{ x }`, so
  // only what meets a specifier is taken from it.
  const connected = new Map<string, RenameLocation>()
  const others = new Map<string, readonly RenameLocation[]>()
  const askedSpecifiers = new Set<string>()
  while (askedSpecifiers.size < specifiers.size) {
    for (const [key, { fileName: file, textSpan }] of specifiers) {
      if (askedSpecifiers.has(key)) continue
      askedSpecifiers.add(key)
      // Those that import from the specifier.
      add(await orNone(ask(file, textSpan.start)))
      for (const location of await orNone(askPlain(file, textSpan.start))) connected.set(keyOf(location), location)
    }
    // Every question searches all files, so as few as possible: hundreds of
    // importers took minutes. They come after the file they import from, whose
    // answer covers them.
    for (const [key, location] of connected) {
      if (found.has(key) || others.has(key) || !mayMeetSpecifier(textOf(location.fileName), location)) continue
      const locations = await orNone(ask(location.fileName, location.textSpan.start))
      others.set(key, locations)
      // All of one answer give the same one, except where two symbols meet.
      // (`{ x: y }` with x in the prefix is a use of the variable.)
      for (const l of locations) {
        if (!l.suffixText && (!l.prefixText || l.prefixText.endsWith(': ')) && !others.has(keyOf(l))) others.set(keyOf(l), locations)
      }
    }
    const groups = new Set(others.values())
    for (let more = true; more;) {
      more = false
      for (const locations of groups) {
        if (!locations.some((l) => specifiers.has(keyOf(l)))) continue
        groups.delete(locations)
        if (locations.every((l) => found.has(keyOf(l)))) continue
        add(locations)
        more = true
      }
    }
  }
  // The module could not be read: it still has the old name.
  for (const [key, specifier] of specifiers) {
    if (specifier.prefixText && !linked.has(key) && takesFromModule(textOf(specifier.fileName), specifier)) found.set(key, specifier)
  }
  return [...found.values()]
}
