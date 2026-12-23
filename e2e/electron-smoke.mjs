#!/usr/bin/env node
/**
 * Desktop app smoke test: launches the *built* Electron app and checks that it
 * actually starts. Unit tests run in Node and cannot catch failures that only
 * exist in the real runtime; two such bugs shipped unnoticed:
 *
 *  - the ES-module main bundle used `__dirname`, so createWindow() threw and
 *    no window ever opened;
 *  - the renderer imported `node:path`, which crashed it at startup
 *    ("require is not defined") and left a blank window.
 *
 * Usage:  npm run build && npm run test:e2e
 * Linux without a display:  xvfb-run -a npm run test:e2e
 * Packaged app:  ORION_E2E_APP=release/<version>/linux-unpacked/orion-ide npm run test:e2e
 *   (after `npx electron-builder --config electron-builder.yml --dir`), which also
 *   covers what only exists in a package: the asar layout and shipped native modules.
 */
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ARTIFACTS = path.join(ROOT, 'e2e-artifacts')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

const failures = []
const check = (condition, message) => {
  if (condition) console.log(`  ✓ ${message}`)
  else {
    console.log(`  ✗ ${message}`)
    failures.push(message)
  }
}

// Set to a packaged executable to test the package instead of the build output.
const packagedApp = process.env.ORION_E2E_APP ? path.resolve(ROOT, process.env.ORION_E2E_APP) : null

for (const built of packagedApp ? [packagedApp] : ['dist-electron/main.js', 'dist-electron/preload.cjs', 'dist/index.html'].map((file) => path.join(ROOT, file))) {
  if (!fs.existsSync(built)) {
    console.error(`Missing ${built} — run \`npm run build\` first.`)
    process.exit(1)
  }
}

/** A one-page PDF whose text is CP949 codes in a non-embedded CID font (KSCms-UHC-H), as older Korean software wrote them. */
function koreanCidPdf(hexText) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /HYSMyeongJo-Medium /Encoding /KSCms-UHC-H /DescendantFonts [6 0 R] >>',
    null,
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HYSMyeongJo-Medium /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 1 >> /FontDescriptor 7 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /HYSMyeongJo-Medium /Flags 6 /FontBBox [0 -148 1001 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 60 >>',
  ]
  const stream = `BT /F1 24 Tf 72 720 Td <${hexText}> Tj ET`
  objects[4] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  let body = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = body.length
    body += `${i + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body, 'latin1')
}

const pageErrors = []
const mainLog = []
// A stand-in for a local Ollama server, so inline completion can be checked
// without a model: it lists one code model and answers the request made at the
// end of a file with a fixed completion of two lines.
const ollamaRequests = []
const fakeOllama = http.createServer((request, response) => {
  let body = ''
  request.on('data', (chunk) => (body += chunk))
  request.on('end', () => {
    ollamaRequests.push({ url: request.url, body: body ? JSON.parse(body) : null })
    response.setHeader('Content-Type', 'application/json')
    if (request.url === '/api/tags') response.end(JSON.stringify({ models: [{ name: 'qwen2.5-coder:1.5b' }] }))
    else if (request.url === '/api/chat') response.end(JSON.stringify({ message: { content: '6 *\n  7' } }))
    else {
      response.statusCode = 404
      response.end('{}')
    }
  })
})
await new Promise((resolve) => fakeOllama.listen(0, '127.0.0.1', resolve))

// A stand-in for the Anthropic API (the main process's fetch is pointed at it), so
// the privacy gate can be checked on a real request leaving the app: it
// records each body and answers with a reply that quotes a placeholder.
const cloudRequests = []
const fakeAnthropic = http.createServer((request, response) => {
  let body = ''
  request.on('data', (chunk) => (body += chunk))
  request.on('end', () => {
    cloudRequests.push({ url: request.url, body })
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({
      id: 'msg_e2e', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'text', text: 'const id = "[주민등록번호-1]" // checked' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    }))
  })
})
await new Promise((resolve) => fakeAnthropic.listen(0, '127.0.0.1', resolve))

// A stand-in for the 국가법령정보센터 Open API (ORION_LAW_API_BASE accepts
// only loopback), answering in the documented JSON shapes.
const lawRequests = []
const fakeLaw = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  lawRequests.push(url)
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  if (url.searchParams.get('OC') !== 'e2e-oc') {
    response.end(JSON.stringify({ result: '사용자 정보 검증에 실패하였습니다.', msg: 'IP주소 및 도메인주소를 등록해 주세요.' }))
  } else if (url.pathname.endsWith('/lawSearch.do')) {
    const query = url.searchParams.get('query').replace(/"/g, '')
    const law = query === '국세기본법' ? [{ 법령일련번호: '270001', 현행연혁코드: '현행', 법령명한글: '국세기본법', 법령ID: '001586', 공포일자: '20251223', 시행일자: '20260101', 법령구분명: '법률' }] : []
    response.end(JSON.stringify({ LawSearch: { totalCnt: String(law.length), page: '1', law } }))
  } else if (url.pathname.endsWith('/lawService.do') && url.searchParams.get('JO') === '004502') {
    response.end(JSON.stringify({ 법령: { 기본정보: { 법령ID: '001586', 법령명_한글: '국세기본법', 공포일자: '20251223', 시행일자: '20260101' }, 조문: { 조문단위: [
      { 조문번호: '45', 조문가지번호: '2', 조문여부: '조문', 조문제목: '경정 등의 청구', 조문내용: '제45조의2(경정 등의 청구)',
        항: [{ 항번호: '①', 항내용: '① 과세표준신고서를 법정신고기한까지 제출한 자는 … 경정을 청구할 수 있다.' }, { 항번호: '②', 항내용: '② 후발적 사유 …' }] },
    ] } } }))
  } else {
    response.end(JSON.stringify({ 법령: { 기본정보: { 법령명_한글: '국세기본법' }, 조문: { 조문단위: [] } } }))
  }
})
await new Promise((resolve) => fakeLaw.listen(0, '127.0.0.1', resolve))

const env = {
  ...process.env,
  OLLAMA_HOST: `127.0.0.1:${fakeOllama.address().port}`,
  // As a shell set up for another tool: the app must not send its key there.
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
  ORION_LAW_API_BASE: `http://127.0.0.1:${fakeLaw.address().port}/DRF`,
}
delete env.VITE_DEV_SERVER_URL
delete env.NODE_OPTIONS
delete env.ELECTRON_RUN_AS_NODE

