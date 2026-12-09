// services/core/routes/personaConfig.test.ts — 人设一键配置接口测试：完整流程的事件与结果、没有找到资料时的失败事件、续做、runId 校验、建运行目录期间连接断开
// 用法：pnpm test；搜索、读网页、模型、订阅、配置、角色查询全部用替身，不联网、不调用模型；存档写在 vitest.setup.ts 指定的临时目录
// 对应文件：services/core/routes/personaConfig.ts / services/core/personaConfig/run.ts / services/core/personaConfig/store.ts
import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import path from 'path'
import Fastify from 'fastify'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Preset } from '../../../shared/types/index.js'

const mocks = vi.hoisted(() => ({
  webSearch: vi.fn(),
  fetchPageText: vi.fn(),
  pageFetchProvider: vi.fn(),
  complete: vi.fn(),
  getPresetById: vi.fn(),
  memoryConfig: vi.fn(),
  beforeCreateRun: vi.fn(),
}))

vi.mock('../personaConfig/store.js', async importOriginal => {
  const original = await importOriginal<typeof import('../personaConfig/store.js')>()
  return {
    ...original,
    createRun: async (...args: Parameters<typeof original.createRun>) => {
      await mocks.beforeCreateRun()
      return original.createRun(...args)
    },
  }
})

vi.mock('../search/webSearch.js', async importOriginal => ({
  ...await importOriginal<typeof import('../search/webSearch.js')>(),
  webSearch: mocks.webSearch,
}))
vi.mock('../search/fetchPage.js', () => ({ fetchPageText: mocks.fetchPageText, pageFetchProvider: mocks.pageFetchProvider }))
vi.mock('../agents/claudeCode.js', () => ({ claudeAsk: vi.fn(), claudeWebSearch: vi.fn(), getClaudeLoginStatus: vi.fn(async () => false) }))
vi.mock('../agents/codex.js', () => ({ codexAsk: vi.fn(), codexWebSearch: vi.fn(), getCodexLoginStatus: vi.fn(async () => false) }))
vi.mock('../providers/ModelProvider.js', () => ({ createModelProviderForPreset: () => ({ completeSync: mocks.complete }) }))
vi.mock('../session/queries.js', () => ({ getPresetById: mocks.getPresetById, getPresetApiKeys: () => ({}) }))
vi.mock('../config/index.js', () => ({
  getMemoryConfig: mocks.memoryConfig,
  getModelProviderConfig: () => ({ type: 'openai', modelName: 'm' }),
  getWebSearchConfig: () => ({ order: ['tavily'], anysearchZone: null }),
}))

const { personaConfigRoutes } = await import('./personaConfig.js')
const { PERSONA_SOURCES_DIR } = await import('../personaConfig/store.js')

const PRESET = { presetId: 'p-route', name: '角色', modelType: null, modelName: null, systemPrompt: '旧人设。' } as Preset
const DRAFT = '开头。\n# 身份\n- 你有银发。\n# 性格\n## 表面\n- 你很冷静。你会说「好。」\n# 语气示例\n- 「好。」\n- 编的。'

interface SseEvent {
  event: string
  data: any
}

function parseSse(payload: string): SseEvent[] {
  return payload.split('\n\n').filter(block => block.trim() !== '').map(block => {
    const [eventLine, dataLine] = block.split('\n')
    return { event: eventLine.slice('event: '.length), data: JSON.parse(dataLine.slice('data: '.length)) }
  })
}

