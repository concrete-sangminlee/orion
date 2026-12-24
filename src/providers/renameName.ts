/** Whether a new name can be written where the old one stands. */

const IDENTIFIER = /^#?[\p{ID_Start}$_][\p{ID_Continue}$]*$/u
/** Without quotes only as a JSX attribute. */
const HYPHENATED = /^[\p{ID_Start}$_][\p{ID_Continue}$-]*$/u

/** Not usable as the name of a variable, function, class or type in a module. */
const RESERVED = new Set((
  'await break case catch class const continue debugger default delete do else enum export extends false finally for function if ' +
  'implements import in instanceof interface let new null package private protected public return static super switch this throw ' +
  'true try typeof var void while with yield arguments eval'
).split(' '))
const TYPE_NAMES = new Set('any unknown never string number boolean symbol object bigint undefined'.split(' '))
const TYPE_KINDS = new Set(['class', 'interface', 'type', 'enum', 'type parameter'])
/** Written after a dot or before a colon, where any word may stand. */
const PROPERTY_KINDS = new Set(['property', 'method', 'getter', 'setter', 'accessor', 'enum member', 'JSX attribute'])

/** Whether the span is the inside of a string literal, such as a quoted property name. */
export function quotedAt(text: string, { start, length }: { start: number; length: number }): boolean {
  const quote = text[start - 1]
  return (quote === '"' || quote === "'" || quote === '`') && text[start + length] === quote
}

/** Whether `constructor(readonly name)` declares the name at `start`: it is a variable as well as a property. */
export function isParameterProperty(text: string, start: number): boolean {
  return /[(,]\s*(?:(?:public|private|protected|readonly|override)\s+)+$/.test(text.slice(Math.max(0, start - 200), start))
}

/** A name that code can declare; not a keyword. */
export const isIdentifier = (word: string) => IDENTIFIER.test(word) && !RESERVED.has(word)

/** Why `newName` cannot replace `oldName`, or null when it can. */
export function newNameProblem(oldName: string, newName: string, kind: string, quoted: boolean): string | null {
  const invalid = `"${newName}" is not a valid name`
  if (quoted) return !newName || /["'`\\\r\n]/.test(newName) || newName.includes('${') ? invalid : null
  if (newName.startsWith('#') !== oldName.startsWith('#')) return invalid
  if (!IDENTIFIER.test(newName) && !(oldName.includes('-') && HYPHENATED.test(newName))) return invalid
  if (newName === '#constructor') return `"${newName}" is a reserved word`
  if (PROPERTY_KINDS.has(kind)) return null
  return RESERVED.has(newName) || (TYPE_KINDS.has(kind) && TYPE_NAMES.has(newName)) ? `"${newName}" is a reserved word` : null
}
