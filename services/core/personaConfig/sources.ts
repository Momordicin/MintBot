// services/core/personaConfig/sources.ts — 人设一键配置的资料来源：按模板搜索五个分类，只保留 wiki 条目页和论坛类网站并排除黑名单、去重；读取每页正文或改用摘录；搜索请求共用的排除清单
// 用法：personaConfig/run.ts 调 searchSources(mainName, work, signal)、readPages(pages, fetching, signal, onProgress)；roleConfig/lookup.ts 用 SOURCE_EXCLUDE；routes/personaConfig.ts 用 NO_SOURCES_REASON 判断没有找到资料；selectPages / isInScope 供测试直接调用
// 对应文件：services/core/personaConfig/run.ts / services/core/roleConfig/lookup.ts / services/core/routes/personaConfig.ts / services/core/personaConfig/prompts.ts / services/core/search/webSearch.ts / services/core/search/fetchPage.ts / services/core/personaConfig/sources.test.ts
import { fetchPageText } from '../search/fetchPage.js'
import { WebSearchError, webSearch, type WebSearchExclude, type WebSearchResult } from '../search/webSearch.js'
import { buildCategoryQuery, SEARCH_CATEGORIES } from './prompts.js'
import { PersonaConfigStepError, messageOf } from './steps.js'

export interface SourcePage {
  title: string
  url: string
  excerpt: string
}

export interface PageBody {
  page: number
  title: string
  url: string
  body: string
}

export const NO_SOURCES_REASON = '没有找到资料'

export const SOURCE_EXCLUDE: WebSearchExclude = {
  words: ['攻略', '配队', '抽卡'],
  domains: [
    'ngabbs.com', 'nga.cn', 'nga.178.com', 'baike.baidu.com', '17173.com', 'moegirl.icu', '163.com', 'moegirl.uk', '9game.cn', '360.cn', '3dmgame.com',
    'gamersky.com', 'bilibili.com', 'zhuanlan.zhihu.com', 'douyin.com', 'weibo.com', 'x.com', 'twitter.com', 'facebook.com',
    'instagram.com', 'threads.net', 'threads.com', 'youtube.com', 'tiktok.com', 'danbooru.donmai.us', 'pixiv.net', 'game8.co',
    'game8.jp', 'gamewith.jp', 'prydwen.gg', 'ldplayer.net', 'bluestacks.com', 'invenglobal.com', 'gacha.gg', 'nikke.gg',
    'enjoygm.com', 'ign.com', 'gamerant.com', 'thegamer.com', 'sportskeeda.com',
  ],
}

const BLOCKED_DOMAINS = ['zhuanlan.zhihu.com']
const WIKI_DOMAINS = ['fandom.com', 'miraheze.org', 'moegirl.org.cn']
const FORUM_DOMAINS = ['tieba.baidu.com', 'taptap.cn', 'zhihu.com', 'kurobbs.com', 'reddit.com', 'bgm.tv', 'bangumi.tv']
const DISCUSSION_NAMESPACES = ['talk', 'user_blog', 'message_wall', 'thread', 'board', 'board_thread', '留言墙']
const DISCUSSION_NAMESPACE_SUFFIXES = ['_talk', ' talk', '讨论']
const PAGES_PER_CATEGORY = 3

function matchesDomain(host: string, domains: string[]): boolean {
  return domains.some(domain => host === domain || host.endsWith(`.${domain}`))
}

function decodePath(pathname: string): string {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return pathname
  }
}

function isArticlePath(host: string, pathname: string): boolean {
  const path = decodePath(pathname).toLowerCase()
  if (matchesDomain(host, ['fandom.com']) && (path === '/f' || path.startsWith('/f/'))) return false
  return !path.split('/').some(segment => {
    const colon = segment.indexOf(':')
    if (colon < 0) return false
    const namespace = segment.slice(0, colon)
    return DISCUSSION_NAMESPACES.includes(namespace) || DISCUSSION_NAMESPACE_SUFFIXES.some(suffix => namespace.endsWith(suffix))
  })
}

export function isInScope(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  const host = parsed.hostname.toLowerCase()
  if (matchesDomain(host, BLOCKED_DOMAINS)) return false
  if (host.includes('wiki') || matchesDomain(host, WIKI_DOMAINS)) return isArticlePath(host, parsed.pathname)
  return matchesDomain(host, FORUM_DOMAINS)
}

function excerptOf(item: { snippet: string; summary?: string }): string {
  return [item.snippet, item.summary ?? ''].filter(part => part.trim() !== '').join('\n\n')
}

export function selectPages(results: WebSearchResult[]): SourcePage[] {
  const pages: SourcePage[] = []
  const seen = new Set<string>()
  for (const result of results) {
    let taken = 0
    for (const item of result.results) {
      if (taken >= PAGES_PER_CATEGORY) break
      if (!isInScope(item.url)) {
        console.log(`[PersonaConfig] 不在网站范围，去掉：${item.url}`)
        continue
      }
      if (seen.has(item.url)) continue
      seen.add(item.url)
      pages.push({ title: item.title, url: item.url, excerpt: excerptOf(item) })
      taken++
    }
  }
  return pages
}

export async function searchSources(mainName: string, work: string, signal: AbortSignal): Promise<SourcePage[]> {
  const results: WebSearchResult[] = []
  let lastError: unknown
  for (const category of SEARCH_CATEGORIES) {
    try {
      const result = await webSearch({
        query: buildCategoryQuery(mainName, work, category.keywords),
        subscriptions: false,
        exclude: SOURCE_EXCLUDE,
        signal,
      })
      console.log(`[PersonaConfig] 搜索「${category.name}」：${result.provider} 返回 ${result.results.length} 条`)
      results.push(result)
    } catch (err) {
      if (signal.aborted || (err instanceof WebSearchError && err.kind === 'aborted')) throw err
      console.error(`[PersonaConfig] 搜索「${category.name}」失败：${messageOf(err)}`)
      lastError = err
    }
  }
  if (results.length === 0) throw new PersonaConfigStepError(messageOf(lastError))
  const pages = selectPages(results)
  if (pages.length === 0) throw new PersonaConfigStepError(NO_SOURCES_REASON)
  return pages
}

export async function readPages(
  pages: SourcePage[],
  fetching: boolean,
  signal: AbortSignal,
  onProgress?: (done: number, total: number) => void
): Promise<PageBody[]> {
  const total = pages.length
  let done = 0
  const bodies: PageBody[] = []
  for (const [i, page] of pages.entries()) {
    let body = page.excerpt
    if (fetching) {
      try {
        body = await fetchPageText(page.url, signal)
      } catch (err) {
        if (signal.aborted || (err instanceof WebSearchError && err.kind === 'aborted')) throw err
        console.error(`[PersonaConfig] 读取网页失败，改用搜索摘录：${page.url}；${messageOf(err)}`)
      }
      done++
      onProgress?.(done, total)
    }
    if (body.trim() === '') continue
    bodies.push({ page: i + 1, title: page.title, url: page.url, body })
  }
  return bodies
}
