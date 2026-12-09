// services/core/personaConfig/chunks.ts — 资料页正文的截断与分块：按空行分段，相邻段落合并成不超过 1500 字的块，超长段落硬切，块号 p{页号}-{块序号}
// 用法：personaConfig/run.ts 调 truncateBody / chunkPage
// 对应文件：services/core/personaConfig/run.ts / services/core/personaConfig/chunks.test.ts
const MAX_BODY_CHARS = 20000
const TRUNCATED_MARK = '[正文已截断]'
const MAX_CHUNK_CHARS = 1500

export interface Chunk {
  id: string
  page: number
  title: string
  url: string
  text: string
}

export function truncateBody(body: string): string {
  const chars = [...body]
  return chars.length > MAX_BODY_CHARS ? chars.slice(0, MAX_BODY_CHARS).join('') + TRUNCATED_MARK : body
}

export function chunkText(body: string): string[] {
  const pieces: string[] = []
  let current = ''
  let currentLength = 0
  const flush = () => {
    if (current !== '') pieces.push(current)
    current = ''
    currentLength = 0
  }
  for (const paragraph of body.split(/\r?\n[ \t]*\r?\n/).map(item => item.trim()).filter(item => item !== '')) {
    const chars = [...paragraph]
    if (chars.length > MAX_CHUNK_CHARS) {
      flush()
      for (let i = 0; i < chars.length; i += MAX_CHUNK_CHARS) pieces.push(chars.slice(i, i + MAX_CHUNK_CHARS).join(''))
      continue
    }
    if (current !== '' && currentLength + 2 + chars.length > MAX_CHUNK_CHARS) flush()
    current = current === '' ? paragraph : `${current}\n\n${paragraph}`
    currentLength = currentLength === 0 ? chars.length : currentLength + 2 + chars.length
  }
  flush()
  return pieces
}

export function chunkPage(page: { page: number; title: string; url: string }, body: string): Chunk[] {
  return chunkText(body).map((text, i) => ({ page: page.page, title: page.title, url: page.url, id: `p${page.page}-${i + 1}`, text }))
}
