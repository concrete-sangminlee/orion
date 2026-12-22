/**
 * Orion CLI - Shared Utilities
 * Config management, formatting helpers, git runner, file utilities
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execSync, execFileSync } from 'child_process';
import chalk from 'chalk';
import ora, { type Ora } from 'ora';

// ─── Config Management ──────────────────────────────────────────────────────

const CONFIG_DIR = path.join(os.homedir(), '.orion');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

export interface OrionConfig {
  provider?: 'anthropic' | 'openai' | 'ollama';
  model?: string;
  anthropicApiKey?: string;
  openaiApiKey?: string;
  ollamaHost?: string;
  theme?: 'dark' | 'light';
  maxTokens?: number;
  temperature?: number;
}

// No default provider or model: an unset provider is auto-detected, and a
// model applies only to the provider it was chosen for. A default written
// back into config.json would look like the user's choice.
const DEFAULT_CONFIG: OrionConfig = {
  ollamaHost: 'http://localhost:11434',
  theme: 'dark',
  maxTokens: 4096,
  temperature: 0.7,
};

export function ensureConfigDir(): void {
  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  }
}

/**
 * The saved configuration over the defaults. A config file that exists but
 * cannot be used is an error: with the defaults instead, the chosen provider
 * was forgotten (code went to whichever cloud key was in the environment) and
 * the next write erased the saved keys.
 */
export function readConfig(): OrionConfig {
  ensureConfigDir();
  if (!fs.existsSync(CONFIG_FILE)) return { ...DEFAULT_CONFIG };

  let raw: string;
  try {
    raw = fs.readFileSync(CONFIG_FILE, 'utf-8').replace(/^\uFEFF/, '');
  } catch (err: any) {
    throw new Error(`Cannot read ${CONFIG_FILE} (${err.code ?? 'unknown error'}). Check its permissions.`, { cause: err });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // The parser's own message quotes the file, which may hold API keys.
    parsed = null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${CONFIG_FILE} is not valid JSON, so your settings cannot be used. Fix the file, or run \`orion config\` to set them again (the current file is kept as a backup).`);
  }
  return { ...DEFAULT_CONFIG, ...parsed };
}

/**
 * Copy a config file that readConfig cannot use next to it before it is
 * replaced: it may hold the only copy of the user's API keys. Returns the
 * backup's path, or null when the file is missing or fine.
 */
function backupUnusableConfig(): string | null {
  try {
    readConfig();
    return null;
  } catch {
    const backup = `${CONFIG_FILE}.${Date.now()}.bak`;
    fs.writeFileSync(backup, fs.readFileSync(CONFIG_FILE), { mode: 0o600, flag: 'wx' });
    return backup;
  }
}

/**
 * Write a file only its owner can read (it may hold API keys), atomically.
 * `mode` applies only when a file is created, so an existing file that other
 * users could read is tightened too.
 */
export function writePrivateFile(filePath: string, content: string): void {
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { encoding: 'utf-8', mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, filePath);
}

export function writeConfig(config: OrionConfig): void {
  ensureConfigDir();
  const backup = backupUnusableConfig();
  writePrivateFile(CONFIG_FILE, JSON.stringify(config, null, 2));
  if (backup) printInfo(`The previous, invalid config file was kept as ${backup}`);
}

export function getConfigPath(): string {
  return CONFIG_FILE;
}

// ─── Spinner Management ─────────────────────────────────────────────────────

let activeSpinner: Ora | null = null;

export function startSpinner(text: string): Ora {
  if (activeSpinner) {
    activeSpinner.stop();
  }
  activeSpinner = ora({
    text: chalk.dim(text),
    spinner: 'dots',
    color: 'magenta',
    prefixText: '  ',
    // ora divides by the terminal width (`columns ?? 80`). A pseudo-terminal
    // that reports 0 columns made it clear Infinity lines: the process spun
    // writing escape codes and grew by gigabytes. Animate only with a width.
    isEnabled: Boolean(process.stderr.isTTY && process.stderr.columns),
  }).start();
  return activeSpinner;
}

export function stopSpinner(spinner?: Ora, text?: string, success = true): void {
  const s = spinner || activeSpinner;
  if (s) {
    if (text) {
      success
        ? s.succeed(chalk.hex('#22C55E')(text))
        : s.fail(chalk.hex('#EF4444')(text));
    } else {
      s.stop();
    }
    if (s === activeSpinner) activeSpinner = null;
  }
}

// ─── Color Formatting Helpers ────────────────────────────────────────────────

export const colors = {
  // Semantic colors
  primary: chalk.hex('#7C5CFC'),
  secondary: chalk.hex('#38BDF8'),
  success: chalk.hex('#22C55E'),
  warning: chalk.hex('#F59E0B'),
  error: chalk.hex('#EF4444'),
  info: chalk.hex('#3B82F6'),
  dim: chalk.dim,

  // Text roles
  user: chalk.cyan.bold,
  ai: chalk.green,
  code: chalk.yellow,
  file: chalk.hex('#38BDF8').underline,
  command: chalk.hex('#C084FC'),
  label: chalk.hex('#7C5CFC').bold,
  muted: chalk.gray,

  // Severity
  severityError: chalk.bgRed.white.bold,
  severityWarning: chalk.bgYellow.black.bold,
  severityInfo: chalk.bgBlue.white.bold,
};

export function printHeader(text: string): void {
  console.log();
  console.log(`  ${chalk.hex('#9B59B6')('\u2726')} ${colors.primary.bold(text)}`);
  console.log(`  ${colors.dim('\u2500'.repeat(Math.min((process.stdout.columns || 80) - 4, 60)))}`);
}

