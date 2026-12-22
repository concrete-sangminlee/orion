/**
 * Orion CLI - Profile Management Command
 * Create, list, switch, delete, export, and import configuration profiles.
 * Profiles are stored in ~/.orion/profiles/<name>.json
 *
 * Usage:
 *   orion profile list                     # List all profiles
 *   orion profile create work              # Create a profile named "work"
 *   orion profile use work                 # Switch to "work" profile
 *   orion profile delete work              # Delete a profile
 *   orion profile export work              # Export profile as JSON
 *   orion profile import profile.json      # Import profile from JSON
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import inquirer from 'inquirer';
import { getPipelineOptions, isDryRun } from '../pipeline.js';
import {
  colors,
  printInfo,
  printSuccess,
  printError,
  printWarning,
  readConfig,
  writeConfig,
  writePrivateFile,
  ensureConfigDir,
  maskApiKey,
  type OrionConfig,
} from '../utils.js';
import { DEFAULT_MODELS, type AIProvider } from '../ai-client.js';
import {
  commandHeader,
  statusLine,
  divider,
  palette,
  table as uiTable,
  keyValue,
  timeAgo,
} from '../ui.js';

// ─── Constants ──────────────────────────────────────────────────────────────

const PROFILES_DIR = path.join(os.homedir(), '.orion', 'profiles');
const ACTIVE_PROFILE_FILE = path.join(os.homedir(), '.orion', 'active-profile');
const DEFAULT_PROFILE_NAME = 'default';

// ─── Types ──────────────────────────────────────────────────────────────────

interface ProfileData {
  name: string;
  createdAt: string;
  updatedAt: string;
  config: OrionConfig;
}

// ─── Profile Storage ────────────────────────────────────────────────────────

function ensureProfilesDir(): void {
  ensureConfigDir();
  if (!fs.existsSync(PROFILES_DIR)) {
    fs.mkdirSync(PROFILES_DIR, { recursive: true, mode: 0o700 });
  }
}

function sanitizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function getProfilePath(name: string): string {
  return path.join(PROFILES_DIR, `${sanitizeName(name)}.json`);
}

function loadProfile(name: string): ProfileData | null {
  const filePath = getProfilePath(name);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as ProfileData;
  } catch {
    return null;
  }
}

function saveProfile(profile: ProfileData): void {
  ensureProfilesDir();
  profile.updatedAt = new Date().toISOString();
  const filePath = getProfilePath(profile.name);
  // Profiles may hold API keys.
  writePrivateFile(filePath, JSON.stringify(profile, null, 2));
}

function deleteProfileFile(name: string): boolean {
  const filePath = getProfilePath(name);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
    return true;
  }
  return false;
}

function loadAllProfiles(): ProfileData[] {
  ensureProfilesDir();
  const profiles: ProfileData[] = [];

  try {
    const files = fs.readdirSync(PROFILES_DIR)
      .filter(f => f.endsWith('.json'))
      .sort();

    for (const file of files) {
      try {
        const raw = fs.readFileSync(path.join(PROFILES_DIR, file), 'utf-8');
        profiles.push(JSON.parse(raw) as ProfileData);
      } catch { /* skip corrupt files */ }
    }
  } catch { /* directory not readable */ }

  return profiles;
}

function getActiveProfileName(): string {
  try {
    if (fs.existsSync(ACTIVE_PROFILE_FILE)) {
      const name = fs.readFileSync(ACTIVE_PROFILE_FILE, 'utf-8').trim();
      if (name) return name;
    }
  } catch { /* ignore */ }
  return DEFAULT_PROFILE_NAME;
}

function setActiveProfileName(name: string): void {
  ensureConfigDir();
  fs.writeFileSync(ACTIVE_PROFILE_FILE, sanitizeName(name), 'utf-8');
}

// ─── Profile Display Helpers ────────────────────────────────────────────────

