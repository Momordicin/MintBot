// shared/logFile.ts — 把进程的 stdout / stderr 复制写入本地日志文件（写入前对密钥打码），启动时超过 10 MB 滚动为 <name>.1
// 用法：services/core/logBootstrap.ts 与 electron/main/logBootstrap.ts 在各自入口的第一条 import 里调用 installLogFile；Electron 主进程用 appendLogLine 记录渲染进程的 warning / error
// 对应文件：services/core/logBootstrap.ts / electron/main/logBootstrap.ts / electron/main/index.ts / shared/logFile.test.ts
import fs from 'fs'
import os from 'os'
import path from 'path'
import { StringDecoder } from 'string_decoder'

export type LogLevel = 'info' | 'warn' | 'error'

export const MAX_LOG_BYTES = 10 * 1024 * 1024

const SK_KEY_PATTERN = /\bsk-[A-Za-z0-9_-]{16,}/g
const BEARER_PATTERN = /\b(Bearer[ \t]+)[A-Za-z0-9._~+\/=-]{8,}/gi
const KEY_VALUE_PATTERN = /(["']?(?:api[_-]?key|authorization)["']?[ \t]*[:=][ \t]*)("[^"\r\n]*"?|'[^'\r\n]*'?|[^\s,;"'}&]+)/gi

export function redactSecrets(text: string): string {
  return text
    .replace(SK_KEY_PATTERN, 'sk-***')
    .replace(BEARER_PATTERN, '$1***')
    .replace(KEY_VALUE_PATTERN, (_match, prefix: string, value: string) => {
      const quote = value[0] === '"' || value[0] === "'" ? value[0] : ''
      const closing = quote !== '' && value.length > 1 && value.endsWith(quote) ? quote : ''
      return `${prefix}${quote}***${closing}`
    })
}

export interface InstallLogFileOptions {
  dir: string
  fileName: string
  source: string
  maxBytes?: number
}

export interface LogLineInput {
  level: LogLevel
  source: string
  text: string
}

export function createLineFormatter(level: LogLevel, source: string, now: () => Date = () => new Date()) {
  let atLineStart = true
  return (chunk: string): string => {
    if (chunk === '') return ''
    const parts = chunk.split('\n')
    const endsWithNewline = parts[parts.length - 1] === ''
    if (endsWithNewline) parts.pop()
    let out = ''
    for (let i = 0; i < parts.length; i++) {
      const needsPrefix = i > 0 || atLineStart
      const text = parts[i].replace(/\r+$/, '')
      const terminated = i < parts.length - 1 || endsWithNewline
      out += (needsPrefix ? `${now().toISOString()} ${level} [${source}] ` : '') + text + (terminated ? '\n' : '')
    }
    atLineStart = endsWithNewline
    return out
  }
}

export function rotateIfLarge(filePath: string, maxBytes: number = MAX_LOG_BYTES): boolean {
  try {
    if (fs.statSync(filePath).size <= maxBytes) return false
    const rotated = `${filePath}.1`
    fs.rmSync(rotated, { force: true })
    fs.renameSync(filePath, rotated)
    return true
  } catch {
    return false
  }
}

interface Installed {
  filePath: string
  append(text: string): void
  restore(): void
}

let installed: Installed | null = null

function errorCode(err: unknown): string {
  const e = err as { code?: unknown; name?: unknown } | null
  if (typeof e?.code === 'string') return e.code
  if (typeof e?.name === 'string') return e.name
  return 'unknown'
}

export function installLogFile(options: InstallLogFileOptions): string | null {
  if (installed) return installed.filePath

  const dir = path.resolve(options.dir)
  if (process.env.VITEST && !dir.startsWith(os.tmpdir() + path.sep)) {
    throw new Error(`[LogFile] refusing log dir "${dir}" under vitest; it must resolve inside ${os.tmpdir()}`)
  }

  const originalStdoutWrite = process.stdout.write
  const originalStderrWrite = process.stderr.write

  const filePath = path.join(dir, options.fileName)
  try {
    fs.mkdirSync(dir, { recursive: true })
    rotateIfLarge(filePath, options.maxBytes)
  } catch (err) {
    try {
      originalStderrWrite.call(process.stderr, `[LogFile] 无法准备日志目录，本次运行不写日志文件 ${dir} (${errorCode(err)})\n`)
    } catch {}
    return null
  }

  let failed = false
  const append = (text: string): void => {
    if (failed || text === '') return
    try {
      let safe: string
      try {
        safe = redactSecrets(text)
      } catch {
        safe = '[LogFile] 脱敏失败，该行已丢弃\n'
      }
      fs.appendFileSync(filePath, safe)
    } catch (err) {
      failed = true
      try {
        originalStderrWrite.call(process.stderr, `[LogFile] 写入日志文件失败，之后不再写入 ${filePath} (${errorCode(err)})\n`)
      } catch {}
    }
  }

  const tee = (stream: NodeJS.WriteStream, original: typeof process.stdout.write, level: LogLevel) => {
    const format = createLineFormatter(level, options.source)
    const decoder = new StringDecoder('utf8')
    stream.write = function (this: unknown, ...args: unknown[]): boolean {
      try {
        const chunk = args[0]
        const encoding = args[1]
        const decodedFromEncoding =
          typeof chunk === 'string' && typeof encoding === 'string' && /^(hex|base64|base64url)$/i.test(encoding)
        const raw = decodedFromEncoding ? Buffer.from(chunk as string, encoding as BufferEncoding) : chunk
        append(format(typeof raw === 'string' ? raw : decoder.write(Buffer.from(raw as Uint8Array))))
      } catch {}
      return (original as (...a: unknown[]) => boolean).apply(stream, args)
    } as typeof stream.write
  }
  tee(process.stdout, originalStdoutWrite, 'info')
  tee(process.stderr, originalStderrWrite, 'error')

  const onUncaught = (err: Error, origin: string): void => {
    append(createLineFormatter('error', options.source)(`${origin}: ${err?.stack ?? String(err)}\n`))
  }
  process.on('uncaughtExceptionMonitor', onUncaught)

  installed = {
    filePath,
    append,
    restore() {
      process.stdout.write = originalStdoutWrite
      process.stderr.write = originalStderrWrite
      process.off('uncaughtExceptionMonitor', onUncaught)
    },
  }
  return filePath
}

export function uninstallLogFile(): void {
  installed?.restore()
  installed = null
}

export function appendLogLine({ level, source, text }: LogLineInput): void {
  installed?.append(createLineFormatter(level, source)(text.endsWith('\n') ? text : `${text}\n`))
}
