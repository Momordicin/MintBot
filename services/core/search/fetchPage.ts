// services/core/search/fetchPage.ts — 读取网页正文：按联网搜索的调用顺序，用第一家已填 Key 的 DeepSeek 搜索或 Tavily 的抓正文接口
// 用法：personaConfig/run.ts 调 pageFetchProvider() 判断能否抓正文；personaConfig/sources.ts 调 fetchPageText(url, signal) 取一页正文；顺序与 Key 读 getWebSearchConfig
// 对应文件：services/core/personaConfig/run.ts / services/core/personaConfig/sources.ts / services/core/search/webSearch.ts / services/core/plugins/pluginFetch.ts / services/core/config/index.ts / services/core/search/fetchPage.test.ts
import { getWebSearchConfig } from '../config/index.js'
import { createPluginFetch, type FetchResult, type PluginFetch } from '../plugins/pluginFetch.js'
import { STANDARD, WebSearchError } from './webSearch.js'

export type PageFetchProvider = 'deepseek' | 'tavily'

const LABEL: Record<PageFetchProvider, string> = {
  deepseek: 'DeepSeek 读取网页',
  tavily: 'Tavily 读取网页',
}

const fetchers = new Map<PageFetchProvider, PluginFetch>()

function fetcherFor(provider: PageFetchProvider): PluginFetch {
  let fetcher = fetchers.get(provider)
  if (!fetcher) {
    fetcher = createPluginFetch(STANDARD)
    fetchers.set(provider, fetcher)
  }
  return fetcher
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function failure(provider: PageFetchProvider, result: Extract<FetchResult, { ok: false }>): WebSearchError {
  const label = LABEL[provider]
  if (result.kind === 'aborted') return new WebSearchError('aborted', '读取网页已中止')
  if (result.kind === 'http') return new WebSearchError('http', `${label}：请求失败（HTTP ${result.status ?? '未知'}）${result.message}`, result.status)
  if (result.kind === 'timeout') return new WebSearchError('timeout', `${label}：请求超时（${result.message}）`)
  return new WebSearchError('connect', `${label}：无法连接（${result.message}）`)
}

function emptyContent(provider: PageFetchProvider): WebSearchError {
  return new WebSearchError('invalid_response', `${LABEL[provider]}：没有返回正文`)
}

export function pageFetchProvider(): PageFetchProvider | null {
  const config = getWebSearchConfig()
  for (const provider of config.order) {
    if (provider === 'deepseek' && config.deepseekApiKey) return 'deepseek'
    if (provider === 'tavily' && config.tavilyApiKey) return 'tavily'
  }
  return null
}

export async function fetchPageText(url: string, signal: AbortSignal): Promise<string> {
  const provider = pageFetchProvider()
  if (!provider) throw new WebSearchError('not_configured', '联网搜索的调用顺序里没有已填 Key 的 DeepSeek 搜索或 Tavily')
  const config = getWebSearchConfig()
  const key = provider === 'deepseek' ? config.deepseekApiKey : config.tavilyApiKey
  const request = provider === 'deepseek'
    ? { url: 'https://api.deepseek.com/v1/tools/fetch', body: { url } }
    : { url: 'https://api.tavily.com/extract', body: { urls: [url], extract_depth: 'basic' } }
  const result = await fetcherFor(provider)(request.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(request.body),
  }, signal)
  if (!result.ok) throw failure(provider, result)
  let body: unknown
  try {
    body = JSON.parse(result.body)
  } catch {
    throw new WebSearchError('invalid_response', `${LABEL[provider]}：返回格式不对，不是有效的 JSON`)
  }
  const root = isRecord(body) ? body : {}
  if (provider === 'deepseek') {
    if (typeof root.content !== 'string' || !root.content) throw emptyContent(provider)
    return root.content
  }
  const first = Array.isArray(root.results) ? root.results[0] : undefined
  const content = isRecord(first) ? first.raw_content : undefined
  if (typeof content !== 'string' || !content) throw emptyContent(provider)
  return content
}
