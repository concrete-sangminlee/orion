/**
 * Orion CLI - Code Formatter with AI Fallback
 * Detects and runs the project's native formatter, or uses AI to format code.
 *
 * Usage:
 *   orion format src/app.ts                # Auto-format a file
 *   orion format src/ --check              # Check formatting without changing
 *   orion format src/ --style airbnb       # Format with specific style guide
 */

import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import inquirer from 'inquirer';
import { askAI } from '../ai-client.js';
import {
  colors,
  printInfo,
  printSuccess,
  printError,
  printWarning,
  startSpinner,
  stopSpinner,
  readFileContent,
  writeFileContent,
  detectLanguage,
  loadProjectContext,
  cleanAIFileOutput,
} from '../utils.js';
import {
  createSilentStreamHandler,
  readAndValidateFile,
} from '../shared.js';
import { getPipelineOptions, jsonOutput } from '../pipeline.js';
import {
  commandHeader,
  divider,
  diffBlock,
  palette,
  badge,
} from '../ui.js';
import { createBackup } from '../backup.js';

// ─── Formatter Definitions ────────────────────────────────────────────────

/** A program and its arguments, run without a shell. */
export interface FormatterInvocation {
  /** An npm package whose bin is run with Node, or a program on PATH. */
  npmPackage?: string;
  program?: string;
  args: string[];
}

/** How a check run ended. */
export type CheckOutcome = 'clean' | 'needs-formatting' | 'failed';

interface FormatterInfo {
  name: string;
  label: string;
  configFiles: string[];
  formatCommand: (target: string) => FormatterInvocation;
  checkCommand: (target: string) => FormatterInvocation;
  /** Exit status (and stdout) of a check run → outcome. */
  interpretCheck: (status: number, stdout: string) => CheckOutcome;
  languages: string[];
}

// prettier/eslint/black/rustfmt --check exit 1 when files need changes, and
// with another code when the tool itself failed (bad config, parse error).
const exitOneMeansNeedsFormatting = (status: number): CheckOutcome =>
  status === 0 ? 'clean' : status === 1 ? 'needs-formatting' : 'failed';

