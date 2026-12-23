/**
 * Orion CLI - CSV/JSON Data Helper Command
 * AI-powered data analysis, natural language queries, and format conversion.
 *
 * Usage:
 *   orion csv data.csv                              # AI analyzes CSV data
 *   orion csv data.csv --query "top 5 by revenue"   # Natural language query
 *   orion csv data.json --convert csv               # JSON to CSV conversion
 */

import * as fs from 'fs';
import * as path from 'path';
import { askAI } from '../ai-client.js';
import {
  colors,
  startSpinner,
  printError,
  printInfo,
  printSuccess,
  printWarning,
  decodeUtf8Strict,
} from '../utils.js';
import { createStreamHandler, printCommandError } from '../shared.js';
import { commandHeader, divider, table as uiTable, palette } from '../ui.js';
import { getPipelineOptions, jsonOutput } from '../pipeline.js';

// ─── Constants ──────────────────────────────────────────────────────────────

const MAX_DATA_SIZE = 50 * 1024; // 50KB for AI context
const MAX_PREVIEW_ROWS = 20;

// ─── System Prompts ──────────────────────────────────────────────────────────

const CSV_ANALYSIS_PROMPT = `You are Orion, an expert data analyst. Analyze the provided CSV/JSON data and give a comprehensive overview.

You MUST structure your response with these exact sections:

## Data Overview

| Property | Value |
|----------|-------|
| Rows | <count> |
| Columns | <count> |
| Data Types | <summary of column types> |

## Column Analysis

For each column:
- **<column_name>**: <type>, <unique count> unique values, <null count> nulls
  - Range/Distribution: <min-max for numbers, sample values for strings>

## Key Insights

1. <Insight about patterns, outliers, or notable features>
2. <Insight about data quality or completeness>
3. <Insight about correlations or trends>

## Data Quality

- **Completeness**: <percentage of non-null values>
- **Issues Found**: <duplicates, inconsistencies, formatting problems>
- **Recommendations**: <suggestions for data cleaning>

## Suggested Queries

- <natural language query suggestion 1>
- <natural language query suggestion 2>
- <natural language query suggestion 3>

Use markdown formatting. Be specific with numbers and examples from the actual data.`;

const CSV_QUERY_PROMPT = `You are Orion, an expert data analyst. Answer the user's natural language query about the provided data.

Rules:
- Provide a clear, direct answer to the question
- Show results in a markdown table when appropriate
- Include the reasoning/methodology used
- If the query requires computation (sum, average, count, etc.), show the work
- If the query is ambiguous, state your interpretation
- Always reference actual values from the data

Structure your response as:
## Answer
<direct answer with data>

## Methodology
<how you derived the answer>

## Additional Notes
<any caveats or related insights>`;

// ─── Data Parsing ────────────────────────────────────────────────────────────

interface ParsedData {
  format: 'csv' | 'json';
  headers: string[];
  rows: string[][];
  rawContent: string;
  totalRows: number;
  /** Why the rows do not hold all of the file, so that converting it would lose data. */
  problem?: string;
  /** Top-level JSON keys beside the array the rows come from. */
  leftOut?: string[];
}

/**
 * Split delimited text into records (RFC 4180): a field that starts with `"`
 * may contain the delimiter, line breaks and `""` (an escaped quote).
 * Unquoted fields are trimmed; quoted fields are kept verbatim. Blank lines
 * are skipped.
 */
export function parseDelimited(content: string, delimiter = ','): string[][] {
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false; // the current field started with a quote
  let inQuotes = false; // between the opening and closing quote

  const endField = () => {
    record.push(quoted ? field : field.trim());
    field = '';
    quoted = false;
  };
  const endRecord = () => {
    endField();
    if (record.length > 1 || record[0] !== '') records.push(record);
    record = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch !== '"') {
        field += ch;
      } else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        inQuotes = false;
      }
    } else if (ch === '"' && !quoted && field.trim() === '') {
      field = '';
      quoted = true;
      inQuotes = true;
    } else if (ch === delimiter) {
      endField();
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRecord();
    } else if (!(quoted && /\s/.test(ch))) {
      field += ch;
    }
  }
  if (field !== '' || quoted || record.length > 0) endRecord();

  return records;
}

