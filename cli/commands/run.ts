/**
 * Orion CLI - Run Command
 * Execute shell commands with AI-powered error analysis and auto-fix suggestions.
 *
 * Usage:
 *   orion run "npm test"             # Run command, AI analyzes errors
 *   orion run "npm run build"        # Run build, AI explains failures
 *   orion run --fix "cargo build"    # Auto-apply AI's suggested fix
 */

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import inquirer from 'inquirer';
import { askAI } from '../ai-client.js';
import {
  colors,
  printInfo,
  printSuccess,
  printError,
  startSpinner,
  stopSpinner,
  cleanAIFileOutput,
  readFileContent,
  writeFileContent,
  loadProjectContext,
  getCurrentDirectoryContext,
} from '../utils.js';
import { renderMarkdown } from '../markdown.js';
import {
  createStreamHandler,
  createSilentStreamHandler,
} from '../shared.js';
import { getPipelineOptions, jsonOutput } from '../pipeline.js';
import { commandHeader, diffBlock, divider, palette, statusLine } from '../ui.js';
import { createBackup } from '../backup.js';

// ─── Prompts ────────────────────────────────────────────────────────────────

const ERROR_ANALYSIS_PROMPT = `You are Orion, an expert developer assistant. A user ran a shell command that failed.

Analyze the error output and provide:
1. **Root Cause**: A clear explanation of why the command failed
2. **Fix**: Step-by-step instructions to resolve the issue
3. **Prevention**: How to avoid this in the future

Be concise, practical, and specific. Reference exact error messages and line numbers when available.
If the error involves missing dependencies, typos, or configuration issues, be explicit about the fix.`;

const AUTO_FIX_PROMPT = `You are Orion, an expert developer assistant. A user ran a shell command that failed.

Analyze the error and provide a fix. If the fix involves modifying a file, output:
---FILE: <filepath>---
<complete fixed file content>
---END FILE---

You may output multiple file blocks if multiple files need changes.
Only output a FILE block for a file whose current contents are included below, or for a new file.
Keep everything in the file that the fix does not need to change.
If the fix is in an existing file whose contents are not included, describe it instead.
If the fix involves running a command instead, output:
---COMMAND---
<command to run>
---END COMMAND---

Provide a brief explanation before the fix blocks.`;

// ─── Types ──────────────────────────────────────────────────────────────────

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  command: string;
  duration: number;
}

interface FileFix {
  filepath: string;
  content: string;
  /** True if the resolved path escapes the project root (path traversal). */
  outsideProject: boolean;
}

function isStrictlyInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  // Empty rel means the target IS the root; ../ prefix means it escapes; an
  // absolute path on Windows survives `path.relative` (drive change).
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * The real location `target` would be written to: symlinks in its existing
 * part resolved, the part that does not exist yet appended unchanged.
 */
function realWriteTarget(target: string): string {
  const missing: string[] = [];
  let existing = target;
  for (;;) {
    try {
      return path.join(fs.realpathSync(existing), ...missing.reverse());
    } catch {
      const parent = path.dirname(existing);
      if (parent === existing) return target;
      missing.push(path.basename(existing));
      existing = parent;
    }
  }
}

/**
 * Returns true if `filepath` (relative or absolute), once resolved against
 * `projectRoot`, stays inside the project root. Used to guard against AI
 * responses that try to write `../../../etc/passwd` or absolute paths, also
 * through a symlink inside the project that points outside it.
 */
export function isWithinProjectRoot(filepath: string, projectRoot: string): boolean {
  const resolvedRoot = path.resolve(projectRoot);
  const resolvedTarget = path.resolve(projectRoot, filepath);
  if (!isStrictlyInside(resolvedRoot, resolvedTarget)) return false;
  if (isInsideGitDir(path.relative(resolvedRoot, resolvedTarget))) return false;
  const realRoot = realWriteTarget(resolvedRoot);
  const realTarget = realWriteTarget(resolvedTarget);
  return isStrictlyInside(realRoot, realTarget) && !isInsideGitDir(path.relative(realRoot, realTarget));
}

/**
 * True when a project-relative path is in (or is) a `.git` directory. A write
 * there (hooks, config) runs code on the next git command, so AI fixes never
 * go there. Compared case-insensitively and without trailing dots or spaces,
 * which Windows and macOS ignore in names.
 */
function isInsideGitDir(relPath: string): boolean {
  return relPath.split(/[\\/]/).some(segment => segment.replace(/[. ]+$/, '').toLowerCase() === '.git');
}

