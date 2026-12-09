// services/core/personaConfig/store.ts — 人设一键配置的资料存档目录（PERSONA_SOURCES_PATH）与每次运行的目录、请求文件、各步结果文件、网页原文文件
// 用法：routes/personaConfig.ts 调 createRun / openRun；personaConfig/run.ts 调 runDir / readRunFile / writeRunFile / writePageFile；routes/presets.ts 删除角色时删除 PERSONA_SOURCES_DIR 下该角色的目录；环境变量 PERSONA_SOURCES_PATH，默认 ./data/persona-sources
// 对应文件：services/core/routes/personaConfig.ts / services/core/personaConfig/run.ts / services/core/routes/presets.ts / vitest.setup.ts
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import * as dotenv from 'dotenv'

dotenv.config({ quiet: true })

export const PERSONA_SOURCES_DIR = path.resolve(process.cwd(), process.env.PERSONA_SOURCES_PATH ?? './data/persona-sources')

if (process.env.VITEST && !PERSONA_SOURCES_DIR.startsWith(os.tmpdir() + path.sep)) {
  throw new Error(`[PersonaConfig] refusing PERSONA_SOURCES_PATH "${PERSONA_SOURCES_DIR}" under vitest; it must resolve inside ${os.tmpdir()}`)
}

const RUN_ID_PATTERN = /^\d{8}-\d{6}-[a-z0-9]{6}$/
const RUN_ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

export interface RunRequest {
  mainName: string
  work: string
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function newRunId(now: Date = new Date()): string {
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  const suffix = Array.from({ length: 6 }, () => RUN_ID_ALPHABET[crypto.randomInt(RUN_ID_ALPHABET.length)]).join('')
  return `${date}-${time}-${suffix}`
}

function isRunId(value: unknown): value is string {
  return typeof value === 'string' && RUN_ID_PATTERN.test(value)
}

export function runDir(presetId: string, runId: string): string {
  return path.join(PERSONA_SOURCES_DIR, presetId, runId)
}

export async function readRunFile<T>(dir: string, name: string): Promise<T | undefined> {
  let raw: string
  try {
    raw = await fs.promises.readFile(path.join(dir, name), 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw err
  }
  return JSON.parse(raw) as T
}

async function writeAtomic(file: string, content: string): Promise<void> {
  const temp = `${file}.tmp-${crypto.randomUUID()}`
  await fs.promises.writeFile(temp, content, 'utf-8')
  await fs.promises.rename(temp, file)
}

export async function writeRunFile(dir: string, name: string, value: unknown): Promise<void> {
  await writeAtomic(path.join(dir, name), JSON.stringify(value, null, 2))
}

export async function writePageFile(dir: string, page: number, title: string, url: string, body: string): Promise<void> {
  await writeAtomic(path.join(dir, `page-${page}.md`), `${title}\n${url}\n${new Date().toISOString()}\n\n${body}`)
}

export async function createRun(presetId: string, request: RunRequest): Promise<string> {
  const runId = newRunId()
  const dir = runDir(presetId, runId)
  await fs.promises.mkdir(dir, { recursive: true })
  await writeRunFile(dir, 'request.json', request)
  return runId
}

export async function openRun(presetId: string, runId: unknown): Promise<RunRequest | null> {
  if (!isRunId(runId)) return null
  let saved: unknown
  try {
    saved = await readRunFile<unknown>(runDir(presetId, runId), 'request.json')
  } catch {
    return null
  }
  if (typeof saved !== 'object' || saved === null) return null
  const { mainName, work } = saved as Record<string, unknown>
  if (typeof mainName !== 'string' || typeof work !== 'string') return null
  return { mainName, work }
}
