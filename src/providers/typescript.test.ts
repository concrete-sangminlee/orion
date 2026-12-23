import { describe, expect, it } from 'vitest'
import { createLiveMonaco } from './__tests__/liveMonaco'
import { configureTypeScript } from './typescript'

/** Codes of the errors the editor shows for `text`, from the real TypeScript worker code. */
async function shownErrors(path: string, text: string): Promise<number[]> {
  const live = createLiveMonaco()
  configureTypeScript(live.monaco as never)
  const model = live.addModel(path, text)
  const { typescript } = live.monaco
  const worker = await (await typescript.getTypeScriptWorker())(model.uri)
  const found = await worker.getSemanticDiagnostics(String(model.uri)) as Array<{ code: number }>
  const ignored = typescript.typescriptDefaults.state.diagnostics.diagnosticCodesToIgnore ?? []
  return found.map((d) => d.code).filter((code) => !ignored.includes(code))
}

const COMPONENT = `import React, { useLayoutEffect, useState, type ReactNode } from 'react'
import { add } from './lib/math'
import { create } from 'zustand'
import fs from 'node:fs'
export const useStore = create<{ n: number }>()((set) => ({ n: 1, set }))
interface Props { children?: ReactNode }
export const Box: React.FC<Props> = React.memo(({ children }) => {
  const [on, setOn] = useState(false)
  useLayoutEffect(() => { setOn((prev) => !prev) }, [])
  return <button onClick={(e) => add(e.clientX, fs)} disabled={on}>{children}</button>
})
export class Old extends React.Component<Props> { render() { return <>{this.props.children}{process.env.HOME}</> } }
describe('box', () => { beforeEach(() => {}); it('works', () => { expect(__dirname).toBe('') }) })
`

describe('TypeScript errors', () => {
  it.each(['/w/box.tsx', 'C:\\w\\box.tsx'])('are not shown for what the app has not loaded (%s)', async (path) => {
    expect(await shownErrors(path.replace(/\\/g, '/'), COMPONENT)).toEqual([])
  })

  it('are still shown for real mistakes, in React code too', async () => {
    expect(await shownErrors('/w/bad.tsx', `${COMPONENT}const n: number = 'text'\nexport const x = <Box nope={1} />\nmissing()\nexport { n }\n`))
      .toEqual([2322, 2322, 2304])
  })

  it('is set up once, as every change restarts the service', () => {
    const live = createLiveMonaco()
    configureTypeScript(live.monaco as never)
    configureTypeScript(live.monaco as never)
    expect(live.monaco.typescript.typescriptDefaults.state.restarts).toBe(1)
  })
})