// The target is passed as its own argv entry, never through a shell, so a
// file named `$postId.tsx` or `$(cmd).ts` is just a file name.
export const FORMATTERS: FormatterInfo[] = [
  {
    name: 'prettier',
    label: 'Prettier',
    configFiles: ['.prettierrc', '.prettierrc.json', '.prettierrc.js', '.prettierrc.cjs', '.prettierrc.yaml', '.prettierrc.yml', '.prettierrc.toml', 'prettier.config.js', 'prettier.config.cjs'],
    formatCommand: (target: string) => ({ npmPackage: 'prettier', args: ['--write', target] }),
    checkCommand: (target: string) => ({ npmPackage: 'prettier', args: ['--check', target] }),
    // prettier --check exits 2 when it could not run (bad config, syntax error).
    interpretCheck: exitOneMeansNeedsFormatting,
    languages: ['typescript', 'javascript', 'css', 'scss', 'less', 'html', 'json', 'yaml', 'markdown', 'vue', 'svelte'],
  },
  {
    name: 'eslint',
    label: 'ESLint',
    configFiles: ['.eslintrc', '.eslintrc.json', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.yaml', '.eslintrc.yml', 'eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs'],
    formatCommand: (target: string) => ({ npmPackage: 'eslint', args: ['--fix', target] }),
    checkCommand: (target: string) => ({ npmPackage: 'eslint', args: [target] }),
    // eslint exits 1 for lint problems and 2 for a configuration or internal error.
    interpretCheck: exitOneMeansNeedsFormatting,
    languages: ['typescript', 'javascript', 'vue', 'svelte'],
  },
  {
    name: 'black',
    label: 'Black',
    configFiles: ['pyproject.toml'],
    formatCommand: (target: string) => ({ program: 'python', args: ['-m', 'black', target] }),
    checkCommand: (target: string) => ({ program: 'python', args: ['-m', 'black', '--check', target] }),
    // black --check exits 123 on an internal error.
    interpretCheck: exitOneMeansNeedsFormatting,
    languages: ['python'],
  },
  {
    name: 'rustfmt',
    label: 'rustfmt',
    configFiles: ['rustfmt.toml', '.rustfmt.toml'],
    formatCommand: (target: string) => ({ program: 'rustfmt', args: [target] }),
    checkCommand: (target: string) => ({ program: 'rustfmt', args: ['--check', target] }),
    interpretCheck: exitOneMeansNeedsFormatting,
    languages: ['rust'],
  },
  {
    name: 'gofmt',
    label: 'gofmt',
    configFiles: ['go.mod'],
    formatCommand: (target: string) => ({ program: 'gofmt', args: ['-w', target] }),
    checkCommand: (target: string) => ({ program: 'gofmt', args: ['-l', target] }),
    // gofmt -l exits 0 and lists the files that need formatting; non-zero is an error.
    interpretCheck: (status: number, stdout: string) =>
      status !== 0 ? 'failed' : stdout.trim() ? 'needs-formatting' : 'clean',
    languages: ['go'],
  },
];

/** The JS file an npm package installs as its bin, found from `cwd` upward. */
function findPackageBin(pkgName: string, cwd: string): string | null {
  let dir = path.resolve(cwd);
  while (true) {
    const pkgJson = path.join(dir, 'node_modules', pkgName, 'package.json');
    if (fs.existsSync(pkgJson)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgJson, 'utf-8'));
        const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[pkgName];
        if (typeof bin === 'string') {
          const binPath = path.join(path.dirname(pkgJson), bin);
          if (fs.existsSync(binPath)) return binPath;
        }
      } catch { /* unreadable package.json: keep looking */ }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * The argv to run without a shell. A project-local npm tool runs with this
 * Node; otherwise npx is used (npx-cli.js under Node on Windows, where
 * npx.cmd cannot be spawned without a shell).
 */
export function resolveInvocation(inv: FormatterInvocation, cwd = process.cwd()): { file: string; args: string[] } {
  if (inv.npmPackage) {
    const bin = findPackageBin(inv.npmPackage, cwd);
    if (bin) return { file: process.execPath, args: [bin, ...inv.args] };
    if (process.platform === 'win32') {
      const npxCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
      if (fs.existsSync(npxCli)) {
        return { file: process.execPath, args: [npxCli, '--no-install', inv.npmPackage, ...inv.args] };
      }
      return { file: 'npx.cmd', args: ['--no-install', inv.npmPackage, ...inv.args] };
    }
    return { file: 'npx', args: ['--no-install', inv.npmPackage, ...inv.args] };
  }
  return { file: inv.program!, args: inv.args };
}

/** Runs a formatter without a shell. `status` is null when it could not start. */
export function runFormatter(inv: FormatterInvocation, cwd = process.cwd()): { status: number | null; stdout: string; stderr: string; error?: string } {
  const { file, args } = resolveInvocation(inv, cwd);
  const result = spawnSync(file, args, {
    cwd,
    encoding: 'utf-8',
    maxBuffer: 10 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
  });
  return {
    status: result.status,
    stdout: (result.stdout || '').trim(),
    stderr: (result.stderr || '').trim(),
    error: result.error ? `could not run ${path.basename(file)}: ${result.error.message}` : undefined,
  };
}

// ─── Style Guides ─────────────────────────────────────────────────────────

const STYLE_GUIDES: Record<string, { label: string; description: string }> = {
  airbnb: { label: 'Airbnb', description: 'Airbnb JavaScript/TypeScript style guide (2-space indent, trailing commas, single quotes)' },
  google: { label: 'Google', description: 'Google style guide (2-space indent, JSDoc, const by default)' },
  standard: { label: 'Standard', description: 'Standard style (no semicolons, 2-space indent, single quotes)' },
};

// ─── Formatter Detection ──────────────────────────────────────────────────

interface DetectedFormatter {
  formatter: FormatterInfo;
  configPath?: string;
}

function detectFormatter(language: string): DetectedFormatter | null {
  const cwd = process.cwd();

  // Check each formatter in priority order
  for (const formatter of FORMATTERS) {
    if (!formatter.languages.includes(language)) continue;

    // Check for config files
    for (const configFile of formatter.configFiles) {
      const configPath = path.join(cwd, configFile);
      if (fs.existsSync(configPath)) {
        // Special case: pyproject.toml should only match black if it contains [tool.black]
        if (formatter.name === 'black' && configFile === 'pyproject.toml') {
          try {
            const content = fs.readFileSync(configPath, 'utf-8');
            if (!content.includes('[tool.black]') && !content.includes('black')) continue;
          } catch { continue; }
        }
        return { formatter, configPath };
      }
    }

    // Special checks for formatters available via package.json
    if (['prettier', 'eslint'].includes(formatter.name)) {
      const pkgPath = path.join(cwd, 'package.json');
      if (fs.existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
          const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
          if (allDeps[formatter.name]) {
            return { formatter };
          }
          // Check for prettier key in package.json
          if (formatter.name === 'prettier' && pkg.prettier) {
            return { formatter, configPath: pkgPath };
          }
        } catch { /* ignore */ }
      }
    }

    // Check for go.mod (gofmt is always available with Go)
    if (formatter.name === 'gofmt' && fs.existsSync(path.join(cwd, 'go.mod'))) {
      return { formatter };
    }

    // Check for Cargo.toml (rustfmt is part of the Rust toolchain)
    if (formatter.name === 'rustfmt' && fs.existsSync(path.join(cwd, 'Cargo.toml'))) {
      return { formatter };
    }
  }

  return null;
}

