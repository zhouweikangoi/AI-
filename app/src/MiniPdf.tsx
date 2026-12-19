import { useCallback, useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import FloatingWindow from './FloatingWindow'
import { openPdf } from './pdfjs'

interface Props {
  blob: Blob
  fileName: string
  page: number
  onPageChange: (page: number, total: number) => void
  onExpand: (page: number) => void
  onClose: () => void
}

/**
 * 悬浮小窗阅读：把 PDF 缩成一张可拖动的小窗，浮在主界面之上。
 * 一边回任务页写笔记、改下一步，一边还能翻页继续读——不用退出阅读器。
 */
export default function MiniPdf({ blob, fileName, page, onPageChange, onExpand, onClose }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const docRef = useRef<PDFDocumentProxy | null>(null)
  const seqRef = useRef(0)
  const [total, setTotal] = useState(0)
  const [cur, setCur] = useState(page)
  const [err, setErr] = useState('')

  const draw = useCallback(async (doc: PDFDocumentProxy, n: number) => {
    const seq = ++seqRef.current
    const canvas = canvasRef.current
    if (!canvas) return
    try {
      const p = await doc.getPage(n)
      if (seq !== seqRef.current) return
      const base = p.getViewport({ scale: 1 })
      const targetW = 288
      const scale = targetW / base.width
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const cssVp = p.getViewport({ scale })
      const vp = p.getViewport({ scale: scale * dpr })
      canvas.width = Math.floor(vp.width)
      canvas.height = Math.floor(vp.height)
      canvas.style.width = `${cssVp.width}px`
      canvas.style.height = `${cssVp.height}px`
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      await p.render({ canvas, canvasContext: ctx, viewport: vp }).promise
    } catch (e) {
      if ((e as { name?: string })?.name === 'RenderingCancelledException') return
      setErr('小窗渲染失败')
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    let loaded: PDFDocumentProxy | null = null
    ;(async () => {
      try {
        const doc = await openPdf(blob)
        if (cancelled) { void doc.cleanup(); return }
        loaded = doc
        docRef.current = doc
        setTotal(doc.numPages)
        const n = Math.min(Math.max(1, page), doc.numPages)
        setCur(n)
        await draw(doc, n)
      } catch {
        if (!cancelled) setErr('无法打开 PDF')
      }
    })()
    return () => {
      cancelled = true
      seqRef.current++
      void loaded?.cleanup()
      docRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blob])

  const goTo = async (n: number) => {
    const doc = docRef.current
    if (!doc) return
    const clamped = Math.min(Math.max(1, n), doc.numPages)
    setCur(clamped)
    await draw(doc, clamped)
    onPageChange(clamped, doc.numPages)
  }

  return (
    <FloatingWindow
      title={`继续阅读 · ${fileName}`}
      subtitle={total ? `第 ${cur} / ${total} 页` : '加载中…'}
      width={336}
      className="mini-reader"
      actions={(
        <button className="mini-win-btn text" onClick={() => onExpand(cur)}>展开</button>
      )}
      onClose={onClose}
    >
      <div className="mini-reader-body">
        {err ? <div className="mini-error">{err}</div> : <canvas ref={canvasRef} />}
      </div>
      <div className="mini-reader-foot">
        <button className="btn small" onClick={() => void goTo(cur - 1)} disabled={cur <= 1}>上一页</button>
        <span className="mini-reader-page">{cur} / {total || '?'}</span>
        <button className="btn small" onClick={() => void goTo(cur + 1)} disabled={total > 0 && cur >= total}>下一页</button>
      </div>
    </FloatingWindow>
  )
}