export function parseCSV(content: string, delimiter = ','): ParsedData {
  const [headers = [], ...rows] = parseDelimited(content, delimiter);

  return {
    format: 'csv',
    headers,
    rows,
    rawContent: content,
    totalRows: rows.length,
  };
}

/**
 * JSON.parse, but a number with more digits than JavaScript numbers hold (a
 * 20-digit ID) becomes a string with the digits as written instead of being
 * rounded.
 */
function parseJSONKeepingDigits(content: string): any {
  const parsed = JSON.parse(content); // reports syntax errors against the original text
  const kept = content.replace(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, token =>
    (!token.startsWith('"') && token.replace(/[eE].*$|\D/g, '').length > 15 && String(Number(token)) !== token ? `"${token}"` : token));
  return kept === content ? parsed : JSON.parse(kept);
}

export function parseJSON(raw: string): ParsedData {
  const content = raw.replace(/^\uFEFF/, ''); // JSON.parse rejects a byte order mark
  const parsed = parseJSONKeepingDigits(content);
  let dataArray: any[];
  let leftOut: string[] = [];

  if (Array.isArray(parsed)) {
    dataArray = parsed;
  } else if (parsed && typeof parsed === 'object') {
    // Try to find an array property
    const arrayKey = Object.keys(parsed).find(k => Array.isArray(parsed[k]));
    if (arrayKey) {
      dataArray = parsed[arrayKey];
      leftOut = Object.keys(parsed).filter(k => k !== arrayKey);
    } else {
      dataArray = [parsed];
    }
  } else {
    throw new Error('JSON data must be an array or object with an array property.');
  }

  if (dataArray.length === 0) {
    return { format: 'json', headers: [], rows: [], rawContent: content, totalRows: 0, leftOut };
  }

  // Headers are the union of every object's keys, in first-seen order
  const headers: string[] = [];
  const seen = new Set<string>();
  for (const item of dataArray) {
    if (!item || typeof item !== 'object') continue;
    for (const key of Object.keys(item)) {
      if (!seen.has(key)) {
        seen.add(key);
        headers.push(key);
      }
    }
  }
  const rows = dataArray.map(item =>
    headers.map(h => {
      const val = item?.[h];
      if (val === null || val === undefined) return '';
      if (typeof val === 'object') return JSON.stringify(val);
      return String(val);
    })
  );

  // Only an object has named values to put in columns.
  const notObject = dataArray.findIndex(item => !item || typeof item !== 'object' || Array.isArray(item));

  return {
    format: 'json',
    headers,
    rows,
    rawContent: content,
    totalRows: rows.length,
    leftOut,
    problem: notObject === -1 ? undefined : `Item ${notObject + 1} of the array is not an object, so it has no columns.`,
  };
}

function loadDataFile(filePath: string): ParsedData {
  const resolvedPath = path.resolve(filePath);

  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`File not found: ${resolvedPath}`);
  }

  const buffer = fs.readFileSync(resolvedPath);
  let content: string;
  try {
    content = decodeUtf8Strict(buffer, path.basename(resolvedPath));
  } catch (err) {
    // Not decoded by guess: a wrong guess changes characters without a sign.
    throw new Error(`${path.basename(resolvedPath)} is not UTF-8 text (Excel saves "CSV" in the system's encoding, such as CP949). Save it as "CSV UTF-8" or convert it to UTF-8 first.`, { cause: err });
  }
  const ext = path.extname(resolvedPath).toLowerCase();

  if (ext === '.json') {
    return parseJSON(content);
  } else if (ext === '.csv') {
    return parseCSV(content);
  } else if (ext === '.tsv') {
    return parseCSV(content, '\t');
  } else {
    // Try to detect format
    const trimmed = content.trim();
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      return parseJSON(content);
    }
    return parseCSV(content);
  }
}