interface CommandFix {
  command: string;
}

// ─── Files Sent With a Fix Request ──────────────────────────────────────────

const MAX_SENT_FILES = 10;
const MAX_SENT_CHARS = 200_000;
// Files that usually hold credentials. A test log can name one without the
// user having chosen to send it.
const SECRET_FILE = /^(\.env(\..+)?|\.npmrc|\.netrc|\.pypirc|credentials(\.(json|ya?ml|ini|csv))?|id_(rsa|dsa|ecdsa|ed25519)|.+\.(pem|key|p12|pfx|keystore|jks))$/i;

/** The real path, so that two spellings of one file compare equal. */
function fileKey(filepath: string): string {
  return realWriteTarget(path.resolve(filepath));
}

/**
 * The project files that the command or its output names (`src/a.ts:3:1`,
 * `src\\a.ts(3,1)`, `"my file.ts"`), as project-relative path => contents.
 * Only regular UTF-8 text files up to 1 MB inside the project, not installed
 * dependencies or files that usually hold credentials.
 */
export function collectNamedFiles(text: string, projectRoot: string = process.cwd()): Map<string, string> {
  // Without the colour codes around a path, and with file:// URLs as paths.
  const plain = text.replace(/\u001b\[[0-9;]*m/g, '').replace(/file:\/\/(\/[A-Za-z]:)?/g, (_m, drive?: string) => drive?.slice(1) ?? '');
  const candidates = [
    ...[...plain.matchAll(/(["'`])([^"'`\r\n]+)\1/g)].map(m => m[2]),
    ...plain.split(/[\s"'`<>|,;=()[\]{}]+/),
  ];

  const files = new Map<string, string>();
  const seen = new Set<string>();
  let total = 0;
  for (const candidate of candidates) {
    if (files.size >= MAX_SENT_FILES) break;
    const name = candidate.replace(/(:\d+)*[:.]*$/, '');
    if (!name || seen.has(name)) continue;
    seen.add(name);
    try {
      const resolved = path.resolve(projectRoot, name);
      if (!fs.statSync(resolved).isFile() || !isWithinProjectRoot(name, projectRoot)) continue;
      const real = path.relative(realWriteTarget(path.resolve(projectRoot)), realWriteTarget(resolved));
      const segments = real.split(path.sep);
      if (segments.includes('node_modules') || segments.includes('.orion')) continue;
      if (SECRET_FILE.test(path.basename(resolved)) || SECRET_FILE.test(segments[segments.length - 1])) continue;
      const shown = segments.join('/');
      if (files.has(shown)) continue;
      const { content } = readFileContent(resolved, { strict: true });
      if (total + content.length > MAX_SENT_CHARS) continue;
      total += content.length;
      files.set(shown, content);
    } catch { /* not a file, or one that cannot be rewritten as text */ }
  }
  return files;
}

// ─── Command Execution ──────────────────────────────────────────────────────

function executeCommand(command: string): Promise<RunResult> {
  return new Promise((resolve) => {
    const startTime = Date.now();
    let stdout = '';
    let stderr = '';

    // Use shell to support complex commands (pipes, &&, etc.)
    const isWindows = process.platform === 'win32';
    const shell = isWindows ? 'cmd' : '/bin/sh';
    const shellFlag = isWindows ? '/c' : '-c';

    const child = spawn(shell, [shellFlag, command], {
      cwd: process.cwd(),
      env: { ...process.env },
      stdio: ['inherit', 'pipe', 'pipe'],
    });

    child.stdout.on('data', (data: Buffer) => {
      const text = data.toString();
      stdout += text;
      // Under --json only the result document goes to stdout.
      (getPipelineOptions().json ? process.stderr : process.stdout).write(palette.dim(text));
    });

    child.stderr.on('data', (data: Buffer) => {
      const text = data.toString();
      stderr += text;
      process.stderr.write(palette.red(text));
    });

    child.on('close', (code: number | null) => {
      resolve({
        stdout,
        stderr,
        exitCode: code ?? 1,
        command,
        duration: Date.now() - startTime,
      });
    });

    child.on('error', (err: Error) => {
      resolve({
        stdout,
        stderr: stderr + '\n' + err.message,
        exitCode: 1,
        command,
        duration: Date.now() - startTime,
      });
    });
  });
}

// ─── Parse AI Fix Response ──────────────────────────────────────────────────

export function parseFixResponse(response: string, projectRoot: string = process.cwd()): {
  explanation: string;
  files: FileFix[];
  commands: CommandFix[];
  /** Paths of FILE blocks with no `---END FILE---`: their content may be cut off. */
  incomplete: string[];
} {
  const files: FileFix[] = [];
  const commands: CommandFix[] = [];
  const incomplete: string[] = [];
  const explanationParts: string[] = [];

  const lines = response.split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Check for file fix blocks
    const fileMatch = line.match(/^---FILE:\s*(.+?)\s*---$/);
    if (fileMatch) {
      const filepath = fileMatch[1];
      const contentLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].match(/^---END FILE---$/)) {
        contentLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) {
        files.push({
          filepath,
          content: contentLines.join('\n'),
          outsideProject: !isWithinProjectRoot(filepath, projectRoot),
        });
      } else {
        incomplete.push(filepath);
      }
      i++;
      continue;
    }

    // Check for command fix blocks
    if (line.match(/^---COMMAND---$/)) {
      const cmdLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].match(/^---END COMMAND---$/)) {
        cmdLines.push(lines[i]);
        i++;
      }
      commands.push({ command: cmdLines.join('\n').trim() });
      i++;
      continue;
    }

    explanationParts.push(line);
    i++;
  }

  return {
    explanation: explanationParts.join('\n').trim(),
    files,
    commands,
    incomplete,
  };
}

function readCurrentContent(filepath: string): string {
  try {
    return fs.readFileSync(path.resolve(filepath), 'utf-8');
  } catch {
    return ''; // new file (or unreadable): diff against nothing
  }
}

// ─── Main Command ───────────────────────────────────────────────────────────

export async function runCommand(command: string, options: { fix?: boolean } = {}): Promise<void> {
  const autoFix = options.fix || false;

  console.log(commandHeader('Orion Run', [
    ['Command', colors.command(command)],
    ['Mode', autoFix ? 'auto-fix enabled' : 'analyze on failure'],
  ]));
  console.log();

  // Execute the command
  const result = await executeCommand(command);
  console.log();

  const durationStr = `${(result.duration / 1000).toFixed(1)}s`;

  if (result.exitCode === 0) {
    // Success
    console.log(statusLine('\u2713', `Command completed successfully ${palette.dim(`(${durationStr})`)}`));
    console.log();
    jsonOutput('run_result', {
      command: result.command,
      exitCode: 0,
      duration: durationStr,
      success: true,
    });
    return;
  }

  // Command failed - analyze with AI
  console.log(statusLine('\u2717', `Command failed with exit code ${result.exitCode} ${palette.dim(`(${durationStr})`)}`));
  console.log();

  const spinner = startSpinner('Analyzing error with AI...');

  try {
    const projectContext = loadProjectContext();
    const dirContext = getCurrentDirectoryContext();

    // Build user message with full context
    const errorOutput = [
      result.stderr,
      result.stdout,
    ].filter(Boolean).join('\n');

    // Truncate output if too long (keep last 3000 chars which usually has the relevant error)
    const maxOutput = 3000;
    const truncatedOutput = errorOutput.length > maxOutput
      ? '... (truncated)\n' + errorOutput.slice(-maxOutput)
      : errorOutput;

    // A fix replaces whole files, so the model needs their current contents.
    const sentFiles = autoFix ? collectNamedFiles([
      // What the model can see first, then what was cut from it.
      result.command, truncatedOutput, errorOutput.slice(-100_000),
    ].join('\n')) : new Map<string, string>();

    const userMessage = [
      `Command: ${result.command}`,
      `Exit code: ${result.exitCode}`,
      `Working directory context:\n${dirContext}`,
      `\nOutput:\n\`\`\`\n${truncatedOutput}\n\`\`\``,
      ...(sentFiles.size > 0 ? ['\nCurrent file contents:'] : []),
      ...[...sentFiles].map(([file, content]) => `---FILE: ${file}---\n${content}\n---END FILE---`),
    ].join('\n');

    const systemPrompt = autoFix ? AUTO_FIX_PROMPT : ERROR_ANALYSIS_PROMPT;
    const fullPrompt = projectContext
      ? systemPrompt + '\n\nProject context:\n' + projectContext
      : systemPrompt;

    if (autoFix) {
      // Auto-fix mode: collect response silently, then parse and apply
      const { callbacks, getResponse } = createSilentStreamHandler(spinner, 'Analysis complete');
      await askAI(fullPrompt, userMessage, callbacks, { requireComplete: true });

      const response = getResponse();
      const { explanation, files, commands: fixCommands, incomplete } = parseFixResponse(response);
      const originals = new Map([...sentFiles].map(([file, content]) => [fileKey(file), content]));
      let fixesApplied = 0;

      // Show explanation
      if (explanation) {
        console.log();
        console.log(divider('AI Diagnosis'));
        console.log(renderMarkdown(explanation));
      }

      for (const filepath of incomplete) {
        printError(`Ignoring the fix for ${filepath}: its FILE block is not terminated, so the content may be cut off.`);
      }

      // Apply file fixes
      if (files.length > 0) {
        console.log(divider('File Fixes'));
        console.log();

        // Refuse to write anywhere outside the project root. AI output (or a
        // prompt-injected error stream piped into `orion run`) could otherwise
        // ask us to overwrite arbitrary paths like ../../../etc/passwd.
        const unsafe = files.filter(f => f.outsideProject);
        const inside = files.filter(f => !f.outsideProject);
        // Without the current contents the model can only have invented the
        // parts of the file it was not shown.
        const unseen = inside.filter(f => fs.existsSync(path.resolve(f.filepath)) && !originals.has(fileKey(f.filepath)));
        const safeFiles = inside
          .filter(f => !unseen.includes(f))
          .map(f => ({ ...f, content: cleanAIFileOutput(f.content, originals.get(fileKey(f.filepath)) ?? null) }))
          .filter(f => {
            if (!f.content) printError(`Ignoring the fix for ${f.filepath}: its FILE block is empty.`);
            return f.content !== '';
          });

        for (const u of unsafe) {
          printError(`Refusing to write outside the project root or inside .git: ${u.filepath}`);
        }

        for (const u of unseen) {
          printError(`Refusing to overwrite ${u.filepath}: its contents were not sent to the AI, so the reply may drop code. Try \`orion fix ${u.filepath}\`.`);
        }

        const pipelineOpts = getPipelineOptions();

        // Show exactly what each file would become before anything is approved.
        for (const f of safeFiles) {
          console.log(diffBlock(readCurrentContent(f.filepath), f.content, f.filepath));
        }

        let applyAll: boolean;

        if (safeFiles.length === 0) {
          applyAll = false;
        } else if (pipelineOpts.dryRun) {
          printInfo('Dry run: no files were modified.');
          applyAll = false;
        } else if (pipelineOpts.yes) {
          applyAll = true;
        } else {
          const answer = await inquirer.prompt([{
            type: 'confirm',
            name: 'apply',
            message: `Apply ${safeFiles.length} file fix(es) shown above?`,
            default: false,
          }]);
          applyAll = answer.apply;
          if (!applyAll) printInfo('Fixes not applied. Review the suggestions above.');
        }

        if (applyAll) {
          for (const fix of safeFiles) {
            try {
              // Back up first so `orion undo` can restore the overwritten file;
              // if the backup fails the file is left alone.
              if (fs.existsSync(path.resolve(fix.filepath))) createBackup(fix.filepath);
              writeFileContent(fix.filepath, fix.content);
              fixesApplied++;
              printSuccess(`Fixed: ${colors.file(fix.filepath)}`);
            } catch (err: any) {
              printError(`Could not write ${fix.filepath}: ${err.message}`);
            }
          }
        }
        console.log();
      }

      // Show command fixes
      if (fixCommands.length > 0) {
        console.log(divider('Suggested Commands'));
        console.log();
        for (const fix of fixCommands) {
          console.log(`  ${palette.dim('$')} ${colors.command(fix.command)}`);
        }
        console.log();
      }

      jsonOutput('run_result', {
        command: result.command,
        exitCode: result.exitCode,
        duration: durationStr,
        success: false,
        fixesApplied,
        suggestedCommands: fixCommands.length,
      });
    } else {
      // Analysis-only mode: stream the AI response with markdown
      const { callbacks } = createStreamHandler(spinner, {
        label: 'AI Diagnosis',
        markdown: true,
      });

      await askAI(fullPrompt, userMessage, callbacks);
      console.log();

      jsonOutput('run_result', {
        command: result.command,
        exitCode: result.exitCode,
        duration: durationStr,
        success: false,
      });
    }

    // The wrapped command failed; scripts and CI must see that. exitCode (not
    // exit()) lets the JSON line and update notice flush first.
    process.exitCode = result.exitCode || 1;
  } catch (err: any) {
    stopSpinner(spinner, err.message, false);
    printError(`AI analysis failed: ${err.message}`);
    printInfo('Run `orion config` to check your AI provider settings.');
    console.log();
    process.exit(1);
  }
}
