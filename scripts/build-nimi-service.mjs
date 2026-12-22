import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync } from 'node:fs'
import { env } from './nimi-go-env.mjs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const production = process.argv.includes('--production') || process.env.NIMI_APP_PRODUCTION === 'true'
const directory = join(root, '.nimi/local/weknora-service')
mkdirSync(directory, { recursive: true })
// Production Electron bundles run the self-contained Go + Rust anydoc binary
// (`developmentRoot === undefined`) and never spawn or ship the Python dev parser.
if (!production) {
  const pythonEnv = join(root, '.nimi/local/docreader-env')
  const reader = spawnSync(process.execPath, ['scripts/run-uv.mjs', 'sync', '--frozen', '--project', 'docreader', '--python', '3.12'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, UV_PROJECT_ENVIRONMENT: pythonEnv },
  })
  if (reader.error) throw reader.error
  if (reader.status !== 0) process.exit(reader.status ?? 1)
}
const binary = process.platform === 'win32' ? 'weknora-service.exe' : 'weknora-service'
if (process.platform === 'win32') {
  env.TARGET = 'x86_64-pc-windows-gnu'
  if (process.env.GITHUB_ACTIONS === 'true')
    execFileSync('rustup', ['target', 'add', env.TARGET], { stdio: 'inherit' })
}
const converter = spawnSync('bash', ['scripts/build-anydoc-lib.sh'], { cwd: root, stdio: 'inherit', env })
if (converter.error) throw converter.error
if (converter.status !== 0) process.exit(converter.status ?? 1)
const built = spawnSync(
  'go',
  [
    'build',
    '-tags',
    'nimi,sqlite_fts5,anydoc',
    '-ldflags',
    '-s -w -X github.com/Tencent/WeKnora/internal/handler.Edition=lite -X google.golang.org/protobuf/reflect/protoregistry.conflictPolicy=warn',
    '-o',
    join(directory, binary),
    './cmd/server',
  ],
  { cwd: root, stdio: 'inherit', env },
)
if (built.error) throw built.error
if (built.status !== 0) process.exit(built.status ?? 1)
for (const entry of ['config', 'migrations', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'licenses'])
  cpSync(join(root, entry), join(directory, entry), { recursive: true })
