// services/core/roleConfig/hotwords.test.ts — 错写表的段生成、按角色编号覆盖、所有角色共用段插入、完整性判断，以及写文件排队与编码检查的测试
// 用法：pnpm test；mock voice/agent.js，文件读写的用例只写系统临时目录
// 对应文件：services/core/roleConfig/hotwords.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const file = vi.hoisted(() => ({ path: '' }))
vi.mock('../voice/agent.js', () => ({ hotwordsPath: () => file.path }))

import { buildSection, ensureSharedSection, insertSharedSection, isComplete, saveHotwordsSection, upsertSection } from './hotwords.js'

describe('buildSection', () => {
  const cases: { title: string; entries: { name: string; misspellings: string[] }[]; expected: string[] }[] = [
    {
      title: '去掉空的、与称呼相同的（不区分大小写）、重复的、含 | 的、以 # 开头的错写',
      entries: [{ name: 'Aemeath', misspellings: ['', '  ', 'aemeath', 'Eith', ' Eith', 'a|b', '#Emith', 'Emith'] }],
      expected: ['Aemeath | Eith | Emith'],
    },
    { title: '没有错写时只写称呼', entries: [{ name: '爱弥斯', misspellings: [] }], expected: ['爱弥斯'] },
  ]

  it.each(cases)('$title', ({ entries, expected }) => {
    expect(buildSection('爱弥斯', '2026-11-10', 'id-1', entries)).toBe(['# 爱弥斯 2026-11-10 id-1', ...expected].join('\n'))
  })
})

describe('upsertSection', () => {
  const sectionA = '# 甲 2026-11-10 id-a\n甲 | 假'
  const sectionB = '# 乙 2026-11-09 id-b\n乙'
  const sectionC = '# 丙 2026-11-08 id-c\n丙'
  const sectionNew = '# 甲 2026-11-11 id-a\n新'
  const cases: { title: string; text: string; expected: string }[] = [
    { title: '没有这个角色的段时追加到末尾', text: `${sectionB}\n`, expected: `${sectionB}\n${sectionNew}\n` },
    {
      title: '有这个角色的段时整段覆盖，前后其他角色的段不变',
      text: `${sectionB}\n${sectionA}\n额外\n${sectionC}\n`,
      expected: `${sectionB}\n${sectionNew}\n${sectionC}\n`,
    },
  ]

  it.each(cases)('$title', ({ text, expected }) => {
    expect(upsertSection(text, 'id-a', sectionNew)).toBe(expected)
  })
})

describe('isComplete', () => {
  const text = '# 乙 2026-11-09 id-b\n乙\n# 甲 2026-11-10 id-a\n甲 | 假\n飞行雪绒\n'
  const cases: { title: string; id: string; names: string[]; expected: boolean }[] = [
    { title: '每个称呼都有一行', id: 'id-a', names: ['甲', '飞行雪绒'], expected: true },
    { title: '缺一个称呼', id: 'id-a', names: ['甲', '丙'], expected: false },
    { title: '没有这个角色的段', id: 'id-z', names: ['甲'], expected: false },
  ]

  it.each(cases)('$title', ({ id, names, expected }) => {
    expect(isComplete(text, id, names)).toBe(expected)
  })
})

describe('insertSharedSection', () => {
  const shared = 'CapsWriter | Caps Rider\r\nClaude | 克劳德 | cloud ~~~ weather | sky \r\n'
  const inserted = '# 所有角色共用\nCapsWriter | Caps Rider\nClaude | 克劳德 | cloud ~~~ weather | sky \n'
  const cases: { title: string; text: string; expected: string }[] = [
    { title: '空文件写入标题行和公用错写', text: '', expected: inserted },
    {
      title: '没有标题行时插入到最前面，原有内容一字不改',
      text: '前言\r\n# 甲 2026-11-10 id-a\r\n甲 | 假',
      expected: `${inserted}前言\r\n# 甲 2026-11-10 id-a\r\n甲 | 假`,
    },
    {
      title: '已有标题行时不动，删掉的公用错写不补回',
      text: '# 甲 2026-11-10 id-a\n甲\n# 所有角色共用\nClaude | 克劳德\n',
      expected: '# 甲 2026-11-10 id-a\n甲\n# 所有角色共用\nClaude | 克劳德\n',
    },
  ]

  it.each(cases)('$title', ({ text, expected }) => {
    expect(insertSharedSection(text, shared)).toBe(expected)
  })
})

describe('hotwords.txt writes', () => {
  let dir: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mintbot-hotwords-test-'))
    file.path = path.join(dir, 'hotwords.txt')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('runs the shared section insert and section saves one after another', async () => {
    fs.writeFileSync(file.path, '# 甲 2026-11-10 id-a\n甲\n')
    await Promise.all([
      saveHotwordsSection('乙', 'id-b', [{ name: '乙', misspellings: [] }]),
      ensureSharedSection('Claude | 克劳德\n'),
      saveHotwordsSection('丙', 'id-c', [{ name: '丙', misspellings: [] }]),
    ])
    const lines = fs.readFileSync(file.path, 'utf-8').split('\n')
    expect(lines.slice(0, 2)).toEqual(['# 所有角色共用', 'Claude | 克劳德'])
    for (const id of ['id-a', 'id-b', 'id-c']) expect(lines.some(line => line.startsWith('# ') && line.endsWith(` ${id}`))).toBe(true)
  })

  it('keeps running queued writes after one fails', async () => {
    vi.spyOn(fs.promises, 'readFile').mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    const failed = saveHotwordsSection('甲', 'id-a', [{ name: '甲', misspellings: [] }])
    const saved = saveHotwordsSection('乙', 'id-b', [{ name: '乙', misspellings: [] }])
    await expect(failed).rejects.toThrow('busy')
    await saved
    expect(fs.readFileSync(file.path, 'utf-8')).toMatch(/^# 乙 \S+ id-b\n乙\n$/)
  })

  const encodings: { title: string; bytes: Buffer; expected: Buffer | null }[] = [
    { title: 'GBK 文件不改写并记错误', bytes: Buffer.from([0x23, 0x20, 0xbc, 0xd7, 0x0a]), expected: null },
    { title: 'UTF-16 文件不改写并记错误', bytes: Buffer.from('\ufeff# 甲\n', 'utf16le'), expected: null },
    {
      title: '带 BOM 的 UTF-8 文件保留 BOM，公用段插在 BOM 之后',
      bytes: Buffer.from('\ufeff# 甲 2026-11-10 id-a\n', 'utf-8'),
      expected: Buffer.from('\ufeff# 所有角色共用\nClaude\n# 甲 2026-11-10 id-a\n', 'utf-8'),
    },
  ]

  it.each(encodings)('$title', async ({ bytes, expected }) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    fs.writeFileSync(file.path, bytes)
    await ensureSharedSection('Claude\n')
    expect(fs.readFileSync(file.path)).toEqual(expected ?? bytes)
    expect(error).toHaveBeenCalledTimes(expected ? 0 : 1)
  })
})
