import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '..')

describe('Linux package', () => {
  // A script of our own replaces electron-builder's, and the app then lacks
  // the AppArmor profile it needs to start on Ubuntu 24.04.
  it('installs with electron-builder\'s own scripts, which set up the Chromium sandbox', () => {
    const config = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8')
    expect(config).not.toMatch(/^\s*after(?:Install|Remove):/m)
    const script = fs.readFileSync(path.join(root, 'node_modules/app-builder-lib/templates/linux/after-install.tpl'), 'utf8')
    expect(script).toContain('apparmor_parser --replace')
    expect(script).toContain('chrome-sandbox')
    expect(script).toContain('/usr/bin/${executable}')
  })
})
