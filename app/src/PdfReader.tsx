import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Annotation, PageLayout, PageParagraph, Point, Rect } from './types'
import { HL_COLORS, INK_COLORS, colorLabel, flowText } from './types'
import { getPdfjs, openPdf } from './pdfjs'
import { indexRemainingPages, loadPageLayout } from './pdfIndex'
import { uuid } from './platform'

type RawOutline = NonNullable<Awaited<ReturnType<PDFDocumentProxy['getOutline']>>>
interface OutlineItem { title: string; page: number }

interface SelectionInfo {
  text: string
  rects: Rect[]
  paragraph?: number
  left: number
  top: number
}

interface Props {
  blob: Blob
  fileName: string
  materialId: string
  docKey: string
  startPage: number
  startParagraph?: number
  annotations: Annotation[]
  onUpsertAnnotation: (a: Annotation) => void
  onDeleteAnnotation: (id: string) => void
  onPageChange: (page: number, total: number) => void
  onParagraphChange?: (page: number, paragraph: number) => void
  onMeta?: (meta: { title?: string; author?: string }) => void
  onMinimize?: (page: number, paragraph?: number) => void
  onClose: () => void
  /** 只读：仍可翻页、选段落记断点，但不能新增/修改/删除批注 */
  readOnly?: boolean
  /** 是否允许手写：手机上手指画不清，只给平板与电脑 */
  allowInk?: boolean
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v))
}

function rectContains(r: Rect, x: number, y: number): boolean {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h
}

function findParagraphAt(rects: Rect[], paragraphs: PageParagraph[]): number | undefined {
  if (!rects.length || !paragraphs.length) return undefined
  const r = rects[0]
  const cx = r.x + r.w / 2
  const cy = r.y + r.h / 2
  let best: { index: number; score: number } | null = null
  for (const p of paragraphs) {
    const pr = p.rect
    const ix = Math.max(0, Math.min(pr.x + pr.w, r.x + r.w) - Math.max(pr.x, r.x))
    const iy = Math.max(0, Math.min(pr.y + pr.h, r.y + r.h) - Math.max(pr.y, r.y))
    let score = ix * iy
    if (rectContains(pr, cx, cy)) score += 10
    if (score > (best?.score ?? 0)) best = { index: p.index, score }
  }
  return best ? best.index : undefined
}

