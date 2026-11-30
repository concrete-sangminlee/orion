/**
 * Orion CLI - Stdin / Pipe Support
 * Enables Unix pipe integration: cat file.ts | orion ask "What's wrong?"
 */

type StdinLike = NodeJS.ReadableStream & { isTTY?: boolean };

/**
 * Read all data from stdin if it's being piped (not a TTY).
 * Returns null if stdin is a TTY (interactive terminal) or no data arrives
 * within `timeoutMs` (a pipe that stays open and silent must not hang the
 * command). `input` is for tests.
 */
export async function readStdin(input: StdinLike = process.stdin, timeoutMs = 1000): Promise<string | null> {
  if (input.isTTY) return null;

  return new Promise((resolve) => {
    let data = '';
    const onData = (chunk: string | Buffer) => { data += chunk.toString(); };
    const finish = (value: string | null) => {
      clearTimeout(timer);
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      resolve(value);
    };
    const onEnd = () => finish(data || null);
    // Nothing arrived: stop reading, so stdin is not consumed in the background.
    const timer = setTimeout(() => {
      if (!data) {
        input.pause();
        finish(null);
      }
    }, timeoutMs);
    input.setEncoding('utf-8');
    input.on('data', onData);
    input.on('end', onEnd);
  });
}
