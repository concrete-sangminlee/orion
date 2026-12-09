import { describe, expect, it } from 'vitest'
import { anchorTargetId, headingId, resolveMarkdownLink } from './markdownLinks'

describe('headingId', () => {
  it('gives Korean headings distinct ids', () => {
    expect(headingId('설치 방법')).toBe('heading-설치-방법')
    expect(headingId('사용법')).toBe('heading-사용법')
  })

  it('follows GitHub slug rules for Latin headings', () => {
    expect(headingId('Install **Guide** (v2)!')).toBe('heading-install-guide-v2')
    expect(headingId('1. Getting started')).toBe('heading-1-getting-started')
  })
})

describe('anchorTargetId', () => {
  it('maps GitHub-style and encoded anchors to heading ids', () => {
    expect(anchorTargetId('#install-guide')).toBe(headingId('Install Guide'))
    expect(anchorTargetId('#%EC%84%A4%EC%B9%98-%EB%B0%A9%EB%B2%95')).toBe(headingId('설치 방법'))
    expect(anchorTargetId('#1-intro')).toBe('heading-1-intro')
  })
})

describe('resolveMarkdownLink', () => {
  it('resolves relative links against the file folder', () => {
    expect(resolveMarkdownLink('/ws/docs/README.md', 'guide.md')).toBe('/ws/docs/guide.md')
    expect(resolveMarkdownLink('/ws/docs/README.md', '../src/a%20b.ts#L3')).toBe('/ws/src/a b.ts')
    expect(resolveMarkdownLink('C:\\ws\\docs\\README.md', './x/y.md')).toBe('C:\\ws\\docs\\x\\y.md')
  })

  it('leaves schemes, absolute paths and anchors alone', () => {
    expect(resolveMarkdownLink('/ws/README.md', 'mailto:a@b.c')).toBeNull()
    expect(resolveMarkdownLink('/ws/README.md', '/etc/passwd')).toBeNull()
    expect(resolveMarkdownLink('/ws/README.md', '#top')).toBeNull()
    expect(resolveMarkdownLink('/README.md', '../../x')).toBeNull()
  })
})
