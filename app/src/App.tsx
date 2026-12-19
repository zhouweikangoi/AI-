import { useCallback, useEffect, useRef, useState } from 'react'
import type { ContinuityCard, DeviceKind, Progress, SceneKind, Task, TaskScenario } from './types'
import { DEVICE_LABEL, SCENE_LABEL, emptyProgress, newTask } from './types'
import { deleteTask, listTasks, putTask } from './db'
import { buildCard, downloadCard, readCardFile } from './card'

type Notice = { kind: 'ok' | 'err'; text: string } | null

function detectDevice(): DeviceKind {
  const w = window.innerWidth
  return w < 640 ? 'phone' : w < 1024 ? 'tablet' : 'desktop'
}

export default function App() {
  const [tasks, setTasks] = useState<Task[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [device, setDevice] = useState<DeviceKind>(detectDevice)
  const [notice, setNotice] = useState<Notice>(null)
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const refresh = useCallback(async () => {
    const all = await listTasks()
    setTasks(all)
    setSelectedId((cur) => (cur && all.some((t) => t.id === cur) ? cur : (all[0]?.id ?? null)))
  }, [])

  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    const onResize = () => setDevice(detectDevice())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 3200)
    return () => clearTimeout(t)
  }, [notice])

  const selected = tasks.find((t) => t.id === selectedId) ?? null

  const mutate = async (next: Task) => {
    const withStamp = { ...next, updatedAt: new Date().toISOString() }
    await putTask(withStamp)
    await refresh()
    return withStamp
  }

  const handleCreate = async () => {
    const t = newTask({ title: '新学习任务', progress: { ...emptyProgress(), lastDevice: device } })
    await putTask(t)
    await refresh()
    setSelectedId(t.id)
    setNotice({ kind: 'ok', text: '已创建任务卡' })
  }

  const handleDelete = async (id: string) => {
    await deleteTask(id)
    await refresh()
    setNotice({ kind: 'ok', text: '任务已删除' })
  }

  const handleExport = () => {
    if (!selected) return
    downloadCard(buildCard(selected))
    setNotice({ kind: 'ok', text: '接续卡已导出，换设备导入即可恢复' })
  }

  const handleImport = async (file: File | undefined) => {
    if (!file) return
    setBusy(true)
    try {
      const card: ContinuityCard = await readCardFile(file)
      const incoming = { ...card.task, updatedAt: new Date().toISOString() }
      await putTask(incoming)
      await refresh()
      setSelectedId(incoming.id)
      setNotice({ kind: 'ok', text: `已恢复现场：${incoming.title}` })
    } catch (e) {
      setNotice({ kind: 'err', text: `导入失败：${e instanceof Error ? e.message : '未知错误'}` })
    } finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const updateProgress = async (patch: Partial<Progress>) => {
    if (!selected) return
    await mutate({ ...selected, progress: { ...selected.progress, ...patch, updatedAt: new Date().toISOString() } })
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">接</span>
          <div>
            <h1>学习接续助手</h1>
            <p>任务不断线 · 断网可用 · 换端即续</p>
          </div>
        </div>
        <div className="device-chip" title="当前设备视图">
          {DEVICE_LABEL[device]}视图
        </div>
      </header>

      {notice && <div className={`notice ${notice.kind}`}>{notice.text}</div>}

      <div className="layout">
        <aside className="panel sidebar">
          <div className="panel-head">
            <span>任务卡</span>
            <button className="btn small primary" onClick={handleCreate}>＋ 新建</button>
          </div>
          {tasks.length === 0 && <p className="empty">还没有任务。点「＋ 新建」开始。</p>}
          <ul className="task-list">
            {tasks.map((t) => (
              <li
                key={t.id}
                className={t.id === selectedId ? 'task-item active' : 'task-item'}
                onClick={() => setSelectedId(t.id)}
              >
                <div className="task-title">{t.title}</div>
                <div className="task-meta">
                  <span className="tag">{t.scenario}</span>
                  <span>{SCENE_LABEL[t.progress.lastScene]} · {DEVICE_LABEL[t.progress.lastDevice]}</span>
                </div>
              </li>
            ))}
          </ul>
        </aside>

        <main className="panel main">
          {!selected ? (
            <div className="placeholder">
              <h2>选一个任务开始</h2>
              <p>左侧新建或选择任务卡，进度会自动保存在本机。</p>
            </div>
          ) : (
            <TaskDetail
              task={selected}
              device={device}
              onSave={(next) => { void mutate(next); setNotice({ kind: 'ok', text: '已保存到本机' }) }}
              onProgress={updateProgress}
              onExport={handleExport}
              onDelete={() => void handleDelete(selected.id)}
            />
          )}
        </main>
      </div>

      <footer className="footer">
        <div className="footer-actions">
          <button className="btn" onClick={() => fileRef.current?.click()} disabled={busy}>
            {busy ? '恢复中…' : '导入接续卡'}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => void handleImport(e.target.files?.[0])}
          />
          <span className="footer-hint">换设备时：在旧设备导出，在新设备导入，现场即恢复。</span>
        </div>
        <span className="offline-badge">● 本地存储 · 离线可用</span>
      </footer>
    </div>
  )
}

