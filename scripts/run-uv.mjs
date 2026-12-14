import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const windows = process.platform === 'win32';
const tools = path.join(root, '.nimi/local/python-tools');
const bin = path.join(tools, windows ? 'Scripts' : 'bin');
const hosted = process.env.GITHUB_ACTIONS === 'true';
const executable = hosted ? path.join(bin, windows ? 'uv.exe' : 'uv') : 'uv';
const python = path.join(bin, windows ? 'python.exe' : 'python');
const options = { cwd: root, stdio: 'inherit', windowsHide: true };

// Bootstrap uv only on hosted runners. Local development uses the installed CLI.
if (hosted && !existsSync(executable)) {
  execFileSync(windows ? 'python' : 'python3', ['-m', 'venv', tools], options);
  execFileSync(python, ['-m', 'pip', 'install', 'uv==0.12.22'], options);
}
const result = spawnSync(executable, process.argv.slice(2), options);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