// Isolated profile: the test writes settings and an API key file.
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-e2e-'))
const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-e2e-ws-'))
const sampleFile = path.join(workspaceDir, 'greeting.ts')
fs.writeFileSync(sampleFile, 'export const greeting: string = "hello from orion"\n')
const secondFile = path.join(workspaceDir, 'farewell.ts')
fs.writeFileSync(secondFile, 'export const farewell = "bye"\n')
// A repository in which greeting.ts has changes, for the marks in the gutter.
const git = (...args) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: workspaceDir, stdio: 'ignore' })
git('init')
git('config', 'core.autocrlf', 'false')
git('add', '.')
git('commit', '-m', 'first')
fs.appendFileSync(sampleFile, '// line b\n// line a\n')

const app = await _electron.launch({
  executablePath: packagedApp ?? require('electron'),
  // The workspace is named on the command line, as `orion-ide <folder>` does:
  // the main process only lets the renderer open folders the user chose.
  args: [...(packagedApp ? [] : [ROOT]), '--no-sandbox', '--disable-gpu', `--user-data-dir=${userDataDir}`, workspaceDir],
  env,
  timeout: 60_000,
})
app.process().stdout?.on('data', (chunk) => mainLog.push(String(chunk)))
app.process().stderr?.on('data', (chunk) => mainLog.push(String(chunk)))

