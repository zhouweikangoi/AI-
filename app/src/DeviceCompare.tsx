import type { ReactNode } from 'react'
import type { DeviceKind, Task } from './types'
import { DEVICE_LABEL } from './types'
import { CAPABILITY_ROWS, DEVICE_CAPABILITIES } from './deviceModes'

interface Props {
  task: Task
  /** 进入该设备的真实工作界面，启用对应的能力裁剪 */
  onUseDevice?: (kind: DeviceKind) => void
}

/**
 * 三端对照：同一份任务数据在三端的真实能力预览。
 * 卡片里的按钮只是不可点的视觉预览；唯一可点的是「在…上打开」，进入真实界面。
 * 能力表直接来自 deviceModes.ts，与 TaskDetail / PdfReader 的裁剪逻辑同源。
 */
export default function DeviceCompare({ task, onUseDevice }: Props) {
  return (
    <section className="compare">
      <div className="compare-head">
        <h2>一个任务，三台设备</h2>
        <p>同一份任务数据，按每台设备的真实能力露出操作：手机能导入、能标重点、能问 AI；平板多一支笔和引用整理；电脑再做导出与删除。</p>
      </div>

      <div className="compare-grid">
        <DeviceFrame kind="phone" width={250} onUse={() => onUseDevice?.('phone')}>
          <PhoneView task={task} />
        </DeviceFrame>
        <DeviceFrame kind="tablet" width={350} onUse={() => onUseDevice?.('tablet')}>
          <TabletView task={task} />
        </DeviceFrame>
        <DeviceFrame kind="desktop" width={400} onUse={() => onUseDevice?.('desktop')}>
          <DesktopView task={task} />
        </DeviceFrame>
      </div>

      <div className="compare-matrix">
        <div className="matrix-title">真实能力对照</div>
        <table>
          <thead>
            <tr>
              <th>能力</th>
              <th>手机</th>
              <th>平板</th>
              <th>电脑</th>
            </tr>
          </thead>
          <tbody>
            {CAPABILITY_ROWS.map((row) => (
              <tr key={row.label}>
                <td>{row.label}</td>
                <td className={tone(row.phone)}>{row.phone}</td>
                <td className={tone(row.tablet)}>{row.tablet}</td>
                <td className={tone(row.desktop)}>{row.desktop}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function tone(value: string): string {
  if (value === '—') return 'no'
  if (value === '只读') return 'mid'
  return 'yes'
}

function DeviceFrame({
  kind, width, children, onUse,
}: {
  kind: DeviceKind
  width: number
  children: ReactNode
  onUse?: () => void
}) {
  const label = DEVICE_LABEL[kind]
  const cap = DEVICE_CAPABILITIES[kind]
  return (
    <div className={`device-col ${kind}`}>
      <div className="device-head">
        <span className="device-name">{label}</span>
        <span className="device-caption">{cap.tagline}</span>
      </div>

      <div className="device-shell" style={{ width }}>
        <div className="device-bar">
          <span className="device-notch" />
          <span className="device-bar-label">{label}</span>
        </div>
        <div className="device-screen" aria-hidden="true">{children}</div>
        {kind !== 'desktop' && <div className="device-home" />}
      </div>

      {onUse && (
        <button
          className="btn small"
          onClick={onUse}
          title={`进入真实的${label}界面，操作会按设备能力裁剪`}
        >
          在{label}上打开
        </button>
      )}
    </div>
  )
}

/* ---------- 三端预览：只用不可交互元素，避免示意图冒充真实按钮 ---------- */

function PhoneView({ task }: { task: Task }) {
  return (
    <div className="mini-view phone">
      <div className="mini-title">{task.title}</div>
      <div className="mini-desc">{task.description || '（还没写描述）'}</div>
      <div className="mini-block">
        <span className="mini-label">材料（{task.materials.length}）</span>
        <ul className="mini-materials">
          {task.materials.length === 0 && <li className="mini-empty">还没有材料</li>}
          {task.materials.map((m) => (
            <li key={m.id}>
              <span className="mini-mat-name">{m.name || '未命名材料'}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="mini-block">
        <span className="mini-label">上次做到</span>
        <div className="mini-note">{task.progress.note || '（还没记）'}</div>
      </div>
      <div className="mini-primary">继续 · 批注</div>
      <div className="mini-feature-list">
        <span>导入材料 / 录音</span>
        <span>高亮 · 段落笔记</span>
        <span>AI 问材料</span>
      </div>
    </div>
  )
}

function TabletView({ task }: { task: Task }) {
  return (
    <div className="mini-view tablet">
      <div className="mini-title">{task.title}</div>
      <div className="mini-desc">{task.description || '（还没写描述）'}</div>
      <div className="mini-block">
        <span className="mini-label">材料（{task.materials.length}）</span>
        <ul className="mini-materials">
          {task.materials.length === 0 && <li className="mini-empty">还没有材料</li>}
          {task.materials.map((m) => (
            <li key={m.id}>
              <span className="mini-mat-name">{m.name || '未命名材料'}</span>
              <span className="mini-page">第 {m.locator.page ?? 1} 页</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="mini-block">
        <span className="mini-label">上次做到</span>
        <div className="mini-note">{task.progress.note || '（还没记）'}</div>
      </div>
      <div className="mini-primary">继续 · 手写</div>
      <div className="mini-feature-list">
        <span>手写批注</span>
        <span>引用编辑 · 复制 GB/T 7714</span>
      </div>
    </div>
  )
}

function DesktopView({ task }: { task: Task }) {
  return (
    <div className="mini-view desktop">
      <div className="mini-two-col">
        <div>
          <div className="mini-title">{task.title}</div>
          <div className="mini-desc">{task.description || '（还没写描述）'}</div>
          <div className="mini-block">
            <span className="mini-label">材料（{task.materials.length}）</span>
            <ul className="mini-materials">
              {task.materials.map((m) => (
                <li key={m.id}>
                  <span className="mini-mat-name">{m.name || '未命名材料'}</span>
                  <span className="mini-page">第 {m.locator.page ?? 1} 页</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
        <div>
          <div className="mini-block">
            <span className="mini-label">上次做到</span>
            <div className="mini-note">{task.progress.note || '（还没记）'}</div>
          </div>
          <div className="mini-feature-list">
            <span>AI 下一步 / 问材料</span>
            <span>引用编辑与导出 .bib / .ris</span>
            <span>导入 / 录音 / 删除任务</span>
          </div>
        </div>
      </div>
    </div>
  )
}
