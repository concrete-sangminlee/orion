/**
 * Orion CLI - Code Review Command
 * AI-powered code review with severity levels and markdown rendering
 */

import * as fs from 'fs';
import * as path from 'path';
import { askAI } from '../ai-client.js';
import {
  colors,
  printDivider,
  printError,
  printInfo,
  printWarning,
  startSpinner,
  stopSpinner,
  loadProjectContext,
} from '../utils.js';
import { renderMarkdown } from '../markdown.js';
import {
  readAndValidateFile,
  printFileInfo,
  printCommandError,
} from '../shared.js';
import { readStdinResult } from '../stdin.js';
import { commandHeader, severityBadge, palette } from '../ui.js';

const REVIEW_SYSTEM_PROMPT = `You are Orion, an expert code reviewer. Analyze the provided code and give a thorough review.

For each finding, use this exact format:
[ERROR] <title>: <description>
[WARNING] <title>: <description>
[INFO] <title>: <description>

Categories to check:
- Bugs and logic errors
- Security vulnerabilities
- Performance issues
- Code style and readability
- Best practices violations
- Missing error handling
- Type safety issues
- Potential race conditions

End with a brief summary and overall quality score (1-10).
Be specific: reference line numbers and variable names when possible.`;

function colorizeSeverity(line: string): string {
  if (line.startsWith('[ERROR]')) {
    return severityBadge('error') + ' ' + palette.red(line.replace('[ERROR] ', ''));
  }
  if (line.startsWith('[WARNING]')) {
    return severityBadge('warning') + ' ' + palette.yellow(line.replace('[WARNING] ', ''));
  }
  if (line.startsWith('[INFO]')) {
    return severityBadge('info') + ' ' + palette.blue(line.replace('[INFO] ', ''));
  }
  return line;
}

function renderReviewOutput(text: string): void {
  const lines = text.split('\n');
  const nonSeverityLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('[ERROR]') || trimmed.startsWith('[WARNING]') || trimmed.startsWith('[INFO]')) {
      // Flush any accumulated non-severity text as markdown
      if (nonSeverityLines.length > 0) {
        const mdBlock = nonSeverityLines.join('\n');
        if (mdBlock.trim()) {
          console.log(renderMarkdown(mdBlock));
        }
        nonSeverityLines.length = 0;
      }
      console.log(`  ${colorizeSeverity(trimmed)}`);
    } else {
      nonSeverityLines.push(line);
    }
  }

  // Flush remaining non-severity text
  if (nonSeverityLines.length > 0) {
    const mdBlock = nonSeverityLines.join('\n');
    if (mdBlock.trim()) {
      console.log(renderMarkdown(mdBlock));
    }
  }
}

async function reviewSingleFile(filePath: string): Promise<void> {
  const file = readAndValidateFile(filePath);
  if (!file) return;

  printFileInfo(file);
  printDivider();
  console.log();

  const spinner = startSpinner('Analyzing code...');

  try {
    const userMessage = `Review this ${file.language} file (${file.fileName}):\n\n\`\`\`${file.language}\n${file.content}\n\`\`\``;

    const projectContext = loadProjectContext();
    const fullSystemPrompt = projectContext
      ? REVIEW_SYSTEM_PROMPT + '\n\nProject context:\n' + projectContext
      : REVIEW_SYSTEM_PROMPT;

    await askAI(fullSystemPrompt, userMessage, {
      onToken() {
        stopSpinner(spinner);
      },
      onComplete(text: string) {
        console.log();
        renderReviewOutput(text);
        console.log();
      },
      onError(error: Error) {
        stopSpinner(spinner, error.message, false);
      },
    });
  } catch (err: any) {
    stopSpinner(spinner, err.message, false);
    printCommandError(err, 'review', 'Run `orion config` to check your AI provider settings.');
  }
}

async function reviewDirectory(): Promise<void> {
  const cwd = process.cwd();
  const extensions = ['.ts', '.tsx', '.js', '.jsx', '.py', '.rs', '.go', '.java', '.c', '.cpp'];
  const ignorePatterns = ['node_modules', 'dist', 'build', '.git', '__pycache__', '.next'];

  const files: string[] = [];

  function scanDir(dir: string, depth: number = 0): void {
    if (depth > 3) return;
    if (files.length >= 10) return;

    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (ignorePatterns.some(p => entry.name === p)) continue;

        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          scanDir(fullPath, depth + 1);
        } else if (extensions.some(ext => entry.name.endsWith(ext))) {
          files.push(fullPath);
        }
      }
    } catch { /* skip inaccessible dirs */ }
  }

  scanDir(cwd);

  if (files.length === 0) {
    console.log();
    printWarning('No reviewable files found in current directory.');
    printInfo('Navigate to a project directory with source files and try again.');
    console.log();
    return;
  }

  printInfo(`Found ${files.length} file(s) to review`);
  console.log();

  for (const file of files.slice(0, 5)) {
    await reviewSingleFile(file);
    printDivider();
  }
}

async function reviewStdinContent(content: string): Promise<void> {
  const lineCount = content.split('\n').length;
  printInfo(`Reviewing piped input... (${lineCount} lines)`);
  printDivider();
  console.log();

  const spinner = startSpinner('Analyzing code...');

  try {
    const userMessage = `Review this code:\n\n\`\`\`\n${content}\n\`\`\``;

    const projectContext = loadProjectContext();
    const fullSystemPrompt = projectContext
      ? REVIEW_SYSTEM_PROMPT + '\n\nProject context:\n' + projectContext
      : REVIEW_SYSTEM_PROMPT;

    await askAI(fullSystemPrompt, userMessage, {
      onToken() {
        stopSpinner(spinner);
      },
      onComplete(text: string) {
        console.log();
        renderReviewOutput(text);
        console.log();
      },
      onError(error: Error) {
        stopSpinner(spinner, error.message, false);
      },
    });
  } catch (err: any) {
    stopSpinner(spinner, err.message, false);
    printCommandError(err, 'review', 'Run `orion config` to check your AI provider settings.');
  }
}

export async function reviewCommand(filePath?: string): Promise<void> {
  // Check for piped stdin data (a named file does not need it)
  const stdin = filePath ? null : await readStdinResult();

  if (filePath) {
    const file = readAndValidateFile(filePath);
    if (!file) return;
    console.log(commandHeader('Orion Code Review', [
      ['File', colors.file(file.resolvedPath)],
      ['Language', `${file.language} \u00B7 ${file.lineCount} lines`],
    ]));
    await reviewSingleFile(filePath);
  } else if (stdin?.text) {
    console.log(commandHeader('Orion Code Review', [
      ['Source', 'piped input'],
      ['Lines', String(stdin.text.split('\n').length)],
    ]));
    await reviewStdinContent(stdin.text);
  } else if (stdin?.timedOut) {
    // The input was meant to be reviewed: do not send other files instead.
    console.log(commandHeader('Orion Code Review'));
    printError('stdin was open but sent nothing, so there is nothing to review.');
    printInfo(`To review the current directory from a script, run ${colors.command('orion review < /dev/null')}.`);
    console.log();
    process.exitCode = 1;
  } else if (stdin?.piped) {
    // `git diff | orion review` without changes
    console.log(commandHeader('Orion Code Review'));
    printWarning('The piped input was empty. Nothing to review.');
    console.log();
  } else {
    console.log(commandHeader('Orion Code Review'));
    printInfo('Scanning current directory for files to review...');
    await reviewDirectory();
  }
}
