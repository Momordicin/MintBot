// services/core/personaConfig/sections.ts — 人设的切分与拼回：识别段标题与标题说明、按列表项和句切分、按固定段序把分段拼回 Markdown 全文并给出每句的位置
// 用法：personaConfig/generate.ts 调 parsePersona / assemble / personaOrder / charCount；compress.ts 调 sentencesOfSection / assemble / charCount；run.ts 用 Section 类型读写 draft.json 与 compress.json
// 对应文件：services/core/personaConfig/generate.ts / services/core/personaConfig/compress.ts / services/core/personaConfig/run.ts / services/core/personaConfig/sections.test.ts
const SECTION_NAMES = ['身份', '你和用户', '表面', '内里', '喜好与特长', '说话方式', '怎么回应他', '边界', '语气示例']
const PERSONALITY = '性格'
const PERSONALITY_PARTS = ['表面', '内里']
const ORDER: (string | null)[] = [null, ...SECTION_NAMES]

export interface Section {
  name: string | null
  note: string
  items: string[][]
}

export interface PlacedSentence {
  section: string | null
  text: string
  start: number
  end: number
}

interface HeaderPatterns {
  heading: RegExp
  withColon: RegExp
  bare: RegExp
  listed: RegExp
}

interface ReadLine {
  name: string | null
  note: string
  body: string
}

const TERMINATORS = new Set(['。', '！', '？', '!', '?'])
const TRAILERS = new Set(['」', '』', '"', '\'', '）', ')', '】', '”', '’'])
const QUOTE_OPENERS = new Set(['「', '『', '“'])
const QUOTE_CLOSERS = new Set(['」', '』', '”'])
const LIST_MARKER = /^(?:[-*+]|\d+[.)])(?:\s+|$)/
const TAG_LINE = /^<\/?[A-Za-z][^<>]*>$/
const BRACKET_NOTE = /^[（(【［[]/

export function charCount(text: string): number {
  return [...text].length
}

function colonPattern(alternatives: string): RegExp {
  return new RegExp(`^(?:\\*\\*)?\\s*(${alternatives})\\s*(?:\\*\\*)?\\s*[：:]\\s*(?:\\*\\*)?\\s*`)
}

function headerPatterns(names: string[]): HeaderPatterns {
  const alternatives = names.join('|')
  return {
    heading: new RegExp(`^#+\\s*(?:\\*\\*)?\\s*(${alternatives})\\s*(?:\\*\\*)?\\s*(?:([：:])\\s*(?:\\*\\*)?\\s*)?`),
    withColon: colonPattern(alternatives),
    bare: new RegExp(`^(?:\\*\\*)?\\s*(${alternatives})\\s*(?:\\*\\*)?\\s*$`),
    listed: new RegExp(`^(?:\\*\\*)?\\s*(${alternatives})\\s*(?:\\*\\*)?\\s*(?:[：:]\\s*(?:\\*\\*)?\\s*|$)`),
  }
}

const ALL_HEADERS = headerPatterns([...SECTION_NAMES, PERSONALITY])

function stripListMarker(line: string): string {
  return line.replace(LIST_MARKER, '').trim()
}

function readLine(raw: string, patterns: HeaderPatterns): ReadLine | null {
  const line = raw.trim()
  if (line === '' || line.startsWith('```') || TAG_LINE.test(line)) return null
  if (line.startsWith('#')) {
    const heading = patterns.heading.exec(line)
    if (!heading) return null
    const rest = line.slice(heading[0].length)
    return heading[2] ? { name: heading[1], note: '', body: rest } : { name: heading[1], note: rest.trim().replace(/\*\*$/, '').trim(), body: '' }
  }
  const body = stripListMarker(line)
  if (body !== line) {
    const listed = patterns.listed.exec(body)
    return listed ? { name: listed[1], note: '', body: body.slice(listed[0].length) } : { name: null, note: '', body }
  }
  const withColon = patterns.withColon.exec(line)
  if (withColon) return { name: withColon[1], note: '', body: line.slice(withColon[0].length) }
  const bare = patterns.bare.exec(line)
  return bare ? { name: bare[1], note: '', body: '' } : { name: null, note: '', body: line }
}

export function splitSentences(line: string): string[] {
  const chars = [...line]
  const sentences: string[] = []
  let current = ''
  let depth = 0
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]
    current += char
    if (QUOTE_OPENERS.has(char)) {
      depth++
    } else if (QUOTE_CLOSERS.has(char) && depth > 0) {
      depth--
    } else if (depth === 0 && TERMINATORS.has(char)) {
      while (i + 1 < chars.length && (TERMINATORS.has(chars[i + 1]) || TRAILERS.has(chars[i + 1]))) {
        i++
        current += chars[i]
      }
      sentences.push(current)
      current = ''
    }
  }
  sentences.push(current)
  return sentences.map(sentence => sentence.trim()).filter(sentence => sentence !== '')
}

