/**
 * Single source of truth for the Electron IPC boundary.
 *
 * Every channel the renderer can reach is declared here exactly once:
 *
 *   - `IpcInvokeContract` — request/response channels (`ipcRenderer.invoke`
 *     ↔ `ipcMain.handle`).
 *   - `IpcSendContract`   — fire-and-forget renderer → main channels
 *     (`ipcRenderer.send` ↔ `ipcMain.on`).
 *   - `IpcEventContract`  — main → renderer push channels
 *     (`webContents.send` ↔ `ipcRenderer.on`).
 *
 * The main process registers handlers through `electron/ipc/typed-ipc.ts`,
 * the preload builds `window.api` through `electron/preload-api.ts`, and the
 * renderer's `window.api` type is derived from that preload factory. A
 * mismatch in channel name, argument order, or payload shape on any side is
 * therefore a compile error instead of a silent runtime no-op.
 *
 * Argument types describe what a well-behaved renderer sends. Handlers MUST
 * still validate them at runtime: a compromised renderer can send anything.
 *
 * This module is type-only and must stay free of runtime imports so it can be
 * shared by the main, preload, and renderer programs.
 */

import type {
  AppInfo,
  AppSettings,
  ExternalFileChange,
  FileNode,
  FileStat,
  FileWatchEvent,
  TaskScript,
  WorkspaceSettings,
} from './types'
import type { AiTransmissionRecord, PiiPreview, PrivacySettings } from './privacy'
import type { LawArticle, LawSummary } from './law/api'

export type {
  AppInfo,
  AppSettings,
  ExternalFileChange,
  FileNode,
  FileStat,
  FileWatchEvent,
  TaskScript,
  WorkspaceSettings,
}
export type { AiTransmissionRecord, PiiPreview, PrivacySettings }

// ---------------------------------------------------------------------------
// Common result envelopes
// ---------------------------------------------------------------------------

export interface OperationResult {
  success: boolean
  error?: string
}

// ---------------------------------------------------------------------------
// Statute lookups (국가법령정보센터 Open API)
// ---------------------------------------------------------------------------

export interface LawKeyStatus {
  configured: boolean
  encryptionAvailable: boolean
}

export interface LawKeyUpdateResult extends OperationResult {
  configured?: boolean
  /** False when OS encryption is unavailable and the key is kept for this session only. */
  persisted?: boolean
}

export interface LawArticleRequest {
  law: string
  article: number
  branch?: number
}

export type LawErrorCode = 'auth' | 'not-found' | 'format' | 'network' | 'no-key'

export type LawLookupResult<T> =
  | { ok: true; value: T; fetchedAt: string; stale: boolean }
  | { ok: false; error: string; code: LawErrorCode }

export interface OperationResultWithPath extends OperationResult {
  newPath?: string
}

// ---------------------------------------------------------------------------
// Filesystem
// ---------------------------------------------------------------------------

/**
 * `fs:read-file` rejects when the file cannot be read or is not text the
 * editor can save back unchanged (binary, or not UTF-8/UTF-16).
 */
export interface ReadFileResult {
  content: string
  language: string
  /** An image shown as a preview: `content` is empty and the file cannot be saved. */
  binary?: boolean
}

/** Where the user chose to save a buffer; `fs:write-file` accepts this path. */
export interface SaveFileDialogResult {
  filePath: string
  language: string
}

export interface FileSearchOptions {
  caseSensitive?: boolean
  regex?: boolean
  wholeWord?: boolean
  /** Workspace-relative path globs, applied before the result limit. */
  include?: string[]
  exclude?: string[]
  /** File name endings such as `.ts`. */
  extensions?: string[]
}

export interface FileSearchMatch {
  file: string
  line: number
  content: string
}

export interface FileSearchResult {
  matches: FileSearchMatch[]
  /** More lines matched than the result limit lets through. */
  truncated: boolean
}

export type FsChangeKind = 'add' | 'change' | 'unlink' | 'addDir' | 'unlinkDir'

export interface FileWatchEventPayload {
  watchPath: string
  event: FsChangeKind
  path: string
}

// ---------------------------------------------------------------------------
// Git
// ---------------------------------------------------------------------------

export type GitFileState = 'modified' | 'added' | 'deleted' | 'untracked' | 'renamed'

export interface GitStatusFile {
  /** Relative to the workspace folder (it starts with `../` when outside it). */
  path: string
  state: GitFileState
  /** For a rename or copy, the path it came from. */
  origPath?: string
}