// ─── Collect Files in Directory ───────────────────────────────────────────

function collectFiles(targetPath: string, language?: string): string[] {
  const resolvedPath = path.resolve(targetPath);
  const stat = fs.statSync(resolvedPath);

  if (stat.isFile()) {
    return [resolvedPath];
  }

  if (!stat.isDirectory()) return [];

  const files: string[] = [];
  const ignorePatterns = ['node_modules', 'dist', 'build', '.git', '.next', '.svelte-kit', '__pycache__', 'target', 'vendor', '.orion'];

  function walk(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (ignorePatterns.includes(entry.name)) continue;
      if (entry.name.startsWith('.') && entry.name !== '.eslintrc.js') continue;

      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const lang = detectLanguage(fullPath);
        if (lang === 'text') continue; // Skip unknown file types
        if (language && lang !== language) continue; // Filter by language if specified
        files.push(fullPath);
      }
    }
  }

  walk(resolvedPath);
  return files;
}

// ─── AI Formatting Prompt ─────────────────────────────────────────────────

function buildFormatPrompt(language: string, style?: string): string {
  const styleInfo = style && STYLE_GUIDES[style]
    ? `\n\nApply the ${STYLE_GUIDES[style].label} style guide: ${STYLE_GUIDES[style].description}`
    : '';

  return `You are Orion, an expert code formatter. Format the given ${language} code according to best practices and community conventions.${styleInfo}

Rules:
1. Output ONLY the formatted code - no explanations, no markdown fences
2. Preserve all functionality - formatting only, no logic changes
3. Preserve all comments
4. Apply consistent indentation (2 spaces for JS/TS, 4 spaces for Python, tabs for Go)
5. Normalize whitespace, trailing commas, and semicolons
6. Sort imports when appropriate
7. Ensure consistent line length (80-120 chars)
8. Apply language-specific formatting conventions
9. Do NOT add or remove code logic
10. Do NOT wrap output in code fences`;
}

// ─── Format Single File with AI ───────────────────────────────────────────

async function aiFormatFile(filePath: string, style?: string): Promise<string> {
  const { content, language } = readFileContent(filePath, { strict: true });

  const systemPrompt = buildFormatPrompt(language, style);
  const projectContext = loadProjectContext();
  const fullPrompt = projectContext
    ? systemPrompt + '\n\nProject context:\n' + projectContext
    : systemPrompt;

  const userMessage = `Format this ${language} file:\n\nFile: ${path.basename(filePath)}\n\n${content}`;

  const spinner = startSpinner(`AI formatting ${path.basename(filePath)}...`);
  const { callbacks, getResponse } = createSilentStreamHandler(spinner, 'Formatted');

  // The reply replaces the whole file, so a truncated one must not be used.
  await askAI(fullPrompt, userMessage, callbacks, { requireComplete: true });

  const formatted = cleanAIFileOutput(getResponse(), content);

  if (!formatted) {
    throw new Error('The AI returned an empty file. Nothing was written.');
  }

  return formatted;
}

