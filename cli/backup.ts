/**
 * Orion CLI - Automatic Backup System
 * Creates backups before file modifications, supports restore and cleanup.
 * Backups are stored in .orion/backups/ relative to the project root.
 */

import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';

// ─── Backup Directory ────────────────────────────────────────────────────────

/**
 * The project's backups directory: .orion/backups under the git project root
 * (so `orion undo` finds backups from any subdirectory), or under the current
 * directory outside a git repository. Only created when `create` is set, so
 * listing backups has no side effects.
 */
export function getBackupsDir(create = false): string {
  let root = process.cwd();
  try {
    root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf-8',
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() || root;
  } catch { /* not a git repository: use cwd */ }
  const dir = path.join(root, '.orion', 'backups');
  if (create && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

/** The project root that backups belong to (the parent of .orion). */
function getBackupsRoot(): string {
  return path.dirname(path.dirname(getBackupsDir()));
}

/** `filePath` relative to `root` with `/` separators, or null if it lies outside. */
function relativeToRoot(filePath: string, root: string): string | null {
  const inside = (file: string, dir: string) => {
    const rel = path.relative(dir, file);
    return !rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)
      ? null
      : rel.split(path.sep).join('/');
  };
  const direct = inside(filePath, root);
  if (direct) return direct;
  // git reports the real path of the root; the file may be named through a
  // symlink. The file itself may be gone, so only its directory is resolved.
  try {
    return inside(path.join(fs.realpathSync(path.dirname(filePath)), path.basename(filePath)), fs.realpathSync(root));
  } catch {
    return null;
  }
}

// ─── Create Backup ───────────────────────────────────────────────────────────

/**
 * Creates a backup of the given file before modifications.
 * Backup is stored at .orion/backups/<filename>.<timestamp>.bak
 * `kind` is 'undo' for the snapshot `orion undo` takes of a file before
 * restoring over it; such snapshots are never restored by a plain undo.
 * Returns the backup file path.
 */
export function createBackup(filePath: string, kind: BackupKind = 'edit'): string {
  const resolvedPath = path.resolve(filePath);

  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Cannot backup: file not found: ${resolvedPath}`);
  }

  const backupsDir = getBackupsDir(true);
  const fileName = path.basename(resolvedPath);
  const timestamp = Date.now();
  let backupName = `${fileName}.${timestamp}.bak`;
  let backupPath = path.join(backupsDir, backupName);
  let counter = 1;

  while (fs.existsSync(backupPath) || fs.existsSync(backupPath + '.meta')) {
    backupName = `${fileName}.${timestamp}.${counter}.bak`;
    backupPath = path.join(backupsDir, backupName);
    counter++;
  }

  // Store a metadata sidecar so we can map backup -> original path
  const metaPath = backupPath + '.meta';
  const content = fs.readFileSync(resolvedPath);
  // A copied or moved project takes .orion along, so the path is recorded
  // relative to the root; null marks a file that was outside of it.
  const relativePath = relativeToRoot(resolvedPath, getBackupsRoot());

  fs.writeFileSync(backupPath, content);
  fs.writeFileSync(metaPath, JSON.stringify({
    originalPath: resolvedPath,
    relativePath,
    fileName,
    timestamp,
    createdAt: new Date(timestamp).toISOString(),
    size: content.length,
    kind,
  }), 'utf-8');

  return backupPath;
}

// ─── Restore Backup ─────────────────────────────────────────────────────────

/**
 * Restores a file from its backup.
 * @param backupPath - Path to the .bak backup file
 * @param originalPath - Path to restore the file to
 */
export function restoreBackup(backupPath: string, originalPath: string): void {
  const resolvedBackup = path.resolve(backupPath);

  if (!fs.existsSync(resolvedBackup)) {
    throw new Error(`Backup not found: ${resolvedBackup}`);
  }

  const resolvedOriginal = path.resolve(originalPath);
  const dir = path.dirname(resolvedOriginal);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const content = fs.readFileSync(resolvedBackup);
  fs.writeFileSync(resolvedOriginal, content);
}

// ─── List Backups ────────────────────────────────────────────────────────────

export type BackupKind = 'edit' | 'undo';

export interface BackupEntry {
  path: string;
  original: string;
  date: Date;
  size: number;
  /** 'undo' marks the snapshot `orion undo` took of the file it restored over. */
  kind: BackupKind;
  /** True once `orion undo` has restored this backup (or one older than it). */
  restored: boolean;
  /**
   * True for an older backup, without a relative path, of a file outside this
   * project: the project was copied or moved, and restoring would write to
   * the other copy.
   */
  foreign: boolean;
}

/**
 * Lists all available backups, optionally filtered by original file path.
 */
export function listBackups(filePath?: string): BackupEntry[] {
  const backupsDir = getBackupsDir();

  if (!fs.existsSync(backupsDir)) {
    return [];
  }

  const files = fs.readdirSync(backupsDir).filter(f => f.endsWith('.bak'));
  const entries: BackupEntry[] = [];
  const root = getBackupsRoot();
  const resolvedFilter = filePath ? path.resolve(filePath) : null;
  const filterInRoot = resolvedFilter ? relativeToRoot(resolvedFilter, root) : null;

  for (const file of files) {
    const bakPath = path.join(backupsDir, file);
    const metaPath = bakPath + '.meta';

    let original = '(unknown)';
    let date = new Date(0);
    let size = 0;
    let kind: BackupKind = 'edit';
    let restored = false;
    let foreign = false;

    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
        if (typeof meta.relativePath === 'string') {
          original = path.resolve(root, meta.relativePath);
        } else if (meta.originalPath) {
          original = meta.originalPath;
          foreign = meta.relativePath === undefined && relativeToRoot(original, root) === null;
        }
        date = new Date(meta.timestamp || 0);
        size = meta.size || 0;
        kind = meta.kind === 'undo' ? 'undo' : 'edit';
        restored = Boolean(meta.restoredAt);
      } catch { /* skip corrupt meta */ }
    } else {
      // Fallback: parse timestamp from filename  <name>.<timestamp>.bak
      const match = file.match(/\.(\d+)\.bak$/);
      if (match) {
        date = new Date(parseInt(match[1], 10));
      }
      try {
        const stat = fs.statSync(bakPath);
        size = stat.size;
      } catch { /* ignore */ }
    }

    // Filter by original file if specified
    if (resolvedFilter && original !== resolvedFilter
      && (filterInRoot === null || relativeToRoot(original, root) !== filterInRoot)) {
      continue;
    }

    entries.push({ path: bakPath, original, date, size, kind, restored, foreign });
  }

  // Sort newest first
  entries.sort((a, b) => b.date.getTime() - a.date.getTime());

  return entries;
}

// ─── Get Most Recent Backup ──────────────────────────────────────────────────

/**
 * Returns the most recent backup entry, optionally filtered by file.
 */
export function getMostRecentBackup(filePath?: string): BackupEntry | null {
  const entries = listBackups(filePath);
  return entries.length > 0 ? entries[0] : null;
}

// ─── Undo ────────────────────────────────────────────────────────────────────

/**
 * Returns the backup `orion undo` should restore next: the newest backup taken
 * before an edit that has not been restored yet. Each undo therefore steps one
 * change further back. Snapshots taken by undo itself are skipped.
 */
export function getNextUndoBackup(filePath?: string): BackupEntry | null {
  return listBackups(filePath).find(e => e.kind === 'edit' && !e.restored && e.original !== '(unknown)') ?? null;
}

/**
 * Restores `entry` over its original file. The file's current content is first
 * saved as an 'undo' snapshot (so the restore can itself be reverted from the
 * backup list), then `entry` and every newer edit backup of the same file are
 * marked restored, so the next undo continues from older backups.
 * Returns the snapshot path, or null if the file did not exist.
 */
export function undoToBackup(entry: BackupEntry): string | null {
  if (entry.original === '(unknown)') {
    throw new Error(`Backup has no recorded original file: ${entry.path}`);
  }
  if (entry.foreign) {
    throw new Error(`Backup belongs to a file outside this project: ${entry.original}`);
  }
  if (!fs.existsSync(entry.path)) {
    throw new Error(`Backup not found: ${entry.path}`);
  }

  const snapshot = fs.existsSync(entry.original) ? createBackup(entry.original, 'undo') : null;
  restoreBackup(entry.path, entry.original);

  const restoredAt = new Date().toISOString();
  const sameFile = listBackups(entry.original); // newest first
  const targetIdx = sameFile.findIndex(e => e.path === entry.path);
  for (let i = 0; i <= targetIdx; i++) {
    const other = sameFile[i];
    if (i < targetIdx && other.kind !== 'edit') continue;
    const metaPath = other.path + '.meta';
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      fs.writeFileSync(metaPath, JSON.stringify({ ...meta, restoredAt }), 'utf-8');
    } catch { /* no readable meta: listBackups cannot attribute it to a file anyway */ }
  }

  return snapshot;
}

// ─── Clean Old Backups ───────────────────────────────────────────────────────

/**
 * Remove backups older than the specified number of days.
 * Default: 7 days.
 * Returns the count of removed backups (with `dryRun`, of those that would be).
 */
export function cleanOldBackups(maxAgeDays?: number, dryRun = false): number {
  const days = maxAgeDays ?? 7;
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const backupsDir = getBackupsDir();

  if (!fs.existsSync(backupsDir)) {
    return 0;
  }

  const files = fs.readdirSync(backupsDir).filter(f => f.endsWith('.bak'));
  let removed = 0;

  for (const file of files) {
    const bakPath = path.join(backupsDir, file);
    const metaPath = bakPath + '.meta';

    let timestamp = 0;

    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
        timestamp = meta.timestamp || 0;
      } catch { /* ignore */ }
    }

    // Fallback: parse from filename
    if (!timestamp) {
      const match = file.match(/\.(\d+)\.bak$/);
      if (match) {
        timestamp = parseInt(match[1], 10);
      }
    }

    if (timestamp && timestamp < cutoff) {
      if (dryRun) {
        removed++;
        continue;
      }
      try {
        fs.unlinkSync(bakPath);
        if (fs.existsSync(metaPath)) {
          fs.unlinkSync(metaPath);
        }
        removed++;
      } catch { /* skip files that can't be removed */ }
    }
  }

  return removed;
}

// ─── Backup Stats ────────────────────────────────────────────────────────────

/**
 * Returns total count and size of all backups.
 */
export function getBackupStats(): { count: number; totalSize: number } {
  const backupsDir = getBackupsDir();

  if (!fs.existsSync(backupsDir)) {
    return { count: 0, totalSize: 0 };
  }

  const files = fs.readdirSync(backupsDir).filter(f => f.endsWith('.bak'));
  let totalSize = 0;

  for (const file of files) {
    try {
      const stat = fs.statSync(path.join(backupsDir, file));
      totalSize += stat.size;
    } catch { /* ignore */ }
  }

  return { count: files.length, totalSize };
}
