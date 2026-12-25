import type { Citation, Material, Task } from './types'

/** 引用格式化：GB/T 7714 与 BibTeX（对标 Zotero 的「引文导出」） */

function splitAuthors(raw: string): string[] {
  return raw.split(/[;；,，、]/).map((s) => s.trim()).filter(Boolean)
}

function gbtAuthors(raw: string): string {
  const list = splitAuthors(raw)
  if (!list.length) return ''
  if (list.length > 3) return `${list.slice(0, 3).join(', ')}, 等`
  return list.join(', ')
}

function docType(c: Citation): string {
  const s = c.source ?? ''
  if (/出版社|Press|大学|University|学位/.test(s)) return 'M'
  if (/会议|Proceedings|Conference|Workshop|Symposium/i.test(s)) return 'C'
  if (/硕士|博士/.test(s)) return 'D'
  return 'J'
}

export function formatGB7714(c: Citation): string {
  const authors = gbtAuthors(c.authors)
  const title = (c.title || '（未填标题）').trim()
  const src = (c.source || '').trim()
  const year = (c.year || '').trim()
  const parts: string[] = []
  if (authors) parts.push(`${authors}. `)
  parts.push(`${title}[${docType(c)}]. `)
  if (src) parts.push(`${src}, `)
  if (year) parts.push(`${year}`)
  let line = parts.join('').replace(/, $/, '').trim()
  if (!line.endsWith('.')) line += '.'
  if (c.doi?.trim()) line += ` DOI:${c.doi.trim()}.`
  else if (c.url?.trim()) line += ` ${c.url.trim()}.`
  return line
}

function bibEscape(s: string): string {
  return s.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim()
}

function asciiSlug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, ' ')
}

export function citationKey(c: Citation, used: Set<string>): string {
  const firstAuthor = splitAuthors(c.authors)[0] ?? ''
  const firstTitleWord = (asciiSlug(c.title).trim().split(/\s+/)[0] ?? '') || 'ref'
  const authorPart = (asciiSlug(firstAuthor).trim().split(/\s+/)[0] ?? '')
  const year = (c.year || '').replace(/\D/g, '').slice(-2) || 'nd'
  let base = `${authorPart || firstTitleWord || 'ref'}${year}`
  base = base.replace(/^[^a-z]+/, '') || 'ref'
  let key = base
  let i = 0
  while (used.has(key)) {
    i++
    key = `${base}${String.fromCharCode(96 + i)}`
  }
  used.add(key)
  return key
}

export function formatBibtex(c: Citation, key: string): string {
  const type = docType(c) === 'J' ? 'article' : docType(c) === 'C' ? 'inproceedings' : 'book'
  const fieldName = docType(c) === 'C' ? 'booktitle' : docType(c) === 'J' ? 'journal' : 'publisher'
  const lines: string[] = [`@${type}{${key},`]
  const push = (name: string, value?: string) => {
    if (value && value.trim()) lines.push(`  ${name} = {${bibEscape(value)}},`)
  }
  push('author', c.authors.replace(/[;；、]/g, ' and '))
  push('title', c.title)
  push(fieldName, c.source)
  push('year', c.year)
  push('doi', c.doi)
  push('url', c.url)
  // 去掉最后一行末尾逗号
  if (lines.length > 1) lines[lines.length - 1] = lines[lines.length - 1].replace(/,$/, '')
  lines.push('}')
  return lines.join('\n')
}

const RIS_TYPE: Record<string, string> = { J: 'JOUR', M: 'BOOK', C: 'CPAPER', D: 'THES' }

/** RIS：Zotero / EndNote / NoteExpress 都能直接导入 */
export function formatRis(c: Citation): string {
  const type = docType(c)
  const lines: string[] = [`TY  - ${RIS_TYPE[type] ?? 'GEN'}`]
  for (const author of splitAuthors(c.authors)) lines.push(`AU  - ${author}`)
  if (c.title?.trim()) lines.push(`TI  - ${c.title.trim()}`)
  const source = c.source?.trim()
  if (source) lines.push(`${type === 'J' ? 'JO' : type === 'C' ? 'T2' : 'PB'}  - ${source}`)
  const year = (c.year || '').replace(/\D/g, '').slice(0, 4)
  if (year) lines.push(`PY  - ${year}`)
  if (c.doi?.trim()) lines.push(`DO  - ${c.doi.trim()}`)
  else if (c.url?.trim()) lines.push(`UR  - ${c.url.trim()}`)
  lines.push('ER  - ')
  return lines.join('\r\n')
}

export function citationFilled(c?: Citation): boolean {
  if (!c) return false
  return !!(c.title?.trim() || c.authors?.trim() || c.year?.trim() || c.source?.trim() || c.doi?.trim() || c.url?.trim())
}

export interface CitationEntry {
  material: Material
  key: string
  gbt: string
  bib: string
  ris: string
}

/** 汇总任务中所有已填引用信息的材料，生成可直接粘贴的参考文献列表与 .bib / .ris 文件内容 */
export function collectCitations(task: Pick<Task, 'materials'>): {
  entries: CitationEntry[]
  gbt: string
  bib: string
  ris: string
} {
  const used = new Set<string>()
  const entries: CitationEntry[] = []
  for (const m of task.materials ?? []) {
    if (!citationFilled(m.citation)) continue
    const c = m.citation as Citation
    const key = citationKey({ ...c, title: c.title || m.name }, used)
    entries.push({ material: m, key, gbt: formatGB7714(c), bib: formatBibtex(c, key), ris: formatRis(c) })
  }
  const gbt = entries.map((e, i) => `[${i + 1}] ${e.gbt}`).join('\n')
  const bib = entries.map((e) => e.bib).join('\n\n')
  const ris = entries.map((e) => e.ris).join('\r\n')
  return { entries, gbt, bib, ris }
}
