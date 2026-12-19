import { useMemo } from 'react'
import type { Task } from './types'
import { buildContinuationCard } from './ai'

interface Props {
  task: Task
  onClose: () => void
  notify: (kind: 'ok' | 'err', text: string) => void
  onJumpAnchor?: () => void
}

/** 接续卡：把任务现场压成一张可复制的卡片，换设备时一眼恢复「做到哪、下一步做什么」 */
export default function ContinuationCard({ task, onClose, notify, onJumpAnchor }: Props) {
  const text = useMemo(() => buildContinuationCard(task), [task])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      notify('ok', '接续卡已复制，可粘贴到聊天窗口或备忘录带给另一台设备')
    } catch {
      notify('err', '复制失败，请手动选择文本复制')
    }
  }
  return (
    <div className="modal-overlay" role="dialog" aria-label="接续卡">
      <div className="modal-panel card-modal">
        <header className="modal-head">
          <span className="modal-title">学习接续卡</span>
          <button className="btn small danger" onClick={onClose}>关闭</button>
        </header>
        <div className="modal-body">
          <p className="hint-line">这张卡就是当前任务的「现场快照」：断点、材料、批注、下一步都在里面。开启接续的设备会自动同步；没有同步时也可以复制这段文字带到另一台设备。</p>
          <pre className="card-pre">{text}</pre>
        </div>
        <footer className="modal-foot">
          {onJumpAnchor && task.progress.anchor && (
            <button className="btn" onClick={() => { onJumpAnchor(); onClose() }}>直接打开断点处</button>
          )}
          <span className="grow" />
          <button className="btn" onClick={onClose}>关闭</button>
          <button className="btn primary" onClick={() => void copy()}>复制接续卡</button>
        </footer>
      </div>
    </div>
  )
}
