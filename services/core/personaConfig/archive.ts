// services/core/personaConfig/archive.ts — 人设一键配置第 5 步归档：资料块分批交给模型整理成事实，按模型给出的编号合并重复条目，删除互相矛盾的事实并写日志
// 用法：personaConfig/run.ts 调 archiveChunks({ chunks, mainName, work, ask })，续做时用 FACT_CATEGORIES 判断 facts.json；batchChunks / parseFacts / parseMergeGroups / mergeFacts 供测试直接调用
// 对应文件：services/core/personaConfig/run.ts / services/core/personaConfig/prompts.ts / services/core/personaConfig/chunks.ts / services/core/util/jsonSalvage.ts / services/core/personaConfig/archive.test.ts
import { parseJsonSalvage } from '../util/jsonSalvage.js'
import type { Chunk } from './chunks.js'
import { buildBatchPrompt, buildMergeFactsPrompt } from './prompts.js'
import { BAD_FORMAT_REASON, PersonaConfigStepError } from './steps.js'

export const FACT_CATEGORIES = ['identity', 'protagonist', 'personality', 'interests', 'speech', 'quotes', 'others']
const MAX_BATCH_CHARS = 12000

export interface Fact {
  category: string
  text: string
  chunks: string[]
}

export interface ArchiveResult {
  facts: Fact[]
  removed: Fact[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function badFormat(raw: string): PersonaConfigStepError {
  return new PersonaConfigStepError(BAD_FORMAT_REASON, raw)
}

export function batchChunks(chunks: Chunk[]): Chunk[][] {
  const batches: Chunk[][] = []
  let current: Chunk[] = []
  let length = 0
  for (const chunk of chunks) {
    const size = [...chunk.text].length
    if (current.length > 0 && length + size > MAX_BATCH_CHARS) {
      batches.push(current)
      current = []
      length = 0
    }
    current.push(chunk)
    length += size
  }
  if (current.length > 0) batches.push(current)
  return batches
}

function factsOf(value: unknown, chunkIds: Set<string>): Fact[] | undefined {
  if (!Array.isArray(value)) return undefined
  const facts: Fact[] = []
  for (const item of value) {
    if (!isRecord(item)) return undefined
    const { category, text, chunks } = item
    if (typeof category !== 'string' || !FACT_CATEGORIES.includes(category) || typeof text !== 'string') return undefined
    if (!Array.isArray(chunks) || !chunks.every(id => typeof id === 'string' && chunkIds.has(id))) return undefined
    facts.push({ category, text, chunks: chunks as string[] })
  }
  return facts
}

export function parseFacts(raw: string, chunkIds: Set<string>): Fact[] {
  const parsed = parseJsonSalvage(raw)
  const facts = isRecord(parsed) ? factsOf(parsed.facts, chunkIds) : undefined
  if (!facts) throw badFormat(raw)
  return facts
}

function isGroups(value: unknown, count: number): value is number[][] {
  return Array.isArray(value) && value.every(group => Array.isArray(group)
    && group.every((index: unknown) => typeof index === 'number' && Number.isInteger(index) && index >= 1 && index <= count))
}

export function parseMergeGroups(raw: string, count: number): { duplicates: number[][]; conflicts: number[][] } {
  const parsed = parseJsonSalvage(raw)
  if (!isRecord(parsed)) throw badFormat(raw)
  const { duplicates, conflicts } = parsed
  if (!isGroups(duplicates, count) || !isGroups(conflicts, count)) throw badFormat(raw)
  return { duplicates, conflicts }
}

export function mergeFacts(facts: Fact[], duplicates: number[][], conflicts: number[][]): ArchiveResult {
  const keeperOf = new Map<number, number>()
  const merged = facts.map(fact => ({ ...fact }))
  for (const group of duplicates) {
    const members = [...new Set(group)].filter(index => !keeperOf.has(index))
    if (members.length < 2) continue
    const keeper = members[0]
    const chunks: string[] = []
    for (const index of members) {
      keeperOf.set(index, keeper)
      for (const id of facts[index - 1].chunks) if (!chunks.includes(id)) chunks.push(id)
    }
    merged[keeper - 1].chunks = chunks
  }
  const conflicted = new Set(conflicts.flat().map(index => keeperOf.get(index) ?? index))
  const kept: Fact[] = []
  const removed: Fact[] = []
  merged.forEach((fact, i) => {
    const index = i + 1
    if ((keeperOf.get(index) ?? index) !== index) return
    if (!conflicted.has(index)) {
      kept.push(fact)
      return
    }
    console.log(`[PersonaConfig] 删除矛盾资料：${fact.text}`)
    removed.push(fact)
  })
  return { facts: kept, removed }
}

export async function archiveChunks(params: {
  chunks: Chunk[]
  mainName: string
  work: string
  ask: (prompt: string) => Promise<string>
}): Promise<ArchiveResult> {
  const { chunks, mainName, work, ask } = params
  const chunkIds = new Set(chunks.map(chunk => chunk.id))
  const collected: Fact[] = []
  for (const batch of batchChunks(chunks)) {
    collected.push(...parseFacts(await ask(buildBatchPrompt(mainName, work, batch)), chunkIds))
  }
  const groups = parseMergeGroups(await ask(buildMergeFactsPrompt(mainName, collected)), collected.length)
  for (const group of groups.conflicts) {
    console.log(`[PersonaConfig] 矛盾组：${group.map(index => `[${index}] ${collected[index - 1].text}`).join(' / ')}`)
  }
  return mergeFacts(collected, groups.duplicates, groups.conflicts)
}
