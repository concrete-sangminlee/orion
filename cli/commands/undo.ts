/**
 * Orion CLI - Undo Command
 * Restore files from automatic backups created before edits.
 *
 * Usage:
 *   orion undo                  # Undo last file change (restore from backup)
 *   orion undo --list           # List available backups
 *   orion undo --file app.ts    # Undo specific file
 *   orion undo --clean          # Remove old backups
 */

import * as path from 'path';
import inquirer from 'inquirer';
import {
  colors,
  printInfo,
  printSuccess,
  printError,
} from '../utils.js';
import {
  listBackups,
  getNextUndoBackup,
  undoToBackup,
  cleanOldBackups,
  type BackupEntry,
} from '../backup.js';
import { getPipelineOptions } from '../pipeline.js';
import { commandHeader, table as uiTable, divider, palette } from '../ui.js';

// ─── Format Helpers ──────────────────────────────────────────────────────────

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(date: Date): string {
  if (date.getTime() === 0) return '(unknown)';
  return date.toLocaleString();
}

// ─── List Backups ────────────────────────────────────────────────────────────

async function showBackupList(filePath?: string): Promise<void> {
  const entries = listBackups(filePath);

  if (entries.length === 0) {
    console.log();
    printInfo('No backups found.');
    printInfo('Backups are created automatically when you use `orion edit` or `orion fix`.');
    console.log();
    return;
  }

  console.log();
  console.log(uiTable(
    ['#', 'Original File', 'Date', 'Size', 'Note'],
    entries.map((e, i) => [
      palette.dim(String(i + 1)),
      palette.blue(path.basename(e.original)),
      palette.dim(formatDate(e.date)),
      palette.dim(formatSize(e.size)),
      palette.dim(backupNote(e)),
    ])
  ));
  console.log();
  printInfo(`${entries.length} backup(s) found`);
  printInfo(`Undo the latest change with: ${colors.command('orion undo')} or ${colors.command('orion undo --file <name>')}`);
  console.log();

  // Let the user restore any listed backup (non-interactive mode only lists)
  if (getPipelineOptions().yes) return;

  const { choice } = await inquirer.prompt([
    {
      type: 'select',
      name: 'choice',
      message: 'Restore one of these backups?',
      choices: [
        { name: 'No, just list them', value: -1 },
        ...entries.map((e, i) => ({
          name: `#${i + 1} ${path.basename(e.original)} (${formatDate(e.date)})${backupNote(e) ? ` - ${backupNote(e)}` : ''}`,
          value: i,
        })),
      ],
    },
  ]);

  if (choice >= 0) {
    await performUndo(filePath, entries[choice]);
  }
}

function backupNote(entry: BackupEntry): string {
  if (entry.kind === 'undo') return 'before undo';
  return entry.restored ? 'restored' : '';
}

// ─── Undo (Restore) ─────────────────────────────────────────────────────────

/**
 * Restore `chosen`, or else the next older backup that has not been restored
 * yet, after saving the file's current content as a backup.
 */
async function performUndo(filePath?: string, chosen?: BackupEntry): Promise<void> {
  const backup = chosen ?? getNextUndoBackup(filePath);

  if (!backup) {
    console.log();
    if (listBackups(filePath).length > 0) {
      printError(`No older backups left to undo${filePath ? ` for: ${filePath}` : ''}.`);
      printInfo(`Run ${colors.command('orion undo --list')} to restore a specific backup.`);
    } else {
      if (filePath) {
        printError(`No backups found for: ${filePath}`);
      } else {
        printError('No backups available to undo.');
      }
      printInfo('Backups are created automatically when you use `orion edit` or `orion fix`.');
      printInfo(`Run ${colors.command('orion undo --list')} to see available backups.`);
    }
    console.log();
    // Nothing was undone: a script running `orion undo` must not see success.
    process.exitCode = 1;
    return;
  }

  if (backup.original === '(unknown)') {
    printError(`Backup ${backup.path} does not record which file it belongs to, so it cannot be restored automatically.`);
    console.log();
    process.exitCode = 1;
    return;
  }

  if (backup.foreign) {
    printError(`This backup is of ${colors.file(backup.original)}, which is outside this project (was the project copied or moved?). Nothing was restored.`);
    printInfo(`The saved content is in ${palette.dim(backup.path)}.`);
    console.log();
    process.exitCode = 1;
    return;
  }

  const originalName = path.basename(backup.original);

  console.log();
  console.log(divider('Undo Preview'));
  console.log();
  printInfo(`File:    ${colors.file(backup.original)}`);
  printInfo(`Backup:  ${palette.dim(formatDate(backup.date))}`);
  printInfo(`Size:    ${palette.dim(formatSize(backup.size))}`);
  console.log();

  const pipelineOpts = getPipelineOptions();
  if (pipelineOpts.dryRun) {
    printInfo('Dry run: the backup was not restored. No files were modified.');
    console.log();
    return;
  }

  let confirm = true;
  if (!pipelineOpts.yes) {
    const answer = await inquirer.prompt([
      {
        type: 'confirm',
        name: 'confirm',
        message: `Restore "${originalName}" from backup (${formatDate(backup.date)})?`,
        default: true,
      },
    ]);
    confirm = answer.confirm;
  }

  if (confirm) {
    try {
      const snapshot = undoToBackup(backup);
      printSuccess(`Restored: ${colors.file(backup.original)}`);
      printInfo(`From backup: ${palette.dim(backup.path)}`);
      if (snapshot) {
        printInfo(`The replaced content was saved to ${palette.dim(snapshot)}; restore it from ${colors.command('orion undo --list')}.`);
      }
    } catch (err: any) {
      printError(`Failed to restore: ${err.message}`);
      process.exitCode = 1;
    }
  } else {
    printInfo('Undo cancelled.');
  }
  console.log();
}

// ─── Clean Old Backups ───────────────────────────────────────────────────────

async function performClean(): Promise<void> {
  const pipelineOpts = getPipelineOptions();
  if (pipelineOpts.dryRun) {
    printInfo(`Dry run: ${cleanOldBackups(7, true)} backup(s) older than 7 days would be removed.`);
    console.log();
    return;
  }

  let confirm = true;
  if (!pipelineOpts.yes) {
    const answer = await inquirer.prompt([
      {
        type: 'confirm',
        name: 'confirm',
        message: 'Remove backups older than 7 days?',
        default: true,
      },
    ]);
    confirm = answer.confirm;
  }

  if (confirm) {
    const removed = cleanOldBackups(7);
    if (removed > 0) {
      printSuccess(`Removed ${removed} old backup(s).`);
    } else {
      printInfo('No old backups to remove.');
    }
  } else {
    printInfo('Clean cancelled.');
  }
  console.log();
}

// ─── Main Command ────────────────────────────────────────────────────────────

export async function undoCommand(options: {
  list?: boolean;
  file?: string;
  clean?: boolean;
}): Promise<void> {
  console.log(commandHeader('Orion Undo'));

  if (options.list) {
    await showBackupList(options.file);
    return;
  }

  if (options.clean) {
    await performClean();
    return;
  }

  await performUndo(options.file);
}
