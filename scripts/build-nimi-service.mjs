import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const directory = join(root, '.nimi/local/weknora-service')
mkdirSync(directory, { recursive: true })
const pythonEnv = join(root, '.nimi/local/docreader-env')
const reader = spawnSync('uv', ['sync', '--frozen', '--project', 'docreader', '--python', '3.12'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, UV_PROJECT_ENVIRONMENT: pythonEnv },
})
if (reader.error) throw reader.error
if (reader.status !== 0) process.exit(reader.status ?? 1)
const binary = process.platform === 'win32' ? 'weknora-service.exe' : 'weknora-service'
const env = { ...process.env, CGO_ENABLED: '1' }
if (process.platform === 'win32') {
  if (!env.LOCALAPPDATA && !env.GOCACHE) env.GOCACHE = join(tmpdir(), 'weknora-go-build')
  // sqlite-vec needs the same headers as the SQLite implementation linked by Go.
  const sqlite = JSON.parse(execFileSync('go', ['mod', 'download', '-json', 'github.com/mattn/go-sqlite3'], { cwd: root, encoding: 'utf8' }))
  const include = join(root, '.nimi/local/sqlite-include')
  mkdirSync(include, { recursive: true })
  cpSync(join(sqlite.Dir, 'sqlite3-binding.h'), join(include, 'sqlite3.h'))
  cpSync(join(sqlite.Dir, 'sqlite3ext.h'), join(include, 'sqlite3ext.h'))
  env.CPATH = [include, env.CPATH].filter(Boolean).join(delimiter)
  env.TARGET = 'x86_64-pc-windows-gnu'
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