export interface GitStatusResult {
  isRepo: boolean
  /** The current branch; 'HEAD' when HEAD is detached. */
  branch: string
  /** HEAD points at a commit, not a branch: new commits land on no branch. */
  detached: boolean
  /** Short hash of HEAD when detached, otherwise ''. */
  head: string
  /** The branch's upstream (e.g. 'origin/main'), or '' when none is set. */
  upstream: string
  files: GitStatusFile[]
  staged: GitStatusFile[]
  unstaged: GitStatusFile[]
  /** Unmerged paths (merge, rebase, cherry-pick or stash conflicts); in neither list above. */
  conflicted: GitStatusFile[]
  ahead: number
  behind: number
}

export interface GitLogEntry {
  fullHash: string
  hash: string
  author: string
  email: string
  date: string
  message: string
}

export interface GitLogPageOptions {
  offset?: number
  limit?: number
  file?: string
  author?: string
  since?: string
  until?: string
  search?: string
}

export interface GitLogPage {
  commits: GitLogEntry[]
  hasMore: boolean
}

export interface GitBlameEntry {
  hash: string
  author: string
  date: string
  line: number
  content: string
}

export interface GitShowResult extends GitLogEntry {
  /** Insertions and deletions are null for a binary file. */
  filesChanged: { file: string; changes: string; insertions: number | null; deletions: number | null }[]
  summary: string
}

export interface GitDiffHunk {
  type: 'added' | 'modified' | 'deleted'
  startLine: number
  count: number
}

export interface GitBranch {
  /** Branch name; `<remote>/<branch>` for a remote-tracking ref. */
  name: string
  current: boolean
  /** Set for remote-tracking refs: the remote they belong to. */
  remote?: string
}

export interface GitStashEntry {
  index: number
  hash: string
  message: string
  branch?: string
  date?: string
  author?: string
  untracked?: boolean
}

export type GitStashMode = 'all' | 'staged' | 'keep-index'

export interface GitStashSaveOptions {
  message?: string
  mode?: GitStashMode
  includeUntracked?: boolean
}

export interface GitStashApplyOptions {
  drop?: boolean
  /** The listed stash's hash: refused when the index names another stash by now. */
  hash?: string
}

export interface GitStashDetails {
  stashId: string
  files: Array<{
    path: string
    status: 'modified' | 'added' | 'deleted' | 'renamed'
    insertions: number
    deletions: number
  }>
  hunks: Array<{
    header: string
    lines: Array<{
      type: 'context' | 'addition' | 'deletion' | 'header'
      content: string
      oldLineNumber?: number
      newLineNumber?: number
    }>
  }>
  rawDiff: string
}

export interface GitRebaseStatus {
  rebasing: boolean
  currentStep?: number
  totalSteps?: number
  headName?: string
}

/** An operation that git stops for conflicts and that is continued or aborted. */
export type GitPickKind = 'cherry-pick' | 'revert'

export interface GitSequencerOptions {
  noCommit?: boolean
  mainline?: number
}

export interface GitTag {
  name: string
  hash: string
  targetHash?: string
  message: string
  tagger?: string
  taggerEmail?: string
  date: string
  isAnnotated: boolean
}

export interface GitRemote {
  name: string
  fetchUrl: string
  pushUrl: string
}

export interface GitWorktree {
  path: string
  head: string
  branch: string
  bare: boolean
}

export interface GitSubmodule {
  path: string
  hash: string
  status: 'initialized' | 'uninitialized' | 'out-of-date' | 'merge-conflict'
  describe: string
}

export interface GitCommandResult extends OperationResult {
  output?: string
}

export type GitResetMode = 'soft' | 'mixed' | 'hard'

export interface GitCleanOptions {
  directories?: boolean
  force?: boolean
  dryRun?: boolean
  ignored?: boolean
}

export interface GitCleanResult extends OperationResult {
  removedFiles: string[]
}

export type GitConfigScope = 'local' | 'global' | 'system'

export interface GitConfigGetResult extends OperationResult {
  value?: string | null
}

// ---------------------------------------------------------------------------
// Terminal
// ---------------------------------------------------------------------------

export interface TerminalShellOptions {
  shellPath?: string
  shellArgs?: string[]
}

/** Character grid of the xterm view, so the pty starts at the size the user sees. */
export interface TerminalSize {
  cols: number
  rows: number
}

