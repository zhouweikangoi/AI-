import type { Task } from './types'
import { DEVICE_LABEL } from './types'

interface Props {
  task: Task
  /** 跳到指定设备的实际界面（切换真实窗口） */
  onUseDevice?: (kind: 'phone' | 'tablet' | 'desktop') => void
}

/**
 * 三端对照：同一个任务在手机 / 平板 / 电脑上的样子。
 *
 * 同一份任务数据，三端呈现的信息密度与可执行的操作都不一样：
 * 手机只够快速查看与随手记，平板适合读材料，电脑才做整理与创作。
 */
export default function DeviceCompare({ task, onUseDevice }: Props) {
  return (
    <section className="compare">
      <div className="compare-head">
        <h2>一个任务，三台设备</h2>
        <p>同一份数据，三边能用的不一样</p>
      </div>

      <div className="compare-grid">
        <DeviceFrame
          kind="phone" label="手机" width={250}
          caption="随手记"
          onUse={() => onUseDevice?.('phone')}
        >
          <PhoneView task={task} />
        </DeviceFrame>

        <DeviceFrame
          kind="tablet" label="平板" width={350}
          caption="读材料"
          onUse={() => onUseDevice?.('tablet')}
        >
          <TabletView task={task} />
        </DeviceFrame>

        <DeviceFrame
          kind="desktop" label="电脑" width={400}
          caption="整理"
          onUse={() => onUseDevice?.('desktop')}
        >
          <DesktopView task={task} />
        </DeviceFrame>
      </div>

      <div className="compare-matrix">
        <div className="matrix-title">能力对照</div>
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
            <tr>
              <td>看任务与上次做到</td>
              <td className="yes">完整</td><td className="yes">完整</td><td className="yes">完整</td>
            </tr>
            <tr>
              <td>拍板书 / 录音</td>
              <td className="yes">可</td><td className="mid">外接设备</td><td className="no">不适合</td>
            </tr>
            <tr>
              <td>读材料并定位到某页</td>
              <td className="mid">只看</td><td className="yes">可批注</td><td className="yes">可批注</td>
            </tr>
            <tr>
              <td>长文写作与整理</td>
              <td className="no">不适合</td><td className="mid">片段</td><td className="yes">完整</td>
            </tr>
            <tr>
              <td>多材料汇总成报告</td>
              <td className="no">不适合</td><td className="no">不适合</td><td className="yes">可</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  )
}

function DeviceFrame({
  kind, label, width, caption, children, onUse,
}: {
  kind: 'phone' | 'tablet' | 'desktop'
  label: string
  width: number
  caption: string
  children: React.ReactNode
  onUse?: () => void
}) {
  return (
    <div className={`device-col ${kind}`}>
      <div className="device-head">
        <span className="device-name">{label}</span>
        <span className="device-caption">{caption}</span>
      </div>

      <div className="device-shell" style={{ width }}>
        <div className="device-bar">
          <span className="device-notch" />
          <span className="device-bar-label">{label}</span>
        </div>
        <div className="device-screen">{children}</div>
        {kind !== 'desktop' && <div className="device-home" />}
      </div>

      {onUse && (
        <button className="btn small" onClick={onUse}>在{label}上打开</button>
      )}
    </div>
  )
}

/* ---------- 三种设备的呈现 ---------- */

function PhoneView({ task }: { task: Task }) {
  return (
    <div className="mini-view phone">
      <div className="mini-title">{task.title}</div>
      <div className="mini-desc">{task.description || '（还没写描述）'}</div>
      <div className="mini-block">
        <span className="mini-label">上次做到</span>
        <div className="mini-note">{task.progress.note || '（还没记）'}</div>
      </div>
      <button className="mini-primary">继续读</button>
      <div className="mini-row">
        <button className="mini-ghost">拍板书</button>
        <button className="mini-ghost">记一句</button>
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
      <button className="mini-primary">打开材料接着读</button>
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
              {task.materials.length === 0 && <li className="mini-empty">还没有材料</li>}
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
            <span className="mini-label">备注</span>
            <div className="mini-note">{task.progress.note || '（还没记）'}</div>
          </div>
          <div className="mini-block">
            <span className="mini-label">最近一次改动</span>
            <div className="mini-meta">
              {DEVICE_LABEL[task.progress.lastDevice]}上改的
            </div>
          </div>
          <button className="mini-primary">整理成报告</button>
          <button className="mini-ghost wide">汇总全部材料</button>
        </div>
      </div>
    </div>
  )
}
