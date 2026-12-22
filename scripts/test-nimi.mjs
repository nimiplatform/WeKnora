import { spawnSync } from 'node:child_process'
import { env } from './nimi-go-env.mjs'

const checks = [
  ['go', ['test', '-race', '-tags', 'nimi', './internal/nimihost']],
  ['go', ['test', '-tags', 'sqlite_fts5', './internal/models/...', './cmd/server']],
  ['pnpm', ['exec', 'tsc', '-p', 'tsconfig.electron.json']],
  [process.execPath, ['--test', 'tests/nimi/knowledge-ai.test.mjs', 'tests/nimi/tunnel-bridge.test.mjs', 'tests/nimi/session-controller.test.mjs']],
  ['pnpm', ['--filter', 'knowledage-base', 'test']],
]
for (const [command, args] of checks) {
  const result = spawnSync(command, args, {
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32' && command === 'pnpm',
  })
  if (result.error) console.error(result.error.message)
  if (result.status !== 0) process.exitCode = 1
}