export function printDivider(): void {
  console.log(`  ${colors.dim('\u2500'.repeat(Math.min((process.stdout.columns || 80) - 4, 60)))}`);
}

export function printKeyValue(key: string, value: string): void {
  console.log(`  ${colors.label(key + ':')} ${value}`);
}

export function printSuccess(text: string): void {
  console.log(`  ${chalk.hex('#22C55E')('\u2713')} ${text}`);
}

export function printError(text: string): void {
  console.log(`  ${chalk.hex('#EF4444')('\u2717')} ${text}`);
}

export function printWarning(text: string): void {
  console.log(`  ${chalk.hex('#F59E0B')('!')} ${text}`);
}

export function printInfo(text: string): void {
  console.log(`  ${chalk.hex('#38BDF8')('i')} ${text}`);
}

// ─── Premium Banner ──────────────────────────────────────────────────────────

export function printBanner(): void {
  const star = chalk.hex('#9B59B6');
  const violet = chalk.hex('#7C5CFC');
  const lavender = chalk.hex('#8B5CF6');
  const dm = chalk.dim;

  const platform = process.platform === 'win32' ? 'Windows'
    : process.platform === 'darwin' ? 'macOS'
    : 'Linux';

  console.log();
  console.log(`  ${star('\u2726')}  ${violet.bold('O R I O N')}`);
  console.log(`  ${dm('\u00B7')}  ${lavender('AI-Powered Coding Assistant')}`);
  console.log(`  ${dm('\u00B7')}  ${dm('v2.2.0 \u00B7 ' + platform)}`);
  console.log(`  ${dm('\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578\u2578')}`);
  console.log();
}

// ─── Git Command Runner ──────────────────────────────────────────────────────

/**
 * Runs `git` with the given args. Each arg is passed as a separate argv entry —
 * the args are NOT interpreted by a shell, so values containing spaces, quotes,
 * or shell metacharacters (`;`, `|`, `&`, backticks, `$()`) are treated literally
 * and cannot inject commands.
 */