// ---------------------------------------------------------------------------
// Workspace settings
// ---------------------------------------------------------------------------

export interface WorkspaceExtensionRecommendations {
  recommendations: Array<{ id: string; displayName?: string; description?: string }>
  unwantedRecommendations?: string[]
}

/**
 * Contents of `<workspace>/.orion/settings.json`: per-workspace overrides of
 * the user-level settings, plus extension recommendations.
 */
export type WorkspaceSettingsFile = Partial<WorkspaceSettings> & {
  __extensions?: WorkspaceExtensionRecommendations
}

export interface WorkspaceSettingsReadResult {
  settings: WorkspaceSettingsFile | null
  error?: string
}

// ---------------------------------------------------------------------------
// AI assistant (OMO bridge)
// ---------------------------------------------------------------------------

/** One earlier turn of a chat conversation, as the provider should see it. */
export interface OmoChatTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface OmoBridgeMessage {
  type: 'chat' | 'agent-command' | 'cancel'
  payload: {
    message?: string
    model?: string
    projectPath?: string
    files?: string[]
    /**
     * chat: echoed on this turn's chat-stream / chat-response events so the
     * renderer can route them to the message that asked. cancel: the turn to
     * abort (every turn when omitted).
     */
    requestId?: string
    /** Earlier turns of the visible conversation, oldest first; one-shot requests omit it. */
    history?: OmoChatTurn[]
    /** Extra system instructions for this request only (active-file context, custom prompt). */
    systemPrompt?: string
  }
}

export interface OmoEvent {
  type:
    | 'agent-status'
    | 'agent-log'
    | 'file-edit'
    | 'chat-response'
    | 'chat-stream'
    | 'task-complete'
    | 'error'
    | 'ollama-status'
  payload: unknown
}

/** Providers whose API keys the main process stores (encrypted). */
export type ApiKeyProvider = 'anthropic' | 'openai' | 'kimi' | 'gemini' | 'nvidia' | 'custom'

/** `string` sets or replaces a key, `null` removes it; omitted providers stay as they are. */
export type ApiKeyPatch = Partial<Record<ApiKeyProvider, string | null>>

/** What the renderer may learn about stored keys: never the keys themselves. */
export interface ApiKeyStatus {
  configured: Record<ApiKeyProvider, boolean>
  /** False when the OS keychain is unavailable; keys then last for this session only. */
  encryptionAvailable: boolean
}

export interface ApiKeyUpdateResult extends OperationResult, Partial<ApiKeyStatus> {
  /** False when the keys were kept in memory only. */
  persisted?: boolean
}

/** Where inline ("ghost text") completions come from. */
export type InlineCompletionProvider = 'ollama' | 'anthropic'

export interface InlineCompletionRequest {
  provider: InlineCompletionProvider
  /** Text before the caret (the main process keeps only the part nearest to it). */
  prefix: string
  /** Text after the caret. */
  suffix: string
  language: string
  fileName: string
  maxTokens?: number
}

export interface InlineCompletionResult {
  /** Text to insert at the caret; empty when there is no suggestion. */
  text: string
  model?: string
  /** Why there is no suggestion (provider unavailable, no key, cancelled, ...). */
  reason?: string
}

/** An inline AI edit (Ctrl+K, editor AI actions): rewrite the selection, or write code at the cursor. */
export interface InlineEditRequest {
  instruction: string
  /** The selected code to rewrite; empty to generate code at the cursor. */
  code: string
  language: string
  fileName: string
  /** File text before / after the selection, for reference (the main process keeps the part nearest it). */
  before?: string
  after?: string
  /** A model name from the chat's model picker. */
  model?: string
}

/** The text that replaces the selection, or why there is none. */
export type InlineEditResult = { text: string } | { error: string }

export interface OmoPrompts {
  systemPrompt?: string
  userPromptTemplate?: string
}

// ---------------------------------------------------------------------------
// Channel contracts
// ---------------------------------------------------------------------------