function formatApiKeyStatus(config: OrionConfig): string {
  const keys: string[] = [];
  if (config.anthropicApiKey) keys.push('Anthropic');
  if (config.openaiApiKey) keys.push('OpenAI');
  if (keys.length === 0) return palette.dim('none');
  return palette.green(keys.join(', '));
}

// ─── Subcommands ────────────────────────────────────────────────────────────

async function listAction(): Promise<void> {
  console.log(commandHeader('Orion Profiles', [
    ['Store', PROFILES_DIR],
  ]));

  const profiles = loadAllProfiles();
  const activeProfile = getActiveProfileName();

  if (profiles.length === 0) {
    console.log();
    console.log(statusLine('i', palette.dim('No profiles found.')));
    console.log(`  ${palette.dim('Create one with: orion profile create "work"')}`);
    console.log();

    // Show current config as the implicit default
    const currentConfig = readConfig();
    console.log(divider('Active Configuration (no profile)'));
    console.log();
    console.log(keyValue([
      ['Provider', currentConfig.provider || 'auto'],
      ['Model', currentConfig.model || 'default'],
      ['Max Tokens', String(currentConfig.maxTokens ?? 4096)],
      ['Temperature', String(currentConfig.temperature ?? 0.7)],
    ]));
    console.log();
    return;
  }

  const headers = ['Name', 'Provider', 'Model', 'API Keys', 'Updated', 'Status'];
  const rows: string[][] = [];

  for (const p of profiles) {
    const isActive = sanitizeName(p.name) === sanitizeName(activeProfile);
    rows.push([
      isActive ? palette.violet.bold(p.name) : p.name,
      p.config.provider || 'auto',
      p.config.model || 'default',
      formatApiKeyStatus(p.config),
      timeAgo(new Date(p.updatedAt)),
      isActive ? palette.green('active') : palette.dim('--'),
    ]);
  }

  console.log();
  console.log(uiTable(headers, rows));
  console.log();
  console.log(`  ${palette.dim(`${profiles.length} profile(s) total`)}`);
  console.log(`  ${palette.dim(`Active: ${activeProfile}`)}`);
  console.log();
}

async function createAction(name: string): Promise<void> {
  const sanitized = sanitizeName(name);
  if (!sanitized) {
    printError('Invalid profile name. Use alphanumeric characters, hyphens, and underscores.');
    process.exit(1);
  }

  const existing = loadProfile(sanitized);
  if (existing) {
    printWarning(`Profile "${sanitized}" already exists. Use ${colors.command(`orion profile use ${sanitized}`)} to switch.`);
    process.exit(1);
  }

  console.log(commandHeader('Orion Profile: Create', [
    ['Name', sanitized],
  ]));

  // Interactive prompts to configure the profile
  const { provider } = await inquirer.prompt([
    {
      type: 'select',
      name: 'provider',
      message: 'Select AI provider for this profile:',
      choices: [
        { name: 'Ollama (local, free, private)', value: 'ollama' },
        { name: 'Anthropic (Claude)', value: 'anthropic' },
        { name: 'OpenAI (GPT)', value: 'openai' },
      ],
    },
  ]);

  const { model } = await inquirer.prompt([
    {
      type: 'input',
      name: 'model',
      message: 'Default model:',
      default: DEFAULT_MODELS[provider as AIProvider] ?? DEFAULT_MODELS.ollama,
    },
  ]);

  const config: OrionConfig = {
    provider,
    model: model.trim(),
    maxTokens: 4096,
    temperature: 0.7,
  };

  // Ask for API key if cloud provider
  if (provider === 'anthropic') {
    const { key } = await inquirer.prompt([
      {
        type: 'password',
        name: 'key',
        message: 'Anthropic API key (Enter to skip):',
        mask: '*',
      },
    ]);
    if (key.trim()) config.anthropicApiKey = key.trim();
  } else if (provider === 'openai') {
    const { key } = await inquirer.prompt([
      {
        type: 'password',
        name: 'key',
        message: 'OpenAI API key (Enter to skip):',
        mask: '*',
      },
    ]);
    if (key.trim()) config.openaiApiKey = key.trim();
  } else {
    const { host } = await inquirer.prompt([
      {
        type: 'input',
        name: 'host',
        message: 'Ollama host URL:',
        default: 'http://localhost:11434',
      },
    ]);
    config.ollamaHost = host.trim();
  }

  // Temperature and max tokens
  const { maxTokens } = await inquirer.prompt([
    {
      type: 'number',
      name: 'maxTokens',
      message: 'Max tokens (256-32768):',
      default: 4096,
      validate: (val: number) => (val >= 256 && val <= 32768) || 'Must be between 256 and 32768.',
    },
  ]);
  config.maxTokens = maxTokens;

  const { temperature } = await inquirer.prompt([
    {
      type: 'number',
      name: 'temperature',
      message: 'Temperature (0.0-2.0):',
      default: 0.7,
      validate: (val: number) => (val >= 0 && val <= 2) || 'Must be between 0.0 and 2.0.',
    },
  ]);
  config.temperature = temperature;

  const now = new Date().toISOString();
  const profile: ProfileData = {
    name: sanitized,
    createdAt: now,
    updatedAt: now,
    config,
  };

  saveProfile(profile);

  console.log();
  console.log(statusLine('\u2713', palette.green(`Profile "${sanitized}" created`)));
  console.log(`    ${palette.dim('Provider:')} ${config.provider}`);
  console.log(`    ${palette.dim('Model:')} ${config.model}`);
  console.log(`    ${palette.dim('Max Tokens:')} ${config.maxTokens}`);
  console.log(`    ${palette.dim('Temperature:')} ${config.temperature}`);
  console.log(`    ${palette.dim('Stored in:')} ${getProfilePath(sanitized)}`);
  console.log();
  printInfo(`Switch to this profile: ${colors.command(`orion profile use ${sanitized}`)}`);
  console.log();
}