export function runGitCommand(...args: string[]): string {
  try {
    return execFileSync('git', args, {
      encoding: 'utf-8',
      maxBuffer: 10 * 1024 * 1024,
      cwd: process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (err: any) {
    if (err.stderr) {
      throw new Error(`Git error: ${err.stderr.toString().trim()}`, { cause: err });
    }
    throw err;
  }
}

/**
 * A ref the user typed, for use as a git argument. git reads one that starts
 * with `-` as an option (`--output=x` writes a file); no ref can start so.
 */
export function checkGitRef(ref: string): string {
  if (ref.startsWith('-')) {
    throw new Error(`"${ref}" is not a valid git ref: a ref cannot start with "-".`);
  }
  return ref;
}

export function isGitRepo(): boolean {
  try {
    runGitCommand('rev-parse', '--is-inside-work-tree');
    return true;
  } catch {
    return false;
  }
}

/** False in a repository that has no commits yet (HEAD does not resolve). */
export function hasCommits(): boolean {
  try {
    runGitCommand('rev-parse', '--verify', '--quiet', 'HEAD');
    return true;
  } catch {
    return false;
  }
}

export function getStagedDiff(): string {
  return runGitCommand('diff', '--cached');
}

export function getStagedFiles(): string[] {
  const output = runGitCommand('diff', '--cached', '--name-only');
  return output ? output.split(/\r?\n/).filter(Boolean) : [];
}

/**
 * Commits with `message`. With `paths`, only those paths are committed
 * (`git commit -- <paths>`); anything else already staged stays staged.
 */
export function commitWithMessage(message: string, paths?: string[]): string {
  // The message goes to git on stdin (`-F -`): a file in the shared temp
  // directory has a predictable name another local user could plant first.
  const pathArgs = paths && paths.length > 0 ? ['--', ...paths] : [];
  try {
    return execFileSync('git', ['commit', '-F', '-', ...pathArgs], {
      encoding: 'utf-8',
      input: message,
      maxBuffer: 10 * 1024 * 1024,
      cwd: process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (err: any) {
    if (err.stderr) {
      throw new Error(`Git error: ${err.stderr.toString().trim()}`, { cause: err });
    }
    throw err;
  }
}

// ─── File Utilities ──────────────────────────────────────────────────────────

const LANGUAGE_MAP: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.py': 'python',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
  '.c': 'c',
  '.cpp': 'cpp',
  '.h': 'c',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.rb': 'ruby',
  '.php': 'php',
  '.swift': 'swift',
  '.kt': 'kotlin',
  '.scala': 'scala',
  '.r': 'r',
  '.sql': 'sql',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'zsh',
  '.ps1': 'powershell',
  '.html': 'html',
  '.css': 'css',
  '.scss': 'scss',
  '.less': 'less',
  '.json': 'json',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.xml': 'xml',
  '.md': 'markdown',
  '.toml': 'toml',
  '.ini': 'ini',
  '.cfg': 'ini',
  '.env': 'env',
  '.dockerfile': 'dockerfile',
  '.vue': 'vue',
  '.svelte': 'svelte',
  '.lua': 'lua',
  '.dart': 'dart',
  '.ex': 'elixir',
  '.exs': 'elixir',
  '.erl': 'erlang',
  '.hs': 'haskell',
  '.ml': 'ocaml',
  '.clj': 'clojure',
  '.lisp': 'lisp',
};

export function detectLanguage(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (LANGUAGE_MAP[ext]) return LANGUAGE_MAP[ext];

  const basename = path.basename(filePath).toLowerCase();
  if (basename === 'dockerfile') return 'dockerfile';
  if (basename === 'makefile') return 'makefile';
  if (basename === '.gitignore') return 'gitignore';

  return 'text';
}

/**
 * Decodes a file that is about to be rewritten. A lossy decode (binary data,
 * Latin-1, UTF-16) would turn every undecodable byte into U+FFFD, and writing
 * the result back would corrupt the file, so such files are refused. A UTF-8
 * BOM is kept in the returned text (and so in what is written back).
 */
export function decodeUtf8Strict(buffer: Buffer, label: string): string {
  if (buffer.includes(0)) {
    throw new Error(`${label} looks like a binary file (it contains NUL bytes). Orion only rewrites UTF-8 text files.`);
  }
  const text = buffer.toString('utf-8');
  if (!Buffer.from(text, 'utf-8').equals(buffer)) {
    throw new Error(`${label} is not valid UTF-8 text, so rewriting it would corrupt it. Convert it to UTF-8 first.`);
  }
  return text;
}

export interface ReadFileOptions {
  /** The caller will write the file back: refuse binary and non-UTF-8 files. */
  strict?: boolean;
}

export function readFileContent(filePath: string, options: ReadFileOptions = {}): { content: string; language: string } {
  const resolvedPath = path.resolve(filePath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`File not found: ${resolvedPath}`);
  }

  const stat = fs.statSync(resolvedPath);
  if (stat.size > 1024 * 1024) {
    throw new Error(`File too large (${(stat.size / 1024 / 1024).toFixed(1)}MB). Max 1MB.`);
  }

  const buffer = fs.readFileSync(resolvedPath);
  const content = options.strict
    ? decodeUtf8Strict(buffer, path.basename(resolvedPath))
    : buffer.toString('utf-8');
  const language = detectLanguage(resolvedPath);
  return { content, language };
}

/**
 * Turns an AI reply that holds a whole file into the text to write.
 *
 * Removes a surrounding code fence and the blank lines around the code, and
 * nothing else: `.trim()` also took the indentation off line 1 and the
 * trailing newline off the file. The original file's line endings (the more
 * common kind, as models answer with LF whatever they were sent), its final
 * newline and its UTF-8 BOM are then restored. With `original` null (a new file), the result
 * ends with a newline. Returns '' when the reply holds no code.
 */
export function cleanAIFileOutput(raw: string, original: string | null): string {
  let lines = raw.replace(/^\uFEFF/, '').split('\n');
  const isBlank = (line: string | undefined) => line !== undefined && line.trim() === '';
  const dropBlankEdges = () => {
    while (lines.length > 0 && isBlank(lines[0])) lines.shift();
    while (lines.length > 0 && isBlank(lines[lines.length - 1])) lines.pop();
  };

  dropBlankEdges();
  if (lines.length > 0 && /^\s*```[\w+#.-]*\s*$/.test(lines[0])) {
    lines.shift();
    if (lines.length > 0 && /^\s*```\s*$/.test(lines[lines.length - 1])) lines.pop();
    dropBlankEdges();
  }
  lines = lines.map((line, i) => (i === lines.length - 1 ? line.replace(/\r$/, '') : line));

  const body = lines.join('\n');
  if (!body.trim()) return '';

  if (original === null) return `${body}\n`;

  const crlf = original.split('\r\n').length - 1;
  const lf = original.split('\n').length - 1 - crlf;
  const eol = crlf > lf ? '\r\n' : '\n';
  let result = crlf + lf > 0 ? body.replace(/\r?\n/g, eol) : body;
  if (original.endsWith('\n')) result += eol;
  if (original.startsWith('\uFEFF')) result = `\uFEFF${result}`;
  return result;
}

export function writeFileContent(filePath: string, content: string): void {
  const resolvedPath = path.resolve(filePath);
  const dir = path.dirname(resolvedPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(resolvedPath, content, 'utf-8');
}

export function fileExists(filePath: string): boolean {
  return fs.existsSync(path.resolve(filePath));
}

// ─── Shell Command Runner ────────────────────────────────────────────────

/**
 * Run a shell command and capture its output.
 * Returns exit code, stdout, and stderr.
 */
export function runShellCommand(cmd: string): { exitCode: number; stdout: string; stderr: string } {
  try {
    const stdout = execSync(cmd, {
      encoding: 'utf-8',
      maxBuffer: 10 * 1024 * 1024,
      cwd: process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { exitCode: 0, stdout: stdout.trim(), stderr: '' };
  } catch (err: any) {
    return {
      exitCode: err.status ?? 1,
      stdout: (err.stdout || '').toString().trim(),
      stderr: (err.stderr || '').toString().trim(),
    };
  }
}

// ─── Test Command Detection ─────────────────────────────────────────────────

/**
 * Auto-detect the project's test command.
 * Checks package.json scripts, then common test runners (pytest, cargo test, go test).
 * Returns the test command string or null if none found.
 */
export function detectTestCommand(): string | null {
  const cwd = process.cwd();

  // 1. Check package.json for "test" script
  const pkgPath = path.join(cwd, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      if (pkg.scripts?.test && pkg.scripts.test !== 'echo "Error: no test specified" && exit 1') {
        return 'npm test';
      }
    } catch { /* ignore parse errors */ }
  }

  // 2. Check for Python test runners
  const pytestCfg = ['pytest.ini', 'pyproject.toml', 'setup.cfg'];
  for (const cfg of pytestCfg) {
    if (fs.existsSync(path.join(cwd, cfg))) {
      // Check if pytest is likely configured
      if (cfg === 'pyproject.toml') {
        try {
          const content = fs.readFileSync(path.join(cwd, cfg), 'utf-8');
          if (content.includes('[tool.pytest') || content.includes('pytest')) {
            return 'pytest';
          }
        } catch { /* ignore */ }
      } else {
        return 'pytest';
      }
    }
  }
  if (fs.existsSync(path.join(cwd, 'requirements.txt'))) {
    try {
      const reqs = fs.readFileSync(path.join(cwd, 'requirements.txt'), 'utf-8');
      if (reqs.includes('pytest')) {
        return 'pytest';
      }
    } catch { /* ignore */ }
  }

  // 3. Check for Rust (Cargo.toml)
  if (fs.existsSync(path.join(cwd, 'Cargo.toml'))) {
    return 'cargo test';
  }

  // 4. Check for Go (go.mod)
  if (fs.existsSync(path.join(cwd, 'go.mod'))) {
    return 'go test ./...';
  }

  // 5. Check for Java (pom.xml / build.gradle)
  if (fs.existsSync(path.join(cwd, 'pom.xml'))) {
    return 'mvn test';
  }
  if (fs.existsSync(path.join(cwd, 'build.gradle')) || fs.existsSync(path.join(cwd, 'build.gradle.kts'))) {
    return 'gradle test';
  }

  return null;
}

// ─── Git Auto-Commit Helper ─────────────────────────────────────────────────

/**
 * Stage a file and commit only that file with a message prefixed by
 * "ai(orion): ". Other staged changes are left staged and uncommitted.
 * Returns the commit hash or throws on failure.
 */
export function gitAutoCommit(filePath: string, description: string): string {
  const resolvedPath = path.resolve(filePath);
  runGitCommand('add', resolvedPath);
  const message = `ai(orion): ${description}`;
  return commitWithMessage(message, [resolvedPath]);
}

// ─── Diff Formatting ─────────────────────────────────────────────────────────

export function formatDiff(original: string, modified: string): string {
  const origLines = original.split(/\r?\n/);
  const modLines = modified.split(/\r?\n/);
  const output: string[] = [];
  const green = chalk.hex('#22C55E');
  const red = chalk.hex('#EF4444');
  const dm = chalk.dim;

  const maxLines = Math.max(origLines.length, modLines.length);

  for (let i = 0; i < maxLines; i++) {
    const origLine = origLines[i];
    const modLine = modLines[i];

    if (origLine === undefined && modLine !== undefined) {
      output.push('  ' + green('+ ' + modLine));
    } else if (origLine !== undefined && modLine === undefined) {
      output.push('  ' + red('- ' + origLine));
    } else if (origLine !== modLine) {
      output.push('  ' + red('- ' + origLine));
      output.push('  ' + green('+ ' + modLine));
    } else {
      output.push('  ' + dm('  ' + origLine));
    }
  }

  return output.join('\n');
}

// ─── Prompt Helpers ──────────────────────────────────────────────────────────

export function getCurrentDirectoryContext(): string {
  const cwd = process.cwd();
  const projectName = path.basename(cwd);
  let context = `Current directory: ${cwd}\nProject: ${projectName}\n`;

  // Check for package.json
  const pkgPath = path.join(cwd, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      context += `Package: ${pkg.name || 'unknown'} v${pkg.version || '0.0.0'}\n`;
      if (pkg.description) context += `Description: ${pkg.description}\n`;
    } catch { /* ignore */ }
  }

  // Check for common config files
  const configs = ['tsconfig.json', '.eslintrc', 'vite.config.ts', 'webpack.config.js', 'Cargo.toml', 'go.mod', 'requirements.txt'];
  const found = configs.filter(c => fs.existsSync(path.join(cwd, c)));
  if (found.length > 0) {
    context += `Config files: ${found.join(', ')}\n`;
  }

  return context;
}

export function maskApiKey(key: string): string {
  if (!key || key.length < 8) return '****';
  return key.substring(0, 4) + '****' + key.substring(key.length - 4);
}

// ─── Project Context (Memory) ────────────────────────────────────────────────

/** `src/*.{ts,tsx}` => `src/*.ts`, `src/*.tsx`. Braces without a comma are literal, as in a shell. */
function expandBraces(pattern: string): string[] {
  // The innermost group first, so nested groups expand too.
  const group = pattern.match(/\{([^{}]*,[^{}]*)\}/);
  if (!group || group.index === undefined) return [pattern];
  const before = pattern.slice(0, group.index);
  const after = pattern.slice(group.index + group[0].length);
  return group[1].split(',').flatMap(option => expandBraces(before + option + after));
}

/**
 * Simple glob-pattern matcher supporting *, **, ? and {a,b}.
 * Converts a glob pattern into a RegExp and tests the input string.
 */
export function matchGlob(pattern: string, filePath: string): boolean {
  // Normalize separators to forward slashes for matching
  const normalizedPath = filePath.replace(/\\/g, '/');
  const alternatives = expandBraces(pattern.replace(/\\/g, '/'));
  if (alternatives.length > 1) return alternatives.some(alternative => matchGlob(alternative, filePath));
  const normalizedPattern = alternatives[0];

  // Escape regex special chars except our wildcards
  const regexStr = normalizedPattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0001')      // placeholder for **/
    .replace(/\*\*/g, '\u0000')        // placeholder for **
    .replace(/\*/g, '[^/]*')           // * matches within a single segment
    .replace(/\?/g, '[^/]')           // ? matches single non-separator char
    .replace(/\u0001/g, '(?:.*/)?')    // **/ matches zero or more directories (src/**/*.ts matches src/a.ts)
    .replace(/\u0000/g, '.*');         // ** matches across separators

  // If pattern has no path separators, match against basename only
  if (!normalizedPattern.includes('/')) {
    const basename = normalizedPath.split('/').pop() || '';
    return new RegExp(`^${regexStr}$`).test(basename);
  }

  return new RegExp(`^${regexStr}$`).test(normalizedPath);
}

/**
 * Parse YAML-like frontmatter from a markdown string.
 * Returns the parsed key-value pairs and the body content after the frontmatter.
 */
function parseFrontmatter(content: string): { meta: Record<string, string>; body: string } {
  const meta: Record<string, string> = {};
  const fmMatch = content.match(/^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/);
  if (!fmMatch) {
    return { meta, body: content };
  }

  const fmBlock = fmMatch[1];
  const body = fmMatch[2];

  for (const line of fmBlock.split('\n')) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.substring(0, colonIdx).trim();
    let value = line.substring(colonIdx + 1).trim();
    // Strip surrounding quotes
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    meta[key] = value;
  }

  return { meta, body };
}

/**
 * Loads project context from hierarchical context files (like Claude Code's CLAUDE.md).
 *
 * These sources are merged in order:
 *   1. Global:   ~/.orion/global-context.md   (user-wide rules)
 *   2. Project:  .orion/context.md            (walks up ancestor directories)
 *   3. Local:    .orion/rules/*.md            (path-scoped rules, glob matching)
 *   4. Patterns: .orion/patterns.md           (written by `orion learn`)
 *   5. Files:    .orion/context-files.json    (added with `orion context add`)
 *
 * Patterns and context files are read only from inside the current project
 * directory (a `..` path or a symlink that leads out of it is skipped), missing
 * files are skipped, and each file and their sum are capped so one huge file
 * cannot blow up the prompt.
 *
 * @param currentFilePath - Optional path of the file currently being worked on.
 *                          When provided, only rules whose glob matches this path
 *                          are injected.
 * @param options.attachments - Set to false to leave out patterns and context
 *                          files (4 and 5), e.g. to count them separately.
 * Returns the combined context string, ready to inject into system prompts.
 */
export function loadProjectContext(currentFilePath?: string, options: { attachments?: boolean } = {}): string {
  const sections: string[] = [];

  // ── 1. Global context ─────────────────────────────────────────────────
  const globalCtx = path.join(os.homedir(), '.orion', 'global-context.md');
  if (fs.existsSync(globalCtx)) {
    try {
      const content = fs.readFileSync(globalCtx, 'utf-8').trim();
      if (content) {
        sections.push(`## [Global Context] (~/.orion/global-context.md)\n\n${content}`);
      }
    } catch { /* skip unreadable */ }
  }

  // ── 2. Project context (walk up ancestor directories) ─────────────────
  const cwd = process.cwd();
  const root = path.parse(cwd).root;
  let dir = cwd;
  const visited = new Set<string>();

  while (dir && dir !== root && !visited.has(dir)) {
    visited.add(dir);
    const ctxFile = path.join(dir, '.orion', 'context.md');
    if (fs.existsSync(ctxFile)) {
      try {
        const content = fs.readFileSync(ctxFile, 'utf-8').trim();
        if (content) {
          const relDir = path.relative(cwd, dir) || '.';
          sections.push(`## [Project Context] (${relDir}/.orion/context.md)\n\n${content}`);
        }
      } catch { /* skip unreadable */ }
    }
    dir = path.dirname(dir);
  }

  // ── 3. Local rules (.orion/rules/*.md with glob matching) ─────────────
  const rulesDir = path.join(cwd, '.orion', 'rules');
  if (fs.existsSync(rulesDir)) {
    try {
      const ruleFiles = fs.readdirSync(rulesDir).filter(f => f.endsWith('.md')).sort();
      for (const ruleFile of ruleFiles) {
        const rulePath = path.join(rulesDir, ruleFile);
        try {
          const raw = fs.readFileSync(rulePath, 'utf-8');
          const { meta, body } = parseFrontmatter(raw);
          const globPattern = meta.glob || meta.pattern;

          // If there is a glob and a current file, only include matching rules
          if (globPattern && currentFilePath) {
            if (!matchGlob(globPattern, currentFilePath)) {
              continue; // skip non-matching rule
            }
          }

          // If there is a glob but no current file context, still include (general prompt)
          const desc = meta.description ? ` - ${meta.description}` : '';
          const globInfo = globPattern ? ` [glob: ${globPattern}]` : '';
          const header = `## [Rule] ${ruleFile}${globInfo}${desc}`;
          const bodyTrimmed = body.trim();
          if (bodyTrimmed) {
            sections.push(`${header}\n\n${bodyTrimmed}`);
          }
        } catch { /* skip unreadable rule */ }
      }
    } catch { /* skip unreadable directory */ }
  }

  // ── 4 & 5. Learned patterns and files added with `orion context add` ──
  if (options.attachments !== false) {
    const MAX_FILE_BYTES = 32 * 1024;
    const MAX_TOTAL_BYTES = 128 * 1024;
    let budget = MAX_TOTAL_BYTES;
    const included = new Set<string>();
    const omitted: string[] = [];
    let projectRoot: string | undefined;
    try { projectRoot = fs.realpathSync(cwd); } catch { /* cwd unreadable: skip attachments */ }

    // Reads up to `limit` bytes of `relPath` if it is a regular text file whose
    // real path (symlinks resolved) lies inside the project; otherwise null.
    const readInsideProject = (relPath: string, limit: number): { text: string; size: number } | null => {
      if (!projectRoot) return null;
      let realPath: string;
      try { realPath = fs.realpathSync(path.resolve(cwd, relPath)); } catch { return null; }
      const rel = path.relative(projectRoot, realPath);
      if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return null;
      if (included.has(realPath)) return null;
      try {
        const stat = fs.statSync(realPath);
        if (!stat.isFile()) return null;
        const buf = Buffer.alloc(Math.min(stat.size, limit));
        const fd = fs.openSync(realPath, 'r');
        let bytesRead = 0;
        try { bytesRead = fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); }
        const bytes = buf.subarray(0, bytesRead);
        if (bytes.includes(0)) return null; // binary
        included.add(realPath);
        let text = bytes.toString('utf-8');
        if (stat.size > bytesRead) text = text.replace(/�$/, ''); // cut mid-character
        return { text, size: stat.size };
      } catch {
        return null;
      }
    };

    const truncationNote = (shown: number, size: number) =>
      size > shown ? `\n\n[... truncated: showing the first ${shown} of ${size} bytes]` : '';

    const patterns = readInsideProject(path.join('.orion', 'patterns.md'), Math.min(MAX_FILE_BYTES, budget));
    if (patterns && patterns.text.trim()) {
      const shown = Buffer.byteLength(patterns.text, 'utf-8');
      budget -= shown;
      sections.push(`## [Patterns] (.orion/patterns.md)\n\n${patterns.text.trim()}${truncationNote(shown, patterns.size)}`);
    }

    let listed: unknown[] = [];
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(cwd, '.orion', 'context-files.json'), 'utf-8'));
      if (Array.isArray(parsed?.files)) listed = parsed.files;
    } catch { /* no context files */ }

    for (const entry of listed) {
      if (typeof entry !== 'string' || !entry.trim()) continue;
      if (budget <= 0) {
        omitted.push(entry);
        continue;
      }
      const file = readInsideProject(entry, Math.min(MAX_FILE_BYTES, budget));
      if (!file || !file.text.trim()) continue;
      const shown = Buffer.byteLength(file.text, 'utf-8');
      budget -= shown;
      const lang = detectLanguage(entry);
      sections.push(
        `## [Context File] ${entry}\n\n\`\`\`${lang === 'text' ? '' : lang}\n${file.text}\n\`\`\`${truncationNote(shown, file.size)}`
      );
    }

    if (omitted.length > 0) {
      sections.push(`## [Context Files Omitted]\n\nThe context size limit was reached; not included: ${omitted.join(', ')}`);
    }
  }

  if (sections.length === 0) {
    return '';
  }

  return sections.join('\n\n---\n\n') + '\n';
}

