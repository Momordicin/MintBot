// services/core/personaConfig/sections.test.ts — 切分与拼回测试：完整人设打乱顺序后按固定段序拼回、标题说明保留、每句位置、列表项里的段名标签
// 用法：pnpm test
// 对应文件：services/core/personaConfig/sections.ts
import { describe, expect, it } from 'vitest'
import { assemble, parsePersona } from './sections.js'

describe('拼回', () => {
  it('模型输出顺序打乱时仍按固定顺序拼回，# 性格 只出现一次，说明原样跟在标题后，每句位置正确', () => {
    const text = [
      '开头。',
      '# 语气示例（只参考语气，不要照抄）', '他：你好。',
      '## 内里', '- 怕离别。',
      '# 边界', '- 不说教。',
      '# 怎么回应他', '- 先听他说完。',
      '# 性格 两面', '## 表面', '- 活泼。',
      '# 说话方式', '- 说话很短。',
      '# 喜好与特长', '- 会弹琴。',
      '# 你和用户', '- 你叫他哥哥。',
      '# 身份', '- 你叫甲。你在桌面上。',
    ].join('\n')
    const { persona, placed } = assemble(parsePersona(text))
    expect(persona).toBe([
      '- 开头。',
      '# 身份', '- 你叫甲。你在桌面上。',
      '# 你和用户', '- 你叫他哥哥。',
      '# 性格 两面', '## 表面', '- 活泼。', '## 内里', '- 怕离别。',
      '# 喜好与特长', '- 会弹琴。',
      '# 说话方式', '- 说话很短。',
      '# 怎么回应他', '- 先听他说完。',
      '# 边界', '- 不说教。',
      '# 语气示例（只参考语气，不要照抄）', '- 他：你好。',
    ].join('\n'))
    expect(placed.map(item => [item.section, item.text])).toEqual([
      [null, '开头。'], ['身份', '你叫甲。'], ['身份', '你在桌面上。'], ['你和用户', '你叫他哥哥。'], ['表面', '活泼。'], ['内里', '怕离别。'],
      ['喜好与特长', '会弹琴。'], ['说话方式', '说话很短。'], ['怎么回应他', '先听他说完。'], ['边界', '不说教。'], ['语气示例', '他：你好。'],
    ])
    for (const item of placed) expect(persona.slice(item.start, item.end)).toBe(item.text)
  })

  it('列表项开头写成段名标签时按段名切分，只有段名时只切换段落', () => {
    const text = ['- 身份：甲。', '- 你和用户：乙。', '- 性格', '## 表面', '- 丙。'].join('\n')
    const sections = parsePersona(text)
    expect(sections.map(section => [section.name, section.items])).toEqual([
      ['身份', [['甲。']]], ['你和用户', [['乙。']]], ['表面', [['丙。']]],
    ])
    expect(assemble(sections).persona).toBe('# 身份\n- 甲。\n# 你和用户\n- 乙。\n# 性格\n## 表面\n- 丙。')
  })
})