function TaskDetail({
  task, device, onSave, onProgress, onExport, onDelete,
}: {
  task: Task
  device: DeviceKind
  onSave: (t: Task) => void
  onProgress: (p: Partial<Progress>) => void
  onExport: () => void
  onDelete: () => void
}) {
  const [draft, setDraft] = useState<Task>(task)
  useEffect(() => setDraft(task), [task])

  const set = <K extends keyof Task>(key: K, value: Task[K]) => setDraft((d) => ({ ...d, [key]: value }))

  return (
    <div className="detail">
      <div className="detail-head">
        <div>
          <input
            className="title-input"
            value={draft.title}
            onChange={(e) => set('title', e.target.value)}
            onBlur={() => onSave(draft)}
            aria-label="任务名称"
          />
          <div className="subline">
            <select
              value={draft.scenario}
              onChange={(e) => set('scenario', e.target.value as TaskScenario)}
              onBlur={() => onSave(draft)}
            >
              {(['课程项目', '论文阅读', '实验报告', '其他'] as TaskScenario[]).map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            <span className="stamp">更新于 {new Date(task.updatedAt).toLocaleString('zh-CN')}</span>
          </div>
        </div>
        <div className="head-actions">
          <button className="btn primary" onClick={onExport}>导出接续卡</button>
          <button className="btn danger" onClick={onDelete}>删除</button>
        </div>
      </div>

      <section className="block">
        <label className="block-label">任务目标</label>
        <textarea
          value={draft.goal}
          onChange={(e) => set('goal', e.target.value)}
          onBlur={() => onSave(draft)}
          placeholder="这项学习任务要达成什么？"
          rows={2}
        />
      </section>

      <section className="block">
        <div className="block-head">
          <label className="block-label">材料清单</label>
          <button
            className="btn small"
            onClick={() => set('materials', [...draft.materials, {
              id: crypto.randomUUID(), kind: 'note', name: '新材料',
              locator: { page: 1 }, fingerprint: '',
            }])}
          >＋ 加材料</button>
        </div>
        {draft.materials.length === 0 && <p className="empty small">还没有材料。加一条，记下读到第几页。</p>}
        <ul className="material-list">
          {draft.materials.map((m, i) => (
            <li key={m.id}>
              <select
                value={m.kind}
                onChange={(e) => {
                  const next = [...draft.materials]
                  next[i] = { ...m, kind: e.target.value as typeof m.kind }
                  set('materials', next)
                }}
                onBlur={() => onSave(draft)}
              >
                {(['pdf', 'image', 'audio', 'note'] as const).map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
              <input
                value={m.name}
                onChange={(e) => {
                  const next = [...draft.materials]
                  next[i] = { ...m, name: e.target.value }
                  set('materials', next)
                }}
                onBlur={() => onSave(draft)}
                placeholder="材料名称"
              />
              <span className="locator">第
                <input
                  type="number" min={1} value={m.locator.page ?? 1}
                  onChange={(e) => {
                    const next = [...draft.materials]
                    next[i] = { ...m, locator: { ...m.locator, page: Number(e.target.value) } }
                    set('materials', next)
                  }}
                  onBlur={() => onSave(draft)}
                  aria-label="页码"
                />页
              </span>
              <button className="icon-btn" onClick={() => set('materials', draft.materials.filter((_, j) => j !== i))}>×</button>
            </li>
          ))}
        </ul>
      </section>

      <section className="block">
        <label className="block-label">进度快照</label>
        <div className="progress-grid">
          <label>场景
            <select
              value={task.progress.lastScene}
              onChange={(e) => void onProgress({ lastScene: e.target.value as SceneKind })}
            >
              {(Object.keys(SCENE_LABEL) as SceneKind[]).map((s) => <option key={s} value={s}>{SCENE_LABEL[s]}</option>)}
            </select>
          </label>
          <label>设备
            <select
              value={device}
              onChange={(e) => void onProgress({ lastDevice: e.target.value as DeviceKind })}
            >
              {(Object.keys(DEVICE_LABEL) as DeviceKind[]).map((d) => <option key={d} value={d}>{DEVICE_LABEL[d]}</option>)}
            </select>
          </label>
          <label className="wide">断点备注
            <input
              value={task.progress.note}
              onChange={(e) => void onProgress({ note: e.target.value })}
              placeholder="例如：读到第 12 页第三段，有个公式没懂"
            />
          </label>
        </div>
      </section>

      <section className="block">
        <label className="block-label">接下来 3 件事（规则版）</label>
        <ul className="steps">
          {(task.nextSteps.length ? task.nextSteps : deriveSteps(task)).map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      </section>
    </div>
  )
}

function deriveSteps(task: Task): string[] {
  const steps: string[] = []
  const p = task.progress
  if (p.anchor) steps.push(`打开《${task.materials.find((m) => m.id === p.anchor?.materialId)?.name ?? '主材料'}》，跳到断点位置`)
  else if (task.materials.length) steps.push(`从《${task.materials[0].name}》开始阅读并标记断点`)
  else steps.push('先添加本任务要用到的材料')
  if (task.questions.length) steps.push(`复核 ${task.questions.length} 条待核查疑问`)
  steps.push('整理本阶段笔记，更新进度快照')
  return steps.slice(0, 3)
}