/** Request/response channels: renderer `invoke` ↔ main `handle`. */
export interface IpcInvokeContract {
  // Filesystem
  'fs:read-file': (filePath: string) => ReadFileResult
  /**
   * `encodingFrom`: Save As writes a new file in the encoding of the buffer's original file.
   * `conflict` in the result: nothing was written, because the file changed on disk since the
   * editor last read or saved it. `force` (the user agreed) writes over that version.
   */
  'fs:write-file': (filePath: string, content: string, encodingFrom?: string, force?: boolean) => OperationResult & { conflict?: boolean }
  'fs:delete': (itemPath: string) => OperationResult
  /** `language`: the Monaco language of the renamed item's new name. */
  'fs:rename': (oldPath: string, newPath: string) => OperationResult & { language?: string }
  /**
   * Rejects when `rootPath` is not a folder that can be listed. Null when a folder opened after
   * this one is already the workspace: the caller then leaves everything as it is.
   */
  'fs:open-workspace': (rootPath: string) => FileNode[] | null
  /** Rejects when `dirPath` is not a listable folder inside the workspace. */
  'fs:read-dir': (dirPath: string) => FileNode[]
  'fs:open-folder': () => string | null
  /** Native multi-select file picker; the chosen files become readable/savable. */
  'fs:open-file-dialog': () => string[]
  /** Native "Save As"; null when cancelled. The chosen file exists and is savable afterwards. */
  'fs:save-file-dialog': (suggestedName?: string) => SaveFileDialogResult | null
  'fs:create-file': (filePath: string, content?: string) => OperationResult
  'fs:create-dir': (dirPath: string) => OperationResult
  'fs:search': (rootPath: string, query: string, options?: FileSearchOptions) => FileSearchResult
  /** `trashFailed`: the item is still there; only `fs:delete` (for good) could remove it. */
  'fs:trash': (itemPath: string) => OperationResult & { trashFailed?: boolean }
  'fs:copy-path': (itemPath: string) => OperationResult
  'fs:duplicate': (srcPath: string) => OperationResultWithPath
  'fs:show-item': (itemPath: string) => OperationResult
  'fs:copy-file': (srcPath: string, destDir: string) => OperationResultWithPath

  // File operations
  'file:rename': (oldPath: string, newPath: string) => OperationResult
  'file:copy': (sourcePath: string, destPath: string) => OperationResult
  'file:move': (sourcePath: string, destPath: string) => OperationResult
  'file:stat': (filePath: string) => OperationResult & { stat?: FileStat }
  'file:exists': (filePath: string) => boolean
  'file:create-directory': (dirPath: string) => OperationResult
  'file:delete-directory': (dirPath: string) => OperationResult
  'file:watch': (watchPath: string) => OperationResult
  'file:unwatch': (watchPath: string) => OperationResult
  'file:unwatch-all': () => OperationResult
  'file:read-binary': (filePath: string) => OperationResult & { data?: string }

  // Clipboard
  'clipboard:read-text': () => OperationResult & { text?: string }
  'clipboard:write-text': (text: string) => OperationResult

  // Shell
  'shell:open-external': (url: string) => OperationResult
  'shell:show-item-in-folder': (filePath: string) => OperationResult

  // Git — queries (degrade to empty results outside a repository)
  /** Rejects when git cannot tell the status of a repository (`isRepo` is false outside one). */
  'git:status': (cwd: string) => GitStatusResult
  /** Working-tree diff (an untracked file shows as added), or the index diff with `staged`. GIT_DIFF_TOO_LARGE (shared/git-diff.ts) when it is too large to show. */
  'git:diff': (cwd: string, filePath?: string, staged?: boolean) => string
  'git:log': (cwd: string, count?: number) => GitLogEntry[]
  'git:log-page': (cwd: string, options?: GitLogPageOptions) => GitLogPage
  'git:file-log': (cwd: string, options?: GitLogPageOptions) => GitLogPage
  'git:diff-commits': (cwd: string, commitA: string, commitB: string) => { diff: string; filesChanged: number }
  'git:blame': (cwd: string, filePath: string) => GitBlameEntry[]
  'git:show': (cwd: string, hash: string) => GitShowResult | null
  'git:branches': (cwd: string) => GitBranch[]
  'git:file-diff': (cwd: string, filePath: string) => GitDiffHunk[]
  'git:diff-file': (cwd: string, filePath: string) => GitDiffHunk[]
  'git:stash-list': (cwd: string) => GitStashEntry[]
  'git:stash-show': (cwd: string, index: number) => GitStashDetails | null
  'git:merge-status': (cwd: string) => { merging: boolean; picking: GitPickKind | null }
  'git:rebase-status': (cwd: string) => GitRebaseStatus
  'git:conflict-files': (cwd: string) => string[]
  'git:tags': (cwd: string) => GitTag[]
  'git:remotes': (cwd: string) => GitRemote[]
  'git:worktree-list': (cwd: string) => GitWorktree[]
  'git:submodule-status': (cwd: string) => GitSubmodule[]
  'git:check-ignored': (cwd: string, filePaths: string[]) => string[]
  'git:config-get': (cwd: string, key: string, scope?: GitConfigScope) => GitConfigGetResult

