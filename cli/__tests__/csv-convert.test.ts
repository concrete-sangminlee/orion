/**
 * `orion csv --convert` must not corrupt data (quoted multi-line fields, TSV,
 * JSON objects with differing keys) and must not overwrite an existing output.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { convertToCSV, csvCommand, parseCSV, parseDelimited, parseJSON } from '../commands/csv.js';
import { setPipelineOptions } from '../pipeline.js';

describe('parseDelimited', () => {
  it('keeps a quoted field with line breaks, commas and "" escapes in one record', () => {
    const csv = 'id,note\r\n1,"line one\nline two, with ""quotes"""\n2,plain\n';
    expect(parseDelimited(csv)).toEqual([
      ['id', 'note'],
      ['1', 'line one\nline two, with "quotes"'],
      ['2', 'plain'],
    ]);
  });

  it('splits on the given delimiter and skips blank lines', () => {
    expect(parseDelimited('a\tb\n\nx, y\tz\n', '\t')).toEqual([['a', 'b'], ['x, y', 'z']]);
  });
});

describe('parseJSON', () => {
  it('takes the union of keys in first-seen order', () => {
    const data = parseJSON(JSON.stringify([{ a: 1 }, { b: 2, a: 3 }, { c: null }]));
    expect(data.headers).toEqual(['a', 'b', 'c']);
    expect(data.rows).toEqual([['1', '', ''], ['3', '2', ''], ['', '', '']]);
  });
});

describe('convertToCSV', () => {
  it('round-trips values that need quoting', () => {
    const data = parseJSON(JSON.stringify([{ text: 'a,b\n"c"', pad: '  x  ' }]));
    const back = parseCSV(convertToCSV(data));
    expect(back.headers).toEqual(['text', 'pad']);
    expect(back.rows).toEqual([['a,b\n"c"', '  x  ']]);
  });
});

describe('csvCommand --convert', () => {
  let tmp: string;
  let savedCwd: string;

  beforeEach(() => {
    savedCwd = process.cwd();
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-csv-')));
    process.chdir(tmp);
    setPipelineOptions({ json: false });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
  });

  afterEach(() => {
    process.chdir(savedCwd);
    vi.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('converts a .tsv using tabs and keeps multi-line quoted fields as one row', async () => {
    fs.writeFileSync('data.tsv', 'name\tbio\nAda\t"wrote, the\nfirst program"\n');

    await csvCommand('data.tsv', { convert: 'json' });

    expect(JSON.parse(fs.readFileSync('data.json', 'utf-8'))).toEqual([
      { name: 'Ada', bio: 'wrote, the\nfirst program' },
    ]);
  });

  it('refuses to overwrite an existing output file', async () => {
    fs.writeFileSync('data.csv', 'a,b\n1,2\n');
    fs.writeFileSync('data.json', 'KEEP ME');

    await expect(csvCommand('data.csv', { convert: 'json' })).rejects.toThrow('exit 1');

    expect(fs.readFileSync('data.json', 'utf-8')).toBe('KEEP ME');
  });
});
