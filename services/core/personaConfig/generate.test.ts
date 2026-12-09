// services/core/personaConfig/generate.test.ts — 生成与校验测试：内置通用规则只给现有人设缺的段、校验编号超出范围时格式不对、事实去掉 others、删除模型自己生成的句子及空项空段、结果的依据与位置按拼回顺序对应
// 用法：pnpm test；模型用替身
// 对应文件：services/core/personaConfig/generate.ts
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArchiveResult } from './archive.js'
import type { Chunk } from './chunks.js'
import { buildResult, builtinRules, parseVerification, personaFacts, verifyPersona } from './generate.js'
import { BUILTIN_RULES } from './prompts.js'
import type { Section } from './sections.js'
import { BAD_FORMAT_REASON } from './steps.js'

const facts = [
  { category: 'interests', text: '会弹琴', chunks: ['p1-1'] },
  { category: 'protagonist', text: '叫他哥哥', chunks: ['p2-1'] },
]

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('内置通用规则与校验编号', () => {
  it('现有人设有"边界"、没有"怎么回应他"时只给"怎么回应他"', () => {
    expect(builtinRules('# 身份\n- 你是 Mint。\n# 边界\n- 不说教。')).toBe(BUILTIN_RULES[0].text)
  })

  it('persona 编号超出现有人设句数时格式不对', () => {
    const raw = JSON.stringify({ sentences: [{ index: 1, facts: [], persona: [2], rules: [] }] })
    expect(() => parseVerification(raw, 1, 0, 1, 0)).toThrow(expect.objectContaining({ reason: BAD_FORMAT_REASON }))
  })
})

describe('删除模型自己生成的句子', () => {
  const sections: Section[] = [
    { name: null, note: '', items: [['开头。']] },
    { name: '喜好与特长', note: '', items: [['会弹琴。', '编的。'], ['编的三。']] },
    { name: '你和用户', note: '（说明）', items: [['编的二。']] },
    { name: '边界', note: '', items: [['旧设定。']] },
    { name: '性格', note: '（两面）', items: [] },
  ]
  const judge = (items: [number[], boolean][]) => async () => JSON.stringify({
    sentences: items.map(([basis, persona], i) => ({ index: i + 1, facts: basis, persona: persona ? [1] : [], rules: [] })),
  })

  it('只删依据既非事实、也非现有人设、也非内置通用规则的句子；删光句子的项去掉，没有项的段连同段名和说明去掉；全部删光时失败', async () => {
    const result = await verifyPersona({
      sections, facts, persona: '旧设定。',
      ask: judge([[[], true], [[1], false], [[], false], [[], false], [[], false], [[2], true]]),
    })
    expect(result).toEqual({
      sections: [
        { name: null, note: '', items: [[{ text: '开头。', facts: [], persona: true, rules: false }]] },
        { name: '喜好与特长', note: '', items: [[{ text: '会弹琴。', facts: [1], persona: false, rules: false }]] },
        { name: '边界', note: '', items: [[{ text: '旧设定。', facts: [2], persona: true, rules: false }]] },
        { name: '性格', note: '（两面）', items: [] },
      ],
      removed: 3,
    })
    await expect(verifyPersona({ sections, facts, persona: '', ask: judge(Array.from({ length: 6 }, () => [[], false])) }))
      .rejects.toMatchObject({ reason: '校验后没有留下任何内容' })
  })
})

describe('结果', () => {
  const chunks: Chunk[] = [
    { id: 'p1-1', page: 1, title: '网页', url: 'https://a', text: '字'.repeat(300) },
    { id: 'p2-1', page: 2, title: '网页二', url: 'https://b', text: '妹妹' },
  ]
  const archive: ArchiveResult = { facts: [{ category: 'others', text: '有个妹妹', chunks: ['p1-1'] }, ...facts], removed: [{ category: 'identity', text: '矛盾', chunks: ['p1-1'] }] }

  it('事实去掉 others 后，段顺序与拼回顺序不同时，依据、来源摘录、位置、统计仍按拼回后的人设逐句对应', () => {
    const kept = personaFacts(archive.facts)
    expect(kept).toEqual(facts)
    const result = buildResult({
      runId: 'r',
      limit: 10,
      archive,
      facts: kept,
      chunks,
      verified: {
        sections: [
          { name: '喜好与特长', note: '（简述）', items: [[{ text: '会弹琴。', facts: [1], persona: true, rules: false }], [{ text: '叫他哥哥。', facts: [2], persona: false, rules: false }]] },
          { name: null, note: '', items: [[{ text: '开头。', facts: [], persona: true, rules: false }]] },
        ],
        removed: 3,
      },
    })
    expect(result.persona).toBe('- 开头。\n# 喜好与特长（简述）\n- 会弹琴。\n- 叫他哥哥。')
    for (const sentence of result.sentences) expect(result.persona.slice(sentence.start, sentence.end)).toBe(sentence.text)
    expect(result.sentences.map(item => [item.index, item.section, item.basis])).toEqual([
      [1, null, 'persona'],
      [2, '喜好与特长', 'facts'],
      [3, '喜好与特长', 'facts'],
    ])
    expect(result.sentences[1].facts).toEqual([{ text: '会弹琴', sources: [{ title: '网页', url: 'https://a', excerpt: '字'.repeat(200) }] }])
    expect(result.stats).toEqual({ pages: 2, conflicts: 1, removed: 3, overBy: [...result.persona].length - 10 })
  })
})