// ─── Chat History Management ─────────────────────────────────────────────────

const HISTORY_DIR = path.join(CONFIG_DIR, 'history');

export function ensureHistoryDir(): void {
  if (!fs.existsSync(HISTORY_DIR)) {
    fs.mkdirSync(HISTORY_DIR, { recursive: true });
  }
}

export function getHistoryDir(): string {
  return HISTORY_DIR;
}

export interface ChatSession {
  id: string;
  timestamp: string;
  provider: string;
  model: string;
  messageCount: number;
  messages: Array<{ role: string; content: string }>;
  preview: string;
}

export function saveChatSession(session: ChatSession): string {
  ensureHistoryDir();
  const filename = `${session.id}.json`;
  const filepath = path.join(HISTORY_DIR, filename);
  fs.writeFileSync(filepath, JSON.stringify(session, null, 2), 'utf-8');
  return filepath;
}

export function loadChatSession(id: string): ChatSession | null {
  ensureHistoryDir();
  const filepath = path.join(HISTORY_DIR, `${id}.json`);
  if (!fs.existsSync(filepath)) return null;
  try {
    const raw = fs.readFileSync(filepath, 'utf-8');
    return JSON.parse(raw) as ChatSession;
  } catch {
    return null;
  }
}

export function listChatSessions(): ChatSession[] {
  ensureHistoryDir();
  try {
    const files = fs.readdirSync(HISTORY_DIR)
      .filter(f => f.endsWith('.json'))
      .sort()
      .reverse();

    const sessions: ChatSession[] = [];
    for (const file of files.slice(0, 20)) {
      try {
        const raw = fs.readFileSync(path.join(HISTORY_DIR, file), 'utf-8');
        const session = JSON.parse(raw) as ChatSession;
        sessions.push(session);
      } catch { /* skip corrupt files */ }
    }
    return sessions;
  } catch {
    return [];
  }
}

