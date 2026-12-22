import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import { Readable } from 'stream';

vi.mock('fs', async (importOriginal) => ({ ...(await importOriginal<typeof import('fs')>()), fstatSync: vi.fn() }));

// The real readStdin, given a stream instead of process.stdin.
import { readStdin, readStdinResult } from '../stdin.js';

function createMockStdin(data: string | null, isTTY: boolean): {
  isTTY: boolean;
  readable: Readable;
} {
  const readable = new Readable({
    read() {
      if (data !== null) {
        this.push(data);
      }
      this.push(null); // end
    },
  });
  return { isTTY, readable };
}

function readStdinFrom(stream: Readable, isTTY: boolean): Promise<string | null> {
  return readStdin(Object.assign(stream, { isTTY }), 500);
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('readStdin', () => {
  describe('TTY detection', () => {
    it('returns null when stdin is a TTY (interactive terminal)', async () => {
      const result = await readStdinFrom(new Readable({ read() { this.push(null); } }), true);
      expect(result).toBeNull();
    });

    it('returns null immediately without reading data when stdin is TTY', async () => {
      const mock = createMockStdin('some data', true);
      const result = await readStdinFrom(mock.readable, mock.isTTY);
      expect(result).toBeNull();
    });

    it('does not return null when stdin is NOT a TTY and has data', async () => {
      const mock = createMockStdin('hello world', false);
      const result = await readStdinFrom(mock.readable, mock.isTTY);
      expect(result).not.toBeNull();
    });
  });

  describe('empty and null input', () => {
    it('returns null for empty piped input (empty string)', async () => {
      const mock = createMockStdin('', false);
      const result = await readStdinFrom(mock.readable, mock.isTTY);
      expect(result).toBeNull();
    });

    it('returns null when stream ends immediately with no data', async () => {
      const readable = new Readable({
        read() { this.push(null); },
      });
      const result = await readStdinFrom(readable, false);
      expect(result).toBeNull();
    });
  });

  describe('normal input', () => {
    it('reads a simple string from piped input', async () => {
      const mock = createMockStdin('hello world', false);
      const result = await readStdinFrom(mock.readable, mock.isTTY);
      expect(result).toBe('hello world');
    });

    it('reads multiline input', async () => {
      const input = 'line1\nline2\nline3';
      const mock = createMockStdin(input, false);
      const result = await readStdinFrom(mock.readable, mock.isTTY);
      expect(result).toBe(input);
    });

    it('reads input with special characters', async () => {
      const input = 'const x = 1; // TODO: fix\n\ttab indented\n';
      const mock = createMockStdin(input, false);
      const result = await readStdinFrom(mock.readable, mock.isTTY);
      expect(result).toBe(input);
    });

    it('reads input with unicode characters', async () => {
      const input = 'Hello 世界! 🚀 안녕하세요';
      const mock = createMockStdin(input, false);
      const result = await readStdinFrom(mock.readable, mock.isTTY);
      expect(result).toBe(input);
    });

    it('reads JSON-formatted input', async () => {
      const input = '{"key": "value", "num": 42}';
      const mock = createMockStdin(input, false);
      const result = await readStdinFrom(mock.readable, mock.isTTY);
      expect(result).toBe(input);
      expect(() => JSON.parse(result!)).not.toThrow();
    });
  });

  describe('large input', () => {
    it('handles moderately large input (10KB)', async () => {
      const input = 'x'.repeat(10 * 1024);
      const mock = createMockStdin(input, false);
      const result = await readStdinFrom(mock.readable, mock.isTTY);
      expect(result).toBe(input);
      expect(result!.length).toBe(10 * 1024);
    });

    it('handles large input (100KB)', async () => {
      const input = 'line of text\n'.repeat(8000);
      const mock = createMockStdin(input, false);
      const result = await readStdinFrom(mock.readable, mock.isTTY);
      expect(result).toBe(input);
    });

    it('handles input with many lines (1000 lines)', async () => {
      const lines = Array.from({ length: 1000 }, (_, i) => `line ${i + 1}`);
      const input = lines.join('\n');
      const mock = createMockStdin(input, false);
      const result = await readStdinFrom(mock.readable, mock.isTTY);
      expect(result).toBe(input);
      expect(result!.split('\n').length).toBe(1000);
    });
  });

  describe('chunked input', () => {
    it('assembles data from multiple chunks', async () => {
      const readable = new Readable({
        read() {
          this.push('chunk1');
          this.push('chunk2');
          this.push('chunk3');
          this.push(null);
        },
      });
      const result = await readStdinFrom(readable, false);
      expect(result).toBe('chunk1chunk2chunk3');
    });

    it('handles chunks arriving asynchronously', async () => {
      const readable = new Readable({ read() {} });
      const resultPromise = readStdinFrom(readable, false);

      // Push chunks asynchronously
      readable.push('part1');
      readable.push('-part2');
      readable.push(null);

      const result = await resultPromise;
      expect(result).toBe('part1-part2');
    });
  });
});

describe('readStdin on a pipe that stays open and silent', () => {
  it('gives up after the timeout and stops reading', async () => {
    const silent = new Readable({ read() {} });
    const result = await readStdin(Object.assign(silent, { isTTY: false }), 50);
    expect(result).toBeNull();
    expect(silent.listenerCount('data')).toBe(0);
    expect(silent.isPaused()).toBe(true);
  });
});

describe('readStdinResult', () => {
  /** A stream whose fd has the given type, as `input.fd` of a real stdin has. */
  function withFd(kind: 'pipe' | 'file') {
    vi.mocked(fs.fstatSync).mockReturnValue({ isFIFO: () => kind === 'pipe', isFile: () => kind === 'file' } as fs.Stats);
    return Object.assign(new Readable({ read() {} }), { isTTY: false, fd: 0 });
  }
  let stderr: string;

  beforeEach(() => {
    vi.useFakeTimers();
    stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation((text) => { stderr += text; return true; });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('waits for a pipe whose producer is slow to start', async () => {
    const input = withFd('pipe');
    const result = readStdinResult(input);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(stderr).toContain('Waiting');
    input.push('late');
    await vi.advanceTimersByTimeAsync(60_000);
    input.push(' diff');
    input.push(null);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ text: 'late diff', timedOut: false, piped: true });
  });

  it('gives up on a silent pipe with a warning, so CI cannot hang', async () => {
    const result = readStdinResult(withFd('pipe'));
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await result).toEqual({ text: null, timedOut: true, piped: true });
    expect(stderr).toContain('No input arrived');
  });

  it('waits for the end of a redirected file', async () => {
    const input = withFd('file');
    const result = readStdinResult(input);
    await vi.advanceTimersByTimeAsync(120_000);
    input.push('content');
    input.push(null);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ text: 'content', timedOut: false, piped: true });
  });
});
