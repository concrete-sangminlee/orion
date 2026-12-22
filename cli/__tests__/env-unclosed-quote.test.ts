/** A quote that never closes in .env: the parser once took exponential time on the escapes after it. */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseEnvFile } from '../commands/env.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-env-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const parse = (...lines: string[]) => {
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, lines.join('\n'));
  return parseEnvFile(file);
};

describe('parseEnvFile', () => {
  it('reads past an unclosed quote at once, however many escapes follow', () => {
    // 21 escapes took seconds; each two or so more doubled that. A one-line PEM key has about 28.
    const started = performance.now();
    const entries = parse("NAME='tis fine", `KEY=${'line\\n'.repeat(21)}`, 'LAST=1');
    expect(performance.now() - started).toBeLessThan(500);
    expect(entries.map(entry => entry.key)).toEqual(['NAME', 'KEY', 'LAST']);
    // Would never end with the old pattern; only the fixed one gets here.
    expect(parse('NAME="never closed', `KEY=${'line\\n'.repeat(5000)}`).map(entry => entry.key)).toEqual(['NAME', 'KEY']);
  });

  it('still reads closed values with escapes, over several lines too', () => {
    expect(parse(String.raw`A="say \"hi\" \\"`, "B='one", "two'", 'C=3')).toEqual([
      { key: 'A', value: String.raw`say \"hi\" \\`, hasValue: true },
      { key: 'B', value: 'one\ntwo', hasValue: true },
      { key: 'C', value: '3', hasValue: true },
    ]);
  });
});