  // Git — mutations (reject with git's stderr when the command fails)
  'git:stage': (cwd: string, filePath: string) => boolean
  'git:unstage': (cwd: string, filePath: string, origPath?: string) => boolean
  'git:stage-all': (cwd: string) => boolean
  'git:unstage-all': (cwd: string) => boolean
  'git:discard': (cwd: string, filePath: string) => boolean
  'git:commit': (cwd: string, message: string, amend?: boolean) => boolean
  /** With `track` (a remote-tracking ref such as 'origin/feature'), creates local `branch` from it, tracking it. */
  'git:checkout': (cwd: string, branch: string, track?: string) => string
  'git:create-branch': (cwd: string, branchName: string) => string
  /** No `remote` pushes to the configured upstream; `setUpstream` records remote/branch as it. */
  'git:push': (cwd: string, remote?: string, branch?: string, force?: boolean, setUpstream?: boolean) => string
  /** No `remote` pulls from the configured upstream. */
  'git:pull': (cwd: string, remote?: string, branch?: string) => string
  'git:fetch': (cwd: string) => string
  'git:stash': (cwd: string) => string
  /** `hash`, the listed stash's, makes these refuse when the index names another stash by now. */
  'git:stash-pop': (cwd: string, index?: number, hash?: string) => string
  'git:stash-drop': (cwd: string, index: number, hash?: string) => string
  'git:stash-apply': (cwd: string, index: number, options?: GitStashApplyOptions) => string
  'git:stash-save': (cwd: string, messageOrOptions?: string | GitStashSaveOptions) => string
  'git:stash-clear': (cwd: string) => string
  'git:stash-branch': (cwd: string, index: number, branchName: string) => string
  /** `ref` is a full ref (`refs/heads/x`, `refs/remotes/origin/x`): a bare name may also be a tag's. */
  'git:merge': (cwd: string, ref: string) => string
  'git:merge-abort': (cwd: string) => string
  'git:delete-branch': (cwd: string, branchName: string) => string
  /** `applied` is false when the branch already has the commit's change. */
  'git:cherry-pick': (cwd: string, commitHash: string, options?: GitSequencerOptions) => { applied: boolean }
  /** `committed` is false when nothing was left to commit; the operation is over either way. */
  'git:pick-continue': (cwd: string, kind: GitPickKind) => { committed: boolean }
  'git:pick-abort': (cwd: string, kind: GitPickKind) => string

  // Git — mutations reporting through a result envelope
  'git:revert': (cwd: string, commitHash: string, options?: GitSequencerOptions) => GitCommandResult
  'git:commit-amend': (cwd: string, message?: string) => GitCommandResult
  'git:reset': (cwd: string, mode: GitResetMode, ref?: string) => GitCommandResult
  'git:clean': (cwd: string, options?: GitCleanOptions) => GitCleanResult
  'git:create-tag': (cwd: string, tagName: string, message?: string, commitHash?: string, force?: boolean) => OperationResult
  'git:delete-tag': (cwd: string, tagName: string) => OperationResult
  'git:add-remote': (cwd: string, name: string, url: string) => OperationResult
  'git:remove-remote': (cwd: string, name: string) => OperationResult
  'git:config-set': (cwd: string, key: string, value: string, scope?: Exclude<GitConfigScope, 'system'>) => OperationResult

  // Terminal
  'term:create': (id: string, shellOptions?: TerminalShellOptions, size?: TerminalSize) => OperationResult

  // Settings
  'settings:get': () => AppSettings
  'settings:set': (settings: Partial<AppSettings>) => AppSettings

  // Workspace settings
  'workspace:read-settings': (rootPath: string) => WorkspaceSettingsReadResult
  'workspace:write-settings': (rootPath: string, settings: WorkspaceSettingsFile) => OperationResult

  // AI assistant
  'omo:start': () => void
  'omo:stop': () => void
  'omo:set-api-keys': (keys: ApiKeyPatch) => ApiKeyUpdateResult
  'omo:get-api-key-status': () => ApiKeyStatus
  'omo:set-prompts': (prompts: OmoPrompts) => OperationResult
  'ai:complete': (request: InlineCompletionRequest) => InlineCompletionResult
  'ai:edit': (request: InlineEditRequest) => InlineEditResult