// ─── Model Validation ────────────────────────────────────────────────────────

const KNOWN_MODELS: Record<string, string[]> = {
  anthropic: [
    'claude-fable-5-2',
    'claude-fable-5-1',
    'claude-opus-5-5',
    'claude-sonnet-5-5',
    'claude-haiku-5-5',
    'claude-fable-5',
    'claude-opus-5',
    'claude-sonnet-5',
    'claude-opus-4-8',
    'claude-opus-4-7',
    'claude-opus-4-6',
    'claude-sonnet-4-6',
    'claude-haiku-4-5',
    'claude-haiku-4-5-20251001',
  ],
  openai: [
    'gpt-4o',
    'gpt-4o-mini',
    'gpt-4-turbo',
    'gpt-4',
    'gpt-3.5-turbo',
    'o3',
    'o3-mini',
    'o1',
    'o1-mini',
  ],
  ollama: [
    'llama3.2',
    'llama3.1',
    'llama3',
    'codellama',
    'mistral',
    'mixtral',
    'phi3',
    'gemma2',
    'qwen2',
    'deepseek-coder',
  ],
};

export function validateModelName(model: string, provider?: string): { valid: boolean; suggestion?: string } {
  if (!model || !model.trim()) {
    return { valid: false, suggestion: 'Model name cannot be empty.' };
  }

  // If provider is specified, check against known models
  if (provider && KNOWN_MODELS[provider]) {
    const known = KNOWN_MODELS[provider];
    if (known.includes(model)) {
      return { valid: true };
    }
    // Find closest match
    const lower = model.toLowerCase();
    const match = known.find(m => m.toLowerCase().includes(lower) || lower.includes(m.toLowerCase()));
    if (match) {
      return { valid: true, suggestion: `Did you mean "${match}"?` };
    }
    // Allow unknown models (custom/fine-tuned) but warn
    return { valid: true, suggestion: `"${model}" is not a recognized ${provider} model. Proceeding anyway.` };
  }

  return { valid: true };
}

