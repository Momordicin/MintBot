// services/core/personaConfig/compress.test.ts — 压缩测试：轮次顺序、不压缩的段从不交给模型、到上限即停
// 用法：pnpm test；模型用替身
// 对应文件：services/core/personaConfig/compress.ts
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { compressPersona, personaLength } from './compress.js'
import type { Section } from './sections.js'

const long = (char: string, count: number) => `${char.repeat(count)}。`

const SECTIONS: Section[] = [
  { name: null, note: '', items: [[long('无', 20)]] },
  { name: '身份', note: '', items: [[long('身', 50)]] },
  { name: '你和用户', note: '', items: [[long('你', 50)]] },
  { name: '表面', note: '', items: [[long('表', 50)]] },
  { name: '内里', note: '', items: [[long('内', 50)]] },
  { name: '喜好与特长', note: '', items: [[long('喜', 50)]] },
  { name: '说话方式', note: '', items: [[long('说', 50)]] },
  { name: '怎么回应他', note: '', items: [[long('回', 50)]] },
  { name: '边界', note: '', items: [[long('边', 50)]] },
  { name: '语气示例', note: '（只参考语气）', items: [[long('语', 50), long('气', 50)], [long('示', 50)]] },
]

function sectionOf(prompt: string): string {
  return /人设中的「(.+?)」一段/.exec(prompt)![1]
}

const itemsOf = (sections: Section[], name: string) => sections.find(section => section.name === name)!.items

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('压缩', () => {
  it('按语气示例、喜好与特长的顺序压缩，不超过上限即停；其余段从不交给模型且原样不动', async () => {
    const ask = vi.fn(async (_prompt: string) => '- 短。')
    const result = await compressPersona({ sections: SECTIONS, limit: personaLength(SECTIONS) - 160, mainName: '名', ask })
    expect(ask.mock.calls.map(([prompt]) => sectionOf(prompt))).toEqual(['语气示例', '喜好与特长'])
    expect(itemsOf(result.sections, '语气示例')).toEqual([['短。']])
    expect(itemsOf(result.sections, '喜好与特长')).toEqual([['短。']])
    for (const index of [0, 1, 2, 3, 4, 6, 7, 8]) expect(result.sections[index]).toBe(SECTIONS[index])
    expect(result.overBy).toBeNull()
  })
})
