import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import type { PageLayout, PageParagraph, Rect } from './types'
import { getPageLayout, listPageLayouts, putPageLayout } from './db'
import { openPdf } from './pdfjs'

/** 段落提取算法版本：算法调整后缓存自动失效 */
export const PAGE_SCHEMA = 'p3'

export function docKeyOf(material: { fingerprint?: string; id: string }): string {
  return `${material.fingerprint || `m-${material.id}`}:${PAGE_SCHEMA}`
}

interface Piece {
  text: string
  x: number
  top: number
  right: number
  bottom: number
  fontH: number
}

interface Line {
  pieces: Piece[]
  x: number
  right: number
  top: number
  bottom: number
  fontH: number
  text: string
}

interface TextItemLike {
  str?: unknown
  transform?: number[]
  width?: number
  height?: number
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
const isCjk = (ch: string) => /[\u3400-\u9fff\uf900-\ufaff]/.test(ch)

/** 清除两端对齐 / 字距拉开的汉字间空格，让摘录与检索文本读起来自然 */
function tidyCjkSpaces(s: string): string {
  let out = s.replace(/\s+/g, ' ').trim()
  for (let i = 0; i < 3; i++) {
    out = out.replace(/([\u3400-\u9fff\u3000-\u303f]) (?=[\u3400-\u9fff\u3000-\u303f])/g, '$1')
  }
  return out
}

function unionRect(rects: Rect[]): Rect {
  let x1 = 1, y1 = 1, x2 = 0, y2 = 0
  for (const r of rects) {
    x1 = Math.min(x1, r.x); y1 = Math.min(y1, r.y)
    x2 = Math.max(x2, r.x + r.w); y2 = Math.max(y2, r.y + r.h)
  }
  return { x: clamp01(x1), y: clamp01(y1), w: clamp01(x2) - clamp01(x1), h: clamp01(y2) - clamp01(y1) }
}

const PARA_START = /^\s*(?:[•·▪◦●○\-*—]|\d{1,2}[.、)）]|[（(]\d{1,2}[)）]|[一二三四五六七八九十]{1,3}[、.]|第[一二三四五六七八九十百\d]+[章节部分]|Chapter\s+\d|Section\s+\d)/i
const ENDS_SENTENCE = /[。！？.!?：:；;]\s*$/

function buildLines(pieces: Piece[], pageHeight: number): Line[] {
  const sorted = [...pieces].sort((a, b) => a.top - b.top || a.x - b.x)
  const lines: Line[] = []
  for (const p of sorted) {
    const mid = (p.top + p.bottom) / 2
    const target = lines.find((l) => {
      const lmid = (l.top + l.bottom) / 2
      return Math.abs(lmid - mid) < Math.max(l.fontH, p.fontH) * 0.55
    })
    if (target) {
      target.pieces.push(p)
      target.top = Math.min(target.top, p.top)
      target.bottom = Math.max(target.bottom, p.bottom)
      target.x = Math.min(target.x, p.x)
      target.right = Math.max(target.right, p.right)
      target.fontH = Math.max(target.fontH, p.fontH)
    } else {
      lines.push({ pieces: [p], x: p.x, right: p.right, top: p.top, bottom: p.bottom, fontH: p.fontH, text: '' })
    }
  }
  // 每行内部按 x 拼接文字
  for (const line of lines) {
    line.pieces.sort((a, b) => a.x - b.x)
    let text = ''
    let prev: Piece | null = null
    const lineH = line.fontH || pageHeight * 0.015
    for (const pc of line.pieces) {
      const t = pc.text
      if (!t) continue
      if (prev) {
        const gap = pc.x - prev.right
        const needSpace = gap > Math.max(1, lineH * 0.22)
        const lastCh = text.slice(-1)
        const firstCh = t.trimStart().slice(0, 1)
        if (needSpace && lastCh && !/\s/.test(lastCh) && !isCjk(lastCh) && !isCjk(firstCh)) text += ' '
      }
      text += t
      prev = pc
    }
    line.text = tidyCjkSpaces(text)
  }
  return lines.filter((l) => l.text.length > 0).sort((a, b) => a.top - b.top || a.x - b.x)
}

