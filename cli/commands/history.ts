/**
 * Orion CLI - Global Command History
 * Track every orion command run in ~/.orion/command-history.json.
 * Show, search, and clear command history.
 *
 * Usage:
 *   orion history                          # Show recent command history
 *   orion history --clear                  # Clear all history
 *   orion history --search "review"        # Search history by keyword
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  colors,
  ensureConfigDir,
  writePrivateFile,
  printSuccess,
  printInfo,
} from '../utils.js';
import { isDryRun } from '../pipeline.js';
import {
  commandHeader,
  statusLine,
  divider,
  palette,
  table as uiTable,
  timeAgo,
} from '../ui.js';

// ─── Constants ──────────────────────────────────────────────────────────────

const HISTORY_FILE = path.join(os.homedir(), '.orion', 'command-history.json');
const MAX_ENTRIES = 1000;

// ─── Types ──────────────────────────────────────────────────────────────────

export interface HistoryEntry {
  timestamp: string;
  command: string;
  args: string[];
  exitCode: number;
}

// ─── Secret Masking ─────────────────────────────────────────────────────────

const MASK = '***';

/** Whether a flag, variable, query parameter or JSON key of this name holds a secret. */
function isSecretName(name: string): boolean {
  const words = name.replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return /(?:secret|password|passwd|passphrase|token|apikey|accesskey|privatekey|signature|credentials?)$/.test(words.join(''))
    || words.some(w => ['key', 'pass', 'pwd', 'auth', 'authorization', 'cookie', 'sig', 'jwt', 'session', 'sessionid', 'sid', 'code'].includes(w));
}