// ─── Usage Metrics Tracking ──────────────────────────────────────────────────

const METRICS_FILE = path.join(CONFIG_DIR, 'metrics.json');

interface MetricsData {
  firstUseDate: string;
  lastUseDate: string;
  sessionsCount: number;
  commandsRun: Record<string, number>;
  tokensUsed: Record<string, number>;
  filesEdited: number;
  filesReviewed: number;
  filesFixed: number;
}

function loadMetricsInternal(): MetricsData {
  const now = new Date().toISOString();
  const empty: MetricsData = {
    firstUseDate: now,
    lastUseDate: now,
    sessionsCount: 0,
    commandsRun: {},
    tokensUsed: {},
    filesEdited: 0,
    filesReviewed: 0,
    filesFixed: 0,
  };

  if (!fs.existsSync(METRICS_FILE)) return empty;

  try {
    const raw = fs.readFileSync(METRICS_FILE, 'utf-8');
    const data = JSON.parse(raw) as MetricsData;
    return {
      firstUseDate: data.firstUseDate || now,
      lastUseDate: data.lastUseDate || now,
      sessionsCount: data.sessionsCount || 0,
      commandsRun: data.commandsRun || {},
      tokensUsed: data.tokensUsed || {},
      filesEdited: data.filesEdited || 0,
      filesReviewed: data.filesReviewed || 0,
      filesFixed: data.filesFixed || 0,
    };
  } catch {
    return empty;
  }
}