// ─── Format with Native Formatter ─────────────────────────────────────────

export interface NativeFormatResult {
  /** The tool ran and did its job (in check mode: reported clean or needs-formatting). */
  success: boolean;
  /** Check mode: files need formatting. */
  needsFormatting: boolean;
  output: string;
  exitCode: number | null;
}

/**
 * The edition a Rust file belongs to, from the nearest Cargo.toml that names
 * one (a workspace member can inherit it). rustfmt run by itself does not read
 * Cargo.toml and assumes 2015, where `async fn` is a syntax error.
 */
export function rustEdition(target: string): string | null {
  let dir = path.resolve(target);
  while (true) {
    try {
      const edition = fs.readFileSync(path.join(dir, 'Cargo.toml'), 'utf-8').match(/^\s*edition\s*=\s*["'](\d{4})["']/m);
      if (edition) return edition[1];
    } catch { /* no Cargo.toml here (or `dir` is the file itself) */ }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Most files given to one rustfmt run: Windows limits the length of a command line. */
const RUSTFMT_BATCH = 100;

/** rustfmt takes files only: a directory is run as the .rs files in it. */
function rustfmtInvocations(target: string, inv: FormatterInvocation): FormatterInvocation[] {
  const edition = rustEdition(target);
  const options = [...inv.args.slice(0, -1), ...(edition ? ['--edition', edition] : [])];
  const files = fs.statSync(target).isDirectory() ? collectFiles(target, 'rust') : [target];
  const runs: FormatterInvocation[] = [];
  for (let i = 0; i < files.length; i += RUSTFMT_BATCH) {
    runs.push({ ...inv, args: [...options, ...files.slice(i, i + RUSTFMT_BATCH)] });
  }
  return runs;
}

export function nativeFormat(target: string, detected: DetectedFormatter, checkOnly: boolean, cwd = process.cwd()): NativeFormatResult {
  const formatter = detected.formatter;
  const fullTarget = path.resolve(cwd, target);
  if (formatter.name === 'rustfmt' && fs.existsSync(fullTarget)) {
    const inv = checkOnly ? formatter.checkCommand(fullTarget) : formatter.formatCommand(fullTarget);
    const results = rustfmtInvocations(fullTarget, inv).map(run => runNative(run, formatter, checkOnly, cwd));
    const failed = results.find(r => !r.success);
    return {
      success: !failed,
      needsFormatting: results.some(r => r.needsFormatting),
      output: results.map(r => r.output).filter(Boolean).join('\n'),
      exitCode: failed ? failed.exitCode : Math.max(0, ...results.map(r => r.exitCode ?? 0)),
    };
  }
  return runNative(checkOnly ? formatter.checkCommand(target) : formatter.formatCommand(target), formatter, checkOnly, cwd);
}

function runNative(inv: FormatterInvocation, formatter: FormatterInfo, checkOnly: boolean, cwd: string): NativeFormatResult {
  const result = runFormatter(inv, cwd);
  const output = [result.error, result.stdout, result.stderr].filter(Boolean).join('\n');

  if (result.status === null) {
    return { success: false, needsFormatting: false, output: output || 'The formatter did not run.', exitCode: null };
  }

  if (checkOnly) {
    const outcome = formatter.interpretCheck(result.status, result.stdout);
    return {
      success: outcome !== 'failed',
      needsFormatting: outcome === 'needs-formatting',
      output,
      exitCode: result.status,
    };
  }

  return { success: result.status === 0, needsFormatting: false, output, exitCode: result.status };
}

// ─── Formatter Badge ──────────────────────────────────────────────────────

function formatterBadge(name: string): string {
  const colorMap: Record<string, string> = {
    prettier: '#F7B93E',
    eslint: '#4B32C3',
    black: '#000000',
    rustfmt: '#DEA584',
    gofmt: '#00ADD8',
    'ai-format': '#7C5CFC',
  };
  return badge(name, colorMap[name] || '#7C5CFC');
}

// ─── Main Command ─────────────────────────────────────────────────────────

export interface FormatCommandOptions {
  check?: boolean;
  style?: string;
}

export async function formatCommand(
  target: string,
  options?: FormatCommandOptions
): Promise<void> {
  const pipelineOpts = getPipelineOptions();
  const checkOnly = options?.check || false;
  const style = options?.style?.toLowerCase();

  // Validate style guide if provided
  if (style && !STYLE_GUIDES[style]) {
    console.log(commandHeader('Orion Format'));
    console.log();
    printError(`Unknown style guide: "${options?.style}"`);
    console.log();
    printInfo('Available style guides:');
    for (const [key, info] of Object.entries(STYLE_GUIDES)) {
      console.log(`    ${colors.command(key.padEnd(12))} ${palette.dim(info.description)}`);
    }
    console.log();
    process.exit(1);
  }

  // Validate target
  const resolvedTarget = path.resolve(target);
  if (!fs.existsSync(resolvedTarget)) {
    console.log(commandHeader('Orion Format'));
    console.log();
    printError(`Target not found: ${resolvedTarget}`);
    printInfo('Provide a file or directory path.');
    console.log();
    process.exit(1);
  }

  const isDir = fs.statSync(resolvedTarget).isDirectory();
  const relativeTarget = path.relative(process.cwd(), resolvedTarget) || '.';

  // Detect language for formatter selection (use first file if directory)
  let primaryLanguage = 'typescript';
  if (!isDir) {
    primaryLanguage = detectLanguage(resolvedTarget);
  } else {
    const sampleFiles = collectFiles(resolvedTarget).slice(0, 5);
    if (sampleFiles.length > 0) {
      primaryLanguage = detectLanguage(sampleFiles[0]);
    }
  }

  // Detect native formatter
  const detectedSpinner = startSpinner('Detecting formatter...');
  const detected = detectFormatter(primaryLanguage);
  const formatterName = detected ? detected.formatter.label : 'AI Format';
  stopSpinner(detectedSpinner, `Formatter: ${formatterName}`);

  console.log(commandHeader(`Orion Format${checkOnly ? ' (Check)' : ''}`, [
    ['Target', colors.file(relativeTarget) + (isDir ? palette.dim(' (directory)') : '')],
    ['Formatter', formatterBadge(detected ? detected.formatter.name : 'ai-format')],
    ['Mode', checkOnly ? palette.yellow('check only') : pipelineOpts.dryRun ? palette.yellow('dry run') : palette.green('format')],
    ...(style ? [['Style', palette.violet(STYLE_GUIDES[style].label)] as [string, string]] : []),
  ]));

  // ─── Native Formatter Path ────────────────────────────────────────────

  if (detected && !style) {
    // Use the native formatter (unless a specific style is requested, which needs AI).
    // --dry-run runs the formatter's check instead, which writes nothing.
    const dryRun = pipelineOpts.dryRun && !checkOnly;
    const runCheck = checkOnly || dryRun;
    const label = detected.formatter.label;
    const formatSpinner = startSpinner(`Running ${label}${dryRun ? ' (check only, dry run)' : ''}...`);

    const result = nativeFormat(resolvedTarget, detected, runCheck);

    if (!result.success) {
      stopSpinner(formatSpinner, `${label} failed${result.exitCode !== null ? ` (exit code ${result.exitCode})` : ''}`, false);
    } else {
      stopSpinner(formatSpinner, runCheck
        ? (result.needsFormatting ? 'Formatting issues found' : 'All files formatted correctly')
        : 'Formatting complete'
      );
    }

    // A failure's output is the only explanation, so it is shown even with --quiet.
    if (result.output && (!pipelineOpts.quiet || !result.success)) {
      console.log();
      console.log(divider(`${label} Output`));
      console.log();
      const allLines = result.output.split('\n');
      for (const line of allLines.slice(0, 30)) {
        console.log(`  ${palette.dim(line)}`);
      }
      if (allLines.length > 30) {
        console.log(palette.dim(`  ... and more`));
      }
      console.log();
    }

    if (!result.success) {
      printError(checkOnly || dryRun
        ? `${label} could not check the files. This is a tool error, not a formatting result.`
        : `${label} failed; the files may be partly formatted.`);
      if (detected.formatter.name === 'eslint' && !runCheck && result.exitCode === 1) {
        printInfo('ESLint fixed what it could; the problems above need manual changes.');
      }
    } else if (dryRun) {
      printInfo(result.needsFormatting
        ? `Dry run: ${label} would change some files. No files were modified.`
        : `Dry run: all files are already formatted. No files were modified.`);
    } else if (checkOnly) {
      if (result.needsFormatting) {
        printWarning('Some files need formatting.');
        printInfo(`Run ${colors.command(`orion format ${relativeTarget}`)} to fix.`);
      } else {
        printSuccess('All files are properly formatted.');
      }
    } else {
      printSuccess(`Formatted with ${label}.`);
    }

    console.log();

    jsonOutput('format', {
      target: resolvedTarget,
      formatter: detected.formatter.name,
      check: checkOnly,
      dryRun,
      success: result.success,
      exitCode: result.exitCode,
      needsFormatting: runCheck && result.success ? result.needsFormatting : false,
      native: true,
    });

    if (!result.success || (checkOnly && result.needsFormatting)) {
      process.exitCode = 1; // Non-zero exit for CI check failures and tool errors
    }

    return;
  }

  // ─── AI Formatter Path ────────────────────────────────────────────────

  if (isDir) {
    // Directory-wide AI formatting
    const files = collectFiles(resolvedTarget);

    if (files.length === 0) {
      printInfo('No formattable files found in the directory.');
      console.log();
      return;
    }

    console.log();
    printInfo(`Found ${files.length} file${files.length > 1 ? 's' : ''} to format.`);
    console.log();

    if (!checkOnly && !pipelineOpts.quiet) {
      for (const filePath of files.slice(0, 50)) {
        console.log(`  ${palette.dim('~')} ${colors.file(path.relative(process.cwd(), filePath))}`);
      }
      if (files.length > 50) {
        console.log(palette.dim(`  ... and ${files.length - 50} more`));
      }
      console.log();
    }

    // Every file is sent to the AI and may be rewritten: ask first (unless
    // --yes), and with --dry-run show the diffs without writing.
    if (!checkOnly && !pipelineOpts.yes) {
      const answer = await inquirer.prompt([{
        type: 'confirm',
        name: 'proceed',
        message: pipelineOpts.dryRun
          ? `Send ${files.length} file(s) to the AI to preview formatting (nothing is written)?`
          : `Send ${files.length} file(s) to the AI and rewrite them with its formatting (backups are kept)?`,
        default: false,
      }]);
      if (!answer.proceed) {
        printInfo('Formatting cancelled. No files changed.');
        console.log();
        return;
      }
    }

    let formattedCount = 0;
    let unchangedCount = 0;
    let errorCount = 0;
    const changedFiles: string[] = [];

    for (const filePath of files) {
      const relative = path.relative(process.cwd(), filePath);

      try {
        const original = readFileContent(filePath, { strict: true }).content;
        const formatted = await aiFormatFile(filePath, style);

        if (formatted === original || formatted.trim() === original.trim()) {
          unchangedCount++;
          continue;
        }

        if (!pipelineOpts.quiet && !checkOnly) {
          console.log(diffBlock(original, formatted, relative));
        }

        if (checkOnly || pipelineOpts.dryRun) {
          changedFiles.push(relative);
          formattedCount++;
          continue;
        }

        // Backup and write
        try { createBackup(filePath); } catch { /* skip backup on error */ }
        writeFileContent(filePath, formatted);
        changedFiles.push(relative);
        formattedCount++;
      } catch (err: any) {
        errorCount++;
        printWarning(`Failed to format ${relative}: ${err.message}`);
      }
    }

    // Summary
    console.log();
    console.log(divider('Format Summary'));
    console.log();

    if (changedFiles.length > 0 && !pipelineOpts.quiet) {
      for (const file of changedFiles.slice(0, 20)) {
        const icon = checkOnly || pipelineOpts.dryRun ? palette.yellow('~') : palette.green('+');
        console.log(`  ${icon} ${colors.file(file)}`);
      }
      if (changedFiles.length > 20) {
        console.log(palette.dim(`  ... and ${changedFiles.length - 20} more`));
      }
      console.log();
    }

    printInfo(`Changed: ${formattedCount}`);
    printInfo(`Unchanged: ${unchangedCount}`);
    if (errorCount > 0) {
      printWarning(`Errors: ${errorCount}`);
    }
    console.log();

    if (checkOnly && formattedCount > 0) {
      printWarning(`${formattedCount} file${formattedCount > 1 ? 's' : ''} need formatting.`);
      printInfo(`Run ${colors.command(`orion format ${relativeTarget}`)} to fix.`);
    } else if (pipelineOpts.dryRun) {
      printInfo(`Dry run: ${formattedCount} file${formattedCount === 1 ? '' : 's'} would change. No files were modified.`);
    } else if (!checkOnly && formattedCount > 0) {
      printSuccess(`Formatted ${formattedCount} file${formattedCount > 1 ? 's' : ''} with AI.`);
    } else if (errorCount === 0) {
      printSuccess('All files are properly formatted.');
    }

    console.log();

    jsonOutput('format', {
      target: resolvedTarget,
      formatter: 'ai',
      check: checkOnly,
      style: style || null,
      filesProcessed: files.length,
      filesChanged: formattedCount,
      filesUnchanged: unchangedCount,
      errors: errorCount,
      dryRun: pipelineOpts.dryRun,
    });

    if ((checkOnly && formattedCount > 0) || errorCount > 0) {
      process.exitCode = 1;
    }

    return;
  }

  // ─── Single File AI Format ────────────────────────────────────────────

  const file = readAndValidateFile(target, { strict: true });
  if (!file) {
    process.exit(1);
  }

  try {
    const formatted = await aiFormatFile(file.resolvedPath, style);

    // Check if anything changed
    if (formatted === file.content || formatted.trim() === file.content.trim()) {
      printSuccess('File is already properly formatted. No changes needed.');
      console.log();

      jsonOutput('format', {
        target: file.resolvedPath,
        formatter: 'ai',
        check: checkOnly,
        style: style || null,
        changed: false,
      });

      return;
    }

    // Show diff preview
    if (!pipelineOpts.quiet) {
      console.log();
      console.log(diffBlock(file.content, formatted, file.fileName));
      console.log();
    }

    if (checkOnly) {
      printWarning('File needs formatting.');
      printInfo(`Run ${colors.command(`orion format ${target}`)} to apply.`);
      console.log();

      jsonOutput('format', {
        target: file.resolvedPath,
        formatter: 'ai',
        check: true,
        style: style || null,
        changed: true,
      });

      process.exit(1);
    }

    // Confirm before writing (unless --yes)
    let shouldWrite = false;

    if (pipelineOpts.yes) {
      shouldWrite = true;
    } else {
      const answer = await inquirer.prompt([{
        type: 'select',
        name: 'action',
        message: 'Apply formatting?',
        choices: [
          { name: 'Apply changes', value: 'apply' },
          { name: 'Cancel', value: 'cancel' },
        ],
      }]);
      shouldWrite = answer.action === 'apply';
    }

    if (shouldWrite) {
      if (pipelineOpts.dryRun) {
        printInfo('Dry run: no files were modified.');
        jsonOutput('format', { target: file.resolvedPath, formatter: 'ai', dryRun: true });
        console.log();
        return;
      }

      // Backup and write
      try {
        createBackup(file.resolvedPath);
        printInfo('Backup saved.');
      } catch (backupErr: any) {
        printWarning(`Backup skipped: ${backupErr.message}`);
      }

      writeFileContent(file.resolvedPath, formatted);
      printSuccess(`Formatted: ${colors.file(file.resolvedPath)}`);

      jsonOutput('format', {
        target: file.resolvedPath,
        formatter: 'ai',
        style: style || null,
        changed: true,
      });
    } else {
      printInfo('Formatting cancelled. No changes applied.');
    }

    console.log();
  } catch (err: any) {
    printError(`Formatting failed: ${err.message}`);
    printInfo('Run `orion config` to check your AI provider settings.');
    console.log();
    process.exit(1);
  }
}