const KEY_FIELDS = { anthropicApiKey: 'Anthropic', openaiApiKey: 'OpenAI' } as const;
type KeyField = keyof typeof KEY_FIELDS;
const KEY_FIELD_NAMES = Object.keys(KEY_FIELDS) as KeyField[];
const keyLabels = (fields: KeyField[]) => fields.map(field => KEY_FIELDS[field]).join(' and ');

/** `base-2`, `base-3`, ...: the first without a file, even an unreadable one (it may hold keys). */
function freeProfileName(base: string): string {
  let n = 2;
  while (fs.existsSync(getProfilePath(`${base}-${n}`))) n++;
  return `${base}-${n}`;
}

function isKeyInOtherProfile(name: string, field: KeyField, key: string): boolean {
  return loadAllProfiles().some(p => sanitizeName(String(p.name)) !== name && p.config?.[field] === key);
}

/**
 * Before the stored profile `old` gets the keys of `next`: keep a copy of it
 * under a free name when that replaces a key no other profile has. The key may
 * be the only copy the user has.
 */
function keepReplacedKeys(old: ProfileData, next: OrionConfig): void {
  const name = sanitizeName(old.name);
  const lost = KEY_FIELD_NAMES.filter(field => {
    const key = old.config[field];
    return key && key !== next[field] && !isKeyInOtherProfile(name, field, key);
  });
  if (lost.length === 0) return;
  const copy = freeProfileName(name);
  saveProfile({ ...old, name: copy });
  printInfo(`The ${keyLabels(lost)} API key that profile "${name}" had before was kept in profile "${copy}".`);
}

/**
 * Save what a switch is about to replace in the active config, so switching
 * back restores it. The settings of someone who never used profiles become
 * the `default` profile; otherwise the profile being left keeps its settings
 * and gets the API keys now in use (added with `orion config`, say).
 */
