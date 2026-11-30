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

export function jsonOutput(type: string, data: any) {
  if (pipelineOpts.json) {
    console.log(JSON.stringify({ type, data, timestamp: new Date().toISOString() }));
  }
}