function saveMetricsInternal(metrics: MetricsData): void {
  ensureConfigDir();
  fs.writeFileSync(METRICS_FILE, JSON.stringify(metrics, null, 2), 'utf-8');
}

/**
 * Track usage metrics for a command invocation.
 * Updates command counts, token usage, and timestamps.
 *
 * @param command - The command name (e.g., 'chat', 'review', 'fix')
 * @param tokens  - Optional token count consumed (attributed to the active provider)
 * @param fileOp  - Optional file operation type to increment ('edited' | 'reviewed' | 'fixed')
 *
 * Usage:
 *   trackUsage('chat');
 *   trackUsage('review', 1200);
 *   trackUsage('fix', 800, 'fixed');
 *   trackUsage('edit', 500, 'edited');
 */
export function trackUsage(
  command: string,
  tokens?: number,
  fileOp?: 'edited' | 'reviewed' | 'fixed'
): void {
  try {
    const metrics = loadMetricsInternal();
    const now = new Date().toISOString();

    // Update timestamps
    metrics.lastUseDate = now;

    // Increment command count
    metrics.commandsRun[command] = (metrics.commandsRun[command] || 0) + 1;

    // Track tokens if provided
    if (tokens && tokens > 0) {
      const config = readConfig();
      const provider = config.provider || 'ollama';
      metrics.tokensUsed[provider] = (metrics.tokensUsed[provider] || 0) + tokens;
    }

    // Track file operations
    if (fileOp === 'edited') metrics.filesEdited++;
    if (fileOp === 'reviewed') metrics.filesReviewed++;
    if (fileOp === 'fixed') metrics.filesFixed++;

    saveMetricsInternal(metrics);
  } catch {
    // Silently ignore metrics errors - never break the actual command
  }
}

/** Add tokens spent with `provider` to the metrics, without counting a command. */
export function trackTokens(provider: string, tokens: number): void {
  if (!(tokens > 0)) return;
  try {
    const metrics = loadMetricsInternal();
    metrics.tokensUsed[provider] = (metrics.tokensUsed[provider] || 0) + tokens;
    saveMetricsInternal(metrics);
  } catch {
    // Never break the command for metrics.
  }
}

/**
 * Increment the session count in metrics.
 * Call this when a new interactive session (chat, session resume) starts.
 */
export function trackSession(): void {
  try {
    const metrics = loadMetricsInternal();
    metrics.sessionsCount++;
    metrics.lastUseDate = new Date().toISOString();
    saveMetricsInternal(metrics);
  } catch {
    // Silently ignore metrics errors
  }
}

// ─── Cost Tracking Helper ────────────────────────────────────────────────────

const COSTS_FILE = path.join(CONFIG_DIR, 'costs.json');

interface CostEntry {
  timestamp: string;
  provider: string;
  model: string;
  command: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCost: number;
}

