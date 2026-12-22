/**
 * Orion CLI - Stdin / Pipe Support
 * Enables Unix pipe integration: cat file.ts | orion ask "What's wrong?"
 */

import * as fs from 'fs';

type StdinLike = NodeJS.ReadableStream & { isTTY?: boolean; fd?: number };

/** How long a shell pipe may stay silent: its producer can be a slow download or test run. */
const PIPE_TIMEOUT_MS = 30_000;
/** Sockets and the like are mostly a stdin inherited from the program that started the CLI. */
const OTHER_TIMEOUT_MS = 1000;
/** Say what the command is waiting for once a pipe has been silent this long. */
const NOTICE_MS = 1000;

export interface StdinResult {
  /** The piped text, or null if there was none. */
  text: string | null;
  /** Nothing arrived in time and the stream was still open, so input may have been missed. */
  timedOut: boolean;
  /** stdin is a shell pipe or a redirected file, whether or not it held anything. */
  piped: boolean;
}

function stdinKind(input: StdinLike): 'pipe' | 'file' | 'other' {
  if (typeof input.fd !== 'number') return 'other';
  try {
    const stat = fs.fstatSync(input.fd);
    if (stat.isFIFO()) return 'pipe';
    if (stat.isFile()) return 'file';
  } catch { /* closed or unsupported: treat as unknown */ }
  return 'other';
}

/**
 * Read all data from stdin if it's being piped (not a TTY). Once data has
 * arrived it is read to the end; before that, a stream that stays open and
 * silent (a CI job's stdin) is given up on after `timeoutMs`, with a warning,
 * so it cannot hang the command. `input` and `timeoutMs` are for tests.
 */
export async function readStdinResult(input: StdinLike = process.stdin, timeoutMs?: number): Promise<StdinResult> {
  if (input.isTTY) return { text: null, timedOut: false, piped: false };

  const kind = stdinKind(input);
  const limit = timeoutMs ?? (kind === 'pipe' ? PIPE_TIMEOUT_MS : OTHER_TIMEOUT_MS);

  return new Promise((resolve) => {
    let data = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let notice: ReturnType<typeof setTimeout> | undefined;
    const stopTimers = () => {
      clearTimeout(timer);
      clearTimeout(notice);
    };
    const onData = (chunk: string | Buffer) => {
      stopTimers();
      data += chunk.toString();
    };
    const finish = (timedOut: boolean) => {
      stopTimers();
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      resolve({ text: data || null, timedOut, piped: kind !== 'other' });
    };
    const onEnd = () => finish(false);
    // A regular file always ends, so it needs no limit.
    if (kind !== 'file') {
      if (limit > NOTICE_MS) {
        notice = setTimeout(() => {
          process.stderr.write(`  Waiting up to ${limit / 1000}s for piped input (use < /dev/null if there is none)...\n`);
        }, NOTICE_MS);
      }
      timer = setTimeout(() => {
        // Stop reading, so stdin is not consumed in the background.
        input.pause();
        process.stderr.write(`  ! No input arrived on stdin within ${limit / 1000}s; continuing without it.\n`);
        finish(true);
      }, limit);
    }
    input.setEncoding('utf-8');
    input.on('data', onData);
    input.on('end', onEnd);
  });
}

/** The piped text, or null when stdin is a terminal, empty, or silent (see readStdinResult). */
export async function readStdin(input: StdinLike = process.stdin, timeoutMs?: number): Promise<string | null> {
  return (await readStdinResult(input, timeoutMs)).text;
}