function saveOutgoingConfig(current: OrionConfig): void {
  const now = new Date().toISOString();
  let name = sanitizeName(getActiveProfileName()) || DEFAULT_PROFILE_NAME;
  let outgoing = loadProfile(name);
  // A `default` profile made by hand and never switched to is not this config,
  // and a file that cannot be read is not to be overwritten.
  if (fs.existsSync(getProfilePath(name)) && (!outgoing?.config || !fs.existsSync(ACTIVE_PROFILE_FILE))) {
    name = freeProfileName(name);
    outgoing = null;
  }

  if (!outgoing) {
    saveProfile({ name, createdAt: now, updatedAt: now, config: current });
    printInfo(`Your current settings were saved as profile "${name}". Switch back with: ${colors.command(`orion profile use ${name}`)}`);
    return;
  }

  const stored = outgoing.config;
  const changed = KEY_FIELD_NAMES.filter(field => current[field] && current[field] !== stored[field]);
  // Another profile's key is no new key for this one: earlier versions could
  // name a profile active while the keys in use were another's.
  const foreign = changed.filter(field => stored[field] && isKeyInOtherProfile(name, field, current[field]!));
  if (foreign.length > 0) {
    printInfo(`The ${keyLabels(foreign)} API key in use is another profile's, so profile "${name}" keeps its own.`);
  }
  const own = changed.filter(field => !foreign.includes(field));
  if (own.length === 0) return;
  const config = { ...stored };
  for (const field of own) config[field] = current[field];
  keepReplacedKeys({ ...outgoing, name }, config);
  saveProfile({ ...outgoing, name, config });
  printInfo(`The ${keyLabels(own)} API key in use was saved in profile "${name}".`);
}

/**
 * After an import changed the config or a profile without switching: name as
 * active only a profile that is really in use, `preferred` first. Otherwise
 * the next switch would save the keys in use into a profile they are not
 * from. Returns the active profile's name, or null.
 */
export function settleActiveProfile(config: OrionConfig, preferred?: unknown): string | null {
  const candidates = [preferred, fs.existsSync(ACTIVE_PROFILE_FILE) ? getActiveProfileName() : null];
  for (const candidate of candidates) {
    const name = typeof candidate === 'string' ? sanitizeName(candidate) : '';
    const stored = name ? loadProfile(name)?.config : undefined;
    if (!stored) continue;
    // What applyProfile leaves in the config: readConfig fills in missing
    // limits, and a profile without a host keeps the current one.
    const inUse = (['provider', 'model', ...KEY_FIELD_NAMES] as const).every(field => (stored[field] ?? '') === (config[field] ?? ''))
      && (stored.maxTokens ?? 4096) === (config.maxTokens ?? 4096)
      && (stored.temperature ?? 0.7) === (config.temperature ?? 0.7)
      && (!stored.ollamaHost || stored.ollamaHost === config.ollamaHost);
    if (inUse) {
      setActiveProfileName(name);
      return name;
    }
  }
  fs.rmSync(ACTIVE_PROFILE_FILE, { force: true });
  return null;
}

/** Make `profile` the active configuration. Returns the config now in use. */
function applyProfile(profile: ProfileData, currentConfig: OrionConfig): OrionConfig {
  const mergedConfig: OrionConfig = {
    ...currentConfig,
    provider: profile.config.provider,
    model: profile.config.model,
    maxTokens: profile.config.maxTokens,
    temperature: profile.config.temperature,
    // A profile uses its own keys only. Keeping the previous profile's key
    // would send this profile's requests to (and bill) the other account.
    anthropicApiKey: profile.config.anthropicApiKey,
    openaiApiKey: profile.config.openaiApiKey,
  };
  if (profile.config.ollamaHost) {
    mergedConfig.ollamaHost = profile.config.ollamaHost;
  }

  writeConfig(mergedConfig);
  setActiveProfileName(profile.name);

  for (const [field, label] of Object.entries(KEY_FIELDS) as [KeyField, string][]) {
    if (currentConfig[field] && !mergedConfig[field]) {
      printWarning(`Profile "${profile.name}" has no ${label} API key, and the previous one is not carried over. Add one with ${colors.command('orion config')} if this profile needs it.`);
    }
  }
  return mergedConfig;
}