function withAlpha(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return `rgba(252, 211, 77, ${alpha})`
  const n = parseInt(m[1], 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

function rectStyle(r: Rect): React.CSSProperties {
  return { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }
}

async function loadOutline(doc: PDFDocumentProxy): Promise<OutlineItem[]> {
  const raw = await doc.getOutline()
  if (!raw) return []
  const out: OutlineItem[] = []
  const walk = async (items: RawOutline) => {
    for (const it of items) {
      try {
        let dest: unknown = it.dest
        if (typeof dest === 'string') dest = await doc.getDestination(dest)
        if (Array.isArray(dest) && dest[0]) {
          const idx = await doc.getPageIndex(dest[0] as Parameters<PDFDocumentProxy['getPageIndex']>[0])
          out.push({ title: (it.title || '').trim() || `第 ${idx + 1} 节`, page: idx + 1 })
        }
      } catch {
        // 某个目录项解析失败不影响其余目录
      }
      if (it.items?.length) await walk(it.items as RawOutline)
    }
  }
  await walk(raw)
  return out
}

/**
 * PDF 精读工作台：
 * - 文本层：可选中文字，划词后一键高亮/批注
 * - 段落层：按版面把每页切成段落，点击段落即记为断点（段落级锚点）
 * - 批注层：高亮、段落笔记、手写笔迹，全部挂在任务上随任务同步
 * - 目录：读取 PDF 自带目录树，点击跳页
 * - 悬浮小窗：可缩成小窗继续读，同时回主界面写笔记
 */
export default function PdfReader({
  blob, fileName, materialId, docKey, startPage, startParagraph, annotations,
  onUpsertAnnotation, onDeleteAnnotation, onPageChange, onParagraphChange, onMeta, onMinimize, onClose,
  readOnly = false,
  allowInk = true,
}: Props) {
  const pageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const docRef = useRef<PDFDocumentProxy | null>(null)
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null)
  const textLayerTaskRef = useRef<{ cancel: () => void } | null>(null)
  const renderSeqRef = useRef(0)
  const flashTimerRef = useRef<number | null>(null)
  const initialPageRef = useRef<number>(startPage)
  const initialParagraphRef = useRef<number | undefined>(startParagraph)
  const initialHandledRef = useRef(false)
  const cbRef = useRef({ onPageChange, onParagraphChange, onMeta })
  cbRef.current = { onPageChange, onParagraphChange, onMeta }

  const [page, setPage] = useState(startPage)
  const [total, setTotal] = useState(0)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [errorMsg, setErrorMsg] = useState('')
  const [pageSize, setPageSize] = useState<{ w: number; h: number } | null>(null)
  const [layout, setLayout] = useState<PageLayout | null>(null)
  const [selectedParagraph, setSelectedParagraph] = useState<number | null>(null)
  const [outline, setOutline] = useState<OutlineItem[]>([])
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 1024)
  const [sidebarTab, setSidebarTab] = useState<'outline' | 'paras' | 'notes'>('paras')
  const [tool, setTool] = useState<'select' | 'ink'>('select')
  const [inkColor, setInkColor] = useState(INK_COLORS[0].value)
  const [selectionBar, setSelectionBar] = useState<SelectionInfo | null>(null)
  const [draftInk, setDraftInk] = useState<Point[]>([])
  const draftInkRef = useRef<Point[] | null>(null)
  const [flashId, setFlashId] = useState<string | null>(null)
  const [focusNoteId, setFocusNoteId] = useState<string | null>(null)
  // 删除批注二段确认：第一次点只是把按钮变成「确认删除」
  const [confirmDelId, setConfirmDelId] = useState<string | null>(null)
  const delTimerRef = useRef<number | null>(null)

  useEffect(() => () => {
    if (delTimerRef.current !== null) window.clearTimeout(delTimerRef.current)
  }, [])

  const requestDeleteAnnotation = (id: string) => {
    if (delTimerRef.current !== null) window.clearTimeout(delTimerRef.current)
    if (confirmDelId !== id) {
      setConfirmDelId(id)
      delTimerRef.current = window.setTimeout(() => setConfirmDelId(null), 4000)
      return
    }
    setConfirmDelId(null)
    onDeleteAnnotation(id)
  }

  const anns = useMemo(
    () => annotations.filter((a) => a.materialId === materialId && !a.deleted),
    [annotations, materialId],
  )
  const pageAnns = useMemo(() => anns.filter((a) => a.page === page), [anns, page])
  const sortedAnns = useMemo(
    () => [...anns].sort((a, b) => a.page - b.page || a.createdAt.localeCompare(b.createdAt)),
    [anns],
  )

  const renderPage = useCallback(async (doc: PDFDocumentProxy, n: number) => {
    const seq = ++renderSeqRef.current
    try {
      renderTaskRef.current?.cancel()
      textLayerTaskRef.current?.cancel()
      textLayerTaskRef.current = null
      const p = await doc.getPage(n)
      if (seq !== renderSeqRef.current) return
      const canvas = canvasRef.current
      if (!canvas) return
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const wrapWidth = bodyRef.current?.clientWidth ?? 860
      const base = p.getViewport({ scale: 1 })
      // 留出侧栏/边距后按宽度自适应，最大放大到 1.8 倍
      const avail = Math.max(320, wrapWidth - (sidebarOpen ? 300 : 56))
      const scale = Math.min(Math.max(avail / base.width, 0.5), 1.8)
      const cssVp = p.getViewport({ scale })
      const dpr = window.devicePixelRatio || 1
      const renderVp = p.getViewport({ scale: scale * dpr })
      canvas.width = Math.floor(renderVp.width)
      canvas.height = Math.floor(renderVp.height)
      canvas.style.width = `${cssVp.width}px`
      canvas.style.height = `${cssVp.height}px`
      setPageSize({ w: cssVp.width, h: cssVp.height })
      const task = p.render({ canvas, canvasContext: ctx, viewport: renderVp })
      renderTaskRef.current = task
      await task.promise
      if (seq !== renderSeqRef.current) return

      // 文本层：让 PDF 上的文字可被选中、划词（透明文字覆盖在画面上）
      const tlDiv = textLayerRef.current
      if (tlDiv) {
        tlDiv.innerHTML = ''
        try {
          const pdfjsLib = await getPdfjs()
          tlDiv.style.setProperty('--scale-factor', String(scale))
          tlDiv.style.setProperty('--user-unit', '1')
          const tl = new pdfjsLib.TextLayer({
            textContentSource: await p.getTextContent(),
            container: tlDiv,
            viewport: cssVp,
          })
          textLayerTaskRef.current = tl
          await tl.render()
        } catch (e) {
          if ((e as { name?: string })?.name !== 'AbortException') {
            console.warn('文本层渲染失败（不影响阅读与高亮）', e)
          }
        }
      }
      if (seq !== renderSeqRef.current) return

      // 段落版面：优先命中缓存；同时按相同算法在另一台设备也能复现
      const lay = await loadPageLayout(doc, docKey, n)
      if (seq !== renderSeqRef.current) return
      setLayout(lay)
      if (!initialHandledRef.current && n === initialPageRef.current) {
        initialHandledRef.current = true
        if (initialParagraphRef.current != null) setSelectedParagraph(initialParagraphRef.current)
      } else {
        setSelectedParagraph(null)
      }
      bodyRef.current?.scrollTo({ top: 0 })
    } catch (e) {
      if ((e as { name?: string })?.name === 'RenderingCancelledException') return
      if ((e as { name?: string })?.name === 'AbortException') return
      setStatus('error')
      setErrorMsg(e instanceof Error ? e.message : '渲染失败')
    }
  }, [docKey, sidebarOpen])

  // 打开文档
  useEffect(() => {
    let cancelled = false
    let loaded: PDFDocumentProxy | null = null
    ;(async () => {
      try {
        setStatus('loading')
        setErrorMsg('')
        const doc = await openPdf(blob)
        if (cancelled) { void doc.cleanup(); return }
        loaded = doc
        docRef.current = doc
        const n = Math.min(Math.max(1, startPage), doc.numPages)
        initialPageRef.current = n
        initialHandledRef.current = false
        setTotal(doc.numPages)
        setPage(n)
        setStatus('ready')
        await renderPage(doc, n)
        // 元数据（用于自动补全引用信息）
        void doc.getMetadata().then((meta) => {
          if (cancelled) return
          const info = (meta.info ?? {}) as Record<string, unknown>
          const title = typeof info.Title === 'string' ? info.Title.trim() : ''
          const author = typeof info.Author === 'string' ? info.Author.trim() : ''
          if (title || author) cbRef.current.onMeta?.({ title: title || undefined, author: author || undefined })
        }).catch(() => { /* 元数据缺失忽略 */ })
        // 目录树 + 后台段落索引
        void loadOutline(doc).then((items) => { if (!cancelled) setOutline(items) }).catch(() => {})
        void indexRemainingPages(doc, docKey)
      } catch (e) {
        if (cancelled) return
        setStatus('error')
        setErrorMsg(e instanceof Error ? e.message : '无法打开该 PDF')
      }
    })()
    return () => {
      cancelled = true
      renderSeqRef.current++
      renderTaskRef.current?.cancel()
      textLayerTaskRef.current?.cancel()
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current)
      void loaded?.cleanup()
      docRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blob])

  const goTo = useCallback(async (n: number) => {
    const doc = docRef.current
    if (!doc) return
    const clamped = Math.min(Math.max(1, n), doc.numPages)
    setSelectionBar(null)
    draftInkRef.current = null
    setDraftInk([])
    setPage(clamped)
    await renderPage(doc, clamped)
    cbRef.current.onPageChange(clamped, doc.numPages)
  }, [renderPage])

  // 键盘：翻页、Esc 关闭；在输入框里打字时不触发
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      if (e.key === 'Escape') { onClose(); return }
      if (e.key === 'ArrowRight' || e.key === 'PageDown') void goTo(page + 1)
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') void goTo(page - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [goTo, page, onClose])

  /* ---------- 划词与批注 ---------- */

  const handleMouseUp = () => {
    if (readOnly || tool !== 'select') return
    const sel = window.getSelection()
    const tl = textLayerRef.current
    const pageEl = pageRef.current
    if (!sel || sel.isCollapsed || !tl || !pageEl) { setSelectionBar(null); return }
    if (!sel.anchorNode || !sel.focusNode || !tl.contains(sel.anchorNode) || !tl.contains(sel.focusNode)) {
      setSelectionBar(null)
      return
    }
    const rawText = sel.toString().replace(/\s+/g, ' ').trim()
    if (!rawText) { setSelectionBar(null); return }
    // PDF 里被两端对齐拉开的汉字间空格清掉，得到干净的原话摘录
    const text = rawText
      .replace(/([\u3400-\u9fff\u3000-\u303f]) (?=[\u3400-\u9fff\u3000-\u303f])/g, '$1')
      .replace(/([\u3400-\u9fff\u3000-\u303f]) (?=[\u3400-\u9fff\u3000-\u303f])/g, '$1')
    const pr = pageEl.getBoundingClientRect()
    if (!pr.width || !pr.height) return
    const range = sel.getRangeAt(0)
    const rawRects = [...range.getClientRects()]
    const rects: Rect[] = []
    for (const r of rawRects) {
      if (r.width < 1 || r.height < 1) continue
      const x1 = Math.max(r.left, pr.left), y1 = Math.max(r.top, pr.top)
      const x2 = Math.min(r.right, pr.right), y2 = Math.min(r.bottom, pr.bottom)
      if (x2 - x1 < 1 || y2 - y1 < 1) continue
      rects.push({
        x: clamp01((x1 - pr.left) / pr.width), y: clamp01((y1 - pr.top) / pr.height),
        w: clamp01((x2 - x1) / pr.width), h: clamp01((y2 - y1) / pr.height),
      })
    }
    if (!rects.length) { setSelectionBar(null); return }
    const first = rawRects.find((r) => r.width > 1 && r.height > 1) ?? rawRects[0]
    const center = (first ? first.left + first.width / 2 : pr.left) - pr.left
    const rawTop = (first ? first.top : pr.top) - pr.top
    const left = Math.min(Math.max(center, 110), Math.max(110, pr.width - 110))
    const placeBelow = rawTop < 56
    const top = placeBelow ? rawTop + Math.max(18, first?.height ?? 18) + 8 : rawTop - 44
    setSelectionBar({
      text: text.slice(0, 600),
      rects,
      paragraph: findParagraphAt(rects, layout?.paragraphs ?? []),
      left, top,
    })
  }

  const clearSelection = () => {
    setSelectionBar(null)
    window.getSelection()?.removeAllRanges()
  }

  const addHighlight = (color: string) => {
    const sb = selectionBar
    if (readOnly || !sb) return
    const now = new Date().toISOString()
    onUpsertAnnotation({
      id: uuid(), materialId, page, paragraph: sb.paragraph,
      kind: 'highlight', color, quote: sb.text.slice(0, 500), rects: sb.rects,
      createdAt: now, updatedAt: now,
    })
    clearSelection()
  }

  const addNoteFromSelection = () => {
    const sb = selectionBar
    if (readOnly || !sb) return
    const now = new Date().toISOString()
    const id = uuid()
    onUpsertAnnotation({
      id, materialId, page, paragraph: sb.paragraph,
      kind: 'note', color: HL_COLORS[0].value, quote: sb.text.slice(0, 500), rects: sb.rects, note: '',
      createdAt: now, updatedAt: now,
    })
    clearSelection()
    setSidebarOpen(true)
    setSidebarTab('notes')
    setFocusNoteId(id)
  }

  const addHighlightForParagraph = (p: PageParagraph) => {
    if (readOnly) return
    const now = new Date().toISOString()
    onUpsertAnnotation({
      id: uuid(), materialId, page, paragraph: p.index,
      kind: 'highlight', color: HL_COLORS[0].value, quote: flowText(p.text).slice(0, 500),
      createdAt: now, updatedAt: now,
    })
    setSelectedParagraph(p.index)
  }

  const addNoteForParagraph = (p: PageParagraph) => {
    if (readOnly) return
    const now = new Date().toISOString()
    const id = uuid()
    onUpsertAnnotation({
      id, materialId, page, paragraph: p.index,
      kind: 'note', color: HL_COLORS[0].value, quote: flowText(p.text).slice(0, 500), note: '',
      createdAt: now, updatedAt: now,
    })
    setSelectedParagraph(p.index)
    setSidebarOpen(true)
    setSidebarTab('notes')
    setFocusNoteId(id)
  }

  const commitNote = (a: Annotation, note: string) => {
    if (readOnly) return
    onUpsertAnnotation({ ...a, note, updatedAt: new Date().toISOString() })
  }

  const undoLast = () => {
    if (readOnly) return
    const latest = [...anns].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
    if (latest) onDeleteAnnotation(latest.id)
  }

  const jumpToAnnotation = (a: Annotation) => {
    const target = Math.min(Math.max(1, a.page), total || a.page)
    setFlashId(a.id)
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current)
    flashTimerRef.current = window.setTimeout(() => setFlashId(null), 2200)
    if (target !== page) {
      void goTo(target).then(() => { if (a.paragraph != null) setSelectedParagraph(a.paragraph) })
    } else if (a.paragraph != null) {
      setSelectedParagraph(a.paragraph)
    }
  }

  /* ---------- 段落选择 ---------- */

  const selectParagraph = (idx: number) => {
    setSelectedParagraph(idx)
    cbRef.current.onParagraphChange?.(page, idx)
  }

  const handlePageClick = (e: React.MouseEvent) => {
    if (tool !== 'select') return
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed && sel.toString().trim()) return
    if (selectionBar) return
    if (!layout || !pageRef.current) return
    const pr = pageRef.current.getBoundingClientRect()
    const nx = (e.clientX - pr.left) / pr.width
    const ny = (e.clientY - pr.top) / pr.height
    const hit = layout.paragraphs.find((p) => rectContains(p.rect, nx, ny))
    if (hit) { selectParagraph(hit.index); return }
    let nearest: PageParagraph | null = null
    let best = 0.07
    for (const p of layout.paragraphs) {
      const d = ny < p.rect.y ? p.rect.y - ny : ny > p.rect.y + p.rect.h ? ny - (p.rect.y + p.rect.h) : 0
      if (d < best) { best = d; nearest = p }
    }
    if (nearest) selectParagraph(nearest.index)
  }

  /* ---------- 手写画笔 ---------- */

  const normPoint = (e: React.PointerEvent): Point | null => {
    const el = pageRef.current
    if (!el) return null
    const pr = el.getBoundingClientRect()
    if (!pr.width || !pr.height) return null
    return { x: clamp01((e.clientX - pr.left) / pr.width), y: clamp01((e.clientY - pr.top) / pr.height) }
  }

  const onPagePointerDown = (e: React.PointerEvent) => {
    if (readOnly || !allowInk || tool !== 'ink' || e.button !== 0) return
    const pt = normPoint(e)
    if (!pt) return
    e.preventDefault()
    pageRef.current?.setPointerCapture(e.pointerId)
    draftInkRef.current = [pt]
    setDraftInk([pt])
    setSelectionBar(null)
  }

  const onPagePointerMove = (e: React.PointerEvent) => {
    if (readOnly || !allowInk || tool !== 'ink' || !draftInkRef.current) return
    const pt = normPoint(e)
    if (!pt) return
    const last = draftInkRef.current[draftInkRef.current.length - 1]
    if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.0025) return
    draftInkRef.current = [...draftInkRef.current, pt]
    setDraftInk(draftInkRef.current)
  }

  const onPagePointerUp = () => {
    if (readOnly || !allowInk || tool !== 'ink') return
    const pts = draftInkRef.current
    draftInkRef.current = null
    setDraftInk([])
    if (!pts || pts.length < 2) return
    const pr = pageRef.current?.getBoundingClientRect()
    let paragraph: number | undefined
    if (pr && layout) {
      const nx = pts[0].x, ny = pts[0].y
      paragraph = layout.paragraphs.find((p) => rectContains(p.rect, nx, ny))?.index
    }
    const now = new Date().toISOString()
    onUpsertAnnotation({
      id: uuid(), materialId, page, paragraph,
      kind: 'ink', color: inkColor, points: pts, createdAt: now, updatedAt: now,
    })
  }

  const vbH = pageSize && pageSize.w > 0 ? Math.round((1000 * pageSize.h) / pageSize.w) : 1414

  return (
    <div className="reader-overlay" role="dialog" aria-label={readOnly ? 'PDF 阅读器（只读）' : 'PDF 阅读器'}>
      <div className="reader-panel">
        <header className="reader-head">
          <span className="reader-title" title={fileName}>{fileName}</span>
          {readOnly && <span className="reader-mode">只读</span>}
          <span className="reader-page">
            {status === 'ready' ? `第 ${page} / ${total} 页` : status === 'loading' ? '加载中…' : '打开失败'}
            {selectedParagraph != null && status === 'ready' && (
              <b className="para-indicator"> · 第 {selectedParagraph + 1} 段</b>
            )}
          </span>
          <div className="reader-actions">
            {!sidebarOpen && (
              <button className="btn small" onClick={() => setSidebarOpen(true)} title="展开侧栏">侧栏</button>
            )}
            {onMinimize && (
              <button className="btn small" onClick={() => onMinimize(page, selectedParagraph ?? undefined)}>悬浮小窗</button>
            )}
            <button className="btn small danger" onClick={onClose}>关闭</button>
          </div>
        </header>

        <div className="reader-main">
          {sidebarOpen && (
            <aside className="reader-side">
              <div className="reader-tools" role="toolbar" aria-label="阅读工具">
                {!readOnly && (
                  <>
                    <div className="tool-group" role="group" aria-label="工具">
                      <button
                        className={tool === 'select' ? 'tool-btn active' : 'tool-btn'}
                        onClick={() => { setTool('select'); draftInkRef.current = null; setDraftInk([]) }}
                        title="选中文字后可高亮或批注"
                      >文本</button>
                      {allowInk && (
                        <button
                          className={tool === 'ink' ? 'tool-btn active' : 'tool-btn'}
                          onClick={() => { setTool('ink'); setSelectionBar(null); window.getSelection()?.removeAllRanges() }}
                          title="在页面上手写"
                        >画笔</button>
                      )}
                    </div>
                    {tool === 'ink' && (
                      <div className="color-row" role="group" aria-label="画笔颜色">
                        {INK_COLORS.map((c) => (
                          <button
                            key={c.key}
                            className={inkColor === c.value ? 'color-dot active' : 'color-dot'}
                            style={{ background: c.value }} title={`${c.label}色画笔`}
                            onClick={() => setInkColor(c.value)} aria-label={`${c.label}色画笔`}
                          />
                        ))}
                      </div>
                    )}
                    <button className="btn small ghost" onClick={undoLast} disabled={anns.length === 0} title="删除最近添加的一条批注">撤回上一条</button>
                  </>
                )}
                <button className="btn small ghost" onClick={() => setSidebarOpen(false)} title="收起侧栏">侧栏</button>
                <button className="btn small ghost" onClick={() => void goTo(page - 1)} disabled={page <= 1} title="上一页（←）">上一页</button>
                <button className="btn small ghost" onClick={() => void goTo(page + 1)} disabled={total > 0 && page >= total} title="下一页（→）">下一页</button>
                <input
                  className="page-jump" type="number" min={1} max={total || undefined}
                  value={page}
                  onChange={(e) => void goTo(Number(e.target.value) || 1)}
                  aria-label="跳转到页码"
                  title="跳转到页码"
                />
              </div>
              <div className="side-tabs" role="tablist">
                <button className={sidebarTab === 'paras' ? 'side-tab active' : 'side-tab'} onClick={() => setSidebarTab('paras')}>
                  本页段落
                </button>
                <button className={sidebarTab === 'outline' ? 'side-tab active' : 'side-tab'} onClick={() => setSidebarTab('outline')}>
                  目录{outline.length ? ` ${outline.length}` : ''}
                </button>
                <button className={sidebarTab === 'notes' ? 'side-tab active' : 'side-tab'} onClick={() => setSidebarTab('notes')}>
                  批注 {sortedAnns.length}
                </button>
              </div>

              {sidebarTab === 'paras' && (
                <div className="side-pane">
                  {!layout || layout.page !== page ? (
                    <p className="side-empty">正在提取段落…</p>
                  ) : layout.paragraphs.length === 0 ? (
                    <p className="side-empty">{allowInk ? '这页是扫描件，可以用画笔画' : '这页没有可提取的文字'}</p>
                  ) : (
                    <ul className="para-list">
                      {layout.paragraphs.map((p) => (
                        <li key={p.index} className={selectedParagraph === p.index ? 'para-item active' : 'para-item'}>
                          <button
                            className="para-main"
                            onClick={() => selectParagraph(p.index)}
                            aria-label={`第 ${p.index + 1} 段：${flowText(p.text).slice(0, 20)}`}
                          >
                            <span className="para-no">§{p.index + 1}</span>
                            <span className="para-text">{flowText(p.text).slice(0, 110)}</span>
                          </button>
                          {!readOnly && (
                            <>
                              <button className="para-note-btn para-hl-btn" onClick={() => addHighlightForParagraph(p)} title="把这一段标为重点">高亮</button>
                              <button className="para-note-btn" onClick={() => addNoteForParagraph(p)} title="为这一段写批注">批注</button>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {sidebarTab === 'outline' && (
                <div className="side-pane">
                  {outline.length === 0 ? (
                    <p className="side-empty">这份 PDF 没有目录</p>
                  ) : (
                    <ul className="outline-list">
                      {outline.map((o, i) => (
                        <li key={i}>
                          <button className={o.page === page ? 'outline-btn active' : 'outline-btn'} onClick={() => void goTo(o.page)}>
                            <span className="outline-title">{o.title}</span>
                            <span className="outline-page">P{o.page}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {sidebarTab === 'notes' && (
                <div className="side-pane">
                  {sortedAnns.length === 0 ? (
                    <p className="side-empty">还没有批注</p>
                  ) : (
                    <ul className="ann-list">
                      {sortedAnns.map((a) => (
                        <li key={a.id} className={flashId === a.id ? 'ann-item flash' : 'ann-item'}>
                          <div className="ann-head">
                            <span className="ann-dot" style={{ background: a.color }} />
                            <span className="ann-meta">
                              第 {a.page} 页{a.paragraph != null ? ` · 第 ${a.paragraph + 1} 段` : ''} · {a.kind === 'ink' ? '手写' : a.kind === 'highlight' ? '高亮' : '批注'} · {colorLabel(a.color)}
                            </span>
                            <button className="link-btn" onClick={() => jumpToAnnotation(a)}>跳转</button>
                            {!readOnly && (
                              confirmDelId === a.id ? (
                                <button className="link-btn danger armed" onClick={() => requestDeleteAnnotation(a.id)}>确认删除</button>
                              ) : (
                                <button className="link-btn danger" onClick={() => requestDeleteAnnotation(a.id)}>删除</button>
                              )
                            )}
                          </div>
                          {a.quote && <blockquote className="ann-quote">“{a.quote.slice(0, 90)}{a.quote.length > 90 ? '…' : ''}”</blockquote>}
                          {a.kind !== 'ink' && (
                            readOnly ? (
                              a.note ? <div className="ann-note-readonly">{a.note}</div> : null
                            ) : (
                              <NoteEditor
                                ann={a}
                                autoFocus={focusNoteId === a.id}
                                onCommit={(text) => commitNote(a, text)}
                              />
                            )
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </aside>
          )}

          <div className="reader-body" ref={bodyRef}>
            {status === 'error' ? (
              <div className="reader-error" title={errorMsg}>这份 PDF 打不开</div>
            ) : (
              <div className="reader-canvas-wrap">
                <div
                  ref={pageRef}
                  className={`pdf-page tool-${tool}`}
                  style={pageSize ? { width: pageSize.w, height: pageSize.h } : undefined}
                  onMouseUp={handleMouseUp}
                  onClick={handlePageClick}
                  onPointerDown={onPagePointerDown}
                  onPointerMove={onPagePointerMove}
                  onPointerUp={onPagePointerUp}
                  onPointerCancel={onPagePointerUp}
                >
                  <canvas ref={canvasRef} />

                  {/* 段落选中框 */}
                  {layout && layout.page === page && selectedParagraph != null && (() => {
                    const p = layout.paragraphs.find((x) => x.index === selectedParagraph)
                    return p ? <div className="para-focus" style={rectStyle(p.rect)} /> : null
                  })()}

                  {/* 高亮与笔记底色 */}
                  {pageAnns.map((a) => {
                    if (a.kind === 'ink') return null
                    let rects = a.rects ?? []
                    if (!rects.length && a.paragraph != null && layout?.page === page) {
                      const p = layout.paragraphs.find((x) => x.index === a.paragraph)
                      if (p) rects = [p.rect]
                    }
                    return rects.map((r, i) => (
                      <div
                        key={`${a.id}-${i}`}
                        className={`ann-hl ${a.kind === 'note' ? 'note-hl' : ''} ${flashId === a.id ? 'flash' : ''}`}
                        style={{
                          ...rectStyle(r),
                          backgroundColor: withAlpha(a.color, a.kind === 'note' ? 0.2 : 0.42),
                          borderBottomColor: a.color,
                        }}
                      />
                    ))
                  })}

                  {/* 透明文本层：负责划词选择 */}
                  <div ref={textLayerRef} className="textLayer" />

                  {/* 手写图层 */}
                  <svg className="ink-layer" viewBox={`0 0 1000 ${vbH}`} preserveAspectRatio="none" aria-hidden="true">
                    {pageAnns.filter((a) => a.kind === 'ink' && a.points?.length).map((a) => (
                      <polyline
                        key={a.id}
                        className={flashId === a.id ? 'ink-flash' : ''}
                        points={(a.points ?? []).map((pt) => `${pt.x * 1000},${pt.y * vbH}`).join(' ')}
                        fill="none" stroke={a.color} strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                    {draftInk.length > 0 && (
                      <polyline
                        points={draftInk.map((pt) => `${pt.x * 1000},${pt.y * vbH}`).join(' ')}
                        fill="none" stroke={inkColor} strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                  </svg>

                  {/* 划词工具条 */}
                  {!readOnly && selectionBar && tool === 'select' && (
                    <div
                      className="sel-bar"
                      style={{ left: selectionBar.left, top: selectionBar.top }}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseUp={(e) => e.stopPropagation()}
                    >
                      {HL_COLORS.map((c) => (
                        <button
                          key={c.key}
                          className="sel-color"
                          style={{ background: c.value }}
                          title={`${c.label}高亮`}
                          aria-label={`${c.label}高亮`}
                          onClick={() => addHighlight(c.value)}
                        />
                      ))}
                      <button className="sel-note-btn" onClick={addNoteFromSelection}>批注</button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function NoteEditor({ ann, autoFocus, onCommit }: { ann: Annotation; autoFocus?: boolean; onCommit: (text: string) => void }) {
  const [text, setText] = useState(ann.note ?? '')
  const ref = useRef<HTMLTextAreaElement>(null)
  const idRef = useRef(ann.id)

  useEffect(() => {
    if (idRef.current !== ann.id) {
      idRef.current = ann.id
      setText(ann.note ?? '')
    }
  }, [ann.id, ann.note])

  // 未聚焦时跟随外部（例如另一台设备同步来的批注内容）
  useEffect(() => {
    if (document.activeElement !== ref.current) setText(ann.note ?? '')
  }, [ann.note])

  useEffect(() => {
    if (autoFocus) {
      ref.current?.focus()
      ref.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [autoFocus])

  return (
    <textarea
      ref={ref}
      className="ann-note-input"
      value={text}
      rows={2}
      placeholder="写批注"
      aria-label="批注内容"
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        // 直接读 DOM 值：极快输入后立刻失焦时 state 可能还没刷新
        const v = ref.current?.value ?? text
        if (v !== (ann.note ?? '')) onCommit(v)
      }}
    />
  )
}
