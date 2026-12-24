# Changelog

All notable changes to Orion IDE will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security
- Don't Trust now has an effect: in a folder you do not trust, Run Task and Run Build Task show the exact commands and ask first. The status bar shows Restricted, where you can change your mind. Before, the answer was stored and nothing read it.
- An API key whose removal could not be saved stays listed as configured, with the reason. It used to disappear from Settings while still in use, and came back after a restart. Without OS encryption, removing a key also deletes its stored copy.
- `orion history` also masks passwords, bodies and headers written directly after a short curl option (`-uuser:password`, `-dbody`).
- API keys saved in Settings go only to the provider's own address. With `ANTHROPIC_BASE_URL` or `OPENAI_BASE_URL` set in the shell for another tool, the app sent them to that tool's server.
- Client-data masking finds resident, phone and account numbers next to an underscore (`홍길동_900101-1234567.pdf`) and in more spellings: en dashes and other hyphens, `(010)1234-5678`, `82-10-…`, an account number followed by the bank's name, lowercase passport numbers.
- Your own masking terms are also found in macOS file names (decomposed Hangul) and in other letter case, and inline edit refuses a selection that cuts one in half.
- Long attachments and files sent to the AI no longer end in the middle of a personal number, and the notice states how much was really sent.
- Duplicating or copying a file no longer writes through a broken link to a place outside the workspace.
- `orion history` no longer stores tokens, passwords or request bodies, and its file is readable by its owner only. Entries already stored are masked the next time a command runs.
- The CLI applies client-data protection to Ollama cloud models saved under another name, and whenever it cannot tell where a model runs.
- `orion diff` and `orion changelog --since` refuse refs that start with `-`, which git reads as options.
- Ollama cloud models (`…-cloud`) now follow the client-data protection policy and appear in the transmission log. They answer through the local Ollama address but send the text to ollama.com, so they passed unmasked, even when cloud AI was blocked. Orion no longer picks one by itself.
- `orion run --fix` does not send files that usually hold credentials (`.env`, `*.pem`, SSH keys), and a malformed `~/.orion/config.json` is reported without quoting it. It used to be ignored, which could send code to a cloud provider instead of the chosen local model.
- Personal-data masking covers the whole email, phone or account number when part of it is one of your custom terms, and a type you turned off no longer hides one that is on.
- `orion chat` stops with the reason when the configured provider is unavailable, instead of sending the conversation to another provider; `orion session resume` uses the provider and model the session was created with.
- `orion env` no longer copies parts of multi-line secrets into `.env.example`.
- Inline edit refuses a selection that starts or ends inside a personal identifier (e.g. half of a resident registration number before the selection, half inside it): the `<selection>` tag between the halves hid both from masking, so both were sent as written.
- Client-data masking: two different values that share their digits (for example `kim2024@naver.com` and `lee2024@daum.net`, or passports `M12345678` and `S12345678`) got the same placeholder, so the AI's reply could put one person's value where the other's belonged. Each value now gets its own placeholder.
- Client-data masking: the same number written two ways (`010-1234-5678` and `01012345678`, a card number with spaces and with dashes) shared one placeholder and the reply restored both as the first spelling. Each spelling is now restored exactly as written.
- Client-data masking: text in a request that already looked like a placeholder (for example a template containing `[이메일-1]`) could be replaced by a real e-mail address in the reply. Placeholders already present in a request are no longer issued, and only placeholders the app issued are restored.
- Inline completion: an identifier split by the caret (such as a resident registration number with the cursor in the middle) was sent unmasked, and the context window sent to the model, in inline completion and inline edit, could start or end partway through an identifier, sending the half the masking could not recognize. The text around the caret is now masked as one, and the windows are cut at a line break.
- The `orion` CLI now applies the app's client-data protection policy (Settings › 개인정보 보호) to Anthropic, OpenAI and remote Ollama requests: identifiers are masked and restored in the reply, "block" stops the request, and each request is recorded in the app's transmission log. Without the app's settings file the CLI masks by default.
- Client-data masking now recognizes American Express (4-6-5) and Diners Club (4-6-4) card numbers.
- Markdown preview: a URL inside a link or image target, title or alt text no longer gets wrapped in a second link, which let a crafted README add event handlers to the preview (and to "Export as HTML").
- The app now denies web permissions it does not use (camera, microphone, location, notifications and others); only clipboard access is granted, and only to the app's own pages.
- Removed the unused `task:run`, `task:kill`, `task:output` and `task:complete` IPC channels, which ran any command line in a hidden shell (only reachable from page code: tasks run in a terminal). `task:list-scripts` stays.
- Workspace files: a dangling symlink inside the workspace (one whose target does not exist yet) passed the path guard, so a write through it created its target outside the workspace; a symlinked `.orion` folder sent workspace settings reads and writes outside it too. Both are refused now.
- Removed the unused `shell:open-path` IPC channel, which opened any absolute path behind an incomplete list of blocked file types.
- CI and release builds check the whole dependency tree with `scripts/audit-gate.mjs`. **Shipped packages fail at moderate or above, with no exceptions**: the gate parses the imports of `src/`, `electron/`, `cli/` and `shared/` (tests excluded) and follows them through `package-lock.json` as Node resolves them. This matters because the renderer and the CLI are bundled, so their libraries are devDependencies that `npm audit --omit=dev` never looked at; DOMPurify, which Monaco bundles into the renderer, had an advisory (GHSA-hrxw-jjj6-2g2j) that only this gate caught. DOMPurify is pinned to 3.5.1 through `overrides` until Monaco updates its own pin. Dev tooling fails at high or above, except advisories listed in `scripts/audit-allowlist.json`, until the entry's expiry date. The one entry is tar (21 advisories in November and December 2026): only electron-builder and node-gyp use it, to unpack archives they download from electronjs.org; every 7.x release is affected, electron-builder 26.18 and node-gyp 13.1 require ^7, and tar 8 breaks node-gyp. A new advisory, the app or the CLI starting to use tar, or 2027-03-01 makes the gate fail again.
- **`orion update` no longer installs from npm, and the CLI no longer announces npm versions.** It ran `npm install -g orion-ide@latest` without asking and printed "Update available" for any version npm reported, but `orion-ide` is not Orion's name on npm: whoever published it would have been installed globally and advertised to every user. Orion is installed from source; `orion update` now prints the steps.
- **A chosen provider is never silently replaced.** With Ollama selected but not running, the CLI sent the request (the code, or a whole chat) to Anthropic or OpenAI if a key was set, under the Ollama model's name. It now reports that the chosen provider is unavailable; auto-detection applies only when no provider is chosen.
- `~/.orion/config.json` and profiles (which can hold API keys) are written readable by their owner only (0600, directory 0700), also when they already existed; `orion profile export` leaves API keys out of the file it writes to the current directory.
- **Electron 42 → 45.** Electron 42 left security support when 45.0.0 shipped, so the app carried a Chromium and Node.js that no longer received fixes. Follow-ups to the new APIs: API keys are encrypted with the asynchronous `safeStorage` API (the synchronous one is deprecated in 45 and removed in 46), loaded once before IPC handlers register, written in the order they were changed, and re-encrypted when the OS rotates its key; the main-process clipboard is awaited (it is asynchronous since 44); the unused `clipboard:read-image` channel is gone (44 removed `clipboard.readImage`); Open File and Open Folder start in the workspace or the home folder (since 43 a dialog without a default opens in Downloads). The smoke test now round-trips the clipboard and Copy Path, in the dev build and in the packaged app.
- **Workspace roots come from the main process.** `fs:open-workspace` accepted any directory the renderer named, so script in the renderer could make `~/.ssh` the workspace and read and write there through the ordinary file handlers. Only folders the user chose (Open Folder dialog or menu, command line, a folder dropped on the window, or one chosen in an earlier session) can be opened.
- `orion run --fix` also refuses writes through a symlink inside the project that points outside it.
- `orion agent` no longer spreads tasks over every provider with an API key in the environment, which sent work to (and billed) providers the user had not chosen; it uses the configured provider unless `--provider` or `--round-robin` is given.
- **Monaco no longer comes from a CDN.** `@monaco-editor/react` fetched Monaco 0.55.1 from `cdn.jsdelivr.net` at runtime (a different version than `package.json` pins), so remote script ran in the privileged renderer and the editor failed offline. The bundled `monaco-editor` and its language workers are now used; the smoke test fails if the renderer contacts any non-localhost host.
- **Content-Security-Policy** in production builds: `script-src 'self'` (no remote, inline, or eval'd script), `object-src`/`base-uri`/`form-action 'none'`. Defined in `shared/csp.ts`; the smoke test fails on any violation.
- **Renderer sandbox enabled.** The preload is now a CommonJS bundle (`preload.cjs`), so windows run with `sandbox: true`.
- **API keys are encrypted at rest and no longer live in the renderer.** They were stored in plaintext `localStorage` and resent to the main process on every start. The main process now keeps them encrypted with Electron `safeStorage` (OS keychain) in `<userData>/api-keys.json` (mode 0600, atomic writes), or only in memory when OS encryption is unavailable. The renderer can set or remove keys but only reads back which providers are configured. Existing plaintext keys are migrated once and then deleted.
- App windows can no longer navigate away from the app: `will-navigate`, `will-redirect`, and `window.open` previously handed **any** URL to `shell.openExternal`, bypassing the `shell:open-external` protocol allowlist (so `file:///…/x.exe` or `ms-cxh:` links reached OS handlers). Only `http`/`https`/`mailto`/`tel` now leave the app. The development-mode check also compared with `startsWith` (accepting `http://localhost:5173.attacker.example`); origins are now compared exactly.
- Every IPC handler now refuses messages whose sender frame is not showing the app (bundled `dist/` in production, the dev-server origin in development). The check lives in the typed `handle()`/`listen()` helpers, so it covers all channels.
- `git:pull` / `git:push` passed the renderer-supplied remote straight to git, so `remote: '--upload-pack=<cmd>'` with `branch: '.'` executed `<cmd>` locally (reproduced against a real git in `electron/ipc/git-option-injection.test.ts`). Remotes and refspecs are now validated (no leading `-`, no whitespace, no `ext::`/`fd::` transports) and placed after `--`. `--` alone is not sufficient for `pull`, which re-invokes `fetch` without it.
- `git:config-set` accepted any key, including ones that make git execute programs (`core.fsmonitor`, `core.sshCommand`, `alias.*`, `filter.*`, `credential.helper`, …). Writes are limited to an allowlist of identity/workflow keys.
- `git:checkout`, `git:create-branch`, tag, remote, `git:reset`, `git:stage`, `git:unstage`, `git:blame`, and `git:check-ignored` validate refs and pass pathspecs after `--`.
- Git IPC follow-ups now reject failed raw result envelopes even when the error string is empty, validate revert hashes through the shared commit-hash guard, and make `git clean` with `force: false` a safe no-op instead of invoking `git clean` without a mode flag.
- Git timeline follow-ups now preserve reset/cherry-pick/revert IPC contracts end-to-end, wire cherry-pick/revert sequencer options through the main-process handlers, respect `git clean` ignored/force options, and prevent redundant initial timeline reloads or stale row refs after filtering.
- Git timeline and shared git utility follow-ups now use cwd-first IPC argument order for show/revert/commit-amend/clean/cherry-pick calls, await post-action timeline refreshes, and stabilize timeline loading with request refs so stale fetch closures no longer race filter or mode changes.
- Git timeline follow-ups now pass the active workspace cwd into revert actions, refresh the timeline after successful cherry-picks/reverts, and make shared commit-amend/clean helpers unwrap their raw IPC result objects instead of returning handler envelopes to callers.
- Source control tag and cherry-pick follow-ups now keep annotated tags visible on their target commits, allow the shared git operations bridge to consume both raw IPC results and `{ data }` envelopes, and show a toast when timeline cherry-pick fails instead of leaving an unhandled promise rejection.
- Source control git action IPC now preserves the active workspace cwd for timeline cherry-picks, returns annotated tag metadata from `git:tags`, and surfaces git stderr text for merge/delete/cherry-pick failures so renderer toasts show actionable diagnostics. Added 3 regression tests in `electron/ipc/git-tag-format.test.ts`.
- Source control branch merge/delete, tag listing, and cherry-pick actions are now wired through the preload API they were already calling from the renderer. The new `git:merge` and `git:delete-branch` handlers reuse the active-workspace git cwd guard, and branch/hash inputs reject empty, control-character, and option-like payloads before invoking `git`. Added 7 regression tests in `electron/ipc/git-ref-guard.test.ts`.
- `git:merge-status` and `git:rebase-status` IPC handlers no longer construct filesystem paths from the raw output of `git rev-parse --git-dir`. That output can be an absolute path (e.g. for linked worktrees) that silently escapes the workspace boundary when passed to `path.resolve`. `git:merge-status` now uses `git rev-parse --verify MERGE_HEAD` directly; `git:rebase-status` validates the resolved git-dir path via a new `resolveGitInternalPath` helper before any file reads, falling back to a git-level check when the git dir is outside the workspace. Added 5 regression tests in `electron/ipc/git-cwd-guard.test.ts`.
- `git:*` IPC handlers now validate renderer-supplied working directories against the active workspace before invoking `git`. All git commands still use `execFile()` with argv arrays, but they can no longer be redirected to an arbitrary repository outside the opened project via a forged `cwd`; file and missing-directory cwd values are rejected before spawn. Added 7 regression tests in `electron/ipc/git-cwd-guard.test.ts`.
- Clipboard IPC now rejects oversized payloads before they cross the renderer/main-process boundary. Text writes are capped at 5 MiB, clipboard images are capped at 16 megapixels and 25 MiB after PNG encoding, and malformed clipboard payload shapes are rejected with explicit errors. Added 12 regression tests in `electron/ipc/clipboard-guard.test.ts`.
- Workspace opening now uses a dedicated `fs:open-workspace` IPC channel instead of overloading `fs:read-dir`. Only the new channel can validate and set the active workspace root; ordinary `fs:read-dir` calls are constrained to the current workspace and never mutate the root, removing the previous path-comparison heuristic that inferred caller intent.
- `terminal:create` now validates the renderer-supplied shell options shape before calling `pty.spawn()`. Custom shells remain supported, but `shellPath` must be a non-empty string without NUL/control characters and `shellArgs` must be an array of strings without NUL bytes, preventing malformed IPC payloads from escaping the documented terminal shell-selection contract. Added 13 regression tests in `electron/ipc/terminal-options-guard.test.ts`.
- `omo:start` no longer accepts an unused renderer-supplied project path. The OMO bridge never consumed that value, so the IPC contract now starts the assistant without letting a compromised renderer smuggle arbitrary path strings through an otherwise pathless initialization flow.
- `task:run`, `task:list-scripts`, and workspace settings IPC handlers now validate renderer-supplied cwd/root paths against the active workspace before spawning shells or reading/writing `.orion/settings.json`. `task:run` also rejects non-string or NUL-containing commands while preserving shell metacharacters, since running user-authored command lines through the configured shell is the task runner contract.
- Workspace path guard no longer re-stats the active workspace root on every `file:*` / `fs:*` IPC call. The directory-vs-file check now runs only through `resolveWorkspaceRootPath()` when opening or changing a workspace root, so hot operations such as file reads, watches, and existence checks avoid one extra disk hit per call while preserving the same root validation behavior.
- `fs:*` IPC handlers now reuse the active-workspace path guard introduced for `file:*`, and `fs:read-dir` validates that requested roots are existing absolute directories before building a tree. Reading a subdirectory inside the active workspace no longer narrows the active root, which prevents later operations on sibling folders from being accidentally rejected after breadcrumb or explorer browsing. Added 7 regression tests for workspace-root validation in `electron/ipc/workspace-path-guard.test.ts`.
- `file:*` IPC handlers (`rename`, `copy`, `move`, `stat`, `exists`, directory create/delete, watch, binary read) now require an active workspace root and validate every renderer-supplied path before touching the filesystem. The previous handlers passed arbitrary absolute paths directly into `fs`/`chokidar`, so a compromised renderer could read, write, move, watch, or delete outside the opened project via `..` traversal or sibling-prefix tricks. The new guard rejects relative, empty, non-string, and control-character paths, uses `path.relative()` containment instead of string-prefix checks, and resolves existing targets plus nearest existing parents to block symlink/junction escapes. Added 15 regression tests in `electron/ipc/workspace-path-guard.test.ts`.
- `shell.openPath()` IPC handler now validates the target path against an executable-extension blocklist (`.exe`, `.bat`, `.cmd`, `.ps1`, `.vbs`, `.msi`, `.sh`, `.app`, `.jar`, …). The handler previously forwarded any renderer-supplied string straight to the OS default-app launcher — a direct RCE primitive if a compromised IPC caller or prompt-injected AI tool output reached it. The new validator screens every dot-separated segment, so `invoice.pdf.exe` lookalikes are caught too. `showItemInFolder` gets a lighter check (NUL / control-char / non-string rejection) since revealing in the file manager does not execute the target. Added 14 regression tests in `shared/path-safety.test.ts`.
- `shell.openExternal()` IPC handler now refuses URLs outside an `http:` / `https:` / `mailto:` / `tel:` allowlist. Custom protocol schemes (`slack:`, `vscode:`, `ms-cxh:`, `steam:`, `zoommtg:`, …) resolve to OS-registered handlers that can launch arbitrary local applications — a classic Electron RCE primitive. `file:`, `javascript:`, and `data:` are also blocked, and URLs containing embedded whitespace or control characters are rejected before parsing. Added 11 regression tests in `shared/url-safety.test.ts`.
- `MarkdownPreview` rendering pipeline was hardened end-to-end. The pipeline now escapes raw HTML in the input *before* applying inline transforms (code blocks and Mermaid SVG are stashed behind placeholders and restored after escaping, so trusted output isn't mangled), and `escapeHtml()` now also escapes `"` and `'`. Image, link, autolink, and bare-URL handlers all route through a new `safeMarkdownUrl()` validator that enforces a protocol allowlist (`http:`/`https:`/`mailto:`/`tel:` for links, `http:`/`https:` plus a narrow `data:image/<png|gif|jpe?g|webp>;base64,…` whitelist for images), rejects URLs containing control chars, whitespace, quotes, backticks, brackets, or backslashes, and HTML-escapes the result before interpolation. Closes XSS paths via `[x](javascript:alert(1))`, `![x](data:text/html,…)`, and broken-attribute injection like `[x](https://e.com" onload="alert(1))`.
- Replaced `execSync(`git ${args}`)` with `execFileSync('git', [...args])` in the CLI's git runner. User-controlled CLI options (`--ref`, `--since`, `--author`, `--base`, blame paths) no longer flow through a shell, so values containing `;`, `|`, `&`, backticks, or `$()` can't inject commands. Added 7 regression tests covering the no-shell contract.
- Migrated every remaining `electron/ipc/git.ts` IPC handler from `exec("git " + args)` to `execFile("git", [...args])`. Renderer-supplied branch names, file paths, commit messages, stash indices, and log counts can no longer inject shell commands via the git IPC bridge. The unsafe `runGit()` helper has been deleted; new `runGitOrEmpty()` mirrors the old graceful-degradation semantics for handlers that need them.
- `orion run --fix` now refuses to write to paths that escape the project root. Previously the parsed `---FILE: <path> ---` blocks from AI output were written without validation, so a compromised provider or prompt-injected error stream piped into `orion run` could overwrite arbitrary files (e.g. `../../../etc/passwd`). The confirmation prompt now lists each target path so the user can spot anything unexpected. Added 10 regression tests.
- Fixed an XSS opening in `editorZones.ts` where the AI suggestion badge interpolated the model name into `innerHTML`; the label is now built with `textContent`.
- AI chat markdown link sanitization was hardened: `safeHref()` in `src/utils/aiChatMarkdown.ts` now rejects URLs containing control characters, whitespace, quotes, backticks, brackets, or backslashes in addition to enforcing the `http:`/`https:`/`mailto:`/`tel:` protocol allow-list. Closes injection paths like `[x](javascript:alert(1)" onload="alert(1))` that previously slipped past a protocol-only check.
- API response HTML previews in `ApiClientPanel` are now rendered inside a `sandbox=""` iframe with `referrerPolicy="no-referrer"`. A malicious or compromised API can no longer execute scripts or fetch external resources in the renderer context when its body is previewed.
- Notebook HTML cell outputs (`NotebookPanel`) are now rendered inside a `sandbox=""` iframe with `referrerPolicy="no-referrer"`. Shared `.ipynb` files containing embedded HTML output can no longer execute scripts against the IDE renderer's globals when opened.
- `customCSS` passed to `MarkdownPreview` is now sanitized before injection into both the live preview and the exported HTML. `@import` directives, `</style>` breakout attempts, `expression(...)` (legacy IE), and any `url(...)` that isn't a `data:` URI are stripped — closes CSS-based exfiltration via attribute-selector tricks and external resource fetches.

### Performance
- CodeLens reads only the open files that changed since its last pass and counts implementations from a per-file index, instead of copying every open buffer and running a regex over all of them for each interface after every typing pause; recent-edit labels of closed files are released.
- Find in Files: a new search from a window stops the previous one in the main process. Searches started while typing used to keep walking the whole workspace after their results were discarded. The file watcher also skips `target`, `.next`, `coverage`, `.venv`, `venv` and `__pycache__` (the file tree still lists them), so a rebuild no longer floods it.
- Git status polling (status bar and Source Control) pauses while the window is hidden and polls at once when it is shown or focused again; polls no longer overlap in a slow repository, and they run `git status --no-optional-locks`, so they no longer take `.git/index.lock` and make a `git commit` in the terminal fail. Before, a window left open spawned about 60 git processes a minute, minimized or not.
- File history prunes to 80% of its 5 MB budget, so once it is full every save no longer re-serializes the whole history to prune again. The chat panel no longer rebuilds the code context on every editor keystroke, and message bubbles no longer re-render on every toast.
- **Typing in very large files stays responsive.** The breadcrumb's symbol scan matched parents in O(n²) on every keystroke (1.5 s per key in a 9 MB file); it is linear now, waits for a 300 ms pause, and skips files over 1 MB / 20k lines. JS/TS lint hints are rescanned 300 ms after typing stops, per file, and not at all over 50k lines. The hand-rolled color swatch pass, which re-read and re-decorated every file on each edit, is gone: Monaco's color provider already draws them. Ghost-text completion sends at most 12 KB before and 4 KB after the caret, so a minified one-line file no longer copies megabytes per keystroke.
- **Fewer re-renders while typing.** The explorer (and each tree row), activity bar and Timeline no longer subscribe to the whole open-files list; they read only the modified flags, counts or text they show. Tree rows are memoized, and scrolling the tree re-renders only when the sticky folder chain changes.
- **Faster start-up.** The window opens without waiting for stored API keys to be decrypted (the handlers that use a key wait for them instead); the splash screen leaves once the app has painted (at least 300 ms, 200 ms fade) instead of after a fixed 3 s; the terminal (xterm, 366 KB) loads after the first paint instead of with the app (entry chunks 1.09 MB → 0.70 MB).
- **Workspace search skips binaries and files over 2 MB** (a NUL byte in the first 8 KB marks a binary) instead of reading each one whole, and opening a folder lists sibling directories 16 at a time instead of one by one (~1.5× faster on `node_modules`).
- **The window no longer re-renders on every keystroke and streamed token.** The AI bridge hook in `App` subscribed to the whole editor, chat, agent and output stores, so each change re-rendered the entire window (editor, chat, panels). It now reads the stores when an event arrives.
- **A streaming reply is saved about once a second, not once per token.** Each chunk re-serialized every saved conversation to localStorage. The saved copy is written at most once a second while text streams, at once when the reply ends, and to the conversation it belongs to even after a switch.
- **Saving a file no longer re-lists the whole workspace.** Every content change (including the app's own saves, about once a second with auto-save) made the explorer walk the folder tree again; only files and folders being added or removed do now.
- **CodeLens reference counts read each open file once.** They copied and scanned every open model again for each definition in the file; each model's identifier counts are now computed once and kept until it changes.

### Fixed
- Rename Symbol warns when the new name was already used in a changed file, so that the code may now mean something else. It also works on a member whose declaration is in a file that is not open, and names the missing module instead of an internal error.
- While a title bar menu opened with the mouse is open, keys no longer change the file behind it, and the arrow keys move between menus. In a low window the menu moves up so that its last items can be reached.
- Rename Symbol (F2) reaches the whole project. Changes to files in background tabs were silently undone, and files that were not open kept the old name. Files that were not open now open as modified tabs, and a message says how many files changed and which could not be checked. Code that uses the symbol through an object keeps working (`module.exports = { fn }` becomes `{ fn: newName }`), and names that are not valid are refused.
- The title bar menus (File, Edit, View and the others) are visible and can be clicked. They opened behind the title bar's edge and worked only from the keyboard.
- Typing right after opening Settings no longer goes into the file behind it, and the terminal, Problems and Output shortcuts do nothing while a dialog or the palette is open.
- Ctrl+L, Ctrl+Shift+F, Ctrl+`, New Terminal and the palette's Find and Replace put the cursor where you expect. It stayed in the editor, so the question or search text was typed into the source file and auto-saved.
- In split view, a chat question sends the selection and cursor line of the active tab's file, and the Outline's Rename Symbol and Peek References act on the outlined file, not on the pane used last.
- TypeScript files no longer show red errors for imports, Node or test globals and React APIs that the editor has not loaded.
- `orion docs` writes only the documented file: an example block, introduction or code fence in the AI's reply could end up in the source, above all in files with Windows line ends. If a line of code is missing from the reply, or the reply is only prose, nothing is written.
- `orion refactor --rename` no longer refuses a rename because another file uses the same name for something else; it lists those files. Chat `/write` finds a code block indented in a list, `orion csv --convert json` accepts Excel exports with empty columns, `orion cron --explain` accepts lines with a command and `@every`, and `orion diff` works next to very large untracked folders.
- Source Control no longer shows a repository as clean when git status fails, times out or lists more than 5 MB of changes, and files of the previous folder do not stay listed after switching.
- Diffs over 5 MB were shown as "No changes detected". They now show their first 2,000 lines, or say that they are too large (over 64 MB).
- The Search panel, the chat and the title bar fit their space: search option buttons were cut off at the default width, the chat was about 100 px wide next to its History list, and the title covered the menus in a narrow window. The Alt+C, Alt+W and Alt+R keys named in Search work.
- Spacing is back in the explorer, bottom panel and chat, where a style rule cancelled it.
- Muted and secondary text is readable in all 18 themes (at least 4.5:1 on the usual backgrounds), and Settings controls have names and states for screen readers.
- Explorer with a filter: Collapse All works, New File and New Folder show the name box in closed folders, and folders you closed stay closed when files change.
- Markdown preview: lists show their bullets and numbers, numbered steps keep their numbers around code blocks, quotes without a space after `>` are recognised, and `#` comments in code are not listed as headings.
- An edit in the JSON tree no longer writes old content back, or into another list item, when the file was reloaded meanwhile. Save, Save All and Close include a value still being typed.
- In a narrow window the status bar drops its least needed items instead of cutting off the bell and the panel buttons, and the activity bar reaches down to it. Code block buttons in the chat are readable in light themes.
- `tabSize`, `insertSpaces`, `formatOnSave`, `autoSave` and `searchExcludes` in `.orion/settings.json` are applied. The unused `fileAssociations` key is gone.
- Column Selection Mode works, Shift+Alt+F formats on Linux, and shortcuts are shown with Cmd and Option on macOS.
- A growing log or other large file in the workspace is no longer read into memory on every change, and closing the last tab releases its text.
- Saving one very large file no longer erases the local history of every other file. Versions too big to store are kept until Orion closes and marked "this session only" in the Timeline.
- `orion profile use` and `orion profile import` no longer lose an API key stored in a profile: a key that is replaced is kept in a copy of the profile. `orion config-export --import` no longer marks a profile active when its settings are not the ones in use.
- The Linux .deb installs the AppArmor profile and sandbox settings that Ubuntu 24.04 needs to start the app; the package's own scripts had replaced the ones that do so.
- Local AI skips Ollama embedding models, which cannot chat, and notices models added or removed while the app is running.
- Packages no longer contain leftover files from earlier builds.
- Switching tabs while editing a value in the JSON tree no longer writes it into the other file.
- In split view, commands from the palette, menus, status bar and chat act on the pane used last, and the status bar describes that pane.
- An empty Mermaid `pie` or `sequenceDiagram` block no longer blanks the window, and a preview that fails no longer takes the editor down with it.
- Code blocks in the Markdown preview show the code exactly as written, and Copy leaves out the line numbers. Files with Windows line endings show their code blocks, tables and frontmatter, and fences such as `c++` work.
- Explorer exclude patterns support paths and `**` (`src/generated`, `**/dist`), an invalid pattern no longer breaks the explorer, and filtering opens the folders that contain matches.
- The compare view closes when you switch to another tab or close one of its files.
- The CSV table no longer merges rows when a value contains a quote mark, such as `5"`.
- Git change marks appear in the gutter for the first file opened and after returning from an image or table view.
- A file open in both panes is no longer marked as edited when it is reloaded from disk.
- `orion docs` no longer cuts a file off at a code example, and `orion translate --apply` refuses files that are not UTF-8 instead of corrupting them. Both, and `orion refactor --rename`, keep the file's line endings.
- `orion refactor --rename` changes nothing when the AI's rename is incomplete, instead of reporting success.
- `orion test --generate`, `learn`, `changelog` and chat `/write` save the AI's file without stray or cut-off code fences.
- `orion blame` credits each line to its real author.
- `orion agent` works with only an API key set, and rejects an invalid `--parallel`.
- `orion cron` understands names, steps, seconds and `@daily`, explains invalid expressions, and no longer hangs on `*/0`.
- `orion http` times out when a server stalls, and says why a connection failed.
- `orion pair` ignores `node_modules` and build folders again.
- `orion diff-files` no longer calls different non-UTF-8 files identical, and `orion diff` counts files correctly with any git configuration and points out untracked files.
- `orion csv` says when only part of the data was analysed, and refuses conversions that would lose columns or characters.
- `orion regex --test` checks patterns with `|` correctly; `orion map --deps` shows the real links between files, and `--output` backs up the file it replaces; `orion typecheck`'s quick scan no longer reports `if` statements; `orion search` finds deeply nested files; `orion format` works on Rust folders; `orion translate` accepts a single word ending with a period; shell completions cover every command and option.
- Timeline: switching files while a Restore or Clear question is open no longer applies it to the other file.
- AI completions are now shown in the editor, including multi-line ones, and Tab inserts only a suggestion you can see. They were inserted without ever being displayed.
- Completions at the end of a file no longer insert chat-style prose from Ollama.
- Turning AI autocomplete on or off in the status bar is remembered after a restart.
- If a window crashes, Orion offers to reload or close it instead of leaving a blank window without buttons, and ends its terminals.
- Unsaved changes from a crashed session are no longer overwritten when you start typing before choosing Restore, and Restore no longer skips files that were deleted, cannot be read or have newer edits.
- Local file history no longer fills the storage that chats, settings and crash recovery need.
- Ctrl+Shift+S no longer overwrites the original file when Caps Lock is on, and Ctrl+S and Ctrl+G work with Caps Lock on.
- Stage All refuses, naming the files, while conflicted files still contain conflict markers.
- Merging a branch that shares its name with a tag merges the branch, not the tag.
- Cherry-picking a commit the branch already has no longer leaves your next commit under someone else's name; a stopped cherry-pick or revert shows Continue and Abort.
- Stash Apply, Pop and Drop refuse to act on a different stash when the stash list has changed.
- Editor change markers and diffs work when git is set up with an external diff tool or forced colours.
- Discarding an untracked folder that contains ignored files no longer reports a separate git repository, discarding inside a submodule explains why it cannot, and remotes with spaces in their path are listed.
- macOS: the default terminal is a login shell with a UTF-8 locale, so Homebrew and nvm tools are found and non-ASCII text displays correctly.
- Terminals keep running when you click a link that opens in the browser.
- `orion run --fix` sends the files named in the error to the AI, and no longer overwrites a file the AI was not shown or writes code fences into it.
- `orion test` runs your project's own `npm test` script, so it no longer passes when `npm test` fails.
- `orion config` keeps a private backup of a malformed config file before replacing it.
- `--dry-run` works for the CLI commands that delete or write files, settings or saved data; commands that cannot preview their changes refuse it.
- CLI edits by AI keep the file's line endings (CRLF or LF).
- `orion profile use` saves your current settings as the `default` profile first and no longer carries API keys over between profiles.
- With `--json`, stdout contains only JSON for `run`, `test`, `shell`, `ask`, aliases and prompts, and `orion ask` supports the flag.
- Failed `todo --fix`, `optimize`, `snippet`, `alias`, `hooks` and `plugin` commands exit with code 1.
- `orion deps --unused` recognises multi-line, dynamic and re-exported imports in all source files.
- `orion pr` works in clones without a local main branch, reports git errors, and includes the review in `--json` output.
- `orion watch` supports `{ts,tsx}` patterns, aliases can contain quoted arguments, plugin commands get only their own arguments, and `orion commit` removes code fences from generated messages.
- Saving first stores the new text in a temporary file beside the original, so a crash or a full disk no longer loses the text. The file itself stays the same file: its access permissions, macOS tags and Docker single-file mounts are kept. If a save fails halfway, the old text is put back, or the message names the file that holds the new text.
- Saving, auto-save and Apply no longer overwrite a file that changed on disk without asking, including files outside the open folder.
- Tabs from a folder opened through a symlink can still be saved after switching to another folder.
- If an item cannot be moved to the trash, Orion asks before deleting it permanently.
- A slow regular expression in Search no longer freezes the app; the search stops with a message.
- Opening a second folder while a large one is still loading no longer switches back to the first.
- Files whose names begin or end with a space are opened, saved and deleted correctly.
- The chat sends the active file's content, the editor selection and the cursor line; it showed the file as "Attached" but sent only its imports and signatures. A long file is sent around the cursor and marked as a part.
- A chat reply that was cut off or stopped inside a code block can no longer be applied to a file, and its notice is shown outside the code. A reply that breaks off (lost connection, content filter) says it is incomplete.
- Applying code from the chat keeps the file's line endings and final newline.
- "Insert code" on a chat message inserts the code whatever the block's language label, never the text between two blocks; code blocks containing shorter fences are shown whole.
- Files attached to a chat question are sent up to 60,000 characters (it was 3,000, silently), and are sent again by Regenerate and Edit.
- Enter while composing a Korean, Japanese or Chinese character no longer sends the chat message or submits the search, replace or file name box early.
- Reloading or closing the window stops AI replies still in progress, so they no longer use up tokens unseen.
- Replace in Files no longer replaces the previous search's matches when the query, options or file filters changed first; changing an option searches again.
- Search results and the replace preview show the right text for regular expressions with groups.
- Renaming a self-closing tag such as `<div />` no longer renames its parent's closing tag.
- The Outline and breadcrumbs no longer list function calls as methods.
- Emmet no longer offers HTML for expressions such as `i*2`, `a+b` or `user.name` in JavaScript and TypeScript code; it supports climbing several levels (`^^`) and numbering in classes and ids (`li.item$*3`).
- "Emmet: Wrap with Abbreviation" works, from the editor's context menu or Shift+Alt+W, and keeps the selected text exactly as it was.
- Closing the file shown in the split pane closes the split instead of leaving the editor at half width.
- Side, chat and bottom panels follow the pointer when dragged slowly instead of sticking at snap points.
- Completion Delay and Scrollback can be typed normally in Settings, Reset Zoom returns to the font size chosen there, and the theme preview shows its sample code correctly.
- Imported VS Code snippets are available in every language of their scope, not only the first.
- `orion undo` respects `--dry-run`, and in a copied or moved project restores files there instead of in the original.
- `/write` in `orion chat` keeps a separate backup for every write, restorable with `orion undo`, and respects `--dry-run`.
- `orion chat` answers pasted or piped lines one at a time, and finishes answering piped input before exiting.
- CLI commands wait up to 30 seconds for slow piped input, and `orion review` no longer reviews the whole directory when that input is late or empty.
- `orion learn` backs up the existing `patterns.md` and no longer replaces it with a cut-off or empty reply.
- `orion security` lists critical findings first instead of last.
- `orion scaffold` templates include every file they need to start, and the printed commands, README and Dockerfile match the template.
- Renaming a folder no longer shows a false "changed on disk" banner on the modified tabs inside it, and their auto-save keeps working.
- Renaming a file to the name of a file that is still open in a tab is refused with a message, instead of leaving two tabs on one path where saving the old one overwrote the renamed file.
- Renaming a file with unsaved edits no longer recreates the old file when an auto-save lands during the rename.
- Clicking a file that is already open (without unsaved edits) now shows its current contents if it changed on disk, instead of sometimes keeping the old text.
- Save As keeps the file's encoding (UTF-16, UTF-8 with BOM) instead of writing the new file as plain UTF-8.
- Markdown preview: images with relative paths (`./docs/logo.png`) now load from the Markdown file's folder, and an image that fails to load shows a placeholder.
- Markdown preview: `mailto:` and `tel:` links now open in the mail client or dialer instead of doing nothing.
- CSV viewer and JSON tree no longer freeze on large files: the CSV viewer shows 1,000 rows at a time with "Show more", the JSON tree shows 100 children at a time, and the JSON filter no longer re-serialises every subtree per keystroke.
- CSV viewer: rows with more fields than the header now show the extra columns, and files with classic Mac (`\r`) line endings split into rows.
- Push, pull and fetch no longer hang on a credential or ssh host-key prompt shown in the terminal Orion was started from (or nowhere): git runs with terminal prompts off and ssh in batch mode (unless you configured your own ssh command), so they fail at once with git's message. They also get the same 10-minute limit as commits, so a slow pre-push hook is no longer killed at 2 minutes.
- Discarding an untracked folder that is a separate git repository said it was discarded while nothing was deleted; it now says Orion does not delete repositories.
- Switching branch from the status bar now warns before leaving commits on a detached HEAD behind, as the Source Control panel does.
- A second click (or Ctrl+Enter) on Commit while a commit's hooks were running started another commit that failed on `index.lock`; one commit runs at a time, and text typed meanwhile is kept.
- Stage Selected said nothing when some files failed to stage; it now shows an error and keeps those files selected.
- The editor's git gutter now refreshes after a commit, a save, or returning to the window, and no longer jumps to the disk's line numbers while the buffer has unsaved edits.
- The rebase banner in Source Control follows rebases started or finished elsewhere (a terminal, a pull).
- AI ghost text is dismissed when you click or arrow the caret away from it, is cleared on a file switch, and no longer leaves the loading indicator on when a reply arrives too late; Ctrl+Right only accepts a word while the caret is at the suggestion in the same file.
- Ctrl+Right word-by-word accept of a ghost-text suggestion now works repeatedly instead of only for the first word.
- Tab no longer gets taken over by ghost text when none is shown: it accepts the suggest-widget item, jumps to the next snippet tab stop or indents as usual.
- An inline AI edit (Ctrl+I) inserted at an empty caret now lands where that code is when you accept it, even if lines were added or removed above it meanwhile.
- The inline AI edit preview no longer marks every line as changed in files with Windows (CRLF) line endings.
- OLLAMA_HOST without a port (e.g. `0.0.0.0`) now uses Ollama's port 11434 instead of port 80, and an `https://` OLLAMA_HOST no longer makes the AI bridge fail to start.
- When chat history no longer fits in local storage, the oldest non-favorite conversations are left out of storage so new chats are still saved, and a warning says so instead of later chats silently disappearing after a restart.
- `orion format --dry-run` no longer formats: with a native formatter it runs the formatter's check instead of `--write`/`--fix`, and AI formatting of a directory shows the diffs without writing. AI formatting of a directory now lists the files and asks before sending and rewriting them (unless `--yes`).
- `orion format` runs Prettier, ESLint, Black, rustfmt and gofmt without a shell, so a file named `$postId.tsx` is no longer expanded and `$(cmd)` in a file name no longer runs. A project-local Prettier or ESLint is run directly; npx is used only for one already installed.
- `orion format` reported a formatter that failed (bad config, syntax error) as "Formatted" and exited 0. It now prints the tool's output and exits 1; `--check` tells files that need formatting apart from a tool that could not run.
- `orion migrate` no longer silently replaces an existing different output file (`index.js` → an existing `index.ts`): it asks, or needs `--force` under `--yes`, and keeps a backup of the replaced file.
- `orion generate --yes` no longer overwrites an existing file; only `--force` does, and the old file is backed up first. A cut-off or empty AI reply is no longer written.
- `orion fix --auto` exited 0 and, under `--yes`, committed the change when the tests still failed after the last attempt; it now exits 1 and does not commit.
- `orion refactor --rename` silently renamed in at most 100 of the files using the name (out of the first 200 scanned); it now refuses with a message when the rename would be incomplete. `--unused` warns when it analyzes only part of a directory.
- With Ollama, an error reported mid-stream was ignored and a stream cut off before its end marker counted as complete, so a partial reply could be saved as a whole file. Both are now errors for commands that rewrite files.
- Commands that rewrite a file (`edit`, `fix`, `format`, `migrate`, `refactor`) refuse binary and non-UTF-8 files, which they used to save with every undecodable byte replaced; a UTF-8 BOM is kept.
- Files rewritten from an AI reply keep their final newline and the indentation of their first line, which trimming the reply removed.
- Commit messages are passed to `git commit` on stdin instead of through a predictably named file in the shared temp directory.
- `orion run --fix` refuses to write inside `.git`.
- `orion undo` with nothing to undo, `orion boilerplate` with an unknown template, and `orion config-export --import` with an invalid file now exit 1.
- Opening another folder no longer strands unsaved tabs from the previous one: files the editor had open from a workspace earlier in the session can still be saved (and auto-saved) after the switch, where every save used to be refused and quitting could only discard the edits. Other files of the old folder stay off limits.
- Closing a terminal whose split was focused left the terminal area blank, with split, clear and kill acting on a terminal that no longer existed; focus now moves to the closed split's parent or the first remaining terminal.
- Terminals with heavy output (`yes`, a large `cat`) no longer freeze the window: output is sent in batches, and a shell that runs far ahead of the view is paused until xterm catches up, instead of flooding the IPC queue until xterm discarded output. A killed shell's late output no longer appears in the terminal that reuses its id.
- The Output panel's unread badges kept showing 0 once a channel held 1000 lines; they now count new lines.
- With word wrap on (the default), long Output lines no longer overlap the lines below them.
- With a dialog open, menu shortcuts no longer act on the window behind it (Ctrl+W in Settings closed the editor tab underneath).
- Exporting snippets in VS Code format kept only one of several snippets with the same name.
- Profiles that cannot be read are backed up to `orion-profiles.bak` before the default profile replaces them, and a remembered active profile that no longer exists is ignored.
- Code actions: Wrap in try/catch, Wrap in Promise, Extract function and Surround with if deleted code outside the selection (a gutter selection ending at column 1 of the next line, or part of a line); Organize/Sort imports dropped comments and broke multi-line imports; Prefix with underscore edited the keyword (`l_et e`); Remove unused variable and Remove console.log left the rest of a multi-line statement; Extract interface put the annotation inside the name; Inline variable changed precedence (`b + c` into `a * 2`) and replaced the name in strings and other scopes. Each now edits only what it shows, or is not offered.
- CSS, SCSS, LESS and JSON showed every color swatch twice, and TypeScript files offered `useState` and `useEffect` three times in completions.
- Accessibility: the file tree is a tree (levels, expanded and selected state) that works from the keyboard: Enter/Space open a file or toggle a folder, arrows move and expand/collapse, Shift+F10 opens a keyboard-operable context menu. The title-bar menus have menu semantics, open from a focused menu button with Enter, Space or ArrowDown, move real focus between items and reach submenus with ArrowRight. Editor tabs are tabs (selected state, arrows, Enter/Space, Delete to close with the usual pinned and unsaved checks), and close buttons are named.
- Crash recovery: closing a tab with Don't Save within a second of typing left a copy that came back as "unsaved changes" at the next launch, because the delayed recovery write ran after the close. It now skips files that are no longer open with edits.
- Outline: Rename Symbol and Peek References put the cursor on the first substring match, so `t` in `const t = useT()` landed inside `const`. The symbol is now found as a whole identifier.
- Accessibility: status bar items (branch, go to line, indentation, line endings, language, format, notifications, terminal and chat toggles) are buttons reachable by keyboard with names and popup state; toasts are announced (errors as alerts); Settings and About are announced as modal dialogs; terminal and panel tabs have tab semantics and Enter/Space; Welcome tab recent files open by keyboard; activity bar buttons report the active view and badge counts.
- Open Recent: a file opened from outside the workspace was refused ("outside workspace root") when reopened after a restart, because the main process forgot the grant. Grants for files the user opened (up to 50, pinned to their real path) are now remembered like workspace roots, and a deleted or moved file is dropped from the list when opening it fails.
- Chat: New Chat while a reply streamed lost the reply's unsaved text; a forked conversation and a deleted message were not saved; deleting the last conversation stopped saving anything typed next; stopping a reply and asking again within a second dropped the question from the history; and StrictMode created two empty conversations on first launch.
- Terminal: closing a tab while its split pane was active left the panel blank, and closing an active split went to the first tab instead of its parent.
- Problems and terminal links now put the cursor at the reported column, not column 1.
- A corrupt recent-files entry in local storage no longer blanks the window at startup, and pruning the local file history no longer re-serializes the whole history for every snapshot it drops.
- Source Control: staging, unstaging, discarding and diffing a file whose name holds `[`, `*` or `?` (such as Next.js's `[id].tsx`) acted on every file the name matched as a pattern: discarding `[id].tsx` reverted `i.tsx`. Paths are now passed literally.
- Source Control: a workspace folder inside a larger repository (a monorepo package) listed paths relative to the repository root, so stage, unstage, discard and the inline diff silently did nothing. Paths are now relative to the workspace folder.
- Source Control: conflicted files were listed under Staged Changes, where Unstage dropped the conflict and left its markers in the file. They now appear only in the conflict list, which also shows conflicts from a stash pop, rebase or cherry-pick, and opens names with non-ASCII characters correctly.
- Source Control: unstaging a staged rename now unstages both the old and the new path; commit details show the real line counts and full paths instead of `--stat`'s 80-column scaled bar; opening a folder that is not a repository no longer keeps the previous folder's branch and changes, and a slow status answer for the previous folder no longer replaces the new folder's.
- Search: pressing Enter now cancels the search the typing pause had scheduled, which ran again half a second later and reset the F4 position, and F4 pressed as soon as results appear goes to the first match instead of doing nothing.
- **Keys stay with the control that has focus.** While an AI inline-edit preview was showing, Tab or Ctrl+Enter in the chat (or Escape in the palette) accepted or discarded the edit; the inline edit and the diff view now only take keys typed in the editor or in their own widget.
- Escape closes one dialog, not two (the Snippet Manager's form, a profile rename in Settings, or the palette over Settings took the dialog underneath with them), and the app's shortcuts stay quiet behind an open dialog (Ctrl+W in Settings closed the editor tab behind it).
- Focus returns to the editor after closing a dialog opened from the command palette, and after the unsaved-changes dialog.
- Windows paths: breadcrumb folder dropdowns work for drive and `\\server\share` paths, and "Go up" stops at the drive root; images whose path holds `#`, `?` or `%` preview; moving or deleting `src` no longer touches the expanded state of `src-old`; a drive root opened as the workspace is named in the title bar and Explorer.
- Breadcrumbs show the full symbol chain (Class › method): a symbol's range used to end at the next symbol, so nothing was ever nested.
- **Delete confirmation: Enter on a focused Cancel no longer deletes.** The dialog took Enter anywhere as confirm, so Tab to Cancel then Enter sent the file to the trash; focus now starts on Delete and stays inside the dialog.
- The status bar's indentation picker applies to the current file only and sticks (it reset to the configured size and re-detected every open file); EOL, indentation and language follow tab switches.
- Error toasts stay until dismissed, as documented (a `0` duration was read as "use 5 seconds"); the countdown bar matches how long a toast actually stays.
- Pinned tabs show unsaved edits, and Ctrl+W on one says to unpin it instead of doing nothing. "Copy Relative Path" on a tab is relative to the workspace root.
- VS Code snippet files import (they are JSONC with a comment header); snippets from `python.json` etc. are filed under that language, and every prefix of a prefix array is kept.
- Output "Open in Editor" refreshes an already-open tab; virtual and untitled paths stay out of Recent files.
- The Explorer lists folders named `dist` and symlinked folders (as folders, without looping on a link back up the tree). CSV sorting puts empty cells last.
- **CLI `--dry-run` no longer writes files** in `env template`, `map --output`, `csv --convert`, `hooks install`, `learn` / `learn --auto`, `translate --apply` and `docs`; `env template`, `translate --apply`, `docs` and `changelog --output` back up a file before replacing it, and `changelog --output` now prepends the new section to an existing changelog instead of erasing it.
- **CLI `--yes` no longer hangs in CI:** `metrics --reset`, `session delete`, `profile delete` and `docs` skip their confirmation; `edit` takes `-i, --instruction <text>` and, under `--yes` without a terminal or instruction, exits 1 with a message.
- The CLI's auto-commit after `edit` / `fix` commits only the edited file, leaving anything else you had staged; backups live under the git project root, so `orion undo` works from subdirectories, and listing them no longer creates `.orion/backups`.
- CLI errors exit 1 instead of 0 (`context add/remove` of a missing file, unknown `context` action, `config-export --import` of a missing file, `snippet use/delete`, `alias remove`, `cron --next`, `regex --test` with a bad pattern, `examples <unknown>`, `blame` of an untracked file); `diff` and `pr` in a repository without commits explain that instead of printing a raw git error; `hooks install` uses the hooks directory git uses (worktrees, `core.hooksPath`).
- **Chat replies cut off at the output limit say so.** They ended mid-sentence (or showed "No response generated." when a reasoning model spent the whole limit thinking).
- The chat and its Ollama probe honour `OLLAMA_HOST`, as inline completion already did; the privacy gate treats `0.0.0.0` as this machine.
- A cancelled Ollama model probe no longer makes inline completion report "Ollama is not running" for 30 seconds.
- A request the provider refused (bad key, rate limit) is no longer sent again without streaming, and the "is Ollama running?" hint only appears for Ollama.
- **Quitting in zen mode no longer opens the next session with every panel hidden.**
- **Markdown preview:** Korean and other non-Latin headings get distinct ids, so the outline and `#anchor` links reach the right heading; relative links open the linked file; Print works.
- Closing Settings while hovering a theme card no longer leaves that theme applied but unsaved.
- Running tasks are stopped when the app quits, like terminals.
- **`orion --json <command>` prints only JSON on stdout.** Most commands printed their header and tables before the JSON line (`orion --json todo | jq` failed); under `--json` that output now goes to stderr.
- **CLI aliases can name other aliases, and a cycle stops.** `alias set loop loop` made `orion loop` print "Alias: loop => loop" forever, and a chain (`r2 → r → todo`) failed with "too many arguments", because each step looked the alias up in the original arguments.
- The command palette no longer builds its file list (the whole tree, plus each open buffer's size and preview) on every keystroke while it is closed.
- **Reloading the window no longer leaves its shells running.** Shells were killed only when the window closed; Reload Window (or the error screen's reload) kept every terminal running unseen, holding ports, while the new page started its own. A page's shells now end when it reloads or navigates.
- **Dropping a folder onto one of its own subfolders is refused** instead of copying each new copy again until the path or the disk ran out. Links inside a copied folder are copied as links (a link to a folder used to fail with EISDIR halfway through).
- **The editor gutter marks staged changes on the right lines.** Staged hunks were placed at their line numbers in the index, off by every unstaged line added above them; the gutter now diffs the file against the last commit (or, before the first commit, marks it all as new).
- **Unstage All works in a repository with no commits yet** (it ran `git reset HEAD`, which fails there).
- Source Control logs its status line only when it changes, not every 5 seconds (which pushed real errors out of the Git output channel within 90 minutes), and polls 5 seconds after the previous poll finished, so slow `git status` calls no longer pile up.
- Ctrl+Shift+V pastes once in the terminal (the browser pasted a second time), and a clipboard that cannot be read no longer causes an unhandled rejection.
- App shortcuts (Ctrl+P, Ctrl+B, Ctrl+Shift+P, Ctrl+Shift+F, …) work with Caps Lock on.
- Renaming a file shown in the split editor keeps it in the split pane instead of closing the pane.
- Clear Terminal (palette and tab menu) clears the terminal tab being shown, not the panel's first tab.
- Edits typed while a file changed on disk was being re-read are kept, and the tab is flagged, instead of being replaced by the disk version.
- The chat's chosen model is kept across restarts (it fell back to Ollama silently).
- The chat's streaming speed and time estimates update while a reply streams; the timer restarted on every chunk and never fired.
- **Restore after a crash works on a normal launch.** The recovery toast's Restore read each file before any folder was open, which the main process refuses, so every file failed with "No workspace root is open" and the same toast came back at the next launch. Recovery copies now remember their folder, and Restore reopens it first when no folder is open (a folder the user opened since is left alone).
- **AI completions are no longer inserted where the caret used to be.** A late answer passed the staleness check (it looked at the newest request's controller, not its own) and was kept for the old position; Tab then inserted it there and moved the caret. An answer is now dropped if the caret moved or the text changed since it was asked for, moving or typing cancels the request, and Tab accepts only a suggestion made for the caret's position (otherwise it indents).
- **Search shows the results of the query in the box.** A slower earlier search that answered last replaced the newer results; answers to older searches are now dropped. Searches run by the typing pause no longer fill the search history, and a pending one no longer runs after the panel closes.
- **Failed auto-saves are reported.** They were swallowed, so a file the app can no longer write (for example one left open from a previous folder) silently never saved. Each file's failure is shown once until it saves again; saving all on focus change no longer marks a tab saved when it was edited during the write.
- **Chat "Apply" leaves the tab saved**, asks before writing over a file that changed on disk (as Save does), and keeps an untitled buffer for Save As instead of writing to a relative path.
- Typing no longer serializes the whole buffer to localStorage on every keystroke: the recovery copy is written when typing starts and when it pauses, and the 5-second backup skips buffers whose copy is current. Chat code blocks no longer re-render on every keystroke in the editor.
- **inquirer 14 removed the `list` prompt type**, so `orion config`, `profile`, `scaffold`, `commit`, `undo` and six other commands would have failed at their first question; they use `select`. A new test parses every `inquirer.prompt(...)` call and checks each prompt type against the ones the installed inquirer registers (Dependabot's CI for the upgrade was green because no test answered a prompt).
- **Seven CLI test files tested copies of the code instead of the code.** `ai-client`, `ai-client-extended`, `config`, `utils`, `ui`, `ui-extended` and `stdin` re-implemented the functions they claimed to test, so they kept passing whatever the CLI did; the copies even pinned the bugs fixed in #25 (an unknown name became an Ollama model, the config defaulted to `llama3.2`). They now import the real modules. `readStdin` takes the stream as a parameter for this, and stops reading (and drops its listeners) when a pipe stays silent past the timeout instead of consuming stdin in the background.
- The `claude-fable` shortcut points to Claude Fable 5.2 (`claude-fable-5-2`, the current Fable), with its prices in the cost tables; Fable 5.1 stays selectable by its full ID.
- **CLI usage records were never written.** `orion history` stayed empty, `orion metrics` showed 0 commands and tokens, and every cost record said `unknown`: the recording functions had no callers. Each command is now counted, named in cost records, and added to the history with its exit code; tokens and chat sessions are counted too.
- **Choosing Anthropic or OpenAI in `orion config` / `orion init` broke every AI command**: the config kept the default model `llama3.2`, so every request asked Claude or GPT for `llama3.2`. The config no longer stores a provider or model nobody chose, switching provider clears the old provider's model, a model only applies to the provider it belongs to, and setting an API key with no provider chosen selects that provider.
- **A mistyped chat command (`/hlep`) switched the model and saved it to config.json**, breaking every later command. Bare `/<name>` commands accept exact shortcuts only, and `/model` accepts a shortcut, a full model ID (`claude-…`, `gpt-…`, `o3`, `name:tag`), or an installed Ollama model, and reports anything else.
- `orion shell`: the y/n answer to "Run this?" was also read by the main prompt and sent to the AI as a new request, which asked to run yet another command (defaulting to Yes). The question is now asked on the session's own prompt. Commands run with `shell: true`, so cmd.exe gets the quoting it expects on Windows, and the AI is told the shell actually used.
- `--yes` made `orion boilerplate` overwrite existing files (`package.json`, `README.md`) and `orion scaffold` write into an existing project; only `--force` overwrites, and scaffold only writes into a new or empty directory.
- Chat compaction on Anthropic dropped the summary of earlier messages (only the first system message was sent) and could start the conversation with an assistant turn. All system messages are sent, and the kept messages start at a user turn.
- After `/save` in chat, later messages were never saved on `/exit` or Ctrl+C.
- `orion pr` described the base branch's newer commits as changes this branch reverted (`base..HEAD`); it diffs from the merge base (`base...HEAD`).
- `review`, `security`, `typecheck`, `optimize` and other commands exited 0 after an error (no provider, file not found), so a CI gate passed when the check never ran.
- `orion clean --history` cleaned `~/.orion/sessions` instead of the chat transcripts in `~/.orion/history`; both are now listed, and `--history` removes the transcripts.
- OpenAI reasoning models (`o1`, `o3`, `o4-mini`, GPT-5) are sent `max_completion_tokens` and no temperature, which they require.
- `--system-prompt` applied only to `orion ask`; it now replaces the system prompt of every AI command. `orion info --json` printed the dashboard (the global `--json` swallowed the option). Aliases dropped global flags given before them (`orion --quiet r a.txt`).
- A spinner on a terminal that reports 0 columns tried to clear an infinite number of lines, so the process spun and grew by gigabytes.
- Fixes found by the new lint: F4 / Shift+F4 in Search opened each result twice (the file was opened inside a state updater, which React runs twice in StrictMode); `orion blame` drew every author's bar violet and `orion optimize` left the impact column uncolored (both computed the color and dropped it); a new snippet's category was saved on whichever user snippet happened to be last (`createSnippet` now returns the new id); moving the side pane's file back to the main pane now closes the split; the JSON viewer set state while rendering; Timeline called store hooks inside a dependency list.
- **CLI: `orion context add` and `orion learn` never reached the AI.** `.orion/context-files.json` and `.orion/patterns.md` were written but nothing read them. The project context sent with AI prompts now includes both, reading only regular files inside the project (`..` paths and symlinks leading out are skipped), skipping missing ones, and capping each file at 32 KB and the total at 128 KB. `context add` refuses files outside the project, `orion context show`/`estimate` no longer count these twice, and `orion learn --auto` no longer claims to watch AI interactions (nothing does yet).
- **CLI: `orion csv --convert` corrupted data and overwrote files.** Quoted fields spanning lines became extra rows, `.tsv` was split on commas, JSON-to-CSV kept only the first object's keys, and the output silently replaced an existing `<name>.json`/`.csv`. Parsing now follows RFC 4180 (quotes across lines, `""` escapes), `.tsv` uses tabs, headers are the union of keys in first-seen order, and an existing output file is left alone with a message on how to move it.
- **CLI: snippets with non-Latin names overwrote each other.** Ids kept only `a-z0-9`, so every Korean, Japanese, Chinese, etc. name mapped to the same empty id. Ids now keep letters and digits of any script (falling back to a short hash), and saving refuses to replace a different snippet that maps to the same id.
- **CLI: `orion generate test <file>` never read the file.** The source is now included in the prompt, and a missing file fails with exit code 1.
- **CLI: `orion ask --max-turns N` ran only one turn.** Piped stdin was swallowed as context for the first turn, so no follow-up lines were left, and each follow-up sent the newest message twice. In multi-turn mode stdin now supplies one turn per line and each request carries the conversation history with the newest message once.
- **CLI: `orion undo` could only ever go back one change and destroyed the current file.** It saves the current content as a backup before restoring, each run steps to the next older backup, and `orion undo --list` offers to restore any listed backup (including the content an undo replaced).
- **CLI: scaffolded plugins failed to install in `"type": "module"` projects, with exit code 0.** `orion plugin create` now writes `index.cjs`, install accepts `.cjs`, `.mjs` and `.js` plugins and keeps their extension, and a plugin that cannot be loaded, validated or run sets exit code 1.
- **CLI: `orion commit --dry-run` committed after "Edit the message".** Dry run is honored on every path that commits.
- **CLI: `orion fetch` could hang and buffered whole responses.** The 15 s timeout was cleared once headers arrived and the full body was read before the 50 KB cut. The timeout now covers the body, and the body is streamed and the download cancelled once 50 KB is read.
- **Closing discarded unsaved edits without asking.** Ctrl+W, Close Others / Right / All, the close-all button, middle-click and the Open Editors X closed modified tabs silently, and closing, quitting or reloading the window never asked. Every close now asks Save / Don't Save / Cancel; following a link does not.
- Edits the user discarded (Don't Save, Reload) were kept as "recovery", restored as unsaved changes at the next launch and then auto-saved over the file.
- **About 120 menu, title bar and command palette entries did nothing** (their events had no listener), and the renderer subscribed to 3 of the native menu's 35 events, so on macOS Cmd+S, Cmd+P and the other menu shortcuts had no effect. One command registry now backs the palette, the title bar, the native menu and the shortcuts; a test fails when an event or menu item has no handler.
- Inline AI edit (now Ctrl+I) never opened: Ctrl+K starts Monaco's and the app's chords. Fold All / Unfold All were bound to Ctrl+K, Ctrl+0 and Ctrl+J on their own instead of as chords.
- Settings that were saved but never applied; `.orion/settings.json` that could not be read was overwritten, one with a UTF-8 BOM could not be read, and a value of the wrong type crashed the explorer and the settings dialog.
- The status bar branch picker checked out remote branches into a detached HEAD; renaming a compacted explorer folder moved it into a new nested path; dropping an OS folder on the explorer failed.
- **File operations destroyed data.** New File with an existing name emptied that file, and a rename, move or copy onto an existing name replaced it. They now fail and leave both untouched (a case-only rename still works).
- **Non-UTF-8 and binary files were corrupted on save.** Files were always decoded as UTF-8, so Latin-1, UTF-16 or binary content became U+FFFD and the next save (auto-save included) wrote that over the original bytes. Files open only if they can be saved back byte for byte (UTF-8 with or without BOM, UTF-16 with BOM) and are saved in the encoding they were opened in; other files are refused with a reason, and images open as a preview that cannot be overwritten.
- The watcher missed a file that changed and then returned to the saved content, and flagged a false conflict for a file created just before it was opened.
- **Closing or hiding terminals killed running shells**: switching bottom-panel or terminal tabs, opening a second terminal, or hiding the panel unmounted the terminal and killed its pty. The pty also always started at 80x24, never reported an exit and was not killed on quit.
- **The chat could freeze the IDE on every launch**: a reply with a line such as `####`, `#include` or a bare `##` made the markdown renderer loop forever, and the reply was already saved.
- Attached file context and the chat's system prompt never reached the model; the process-wide AI history was never reset by New chat, Clear or Regenerate; stream chunks could land in another conversation; "Ollama" always called `llama3.2`.
- Replace in Files discarded unsaved editor edits, replaced dismissed matches, and Undo could overwrite later changes; clicking a result did not jump to the match.
- Source Control: Discard and Drop Stash ran on one click (untracked folders were deleted); conflicted files opened as empty buffers that a save truncated; Stage Hunk staged the whole file; staged and untracked diffs showed "No changes"; checking out a remote branch detached HEAD; git mutations were killed after 10 seconds.
- Editor: untitled buffers could not be saved; split-pane edits were never saved and Ctrl+S saved the other pane; Compare on the "changed on disk" bar showed an empty diff and dropped the overwrite guard; `.tsx`/`.jsx` opened as plain text; Ctrl+K and the AI context actions never returned a result; Output panel file links opened an empty buffer bound to the real file.
- The JSON tree view rewrote the whole file on click and blur and changed value types.
- Drag and drop from the OS did nothing (Electron 42 removed `File.path`).
- Files from the command line or "Open with" were dropped unless their extension was on a fixed list; a second launch resolved relative paths against the wrong directory.
- CLI: whole-file commands (edit, fix, refactor, migrate, format, docs, translate) wrote replies cut off at `max_tokens` over the file; `run --fix` wrote without a backup, accepted truncated blocks and ignored `--dry-run`; `hooks install` installed a hook that always failed; `watch` never fired with chokidar 4; `test` and `run` exited 0 when the wrapped command failed; `test` could not run Gradle on Windows.
- The `.deb` package depended on packages current Debian and Ubuntu no longer ship (`gconf2`, `gconf-service`, `libappindicator1`).
- **Saves could silently discard a version changed on disk.** With unsaved edits, an external change showed the conflict banner and auto-save then overwrote it anyway; Ctrl+S, Save All, and Save-and-close overwrote it without asking. Auto-save now skips files that changed or were deleted on disk, and explicit saves ask first.
- External changes made within 1.5 s after a save (formatters on save, a git checkout) were ignored because the watcher suppressed events by time; it now ignores only events whose file content matches what the app wrote.
- The workspace watcher's ignore pattern matched substrings of the absolute path, so files like `src/distance.ts`, `.github/`, `.gitignore`, or any workspace under a path containing `dist` were not watched. It now matches whole path segments below the workspace root.
- **CLI aliases and plugin commands never ran.** A root-level default action made commander reject every non-built-in word with "too many arguments", so `orion <alias>` failed right after `orion alias set` reported success. Unknown commands now reach the alias/plugin handler, which also suggests close matches for typos.
- **Undo could write one file's content into another.** All editor tabs shared a single Monaco model; after switching tabs, Ctrl+Z restored the previous file's text into the current one, and saving wrote it there. Each file now has its own model (closed files' models are disposed), which also stops the TypeScript worker's uncaught "Could not find source file: 'inmemory://model/1'" errors.
- **The desktop app never opened a usable window.** The ES-module main bundle used `__dirname` (and `require`), so `createWindow()` threw `ReferenceError: __dirname is not defined`; and the renderer imported `node:path`, which `vite-plugin-electron-renderer` rewrote into a `require()` that crashed it at load with nodeIntegration disabled. Both are fixed, the plugin is removed, and a test now fails if any module the app loads imports a Node built-in.
- The integrated terminal could not load in packaged builds: `node-pty` was a devDependency, which electron-builder does not ship. It is now an optional dependency.
- Help › Documentation / Report Issue and the electron-builder publish target pointed at repositories that do not exist.
- **Source Control reported success for failed operations.** Git mutations (commit, push, pull, fetch, checkout, stage, stash, …) swallowed errors and resolved `''`/`true`; they now reject with git's diagnostic, which the panel already shows as a toast.
- `git:status` trimmed porcelain output, so the first entry lost its leading space: ` M src/a.ts` was listed as *staged* with path `rc/a.ts`. Status now parses untrimmed `--porcelain=v1 -z` output (renames and paths with spaces handled).
- `git:checkout` of a name that is not a ref but matches a file silently discarded that file's local edits; it now fails with "invalid reference".
- `git:create-tag` tagged `HEAD` when the requested target hash was invalid.
- File › Open File (menu and command palette), OS file associations, and files passed on the command line never opened: nothing listened for `app:open-file`, and the palette called a nonexistent method. Files the user opens this way can be read and saved even outside the workspace (single-file grants).
- `fs:read-file` resolved `{ content: '' }` on failure while callers expected a rejection, so unreadable files opened as empty buffers that a save could write back. It now rejects.
- The chat Stop button sent a message the AI bridge treated as a new chat turn (with an empty prompt). It now cancels the in-flight request.
- The file store's copy, move, trash, create-from-template, and watch actions called a bridge the preload never exposed and only updated the tree. They now go through `window.api`; `file:unwatch` / `file:unwatch-all` stop watcher leaks.
- Workspace extension recommendations were never loaded (read from a field the handler does not return).
- Removed 8 preload methods (`appGetVersion`, `windowSetTitle`, `dialogShowMessageBox`, …) that had no main-process handler and always rejected.
- Main-process event pushes no longer throw "Object has been destroyed" after a window closes.
- Open Folder commands from the command palette, welcome tab, recent-folder list, and native app menu now all route through the shared workspace-open flow instead of only opening the OS picker or dispatching an unhandled event.
- Top-level `program.parseAsync(...)` now has a `.catch()` handler, so unhandled rejections from command handlers print a friendly error and exit 1 instead of dumping an unhandled-rejection warning.
- `FS_SEARCH` IPC handler: hoisted the regex out of the per-file loop (was rebuilding it for every file), dropped the unused `g` flag together with its fragile `lastIndex` reset, and now lets an invalid user regex reject the renderer promise instead of silently skipping every file.
- `orion search`: same regex hot-loop fix — dropped the `g` flag and removed the per-iteration `lastIndex` resets that were papering over its stateful semantics.

### Added
- **서식 초안** (palette › 세무 › 서식 초안; tax-practice roadmap step 5): 경정청구서 (통상·후발적), 이의신청서, 심판청구서 and 검토의견서, built locally from a form and opened as a Markdown tab. The 청구 취지 is phrased from the fields ("○○세무서장이 2026. 11. 2. 청구인에게 한 2024년 귀속 종합소득세 12,345,000원의 부과처분은 이를 취소한다", or "… 중 n원을 취소한다" for part); a 경정청구 computes the refund from the 당초·경정 amounts and warns when it is not a reduction. The deadline is computed as the calculator does (국세기본법 제5조, the user's added holidays) and written, with days left or an expired warning and what to check, in a 작성 메모 section marked for removal before filing. With an OC set, the cited articles' text can be quoted from 국가법령정보센터 under 관련 법령, and lookups that fail are listed. Field values are not saved, since they hold client identifiers. The drafts are not the official 별지 서식, and each says so.
- **법령 조회와 인용 검증** (palette › 세무 › 법령 조회 / 법령 인용 검증, and a button on AI answers that cite articles; tax-practice roadmap step 4). Statutes are read from the 국가법령정보센터 Open API (law.go.kr DRF) by the main process, with the user's own OC, which is stored encrypted like the AI keys but in its own file (`law-api-key.json`) so it never reaches the AI bridge and never appears in a returned URL. 조문 조회 shows an article in force with its 항·호·목, the law's 시행일·공포일, a link to the source page, and copies it as a quotable block. 인용 검증 finds the citations in a text — "국세기본법 제45조의2 제1항 제1호", "「소득세법 시행령」 제10조", "같은 법", "같은 영", "동법 시행령", lists such as "제45조 및 제46조", and the tax statutes whose names contain spaces (상속세 및 증여세법, 국제조세조정에 관한 법률, …) — and checks for each that the law and article exist in the version in force and that the cited 항·호·목 exist, showing the article beside it. Whether the article supports the claim is left to the reader, and the screen says so. Only law names and article numbers are sent; the text being checked stays on the machine. Answers are cached on disk (`law-cache.json`, a week before refreshing, 3,000 entries), and when the API cannot be reached a cached article is shown with a warning that it may have been amended since. A key the API refuses (it also requires the computer's public IP to be registered) is reported with the API's own message.
- **문서 텍스트 추출과 AI 문서 검토** (tax-practice roadmap step 3). From the explorer's context menu on a PDF, DOCX, HWPX or XLSX file, or the palette (세무 › 문서 텍스트 추출 / AI 문서 검토, which use the active tab or ask for a file). Extraction runs on the machine: PDF with Mozilla pdf.js in a worker (no WebAssembly, nothing fetched; the Korean CMaps that older PDFs with predefined encodings such as KSCms-UHC-H need are bundled, so their text is not lost), DOCX/HWPX/XLSX with a small ZIP and XML reader that caps entry sizes and refuses encrypted or ZIP64 archives. The text keeps the positions a reviewer cites: `## p.N` per PDF page, `[¶N]` per DOCX/HWPX paragraph (body, footnotes, endnotes; HWPX by 구역), and `N행: A1=… | B1=…` per spreadsheet row with the last saved values. Scanned PDFs without a text layer are reported, not passed off as empty. 문서 텍스트 추출 opens the text in a new Markdown tab; AI 문서 검토 sends it to the chat with instructions to cite every claim by those labels and to mark what is not in the document. That request passes the privacy gate like any other, so resident and business numbers are masked before a cloud model sees them. Documents over about 120,000 characters are cut at a paragraph boundary and the cut is stated to the model. HWP (binary) files are refused with a request to save them as HWPX.
- **세무 계산기** (command palette › 세무 계산기; tax-practice roadmap step 2). Computes, locally and with the provisions each result rests on: 종합소득세 산출세액 by 귀속연도 (2021–2022 and 2023–2026 tables, with 개인지방소득세); 법인세 by the year the 사업연도 starts (2018–2022 10·20·22·25%, 2023–2025 9·19·21·24%, 2026 10·20·22·25%), annualizing a short 사업연도; 무신고·과소신고가산세 with the 기한후신고·수정신고 reductions of 국세기본법 제48조 제2항; 납부지연가산세 before a 납부고지, split across the 2022. 2. 15. rate change; 이의신청·심사·심판·감사원 심사청구 and 경정청구 (통상·후발적) deadlines; and 종합소득세·법인세·부가가치세 filing deadlines. Periods are counted as 민법 제157조·제160조 do (2월 28일 + 1개월 → 3월 31일) and moved past weekends, holidays and 노동절 under 국세기본법 제5조. 2025 and 2026 holidays are built in; for other years the result says the holiday table is missing, and the user can add that year's holidays. Years without a confirmed rate table are refused rather than estimated, and every result carries what it leaves out (세액공제·감면, the post-notice part of 납부지연가산세, which changes to monthly accrual from 2026. 7. 1.) and a professional-review notice. "메모로 복사" copies the result with its basis.
- **Client data protection for cloud AI** (first step of the tax-practice roadmap, `docs/tax-practice/ROADMAP.md`). Every request to a cloud provider — chat, inline edit, and Claude inline completion — passes one main-process gate. By default it replaces Korean identifiers with placeholders such as `[주민등록번호-1]` before sending and puts the original values back into the reply on this machine (streamed replies included, even when a placeholder is split across chunks); the values never leave it. Detected: 주민등록번호 and 외국인등록번호 (birth date and century digit, since numbers issued after October 2020 have no check digit), 법인등록번호 and 사업자등록번호 (check digits), card numbers (Luhn), bank accounts (next to a banking word), passport numbers, phone numbers and e-mail addresses, plus client and company names the user lists. Settings › 개인정보 보호 chooses mask (default), block (local models only) or send as is, shows a local preview of the masking, and lists every cloud request — time, feature, model, characters sent and what was masked, never the content — with CSV export. Requests to Ollama on this machine are untouched; an `OLLAMA_HOST` on another machine counts as cloud. A source scan fails the tests if a new provider call bypasses the gate, and the smoke test sends a real inline edit to a stand-in Anthropic server to check that the number is masked on the wire and restored in the reply.
- **ESLint** (`npm run lint`, run by the CI `lint` job, which only built the CLI before): `@eslint/js` and `typescript-eslint` recommended rules plus the React hook rules, tuned to report bugs rather than style. The codebase lints clean with `--max-warnings 0`.
- **Inline AI completion** (ghost text) with a free local default: a local Ollama model (fill-in-the-middle when the model supports it), or Claude Haiku 5.5 with the stored API key when chosen in Settings. One request per typing pause; a newer request cancels the one in flight.
- Native Save As for untitled buffers; an `ai:edit` request/response channel for Ctrl+K and the editor's AI actions; real Monaco diagnostics in the Problems panel.
- The e2e smoke test also runs against the packaged Linux app in CI, and covers file safety, encodings, inline completion and the terminal.
- `npm run test:e2e` launches the built desktop app (Playwright's Electron driver) and checks that a window opens, `window.api` works, React renders, IPC round-trips, navigation stays in the app, and API keys are stored without exposing them. A new CI job runs it under Xvfb.
- `shared/ipc-contract.ts`: single typed contract for every IPC channel. The main process registers handlers through typed `handle()`/`listen()`/`emit()`, the preload builds `window.api` from an electron-free factory, and the renderer's `window.api` type is derived from it, so channel/argument/payload drift is a compile error.
- IPC integrity tests: the preload exposes exactly the contract, the main process registers each channel exactly once, every event is emitted, and no module reachable from the app entry point uses `window.electron`, `window.electronAPI`, or `(window as any).api`.
- `npm run audit:reachability` reports renderer modules the app never imports, and a test fails when there is any.
- `npm run typecheck` now also type-checks `electron/` and `cli/` (previously only `src/` and `shared/`).
- Dependabot configuration for weekly npm and GitHub Actions updates, with minor/patch updates grouped into a single PR per ecosystem.
- `npm run typecheck` script (`tsc --noEmit`), wired into CI.
- CI workflows now declare `timeout-minutes`, least-privilege `permissions`, `concurrency` with cancel-in-progress, and npm caching in `actions/setup-node@v6`.
- `CHANGELOG.md` and `SECURITY.md` are now shipped in the published npm tarball via the `files` manifest.

### Changed
- The Markdown preview reads standard Markdown with the `marked` parser. Wrapped lines are one paragraph; tables, quotes, code and paragraphs stay inside their list item; lists and headings work in quotes; and reference links, underlined headings, `2)` numbering and the HTML that READMEs use (centred logos and headings, images with a width, `<kbd>`, `<details>`) are shown; other HTML stays text, and no attribute is passed on as written. Comments are left out, prices such as `$5 and $10` are no longer taken for math, and headings with the same text have ids of their own.
- Orion reopens the last folder and its tabs at startup (Settings › General turns it off), and the welcome page lists recent folders.
- Search in Files is about ten times faster or more in large folders: 0.3 s instead of 4 to 9 s for plain text in 50,000 files.
- Source Control lists 500 files at a time with a Show more button and stays responsive with thousands of changes. Long chats and folders with thousands of files redraw only what changed.
- The `orion` command starts about twice as fast: the package holds one entry file and the parts each command loads.
- Release tags must match the version in `package.json`, and releases carry installers for Windows, macOS and Linux (not code-signed).
- Updated dependencies: Anthropic and OpenAI SDKs, Vite, zustand, marked, lucide-react, typescript-eslint and others. TypeScript stays on 6.0 until typescript-eslint accepts 7.
- Explorer exclude patterns read regular-expression characters such as `(js|map)` literally; `[ab]` still works. Plain names are case-sensitive.
- In split view, Ctrl+W closes the file in the pane used last.
- The Linux .deb links `orion-ide` from `/usr/bin` instead of `/usr/local/bin`.
- Dependencies: Electron 45.8, Vite 8.4.4, the Anthropic and OpenAI SDKs, inquirer 16 and others. `plist` is overridden to 5.x, which fixes uncontrolled recursion in its binary parser (GHSA-rwwr-mcmf-whxp).
- **TypeScript 5.9 → 6.0** (the newest typescript-eslint supports; TypeScript 7 is not yet supported by it). `baseUrl`, deprecated in 6.0 and removed in 7.0, is gone: `paths` are relative to each tsconfig. TypeScript 6 no longer includes every `@types` package, so each project names what it uses (`node`, plus `vite/client` for the renderer); the CLI had been getting Node's types only through another package's reference.
- **Monaco 0.52 → 0.58.** Its new `exports` map moved the worker entry points (`monaco-editor/editor/editor.worker`, `monaco-editor/language/*/…worker`) and the TypeScript, CSS and JSON language APIs (top-level `typescript`, `css`, `json` instead of `languages.typescript` etc., which are now stubs); `freeInlineCompletions` is `disposeInlineCompletions`. `@monaco-editor/react` 4.7 still imports Monaco's types from the old `editor.api` path, so `tsconfig.json` maps it, or every Monaco type it exposes would be `any`. The smoke test now checks that the editor's TypeScript and JSON settings reach those services.
- **Anthropic SDK 0.78 → 1.16** (CLI and app). SDK 1.x sends API version 2026-10-21, which rejects `temperature`, `top_p` and `top_k` on every model, so Claude requests no longer carry the configured temperature (before, only older models such as Sonnet 4.6 and Haiku 4.5 got it; Claude 4.7 and later already ignored it). The temperature setting now applies to OpenAI and Ollama, and `orion config` says so. The SDK sends the API key as `Authorization: Bearer` instead of `X-Api-Key`: a proxy or gateway in front of the API that reads `X-Api-Key` needs updating.
- CLI dependencies chalk 6, commander 15, ora 10 and openai 7, and electron-store 12 for app settings (the smoke test now checks that settings are saved by the main process and kept on disk). The CLI bundle leaves out marked-terminal's terminal image renderer (`terminal-image` and jimp, about 2.7 MB of image codecs): Orion's markdown output never draws images, and the bundle is 5.3 MB instead of 8 MB.
- Dependencies: chokidar 6 (file watching), inquirer 14, jsdom 31, `actions/upload-artifact` v7, and patch updates including Electron 45.6. The CLI needs Node.js 22.22.2 or later (inquirer 14's minimum; `engines` and the README say so).
- **Build on Vite 8** (Rolldown) with `@vitejs/plugin-react` 6 and `vite-plugin-electron` 1: vendor chunks use the function form Rolldown requires, the preload is still one CommonJS file, and minification is Oxc (with `esbuild` selected, Vite 8 left the Monaco workers unminified). `esbuild` is now a direct dev dependency (the CLI build and the guard tests use it; Vite no longer brings it), at 0.28, which clears its audit advisory.
- Dependencies: lucide-react 1.x (its brand icons are gone; the About dialog's GitHub link uses `FolderGit2`), marked 18 with marked-terminal 8, and every other package to the newest version its range allows (React 19.3, zustand 5.1, ESLint 10.16, Vitest 5.1.2, Tailwind 4.3.5, …). GitHub Actions `checkout` and `setup-node` are on v7.
- **The packaged app is 92% smaller: `app.asar` went from 232 MB to 19 MB.** Monaco, React, xterm, lucide and the other renderer libraries were packaged twice, once bundled in `dist/` and again as `node_modules`, and the CLI's dependencies (inquirer, rxjs, openai, highlight.js, …) were packaged though the app never loads them. Only what the main process loads at runtime (`electron-store`, `chokidar`, `@anthropic-ai/sdk`, `node-pty`) is a production dependency now, and source maps stay out of the package.
- **The CLI is a single self-contained file.** `dist-cli/index.mjs` bundles its dependencies, so it runs without `node_modules` and starts about twice as fast (225 ms instead of 458 ms for `orion --version`).
- Chat code blocks use Prism with 33 registered languages instead of all ~300: the chat panel's code went from 751 kB to 238 kB. `uuid` is replaced by the built-in `crypto.randomUUID()`.
- Inline AI edit is Ctrl+I (as in VS Code) instead of Ctrl+K.
- Ctrl+Shift+S is Save As, as the menus show it (it ran a second copy of Save All).
- "Check for Updates" opens the releases page; the previous check waited two seconds and always reported that no update was available.
- **AI models.** The previously hard-coded Claude IDs (`claude-sonnet-4-20250514`, …) are retired; the CLI now defaults to `claude-opus-5-5` (`claude`, `claude-opus`, `claude-sonnet`, `claude-haiku`, new `claude-fable` shortcuts point at current models), and `temperature` is only sent to models that still accept it. `temperature: 0` / `maxTokens` in config are no longer replaced by defaults (`||` → `??`).
- **IDE model selector names now match the model they call.** "Claude Opus" called a Sonnet model and "GPT-5.3" called `gpt-4o`; Kimi and Gemini had no base URL and sent their keys to api.openai.com. Entries are now `Claude Opus 5.5`, `GPT-6.1 Sol`, `Kimi K3.1 Pro` (Moonshot endpoint), and `Gemini 3.6 Flash` (Gemini OpenAI-compatible endpoint).
- IDE AI conversation history only records completed exchanges, so a failed or cancelled request no longer leaves a dangling user turn (or a duplicate one after the streaming → non-streaming retry).
- AI chat markdown parsing was extracted from `AIChatWidget` into a shared `src/utils/aiChatMarkdown.ts` module. The widget no longer duplicates fenced-code-block detection: both call sites use `hasCodeBlock()` and the shared `CODE_BLOCK_REGEX`.

### Removed
- `orion undo --checkpoint` and the CLI checkpoint module: nothing ever created a checkpoint, so the option always reported none.
- Dead code the lint reported: about 300 unused imports and variables, write-only state (stream token count, editor group lists, file-row selection), an unreachable diff viewer in Source Control, and CLI response buffers that were filled and never read.
- 153 renderer modules (about 154,000 lines, 72% of the renderer) that the app never imported: simulated panels, duplicate implementations of features the app has, and code calling IPC methods that never existed. They were not shipped, but read as features.
- The app-level breadcrumb bar, which listed made-up sibling files and folders (the editor's own breadcrumb is real), and menu, palette and status bar entries with nothing behind them (debugger, extensions, remote, accounts, fullscreen, the encoding picker, the memory estimate, the Explorer's Clone Repository, the inline edit's Refine and model picker).
- Simulated features with nothing behind them: Run and Debug (timers, fake variables and call stack), Extensions (hard-coded catalogue, timed "install"), Testing (`Math.random()` results), AI Agents (mock tasks), the Composer tab (canned diffs), the chat's Agent mode (scripted agent logs), the Ports and Debug Console tabs, the terminal's keyword-table "Generate", the notification center's seeded notifications, and the welcome tab's invented "What's New" list.
- New Window: a second window shared the first window's workspace, watcher and terminals, and Ctrl+Shift+N was registered as a global shortcut that took the key from every other application.
- `orion plan --execute`, which reported plan steps as completed without writing any file.

## [2.2.0] - 2026-05-18

### Added
- Debug console regression tests for safe expression evaluation.
- Packaging icon assets for Windows, macOS, Linux, and DMG builds.
- Repository-wide LF normalization policy via `.gitattributes`.

### Changed
- Upgraded Electron to 42.1.0 and electron-builder to 26.8.1.
- Migrated deprecated xterm packages to the maintained `@xterm/*` packages.
- Updated CI and release workflows to run audit, full tests, and production builds on Node.js 22.
- Lazy-loaded the main editor panel and adjusted Monaco chunking for cleaner production bundles.
- Cleaned npm publish artifacts down to the bundled CLI entry and required package metadata.

### Fixed
- Removed unsafe `eval()` usage from the debug console.
- Fixed electron-builder 26 Linux desktop configuration schema usage.
- Fixed Windows packaging failures caused by missing icon assets and local winCodeSign symlink constraints.
- Fixed CLI integration tests and generated workflow templates for the Node.js 22.12+ support baseline.
- Fixed backup filename collisions and path-dependent tests surfaced by GitHub Actions.

## [2.1.0] - 2026-03-19

### Added

#### CLI - 50+ Commands
- **Core**: chat, ask, explain, review, fix (--auto), edit, commit
- **Code**: search, diff, pr (--review), run (--fix), test (--generate), agent, refactor, compare
- **Generate**: plan (--execute), generate (20+ frameworks), docs (--readme, --api), snippet, scaffold (11 templates), format (--style)
- **Tools**: shell (natural language→commands), todo (--fix, --prioritize), fetch, changelog, migrate (6 targets), deps (--security, --unused)
- **Analysis**: debug (--error, --stacktrace), benchmark (--memory, --complexity), security (--owasp), typecheck (--strict, --convert)
- **Safety**: undo (--checkpoint), status, doctor (9 checks), update, clean
- **Session**: session (new/resume/export), watch, config, init, gui, completions (bash/zsh/fish/powershell)
- **Git**: hooks (install/uninstall), alias (set/remove)
- **Config**: profile (create/use/export/import), metrics
- **Help**: tutorial (interactive 6-step), examples (per-command)
- **Chat tools**: /read, /write, /run, /ls, /cat, /cd, /pwd, /fetch, custom .orion/commands/

#### CLI Infrastructure
- Multi-provider AI client (Claude, GPT, Ollama) with hot-switching
- Terminal markdown rendering (marked + marked-terminal)
- Premium UI component library (box, table, badge, progress bar, diff block)
- Workspace checkpoints for multi-file atomic rollback
- Conversation compaction for long sessions (auto-summarize at 20+ messages)
- Automatic file backup before every edit/fix
- Unix pipe support (stdin detection, stdout for piping)
- Pipeline mode (--json, --yes, --dry-run, --quiet, --no-color)
- Shell completions generation (bash, zsh, fish, PowerShell)
- Lazy command loading for instant --help
- Non-blocking npm version check with 24h cache
- Cross-platform CRLF handling (18 fixes)
- Git commit via temp file (Windows shell escaping fix)
- Project memory (.orion/context.md, hierarchical loading)
- Custom slash commands (.orion/commands/*.md)
- Usage metrics tracking (commands, tokens, files)
- 161 unit tests (vitest) across 8 test files

#### Desktop IDE
- Premium design system (50+ CSS classes, 2,300+ lines)
- Light theme support (GitHub Light, Solarized Light, Gruvbox Light, Ayu Light)
- Professional About dialog with Orion constellation SVG
- Enhanced SplashScreen (60 particle star field, nebula background)
- Welcome page with keyboard shortcuts card and AI showcase
- Chat panel redesign (provider badges, timestamps, token counts)
- Window focus/blur desaturation effect
- Per-panel ErrorBoundary (side, editor, chat)
- i18n: 4 languages with 7 new sections (EN/KO/JA/ZH)
- TypeScript zero-error build (all type issues resolved)

### Changed
- Version bumped to 2.1.0
- Package scripts: tsc removed from package builds (vite-only)
- README completely rewritten as dual-mode (CLI + IDE) documentation

## [2.0.0] - 2026-03-16

### Added

#### Core Editor
- Monaco Editor integration with syntax highlighting, minimap, bracket colorization, and sticky scroll
- Multi-tab file editing with automatic language detection
- Breadcrumb navigation bar with dropdown symbol picker
- Split view editor with multiple layout orientations
- Inline diff viewer and full diff editor
- Hex editor for binary file inspection
- Image editor with basic editing capabilities
- Markdown live preview panel
- JSON tree viewer and CSV table viewer
- Editor minimap with custom highlight support
- Ghost text / inline suggestion provider
- Emmet abbreviation expansion support
- Code folding with custom fold regions
- Bracket pair colorization engine
- Indent detection and auto-configuration
- Editor zones for inline widgets
- Editor decorations API for extensions
- Snippet engine with tabstop, variable, and transform support

#### AI Integration
- Multi-model AI chat with streaming responses
- Supported providers: Claude (Anthropic), GPT-4o (OpenAI), Kimi (Moonshot), Gemini (Google), NVIDIA NIM, Ollama (local)
- NVIDIA NIM models: Llama 3.3, Nemotron, DeepSeek R1, Qwen 2.5
- Ctrl+K inline AI code editing with diff preview
- AI code completion with ghost text suggestions
- AI inline actions: explain, refactor, document, test generation
- AI code lens integration for contextual actions
- Agent/Chat dual mode toggle
- Multi-agent orchestration panel (Sisyphus, Hephaestus, Prometheus, Oracle)
- AI Composer panel for multi-file generation
- Customizable system prompts and user prompt templates
- AI context engine for intelligent code understanding
- Token counting and cost estimation per conversation
- AI conversation history and session management

#### File Management
- File Explorer with tree view, context menu (New File, New Folder, Rename, Delete)
- Global search with case-sensitive, whole-word, and regex support
- Quick Open file picker (Ctrl+P) with fuzzy matching
- File drag-and-drop support
- File watcher for external change detection
- Recent files tracking
- Recent projects list
- Virtual file system abstraction
- Workspace trust management

#### Git Integration
- Real branch info display with changed file count and sync status
- Source Control panel with staging, unstaging, and commit
- Git blame panel with per-line annotation
- Git stash management panel
- Git graph visualization
- Git timeline panel for file history
- Merge conflict resolver with 3-way merge view
- Git operations layer (fetch, pull, push, branch, checkout)

#### Terminal
- Integrated terminal powered by xterm.js + node-pty
- Multiple terminal sessions with tab management
- Terminal profile manager for custom shell configurations
- Terminal multiplexer support
- Terminal link detection and click handling

#### IDE Features
- Command Palette (Ctrl+Shift+P) with fuzzy search across all commands
- Working menu bar (File, Edit, View, Terminal, Help)
- Toast and notification system with notification center
- Settings modal with API key management and prompt customization
- Settings editor with search and category navigation
- Keybinding editor with conflict detection
- Customizable keyboard shortcuts
- Theme editor with live preview
- Extension system with host API
- Built-in extensions: TODO highlighter, bracket colorizer
- Code action providers (quick fixes, refactoring)
- IntelliSense / autocomplete provider system
- Peek definition widget
- References panel for find-all-references
- Symbol outline panel
- Code lens provider framework
- Snippet manager with import/export
- Search and replace dialog with regex support
- Bookmark management across files
- Editor tab context menu (close, close others, pin, split)

#### Development Tools
- Debug panel with breakpoint management
- Debug console panel
- Debug toolbar with step controls
- Debug adapter protocol support
- Testing panel with test explorer
- Code coverage panel with line-level visualization
- Profiler panel for performance analysis
- Problems panel with diagnostics aggregation
- Output panel with multiple output channels
- Ports panel for forwarded port management
- Database panel for connection management
- API client panel for HTTP request testing
- Docker panel for container management
- CI/CD panel for pipeline visualization
- Notebook panel for interactive computing

#### Collaboration and Remote
- Collaboration overlay for real-time co-editing
- Remote explorer panel for SSH/container connections
- Settings sync across devices

#### User Experience
- Splash screen with loading animation
- Welcome page with getting started guide
- Onboarding walkthrough for new users
- About dialog with version info
- Release notes viewer
- Analytics dashboard for usage insights
- Process explorer for resource monitoring
- New project wizard with templates
- Performance monitor widget
- Error boundary with graceful recovery
- Activity bar with customizable panel views
- Status bar with contextual widgets
- Resizable panels with drag handles
- Layout persistence across sessions
- Auto-save with recovery check
- Workspace indexer for fast file lookup

#### Internationalization
- i18n framework with locale support

#### Build and Packaging
- Electron Builder configuration for Windows (NSIS, portable), macOS (DMG, ZIP), Linux (AppImage, deb, snap)
- Protocol handler registration (orion://)
- File type associations for 20+ extensions
- Auto-update via GitHub Releases
- Icon generation tooling and documentation

### Technical Details
- Built with Electron 33, React 19, TypeScript 5.7
- Vite 6 with vite-plugin-electron for build tooling
- Zustand for state management across 20+ stores
- TailwindCSS v4 for styling
- Anthropic SDK and OpenAI SDK for AI provider integration
- xterm.js 5 with fit, search, and web-links addons
- Monaco Editor 0.52 with custom providers

[Unreleased]: https://github.com/concrete-sangminlee/orion/compare/v2.2.0...HEAD
[2.2.0]: https://github.com/concrete-sangminlee/orion/releases/tag/v2.2.0