/** 把一页的文字按版面几何切分成段落：换行间隔、字号变化、列表起始、首行缩进都会切段 */
export async function extractPageLayout(page: PDFPageProxy, pageNum: number): Promise<PageLayout> {
  const viewport = page.getViewport({ scale: 1 })
  const W = viewport.width || 1
  const H = viewport.height || 1
  const content = await page.getTextContent()
  const pieces: Piece[] = []

  for (const raw of content.items) {
    const item = raw as TextItemLike
    if (typeof item.str !== 'string') continue
    const str = item.str
    if (!str.trim()) continue
    const tr = item.transform
    if (!tr || tr.length < 6) continue
    // 用 viewport 把 PDF 坐标（原点左下、y 向上）转成视口坐标（原点左上、y 向下）
    const [vx, vyBaseline] = viewport.convertToViewportPoint(tr[4], tr[5])
    const rawH = item.height || Math.hypot(tr[2], tr[3]) || 10
    const fontH = Math.max(4, rawH * viewport.scale)
    const width = Math.max(1, (item.width || str.length * fontH * 0.6) * viewport.scale)
    const topPx = vyBaseline - fontH * 0.85
    const bottomPx = topPx + fontH * 1.05
    const boxLeft = clamp01((vx - width * 0.01) / W)
    const boxRight = clamp01((vx + width * 1.01) / W)
    const boxTop = clamp01(topPx / H)
    const boxBottom = clamp01(bottomPx / H)
    if (boxRight - boxLeft <= 0) continue
    pieces.push({ text: str, x: boxLeft, right: boxRight, top: boxTop, bottom: boxBottom, fontH: fontH / H })
  }

  const lines = buildLines(pieces, H)
  const paragraphs: PageParagraph[] = []
  let current: Line[] = []

  const pushPara = () => {
    if (!current.length) return
    const rects = current.map((l) => ({ x: l.x, y: l.top, w: l.right - l.x, h: l.bottom - l.top }))
    paragraphs.push({
      index: paragraphs.length,
      text: current.map((l) => l.text).join('\n'),
      rect: unionRect(rects),
      lineRects: rects,
    })
    current = []
  }

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i]
    const prev = i > 0 ? lines[i - 1] : null
    let breakBefore = false
    if (!prev || current.length === 0) {
      breakBefore = false
    } else {
      const lastLine = current[current.length - 1]
      const gap = ln.top - lastLine.bottom
      const avgH = (ln.fontH + lastLine.fontH) / 2
      const sizeJump = Math.abs(ln.fontH - lastLine.fontH) > lastLine.fontH * 0.16
      const indent = ln.x - lastLine.x > avgH * 1.6
      const paraStart = PARA_START.test(ln.text) && (ENDS_SENTENCE.test(lastLine.text) || lastLine.right - lastLine.x > 0.72 || sizeJump || gap > avgH * 0.6)
      // 段间距明显大于行距：中文排版行距约 1.5~1.9 倍字号，行间空隙约 0.6~1.0 倍字号，
      // 段间再额外留出约半行左右，因此阈值取 1.1 倍字号
      if (gap > avgH * 1.1 || sizeJump) breakBefore = true
      if (paraStart) breakBefore = true
      // 首行缩进的新段：前一行已收尾，且当前行相对缩进
      if (ENDS_SENTENCE.test(lastLine.text) && indent && lastLine.right > 0.62) breakBefore = true
    }
    if (breakBefore) pushPara()
    current.push(ln)
  }
  pushPara()

  return { page: pageNum, width: W, height: H, paragraphs }
}

/** 读取段落版面：命中本地缓存直接返回，否则提取并写回缓存 */
export async function loadPageLayout(doc: PDFDocumentProxy, docKey: string, pageNum: number): Promise<PageLayout> {
  try {
    const cached = await getPageLayout(docKey, pageNum)
    if (cached) return { page: cached.page, width: cached.width, height: cached.height, paragraphs: cached.paragraphs }
  } catch {
    // 缓存不可用（例如隐私模式）时退化为实时提取
  }
  const page = await doc.getPage(pageNum)
  const layout = await extractPageLayout(page, pageNum)
  try { await putPageLayout(layout, docKey) } catch { /* 缓存写入失败不影响阅读 */ }
  return layout
}

const indexingDocs = new Set<string>()

/** 后台把整份 PDF 的段落版面缓存下来，供 AI 检索与跨设备复现使用 */
export async function indexRemainingPages(doc: PDFDocumentProxy, docKey: string, maxPages = 80): Promise<void> {
  if (indexingDocs.has(docKey)) return
  indexingDocs.add(docKey)
  try {
    let have = new Set<number>()
    try {
      const cached = await listPageLayouts(docKey)
      have = new Set(cached.map((p) => p.page))
    } catch { /* 忽略 */ }
    const total = Math.min(doc.numPages, maxPages)
    for (let n = 1; n <= total; n++) {
      if (have.has(n)) continue
      try {
        const page = await doc.getPage(n)
        const layout = await extractPageLayout(page, n)
        await putPageLayout(layout, docKey)
      } catch {
        return // 文档被关闭或清理时安静结束
      }
    }
  } finally {
    indexingDocs.delete(docKey)
  }
}

/** 不打开阅读器也能建索引（AI 问材料前调用）：从本地 PDF 文件提取未缓存的页 */
export async function indexPdfBlob(blob: Blob, docKey: string, maxPages = 40): Promise<number> {
  const doc = await openPdf(blob)
  let extracted = 0
  try {
    let have = new Set<number>()
    try {
      const cached = await listPageLayouts(docKey)
      have = new Set(cached.map((p) => p.page))
    } catch { /* 忽略 */ }
    const total = Math.min(doc.numPages, maxPages)
    for (let n = 1; n <= total; n++) {
      if (have.has(n)) continue
      try {
        const page = await doc.getPage(n)
        const layout = await extractPageLayout(page, n)
        await putPageLayout(layout, docKey)
        extracted++
      } catch {
        break
      }
    }
  } finally {
    void doc.cleanup()
  }
  return extracted
}
