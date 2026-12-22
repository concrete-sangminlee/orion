/**
 * Orion CLI - Quick Ask Command
 * One-shot AI question with streaming response and markdown rendering
 * Supports @file references for multi-file context (like Aider / Claude Code)
 */

import * as path from 'path';
import { askAI, streamChat, type AIMessage } from '../ai-client.js';
import {
  colors,
  startSpinner,
  getCurrentDirectoryContext,
  loadProjectContext,
  detectLanguage,
} from '../utils.js';
import { createStreamHandler, readAndValidateFile, printCommandError } from '../shared.js';
import { readStdin } from '../stdin.js';
import { getPipelineOptions, sendHumanOutputToStderr } from '../pipeline.js';
import { commandHeader, box, palette, statusLine } from '../ui.js';

const SYSTEM_PROMPT = `You are Orion, an expert AI coding assistant.
Answer the user's question concisely and accurately.
Use code examples when helpful, formatted in markdown code blocks.
Be direct - this is a quick question mode, not a conversation.
When file contents are provided as context, reference them by name and line number.

Workspace context:
`;

/**
 * Parse arguments into question text and @file references.
 * Anything starting with @ is treated as a file path.
 */
function parseAskArgs(args: string[]): { question: string; filePaths: string[] } {
  const filePaths: string[] = [];
  const questionParts: string[] = [];

  for (const arg of args) {
    if (arg.startsWith('@')) {
      filePaths.push(arg.slice(1));
    } else {
      questionParts.push(arg);
    }
  }

  return { question: questionParts.join(' '), filePaths };
}

/**
 * Load file contents and build a context block for the AI prompt.
 */
function loadFileContexts(filePaths: string[]): { contextBlock: string; loaded: string[]; failed: string[] } {
  const loaded: string[] = [];
  const failed: string[] = [];
  const blocks: string[] = [];

  for (const fp of filePaths) {
    const file = readAndValidateFile(fp);
    if (file) {
      loaded.push(file.resolvedPath);
      blocks.push(
        `--- File: ${file.resolvedPath} (${file.language}, ${file.lineCount} lines) ---\n` +
        `\`\`\`${file.language}\n${file.content}\n\`\`\``
      );
    } else {
      failed.push(fp);
    }
  }

  return {
    contextBlock: blocks.length > 0
      ? '\n\nReferenced files:\n\n' + blocks.join('\n\n')
      : '',
    loaded,
    failed,
  };
}

export interface AskOptions {
  systemPrompt?: string;
  maxTurns?: number;
  outputFormat?: 'text' | 'json' | 'stream-json';
}