// ─── Format Conversion ──────────────────────────────────────────────────────

export function convertToCSV(data: ParsedData): string {
  const escape = (val: string) => {
    if (/[",\r\n]/.test(val) || val !== val.trim()) {
      return '"' + val.replace(/"/g, '""') + '"';
    }
    return val;
  };

  const headerLine = data.headers.map(escape).join(',');
  const dataLines = data.rows.map(row => row.map(escape).join(','));
  return [headerLine, ...dataLines].join('\n');
}

function convertToJSON(data: ParsedData): string {
  // Excel exports formatted but empty columns too: no name and no values.
  const kept = data.headers.map((_, i) => i)
    .filter(i => data.headers[i].trim() !== '' || data.rows.some(row => (row[i] ?? '').trim() !== ''));

  // An object holds one value per name, and only the named columns.
  const names = kept.map(i => data.headers[i]);
  const duplicate = names.find((h, i) => names.indexOf(h) !== i);
  if (duplicate !== undefined) {
    throw new Error(`The column name "${duplicate}" occurs more than once; JSON would keep only one of these columns. Rename the columns first.`);
  }
  const tooLong = data.rows.findIndex(row => row.slice(data.headers.length).some(cell => cell !== ''));
  if (tooLong !== -1) {
    throw new Error(`Data row ${tooLong + 1} has ${data.rows[tooLong].length} cells, but there are only ${data.headers.length} columns; JSON would lose the extra cells. Fix the row first (does a value need quotes?).`);
  }

  // fromEntries also keeps a column named __proto__, which assignment loses.
  const objects = data.rows.map(row => Object.fromEntries(kept.map(i => [data.headers[i], row[i] || ''])));
  return JSON.stringify(objects, null, 2);
}

// ─── Preview Display ─────────────────────────────────────────────────────────

function showDataPreview(data: ParsedData, filePath: string): void {

  console.log(commandHeader('Orion Data Helper', [
    ['File', colors.file(path.resolve(filePath))],
    ['Format', data.format.toUpperCase()],
    ['Rows', String(data.totalRows)],
    ['Columns', String(data.headers.length)],
  ]));

  // Show column names
  if (data.headers.length > 0) {
    console.log(`  ${palette.violet.bold('Columns')}`);
    const colList = data.headers.map((h, i) => `  ${palette.dim(`${i + 1}.`)} ${palette.blue(h)}`);
    for (const col of colList) {
      console.log(col);
    }
    console.log();
  }

  // Show data preview table
  if (data.rows.length > 0) {
    console.log(divider('Preview'));
    console.log();

    const previewRows = data.rows.slice(0, MAX_PREVIEW_ROWS);
    const truncatedHeaders = data.headers.map(h =>
      h.length > 15 ? h.substring(0, 12) + '...' : h
    );

    const truncatedRows = previewRows.map(row =>
      row.map(cell => {
        const val = cell || '';
        return val.length > 20 ? val.substring(0, 17) + '...' : val;
      })
    );

    console.log(uiTable(truncatedHeaders, truncatedRows));

    if (data.totalRows > MAX_PREVIEW_ROWS) {
      console.log(`  ${palette.dim(`... and ${data.totalRows - MAX_PREVIEW_ROWS} more rows`)}`);
    }
    console.log();
  }
}

// ─── Data for the AI ─────────────────────────────────────────────────────────

/**
 * The data as sent to the AI: all of it, or as many whole rows as fit. `note`
 * says what was left out; without it the AI presents totals over a part of
 * the file as if they covered all of it.
 */
export function dataForPrompt(data: ParsedData, maxChars = MAX_DATA_SIZE): { text: string; format: string; note?: string } {
  if (data.rawContent.length <= maxChars) return { text: data.rawContent, format: data.format };

  // The rows are written out again as CSV, so a cut never falls inside one.
  if (!data.problem) {
    const lines = [convertToCSV({ ...data, rows: [] })];
    let length = lines[0].length;
    for (const row of data.rows) {
      const line = convertToCSV({ ...data, headers: row, rows: [] });
      length += line.length + 1;
      if (length > maxChars) break;
      lines.push(line);
    }
    if (lines.length > 1) {
      return {
        text: lines.join('\n'),
        format: 'csv',
        note: `Only the first ${lines.length - 1} of ${data.totalRows} rows fit and are sent to the AI`,
      };
    }
  }
  return {
    text: data.rawContent.slice(0, maxChars),
    format: data.format,
    note: `Only the first ${maxChars} of ${data.rawContent.length} characters of the file fit and are sent to the AI`,
  };
}

/** The sentence that tells the AI about a cut, or nothing. */
function promptNote(note?: string): string {
  return note
    ? `IMPORTANT: ${note.replace('sent to the AI', 'shown below')}. Say so in your answer, and do not present counts, totals, minimums or maximums as if they covered the whole file.\n\n`
    : '';
}

// ─── AI Analysis ─────────────────────────────────────────────────────────────

async function analyzeData(data: ParsedData, filePath: string): Promise<void> {
  showDataPreview(data, filePath);

  console.log(divider('AI Analysis'));
  console.log();

  const sent = dataForPrompt(data);
  if (sent.note) printWarning(`${sent.note}; the answer does not cover the rest.`);

  const spinner = startSpinner('AI is analyzing your data...');

  const userMessage =
    `Analyze this ${data.format.toUpperCase()} data (${data.totalRows} rows, ${data.headers.length} columns):\n` +
    `Columns: ${data.headers.join(', ')}\n\n` +
    promptNote(sent.note) +
    `\`\`\`${sent.format}\n${sent.text}\n\`\`\``;

  try {
    const { callbacks, getResponse } = createStreamHandler(spinner, {
      markdown: true,
    });

    await askAI(CSV_ANALYSIS_PROMPT, userMessage, callbacks);

    jsonOutput('csv-analyze', {
      file: path.resolve(filePath),
      format: data.format,
      rows: data.totalRows,
      columns: data.headers.length,
      headers: data.headers,
      truncated: sent.note ?? null,
      analysis: getResponse(),
    });
  } catch (err: any) {
    printCommandError(err, 'csv', 'Run `orion config` to check your AI provider settings.');
    process.exit(1);
  }
}

// ─── Natural Language Query ──────────────────────────────────────────────────

async function queryData(data: ParsedData, filePath: string, query: string): Promise<void> {
  showDataPreview(data, filePath);

  console.log(divider('Query'));
  console.log();
  console.log(`  ${palette.violet.bold('Q:')} ${query}`);
  console.log();

  const sent = dataForPrompt(data);
  if (sent.note) printWarning(`${sent.note}; the answer does not cover the rest.`);

  const spinner = startSpinner('AI is querying your data...');

  const userMessage =
    `Data (${data.format.toUpperCase()}, ${data.totalRows} rows, columns: ${data.headers.join(', ')}):\n\n` +
    promptNote(sent.note) +
    `\`\`\`${sent.format}\n${sent.text}\n\`\`\`\n\n` +
    `Question: ${query}`;

  try {
    const { callbacks, getResponse } = createStreamHandler(spinner, {
      markdown: true,
    });

    await askAI(CSV_QUERY_PROMPT, userMessage, callbacks);

    jsonOutput('csv-query', {
      file: path.resolve(filePath),
      query,
      truncated: sent.note ?? null,
      answer: getResponse(),
    });
  } catch (err: any) {
    printCommandError(err, 'csv', 'Run `orion config` to check your AI provider settings.');
    process.exit(1);
  }
}

// ─── Convert Mode ────────────────────────────────────────────────────────────

function convertData(data: ParsedData, filePath: string, targetFormat: string): void {
  const resolvedPath = path.resolve(filePath);
  const baseName = path.basename(filePath, path.extname(filePath));
  const dir = path.dirname(resolvedPath);

  if (targetFormat !== 'csv' && targetFormat !== 'json') {
    printError(`Unknown target format: ${targetFormat}. Supported: csv, json`);
    process.exit(1);
    return;
  }

  if (data.format === targetFormat) {
    printError(`File is already in ${targetFormat.toUpperCase()} format.`);
    process.exit(1);
    return;
  }

  let output: string;
  const outputExt = `.${targetFormat}`;
  try {
    if (data.problem) throw new Error(data.problem);
    output = targetFormat === 'csv' ? convertToCSV(data) : convertToJSON(data);
  } catch (err: any) {
    printError(err.message);
    printInfo('Nothing was written.');
    console.log();
    process.exit(1);
    return;
  }

  const outputPath = path.join(dir, baseName + outputExt);

  if (fs.existsSync(outputPath)) {
    printError(`Output file already exists: ${colors.file(outputPath)}`);
    printInfo('Nothing was written. Move or delete the existing file first, then run the conversion again:');
    printInfo(`  mv "${outputPath}" "${outputPath}.bak"`);
    console.log();
    process.exit(1);
    return;
  }

  console.log(commandHeader('Orion Data Converter', [
    ['Source', colors.file(resolvedPath)],
    ['Format', `${data.format.toUpperCase()} -> ${targetFormat.toUpperCase()}`],
    ['Rows', String(data.totalRows)],
    ['Columns', String(data.headers.length)],
  ]));

  if (data.leftOut?.length) {
    printWarning(`Only the first array in the file has rows; not in the output: ${data.leftOut.join(', ')}`);
  }

  if (getPipelineOptions().dryRun) {
    printInfo(`Dry run: would write ${data.totalRows} rows as ${targetFormat.toUpperCase()} to ${colors.file(outputPath)}`);
    console.log();
    return;
  }

  fs.writeFileSync(outputPath, output, 'utf-8');

  const sizeKB = (Buffer.byteLength(output, 'utf-8') / 1024).toFixed(1);
  printSuccess(`Converted ${data.totalRows} rows to ${targetFormat.toUpperCase()}`);
  printInfo(`Output: ${colors.file(outputPath)} (${sizeKB}KB)`);
  console.log();

  jsonOutput('csv-convert', {
    source: resolvedPath,
    output: outputPath,
    fromFormat: data.format,
    toFormat: targetFormat,
    rows: data.totalRows,
    columns: data.headers.length,
  });
}

// ─── Command Entry Point ────────────────────────────────────────────────────

export interface CsvCommandOptions {
  query?: string;
  convert?: string;
}

export async function csvCommand(
  file?: string,
  options: CsvCommandOptions = {}
): Promise<void> {
  if (!file) {
    console.log();
    printError('Please provide a data file path.');
    console.log();
    console.log(`  ${palette.violet.bold('Usage:')}`);
    console.log(`  ${palette.dim('  orion csv data.csv                              # AI analyzes CSV data')}`);
    console.log(`  ${palette.dim('  orion csv data.csv --query "top 5 by revenue"   # Natural language query')}`);
    console.log(`  ${palette.dim('  orion csv data.json --convert csv               # JSON to CSV conversion')}`);
    console.log(`  ${palette.dim('  orion csv data.csv --convert json               # CSV to JSON conversion')}`);
    console.log();
    process.exit(1);
  }

  // Load and parse the data file
  let data: ParsedData;
  try {
    data = loadDataFile(file);
  } catch (err: any) {
    printError(err.message || 'Failed to parse data file.');
    console.log();
    process.exit(1);
    return;
  }

  if (data.rows.length === 0 && data.headers.length === 0) {
    printError('The data file appears to be empty.');
    console.log();
    process.exit(1);
    return;
  }

  // Route to the appropriate mode
  if (options.convert) {
    convertData(data, file, options.convert.toLowerCase());
  } else if (options.query) {
    await queryData(data, file, options.query);
  } else {
    await analyzeData(data, file);
  }
}
