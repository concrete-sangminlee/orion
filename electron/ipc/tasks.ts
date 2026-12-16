import fs from 'fs'
import path from 'path'
import { IPC } from '../../shared/ipc-channels'
import { resolveActiveWorkspacePath } from './workspace-path-guard'
import { handle } from './typed-ipc'

/**
 * Tasks run as `npm run <name>` typed into a new terminal (BottomPanel), so the
 * main process only lists a workspace's package.json scripts. It no longer has
 * a channel that runs a command line in a hidden shell.
 */
export function registerTaskHandlers() {
  handle(IPC.TASK_LIST_SCRIPTS, async (_event, cwd: string) => {
    let safeCwd: string
    try {
      safeCwd = await resolveActiveWorkspacePath(cwd, 'scripts cwd')
    } catch {
      return []
    }
    try {
      const pkgPath = path.join(safeCwd, 'package.json')
      const content = fs.readFileSync(pkgPath, 'utf-8')
      const pkg = JSON.parse(content)
      const scripts = pkg.scripts || {}

      return Object.entries(scripts).map(([name, command]) => ({
        name,
        command: command as string,
      }))
    } catch {
      return []
    }
  })
}
