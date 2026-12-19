import { useCallback, useEffect, useRef, useState } from 'react'
import type { ContinuityCard, DeviceKind, Progress, Task } from './types'
import { DEVICE_LABEL, SCENE_LABEL, emptyProgress, newTask } from './types'
import { deleteTask, listTasks, putTask } from './db'
import { buildCard, downloadCard, readCardFile } from './card'
import { mergeTasks, type ConflictItem } from './merge'
import {
  loadBase, loadPairing, loadRevision, saveBase, savePairing, saveRevision,
  syncApi, SyncError, type Pairing,
} from './sync'

type Notice = { kind: 'ok' | 'err'; text: string } | null
type SyncStatus = 'off' | 'idle' | 'syncing' | 'error' | 'conflict'

function detectDevice(): DeviceKind {
  const w = window.innerWidth
  return w < 640 ? 'phone' : w < 1024 ? 'tablet' : 'desktop'
}

export default function App() {
  const [tasks, setTasks] = useState<Task[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [device, setDevice] = useState<DeviceKind>(detectDevice)
  const [notice, setNotice] = useState<Notice>(null)
  const [pairing, setPairing] = useState<Pairing | null>(() => loadPairing())
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('off')
  const [conflicts, setConflicts] = useState<ConflictItem[]>([])
  const [codeInput, setCodeInput] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const [lastSync, setLastSync] = useState<string>('')
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const syncLock = useRef(false)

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
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off) }
  }, [])
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 3200)
    return () => clearTimeout(t)
  }, [notice])

  // 后台自动同步：本地变更 → 推；远端变更 → 拉；两端都变 → 三方合并。
  const doSync = useCallback(async (p: Pairing) => {
    if (syncLock.current) return
    syncLock.current = true
    setSyncStatus('syncing')
    try {
      const local = await listTasks()
      const base = loadBase()
      const remote = await syncApi.pull(p.code)
      const rev = loadRevision()

      const localDirty = JSON.stringify(local) !== JSON.stringify(base)
      const remoteDirty = remote.revision !== rev

      if (!localDirty && !remoteDirty) {
        setSyncStatus('idle')
      } else if (localDirty && !remoteDirty) {
        const res = await syncApi.push(p.code, p.token, rev, local)
        saveBase(local)
        saveRevision(res.revision)
        setSyncStatus('idle')
      } else if (!localDirty && remoteDirty) {
        for (const t of remote.tasks) await putTask(t)
        const remoteIds = new Set(remote.tasks.map((t) => t.id))
        for (const t of local) if (!remoteIds.has(t.id)) await deleteTask(t.id)
        saveBase(remote.tasks)
        saveRevision(remote.revision)
        setSyncStatus('idle')
        await refresh()
      } else {
        // 两端都改：三方合并
        const result = mergeTasks(base, local, remote.tasks)
        for (const t of result.tasks) await putTask(t)
        const mergedIds = new Set(result.tasks.map((t) => t.id))
        for (const t of local) if (!mergedIds.has(t.id)) await deleteTask(t.id)
        saveBase(result.tasks)
        setConflicts(result.conflicts)
        setSyncStatus(result.conflicts.length ? 'conflict' : 'idle')
        try {
          const res = await syncApi.push(p.code, p.token, remote.revision, result.tasks)
          saveRevision(res.revision)
        } catch (e) {
          if (!(e instanceof SyncError && e.status === 409)) throw e
          saveRevision(remote.revision)
        }
        await refresh()
      }
      setLastSync(new Date().toLocaleTimeString('zh-CN'))
    } catch {
      setSyncStatus('error')
    } finally {
      syncLock.current = false
    }
  }, [refresh])

  // 配对后启动定时同步，并在本地数据变化时立即触发
  useEffect(() => {
    if (!pairing) { setSyncStatus('off'); return }
    void doSync(pairing)
    const timer = setInterval(() => void doSync(pairing), 5000)
    return () => clearInterval(timer)
  }, [pairing, doSync, tasks])

  const selected = tasks.find((t) => t.id === selectedId) ?? null

  const mutate = async (next: Task) => {
    const withStamp = { ...next, updatedAt: new Date().toISOString() }
    await putTask(withStamp)
    setTasks((prev) => prev.map((t) => (t.id === withStamp.id ? withStamp : t)))
  }

  const handleCreate = async () => {
    const t = newTask({
      title: '新学习任务',
      description: '',
      progress: { ...emptyProgress(), lastDevice: device },
    })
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

  const handlePairCreate = async () => {
    setBusy(true)
    try {
      const p = await syncApi.create()
      savePairing(p); setPairing(p)
      saveBase([]); saveRevision(0); setConflicts([])
      setNotice({ kind: 'ok', text: `接续码 ${p.code} 已创建，其他设备输入它即可接续` })
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : '创建失败' })
    } finally { setBusy(false) }
  }

  const handlePairJoin = async () => {
    const code = codeInput.trim()
    if (!/^\d{6}$/.test(code)) { setNotice({ kind: 'err', text: '请输入 6 位数字接续码' }); return }
    setBusy(true)
    try {
      const p = await syncApi.join(code)
      savePairing(p); setPairing(p)
      saveBase(await listTasks()); saveRevision(0); setConflicts([])
      setNotice({ kind: 'ok', text: `已加入接续码 ${code}，任务正在同步` })
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : '加入失败' })
    } finally { setBusy(false) }
  }

  const handleUnpair = () => {
    savePairing(null); setPairing(null); setConflicts([]); setSyncStatus('off')
    setNotice({ kind: 'ok', text: '已退出接续，任务仍保存在本机' })
  }

  // 手动导出导入保留为离线兜底通道（非主路径）
  const handleExport = () => {
    if (!selected) return
    downloadCard(buildCard(selected))
    setNotice({ kind: 'ok', text: '已导出备份文件' })
  }
  const handleImport = async (file: File | undefined) => {
    if (!file) return
    try {
      const card: ContinuityCard = await readCardFile(file)
      const incoming = { ...card.task, updatedAt: new Date().toISOString() }
      await putTask(incoming); await refresh(); setSelectedId(incoming.id)
      setNotice({ kind: 'ok', text: `已导入：${incoming.title}` })
    } catch (e) {
      setNotice({ kind: 'err', text: `导入失败：${e instanceof Error ? e.message : '未知错误'}` })
    } finally {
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
            <p>任务不断线 · 断网可用 · 换端自动接续</p>
          </div>
        </div>
        <div className="header-right">
          <span className={`net-chip ${online ? 'on' : 'off'}`}>{online ? '● 在线' : '○ 离线（本地继续）'}</span>
          <div className="device-chip">{DEVICE_LABEL[device]}视图</div>
        </div>
      </header>

      {notice && <div className={`notice ${notice.kind}`}>{notice.text}</div>}

      <section className="syncbar">
        {!pairing ? (
          <div className="pair-row">
            <span className="pair-title">接续未开启 · 当前仅存本机</span>
            <button className="btn primary small" onClick={() => void handlePairCreate()} disabled={busy}>开启接续</button>
            <span className="pair-or">或输入已有接续码</span>
            <input
              className="code-input" inputMode="numeric" maxLength={6} placeholder="6 位数字"
              value={codeInput} onChange={(e) => setCodeInput(e.target.value.replace(/\D/g, ''))}
            />
            <button className="btn small" onClick={() => void handlePairJoin()} disabled={busy}>加入</button>
          </div>
        ) : (
          <div className="pair-row">
            <span className="pair-title">接续码 <b>{pairing.code}</b></span>
            <button className="btn small" onClick={() => void navigator.clipboard?.writeText(pairing.code)}>复制</button>
            <span className={`sync-state ${syncStatus}`}>{syncLabel(syncStatus)}{lastSync ? ` · ${lastSync}` : ''}</span>
            <span className="pair-hint">在其他设备输入此码，任务自动同步</span>
            <button className="btn small danger" onClick={handleUnpair}>退出接续</button>
          </div>
        )}
      </section>

      {conflicts.length > 0 && (
        <section className="conflict-bar">
          <div className="conflict-head">检测到 {conflicts.length} 处两端同时修改，已保留本机版本：</div>
          <ul>
            {conflicts.slice(0, 4).map((c, i) => (
              <li key={i}>{c.taskTitle} · {c.field}</li>
            ))}
          </ul>
          <button className="btn small" onClick={() => setConflicts([])}>知道了</button>
        </section>
      )}

      <div className="layout">
        <aside className="panel sidebar">
          <div className="panel-head">
            <span>任务卡</span>
            <button className="btn small primary" onClick={() => void handleCreate()}>＋ 新建</button>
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
              <p>左侧新建或选择任务卡，进度会自动保存在本机并同步到其他设备。</p>
            </div>
          ) : (
            <TaskDetail
              task={selected}
              onSave={(next) => { void mutate(next); setNotice({ kind: 'ok', text: '已保存' }) }}
              onProgress={updateProgress}
              onExport={handleExport}
              onDelete={() => void handleDelete(selected.id)}
            />
          )}
        </main>
      </div>

      <footer className="footer">
        <input ref={fileRef} type="file" accept="application/json,.json" hidden
          onChange={(e) => void handleImport(e.target.files?.[0])} />
        <span className="footer-hint">离线备份通道：导出 / 导入 JSON 文件（非主接续方式）</span>
        <button className="btn small" onClick={handleExport} disabled={!selected}>导出备份</button>
        <button className="btn small" onClick={() => fileRef.current?.click()}>导入备份</button>
        <span className="offline-badge">● 本地存储 · 离线可用</span>
      </footer>
    </div>
  )
}