export function parsePersona(text: string): Section[] {
  const untitled: Section = { name: null, note: '', items: [] }
  const personality: Section = { name: PERSONALITY, note: '', items: [] }
  const sections: Section[] = []
  let current: Section | null = untitled
  const open = (name: string, note: string): Section => {
    let section = sections.find(item => item.name === name)
    if (!section) {
      section = { name, note: '', items: [] }
      sections.push(section)
    }
    if (section.note === '') section.note = note
    return section
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = readLine(raw, ALL_HEADERS)
    if (!line) continue
    if (line.name === PERSONALITY) {
      current = null
      if (personality.note === '') personality.note = line.note
    } else if (line.name !== null) {
      current = open(line.name, line.note)
    }
    const item = splitSentences(line.body)
    if (item.length === 0) continue
    current ??= open(PERSONALITY_PARTS[0], '')
    current.items.push(item)
  }
  const filled = [untitled, ...sections].filter(section => section.items.length > 0)
  return filled.length > 0 && personality.note !== '' ? [...filled, personality] : filled
}

export function sentencesOfSection(text: string, names: string[]): string[][] {
  const patterns = headerPatterns(names)
  return text.split(/\r?\n/)
    .map(raw => readLine(raw, patterns))
    .filter((line): line is ReadLine => line !== null)
    .map(line => splitSentences(line.body))
    .filter(item => item.length > 0)
}

export function personaOrder<T extends { name: string | null }>(sections: T[]): T[] {
  return ORDER.flatMap(name => sections.filter(section => section.name === name))
}

function headingLine(marks: string, name: string, note: string | undefined): string {
  if (!note) return `${marks} ${name}`
  return `${marks} ${name}${BRACKET_NOTE.test(note) ? '' : ' '}${note}`
}

export function assemble(sections: Section[]): { persona: string; placed: PlacedSentence[] } {
  const lines: string[] = []
  const placed: PlacedSentence[] = []
  let offset = 0
  const push = (line: string) => {
    lines.push(line)
    offset += line.length + 1
  }
  const personalityNote = sections.find(section => section.name === PERSONALITY)?.note
  let personalityShown = false
  for (const section of personaOrder(sections)) {
    if (section.items.length === 0) continue
    if (section.name !== null && PERSONALITY_PARTS.includes(section.name)) {
      if (!personalityShown) push(headingLine('#', PERSONALITY, personalityNote))
      personalityShown = true
      push(headingLine('##', section.name, section.note))
    } else if (section.name !== null) {
      push(headingLine('#', section.name, section.note))
    }
    for (const item of section.items) {
      let line = '- '
      for (const text of item) {
        const start = offset + line.length
        placed.push({ section: section.name, text, start, end: start + text.length })
        line += text
      }
      push(line)
    }
  }
  return { persona: lines.join('\n'), placed }
}
