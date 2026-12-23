/**
 * Orion CLI - Cron Expression Helper
 * Generate, explain, and preview cron schedule expressions.
 *
 * Usage:
 *   orion cron "every monday at 9am"       # Generate cron expression
 *   orion cron --explain "0 9 * * 1"       # Explain cron expression
 *   orion cron --next "0 9 * * 1" 5        # Show next 5 execution times
 */

import { askAI } from '../ai-client.js';
import {
  colors,
  startSpinner,
  stopSpinner,
} from '../utils.js';
import {
  createStreamHandler,
  printCommandError,
} from '../shared.js';
import { readStdin } from '../stdin.js';
import { commandHeader, palette } from '../ui.js';

// ─── System Prompts ─────────────────────────────────────────────────────────

const CRON_GENERATE_PROMPT = `You are Orion, an expert at cron expressions. Generate a cron expression from a natural language description.

Your response MUST follow this exact format:

## Cron Expression

\`\`\`
<expression>
\`\`\`

## Breakdown

| Field | Value | Meaning |
|-------|-------|---------|
| Minute | 0 | At minute 0 |
| Hour | 9 | At 9 AM |
| Day of Month | * | Every day |
| Month | * | Every month |
| Day of Week | 1 | Monday |

## In Plain English

One clear sentence: "Runs every Monday at 9:00 AM"

## Next 5 Executions

Assuming current time, list the next 5 times this would run:
1. Monday, Jan 6, 2025 at 09:00 AM
2. Monday, Jan 13, 2025 at 09:00 AM
...

## Cron Format Reference

\`\`\`
\u250C\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 minute (0-59)
\u2502 \u250C\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 hour (0-23)
\u2502 \u2502 \u250C\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 day of month (1-31)
\u2502 \u2502 \u2502 \u250C\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 month (1-12)
\u2502 \u2502 \u2502 \u2502 \u250C\u2500\u2500\u2500\u2500\u2500\u2500 day of week (0-7, 0 and 7 = Sunday)
\u2502 \u2502 \u2502 \u2502 \u2502
* * * * *
\`\`\`

## Useful Tips
- Any relevant tips about this specific schedule pattern.

Rules:
- Use standard 5-field cron format (minute, hour, day-of-month, month, day-of-week)
- Always verify the expression matches the description
- Show next execution times based on current date/time
- Include the visual cron format diagram
- Mention if the description is ambiguous and provide the most common interpretation`;

const CRON_EXPLAIN_PROMPT = `You are Orion, an expert at explaining cron expressions. Break down the given cron expression into clear, understandable components.

Format your explanation as:

## Cron Expression Analysis

\`\`\`
<the expression>
\`\`\`

## In Plain English

One clear sentence describing when this runs.

## Field Breakdown

| Field | Value | Meaning |
|-------|-------|---------|
| Minute (0-59) | value | explanation |
| Hour (0-23) | value | explanation |
| Day of Month (1-31) | value | explanation |
| Month (1-12) | value | explanation |
| Day of Week (0-7) | value | explanation |

## Visual Schedule

\`\`\`
\u250C\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 minute
\u2502 \u250C\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 hour
\u2502 \u2502 \u250C\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 day of month
\u2502 \u2502 \u2502 \u250C\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 month
\u2502 \u2502 \u2502 \u2502 \u250C\u2500\u2500\u2500\u2500\u2500\u2500 day of week
\u2502 \u2502 \u2502 \u2502 \u2502
X X X X X  \u2190 annotated values
\`\`\`

## Next 5 Executions

Based on current date/time:
1. ...
2. ...

## Common Use Cases

When this type of schedule is typically used.

## Potential Issues
- Any edge cases (e.g., runs on Feb 30th = never, daylight saving time, etc.)

Rules:
- Explain every field clearly
- Handle special characters: * , - / L W # ?
- Note any platform-specific differences (6-field vs 5-field)
- Warn about common mistakes or edge cases`;

// ─── Cron Parsing Utilities ─────────────────────────────────────────────────

interface CronField {
  name: string;
  min: number;
  max: number;
  names?: string[];
}

const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

const SECOND_FIELD: CronField = { name: 'Second', min: 0, max: 59 };
const CRON_FIELDS: CronField[] = [
  { name: 'Minute', min: 0, max: 59 },
  { name: 'Hour', min: 0, max: 23 },
  { name: 'Day of Month', min: 1, max: 31 },
  { name: 'Month', min: 1, max: 12, names: MONTH_NAMES },
  { name: 'Day of Week', min: 0, max: 7, names: DAY_NAMES }, // 0 and 7 are Sunday
];

const CRON_MACROS: Record<string, string> = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};

