// services/core/personaConfig/archive.test.ts — 归档测试：按编号合并重复与删除矛盾（保留首条、块号并集、顺序不变）、格式不对的判定
// 用法：pnpm test；模型用替身
// 对应文件：services/core/personaConfig/archive.ts
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { archiveChunks, mergeFacts, type Fact } from './archive.js'
import type { Chunk } from './chunks.js'
import { BAD_FORMAT_REASON } from './steps.js'

const chunk = (id: string, length: number): Chunk => ({ id, page: 1, title: 'T', url: '', text: '字'.repeat(length) })
const fact = (text: string, chunks: string[] = ['p1-1'], category = 'identity'): Fact => ({ category, text, chunks })

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('合并与矛盾删除', () => {
  it('保留第一个编号的文字和分类，块号为全组并集；矛盾条目删除；剩余条目保持原来的先后顺序', () => {
    const base = [
      fact('一', ['a', 'b']),
      fact('二', ['c'], 'protagonist'),
      fact('三', ['b', 'd'], 'interests'),
      fact('四', ['e']),
      fact('五', ['a']),
    ]
    expect(mergeFacts(base, [[4, 2]], [[3]])).toEqual({
      facts: [fact('一', ['a', 'b']), fact('四', ['e', 'c']), fact('五', ['a'])],
      removed: [fact('三', ['b', 'd'], 'interests')],
    })
  })
})

describe('格式不对', () => {
  it('一批的结果格式不对时整步失败并带上原始回复', async () => {
    const ask = vi.fn().mockResolvedValue('{"facts": [{"category": "identity", "text": "一"}]}')
    await expect(archiveChunks({ chunks: [chunk('p1-1', 10)], mainName: '名', work: '', ask })).rejects.toMatchObject({
      reason: BAD_FORMAT_REASON,
      raw: '{"facts": [{"category": "identity", "text": "一"}]}',
    })
  })
})
