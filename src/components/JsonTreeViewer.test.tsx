/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import JsonTreeViewer, { JSON_CHILD_PAGE, editedLiteral, replaceJsonValue, subtreeMatches } from './JsonTreeViewer'

const DOC = '{\n    "port": "3000",\n    "big": 12345678901234567890,\n    "a.b": { "list": [1, "x", true] },\n    "flag": false\n}\n'

describe('replaceJsonValue', () => {
  it('rewrites only the edited value, keeping formatting and big integers byte-identical', () => {
    expect(replaceJsonValue(DOC, ['flag'], 'true')).toBe(DOC.replace('"flag": false', '"flag": true'))
    expect(replaceJsonValue(DOC, ['a.b', 'list', 1], '"y"')).toBe(DOC.replace('"x"', '"y"'))
  })

  it('follows JSON.parse for duplicate keys and returns null for a missing path', () => {
    expect(replaceJsonValue('{"k": 1, "k": 2}', ['k'], '3')).toBe('{"k": 1, "k": 3}')
    expect(replaceJsonValue(DOC, ['missing'], '1')).toBeNull()
    expect(replaceJsonValue(DOC, ['a.b', 'list', 9], '1')).toBeNull()
  })

  it('skips nested containers and escaped quotes in strings', () => {
    const text = '[{"s": "a\\"]}"}, [1, [2]], 7]'
    expect(replaceJsonValue(text, [2], '8')).toBe('[{"s": "a\\"]}"}, [1, [2]], 8]')
  })
})

describe('editedLiteral', () => {
  it('is null when nothing changed', () => {
    expect(editedLiteral('3000', '3000')).toBeNull()
    expect(editedLiteral(12, '12')).toBeNull()
    expect(editedLiteral(null, 'null')).toBeNull()
  })

  it('keeps strings as strings even when they look like numbers, booleans or null', () => {
    expect(editedLiteral('a', '01234')).toBe('"01234"')
    expect(editedLiteral('a', 'true')).toBe('"true"')
    expect(editedLiteral('a', 'null')).toBe('"null"')
  })

  it('takes typed literals for non-string values', () => {
    expect(editedLiteral(1, ' 2 ')).toBe('2')
    expect(editedLiteral(false, 'true')).toBe('true')
    expect(editedLiteral(1, 'hello')).toBe('"hello"')
  })
})

describe('JsonTreeViewer editing', () => {
  afterEach(() => cleanup())

  it('does not write anything when a value is clicked and left unchanged', () => {
    const onChange = vi.fn()
    render(<JsonTreeViewer content={DOC} onChange={onChange} />)
    fireEvent.click(screen.getByText('"3000"'))
    fireEvent.blur(screen.getByDisplayValue('3000'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('writes a targeted edit and keeps the edited string a string', () => {
    const onChange = vi.fn()
    render(<JsonTreeViewer content={DOC} onChange={onChange} />)
    fireEvent.click(screen.getByText('"3000"'))
    const input = screen.getByDisplayValue('3000')
    fireEvent.change(input, { target: { value: '4000' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(DOC.replace('"3000"', '"4000"'))
  })

  it('discards the edit on Escape even if the input then blurs', () => {
    const onChange = vi.fn()
    render(<JsonTreeViewer content={DOC} onChange={onChange} />)
    fireEvent.click(screen.getByText('false'))
    const input = screen.getByDisplayValue('false')
    fireEvent.change(input, { target: { value: 'true' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    fireEvent.blur(input)
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('JsonTreeViewer when the file is reloaded while a value is edited', () => {
  afterEach(() => cleanup())

  const editPort = (onChange: (text: string) => void) => {
    const view = render(<JsonTreeViewer content={'{"port":8080,"keep":1}'} onChange={onChange} />)
    fireEvent.click(screen.getByText('8080'))
    fireEvent.change(screen.getByDisplayValue('8080'), { target: { value: '9' } })
    return view
  }

  it.each([
    ['without that key', '{"keep":2,"added":true}'],
    ['as text that is not valid for a moment', '{"port":8080,"keep":'],
    ['with an object in its place', '{"port":{"a":1},"keep":1}'],
  ])('drops the edit: %s', (_, reloaded) => {
    const onChange = vi.fn()
    const view = editPort(onChange)
    view.rerender(<JsonTreeViewer content={reloaded} onChange={onChange} />)
    view.unmount()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('applies the edit to the reloaded text when the value is still there', () => {
    const onChange = vi.fn()
    const view = editPort(onChange)
    view.rerender(<JsonTreeViewer content={'{"port":8080,"keep":2}'} onChange={onChange} />)
    view.unmount()
    expect(onChange).toHaveBeenCalledExactlyOnceWith('{"port":9,"keep":2}')
  })
})

describe('JsonTreeViewer large documents', () => {
  afterEach(() => cleanup())

  it('renders children in chunks with a "Show more" button', () => {
    const items = Array.from({ length: 250 }, (_, i) => `item-${i}`)
    render(<JsonTreeViewer content={JSON.stringify(items)} />)
    expect(screen.getByText('"item-99"')).toBeTruthy()
    expect(screen.queryByText('"item-100"')).toBeNull()
    fireEvent.click(screen.getByText(`Show ${JSON_CHILD_PAGE} more (150 hidden)`))
    expect(screen.getByText('"item-199"')).toBeTruthy()
    expect(screen.queryByText('"item-200"')).toBeNull()
    fireEvent.click(screen.getByText('Show 50 more (50 hidden)'))
    expect(screen.getByText('"item-249"')).toBeTruthy()
    expect(screen.queryByText(/Show \d+ more/)).toBeNull()
  })

  it('filters by nested keys and values without serialising subtrees', () => {
    const doc = { a: { deep: { needle: 1 } }, b: { other: 'Haystack' }, c: [1, 2] }
    expect(subtreeMatches(doc.a, 'needle')).toBe(true)
    expect(subtreeMatches(doc.b, 'hay')).toBe(true)
    expect(subtreeMatches(doc.c, 'needle')).toBe(false)

    const stringify = vi.spyOn(JSON, 'stringify')
    render(<JsonTreeViewer content={JSON.stringify(doc)} />)
    stringify.mockClear()
    fireEvent.change(screen.getByPlaceholderText('Filter properties...'), { target: { value: 'needle' } })
    // Only primitives are stringified, never a subtree of the document.
    const serialised = stringify.mock.results.map(r => String(r.value))
    expect(serialised.some(text => /"deep"|"other"|\[1,2\]/.test(text))).toBe(false)
    stringify.mockRestore()
    expect(screen.getByText('"a"')).toBeTruthy()
    expect(screen.queryByText('"b"')).toBeNull()
  })
})
