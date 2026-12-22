import { randomBytes, randomUUID } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { asNimiError } from '@nimiplatform/sdk'
import type { NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main'
import { KnowledgeAI } from './knowledge-ai.js'

export function buildDocreaderPythonArgs(developmentRoot: string): string[] {
  return [
    '-I',
    '-B',
    '-X',
    'utf8',
    '-u',
    '-c',
    'import sys, runpy; sys.path.insert(0, sys.argv[1]); runpy.run_module("docreader.main", run_name="__main__")',
    developmentRoot,
  ]
}

export class Workspace {
  readonly proof = randomBytes(32).toString('hex')
  readonly controller = new AbortController()
  origin = ''
  private disposeProcess?: () => void
  private processExitPromises: Promise<void>[] = []
  constructor(private services: NimiElectronAppBusinessServices) {}

  async open(profile: string, resources: string, developmentRoot?: string) {
    const signal = this.controller.signal
    const reference = await this.services.storage.readJson('weknora/workspace.json').catch((error) => {
      const reason = asNimiError(error).reasonCode
      if (reason === 'NOT_FOUND' || reason === 'not-found') return { value: null }
      throw error
    })
    let id = (reference.value as { id: string } | null)?.id
    if (reference.value === null) {
      id = randomUUID()
      await this.services.storage.writeJson('weknora/workspace.json', { id })
    }
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid WeKnora workspace')
    signal.throwIfAborted()
    const root = path.join(profile, 'weknora', id)
    await mkdir(root, { recursive: true, mode: 0o700 })
    signal.throwIfAborted()
    const registry = path.join(root, 'workspace.sqlite')
    const db = new DatabaseSync(registry)
    let jwt: string
    let aes: string
    try {
      db.exec(
        'CREATE TABLE IF NOT EXISTS signing (id INTEGER PRIMARY KEY, jwt TEXT NOT NULL, aes TEXT NOT NULL)',
      )
      db.prepare('INSERT OR IGNORE INTO signing VALUES (1,?,?)').run(
        randomBytes(48).toString('hex'),
        randomBytes(16).toString('hex'),
      )
      const row = db.prepare('SELECT jwt,aes FROM signing WHERE id=1').get()!
      jwt = String(row.jwt)
      aes = String(row.aes)
    } finally {
      db.close()
    }
    const env: NodeJS.ProcessEnv = {}
    for (const name of ['PATH', 'SystemRoot', 'WINDIR', 'LANG', 'LC_ALL', 'TMPDIR', 'TEMP', 'TMP']) {
      if (process.env[name]) env[name] = process.env[name]
    }
    Object.assign(env, {
      GIN_MODE: 'release',
      WEKNORA_HOST_PROOF: this.proof,
      DB_DRIVER: 'sqlite',
      DB_PATH: path.join(root, 'knowledge.db'),
      RETRIEVE_DRIVER: 'sqlite',
      STORAGE_TYPE: 'local',
      LOCAL_STORAGE_BASE_DIR: path.join(root, 'files'),
      STREAM_MANAGER_TYPE: 'memory',
      JWT_SECRET: jwt,
      SYSTEM_AES_KEY: aes,
      BUILTIN_MODELS_CONFIG: path.join(resources, 'config', 'nimi_models.yaml'),
      WEKNORA_SANDBOX_MODE: 'disabled',
      LOG_LEVEL: 'warn',
      HOME: root,
      USERPROFILE: root,
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
    })
    if (developmentRoot) {
      const systemTemp =
        process.platform === 'darwin'
          ? execFileSync('getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' }).trim()
          : tmpdir()
      // The supervised Windows profile can exceed AF_UNIX's 108-byte address limit.
      const socketDir = process.platform === 'win32' ? undefined : await mkdtemp(path.join(systemTemp, 'wkn-'))
      const socketPath = socketDir && path.join(socketDir, 'parser.sock')
      const python = path.join(
        developmentRoot,
        '.nimi',
        'local',
        'docreader-env',
        process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
      )
      // Only the parser's private local endpoint is shared. It has no knowledge
      // database password, web signing key, model credentials or Nimi session.
      const parserEnv: NodeJS.ProcessEnv = {
        PATH: env.PATH,
        HOME: root,
        LANG: 'en_US.UTF-8',
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        PYTHONDONTWRITEBYTECODE: '1',
      }
      if (socketPath) parserEnv.WEKNORA_PARSER_SOCKET = socketPath
      else {
        env.GRPC_AUTH_TOKEN = randomBytes(32).toString('hex')
        env.WEKNORA_PARSER_LOOPBACK = '1'
        parserEnv.GRPC_AUTH_TOKEN = env.GRPC_AUTH_TOKEN
        parserEnv.WEKNORA_PARSER_LOOPBACK = '1'
      }
      for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR'])
        if (env[key]) parserEnv[key] = env[key]
      const parser = spawn(python, buildDocreaderPythonArgs(developmentRoot), {
        cwd: developmentRoot,
        env: parserEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
      this.processExitPromises.push(
        new Promise<void>((resolve) => {
          parser.once('close', () => resolve())
          parser.once('error', () => resolve())
        }),
      )
      const lines = createInterface({ input: parser.stdout.setEncoding('utf8'), crlfDelay: Infinity })
      let parserReason = ''
      parser.stderr.setEncoding('utf8')
      parser.stderr.on('data', (chunk) => {
        process.stderr.write(chunk)
        const lines = String(chunk).trim().split('\n')
        const reason = lines.find((line) =>
          /^(?:OSError|ImportError|ModuleNotFoundError|RuntimeError|ValueError|FileNotFoundError):/.test(
            line,
          ),
        )
        if (reason) parserReason = reason.slice(0, 240)
      })
      const stop = () => {
        lines.close()
        parser.stdin.end()
        parser.kill()
      }
      signal.addEventListener('abort', stop, { once: true })
      parser.once('close', () => {
        if (socketDir) void rm(socketDir, { recursive: true, force: true }).catch(() => {})
        if (!signal.aborted) this.stop()
      })
      env.DOCREADER_ADDR = await new Promise<string>((resolve, reject) => {
        parser.once('error', reject)
        parser.once('exit', (code) =>
          reject(new Error(parserReason || 'Document reader exited (' + code + ')')),
        )
        lines.on('line', (line) => {
          if (socketPath && line === 'WEKNORA_DOCREADER_READY') resolve('unix:' + socketPath.split(path.sep).join('/'))
          if (!socketPath) {
            const match = /^WEKNORA_DOCREADER_READY (\d{1,5})$/.exec(line)
            if (match && Number(match[1]) > 0 && Number(match[1]) <= 65535) resolve('127.0.0.1:' + match[1])
          }
        })
        if (signal.aborted) stop()
      })
      signal.throwIfAborted()
    }
    const ai = new KnowledgeAI(this.services, registry)
    const worker = spawn(
      path.join(resources, process.platform === 'win32' ? 'weknora-service.exe' : 'weknora-service'),
      [],
      { cwd: resources, env, stdio: 'pipe', windowsHide: true },
    )
    this.processExitPromises.push(
      new Promise<void>((resolve) => {
        worker.once('close', () => resolve())
        worker.once('error', () => resolve())
      }),
    )
    const calls = new Map<number, AbortController>()
    const lines = createInterface({ input: worker.stdout.setEncoding('utf8'), crlfDelay: Infinity })
    worker.stderr.setEncoding('utf8')
    let startupReason = ''
    worker.stderr.on('data', (chunk) => {
      process.stderr.write(chunk)
      if (!this.origin && !startupReason) {
        const failure = String(chunk)
          .split('\n')
          .find((line) => line.startsWith('panic:') || line.includes('Failed to run application'))
        if (failure) startupReason = failure.slice(0, 240)
      }
    })
    this.disposeProcess = () => {
      for (const call of calls.values()) call.abort()
      lines.close()
      worker.stdin.end()
      worker.kill()
      ai.close()
    }
    await new Promise<void>((resolve, reject) => {
      const fail = (error: Error) => {
        reject(error)
        this.stop()
      }
      worker.once('error', fail)
      worker.once('exit', (code) =>
        fail(new Error(startupReason || 'WeKnora service exited (' + String(code) + ')')),
      )
      worker.stdin.on('error', fail)
      signal.addEventListener('abort', () => reject(new Error('WeKnora workspace closed')), { once: true })
      lines.on('line', (line) => {
        try {
          const packet = JSON.parse(line)
          if (
            packet.event === 'ready' &&
            !this.origin &&
            Number.isInteger(packet.port) &&
            packet.port > 0 &&
            packet.port <= 65535
          ) {
            this.origin = 'http://127.0.0.1:' + packet.port
            resolve()
            return
          }
          if (Number.isSafeInteger(packet.cancel)) {
            calls.get(packet.cancel)?.abort()
            return
          }
          if (
            !Number.isSafeInteger(packet.id) ||
            packet.id < 1 ||
            calls.has(packet.id) ||
            typeof packet.operation !== 'string'
          )
            throw new Error('Invalid WeKnora worker message')
          const call = new AbortController()
          calls.set(packet.id, call)
          const reply = (value: unknown) => {
            if (!call.signal.aborted && !signal.aborted && !worker.stdin.destroyed)
              worker.stdin.write(JSON.stringify({ id: packet.id, ...(value as object) }) + '\n', 'utf8')
          }
          void ai
            .request(packet.operation, packet.input, call.signal, (delta) => reply({ delta }))
            .then(
              (result) => reply({ result }),
              (error) => reply({ error: error instanceof Error ? error.message : String(error) }),
            )
            .finally(() => calls.delete(packet.id))
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)))
        }
      })
    })
  }

  stop() {
    if (this.controller.signal.aborted) return
    this.controller.abort()
    this.disposeProcess?.()
    this.origin = ''
  }

  async close(timeoutMs = 2000): Promise<void> {
    this.stop()
    if (this.processExitPromises.length === 0) return
    const allExited = Promise.allSettled(this.processExitPromises).then(() => undefined)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        allExited,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs)
          timer.unref?.()
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}
