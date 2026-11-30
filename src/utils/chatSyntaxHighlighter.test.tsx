/** @vitest-environment jsdom */
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { CHAT_LANGUAGE_ALIASES, ChatSyntaxHighlighter } from './chatSyntaxHighlighter'

afterEach(() => cleanup())

function tokens(language: string, code: string): string[] {
  const { container } = render(<ChatSyntaxHighlighter language={language}>{code}</ChatSyntaxHighlighter>)
  return [...container.querySelectorAll('span.token')].map((el) => {
    const kinds = [...el.classList].filter((name) => name !== 'token').join(' ')
    return `${kinds}:${el.textContent}`
  })
}

describe('chat syntax highlighter', () => {
  it.each([
    ['typescript', 'const x: number = 1', 'keyword:const'],
    ['tsx', 'const el = <div />', 'keyword:const'],
    ['python', 'def f(): pass', 'keyword:def'],
    ['rust', 'fn main() {}', 'keyword:fn'],
    ['bash', 'if true; then echo; fi', 'keyword:if'],
    ['cpp', 'int main() { return 0; }', 'keyword:return'],
    ['markup', '<div class="a"></div>', 'tag punctuation:<'],
  ])('highlights %s', (language, code, expected) => {
    expect(tokens(language, code)).toContain(expected)
  })

  it('maps fence names Prism knows under another name', () => {
    expect(CHAT_LANGUAGE_ALIASES.html).toBe('markup')
    expect(tokens(CHAT_LANGUAGE_ALIASES.dockerfile, 'FROM node:22')).toContain('instruction keyword:FROM')
  })

  it('shows a fence in an unregistered language as plain text', () => {
    const { container } = render(<ChatSyntaxHighlighter language="cobol">DISPLAY 'HI'.</ChatSyntaxHighlighter>)
    expect(container.textContent).toContain("DISPLAY 'HI'.")
  })
})
