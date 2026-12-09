// services/core/personaConfig/chunks.test.ts — 分块测试：超长段落硬切且不切断代理对、块号
// 用法：pnpm test
// 对应文件：services/core/personaConfig/chunks.ts
import { describe, expect, it } from 'vitest'
import { chunkPage } from './chunks.js'

const text = (length: number, char = '字') => char.repeat(length)

describe('分块', () => {
  it('超长段落按 1500 硬切，不切断代理对，不与前后段合并；块号为 p{页号}-{块序号}，从 1 开始', () => {
    const chunks = chunkPage({ page: 3, title: 'T', url: 'https://a' }, `${text(5)}\n\n${text(3200, '😀')}\n\n${text(6)}`)
    expect(chunks.map(chunk => [chunk.id, chunk.text])).toEqual([
      ['p3-1', text(5)],
      ['p3-2', text(1500, '😀')],
      ['p3-3', text(1500, '😀')],
      ['p3-4', text(200, '😀')],
      ['p3-5', text(6)],
    ])
  })
})
