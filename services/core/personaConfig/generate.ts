// services/core/personaConfig/generate.ts — 人设一键配置第 6 步生成与第 7 步逐句校验：按现有人设缺的段选出内置通用规则；生成草稿并切分；按句判断依据，删除模型自己生成的句子；拼出最终结果
// 用法：personaConfig/run.ts 先用 personaFacts 去掉 others 事实，再把同一份事实交给 generateDraft / verifyPersona / buildResult；builtinRules / parseVerification 供测试直接调用
// 对应文件：services/core/personaConfig/run.ts / services/core/personaConfig/prompts.ts / services/core/personaConfig/sections.ts / services/core/personaConfig/archive.ts / services/core/personaConfig/chunks.ts / services/core/util/jsonSalvage.ts / shared/types/index.ts / services/core/personaConfig/generate.test.ts
import type { PersonaConfigResult, PersonaConfigSentence } from '../../../shared/types/index.js'
import { parseJsonSalvage } from '../util/jsonSalvage.js'
import type { ArchiveResult, Fact } from './archive.js'
import type { Chunk } from './chunks.js'
import { BUILTIN_RULES, buildGeneratePrompt, buildVerifyPrompt } from './prompts.js'
import { assemble, charCount, parsePersona, personaOrder, type Section } from './sections.js'
import { BAD_FORMAT_REASON, PersonaConfigStepError } from './steps.js'

export interface VerifiedSentence {
  text: string
  facts: number[]
  persona: boolean
  rules: boolean
}

interface Judgement {
  facts: number[]
  persona: number[]
  rules: number[]
}

export interface VerifiedSection {
  name: string | null
  note: string
  items: VerifiedSentence[][]
}

export interface VerifyResult {
  sections: VerifiedSection[]
  removed: number
}

const EXCERPT_CHARS = 200

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isIndex(value: unknown, count: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= count
}

export function personaFacts(facts: Fact[]): Fact[] {
  return facts.filter(fact => fact.category !== 'others')
}

export function builtinRules(persona: string): string {
  const present = new Set(parsePersona(persona).map(section => section.name))
  return BUILTIN_RULES.filter(rule => !present.has(rule.section)).map(rule => rule.text).join('\n')
}

function sentencesOf(text: string): string[] {
  return parsePersona(text).flatMap(section => section.items.flat())
}

function generateLimit(limit: number): number {
  return Math.floor(limit * 1.5)
}

export async function generateDraft(params: {
  mainName: string
  work: string
  persona: string
  facts: Fact[]
  limit: number
  ask: (prompt: string) => Promise<string>
}): Promise<Section[]> {
  const maxLength = generateLimit(params.limit)
  const text = (await params.ask(buildGeneratePrompt(params.mainName, params.work, params.persona, params.facts, builtinRules(params.persona), maxLength))).trim()
  if (charCount(text) > maxLength) throw new PersonaConfigStepError(`生成的人设超过 ${maxLength} 字`)
  const sections = parsePersona(text)
  if (sections.length === 0) throw new PersonaConfigStepError('生成的人设没有内容')
  return sections
}

export function parseVerification(raw: string, sentenceCount: number, factCount: number, personaCount: number, ruleCount: number): Judgement[] {
  const parsed = parseJsonSalvage(raw)
  const items = isRecord(parsed) && Array.isArray(parsed.sentences) ? parsed.sentences : undefined
  if (!items || items.length !== sentenceCount) throw new PersonaConfigStepError(BAD_FORMAT_REASON, raw)
  const judged: (Judgement | undefined)[] = new Array(sentenceCount).fill(undefined)
  for (const item of items) {
    if (!isRecord(item)) throw new PersonaConfigStepError(BAD_FORMAT_REASON, raw)
    const { index, facts, persona, rules } = item
    if (!isIndex(index, sentenceCount) || judged[index - 1] !== undefined
      || !Array.isArray(facts) || !facts.every(n => isIndex(n, factCount))
      || !Array.isArray(persona) || !persona.every(n => isIndex(n, personaCount))
      || !Array.isArray(rules) || !rules.every(n => isIndex(n, ruleCount))) {
      throw new PersonaConfigStepError(BAD_FORMAT_REASON, raw)
    }
    judged[index - 1] = { facts, persona, rules }
  }
  return judged as Judgement[]
}

export async function verifyPersona(params: {
  sections: Section[]
  facts: Fact[]
  persona: string
  ask: (prompt: string) => Promise<string>
}): Promise<VerifyResult> {
  const { sections, facts, persona, ask } = params
  const sentences = sections.flatMap(section => section.items.flat())
  const personaSentences = sentencesOf(persona)
  const ruleSentences = sentencesOf(builtinRules(persona))
  const raw = await ask(buildVerifyPrompt(sentences, facts.map(fact => fact.text), personaSentences, ruleSentences))
  const judged = parseVerification(raw, sentences.length, facts.length, personaSentences.length, ruleSentences.length)
  let next = 0
  let removed = 0
  const kept: VerifiedSection[] = []
  for (const section of sections) {
    const items: VerifiedSentence[][] = []
    for (const item of section.items) {
      const verified: VerifiedSentence[] = []
      for (const text of item) {
        const { facts: basis, persona: personaBasis, rules: rulesBasis } = judged[next++]
        if (basis.length === 0 && personaBasis.length === 0 && rulesBasis.length === 0) {
          console.log(`[PersonaConfig] 删除模型自己生成的句子：${text}`)
          removed++
          continue
        }
        verified.push({ text, facts: basis, persona: personaBasis.length > 0, rules: rulesBasis.length > 0 })
      }
      if (verified.length > 0) items.push(verified)
    }
    if (items.length > 0 || section.items.length === 0) kept.push({ name: section.name, note: section.note, items })
  }
  if (!kept.some(section => section.items.length > 0)) throw new PersonaConfigStepError('校验后没有留下任何内容')
  return { sections: kept, removed }
}

export function buildResult(params: {
  runId: string
  limit: number
  verified: VerifyResult
  archive: ArchiveResult
  facts: Fact[]
  chunks: Chunk[]
}): PersonaConfigResult {
  const { runId, limit, verified, archive, facts, chunks } = params
  const chunkById = new Map(chunks.map(chunk => [chunk.id, chunk]))
  const { persona, placed } = assemble(verified.sections.map(section => ({ name: section.name, note: section.note, items: section.items.map(item => item.map(sentence => sentence.text)) })))
  const judged = personaOrder(verified.sections).flatMap(section => section.items.flat())
  const sentences: PersonaConfigSentence[] = placed.map((place, i) => {
    const basisFacts = judged[i].facts.map(n => facts[n - 1])
    return {
      index: i + 1,
      section: place.section,
      text: place.text,
      start: place.start,
      end: place.end,
      basis: basisFacts.length > 0 ? 'facts' : judged[i].persona ? 'persona' : 'rules',
      facts: basisFacts.map(fact => ({
        text: fact.text,
        sources: fact.chunks
          .map(id => chunkById.get(id))
          .filter((chunk): chunk is Chunk => chunk !== undefined)
          .map(chunk => ({ title: chunk.title, url: chunk.url, excerpt: [...chunk.text].slice(0, EXCERPT_CHARS).join('') })),
      })),
    }
  })
  const length = charCount(persona)
  return {
    runId,
    limit,
    persona,
    sentences,
    stats: {
      pages: new Set(chunks.map(chunk => chunk.page)).size,
      conflicts: archive.removed.length,
      removed: verified.removed,
      overBy: length > limit ? length - limit : null,
    },
  }
}