async function useAction(name: string): Promise<void> {
  const sanitized = sanitizeName(name);
  const profile = loadProfile(sanitized);

  if (!profile) {
    printError(`Profile "${name}" not found.`);
    const profiles = loadAllProfiles();
    if (profiles.length > 0) {
      printInfo(`Available profiles: ${profiles.map(p => colors.primary(p.name)).join(', ')}`);
    } else {
      printInfo(`Create one with: ${colors.command(`orion profile create "${name}"`)}`);
    }
    process.exit(1);
  }

  console.log(commandHeader('Orion Profile: Switch', [
    ['Profile', sanitized],
  ]));

  if (isDryRun(`switch to profile "${sanitized}"`)) return;

  // Copy profile config to the active Orion config
  const currentConfig = readConfig();
  saveOutgoingConfig(currentConfig);
  // Loaded again: re-selecting the active profile may just have saved a key in it.
  const mergedConfig = applyProfile(loadProfile(sanitized) ?? profile, currentConfig);

  console.log(statusLine('\u2713', palette.green(`Switched to profile "${sanitized}"`)));
  console.log();
  console.log(keyValue([
    ['Provider', mergedConfig.provider || 'auto'],
    ['Model', mergedConfig.model || 'default'],
    ['Max Tokens', String(mergedConfig.maxTokens ?? 4096)],
    ['Temperature', String(mergedConfig.temperature ?? 0.7)],
  ]));
  console.log();
  printSuccess('Active config updated.');
  console.log();
}

async function deleteAction(name: string): Promise<void> {
  const sanitized = sanitizeName(name);

  if (sanitized === DEFAULT_PROFILE_NAME) {
    printError('Cannot delete the default profile.');
    process.exit(1);
  }

  if (!loadProfile(sanitized)) {
    printError(`Profile "${name}" not found.`);
    process.exit(1);
  }

  console.log(commandHeader('Orion Profile: Delete'));

  if (isDryRun(`delete profile "${sanitized}"`)) return;

  // --yes skips the confirmation (non-interactive / CI)
  const { confirm } = getPipelineOptions().yes ? { confirm: true } : await inquirer.prompt([
    {
      type: 'confirm',
      name: 'confirm',
      message: `Delete profile "${sanitized}" permanently?`,
      default: false,
    },
  ]);

  if (confirm) {
    deleteProfileFile(sanitized);

    // If the deleted profile was active, revert to default
    const activeProfile = getActiveProfileName();
    if (sanitizeName(activeProfile) === sanitized) {
      // With the settings too: under the old ones, the next switch would save
      // the deleted profile's keys as the default profile's.
      const fallback = loadProfile(DEFAULT_PROFILE_NAME);
      if (fallback) {
        applyProfile(fallback, readConfig());
        printInfo(`Active profile reverted to "${DEFAULT_PROFILE_NAME}".`);
      } else {
        fs.rmSync(ACTIVE_PROFILE_FILE, { force: true });
        printInfo('No profile is active now. The current settings stay in use.');
      }
    }

    printSuccess(`Profile "${sanitized}" deleted.`);
  } else {
    printInfo('Cancelled.');
  }
  console.log();
}

