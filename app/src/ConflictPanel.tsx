import { useState } from 'react'
import type { PendingConflict } from './conflicts'
import { describeValue, isTextField } from './conflicts'

interface Props {
  conflicts: PendingConflict[]
  onResolve: (conflict: PendingConflict, choice: 'local' | 'remote' | 'custom', custom?: unknown) => void
  onDismiss: (conflict: PendingConflict) => void
}

/**
 * 冲突确认面板：把"两台设备改了同一处"的两个版本并排摆出来，
 * 让用户明确选一个，而不是系统替用户决定。
 */
export default function ConflictPanel({ conflicts, onResolve, onDismiss }: Props) {
  if (conflicts.length === 0) return null

  return (
    <section className="conflict-panel">
      <div className="conflict-panel-head">
        <span className="conflict-panel-title">两台设备改了同一处</span>
        <span className="conflict-panel-sub">
          下面这些内容在你不在的时候被改过。系统不会替你决定，请选一个保留。
        </span>
      </div>

      <ul className="conflict-list">
        {conflicts.map((c) => (
          <ConflictRow key={c.id} conflict={c} onResolve={onResolve} onDismiss={onDismiss} />
        ))}
      </ul>
    </section>
  )
}

function ConflictRow({
  conflict, onResolve, onDismiss,
}: {
  conflict: PendingConflict
  onResolve: (c: PendingConflict, choice: 'local' | 'remote' | 'custom', custom?: unknown) => void
  onDismiss: (c: PendingConflict) => void
}) {
  const [editing, setEditing] = useState(false)
  const [custom, setCustom] = useState(describeValue(conflict.localValue))

  const canCustom = isTextField(conflict.field)

  return (
    <li className="conflict-item">
      <div className="conflict-item-head">
        <span className="conflict-task">{conflict.taskTitle}</span>
        <span className="conflict-field">{conflict.fieldLabel}</span>
      </div>

      <div className="conflict-versions">
        <div className="version local">
          <div className="version-label">这台设备上的</div>
          <div className="version-body">{describeValue(conflict.localValue)}</div>
          <button className="btn small primary" onClick={() => onResolve(conflict, 'local')}>
            保留这个
          </button>
        </div>

        <div className="version remote">
          <div className="version-label">另一台设备上的</div>
          <div className="version-body">{describeValue(conflict.remoteValue)}</div>
          <button className="btn small" onClick={() => onResolve(conflict, 'remote')}>
            用这个
          </button>
        </div>
      </div>

      {canCustom && (
        <div className="conflict-custom">
          {editing ? (
            <>
              <textarea
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                rows={2}
                aria-label="手动编辑合并内容"
              />
              <button
                className="btn small primary"
                onClick={() => onResolve(conflict, 'custom', custom)}
              >
                用我改的
              </button>
              <button className="btn small" onClick={() => { setEditing(false); setCustom(describeValue(conflict.localValue)) }}>
                取消
              </button>
            </>
          ) : (
            <button className="btn small link" onClick={() => setEditing(true)}>
              两个都不满意？手动改一下
            </button>
          )}
        </div>
      )}

      <button className="conflict-later" onClick={() => onDismiss(conflict)}>
        先不处理
      </button>
    </li>
  )
}
