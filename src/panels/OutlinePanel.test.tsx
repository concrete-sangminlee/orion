/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useEditorStore } from '@/store/editor'
import OutlinePanel from './OutlinePanel'

afterEach(cleanup)

it('lists methods, not the calls inside functions', () => {
  const content = [
    'export function App() {',
    '  setCount(1)',
    '  useEffect(() => {',
    '    run()',
    '  }, [])',
    '}',
    'class Store {',
    '  constructor(private a: string) {}',
    '  load<T extends () => void>(x: T): Promise<T> {',
    '    fetchAll(x)',
    '  }',
    '  save(',
    '    ...paths: string[]',
    '  ) {',
    '  }',
    '}',
  ].join('\n')
  useEditorStore.setState({
    openFiles: [{ path: '/w/a.tsx', name: 'a.tsx', content, language: 'typescript', isModified: false, aiModified: false }],
    activeFilePath: '/w/a.tsx',
  })
  const { container } = render(<OutlinePanel />)

  const listed = [...container.querySelectorAll('[data-sym-key]')].map((el) => el.getAttribute('data-sym-key'))
  expect(listed).toEqual(['sym-App-1', 'sym-Store-7', 'sym-constructor-8', 'sym-load-9', 'sym-save-12'])
  expect(screen.queryByText('setCount')).toBeNull()
})