async function exportAction(name: string): Promise<void> {
  const sanitized = sanitizeName(name);
  const profile = loadProfile(sanitized);

  if (!profile) {
    printError(`Profile "${name}" not found.`);
    const profiles = loadAllProfiles();
    if (profiles.length > 0) {
      printInfo(`Available profiles: ${profiles.map(p => colors.primary(p.name)).join(', ')}`);
    }
    process.exit(1);
  }

  console.log(commandHeader('Orion Profile: Export', [
    ['Profile', sanitized],
  ]));

  // API keys stay out of exports: the file is written to the current
  // directory, where it is easily committed or shared.
  const exportData = {
    name: profile.name,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
    config: {
      provider: profile.config.provider,
      model: profile.config.model,
      maxTokens: profile.config.maxTokens,
      temperature: profile.config.temperature,
      ollamaHost: profile.config.ollamaHost,
    },
  };

  const exportPath = path.join(process.cwd(), `${sanitized}-profile.json`);
  if (isDryRun(`export profile "${sanitized}" to ${exportPath}`)) return;
  fs.writeFileSync(exportPath, JSON.stringify(exportData, null, 2), 'utf-8');

  console.log(statusLine('\u2713', palette.green(`Profile "${sanitized}" exported`)));
  console.log(`    ${palette.dim('File:')} ${colors.file(exportPath)}`);
  console.log(`    ${palette.dim('Provider:')} ${profile.config.provider}`);
  console.log(`    ${palette.dim('Model:')} ${profile.config.model}`);
  console.log();

  if (profile.config.anthropicApiKey || profile.config.openaiApiKey) {
    printInfo('API keys are not exported; add them again after importing (`orion config`).');
  }
  console.log();
}

async function importAction(filePath: string): Promise<void> {
  const resolvedPath = path.resolve(filePath);

  if (!fs.existsSync(resolvedPath)) {
    printError(`File not found: ${resolvedPath}`);
    process.exit(1);
  }

  console.log(commandHeader('Orion Profile: Import', [
    ['File', path.basename(resolvedPath)],
  ]));

  let importData: ProfileData;
  try {
    const raw = fs.readFileSync(resolvedPath, 'utf-8');
    importData = JSON.parse(raw) as ProfileData;
  } catch (err: any) {
    printError(`Failed to parse profile JSON: ${err.message}`);
    process.exit(1);
    return; // unreachable but helps TypeScript
  }

  // Validate required fields
  if (!importData.name || !importData.config) {
    printError('Invalid profile format. Must contain "name" and "config" fields.');
    process.exit(1);
  }

  const sanitized = sanitizeName(importData.name);

  // Validate config fields
  if (importData.config.provider && !['anthropic', 'openai', 'ollama'].includes(importData.config.provider)) {
    printWarning(`Unknown provider "${importData.config.provider}". Importing anyway.`);
  }

  // Check for existing profile
  const existing = loadProfile(sanitized);
  if (isDryRun(`${existing ? 'overwrite' : 'import'} profile "${sanitized}"`)) return;
  if (existing) {
    // --yes skips the confirmation (non-interactive / CI)
    const { overwrite } = getPipelineOptions().yes ? { overwrite: true } : await inquirer.prompt([
      {
        type: 'confirm',
        name: 'overwrite',
        message: `Profile "${sanitized}" already exists. Overwrite?`,
        default: false,
      },
    ]);
    if (!overwrite) {
      printInfo('Import cancelled.');
      console.log();
      return;
    }
  }

  const now = new Date().toISOString();
  const profile: ProfileData = {
    name: sanitized,
    createdAt: importData.createdAt || now,
    updatedAt: now,
    config: {
      provider: importData.config.provider,
      model: importData.config.model,
      maxTokens: importData.config.maxTokens ?? 4096,
      temperature: importData.config.temperature ?? 0.7,
      // Exports leave the keys out: without one, the profile keeps its own.
      anthropicApiKey: importData.config.anthropicApiKey || existing?.config?.anthropicApiKey,
      openaiApiKey: importData.config.openaiApiKey || existing?.config?.openaiApiKey,
      ollamaHost: importData.config.ollamaHost,
    },
  };

  const profilePath = getProfilePath(sanitized);
  if (existing?.config) keepReplacedKeys({ ...existing, name: sanitized }, profile.config);
  // A file that cannot be read as a profile may still hold keys.
  else if (fs.existsSync(profilePath)) fs.copyFileSync(profilePath, `${profilePath}.${Date.now()}.bak`);
  const wasActive = fs.existsSync(ACTIVE_PROFILE_FILE) && sanitizeName(getActiveProfileName()) === sanitized;
  const configInUse = wasActive ? readConfig() : null;
  saveProfile(profile);
  if (configInUse && !settleActiveProfile(configInUse)) {
    printInfo(`The settings in use were not changed, so profile "${sanitized}" is no longer the active one.`);
  }

  console.log(statusLine('\u2713', palette.green(`Profile "${sanitized}" imported successfully`)));
  console.log(`    ${palette.dim('Provider:')} ${profile.config.provider}`);
  console.log(`    ${palette.dim('Model:')} ${profile.config.model}`);
  console.log(`    ${palette.dim('Max Tokens:')} ${profile.config.maxTokens}`);
  console.log(`    ${palette.dim('Temperature:')} ${profile.config.temperature}`);
  if (profile.config.anthropicApiKey) {
    console.log(`    ${palette.dim('Anthropic Key:')} ${palette.green(importData.config.anthropicApiKey ? maskApiKey(profile.config.anthropicApiKey) : 'kept')}`);
  }
  if (profile.config.openaiApiKey) {
    console.log(`    ${palette.dim('OpenAI Key:')} ${palette.green(importData.config.openaiApiKey ? maskApiKey(profile.config.openaiApiKey) : 'kept')}`);
  }
  console.log(`    ${palette.dim('Stored in:')} ${getProfilePath(sanitized)}`);
  console.log();
  printInfo(`Activate with: ${colors.command(`orion profile use ${sanitized}`)}`);
  console.log();
}