let win
try {
  console.log(`Electron smoke test${packagedApp ? ` (packaged: ${path.relative(ROOT, packagedApp)})` : ''}`)
  win = await app.firstWindow({ timeout: 30_000 })
  // Native message boxes block the main process. Record them and answer
  // Cancel, so an unexpected one fails a check instead of hanging the run.
  await app.evaluate(({ dialog }) => {
    globalThis.__nativeDialogs = []
    dialog.showMessageBoxSync = (_win, options) => {
      globalThis.__nativeDialogs.push(options.message)
      return 2
    }
  })
  win.on('pageerror', (error) => pageErrors.push(error.message))
  // Everything the renderer runs must come from the app bundle. Only the
  // local Ollama endpoint may be contacted over the network.
  const remoteRequests = []
  win.on('request', (request) => {
    const url = request.url()
    if (/^https?:/i.test(url) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(url)) remoteRequests.push(url)
  })
  // Content-Security-Policy violations are reported on the console.
  const cspViolations = []
  win.on('console', (message) => {
    const text = message.text()
    if (/Content Security Policy|Refused to (load|execute|apply|connect|create|evaluate)/i.test(text)) cspViolations.push(text.slice(0, 200))
  })
  // Reload so the listeners above also see the initial page load.
  await win.reload()
  await win.waitForLoadState('domcontentloaded')
  await win.waitForFunction(() => (document.getElementById('root')?.children.length ?? 0) > 0, null, { timeout: 30_000 })

  const state = await win.evaluate(() => ({
    url: location.href,
    api: typeof window.api,
    methods: window.api ? Object.keys(window.api).length : 0,
  }))
  check(state.url.startsWith('file:') && state.url.endsWith('/dist/index.html'), `window shows the bundled renderer (${state.url})`)
  const csp = await win.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '')
  check(/script-src 'self'(;|$)/.test(csp) && !csp.includes('unsafe-eval'), "Content-Security-Policy forbids remote, inline and eval'd scripts")
  const webPreferences = await app.evaluate(({ BrowserWindow }) => {
    const prefs = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences()
    return { sandbox: prefs?.sandbox, contextIsolation: prefs?.contextIsolation, nodeIntegration: prefs?.nodeIntegration }
  })
  check(
    webPreferences.sandbox === true && webPreferences.contextIsolation === true && webPreferences.nodeIntegration === false,
    `renderer is sandboxed and context-isolated (${JSON.stringify(webPreferences)})`,
  )
  check(state.api === 'object' && state.methods > 100, `preload exposes window.api (${state.methods} methods)`)
  check(true, 'React rendered into #root')

  const info = await win.evaluate(() => window.api.appGetInfo())
  check(info.version === pkg.version, `IPC round-trip app:get-info returns ${info.version}`)

  // Editor: open a workspace file the way the OS/menu does and wait for Monaco.
  // Open the folder the way the File menu does, so the workspace watcher runs.
  await app.evaluate(({ BrowserWindow }, dir) => {
    BrowserWindow.getAllWindows()[0].webContents.send('app:open-folder', dir)
  }, workspaceDir)
  await win.waitForFunction(() => document.body.innerText.includes('greeting.ts'), null, { timeout: 15_000 })
  const notChosen = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-e2e-other-'))
  const selfDeclared = await win.evaluate((dir) => window.api.openWorkspace(dir).then(() => 'opened', (err) => String(err.message)), notChosen)
  fs.rmSync(notChosen, { recursive: true, force: true })
  check(/Open Folder first/.test(selfDeclared), `the renderer cannot open a folder the user did not choose (${selfDeclared.slice(-60)})`)
  const openFile = (filePath) =>
    app.evaluate(({ BrowserWindow }, file) => {
      BrowserWindow.getAllWindows()[0].webContents.send('app:open-file', file)
    }, filePath)
  // Monaco renders spaces as U+00A0.
  const editorText = async () =>
    (await win.locator('.monaco-editor .view-lines').first().innerText()).replace(/\u00a0/g, ' ')
  await openFile(sampleFile)
  await win.waitForSelector('.monaco-editor .view-lines', { timeout: 30_000 })
  await win.waitForFunction(() => document.querySelector('.monaco-editor .view-lines')?.textContent?.includes('hello'), null, { timeout: 15_000 })
  check((await editorText()).includes('hello from orion'), 'opening a file shows it in the Monaco editor')
  // The first file's editor mounts after the panel does; its git marks were lost.
  const gutterMark = win.locator('.monaco-editor .orion-git-gutter-added')
  await gutterMark.first().waitFor({ state: 'attached', timeout: 10_000 }).catch(() => {})
  check((await gutterMark.count()) > 0, 'the first file opened shows its git changes in the gutter')

  // The title bar menus, with the mouse: they opened clipped to the bar, so
  // nothing was seen or could be clicked. The mouse goes to where an item is;
  // locator.click() would first scroll the item into view inside the bar.
  const clickMenu = async (...labels) => {
    await win.getByRole('menubar').getByRole('menuitem', { name: labels[0], exact: true }).click({ timeout: 10_000 })
    for (const label of labels.slice(1)) {
      const item = win.getByRole('menu').getByRole('menuitem', { name: label })
      const box = await item.waitFor({ timeout: 10_000 }).then(() => item.boundingBox(), () => null)
      if (!box) return ` (${label} did not appear)`
      // In steps, as a hand moves: a gap on the way closes a submenu.
      await win.mouse.move(box.x + 8, box.y + box.height / 2, { steps: 60 })
    }
    await win.mouse.down()
    await win.mouse.up()
    return ''
  }
  const paletteInput = win.locator('input[placeholder="Type a command..."]')
  const viewMenu = await clickMenu('View', 'Command Palette')
  await paletteInput.waitFor({ timeout: 10_000 }).catch(() => {})
  check((await paletteInput.count()) === 1, `a title bar menu item can be clicked${viewMenu}`)
  await win.keyboard.press('Escape')
  await paletteInput.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {})
  const barHeight = (wanted) => win
    .waitForFunction((height) => Math.round(document.querySelector('[role="banner"]').getBoundingClientRect().height) === height, wanted, { timeout: 10_000 })
    .then(() => true, () => false)
  const zenMenu = await clickMenu('View', 'Appearance', 'Zen Mode')
  check(await barHeight(0), `an item of a submenu can be clicked, and Zen Mode hides the title bar${zenMenu}`)
  await win.keyboard.press('Escape')
  check(await barHeight(38), 'Escape leaves Zen Mode and brings the title bar back')

  // Undo must stay inside the file: with one shared model, Ctrl+Z after
  // switching tabs restored the previous file's text into the current one.
  await openFile(secondFile)
  await win.waitForFunction(() => document.querySelector('.monaco-editor .view-lines')?.textContent?.includes('farewell'), null, { timeout: 15_000 })
  await win.locator('.monaco-editor .view-lines').first().click()
  await win.keyboard.press('Control+z')
  await win.waitForTimeout(500)
  // Read the model, not the DOM: view-lines can be mid-render right after a key press.
  const afterUndo = await win.evaluate(() => window.monaco?.editor.getEditors().map((editor) => editor.getValue()).join('\n') ?? '')
  check(afterUndo.includes('farewell') && !afterUndo.includes('hello from orion'), 'undo after switching files does not bring back the other file')

  // Saving and external changes (farewell.ts is the active editor).
  const dialogs = []
  win.on('dialog', (dialog) => {
    // The main process answers beforeunload (will-prevent-unload) before this
    // sees it; dismissing it again fails with "No dialog is showing".
    if (dialog.type() !== 'beforeunload') dialogs.push(dialog.message())
    dialog.dismiss().catch(() => {})
  })
  const modelValue = () => win.evaluate(() => window.monaco.editor.getEditors()[0].getValue())
  const typeAtEnd = async (text) => {
    await win.locator('.monaco-editor .view-lines').first().click()
    await win.keyboard.press('Control+End')
    await win.keyboard.type(text)
  }
  const disk = () => fs.readFileSync(secondFile, 'utf8')

  await typeAtEnd('// typed\n')
  await win.waitForTimeout(2000)
  check(disk().includes('// typed'), 'auto-save writes edits to disk')

  // An external change right after our own save must still reach the editor.
  fs.writeFileSync(secondFile, 'export const farewell = "changed outside"\n')
  await win.waitForFunction(() => window.monaco.editor.getEditors()[0].getValue().includes('changed outside'), null, { timeout: 10_000 }).catch(() => {})
  check((await modelValue()).includes('changed outside'), 'an external change shortly after a save reloads the clean editor')

  // With unsaved edits, an external change must not be overwritten.
  await typeAtEnd('// unsaved\n')
  fs.writeFileSync(secondFile, 'export const farewell = "edited elsewhere"\n')
  await win.waitForTimeout(2500)
  check(disk().includes('edited elsewhere'), 'auto-save does not overwrite a file that changed on disk')
  check((await win.locator('text=changed on disk').count()) > 0, 'the editor flags the conflict')
  await win.keyboard.press('Control+s')
  await win.waitForTimeout(800)
  check(dialogs.length > 0 && disk().includes('edited elsewhere'), 'Ctrl+S asks before overwriting it (declined here)')
  // Inline completion: typing asks the (fake) local model once after a pause,
  // Tab inserts the suggestion, and moving the caret asks for nothing.
  const completionFile = path.join(workspaceDir, 'answer.ts')
  fs.writeFileSync(completionFile, 'export const one = 1\n')
  await openFile(completionFile)
  await win.waitForFunction(() => window.monaco.editor.getEditors()[0].getValue().includes('one = 1'), null, { timeout: 15_000 })
  await typeAtEnd('export const answer = ')
  // Its first line is drawn in the caret's line, the others below; each in several colored spans.
  const shownSuggestion = () => win.evaluate(() => ['.ghost-text-decoration', '.ghost-text']
    .map((part) => [...document.querySelectorAll(`.monaco-editor ${part}`)].map((el) => el.textContent).join('').replace(/\s/g, '')).join('|'))
  for (let i = 0; i < 100 && (await shownSuggestion()) !== '6*|7'; i++) await win.waitForTimeout(100)
  const shown = await shownSuggestion()
  check(shown === '6*|7', `the inline suggestion is shown at the caret, all its lines (${JSON.stringify(shown)})`)
  // Earlier typing in this test asked for completions too; count this line's.
  const completionRequests = ollamaRequests.filter(
    (request) => request.url === '/api/chat' && request.body.messages.at(-1).content.endsWith('export const answer = <CURSOR/>'),
  )
  check(completionRequests.length === 1, `typing a line requests one inline completion after a pause (${completionRequests.length} request(s))`)
  // Accepted within 50 ms of being drawn, faster than anyone reads it, Monaco
  // cancels its own screen reader cue and logs an unhandled "Canceled".
  await win.waitForTimeout(200)
  await win.keyboard.press('Tab')
  await win.waitForTimeout(300)
  check((await modelValue()).includes('export const answer = 6 *\n  7'), 'Tab accepts the inline suggestion')
  const requestsBeforeCaretMoves = ollamaRequests.length
  await win.keyboard.press('ArrowUp')
  await win.keyboard.press('ArrowDown')
  await win.waitForTimeout(1200)
  check(ollamaRequests.length === requestsBeforeCaretMoves, 'moving the caret requests no completion')

  // Ctrl+I in the editor opens the inline AI edit. It was bound to Ctrl+K,
  // which starts Monaco's and the app's chords, so it never fired.
  await win.locator('.monaco-editor .view-lines').first().click()
  await win.keyboard.press('Control+i')
  await win.waitForSelector('textarea[placeholder^="Describe code to generate at cursor"]', { timeout: 5_000 }).catch(() => {})
  check((await win.locator('textarea[placeholder^="Describe code to generate at cursor"]').count()) > 0, 'Ctrl+I in the editor opens the inline AI edit')
  await win.keyboard.press('Escape')

  // Split view: a command run from the palette acts on the pane used last, and
  // the status bar describes that pane. Both used to stay with the first one.
  const listFile = path.join(workspaceDir, 'list.json')
  fs.writeFileSync(listFile, '[\r\n2,\r\n1\r\n]\r\n')
  await openFile(listFile)
  const paneText = (name) => win.evaluate((end) => window.monaco.editor.getEditors().find((editor) => editor.getModel()?.uri.path.endsWith(end))?.getValue(), name)
  await win.waitForFunction(() => window.monaco.editor.getEditors()[0]?.getModel()?.uri.path.endsWith('/list.json'), null, { timeout: 15_000 })
  await win.evaluate(() => window.dispatchEvent(new Event('orion:split-editor-right')))
  await win.waitForFunction(() => window.monaco.editor.getEditors().some((editor) => editor.getModel()?.uri.path.endsWith('/greeting.ts')), null, { timeout: 15_000 })
  const statusBarShows = (language, eol) => win.waitForFunction(
    ([wantedLanguage, wantedEol]) => document.querySelector(`[title^="Language: ${wantedLanguage} ("]`) && document.querySelector('[title^="End of line"]')?.textContent.includes(wantedEol),
    [language, eol], { timeout: 5_000 },
  ).then(() => true, () => false)
  const splitFirst = await statusBarShows('JSON', 'CRLF')
  await win.locator('.monaco-editor .view-lines', { hasText: 'line b' }).click()
  const splitSecond = await statusBarShows('TypeScript', 'LF')
  check(splitFirst && splitSecond, `the status bar follows the pane in use (${splitFirst}, ${splitSecond})`)
  await win.keyboard.press('Control+a')
  await win.keyboard.press('Control+Shift+p')
  await win.waitForFunction(() => document.activeElement?.tagName === 'INPUT', null, { timeout: 5_000 })
  await win.keyboard.type('Sort Lines Ascending')
  await win.waitForTimeout(300)
  await win.keyboard.press('Enter')
  await win.waitForFunction(() => window.monaco.editor.getEditors().some((editor) => editor.getValue().includes('// line a\n// line b')), null, { timeout: 5_000 }).catch(() => {})
  const sorted = await paneText('/greeting.ts')
  check(
    sorted.includes('// line a\n// line b') && (await paneText('/list.json')) === '[\r\n2,\r\n1\r\n]\r\n',
    `a palette command acts on the second pane after it was used (${JSON.stringify(sorted)})`,
  )
  // Monaco logs "Canceled" when an editor goes away right after an edit in it.
  await win.waitForTimeout(1500)
  await win.evaluate(() => window.dispatchEvent(new Event('orion:split-editor-right')))
  await win.waitForFunction(() => window.monaco.editor.getEditors().length === 1, null, { timeout: 5_000 }).catch(() => {})

  // Integrated terminal: a real pty runs a command in the workspace.
  const terminal = await win.evaluate(async () => {
    let output = ''
    const unsubscribe = window.api.onTermData((id, data) => {
      if (id === 'e2e-term') output += data
    })
    const created = await window.api.termCreate('e2e-term')
    await new Promise((resolve) => setTimeout(resolve, 800))
    window.api.termWrite('e2e-term', 'echo orion-$((6*7))\r')
    await new Promise((resolve) => setTimeout(resolve, 1500))
    unsubscribe()
    window.api.termKill('e2e-term')
    return { created, output }
  })
  check(terminal.created.success === true && terminal.output.includes('orion-42'), `integrated terminal runs commands${terminal.created.error ? ` (${terminal.created.error})` : ''}`)

  // File safety. "New File" used to truncate an existing file and a rename
  // replaced its target; both now fail and leave the file alone.
  const keepFile = path.join(workspaceDir, 'keep.md')
  fs.writeFileSync(keepFile, 'a week of work\n')
  await win.waitForFunction(() => document.body.innerText.includes('keep.md'), null, { timeout: 10_000 })
  await win.locator('[title="New File"]').first().click()
  // The name field takes focus on the next frame; typing earlier would go to
  // the editor that had focus before.
  await win.waitForFunction(() => document.activeElement instanceof HTMLInputElement && !document.activeElement.closest('.monaco-editor'), null, { timeout: 5_000 })
  await win.keyboard.type('keep.md')
  await win.keyboard.press('Enter')
  await win.waitForFunction(() => document.body.innerText.includes('already exists'), null, { timeout: 5_000 }).catch(() => {})
  check(
    fs.readFileSync(keepFile, 'utf8') === 'a week of work\n' && (await win.locator('text=already exists').count()) > 0,
    'New File with the name of an existing file reports it and leaves the file intact',
  )
  const renamedOnto = await win.evaluate(([from, to]) => window.api.renameFile(from, to), [sampleFile, keepFile])
  check(
    renamedOnto.success === false && fs.existsSync(sampleFile) && fs.readFileSync(keepFile, 'utf8') === 'a week of work\n',
    `renaming onto an existing file is refused (${renamedOnto.error})`,
  )

  // Encodings. A file is opened only if it can be saved back unchanged.
  const latin1File = path.join(workspaceDir, 'legacy-latin1.txt')
  const latin1Bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])
  fs.writeFileSync(latin1File, latin1Bytes)
  await openFile(latin1File)
  await win.waitForFunction(() => document.body.innerText.includes('not UTF-8'), null, { timeout: 5_000 }).catch(() => {})
  const tabsAfterLatin1 = await win.evaluate(() => window.monaco.editor.getModels().map((model) => model.uri.path))
  check(
    (await win.locator('text=not UTF-8').count()) > 0 && !tabsAfterLatin1.some((uri) => uri.endsWith('legacy-latin1.txt')) && fs.readFileSync(latin1File).equals(latin1Bytes),
    'a file that is not UTF-8 is refused with a reason instead of opened as mangled text',
  )
  const utf16File = path.join(workspaceDir, 'wide.txt')
  fs.writeFileSync(utf16File, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('héllo\n', 'utf16le')]))
  await openFile(utf16File)
  await win.waitForFunction(() => window.monaco.editor.getEditors()[0].getValue().includes('héllo'), null, { timeout: 15_000 })
  await typeAtEnd('wörld')
  await win.waitForTimeout(2000)
  const utf16Saved = fs.readFileSync(utf16File)
  check(
    utf16Saved[0] === 0xff && utf16Saved[1] === 0xfe && utf16Saved.subarray(2).toString('utf16le') === 'héllo\nwörld',
    'a UTF-16 file edited in the editor is saved back as UTF-16',
  )
  // 1x1 PNG: opens as an image preview, and no save can write over it.
  const pngFile = path.join(workspaceDir, 'pixel.png')
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  fs.writeFileSync(pngFile, pngBytes)
  await openFile(pngFile)
  await win.waitForFunction(() => [...document.images].some((image) => image.src.endsWith('/pixel.png') && image.naturalWidth === 1), null, { timeout: 10_000 }).catch(() => {})
  const pngShown = await win.evaluate(() => [...document.images].some((image) => image.src.endsWith('/pixel.png') && image.naturalWidth === 1))
  const pngWrite = await win.evaluate((file) => window.api.writeFile(file, ''), pngFile)
  check(pngShown && pngWrite.success === false && fs.readFileSync(pngFile).equals(pngBytes), `an image opens as a preview and cannot be overwritten (${pngWrite.error})`)

  const workerUrls = win.workers().map((worker) => worker.url())
  check(workerUrls.length > 0 && workerUrls.every((url) => url.startsWith('file:')), `Monaco workers come from the bundle (${workerUrls.length})`)
  // Editor language settings land on Monaco's TypeScript and JSON services
  // (top-level `typescript` / `json` since Monaco 0.58).
  const languageSettings = await win.evaluate(() => ({
    ts: window.monaco.typescript?.typescriptDefaults.getCompilerOptions(),
    json: window.monaco.json?.jsonDefaults.diagnosticsOptions,
  }))
  check(
    languageSettings.ts?.allowJs === true && languageSettings.ts?.strict === true && languageSettings.json?.allowComments === true,
    'the editor configures the TypeScript and JSON language services',
  )

  // Navigation guard: a file: URL must neither load in the window nor be
  // handed to the OS; an https link must go to shell.openExternal only.
  await app.evaluate(({ shell }) => {
    globalThis.__openedExternally = []
    shell.openExternal = async (url) => {
      globalThis.__openedExternally.push(url)
    }
  })
  await win.evaluate(() => {
    location.href = 'file:///etc/passwd'
  })
  await win.waitForTimeout(500)
  await win.evaluate(() => {
    location.href = 'https://example.com/docs'
  })
  await win.waitForTimeout(500)
  const opened = await app.evaluate(() => globalThis.__openedExternally)
  // farewell.ts has unsaved edits: a link must not ask about saving them.
  const navigationDialogs = await app.evaluate(() => globalThis.__nativeDialogs)
  check(navigationDialogs.length === 0, `following a link with unsaved edits asks nothing about saving${navigationDialogs.length ? ` (${navigationDialogs.join(' | ')})` : ''}`)
  const urlAfter = await win.evaluate(() => location.href)
  check(urlAfter === state.url, 'window stayed on the app after navigation attempts')
  check(!opened.some((url) => url.startsWith('file:')), 'file: navigation was not handed to the OS')
  check(opened.includes('https://example.com/docs'), 'https navigation was routed to shell.openExternal')

  // API keys: stored encrypted by the main process, never readable back.
  const userData = await app.evaluate(({ app }) => app.getPath('userData'))
  check(path.resolve(userData) === path.resolve(userDataDir), `isolated user data directory (${userData})`)
  const secret = 'sk-ant-api03-E2E-SMOKE-not-a-real-key'
  const saved = await win.evaluate((key) => window.api.omoSetApiKeys({ anthropic: key }), secret)
  check(saved.success && saved.configured?.anthropic === true, 'omo:set-api-keys stores a key and reports it configured')
  const status = await win.evaluate(() => window.api.omoGetApiKeyStatus())
  check(status.configured.anthropic === true && !JSON.stringify(status).includes(secret), 'omo:get-api-key-status reports configured without returning the key')
  const keyFile = path.join(userData, 'api-keys.json')
  if (saved.persisted) {
    const onDisk = fs.readFileSync(keyFile, 'utf8')
    check(!onDisk.includes(secret), 'api-keys.json does not contain the plaintext key')
  } else {
    check(!fs.existsSync(keyFile), 'without OS encryption no key file is written')
  }
  // Client data protection: masked by default, restored in the reply, logged without content.
  const rrn = '900101-1234568'
  const privacyDefaults = await win.evaluate(() => window.api.privacyGetSettings())
  check(privacyDefaults.cloudAi === 'mask', `cloud AI requests are masked by default (${privacyDefaults.cloudAi})`)
  // The app always calls the provider's own address, so the stand-in is put
  // behind fetch. Nothing else may leave this machine.
  await app.evaluate((_electron, port) => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (input, init) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
      if (url.origin === 'https://api.anthropic.com') return realFetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, init)
      if (url.hostname !== '127.0.0.1' || url.port === '9') throw new Error(`Unexpected request to ${url.origin}`)
      return realFetch(input, init)
    }
  }, fakeAnthropic.address().port)
  const edit = await win.evaluate((code) => window.api.aiEdit({ instruction: 'check', code, model: 'Claude Opus 5.5' }), `const id = "${rrn}"`)
  check(cloudRequests.length === 1 && !cloudRequests[0].body.includes('900101') && cloudRequests[0].body.includes('[주민등록번호-1]'), 'an inline edit reaches the provider with the resident number masked')
  check(edit.text === `const id = "${rrn}" // checked`, `the reply comes back with the original value restored (${JSON.stringify(edit)})`)
  const logFile = path.join(userData, 'ai-transmissions.jsonl')
  const logText = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : ''
  check(logText.includes('"rrn":1') && !logText.includes('900101'), 'the transmission log records what was masked, not the content')
  const preview = await win.evaluate((text) => window.api.privacyPreview(text), `${rrn} hong@example.com`)
  check(preview.text === '[주민등록번호-1] [이메일-1]', `privacy preview masks locally (${preview.text})`)
  await win.evaluate(() => window.api.privacySetSettings({ cloudAi: 'block', kinds: [], customTerms: [] }))
  const blocked = await win.evaluate(() => window.api.aiEdit({ instruction: 'check', code: 'x', model: 'Claude Opus 5.5' }))
  check(cloudRequests.length === 1 && /차단/.test(blocked.error ?? ''), `under block nothing is sent (${JSON.stringify(blocked)})`)
  const onDiskPrivacy = JSON.parse(fs.readFileSync(path.join(userData, 'privacy.json'), 'utf8'))
  check(onDiskPrivacy.cloudAi === 'block', 'the privacy policy is kept on disk by the main process')
  await win.evaluate(() => window.api.privacySetSettings({ cloudAi: 'mask', kinds: ['rrn', 'foreignerRn', 'corporateRn', 'businessRn', 'card', 'account', 'passport', 'phone', 'email'], customTerms: [] }))

  const removed = await win.evaluate(() => window.api.omoSetApiKeys({ anthropic: null }))
  check(removed.success && removed.configured?.anthropic === false, 'a key can be removed')

  // Clipboard: the main-process clipboard is asynchronous since Electron 44.
  const clipText = 'orion clipboard ✓ 42'
  const clipWrite = await win.evaluate((text) => window.api.clipboardWriteText(text), clipText)
  const clipRead = await win.evaluate(() => window.api.clipboardReadText())
  check(clipWrite.success && clipRead.success && clipRead.text === clipText, `clipboard text round-trips through the main process (${JSON.stringify(clipRead)})`)
  const copied = await win.evaluate((file) => window.api.copyPathToClipboard(file), keepFile)
  const copiedRead = await win.evaluate(() => window.api.clipboardReadText())
  check(copied.success && copiedRead.text === keepFile, 'Copy Path puts the file path on the clipboard')

  // Settings (electron-store): written by the main process, read back, and
  // on disk in the user data directory.
  const savedSettings = await win.evaluate(() => window.api.setSettings({ fontSize: 17 }))
  const readSettings = await win.evaluate(() => window.api.getSettings())
  const settingsFile = path.join(userData, 'orion-settings.json')
  const onDiskSettings = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : null
  check(
    savedSettings.fontSize === 17 && readSettings.fontSize === 17 && readSettings.theme === 'dark' && onDiskSettings?.fontSize === 17,
    'settings are stored by the main process and kept on disk',
  )

  // 세무 계산기: opened as the palette command does, computed in the bundled renderer.
  await win.evaluate(() => window.dispatchEvent(new CustomEvent('orion:tax-calculator')))
  const taxDialog = win.getByRole('dialog', { name: '세무 계산기' })
  await taxDialog.waitFor({ timeout: 10_000 })
  await taxDialog.getByLabel('귀속연도').fill('2026')
  await taxDialog.getByLabel('과세표준').fill('50000000')
  await taxDialog.getByRole('button', { name: '계산' }).click()
  const taxHeadline = await taxDialog.getByTestId('tax-headline').textContent()
  check(taxHeadline === '6,240,000원', `the tax calculator computes 종합소득세 in the app (${taxHeadline})`)
  await win.keyboard.press('Escape')
  await taxDialog.waitFor({ state: 'detached', timeout: 5_000 })
  check(true, 'Escape closes the tax calculator')

  // 문서 텍스트 추출: a real PDF (printed by Chromium) read by pdf.js in its
  // worker, under the app's CSP, opened as a Markdown tab with page labels.
  const pdfFile = path.join(workspaceDir, 'notice.pdf')
  const pdfBase64 = await app.evaluate(async ({ BrowserWindow }) => {
    const printer = new BrowserWindow({ show: false })
    const html = '<p>Tax notice 2026 amount 1,500,000</p><p style="page-break-before:always">Second page 90 days</p><p>납세고지서</p>'
    await printer.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    const pdf = await printer.webContents.printToPDF({})
    printer.destroy()
    return pdf.toString('base64')
  })
  fs.writeFileSync(pdfFile, Buffer.from(pdfBase64, 'base64'))
  await win.evaluate((file) => window.dispatchEvent(new CustomEvent('orion:extract-document', { detail: { path: file } })), pdfFile)
  const extracted = await win
    .waitForFunction(() => window.monaco?.editor.getModels().map((model) => model.getValue()).find((text) => text.includes('— 추출 텍스트')), null, { timeout: 20_000 })
    .then((handle) => handle.jsonValue(), (error) => `not opened: ${error.message}`)
  check(
    /## p\.1[\s\S]*Tax notice 2026 amount 1,500,000[\s\S]*## p\.2[\s\S]*Second page 90 days/.test(extracted),
    `a workspace PDF is extracted in the app, with page labels (${String(extracted).slice(0, 160).replace(/\n/g, ' ')})`,
  )
  console.log(`    (Korean text in the printed PDF ${extracted.includes('납세고지서') ? 'came through' : 'did not come through; this machine may lack a Korean font'})`)

  // Older Korean PDFs name a non-embedded font with a predefined CMap
  // (KSCms-UHC-H, i.e. CP949 codes) instead of carrying a ToUnicode map;
  // their text is only readable with the CMaps bundled in the app.
  const cidPdfFile = path.join(workspaceDir, 'legacy-cid.pdf')
  fs.writeFileSync(cidPdfFile, koreanCidPdf('b3b3bcbcb0edc1f6bcad')) // 납세고지서 in CP949
  await win.evaluate((file) => window.dispatchEvent(new CustomEvent('orion:extract-document', { detail: { path: file } })), cidPdfFile)
  const cidExtracted = await win
    .waitForFunction(() => window.monaco?.editor.getModels().map((model) => model.getValue()).find((text) => text.includes('legacy-cid.pdf — 추출 텍스트')), null, { timeout: 20_000 })
    .then((handle) => handle.jsonValue(), (error) => `not opened: ${error.message}`)
  check(/## p\.1\n\n납세고지서/.test(cidExtracted), `a PDF in a predefined Korean CMap (KSCms-UHC-H) is read with the bundled CMaps (${String(cidExtracted).slice(0, 120).replace(/\n/g, ' ')})`)

  // 법령 조회: the OC is stored by the main process, lookups go out from there
  // with it, and the dialog checks an AI answer's citations against the source.
  const lawNoKey = await win.evaluate(() => window.api.lawArticle({ law: '국세기본법', article: 45, branch: 2 }))
  check(!lawNoKey.ok && lawNoKey.code === 'no-key' && lawRequests.length === 0, `without an OC nothing is sent (${JSON.stringify(lawNoKey)})`)
  const lawKeySaved = await win.evaluate(() => window.api.lawSetKey('e2e-oc'))
  const lawKeyFile = fs.readFileSync(path.join(userData, 'law-api-key.json'), 'utf8')
  check(lawKeySaved.success && lawKeySaved.configured && !lawKeyFile.includes('e2e-oc'), 'the OC is stored encrypted by the main process')
  const lawArticle = await win.evaluate(() => window.api.lawArticle({ law: '국세기본법', article: 45, branch: 2 }))
  check(
    lawArticle.ok && lawArticle.value.title === '경정 등의 청구' && !JSON.stringify(lawArticle).includes('e2e-oc')
      && lawRequests.some((u) => u.searchParams.get('JO') === '004502' && u.searchParams.get('ID') === '001586'),
    `an article is looked up by exact law name and JO, and the OC is not returned (${JSON.stringify(lawArticle).slice(0, 160)})`,
  )
  await win.evaluate(() => window.dispatchEvent(new CustomEvent('orion:law-lookup', { detail: { text: '국세기본법 제45조의2 제1항에 따라 청구할 수 있고, 같은 법 제45조의2 제3항도 보라. 국세징수법 제1조.' } })))
  const lawDialog = win.getByRole('dialog', { name: '법령 조회' })
  await lawDialog.waitFor({ timeout: 10_000 })
  await lawDialog.getByRole('button', { name: '인용 검증' }).click()
  await lawDialog.getByTestId('law-verify').waitFor({ timeout: 10_000 })
  const statuses = await lawDialog.locator('[data-status]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-status')))
  check(
    JSON.stringify(statuses) === JSON.stringify(['verified', 'missing-part', 'not-found']),
    `citation check: 확인 · 항 없음 · 법령 없음 (${JSON.stringify(statuses)})`,
  )
  await win.keyboard.press('Escape')
  await lawDialog.waitFor({ state: 'detached', timeout: 5_000 })

  // 서식 초안: a 심판청구서 drafted in the app opens as a Markdown tab with the
  // 청구 취지 and the deadline memo.
  await win.evaluate(() => window.dispatchEvent(new CustomEvent('orion:drafts')))
  const draftDialog = win.getByRole('dialog', { name: '서식 초안' })
  await draftDialog.waitFor({ timeout: 10_000 })
  await draftDialog.getByRole('tab', { name: '심판청구서' }).click()
  await draftDialog.getByLabel('청구인 성명(상호)').fill('홍길동')
  await draftDialog.getByLabel('처분청').fill('강남세무서장')
  await draftDialog.getByLabel('처분일 (고지서 발부일)').fill('2026-11-02')
  await draftDialog.getByLabel('처분 통지를 받은 날').fill('2026-11-05')
  await draftDialog.getByLabel('귀속연도·과세기간').fill('2024년 귀속')
  await draftDialog.getByLabel('고지세액 (원)').fill('12345000')
  await draftDialog.getByLabel('청구 이유').fill('사실관계를 오인한 처분입니다.')
  await draftDialog.getByRole('button', { name: '초안 만들기' }).click()
  await draftDialog.waitFor({ state: 'detached', timeout: 10_000 })
  const drafted = await win
    .waitForFunction(() => window.monaco?.editor.getModels().map((model) => model.getValue()).find((text) => text.startsWith('# 심판청구서')), null, { timeout: 10_000 })
    .then((handle) => handle.jsonValue(), (error) => `not opened: ${error.message}`)
  check(
    String(drafted).includes('부과처분은 이를 취소한다.') && String(drafted).includes('**조세심판원장 귀하**') && String(drafted).includes('2027. 2. 3.'),
    `a 심판청구서 draft opens with its 청구 취지 and deadline (${String(drafted).slice(0, 80).replace(/\n/g, ' ')})`,
  )

  check(cspViolations.length === 0, `no Content-Security-Policy violations${cspViolations.length ? `: ${cspViolations.slice(0, 3).join(' | ')}` : ''}`)
  check(remoteRequests.length === 0, `renderer loaded nothing from the network${remoteRequests.length ? `: ${[...new Set(remoteRequests)].slice(0, 3).join(', ')}` : ''}`)
  check(pageErrors.length === 0, `no uncaught renderer errors${pageErrors.length ? `: ${pageErrors.join(' | ')}` : ''}`)
  const mainErrors = mainLog.join('').split('\n').filter((line) => /Uncaught exception|Unhandled rejection/.test(line))
  check(mainErrors.length === 0, `no uncaught main-process errors${mainErrors.length ? `: ${mainErrors.join(' | ')}` : ''}`)

  // Closing the window with unsaved edits (farewell.ts still has some) asks
  // first; Cancel keeps it open. The native dialog is answered by a stub.
  const closeAttempt = await app.evaluate(async ({ dialog, BrowserWindow }) => {
    globalThis.__closeDialogs = []
    dialog.showMessageBoxSync = (_win, options) => {
      globalThis.__closeDialogs.push(options.message)
      return 2 // Cancel
    }
    BrowserWindow.getAllWindows()[0].close()
    await new Promise((resolve) => setTimeout(resolve, 1500))
    return { asked: globalThis.__closeDialogs, open: BrowserWindow.getAllWindows().length }
  })
  check(
    closeAttempt.asked.some((message) => /save your changes/i.test(message)) && closeAttempt.open === 1,
    `closing the window with unsaved edits asks first, and Cancel keeps it open (${JSON.stringify(closeAttempt)})`,
  )
} catch (error) {
  failures.push(String(error?.message || error))
  console.log(`  ✗ ${error?.message || error}`)
} finally {
  if (failures.length && win) {
    fs.mkdirSync(ARTIFACTS, { recursive: true })
    await win.screenshot({ path: path.join(ARTIFACTS, 'electron-smoke.png') }).catch(() => {})
    fs.writeFileSync(path.join(ARTIFACTS, 'main-process.log'), mainLog.join(''))
  }
  // Answer "Don't Save" so closing the app is not held up by unsaved test edits.
  await app
    .evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = () => 1
    })
    .catch(() => {})
  await app.close().catch(() => {})
  fakeOllama.close()
  fakeAnthropic.close()
  fakeLaw.close()
  fs.rmSync(userDataDir, { recursive: true, force: true })
  fs.rmSync(workspaceDir, { recursive: true, force: true })
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`)
  process.exit(1)
}
console.log('\nAll checks passed')