  // Client-data protection (electron/ipc/privacy.ts)
  'privacy:get-settings': () => PrivacySettings
  'privacy:set-settings': (settings: PrivacySettings) => PrivacySettings
  'privacy:recent-transmissions': (limit: number) => AiTransmissionRecord[]
  'privacy:preview': (text: string) => PiiPreview

  // Statute lookups (electron/ipc/law.ts)
  'law:get-key-status': () => LawKeyStatus
  'law:set-key': (oc: string | null) => LawKeyUpdateResult
  'law:search': (query: string) => LawLookupResult<LawSummary[]>
  'law:article': (request: LawArticleRequest) => LawLookupResult<LawArticle>

  // Tasks
  'task:list-scripts': (cwd: string) => TaskScript[]

  // App
  'app:get-info': () => AppInfo
}

/** Fire-and-forget channels: renderer `send` ↔ main `on`. */
export interface IpcSendContract {
  'fs:watch-start': (dirPath: string) => void
  'fs:watch-stop': () => void
  /**
   * Sent by the preload (never by page code) with the real path of something
   * the user dropped onto the window, so that one item can be opened.
   */
  'fs:grant-dropped-path': (itemPath: string) => void
  'term:write': (id: string, data: string) => void
  'term:resize': (id: string, cols: number, rows: number) => void
  'term:kill': (id: string) => void
  /** The view has written this many characters of the shell's output (flow control). */
  'term:ack': (id: string, charCount: number) => void
  'omo:send': (message: OmoBridgeMessage) => void
  'win:minimize': () => void
  'win:maximize': () => void
  'win:close': () => void
  /** Reload the page; with unsaved edits the main process asks first. */
  'win:reload': () => void
}

/** Push channels: main `webContents.send` ↔ renderer `on`. */
export interface IpcEventContract {
  'fs:change': (kind: FsChangeKind, filePath: string) => void
  'fs:external-change': (change: ExternalFileChange) => void
  'file:watch-event': (event: FileWatchEventPayload) => void
  'term:data': (id: string, data: string) => void
  /** The shell behind a terminal exited on its own (not sent for term:kill). */
  'term:exit': (id: string, exitCode: number) => void
  'omo:message': (event: OmoEvent) => void

  // Menu / OS integration. Each native menu item's event runs the renderer
  // command of the same name (src/commands/nativeMenu.ts).
  'app:open-file': (filePath: string) => void
  'app:open-folder': (folderPath: string) => void
  'app:open-about': () => void
  'app:new-file': () => void
  'app:save': () => void
  'app:save-as': () => void
  'app:save-all': () => void
  'app:close-editor': () => void
  'app:open-settings': () => void
  'app:find': () => void
  'app:replace': () => void
  'app:find-in-files': () => void
  'app:command-palette': () => void
  'app:toggle-sidebar': (panel?: string) => void
  'app:toggle-panel': () => void
  'app:quick-open': () => void
  'app:go-to-symbol': () => void
  'app:go-to-line': () => void
  'app:go-to-definition': () => void
  'app:peek-definition': () => void
  'app:run-task': () => void
  'app:run-build-task': () => void
  'app:new-terminal': () => void
  'app:split-terminal': () => void
  'app:show-keybindings': () => void
  /**
   * The user chose Save when closing or reloading the window with unsaved
   * edits: save them, then do `then` (the unload the save interrupted).
   */
  'app:save-and-close': (then: 'close' | 'reload') => void
}

// ---------------------------------------------------------------------------
// Derived helper types
// ---------------------------------------------------------------------------

export type IpcInvokeChannel = keyof IpcInvokeContract
export type IpcInvokeArgs<C extends IpcInvokeChannel> = Parameters<IpcInvokeContract[C]>
export type IpcInvokeResult<C extends IpcInvokeChannel> = ReturnType<IpcInvokeContract[C]>

export type IpcSendChannel = keyof IpcSendContract
export type IpcSendArgs<C extends IpcSendChannel> = Parameters<IpcSendContract[C]>

export type IpcEventChannel = keyof IpcEventContract
export type IpcEventArgs<C extends IpcEventChannel> = Parameters<IpcEventContract[C]>

export type IpcChannel = IpcInvokeChannel | IpcSendChannel | IpcEventChannel