export interface CronSchedule {
  /** The fields as written, with their names. */
  fields: { name: string; value: string }[];
  seconds: Set<number>;
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  /** The field starts with `*`, so it does not restrict the day (as in cron itself). */
  anyDayOfMonth: boolean;
  anyDayOfWeek: boolean;
  /** The hour field starts with `*`. */
  anyHour: boolean;
}

function parseCronValue(text: string, field: CronField): number {
  const named = field.names?.indexOf(text.toUpperCase()) ?? -1;
  if (named >= 0) return named + field.min;
  if (!/^\d{1,2}$/.test(text)) {
    throw new Error(`${field.name}: "${text}" is not a ${field.names ? `number or a name such as ${field.names[1]}` : 'number'}.`);
  }
  const value = parseInt(text, 10);
  if (value < field.min || value > field.max) {
    throw new Error(`${field.name}: ${value} is out of range (${field.min}-${field.max}).`);
  }
  return value;
}

function parseCronField(text: string, field: CronField): Set<number> {
  const values = new Set<number>();

  for (const part of text.split(',')) {
    const match = part.match(/^([^/-]+)(?:-([^/-]+))?(?:\/([^/-]+))?$/);
    if (!match || (match[1] === '*' && match[2] !== undefined)) {
      throw new Error(`${field.name}: "${part}" is not a value, a range (1-5) or a step (*/10).`);
    }
    const [, first, last, stepText] = match;

    let step = 1;
    if (stepText !== undefined) {
      step = /^\d{1,2}$/.test(stepText) ? parseInt(stepText, 10) : 0;
      if (step < 1) throw new Error(`${field.name}: the step in "${part}" must be a number, 1 or more.`);
    }

    const start = first === '*' ? field.min : parseCronValue(first, field);
    let end: number;
    if (last !== undefined) {
      end = parseCronValue(last, field);
      if (last.toUpperCase() === 'SUN') end = 7; // FRI-SUN
    } else {
      // `5/15` counts from 5 to the end of the range.
      end = first === '*' || stepText !== undefined ? field.max : start;
    }
    if (end < start) throw new Error(`${field.name}: the range "${part}" runs backwards.`);

    for (let i = start; i <= end; i += step) {
      values.add(field.names === DAY_NAMES && i === 7 ? 0 : i);
    }
  }

  return values;
}

/** Parses a 5-field cron expression, one with seconds first, or an @macro. Throws on anything invalid. */
export function parseCronExpression(expr: string): CronSchedule {
  let trimmed = expr.trim();
  if (trimmed.startsWith('@')) {
    const macro = CRON_MACROS[trimmed.toLowerCase()];
    if (!macro) {
      throw new Error(trimmed.toLowerCase() === '@reboot'
        ? '@reboot runs at startup, so it has no execution times.'
        : `Unknown shorthand "${trimmed}". Use one of: ${Object.keys(CRON_MACROS).join(', ')}.`);
    }
    trimmed = macro;
  }

  const texts = trimmed.split(/\s+/).filter(Boolean);
  if (texts.length !== 5 && texts.length !== 6) {
    throw new Error(`Expected 5 fields (or 6 with seconds first), got ${texts.length}.`);
  }
  const defs = texts.length === 6 ? [SECOND_FIELD, ...CRON_FIELDS] : CRON_FIELDS;
  const parsed = texts.map((text, i) => parseCronField(text, defs[i]));
  if (texts.length === 5) parsed.unshift(new Set([0]));
  const [seconds, minutes, hours, daysOfMonth, months, daysOfWeek] = parsed;
  const [, hourText, dayText, , weekdayText] = texts.slice(-5);

  return {
    fields: texts.map((value, i) => ({ name: defs[i].name, value })),
    seconds, minutes, hours, daysOfMonth, months, daysOfWeek,
    anyDayOfMonth: dayText.startsWith('*'),
    anyDayOfWeek: weekdayText.startsWith('*'),
    anyHour: hourText.startsWith('*'),
  };
}

/** How far ahead to look: February 29 can be 8 years away (around 2100). */
const SEARCH_YEARS = 8;