function modelReply(prompt: string): string {
  if (prompt.includes('的资料块，每块有块号')) {
    const ids = [...prompt.matchAll(/^\[(p\d+-\d+)\]/gm)].map(match => match[1])
    return JSON.stringify({ facts: [{ category: 'identity', text: '银发', chunks: [ids[0]] }, { category: 'others', text: '有个妹妹', chunks: [ids[ids.length - 1]] }, { category: 'personality', text: '矛盾', chunks: [ids[0]] }] })
  }
  if (prompt.includes('的事实列表')) {
    return JSON.stringify({ duplicates: [], conflicts: [[3]] })
  }
  if (prompt.includes('的现有人设')) return DRAFT
  if (prompt.includes('人设中的「')) return '- 短。'
  if (prompt.includes('已按句编号')) {
    const count = [...prompt.split('下面是资料事实')[0].matchAll(/^\[\d+\] /gm)].length
    return JSON.stringify({ sentences: Array.from({ length: count }, (_, i) => i === count - 1 ? { index: i + 1, facts: [], persona: [], rules: [] } : { index: i + 1, facts: i === 1 ? [1] : [], persona: i !== 1 ? [1] : [], rules: [] }) })
  }
  throw new Error(`unexpected prompt: ${prompt.slice(0, 40)}`)
}

async function buildApp() {
  const fastify = Fastify()
  await fastify.register(personaConfigRoutes)
  return fastify
}

async function generate(body: Record<string, unknown>) {
  const fastify = await buildApp()
  const response = await fastify.inject({ method: 'POST', url: `/presets/${PRESET.presetId}/persona-config/generate`, payload: body })
  return { response, events: response.statusCode === 200 ? parseSse(response.payload) : [] }
}

const stepsOf = (events: SseEvent[]) => events.filter(item => item.event === 'step').map(item => `${item.data.step}:${item.data.state}`)

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  fs.rmSync(PERSONA_SOURCES_DIR, { recursive: true, force: true })
  mocks.getPresetById.mockImplementation((id: string) => id === PRESET.presetId ? PRESET : undefined)
  mocks.memoryConfig.mockReturnValue({ contextBudget: { systemPrompt: 1000 } })
  mocks.pageFetchProvider.mockReturnValue('tavily')
  mocks.fetchPageText.mockImplementation(async (url: string) => `${url} 的正文`)
  mocks.webSearch.mockImplementation(async ({ query }: { query: string }) => ({
    provider: 'tavily',
    query,
    results: query.includes('外貌') ? [{ title: '页一', url: 'https://a.wiki.com/1', snippet: '摘录一' }] : query.includes('人际关系') ? [{ title: '页二', url: 'https://a.wiki.com/2', snippet: '摘录二' }] : [],
  }))
  mocks.complete.mockImplementation(async ({ messages }: { messages: { content: string }[] }) => modelReply(messages[0].content))
})

