// services/core/personaConfig/compress.ts — 人设一键配置第 6b 步：拼回后超过长度上限时按固定顺序逐轮压缩一段，不超过上限即停
// 用法：personaConfig/run.ts 先用 needsCompression(sections, limit) 判断，再调 compressPersona({ sections, limit, mainName, ask })
// 对应文件：services/core/personaConfig/run.ts / services/core/personaConfig/prompts.ts / services/core/personaConfig/sections.ts / services/core/personaConfig/compress.test.ts
import { buildCompressPrompt, COMPRESS_ROUNDS } from './prompts.js'
import { assemble, charCount, sentencesOfSection, type Section } from './sections.js'

export function personaLength(sections: Section[]): number {
  return charCount(assemble(sections).persona)
}

export function needsCompression(sections: Section[], limit: number): boolean {
  return personaLength(sections) > limit
}

export async function compressPersona(params: {
  sections: Section[]
  limit: number
  mainName: string
  ask: (prompt: string) => Promise<string>
}): Promise<{ sections: Section[]; overBy: number | null }> {
  const { limit, mainName, ask } = params
  let sections = params.sections
  let length = personaLength(sections)
  for (const [i, round] of COMPRESS_ROUNDS.entries()) {
    if (length <= limit) break
    const target = sections.find(section => section.name === round.section)
    if (!target) continue
    const body = target.items.map(item => `- ${item.join('')}`).join('\n')
    const reply = (await ask(buildCompressPrompt(mainName, round.label, body, round.requirement))).trim()
    const items = reply === '' ? [] : sentencesOfSection(reply, [round.section, round.label])
    const next = sections.map(section => section === target ? { ...section, items } : section)
    const nextLength = personaLength(next)
    if (items.length === 0 || nextLength >= length) {
      console.log(`[PersonaConfig] 压缩未生效：${round.label} 第 ${i + 1} 轮`)
      continue
    }
    sections = next
    length = nextLength
  }
  return { sections, overBy: length > limit ? length - limit : null }
}
