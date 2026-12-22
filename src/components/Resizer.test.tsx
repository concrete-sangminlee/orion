/** @vitest-environment jsdom */
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Resizer, { type ResizerConstraints } from './Resizer'

const constraints: ResizerConstraints = { min: 160, max: 500, defaultSize: 260, snapPoints: [200, 250, 300], snapThreshold: 5 }
const onCollapse = vi.fn()

/** A panel sized the way App sizes its panels. */
function Panel({ start, invert }: { start: number; invert?: boolean }) {
  const [size, setSize] = useState(start)
  return (
    <>
      <output>{size}</output>
      <Resizer direction="horizontal" invert={invert} currentSize={size} constraints={constraints} onCollapse={onCollapse}
        onResize={(delta) => setSize((s) => s + (invert ? -delta : delta))} />
    </>
  )
}

const size = () => Number(screen.getByRole('status').textContent)

/** Drag from x=1000 by `total` px in mouse events `step` px apart, reporting the size after each. */
function drag(total: number, step: number): number[] {
  const sizes: number[] = []
  fireEvent.mouseDown(screen.getByRole('separator'), { clientX: 1000 })
  for (let moved = step; moved <= Math.abs(total); moved += step) {
    fireEvent.mouseMove(document, { clientX: 1000 + Math.sign(total) * moved })
    sizes.push(size())
  }
  fireEvent.mouseUp(document)
  return sizes
}

afterEach(() => {
  cleanup()
  onCollapse.mockReset()
})

describe('dragging a Resizer', () => {
  it.each([1, 3, 5, 10, 25])('follows the pointer off a snap point at %i px per event', (step) => {
    render(<Panel start={200} />)
    drag(150, step)
    expect(size()).toBe(350)
  })

  it('rests on a snap point while the pointer is near it', () => {
    render(<Panel start={220} />)
    const sizes = drag(40, 1)
    expect(sizes.slice(23, 36)).toEqual([244, ...Array(11).fill(250), 256])
  })

  it('snaps and follows for a panel on the far side of the handle', () => {
    render(<Panel start={220} invert />)
    const sizes = drag(-60, 2)
    expect(sizes).toContain(250)
    expect(size()).toBe(280)
  })

  it('stops at the maximum and comes back as soon as the pointer does', () => {
    render(<Panel start={450} />)
    fireEvent.mouseDown(screen.getByRole('separator'), { clientX: 0 })
    fireEvent.mouseMove(document, { clientX: 200 })
    expect(size()).toBe(500)
    fireEvent.mouseMove(document, { clientX: 20 })
    expect(size()).toBe(470)
    fireEvent.mouseUp(document)
  })

  it.each([false, true])('collapses below the minimum and keeps the earlier size for reopening (invert: %s)', (invert) => {
    render(<Panel start={220} invert={invert} />)
    drag(invert ? 100 : -100, 10)
    expect(onCollapse).toHaveBeenCalledTimes(1)
    expect(size()).toBe(220)
  })
})
