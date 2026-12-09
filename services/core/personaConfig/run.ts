// services/core/personaConfig/run.ts — 人设一键配置第 3–7 步的串联：每步完成后写出结果文件，续做时从第一个没有结果文件的步骤继续
// 用法：routes/personaConfig.ts 调 runPersonaConfig({ preset, runId, mainName, work, limit, signal, emit })；某步失败时抛 PersonaConfigStepFailed；旧格式的结果文件当作不存在
// 对应文件：services/core/routes/personaConfig.ts / services/core/personaConfig/store.ts / services/core/personaConfig/steps.ts / services/core/personaConfig/sources.ts / services/core/personaConfig/chunks.ts / services/core/personaConfig/archive.ts / services/core/personaConfig/generate.ts / services/core/personaConfig/compress.ts / services/core/search/fetchPage.ts / services/core/providers/ModelProvider.ts / services/core/routes/personaConfig.test.ts
import type { PersonaConfigResult, Preset } from '../../../shared/types/index.js'
import { getModelProviderConfig } from '../config/index.js'
import { createModelProviderForPreset, type ModelProvider } from '../providers/ModelProvider.js'
import { pageFetchProvider } from '../search/fetchPage.js'
import { getPresetApiKeys } from '../session/queries.js'
import { archiveChunks, FACT_CATEGORIES, type ArchiveResult } from './archive.js'
import { chunkPage, truncateBody, type Chunk } from './chunks.js'
import { compressPersona, needsCompression } from './compress.js'
import { buildResult, generateDraft, personaFacts, verifyPersona, type VerifyResult } from './generate.js'
import type { Section } from './sections.js'
import { NO_SOURCES_REASON, readPages, searchSources, type SourcePage } from './sources.js'
import { PersonaConfigStepError, runStep, type EmitStep } from './steps.js'
import { readRunFile, runDir, writePageFile, writeRunFile } from './store.js'

type ChunkFile = Record<string, Omit<Chunk, 'id'>>
type Legacy<T> = T & { kind?: string }

function toChunkFile(chunks: Chunk[]): ChunkFile {
  return Object.fromEntries(chunks.map(({ id, ...rest }) => [id, rest]))
}

function fromChunkFile(file: ChunkFile): Chunk[] {
  return Object.entries(file).map(([id, rest]) => ({ id, ...rest }))
}

function currentPages(file: Legacy<SourcePage>[] | undefined): SourcePage[] | undefined {
  return file && file.length > 0 && file.every(page => page.kind !== 'subscription') ? file : undefined
}

function currentChunks(file: Record<string, Legacy<Omit<Chunk, 'id'>>> | undefined): ChunkFile | undefined {
  return file && Object.values(file).every(chunk => chunk.kind !== 'model' && chunk.kind !== 'subscription') ? file : undefined
}

function currentFacts(file: ArchiveResult | undefined): ArchiveResult | undefined {
  return file && [...file.facts, ...file.removed].every(fact => FACT_CATEGORIES.includes(fact.category)) ? file : undefined
}

function currentSections<T extends { sections: { items?: unknown }[] }>(file: T | undefined): T | undefined {
  return file && file.sections.every(section => Array.isArray(section.items)) ? file : undefined
}

function currentVerify(file: VerifyResult | undefined): VerifyResult | undefined {
  const sections = currentSections(file)
  return sections && sections.sections.every(section => section.items.every(item => item.every(sentence => typeof sentence.rules === 'boolean'))) ? sections : undefined
}

export async function runPersonaConfig(params: {
  preset: Preset
  runId: string
  mainName: string
  work: string
  limit: number
  signal: AbortSignal
  emit: EmitStep
}): Promise<PersonaConfigResult> {
  const { preset, runId, mainName, work, limit, signal, emit } = params
  const dir = runDir(preset.presetId, runId)
  let model: ModelProvider | undefined
  const ask = (prompt: string) => {
    model ??= createModelProviderForPreset(preset, getModelProviderConfig(), getPresetApiKeys(preset.presetId))
    return model.completeSync({ system: '', messages: [{ role: 'user', content: prompt }] }, { signal })
  }

  let pages = currentPages(await readRunFile<Legacy<SourcePage>[]>(dir, 'search.json'))
  if (!pages) {
    pages = await runStep('search', signal, emit, async () => {
      const found = await searchSources(mainName, work, signal)
      await writeRunFile(dir, 'search.json', found)
      return found
    })
  }

  const savedChunks = currentChunks(await readRunFile<Record<string, Legacy<Omit<Chunk, 'id'>>>>(dir, 'chunks.json'))
  let chunks = savedChunks ? fromChunkFile(savedChunks) : []
  if (!savedChunks) {
    const sourcePages = pages
    const fetching = pageFetchProvider() !== null
    chunks = await runStep('fetch', signal, emit, async () => {
      const bodies = await readPages(sourcePages, fetching, signal, fetching
        ? (done, total) => emit({ step: 'fetch', state: 'start', progress: { done, total } })
        : undefined)
      const found: Chunk[] = []
      for (const page of bodies) {
        const body = truncateBody(page.body)
        await writePageFile(dir, page.page, page.title, page.url, body)
        found.push(...chunkPage(page, body))
      }
      if (found.length === 0) throw new PersonaConfigStepError(NO_SOURCES_REASON)
      await writeRunFile(dir, 'chunks.json', toChunkFile(found))
      return found
    }, fetching ? { start: { progress: { done: 0, total: sourcePages.length } } } : undefined)
  }

  let archive = currentFacts(await readRunFile<ArchiveResult>(dir, 'facts.json'))
  if (!archive) {
    const archiveInput = chunks
    archive = await runStep('archive', signal, emit, async () => {
      const result = await archiveChunks({ chunks: archiveInput, mainName, work, ask })
      await writeRunFile(dir, 'facts.json', result)
      return result
    })
  }
  const facts = personaFacts(archive.facts)

  let draft = currentSections(await readRunFile<{ sections: Section[] }>(dir, 'draft.json'))
  if (!draft) {
    draft = await runStep('generate', signal, emit, async () => {
      const sections = await generateDraft({ mainName, work, persona: preset.systemPrompt, facts, limit, ask })
      const saved = { sections }
      await writeRunFile(dir, 'draft.json', saved)
      return saved
    })
  }

  let sections = draft.sections
  const compressed = currentSections(await readRunFile<{ sections: Section[]; overBy: number | null }>(dir, 'compress.json'))
  if (compressed) {
    sections = compressed.sections
  } else if (needsCompression(sections, limit)) {
    const draftSections = sections
    const result = await runStep('compress', signal, emit, async () => {
      const value = await compressPersona({ sections: draftSections, limit, mainName, ask })
      await writeRunFile(dir, 'compress.json', value)
      return value
    }, { done: value => ({ overBy: value.overBy }) })
    sections = result.sections
  }

  let verified = currentVerify(await readRunFile<VerifyResult>(dir, 'verify.json'))
  if (!verified) {
    const verifyInput = sections
    verified = await runStep('verify', signal, emit, async () => {
      const result = await verifyPersona({ sections: verifyInput, facts, persona: preset.systemPrompt, ask })
      await writeRunFile(dir, 'verify.json', result)
      return result
    })
  }

  return buildResult({ runId, limit, verified, archive, facts, chunks })
}