export async function askCommand(question: string, extraArgs: string[] = [], options: AskOptions = {}): Promise<void> {
  // Parse @file references from extra arguments
  const parsed = parseAskArgs(extraArgs);
  const filePaths = parsed.filePaths;
  // If extra args contained non-file text, append to question
  const fullQuestion = parsed.question
    ? `${question} ${parsed.question}`.trim()
    : question;

  if (!fullQuestion.trim()) {
    console.log();
    console.log(`  ${colors.error('Please provide a question.')}`);
    console.log(`  ${colors.dim('Usage: orion ask "How do I sort an array in TypeScript?"')}`);
    console.log(`  ${colors.dim('       orion ask "Explain auth flow" @src/auth.ts @src/middleware.ts')}`);
    console.log();
    process.exit(1);
  }

  // The global --json flag means the same as --output-format json here.
  const jsonMode = getPipelineOptions().json || options.outputFormat === 'json' || options.outputFormat === 'stream-json';
  if (jsonMode) sendHumanOutputToStderr();
  const multiTurn = !jsonMode && !!options.maxTurns && options.maxTurns > 1;

  // Read piped stdin data if available. In multi-turn mode stdin carries the
  // follow-up turns, one per line, so it must not be swallowed as context.
  const stdinData = multiTurn ? null : await readStdin();

  // Load referenced files
  let fileContext = '';
  if (filePaths.length > 0) {
    const { contextBlock, loaded, failed } = loadFileContexts(filePaths);
    fileContext = contextBlock;

    // Display loaded files
    if (loaded.length > 0) {
      console.log();
      console.log(`  ${palette.violet.bold('Referenced Files')}`);
      for (const f of loaded) {
        const lang = detectLanguage(f);
        console.log(statusLine('\u2713' as any, `${colors.file(path.basename(f))} ${palette.dim(`(${lang})`)}`));
      }
    }
    if (failed.length > 0) {
      for (const f of failed) {
        console.log(statusLine('\u2717' as any, `${palette.red(f)} ${palette.dim('not found')}`));
      }
    }
  }

  // Build the user message
  let userMessage = fullQuestion;
  if (stdinData) {
    userMessage = `Context from stdin:\n---\n${stdinData}\n---\n\nQuestion: ${fullQuestion}`;
  }
  if (fileContext) {
    userMessage += fileContext;
  }

  const isHeadless = jsonMode || multiTurn;

  if (!isHeadless) {
    console.log(commandHeader('Orion Quick Ask'));
    console.log(box(fullQuestion, { title: 'Question', color: '#38BDF8', padding: 0 }));
    if (stdinData) {
      console.log(`  ${palette.dim(`(with ${stdinData.split('\n').length} lines of piped input)`)}`);
    }
    if (filePaths.length > 0) {
      console.log(`  ${palette.dim(`(with ${filePaths.length} file reference${filePaths.length > 1 ? 's' : ''})`)}`);
    }
    console.log();
  }

  const spinner = isHeadless ? null : startSpinner('Thinking...');
  const context = getCurrentDirectoryContext();
  const projectContext = loadProjectContext();

  const { callbacks } = createStreamHandler(spinner!, {
    label: 'Orion:',
    markdown: true,
  });

  const baseSystemPrompt = options.systemPrompt || SYSTEM_PROMPT;
  const fullSystemPrompt = projectContext
    ? baseSystemPrompt + context + '\n\nProject context:\n' + projectContext
    : baseSystemPrompt + context;

  // ── JSON output mode (headless) ─────────────────────────────────────────
  if (jsonMode) {
    const startTime = Date.now();
    let responseText = '';
    const inputTokenEst = Math.ceil((fullSystemPrompt.length + userMessage.length) / 4);

    try {
      await askAI(fullSystemPrompt, userMessage, {
        onToken(token: string) {
          responseText += token;
          if (options.outputFormat === 'stream-json') {
            // Emit each token as a stream-json line
            process.stdout.write(JSON.stringify({ type: 'token', content: token }) + '\n');
          }
        },
        onComplete(text: string) {
          responseText = text;
        },
      });

      const durationMs = Date.now() - startTime;
      const outputTokenEst = Math.ceil(responseText.length / 4);

      const result = {
        role: 'assistant',
        content: responseText,
        tokens: { input: inputTokenEst, output: outputTokenEst },
        model: 'auto',
        duration_ms: durationMs,
      };

      if (options.outputFormat === 'stream-json') {
        process.stdout.write(JSON.stringify({ type: 'result', ...result }) + '\n');
      } else {
        process.stdout.write(JSON.stringify(result) + '\n');
      }
    } catch (err: any) {
      const errJson = { ...(options.outputFormat === 'stream-json' ? { type: 'error' } : {}), role: 'error', error: err.message, duration_ms: Date.now() - startTime };
      process.stdout.write(JSON.stringify(errJson) + '\n');
      process.exit(1);
    }
    return;
  }

  // ── Multi-turn headless mode ────────────────────────────────────────────
  if (multiTurn) {
    const maxTurns = options.maxTurns!;
    const readline = await import('readline');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
    // Start iterating now so lines that arrive during the first turn are buffered.
    const lines = rl[Symbol.asyncIterator]();
    const history: AIMessage[] = [{ role: 'user', content: userMessage }];
    let turn = 0;

    // Each request is the system prompt plus the whole conversation so far,
    // whose last entry is the newest user message.
    const runTurn = async () => {
      let response = '';
      await streamChat([{ role: 'system', content: fullSystemPrompt }, ...history], {
        onToken(token: string) { response += token; },
        onComplete(text: string) { response = text; },
      });
      turn++;
      console.log(response);
      history.push({ role: 'assistant', content: response });
    };

    // First turn
    try {
      await runTurn();
    } catch (err: any) {
      rl.close();
      printCommandError(err, 'ask', 'Run `orion config` to check your AI provider settings.');
      process.exit(1);
    }

    // Subsequent turns from stdin, one line each
    while (turn < maxTurns) {
      const next = await lines.next();
      if (next.done) break;
      const trimmed = next.value.trim();
      if (!trimmed || trimmed === '/exit' || trimmed === '/quit') break;

      history.push({ role: 'user', content: trimmed });
      try {
        await runTurn();
      } catch (err: any) {
        printCommandError(err, 'ask', 'Run `orion config` to check your AI provider settings.');
        break;
      }
    }
    rl.close();
    return;
  }

  // ── Standard text output ────────────────────────────────────────────────
  try {
    await askAI(fullSystemPrompt, userMessage, callbacks);
    console.log();
  } catch (err: any) {
    printCommandError(err, 'ask', 'Run `orion config` to check your AI provider settings.');
    process.exit(1);
  }
}