interface CostData {
  version: number;
  budget: number | null;
  entries: CostEntry[];
}

// Provider pricing per 1M tokens (USD). Anthropic rates are first-party API
// list prices (Claude Haiku 5.5: prompts up to 100K tokens).
const COST_PRICING: Record<string, { input: number; output: number }> = {
  'claude-fable-5-2':             { input: 8.00,  output: 40.00 },
  'claude-fable-5-1':             { input: 10.00, output: 50.00 },
  'claude-opus-5-5':              { input: 4.00,  output: 20.00 },
  'claude-sonnet-5-5':            { input: 2.00,  output: 10.00 },
  'claude-haiku-5-5':             { input: 0.10,  output: 0.50 },
  'claude-fable-5':               { input: 10.00, output: 50.00 },
  'claude-opus-5':                { input: 5.00,  output: 25.00 },
  'claude-sonnet-5':              { input: 2.00,  output: 10.00 },
  'claude-opus-4-8':              { input: 5.00,  output: 25.00 },
  'claude-opus-4-7':              { input: 5.00,  output: 25.00 },
  'claude-opus-4-6':              { input: 5.00,  output: 25.00 },
  'claude-sonnet-4-6':            { input: 3.00,  output: 15.00 },
  'claude-haiku-4-5':             { input: 1.00,  output: 5.00 },
  'claude-haiku-4-5-20251001':    { input: 1.00,  output: 5.00 },
  // Retired models, kept so historical cost entries still price correctly
  'claude-sonnet-4-20250514':     { input: 3.00,  output: 15.00 },
  'claude-opus-4-20250514':       { input: 15.00, output: 75.00 },
  'claude-3-5-sonnet-20241022':   { input: 3.00,  output: 15.00 },
  'claude-3-haiku-20240307':      { input: 0.25,  output: 1.25 },
  'gpt-4o':       { input: 2.50,  output: 10.00 },
  'gpt-4o-mini':  { input: 0.15,  output: 0.60 },
  'gpt-4-turbo':  { input: 10.00, output: 30.00 },
  'gpt-4':        { input: 30.00, output: 60.00 },
  'gpt-3.5-turbo':{ input: 0.50,  output: 1.50 },
  'o3':           { input: 10.00, output: 40.00 },
  'o3-mini':      { input: 1.10,  output: 4.40 },
};

const DEFAULT_COST_PRICING: Record<string, { input: number; output: number }> = {
  anthropic: { input: 3.00, output: 15.00 },
  openai:    { input: 2.50, output: 10.00 },
  ollama:    { input: 0.00, output: 0.00 },
};

/**
 * Track the cost of an AI call.
 * Appends an entry to ~/.orion/costs.json and checks budget limits.
 *
 * @param provider  - 'anthropic' | 'openai' | 'ollama'
 * @param model     - The model name (e.g., 'claude-opus-5-5')
 * @param inputTokens  - Estimated input token count
 * @param outputTokens - Estimated output token count
 * @param command   - The orion command that triggered this call (e.g., 'chat', 'review')
 */
export function trackCost(
  provider: string,
  model: string,
  inputTokens: number,
  outputTokens: number,
  command: string = 'unknown'
): void {
  try {
    ensureConfigDir();

    // Calculate cost
    let pricing = COST_PRICING[model];
    if (!pricing) pricing = DEFAULT_COST_PRICING[provider] || { input: 0, output: 0 };
    if (provider === 'ollama') pricing = { input: 0, output: 0 };

    const inputCost = (inputTokens / 1_000_000) * pricing.input;
    const outputCost = (outputTokens / 1_000_000) * pricing.output;
    const totalCost = inputCost + outputCost;

    // Load existing data
    let data: CostData = { version: 1, budget: null, entries: [] };
    if (fs.existsSync(COSTS_FILE)) {
      try {
        const raw = fs.readFileSync(COSTS_FILE, 'utf-8');
        data = JSON.parse(raw) as CostData;
        if (!Array.isArray(data.entries)) data.entries = [];
      } catch { /* use empty */ }
    }

    // Append entry
    data.entries.push({
      timestamp: new Date().toISOString(),
      provider,
      model,
      command,
      inputTokens,
      outputTokens,
      estimatedCost: totalCost,
    });

    // Save
    fs.writeFileSync(COSTS_FILE, JSON.stringify(data, null, 2), 'utf-8');

    // Budget check
    if (data.budget !== null && data.budget > 0) {
      const monthStart = new Date();
      monthStart.setDate(1);
      monthStart.setHours(0, 0, 0, 0);
      const monthStartStr = monthStart.toISOString();

      const monthTotal = data.entries
        .filter(e => e.timestamp >= monthStartStr)
        .reduce((sum, e) => sum + e.estimatedCost, 0);

      if (monthTotal >= data.budget) {
        console.error(
          chalk.yellow(`\n  ! Budget alert: Monthly spending ($${monthTotal.toFixed(4)}) has reached budget ($${data.budget.toFixed(2)})!\n`)
        );
      } else if (monthTotal >= data.budget * 0.8) {
        console.error(
          chalk.yellow(`\n  ! Budget warning: ${((monthTotal / data.budget) * 100).toFixed(0)}% of monthly budget used ($${monthTotal.toFixed(4)} / $${data.budget.toFixed(2)})\n`)
        );
      }
    }
  } catch {
    // Never break the actual command due to cost tracking errors
  }
}

/**
 * Estimate token count from text.
 * Rough heuristic: ~4 characters per token for English text.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}
