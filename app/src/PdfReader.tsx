import { useCallback, useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

// PDF 引擎体积较大，改用动态导入：只有真正打开 PDF 时才加载，首屏不受影响
const pdfjsPromise = import('pdfjs-dist').then((mod) => {
  mod.GlobalWorkerOptions.workerSrc = workerUrl
  return mod
})

interface Props {
  blob: Blob
  fileName: string
  /** 打开时的起始页（来自材料定位锚点） */
  startPage: number
  /** 翻页后上报当前页，用于自动记录断点 */
  onPageChange: (page: number, total: number) => void
  onClose: () => void
}

export default function PdfReader({ blob, fileName, startPage, onPageChange, onClose }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const docRef = useRef<PDFDocumentProxy | null>(null)
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null)
  const [page, setPage] = useState(startPage)
  const [total, setTotal] = useState(0)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [errorMsg, setErrorMsg] = useState('')

  const renderPage = useCallback(async (doc: PDFDocumentProxy, n: number) => {
    const canvas = canvasRef.current
    if (!canvas) return
    try {
      renderTaskRef.current?.cancel()
      const p = await doc.getPage(n)
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      // 按设备像素比渲染，避免高分屏发虚
      const dpr = window.devicePixelRatio || 1
      const base = p.getViewport({ scale: 1 })
      const scale = Math.min((canvas.parentElement?.clientWidth ?? 800) / base.width, 2)
      const viewport = p.getViewport({ scale: scale * dpr })
      canvas.width = viewport.width
      canvas.height = viewport.height
      canvas.style.width = `${viewport.width / dpr}px`
      canvas.style.height = `${viewport.height / dpr}px`
      const task = p.render({ canvas, canvasContext: ctx, viewport })
      renderTaskRef.current = task
      await task.promise
    } catch (e) {
      if ((e as { name?: string })?.name === 'RenderingCancelledException') return
      setStatus('error')
      setErrorMsg(e instanceof Error ? e.message : '渲染失败')
    }
  }, [])

  // 打开文档并跳到起始页
  useEffect(() => {
    let cancelled = false
    let loadedDoc: PDFDocumentProxy | null = null
    ;(async () => {
      try {
        const data = await blob.arrayBuffer()
        const pdfjsLib = await pdfjsPromise
        const doc = await pdfjsLib.getDocument({ data }).promise
        if (cancelled) { void doc.cleanup(); return }
        loadedDoc = doc
        docRef.current = doc
        const n = Math.min(Math.max(1, startPage), doc.numPages)
        setTotal(doc.numPages)
        setPage(n)
        setStatus('ready')
        await renderPage(doc, n)
      } catch (e) {
        if (cancelled) return
        setStatus('error')
        setErrorMsg(e instanceof Error ? e.message : '无法打开该 PDF')
      }
    })()
    return () => {
      cancelled = true
      renderTaskRef.current?.cancel()
      void loadedDoc?.cleanup()
      docRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blob])

  const goTo = useCallback(async (n: number) => {
    const doc = docRef.current
    if (!doc) return
    const clamped = Math.min(Math.max(1, n), doc.numPages)
    setPage(clamped)
    await renderPage(doc, clamped)
    onPageChange(clamped, doc.numPages)
  }, [renderPage, onPageChange])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight' || e.key === 'PageDown') void goTo(page + 1)
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') void goTo(page - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [goTo, page, onClose])

  return (
    <div className="reader-overlay" role="dialog" aria-label="PDF 阅读器">
      <div className="reader-panel">
        <header className="reader-head">
          <span className="reader-title">{fileName}</span>
          <span className="reader-page">
            {status === 'ready' ? `第 ${page} / ${total} 页` : status === 'loading' ? '加载中…' : '打开失败'}
          </span>
          <div className="reader-actions">
            <button className="btn small" onClick={() => void goTo(page - 1)} disabled={page <= 1}>上一页</button>
            <button className="btn small" onClick={() => void goTo(page + 1)} disabled={total > 0 && page >= total}>下一页</button>
            <input
              className="page-jump" type="number" min={1} max={total || undefined}
              value={page}
              onChange={(e) => void goTo(Number(e.target.value) || 1)}
              aria-label="跳转到页码"
            />
            <button className="btn small danger" onClick={onClose}>关闭</button>
          </div>
        </header>

        <div className="reader-body">
          {status === 'error' ? (
            <div className="reader-error">{errorMsg}</div>
          ) : (
            <div className="reader-canvas-wrap">
              <canvas ref={canvasRef} />
            </div>
          )}
        </div>

        <footer className="reader-foot">
          翻页会自动记录断点，换设备后可直接回到这一页。← → 翻页，Esc 关闭。
        </footer>
      </div>
    </div>
  )
}
