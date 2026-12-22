/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import CsvTableViewer, { CSV_ROW_PAGE, parseCsv } from './CsvTableViewer'

afterEach(cleanup)

describe('parseCsv', () => {
  it('treats \\n, \\r\\n and a lone \\r as row breaks', () => {
    expect(parseCsv('a,b\rc,d\r\ne,f\ng,h', ',')).toEqual([['a', 'b'], ['c', 'd'], ['e', 'f'], ['g', 'h']])
  })

  it('takes a quote inside a field as data', () => {
    expect(parseCsv('size,qty\n5" disk,3\n6" disk,4', ',')).toEqual([['size', 'qty'], ['5" disk', '3'], ['6" disk', '4']])
    expect(parseCsv('a\t5"\nb\t6"', '\t')).toEqual([['a', '5"'], ['b', '6"']])
  })

  it('still opens a quoted field after a space, and unescapes doubled quotes', () => {
    expect(parseCsv('a, "b, c","say ""hi"" x"\n"",x', ',')).toEqual([['a', ' b, c', 'say "hi" x'], ['', 'x']])
  })

  it('keeps a lone \\r inside quotes as data', () => {
    expect(parseCsv('a\r"x\ry",z', ',')).toEqual([['a'], ['x\ry', 'z']])
  })
})

describe('CsvTableViewer', () => {
  it('shows fields beyond the header instead of dropping them', () => {
    render(<CsvTableViewer content={'name,age\nann,3,extra-field\n'} />)
    expect(screen.getByText('extra-field')).toBeTruthy()
    expect(screen.getByText('Col 3')).toBeTruthy()
    expect(screen.getByText('3 columns')).toBeTruthy()
  })

  it('renders at most one page of rows, with a note and a "Show more" button', () => {
    const rows = Array.from({ length: CSV_ROW_PAGE + 500 }, (_, i) => `r${i}`)
    const { container } = render(<CsvTableViewer content={['h', ...rows].join('\n')} />)
    expect(container.querySelectorAll('tbody tr')).toHaveLength(CSV_ROW_PAGE)
    expect(screen.getByText(`Showing ${CSV_ROW_PAGE.toLocaleString()} of ${(CSV_ROW_PAGE + 500).toLocaleString()} rows`)).toBeTruthy()
    fireEvent.click(screen.getByText('Show 500 more'))
    expect(container.querySelectorAll('tbody tr')).toHaveLength(CSV_ROW_PAGE + 500)
    expect(screen.queryByText(/Show \d+ more/)).toBeNull()
  })
})
