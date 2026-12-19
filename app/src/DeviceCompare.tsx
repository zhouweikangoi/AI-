import type { Task } from './types'
import { DEVICE_LABEL } from './types'

interface Props {
  task: Task
  /** 跳到指定设备的实际界面（用于演示时切换真实窗口） */
  onUseDevice?: (kind: 'phone' | 'tablet' | 'desktop') => void
}

/**
 * 三端对照：同一个任务在手机 / 平板 / 电脑上的样子。
 *
 * 重点不是把界面缩小，而是体现「设备能力不同」——
 * 同一份任务数据，三端呈现的信息密度与可执行的操作都不一样：
 * 手机只够快速查看与随手记，平板适合读材料，电脑才做整理与创作。
 */
export default function DeviceCompare({ task, onUseDevice }: Props) {
  return (
    <section className="compare">
      <div className="compare-head">
        <h2>同一个任务，三种设备的样子</h2>
        <p>
          下面三块是<b>同一份任务数据</b>在手机、平板、电脑上的呈现。
          任务、进度、材料完全一致，区别在于<b>每种设备能看到多少、能做什么</b>——
          这是我们按设备能力做取舍的结果，不是把一套界面硬塞进所有屏幕。
        </p>
      </div>

      <div className="compare-grid">
        <DeviceFrame
          kind="phone" label="手机" width={250}
          caption="随手采集与快速查看"
          bullets={['只显示最关键的：任务、描述、断点', '一键拍板书 / 录音挂到当前任务', '编辑能力最弱，只够改一两个字']}
          onUse={() => onUseDevice?.('phone')}
        >
          <PhoneView task={task} />
        </DeviceFrame>

        <DeviceFrame
          kind="tablet" label="平板" width={350}
          caption="读材料与做批注"
          bullets={['材料清单 + 页码，能定位到具体某页', '打开 PDF 直接跳到上次读到的位置', '翻页自动记录断点']}
          onUse={() => onUseDevice?.('tablet')}
        >
          <TabletView task={task} />
        </DeviceFrame>

        <DeviceFrame
          kind="desktop" label="电脑" width={400}
          caption="整理与创作"
          bullets={['完整字段：描述、材料、断点、下一步', '把多份材料汇总成报告', '导出与批量整理']}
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
              <td>看任务与断点</td>
              <td className="yes">完整</td><td className="yes">完整</td><td className="yes">完整</td>
            </tr>
            <tr>
              <td>拍板书 / 录音</td>
              <td className="yes">可</td><td className="mid">需外接设备</td><td className="no">不适合</td>
            </tr>
            <tr>
              <td>读材料并定位到某页</td>
              <td className="mid">能看，不能批注</td><td className="yes">可批注</td><td className="yes">可批注</td>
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
        <p className="matrix-note">
          同一套任务模型，落到不同设备上裁剪出不同的界面。
          这样做的前提是：<b>任务状态本身与设备无关</b>，所以任何一端都能独立完成任务并把结果同步回去。
        </p>
      </div>
    </section>
  )
}

function DeviceFrame({
  kind, label, width, caption, bullets, children, onUse,
}: {
  kind: 'phone' | 'tablet' | 'desktop'
  label: string
  width: number
  caption: string
  bullets: string[]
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

      <ul className="device-bullets">
        {bullets.map((b, i) => <li key={i}>{b}</li>)}
      </ul>

      {onUse && (
        <button className="btn small" onClick={onUse}>在{label}上看真实界面</button>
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
        <span className="mini-label">断点</span>
        <div className="mini-note">{task.progress.note || '（没记断点）'}</div>
      </div>
      <button className="mini-primary">继续读</button>
      <div className="mini-row">
        <button className="mini-ghost">拍板书</button>
        <button className="mini-ghost">记一句</button>
      </div>
      <div className="mini-foot">手机只留最要紧的两件事</div>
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
        <span className="mini-label">断点</span>
        <div className="mini-note">{task.progress.note || '（没记断点）'}</div>
      </div>
      <button className="mini-primary">打开材料接着读</button>
      <div className="mini-foot">平板是读材料的主场</div>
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
            <span className="mini-label">断点备注</span>
            <div className="mini-note">{task.progress.note || '（没记断点）'}</div>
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
