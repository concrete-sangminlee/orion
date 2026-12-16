/**
 * The desktop app's client-data protection, applied to the CLI's AI requests.
 *
 * The policy (mask / block / allow, the identifier kinds and custom terms) is
 * the one the user set in the app: read from its `privacy.json` in the
 * Electron userData directory on every request. Without that file the
 * defaults apply (mask). Each cloud request is appended to the app's
 * transmission log, so Settings › 개인정보 보호 shows CLI requests too.
 *
 * The gate and the store are the app's own pure modules (no Electron APIs).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_PRIVACY_SETTINGS, createPrivacyGate, type PrivacyGate } from '../electron/privacy/gate.js';
import { createPrivacyStore } from '../electron/privacy/store.js';

/** package.json "productName": Electron names the userData directory after it. */
export const APP_DATA_NAME = 'Orion IDE';

/**
 * The app's Electron userData directory (`app.getPath('userData')`).
 * `ORION_USER_DATA_DIR` overrides it.
 */
export function appUserDataDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir()
): string {
  if (env.ORION_USER_DATA_DIR) return env.ORION_USER_DATA_DIR;
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), APP_DATA_NAME);
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', APP_DATA_NAME);
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), APP_DATA_NAME);
}

function readOrNull(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err: any) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

/** A gate backed by the app's settings and transmission log in `dir`. */
export function createFilePrivacyGate(dir: string): PrivacyGate {
  const settingsFile = path.join(dir, 'privacy.json');
  const logFile = path.join(dir, 'ai-transmissions.jsonl');
  const store = () => createPrivacyStore({
    readSettings: () => readOrNull(settingsFile),
    // The CLI never changes the settings; that is done in the app.
    writeSettings: () => {},
    appendLog: (line) => {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(logFile, line, { mode: 0o600 });
    },
    readLog: () => readOrNull(logFile) ?? '',
    logSize: () => {
      try {
        return fs.statSync(logFile).size;
      } catch {
        return 0;
      }
    },
    rotateLog: () => fs.renameSync(logFile, `${logFile}.1`),
  }, (message) => console.warn(`[privacy] ${message}`));
  return createPrivacyGate({
    // Re-read on every request, so a change made in the app applies at once.
    getSettings: () => store().settings(),
    record: (entry) => store().record(entry),
  });
}

let override: PrivacyGate | null = null;

/**
 * The gate for this process. Under the test runner, without an explicit
 * `ORION_USER_DATA_DIR`, the defaults apply in memory so tests neither read
 * the developer's real policy nor write to their transmission log.
 */
export function getCliPrivacyGate(): PrivacyGate {
  if (override) return override;
  if (process.env.VITEST && !process.env.ORION_USER_DATA_DIR) {
    return createPrivacyGate({ getSettings: () => DEFAULT_PRIVACY_SETTINGS });
  }
  return createFilePrivacyGate(appUserDataDir());
}

/** Replace the gate (tests); null restores the default. */
export function setCliPrivacyGate(gate: PrivacyGate | null): void {
  override = gate;
}
