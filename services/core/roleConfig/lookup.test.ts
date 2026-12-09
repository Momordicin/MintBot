// services/core/roleConfig/lookup.test.ts — 查找角色测试：结果两个分支都带 work 与 pages，备选项 work 为 null 时取空字符串
// 用法：pnpm test；模型与联网搜索用替身，不联网、不调用模型
// 对应文件：services/core/roleConfig/lookup.ts
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Preset } from '../../../shared/types/index.js'

const mocks = vi.hoisted(() => ({ complete: vi.fn(), webSearch: vi.fn() }))

vi.mock('../providers/ModelProvider.js', () => ({ createModelProviderForPreset: () => ({ completeSync: mocks.complete }) }))
vi.mock('../search/webSearch.js', () => ({ webSearch: mocks.webSearch }))
vi.mock('../session/queries.js', () => ({ getPresetApiKeys: () => ({}) }))
vi.mock('../config/index.js', () => ({ getModelProviderConfig: () => ({ type: 'openai' }) }))

const { lookupRoleConfig } = await import('./lookup.js')

const PRESET = { presetId: 'p1', name: '显示名', systemPrompt: '人设' } as Preset
const EXTRACTED = JSON.stringify({ main_name: '主名', work: '作品', aliases: ['别名'] })
const SEARCH = {
  provider: 'tavily',
  query: 'q',
  results: [{ title: '页一', url: 'https://a/1', snippet: 's1' }, { title: '页二', url: 'https://a/2', snippet: 's2' }],
}
const PAGES = [{ title: '页一', url: 'https://a/1' }, { title: '页二', url: 'https://a/2' }]
const candidate = (extra: Record<string, unknown>) => ({ main_name: '主名', aliases: [], source_summary: '简介', relation: null, pages: [1], ...extra })

const lookup = () => lookupRoleConfig(PRESET, new AbortController().signal, () => {})

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('查找结果的 work 与 pages', () => {
  it('candidates 分支：备选项 work 为 null 时取空字符串，结果带 work 与 pages', async () => {
    mocks.complete.mockResolvedValueOnce(EXTRACTED).mockResolvedValueOnce(JSON.stringify({ candidates: [candidate({ work: null })] }))
    mocks.webSearch.mockResolvedValue(SEARCH)
    expect(await lookup()).toEqual({
      kind: 'candidates',
      candidates: [{ ...candidate({ work: null }), work: '' }],
      personaMainName: '主名',
      personaNames: ['主名', '别名'],
      work: '作品',
      pages: PAGES,
    })
  })

  it('names 分支：没有备选时结果带 work 与 pages', async () => {
    mocks.complete.mockResolvedValueOnce(EXTRACTED).mockResolvedValueOnce('{"candidates": []}')
    mocks.webSearch.mockResolvedValue(SEARCH)
    expect(await lookup()).toEqual({ kind: 'names', mainName: '主名', names: ['主名', '别名'], failed: false, work: '作品', pages: PAGES })
  })
})