describe('POST /presets/:presetId/persona-config/generate', () => {
  it('建运行目录期间连接断开时，不开始搜索', async () => {
    let reached!: () => void
    let release!: () => void
    const reachedCreateRun = new Promise<void>(resolve => { reached = resolve })
    mocks.beforeCreateRun.mockImplementation(() => {
      reached()
      return new Promise<void>(resolve => { release = resolve })
    })
    const fastify = await buildApp()
    await fastify.listen({ port: 0, host: '127.0.0.1' })
    const { port } = fastify.server.address() as AddressInfo
    const request = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/presets/${PRESET.presetId}/persona-config/generate`, headers: { 'content-type': 'application/json' } })
    request.on('error', () => {})
    request.end(JSON.stringify({ mainName: '名', work: '' }))
    await reachedCreateRun
    request.destroy()
    await new Promise(resolve => setTimeout(resolve, 50))
    release()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(mocks.webSearch).not.toHaveBeenCalled()
    await fastify.close()
  })

  it('完整流程：先发 run，各步依次 start / done，读网页带进度，最后发结果并写出各步文件', async () => {
    const { response, events } = await generate({ mainName: ' 名 ', work: '作品' })
    expect(response.statusCode).toBe(200)
    expect(events[0]).toEqual({ event: 'run', data: { runId: expect.stringMatching(/^\d{8}-\d{6}-[a-z0-9]{6}$/), limit: 1000 } })
    expect(events.filter(item => item.event === 'step' && item.data.step === 'fetch').map(item => item.data)).toEqual([
      { step: 'fetch', state: 'start', progress: { done: 0, total: 2 } },
      { step: 'fetch', state: 'start', progress: { done: 1, total: 2 } },
      { step: 'fetch', state: 'start', progress: { done: 2, total: 2 } },
      { step: 'fetch', state: 'done' },
    ])
    expect(stepsOf(events).filter(item => !item.startsWith('fetch'))).toEqual([
      'search:start', 'search:done', 'archive:start', 'archive:done', 'generate:start', 'generate:done', 'verify:start', 'verify:done',
    ])
    const result = events[events.length - 1]
    expect(result.event).toBe('result')
    expect(result.data.persona).toBe('- 开头。\n# 身份\n- 你有银发。\n# 性格\n## 表面\n- 你很冷静。你会说「好。」\n# 语气示例\n- 「好。」')
    expect(result.data.stats).toEqual({ pages: 2, conflicts: 1, removed: 1, overBy: null })
    for (const sentence of result.data.sentences) expect(result.data.persona.slice(sentence.start, sentence.end)).toBe(sentence.text)

    const dir = path.join(PERSONA_SOURCES_DIR, PRESET.presetId, events[0].data.runId)
    expect(fs.readdirSync(dir).sort()).toEqual(['chunks.json', 'draft.json', 'facts.json', 'page-1.md', 'page-2.md', 'request.json', 'search.json', 'verify.json'])
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'request.json'), 'utf-8'))).toEqual({ mainName: '名', work: '作品' })
    expect(fs.readFileSync(path.join(dir, 'page-1.md'), 'utf-8')).toMatch(/^页一\nhttps:\/\/a\.wiki\.com\/1\n.+\n\nhttps:\/\/a\.wiki\.com\/1 的正文$/)
  })

  it('续做：已有 facts.json 时从第 6 步开始，不再调用搜索和归档；用 request.json 的名字', async () => {
    const first = await generate({ mainName: '名', work: '作品' })
    const runId = first.events[0].data.runId
    const dir = path.join(PERSONA_SOURCES_DIR, PRESET.presetId, runId)
    for (const name of ['draft.json', 'verify.json']) fs.rmSync(path.join(dir, name))
    mocks.webSearch.mockClear()
    mocks.complete.mockClear()

    const { events } = await generate({ runId, mainName: '别的名字', work: '别的作品' })
    expect(events[0].data.runId).toBe(runId)
    expect(stepsOf(events)).toEqual(['generate:start', 'generate:done', 'verify:start', 'verify:done'])
    expect(mocks.webSearch).not.toHaveBeenCalled()
    const prompts = mocks.complete.mock.calls.map(([context]) => context.messages[0].content as string)
    expect(prompts.some(prompt => prompt.includes('的资料块') || prompt.includes('的事实列表'))).toBe(false)
    expect(prompts[0]).toContain('下面是角色「名」（出自《作品》）的现有人设')
    expect(events[events.length - 1].event).toBe('result')
  })

  it('网站范围内没有搜到资料：搜索步失败，failed 事件 noSources 为 true', async () => {
    mocks.webSearch.mockImplementation(async ({ query }: { query: string }) => ({ provider: 'tavily', query, results: [{ title: '新闻', url: 'https://news.qq.com/1', snippet: '摘录' }] }))
    const { events } = await generate({ mainName: '名', work: '作品' })
    expect(stepsOf(events)).toEqual(['search:start', 'search:failed'])
    expect(events[events.length - 1]).toEqual({ event: 'failed', data: { step: 'search', reason: '没有找到资料', runId: events[0].data.runId, noSources: true } })
    expect(mocks.webSearch).toHaveBeenCalledWith(expect.objectContaining({ subscriptions: false, exclude: expect.objectContaining({ words: ['攻略', '配队', '抽卡'] }) }))
  })

  it('格式不对的 runId 返回 404', async () => {
    const { response } = await generate({ runId: '../x' })
    expect(response.statusCode).toBe(404)
    expect(response.json().code).toBe('PERSONA_CONFIG_RUN_NOT_FOUND')
  })
})
