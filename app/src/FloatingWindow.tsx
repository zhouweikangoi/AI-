import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

interface Props {
  title: string
  subtitle?: string
  width?: number
  onClose?: () => void
  actions?: ReactNode
  children: ReactNode
  className?: string
}

/**
 * 悬浮小窗：可拖动、始终浮在页面之上的小窗口。
 * 看论文/听录音时可以缩成小窗，一边回主界面写笔记、改任务，一边继续跟进，
 * 对应竞品里「悬浮小窗」的核心体验（不用在应用之间来回切）。
 */
export default function FloatingWindow({ title, subtitle, width = 320, onClose, actions, children, className = '' }: Props) {
  const [pos, setPos] = useState<{ x: number; y: number }>(() => ({
    x: Math.max(12, window.innerWidth - width - 24),
    y: Math.max(72, window.innerHeight - 360),
  }))
  const dragRef = useRef<{ dx: number; dy: number } | null>(null)
  const winRef = useRef<HTMLDivElement>(null)

  const clamp = useCallback((x: number, y: number) => {
    const el = winRef.current
    const maxX = Math.max(8, window.innerWidth - (el?.offsetWidth ?? width) - 8)
    // maxY 必须扣掉窗口自身高度：小窗内容（PDF 页面等）可能远高于 360
    const maxY = Math.max(8, window.innerHeight - (el?.offsetHeight ?? 360) - 8)
    return { x: Math.min(Math.max(8, x), maxX), y: Math.min(Math.max(8, y), maxY) }
  }, [width])

  useEffect(() => {
    const onResize = () => setPos((p) => clamp(p.x, p.y))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [clamp])

  // 内容加载 / 切换 PDF 页后窗口高度会变：观察自身尺寸并把当前位置重新夹回视口内
  useEffect(() => {
    const el = winRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setPos((p) => clamp(p.x, p.y)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [clamp])

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y }
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current
    if (!d) return
    setPos(clamp(e.clientX - d.dx, e.clientY - d.dy))
  }
  const onPointerUp = () => { dragRef.current = null }

  return (
    <div
      ref={winRef}
      className={`mini-window ${className}`}
      style={{ left: pos.x, top: pos.y, width: `min(${width}px, calc(100vw - 16px))` }}
      role="dialog"
      aria-label={`悬浮小窗：${title}`}
    >
      <div
        className="mini-window-head"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div className="mini-window-titles">
          <span className="mini-window-title">{title}</span>
          {subtitle && <span className="mini-window-sub">{subtitle}</span>}
        </div>
        <div className="mini-window-actions">
          {actions}
          {onClose && <button className="mini-win-btn" onClick={onClose} aria-label="关闭悬浮小窗">×</button>}
        </div>
      </div>
      <div className="mini-window-body">{children}</div>
    </div>
  )
}
