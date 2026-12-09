// services/core/search/fetchPage.test.ts — 读取网页正文测试：按调用顺序选服务、空正文算失败
// 用法：pnpm test；联网封装与配置用 mock，不连网
// 对应文件：services/core/search/fetchPage.ts
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { fetchMock, getWebSearchConfigMock } = vi.hoisted(() => ({ fetchMock: vi.fn(), getWebSearchConfigMock: vi.fn() }))

vi.mock('../plugins/pluginFetch.js', () => ({ createPluginFetch: () => fetchMock }))
vi.mock('../config/index.js', () => ({ getWebSearchConfig: getWebSearchConfigMock }))

const { fetchPageText, pageFetchProvider } = await import('./fetchPage.js')

const signal = () => new AbortController().signal
const ok = (body: unknown) => ({ ok: true, status: 200, body: JSON.stringify(body) })

beforeEach(() => {
  fetchMock.mockReset()
  getWebSearchConfigMock.mockReset()
})

describe('选服务', () => {
  it('调用顺序里跳过不能读网页的服务和没填 Key 的 Tavily，用 DeepSeek', () => {
    getWebSearchConfigMock.mockReturnValue({ order: ['anysearch', 'tavily', 'deepseek'], deepseekApiKey: 'd' })
    expect(pageFetchProvider()).toBe('deepseek')
  })
})

describe('请求与取值', () => {
  it('Tavily 空 raw_content 算失败', async () => {
    getWebSearchConfigMock.mockReturnValue({ order: ['tavily'], tavilyApiKey: 't' })
    fetchMock.mockResolvedValue(ok({ results: [{ raw_content: '' }] }))
    await expect(fetchPageText('https://a', signal())).rejects.toThrow(/没有返回正文/)
  })
})