/** Masks secrets inside one argument: a URL, a command line or plain text. */
function maskText(text: string): string {
  let out = text
    // user:password@ in a URL
    .replace(/(:\/\/)[^\s/?#"']*@/g, `$1${MASK}@`)
    // "Authorization: ...", "X-Api-Key: ..." up to the closing quote
    .replace(/(?<![\w-])((?:proxy-)?authorization|(?:set-)?cookie|(?:[\w-]*-)?(?:api-?key|token|secret|key))(\s*:\s*)[^"'\r\n]+/gi, `$1$2${MASK}`)
    // "password": "..." in JSON
    .replace(/(["'])([\w.-]+)\1(\s*:\s*)("(?:\\.|[^"\\])*"|'[^']*'|[\w.+-]+)/g, (all, q, name, colon) => (isSecretName(name) ? `${q}${name}${q}${colon}"${MASK}"` : all))
    // ?access_token=..., API_KEY=..., --password=...
    .replace(/(?<![\w.-])([\w.-]+)=("[^"]*"|'[^']*'|[^\s&#"']+)/g, (all, name) => (isSecretName(name) ? `${name}=${MASK}` : all))
    // --password ..., -u user:password
    .replace(/(?<![\w-])(--?[\w-]+)(\s+)("[^"]*"|'[^']*'|[^\s"']+)/g, (all, flag, space, value) =>
      ((flag.startsWith('--') && isSecretName(flag)) || (/^(?:-u|--user|--proxy-user)$/.test(flag) && value.includes(':')) ? `${flag}${space}${MASK}` : all))
    // Tokens that are recognisable by themselves
    .replace(/\bBearer\s+[\w.~+/=-]+/gi, `Bearer ${MASK}`)
    .replace(/\b(?:sk-|sk_|rk_|gh[pousr]_|github_pat_|glpat-|xox[a-z]-|AKIA|AIza|npm_|eyJ)[\w.-]{12,}/g, MASK);
  // A request body or header inside a curl or http command line (an alias, `orion run`).
  if (/\b(?:curl|http|wget)\b/.test(out)) {
    out = out
      .replace(/(?<![\w-])(--data(?:-\w+)?|--header|--curl)(\s+|=)('[^']*'|"(?:\\.|[^"\\])*"|[^\s"']+)/g, `$1$2${MASK}`)
      // curl also takes the value of a short option without a space: -dfoo=bar, -uuser:password, -sSuuser:password
      .replace(/(?<![\w-])(-[dH])(\s+|=|(?=\S))((?:'[^']*'|"(?:\\.|[^"\\])*"|[^\s"'])+)/g, `$1$2${MASK}`)
      .replace(/(?<![\w-])(-[a-zA-Z0-9]*?u\s*)(?![^\s"':]+:\/\/)("[^"]*:[^"]*"|'[^']*:[^']*'|[^\s"':]+:(?:"[^"]*"|'[^']*'|[^\s"'])+)/g, `$1${MASK}`);
  }
  return out;
}

/** "Name: value" → "Name: ***"; a header without a name is masked whole. */
function maskHeader(header: string): string {
  const name = header.match(/^\s*[\w-]+\s*:/);
  return name ? `${name[0]} ${MASK}` : MASK;
}

/**
 * The arguments as they may be stored: request headers and bodies, curl
 * commands, and anything that looks like a secret are masked. Masking what is
 * already masked changes nothing.
 */
export function maskSecretArgs(args: string[]): string[] {
  const masked: string[] = [];
  let next: 'headers' | 'value' | null = null; // what the arguments after a flag are

  for (const arg of args) {
    if (next === 'value') {
      masked.push(MASK);
      next = null;
      continue;
    }

    const flag = arg.match(/^(--?[\w-]+?)(?:=([\s\S]*))?$/);
    const name = flag?.[1];
    if (name === '--header' || name === '-H') {
      next = 'headers'; // takes several values
      masked.push(flag?.[2] === undefined ? arg : `${name}=${maskHeader(flag[2])}`);
    } else if (/^-H./.test(arg)) {
      next = 'headers';
      masked.push(`-H${maskHeader(arg.slice(2))}`);
    } else if (name === '--data' || name === '--curl' || (name?.startsWith('--') && isSecretName(name))) {
      next = flag?.[2] === undefined ? 'value' : null;
      masked.push(flag?.[2] === undefined ? arg : `${name}=${MASK}`);
    } else if (next === 'headers' && !arg.startsWith('-')) {
      masked.push(maskHeader(arg));
    } else {
      next = null;
      masked.push(maskText(arg));
    }
  }
  return masked;
}

// ─── History Storage ────────────────────────────────────────────────────────

export function loadHistory(): HistoryEntry[] {
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      const raw = fs.readFileSync(HISTORY_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed as HistoryEntry[];
      }
    }
  } catch {
    // Corrupted file, return empty
  }
  return [];
}

function saveHistory(entries: HistoryEntry[]): void {
  ensureConfigDir();
  // Entries written before secrets were masked are masked now; the file is
  // replaced by one that only the user can read.
  const masked = entries.map(e => (Array.isArray(e?.args) ? { ...e, args: maskSecretArgs(e.args.map(String)) } : e));
  writePrivateFile(HISTORY_FILE, JSON.stringify(masked, null, 2));
}

// ─── Record Command ─────────────────────────────────────────────────────────

/**
 * Record a command execution in history.
 * Called externally after each orion command completes.
 * Auto-prunes to keep max MAX_ENTRIES.
 */
export function recordCommand(command: string, args: string[], exitCode: number): void {
  try {
    const entries = loadHistory();

    const entry: HistoryEntry = {
      timestamp: new Date().toISOString(),
      command,
      args,
      exitCode,
    };

    entries.push(entry);

    // Auto-prune: keep only the most recent MAX_ENTRIES
    const pruned = entries.length > MAX_ENTRIES
      ? entries.slice(entries.length - MAX_ENTRIES)
      : entries;

    saveHistory(pruned);
  } catch {
    // Never let history tracking break the CLI
  }
}

// ─── Show History ───────────────────────────────────────────────────────────

function showHistory(entries: HistoryEntry[]): void {
  console.log(commandHeader('Command History', [['file', HISTORY_FILE]]));
  console.log();

  if (entries.length === 0) {
    printInfo('No command history found.');
    console.log();
    printInfo('History is recorded automatically as you use Orion commands.');
    console.log();
    return;
  }

  // Show most recent 50 entries (or all if fewer)
  const display = entries.slice(-50);
  const headers = ['Time', 'Command', 'Args', 'Exit'];
  const rows = display.map((entry) => {
    const date = new Date(entry.timestamp);
    const ago = timeAgo(date);
    const exitBadge = entry.exitCode === 0
      ? palette.green('0')
      : palette.red(String(entry.exitCode));
    const argsStr = entry.args.length > 0
      ? palette.dim(entry.args.join(' ').substring(0, 40))
      : palette.dim('-');

    return [ago, colors.command(entry.command), argsStr, exitBadge];
  });

  console.log(uiTable(headers, rows));
  console.log();
  printInfo(`Showing ${display.length} of ${entries.length} total entries.`);

  // Summary statistics
  const successCount = entries.filter((e) => e.exitCode === 0).length;
  const failCount = entries.length - successCount;
  const commandCounts: Record<string, number> = {};
  for (const entry of entries) {
    commandCounts[entry.command] = (commandCounts[entry.command] || 0) + 1;
  }
  const topCommands = Object.entries(commandCounts)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 5)
    .map(([cmd, count]) => `${colors.command(cmd)} (${count})`)
    .join(palette.dim(' · '));

  console.log();
  console.log(statusLine('\u2713', `Success: ${palette.green(String(successCount))}  Failed: ${palette.red(String(failCount))}`));
  if (topCommands) {
    console.log(statusLine('i', `Top commands: ${topCommands}`));
  }
  console.log(divider());
  console.log();
}

// ─── Search History ─────────────────────────────────────────────────────────

function searchHistory(entries: HistoryEntry[], keyword: string): void {
  console.log(commandHeader('Search History', [['keyword', keyword]]));
  console.log();

  const lower = keyword.toLowerCase();
  const matches = entries.filter((e) =>
    e.command.toLowerCase().includes(lower) ||
    e.args.some((a) => a.toLowerCase().includes(lower))
  );

  if (matches.length === 0) {
    printInfo(`No history entries matching "${keyword}".`);
    console.log();
    return;
  }

  const display = matches.slice(-50);
  const headers = ['Time', 'Command', 'Args', 'Exit'];
  const rows = display.map((entry) => {
    const date = new Date(entry.timestamp);
    const ago = timeAgo(date);
    const exitBadge = entry.exitCode === 0
      ? palette.green('0')
      : palette.red(String(entry.exitCode));
    const argsStr = entry.args.length > 0
      ? palette.dim(entry.args.join(' ').substring(0, 40))
      : palette.dim('-');

    return [ago, colors.command(entry.command), argsStr, exitBadge];
  });

  console.log(uiTable(headers, rows));
  console.log();
  printInfo(`Found ${matches.length} matching entries.`);
  console.log(divider());
  console.log();
}

// ─── Clear History ──────────────────────────────────────────────────────────

function clearHistory(): void {
  console.log(commandHeader('Clear History'));
  console.log();

  const entries = loadHistory();
  if (entries.length === 0) {
    printInfo('History is already empty.');
    console.log();
    return;
  }

  const count = entries.length;
  if (isDryRun(`clear ${count} history entries`)) return;
  saveHistory([]);
  printSuccess(`Cleared ${count} history entries.`);
  console.log();
}

// ─── Main Export ────────────────────────────────────────────────────────────

export async function historyCommand(options: {
  clear?: boolean;
  search?: string;
}): Promise<void> {
  if (options.clear) {
    clearHistory();
    return;
  }

  const entries = loadHistory();

  if (options.search) {
    searchHistory(entries, options.search);
    return;
  }

  showHistory(entries);
}