export function getNextExecutions(schedule: CronSchedule, count: number, now = new Date()): Date[] {
  const results: Date[] = [];
  const seconds = [...schedule.seconds].sort((a, b) => a - b);
  const wallClock = (d: Date) => `${d.getHours()}:${d.getMinutes()}`;

  for (let offset = 0; offset <= SEARCH_YEARS * 366; offset++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    if (!schedule.months.has(day.getMonth() + 1)) continue;
    const inMonth = schedule.daysOfMonth.has(day.getDate());
    const inWeek = schedule.daysOfWeek.has(day.getDay());
    // When both day fields are restricted, either one is enough (POSIX).
    const dayOk = schedule.anyDayOfMonth || schedule.anyDayOfWeek ? inMonth && inWeek : inMonth || inWeek;
    if (!dayOk) continue;

    // Real minutes from midnight to midnight, not hours times minutes: on the
    // days the clocks change, an hour is missing or occurs twice. A time in the
    // missing hour is left out; one in the repeated hour is listed once, unless
    // the job runs every hour.
    const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
    const seen = new Set<string>();
    for (let time = day.getTime(); time < end; time += 60000) {
      const minute = new Date(time);
      if (!schedule.hours.has(minute.getHours()) || !schedule.minutes.has(minute.getMinutes())) continue;
      if (!schedule.anyHour) {
        if (seen.has(wallClock(minute))) continue;
        seen.add(wallClock(minute));
      }
      for (const second of seconds) {
        const run = new Date(time + second * 1000);
        if (run.getTime() <= now.getTime()) continue;
        results.push(run);
        if (results.length >= count) return results;
      }
    }
  }

  return results;
}

function formatDate(date: Date): string {
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const dayName = days[date.getDay()];
  const monthName = months[date.getMonth()];
  const day = date.getDate();
  const year = date.getFullYear();
  const hours = date.getHours();
  const seconds = date.getSeconds();
  const minutes = date.getMinutes().toString().padStart(2, '0') + (seconds ? `:${seconds.toString().padStart(2, '0')}` : '');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  const hour12 = hours % 12 || 12;

  return `${dayName}, ${monthName} ${day}, ${year} at ${hour12}:${minutes} ${ampm}`;
}

// ─── Subcommands ────────────────────────────────────────────────────────────

function printInvalidCron(cronExpr: string, reason: string): void {
  console.log(`  ${colors.error('Invalid cron expression:')} "${cronExpr}"`);
  console.log(`  ${reason}`);
  console.log(`  ${palette.dim('Expected format: "minute hour day-of-month month day-of-week"')}`);
  console.log(`  ${palette.dim('Example: "0 9 * * 1" (every Monday at 9 AM)')}`);
  console.log();
  process.exitCode = 1;
}

async function showNextExecutions(cronExpr: string, count: number): Promise<void> {
  console.log(commandHeader('Orion Cron Helper', [
    ['Mode', 'Next Executions'],
    ['Expression', `"${cronExpr}"`],
    ['Count', String(count)],
  ]));
  console.log();

  let schedule: CronSchedule;
  try {
    schedule = parseCronExpression(cronExpr);
  } catch (err: any) {
    printInvalidCron(cronExpr, err.message);
    return;
  }

  const spinner = startSpinner('Calculating next execution times...');

  const executions = getNextExecutions(schedule, count);

  stopSpinner(spinner, `Calculated ${executions.length} execution time(s)`);
  console.log();

  if (executions.length === 0) {
    console.log(`  ${palette.yellow('!')} No executions found within the next ${SEARCH_YEARS} years.`);
    console.log(`  ${palette.dim('The date it asks for may not exist (such as February 30).')}`);
    console.log();
    return;
  }

  // Display cron breakdown
  console.log(`  ${palette.violet.bold('Expression:')} ${cronExpr}`);
  console.log();
  console.log(`  ${palette.dim('Field Breakdown:')}`);

  for (const field of schedule.fields) {
    console.log(`    ${palette.dim(field.name.padEnd(15))} ${field.value}`);
  }
  console.log();

  // Display execution times
  console.log(`  ${palette.violet.bold(`Next ${executions.length} Execution(s):`)}`);
  console.log();

  for (let i = 0; i < executions.length; i++) {
    const exec = executions[i];
    const now = new Date();
    const diffMs = exec.getTime() - now.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    let relativeTime: string;
    if (diffDays > 0) {
      relativeTime = `in ${diffDays}d ${diffHours % 24}h`;
    } else if (diffHours > 0) {
      relativeTime = `in ${diffHours}h ${diffMins % 60}m`;
    } else {
      relativeTime = `in ${diffMins}m`;
    }

    console.log(`    ${palette.green(`${i + 1}.`)} ${formatDate(exec)}  ${palette.dim(`(${relativeTime})`)}`);
  }

  console.log();
}

/**
 * The schedule in a line that may go on with a command, as in a crontab
 * (`0 5 * * * /usr/bin/backup`, `@daily backup`). A sixth word that could be a
 * cron field (seconds first, or a year last) is not a command.
 */