function syncLabel(s: SyncStatus): string {
  return {
    off: '未开启', idle: '已同步', syncing: '同步中…',
    error: '同步失败（本地仍可用）', conflict: '有冲突待确认',
  }[s]
}

function TaskDetail({
  task, onSave, onProgress, onExport, onDelete,
}: {
  task: Task
  onSave: (t: Task) => void
  onProgress: (p: Partial<Progress>) => void
  onExport: () => void
  onDelete: () => void
}) {
  const [draft, setDraft] = useState<Task>(task)
  const [showSteps, setShowSteps] = useState(false)
  useEffect(() => { setDraft(task) }, [task])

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
            <span className="auto-tag">场景 {SCENE_LABEL[task.progress.lastScene]}</span>
            <span className="auto-tag">设备 {DEVICE_LABEL[task.progress.lastDevice]}</span>
            <span className="stamp">更新于 {new Date(task.updatedAt).toLocaleString('zh-CN')}</span>
          </div>
        </div>
        <div className="head-actions">
          <button className="btn primary" onClick={onExport}>导出备份</button>
          <button className="btn danger" onClick={onDelete}>删除</button>
        </div>
      </div>

      <section className="block">
        <label className="block-label">描述</label>
        <textarea
          value={draft.description}
          onChange={(e) => set('description', e.target.value)}
          onBlur={() => onSave(draft)}
          placeholder="简单写一句，方便想起这项任务是做什么的"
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
        <p className="hint-line">用于场景：在图书馆/平板上读到第几页，回到宿舍/电脑写报告时能定位到同一处。</p>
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
          <label className="wide">断点备注
            <input
              value={task.progress.note}
              onChange={(e) => void onProgress({ note: e.target.value })}
              placeholder="例如：读到第 12 页第三段，有个公式没懂"
            />
          </label>
        </div>
        <p className="hint-line">场景与设备由系统自动记录，无需手动填写。断点备注是换设备后最有用的信息。</p>
      </section>

      <section className="block">
        <button className="btn small" onClick={() => setShowSteps((v) => !v)}>
          {showSteps ? '收起' : '帮我理一理'} ›
        </button>
        {showSteps && (
          <ul className="steps">
            {(task.nextSteps.length ? task.nextSteps : deriveSteps(task)).map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        )}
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