// ─── Command Entry Point ────────────────────────────────────────────────────

export async function profileCommand(action: string, nameOrPath?: string): Promise<void> {
  switch (action) {
    case 'list':
    case 'ls':
      await listAction();
      break;

    case 'create':
    case 'new':
    case 'add':
      if (!nameOrPath) {
        console.log();
        printError('Profile name is required.');
        console.log(`  ${palette.dim('Usage: orion profile create "work"')}`);
        console.log();
        process.exit(1);
      }
      await createAction(nameOrPath);
      break;

    case 'use':
    case 'switch':
    case 'activate':
      if (!nameOrPath) {
        console.log();
        printError('Profile name is required.');
        console.log(`  ${palette.dim('Usage: orion profile use "work"')}`);
        console.log();
        process.exit(1);
      }
      await useAction(nameOrPath);
      break;

    case 'delete':
    case 'rm':
    case 'remove':
      if (!nameOrPath) {
        console.log();
        printError('Profile name is required.');
        console.log(`  ${palette.dim('Usage: orion profile delete "work"')}`);
        console.log();
        process.exit(1);
      }
      await deleteAction(nameOrPath);
      break;

    case 'export':
      if (!nameOrPath) {
        console.log();
        printError('Profile name is required.');
        console.log(`  ${palette.dim('Usage: orion profile export "work"')}`);
        console.log();
        process.exit(1);
      }
      await exportAction(nameOrPath);
      break;

    case 'import':
      if (!nameOrPath) {
        console.log();
        printError('Profile JSON file is required.');
        console.log(`  ${palette.dim('Usage: orion profile import profile.json')}`);
        console.log();
        process.exit(1);
      }
      await importAction(nameOrPath);
      break;

    default:
      console.log();
      printError(`Unknown profile action: "${action}"`);
      console.log();
      console.log(`  ${palette.violet.bold('Available actions:')}`);
      console.log(`    ${palette.dim('list')}       List all profiles`);
      console.log(`    ${palette.dim('create')}     Create a new profile`);
      console.log(`    ${palette.dim('use')}        Switch to a profile`);
      console.log(`    ${palette.dim('delete')}     Delete a profile`);
      console.log(`    ${palette.dim('export')}     Export profile as JSON`);
      console.log(`    ${palette.dim('import')}     Import profile from JSON file`);
      console.log();
      console.log(`  ${palette.dim('Example: orion profile create work')}`);
      console.log(`  ${palette.dim('         orion profile use work')}`);
      console.log();
      process.exit(1);
  }
}
