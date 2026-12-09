// services/core/personaConfig/sources.test.ts — 资料来源测试：网站范围与去重、wiki 只要条目页、读正文失败时改用摘录
// 用法：pnpm test；搜索、读网页、配置全部用替身，不联网、不调用模型
// 对应文件：services/core/personaConfig/sources.ts
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebSearchResult } from '../search/webSearch.js'

const mocks = vi.hoisted(() => ({
  fetchPageText: vi.fn(),
  webSearchConfig: vi.fn(),
}))

vi.mock('../search/fetchPage.js', () => ({ fetchPageText: mocks.fetchPageText }))
vi.mock('../config/index.js', () => ({ getWebSearchConfig: mocks.webSearchConfig }))

const { isInScope, selectPages, readPages } = await import('./sources.js')

const signal = () => new AbortController().signal

function web(urls: string[]): WebSearchResult {
  return { provider: 'tavily', query: 'q', results: urls.map(url => ({ title: url, url, snippet: `摘录 ${url}` })) }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('选页', () => {
  it('只保留 wiki 和论坛，黑名单和其他网站整条去掉，按链接去重保留先出现的，每类取去重后的前 3 个', () => {
    const pages = selectPages([
      web(['https://a.wiki.com/1', 'https://zhuanlan.zhihu.com/p/1', 'https://news.qq.com/1', 'https://a.wiki.com/2', 'https://a.wiki.com/1', 'https://tieba.baidu.com/3', 'https://a.wiki.com/4']),
      web(['https://a.wiki.com/2', 'https://www.zhihu.com/1', '坏链接']),
    ])
    expect(pages.map(page => page.url)).toEqual(['https://a.wiki.com/1', 'https://a.wiki.com/2', 'https://tieba.baidu.com/3', 'https://www.zhihu.com/1'])
  })
})

describe('wiki 只要条目页', () => {
  it('fandom 条目页、miraheze、萌娘百科条目页、bgm.tv 在范围；fandom 讨论区 /f/、Talk: 页、萌娘百科讨论页和 NGA 不在范围', () => {
    expect(isInScope('https://ngabbs.com/read.php?tid=1')).toBe(false)
    expect(isInScope('https://bbs.nga.cn/read.php?tid=1')).toBe(false)
    expect(isInScope('https://nga.178.com/read.php?tid=1')).toBe(false)
    expect(isInScope('https://nikke-goddess-of-victory-international.fandom.com/wiki/Mint')).toBe(true)
    expect(isInScope('https://nikke.miraheze.org/wiki/Mint')).toBe(true)
    expect(isInScope('https://zh.moegirl.org.cn/%E8%96%84%E8%8D%B7')).toBe(true)
    expect(isInScope('https://bgm.tv/character/12345')).toBe(true)
    expect(isInScope('https://zh.moegirl.org.cn/%E8%AE%A8%E8%AE%BA:%E8%96%84%E8%8D%B7')).toBe(false)
    expect(isInScope('https://nikke-goddess-of-victory-international.fandom.com/f/p/4400000000000000001')).toBe(false)
    expect(isInScope('https://nikke-goddess-of-victory-international.fandom.com/wiki/Talk:Mint')).toBe(false)
  })
})

describe('读正文', () => {
  const pages = [
    { title: 'A', url: 'https://a.com', excerpt: '摘录 A' },
    { title: 'B', url: 'https://b.com', excerpt: '' },
    { title: 'C', url: 'https://c.com', excerpt: '摘录 C' },
  ]

  it('能抓正文时逐页抓取并报告进度；失败的页改用摘录，没有摘录就跳过', async () => {
    mocks.fetchPageText.mockRejectedValueOnce(new Error('Tavily 读取网页：没有返回正文')).mockRejectedValueOnce(new Error('超时')).mockResolvedValueOnce('正文 C')
    const progress: [number, number][] = []
    const bodies = await readPages(pages, true, signal(), (done, total) => progress.push([done, total]))
    expect(bodies.map(item => [item.page, item.body])).toEqual([[1, '摘录 A'], [3, '正文 C']])
    expect(progress).toEqual([[1, 3], [2, 3], [3, 3]])
    expect(mocks.fetchPageText).toHaveBeenCalledTimes(3)
  })
})
