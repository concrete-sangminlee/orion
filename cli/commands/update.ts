/**
 * Orion CLI - Update Command
 *
 * Orion is installed from its source repository (`npm install -g .`, see the
 * README); it is not published to npm. This command used to run
 * `npm install -g orion-ide@latest`, and the CLI announced any version npm
 * reported under that name, but the name is not Orion's on npm: whoever
 * published it would have been installed globally and advertised to every
 * user. It now only explains how to update from source.
 */

import { colors, printInfo } from '../utils.js';
import { commandHeader, palette } from '../ui.js';

const CURRENT_VERSION = '2.2.0';

export async function updateCommand(_options?: { check?: boolean }): Promise<void> {
  console.log(commandHeader('Update', [
    ['Installed', `v${CURRENT_VERSION}`],
    ['Source', 'git checkout of Orion'],
  ]));
  console.log();
  printInfo('Orion is installed from source. To update, run in your Orion checkout:');
  console.log();
  for (const step of ['git pull', 'npm install', 'npm run cli:build', 'npm install -g .']) {
    console.log(`    ${colors.command(step)}`);
  }
  console.log();
  console.log(`  ${palette.dim('Orion does not install updates from npm: the orion-ide name there is not Orion\'s.')}`);
  console.log();
}
