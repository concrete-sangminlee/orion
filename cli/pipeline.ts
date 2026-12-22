/**
 * Orion CLI - Pipeline / Non-Interactive Mode
 * Supports --json, --yes, --no-color, --quiet flags for CI/CD pipelines
 */

export interface PipelineOptions {
  json: boolean;
  yes: boolean;
  noColor: boolean;
  quiet: boolean;
  dryRun: boolean;
}

let pipelineOpts: PipelineOptions = { json: false, yes: false, noColor: false, quiet: false, dryRun: false };

export function setPipelineOptions(opts: Partial<PipelineOptions>) {
  pipelineOpts = { ...pipelineOpts, ...opts };
}

/**
 * With --json, stdout carries only JSON. Most commands also print headers and
 * tables with console.log, which made `orion --json todo | jq` fail; the CLI
 * sends that output to stderr instead, where it is still seen.
 */
export function sendHumanOutputToStderr(): void {
  console.log = (...args: unknown[]) => console.error(...args);
  console.info = (...args: unknown[]) => console.error(...args);
}

/** Write one JSON document to stdout (the only thing on stdout under --json). */
export function writeJson(value: unknown, indent?: number): void {
  process.stdout.write(`${JSON.stringify(value, null, indent)}\n`);
}

// The command being run, for cost and usage records (set before each action).
let activeCommandName = 'unknown';

export function setActiveCommandName(name: string): void {
  activeCommandName = name;
}

export function getActiveCommandName(): string {
  return activeCommandName;
}

export function getPipelineOptions(): PipelineOptions {
  return pipelineOpts;
}

/**
 * True under --dry-run, after saying what `change` ("delete snippet x") would
 * have done: `if (isDryRun('…')) return;` goes right before the first write.
 */
export function isDryRun(change: string): boolean {
  if (!pipelineOpts.dryRun) return false;
  console.log(`  Dry run: would ${change}. Nothing was changed.`);
  return true;
}

export function jsonOutput(type: string, data: any) {
  if (pipelineOpts.json) {
    writeJson({ type, data, timestamp: new Date().toISOString() });
  }
}
