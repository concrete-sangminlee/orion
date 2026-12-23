/// <reference types="vite/client" />
/**
 * Set up Monaco's TypeScript service: compiler options, which diagnostics are
 * shown, and the types it cannot find itself. The service only sees the models
 * that exist, never the disk, so node_modules and unopened files are missing.
 */
import type { Monaco } from '@monaco-editor/react'

/**
 * React's real declarations, as text. The hand-written stub had a dozen names,
 * and every other one (useLayoutEffect, React.Component, memo) was marked as an error.
 */
const REACT_TYPES = import.meta.glob<string>(
  ['../../node_modules/@types/react/index.d.ts', '../../node_modules/@types/react/global.d.ts', '../../node_modules/@types/react/jsx-runtime.d.ts'],
  { query: '?raw', import: 'default', eager: true },
)

export type TypeScriptLanguage = typeof import('monaco-editor').typescript

/**
 * Errors that only say that the service has not loaded another file: they are
 * reported for correct code in any project with more than one file.
 */
export const UNRESOLVED_CODE_DIAGNOSTICS = [
  2307, 2792, 7016, // Cannot find module / its declaration file
  2305, 2614, 2724, // No exported member (a barrel re-exporting an unopened file)
  2580, 2591, 2582, 2593, // process, Buffer, describe: @types/node, @types/jest
  // Imports of an unresolved module are `any`: callbacks passed to them have
  // untyped parameters, and generic calls of them take no type arguments.
  7006, 7031, 7019, 2347,
]

const REACT_TYPES_DIR = 'file:///node_modules/@types/react'
/** Mapped by hand: from a Windows drive the lookup never reaches file:///node_modules. */
const LIBRARY_PATHS: Record<string, string[]> = {
  react: [`${REACT_TYPES_DIR}/index.d.ts`],
  'react/jsx-runtime': [`${REACT_TYPES_DIR}/jsx-runtime.d.ts`],
}

/** Globals of Node and test runners that are reported as plain unknown names. */
const AMBIENT_GLOBALS = `declare var __dirname: string;
declare var __filename: string;
declare var expect: any;
declare var jest: any;
declare var beforeAll: any;
declare var beforeEach: any;
declare var afterAll: any;
declare var afterEach: any;
`

/**
 * Monaco 0.58 moved this API from languages.typescript (now a deprecated stub)
 * to a top-level `typescript` export. The instance the editors pass is the full
 * module (src/monaco/setup.ts); @monaco-editor/react types it as editor.api.
 */
export function typescriptOf(monaco: Monaco): TypeScriptLanguage | undefined {
  return (monaco as unknown as { typescript?: TypeScriptLanguage }).typescript
}

const configured = new WeakSet<object>()

/** Once per Monaco instance: every change of these options restarts the service. */
export function configureTypeScript(monaco: Monaco): void {
  const ts = typescriptOf(monaco)
  if (!ts || configured.has(monaco)) return
  configured.add(monaco)

  // A service each: a .js file is renamed or completed by the JavaScript one,
  // which has to find the project's other files the same way.
  for (const defaults of [ts.typescriptDefaults, ts.javascriptDefaults]) {
    defaults.setCompilerOptions({
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.NodeJs,
      allowJs: true,
      checkJs: false,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      resolveJsonModule: true,
      isolatedModules: true,
      paths: LIBRARY_PATHS,
    })
    for (const [path, text] of Object.entries(REACT_TYPES)) {
      defaults.addExtraLib(text, `${REACT_TYPES_DIR}/${path.split('/').pop()}`)
    }
    defaults.addExtraLib(AMBIENT_GLOBALS, 'ts:orion-globals.d.ts')
    // Rename Symbol is Orion's own (providers/rename.ts): this one only knows
    // the files that happen to be loaded.
    defaults.setModeConfiguration({ ...defaults.modeConfiguration, rename: false })
  }
  // Not for JavaScript, whose files are not type-checked at all.
  ts.typescriptDefaults.setDiagnosticsOptions({
    noSemanticValidation: false,
    noSyntaxValidation: false,
    diagnosticCodesToIgnore: UNRESOLVED_CODE_DIAGNOSTICS,
  })
}

/** Import aliases (tsconfig `paths`, with file:// targets) the services should follow. */
export function setImportAliases(ts: TypeScriptLanguage, aliases: Record<string, string[]>): void {
  const paths = { ...LIBRARY_PATHS, ...aliases }
  for (const defaults of [ts.typescriptDefaults, ts.javascriptDefaults]) {
    const options = defaults.getCompilerOptions()
    // Setting them restarts the service.
    if (JSON.stringify(options.paths) !== JSON.stringify(paths)) defaults.setCompilerOptions({ ...options, paths })
  }
}
