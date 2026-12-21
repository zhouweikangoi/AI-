import { useEffect, useMemo, useRef } from 'react'
import type { Task } from './types'
import { buildContinuationCard } from './ai'
import { copyText } from './platform'

interface Props {
  task: Task
  onClose: () => void
  notify: (kind: 'ok' | 'err', text: string) => void
  onJumpAnchor?: () => void
}

/** 接续卡：把任务现场压成一张可复制的卡片，换设备时一眼恢复「做到哪、下一步做什么」 */
export default function ContinuationCard({ task, onClose, notify, onJumpAnchor }: Props) {
  const text = useMemo(() => buildContinuationCard(task), [task])
  const copyRef = useRef<HTMLButtonElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  // Esc 关闭、初始焦点落在主按钮「复制」，关闭后焦点回到触发按钮
  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null
    copyRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      closeRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (prev?.isConnected) requestAnimationFrame(() => prev.focus())
    }
  }, [])

  const copy = async () => {
    const r = await copyText(text)
    notify(r === 'ok' ? 'ok' : 'err',
      r === 'ok' ? '已复制' : '浏览器不让写剪贴板，请在上面手动选中复制')
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="接续卡">
      <div className="modal-panel card-modal">
        <header className="modal-head">
          <span className="modal-title">接续卡</span>
          <button className="btn small" onClick={onClose}>关闭</button>
        </header>
        <div className="modal-body">
          <pre className="card-pre">{text}</pre>
        </div>
        <footer className="modal-foot">
          {onJumpAnchor && task.progress.anchor && (
            <button className="btn" onClick={() => { onJumpAnchor(); onClose() }}>打开上次做到</button>
          )}
          <span className="grow" />
          <button className="btn" onClick={onClose}>关闭</button>
          <button ref={copyRef} className="btn primary" onClick={() => void copy()}>复制</button>
        </footer>
      </div>
    </div>
  )
}
