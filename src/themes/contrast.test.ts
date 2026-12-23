import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { themes } from './index'

/** WCAG relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const BACKGROUNDS = ['--bg-primary', '--bg-secondary', '--bg-tertiary', '--bg-hover', '--bg-elevated']

const css = readFileSync(path.join(import.meta.dirname, '../globals.css'), 'utf8')

/** The custom properties of a rule in globals.css, in effect until a theme is applied. */
function variablesOf(selector: string): Record<string, string> {
  const start = css.indexOf(`\n${selector} {`)
  const block = css.slice(start, css.indexOf('}', start))
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map((m) => [m[1], m[2]]))
}

const palettes: [string, Record<string, string>][] = [
  ...themes.map((theme): [string, Record<string, string>] => [theme.id, theme.colors]),
  ['globals.css dark', variablesOf(':root')],
  ['globals.css light', variablesOf('[data-theme-type="light"]')],
]

describe('theme text contrast', () => {
  it.each(palettes)('%s: every text colour reads on every surface (WCAG AA, 4.5:1)', (_id, colors) => {
    for (const text of ['--text-primary', '--text-secondary', '--text-muted']) {
      for (const background of BACKGROUNDS) {
        expect(contrast(colors[text], colors[background]), `${text} on ${background}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it.each(palettes)('%s: primary, secondary and muted text stay distinguishable', (_id, colors) => {
    const [primary, secondary, muted] = ['--text-primary', '--text-secondary', '--text-muted'].map((text) => contrast(colors[text], colors['--bg-secondary']))
    expect(primary / secondary).toBeGreaterThanOrEqual(1.15)
    expect(secondary / muted).toBeGreaterThanOrEqual(1.15)
  })
})

describe('globals.css', () => {
  it('has no unlayered reset, which would cancel every Tailwind spacing class', () => {
    for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (selector.split(',').some((part) => part.trim() === '*')) expect(body).not.toMatch(/\b(margin|padding)\b/)
    }
  })
})