function scheduleOf(line: string): string {
  const words = line.trim().split(/\s+/);
  if (words[0].startsWith('@')) return words[0];
  const isField = /^(?:[\d*,\-/?#LW]|(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC|SUN|MON|TUE|WED|THU|FRI|SAT)(?![a-z]))+$/i;
  return words.length > 5 && !isField.test(words[5]) ? words.slice(0, 5).join(' ') : line.trim();
}

async function explainCron(cronExpr: string): Promise<void> {
  console.log(commandHeader('Orion Cron Helper', [
    ['Mode', 'Explain'],
    ['Expression', `"${cronExpr}"`],
  ]));
  console.log();

  // First show local computation of next executions
  const expression = scheduleOf(cronExpr);
  let schedule: CronSchedule | null = null;
  try {
    schedule = parseCronExpression(expression);
  } catch (err: any) {
    // Quartz and other dialects have more (`?`, `L`, `W`, `#`, a year field):
    // no local preview for those, nor for `@every 5m` (Go, Kubernetes), but the
    // AI can explain them.
    if (!/[?#]|(?:^|\s)L|\dL|\dW|^@(?:reboot|every)$/i.test(expression)) {
      printInvalidCron(cronExpr, err.message);
      return;
    }
  }
  if (schedule) {
    const nextExecs = getNextExecutions(schedule, 3);
    if (nextExecs.length > 0) {
      console.log(`  ${palette.dim('Quick preview - next runs:')}`);
      for (const exec of nextExecs) {
        console.log(`    ${palette.dim('\u2022')} ${formatDate(exec)}`);
      }
      console.log();
    }
  }

  const spinner = startSpinner('Analyzing cron expression...');

  const { callbacks } = createStreamHandler(spinner, {
    markdown: true,
  });

  try {
    const userMessage = `Explain this cron expression in detail: ${cronExpr}

Current date/time for reference: ${new Date().toISOString()}`;

    await askAI(CRON_EXPLAIN_PROMPT, userMessage, callbacks);
    console.log();
  } catch (err: any) {
    printCommandError(err, 'cron', 'Run `orion config` to check your AI provider settings.');
    process.exit(1);
  }
}

async function generateCron(description: string): Promise<void> {
  console.log(commandHeader('Orion Cron Helper', [
    ['Mode', 'Generate'],
    ['Description', `"${description}"`],
  ]));
  console.log();

  const spinner = startSpinner('Generating cron expression...');

  const { callbacks } = createStreamHandler(spinner, {
    markdown: true,
  });

  try {
    const userMessage = `Generate a cron expression for: ${description}

Current date/time for calculating next executions: ${new Date().toISOString()}`;

    await askAI(CRON_GENERATE_PROMPT, userMessage, callbacks);
    console.log();
  } catch (err: any) {
    printCommandError(err, 'cron', 'Run `orion config` to check your AI provider settings.');
    process.exit(1);
  }
}

// ─── Command Entry Point ────────────────────────────────────────────────────

export async function cronHelperCommand(
  query?: string,
  options: { explain?: string; next?: string; count?: string } = {},
): Promise<void> {

  // Mode: Show next N execution times
  if (options.next) {
    const cronExpr = options.next;
    const count = parseInt(options.count || query || '5', 10);
    const validCount = isNaN(count) || count < 1 ? 5 : Math.min(count, 25);
    await showNextExecutions(cronExpr, validCount);
    return;
  }

  // Mode: Explain cron expression
  if (options.explain) {
    await explainCron(options.explain);
    return;
  }

  // Mode: Generate cron from natural language
  if (!query) {
    const stdinData = await readStdin();
    if (stdinData) {
      query = stdinData.trim();
    }
  }

  if (!query) {
    console.log();
    console.log(`  ${colors.error('Please provide a schedule description or cron expression.')}`);
    console.log();
    console.log(`  ${palette.violet.bold('Usage:')}`);
    console.log(`    ${palette.dim('orion cron "every monday at 9am"       # Generate cron expression')}`);
    console.log(`    ${palette.dim('orion cron --explain "0 9 * * 1"       # Explain cron expression')}`);
    console.log(`    ${palette.dim('orion cron --next "0 9 * * 1" 5        # Show next 5 executions')}`);
    console.log();
    console.log(`  ${palette.violet.bold('More examples:')}`);
    console.log(`    ${palette.dim('orion cron "twice a day at 8am and 6pm"')}`);
    console.log(`    ${palette.dim('orion cron "every 15 minutes during business hours"')}`);
    console.log(`    ${palette.dim('orion cron "first day of every month at midnight"')}`);
    console.log(`    ${palette.dim('orion cron --explain "*/5 9-17 * * 1-5"')}`);
    console.log(`    ${palette.dim('orion cron --next "0 0 1 * *" 12')}`);
    console.log();
    process.exit(1);
  }

  await generateCron(query);
}
