import { execFileSync } from 'node:child_process'
import { cpSync, globSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
export const env = { ...process.env, CGO_ENABLED: '1' }
if (process.platform === 'darwin' && env.GITHUB_ACTIONS === 'true') {
  // Hosted macOS images keep Go in the Actions tool cache, outside PATH.
  const [, series] = readFileSync(join(root, 'go.mod'), 'utf8').match(/^go (\d+\.\d+)/m)
  const cache = env.RUNNER_TOOL_CACHE
  const [go] = globSync(`go/${series}.*/${process.arch}/bin/go`, { cwd: cache })
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  if (!go) throw new Error(`Go ${series} for ${process.arch} missing in the Actions tool cache`)
  env.PATH = [dirname(join(cache, go)), env.PATH].join(delimiter)
}
if (process.platform === 'win32') {
  // Use Git Bash for the tracked shell scripts and tests, not the WSL launcher.
  const gitExec = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim()
  env.PATH = [join(gitExec, '../../../bin'), process.env.PATH].join(delimiter)
  if (!env.LOCALAPPDATA && !env.GOCACHE) env.GOCACHE = join(tmpdir(), 'weknora-go-build')
  // sqlite-vec needs the same headers as the SQLite implementation linked by Go.
  const sqlite = JSON.parse(execFileSync('go', ['mod', 'download', '-json', 'github.com/mattn/go-sqlite3'], { cwd: root, encoding: 'utf8' }))
  const include = join(root, '.nimi/local/sqlite-include')
  mkdirSync(include, { recursive: true })
  cpSync(join(sqlite.Dir, 'sqlite3-binding.h'), join(include, 'sqlite3.h'))
  cpSync(join(sqlite.Dir, 'sqlite3ext.h'), join(include, 'sqlite3ext.h'))
  env.CPATH = [include, env.CPATH].filter(Boolean).join(delimiter)
}
