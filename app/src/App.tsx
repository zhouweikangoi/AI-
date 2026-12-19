import { useCallback, useEffect, useRef, useState } from 'react'
import type { DeviceKind, Progress, Task } from './types'
import { DEVICE_LABEL, emptyProgress, inferMaterialKind, newTask } from './types'
import { deleteTask, listTasks, putTask } from './db'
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

  useEffect(() => {
    if (!pairing) { setSyncStatus('off'); return }
    void doSync(pairing)
    const timer = setInterval(() => void doSync(pairing), 5000)
    return () => clearInterval(timer)
  }, [pairing, doSync, tasks])

  const selected = tasks.find((t) => t.id === selectedId) ?? null

  const mutate = async (next: Task) => {
    const withStamp = {
      ...next,
      updatedAt: new Date().toISOString(),
      progress: { ...next.progress, lastDevice: device, updatedAt: new Date().toISOString() },
    }
    await putTask(withStamp)
    setTasks((prev) => prev.map((t) => (t.id === withStamp.id ? withStamp : t)))
  }

  const handleCreate = async () => {
    const t = newTask({
      title: '新学习任务',
      description: '',
      progress: emptyProgress(device),
    })
    await putTask(t)
    await refresh()
    setSelectedId(t.id)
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
      setNotice({ kind: 'ok', text: `接续码 ${p.code} 已生成，在其他设备输入它即可自动接续` })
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
      setNotice({ kind: 'ok', text: `已加入，任务正在同步` })
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : '加入失败' })
    } finally { setBusy(false) }
  }

  const handleUnpair = () => {
    savePairing(null); setPairing(null); setConflicts([]); setSyncStatus('off')
    setNotice({ kind: 'ok', text: '已退出接续，任务仍保存在本机' })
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
            <p>换设备继续做，不用重新找</p>
          </div>
        </div>
        <div className="header-right">
          <span className={`net-chip ${online ? 'on' : 'off'}`}>
            {online ? '● 在线' : '○ 离线中，本地照用'}
          </span>
        </div>
      </header>

      {notice && <div className={`notice ${notice.kind}`}>{notice.text}</div>}

      <section className="syncbar">
        {!pairing ? (
          <div className="pair-row">
            <span className="pair-title">开启接续后，任务会在你的设备间自动同步</span>
            <button className="btn primary small" onClick={() => void handlePairCreate()} disabled={busy}>开启接续</button>
            <span className="pair-or">已有接续码？</span>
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
            <span className="pair-hint">在其他设备输入此码即可接续</span>
            <button className="btn small danger" onClick={handleUnpair}>退出</button>
          </div>
        )}
      </section>

      {conflicts.length > 0 && (
        <section className="conflict-bar">
          <div className="conflict-head">两台设备改了同一处，已保留本机版本：</div>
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
            <span>我的任务</span>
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
                {t.progress.note && <div className="task-note">{t.progress.note}</div>}
              </li>
            ))}
          </ul>
        </aside>

        <main className="panel main">
          {!selected ? (
            <div className="placeholder">
              <h2>选一个任务</h2>
              <p>左边新建或选择一个任务继续。</p>
            </div>
          ) : (
            <TaskDetail
              task={selected}
              onSave={(next) => { void mutate(next) }}
              onProgress={updateProgress}
              onDelete={() => void handleDelete(selected.id)}
            />
          )}
        </main>
      </div>

      <footer className="footer">
        <span className="footer-hint">
          任务保存在本机，联网时自动同步到其他设备；断网也能正常记录。
        </span>
        <span className="offline-badge">● 离线可用</span>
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
  task, onSave, onProgress, onDelete,
}: {
  task: Task
  onSave: (t: Task) => void
  onProgress: (p: Partial<Progress>) => void
  onDelete: () => void
}) {
  const [draft, setDraft] = useState<Task>(task)
  const [showSteps, setShowSteps] = useState(false)
  useEffect(() => { setDraft(task) }, [task])

  const set = <K extends keyof Task>(key: K, value: Task[K]) => setDraft((d) => ({ ...d, [key]: value }))

  const addMaterial = () => {
    const m = { id: crypto.randomUUID(), kind: 'note' as const, name: '', locator: { page: 1 }, fingerprint: '' }
    set('materials', [...draft.materials, m])
  }

  return (
    <div className="detail">
      <div className="detail-head">
        <div className="grow">
          <input
            className="title-input"
            value={draft.title}
            onChange={(e) => set('title', e.target.value)}
            onBlur={() => onSave(draft)}
            aria-label="任务名称"
            placeholder="任务名"
          />
          <div className="subline">
            <span className="stamp">
              {DEVICE_LABEL[task.progress.lastDevice]}上改的 · {new Date(task.updatedAt).toLocaleString('zh-CN')}
            </span>
          </div>
        </div>
        <button className="btn danger" onClick={onDelete}>删除任务</button>
      </div>

      <section className="block">
        <label className="block-label">描述</label>
        <textarea
          value={draft.description}
          onChange={(e) => set('description', e.target.value)}
          onBlur={() => onSave(draft)}
          placeholder="一句话说清这项任务是做什么的，方便你想起它"
          rows={2}
        />
      </section>

      <section className="block">
        <div className="block-head">
          <label className="block-label">材料</label>
          <button className="btn small" onClick={addMaterial}>＋ 加一项</button>
        </div>
        {draft.materials.length === 0 && (
          <p className="empty small">还没有材料。填上名字，系统会按扩展名自动判断类型。</p>
        )}
        <ul className="material-list">
          {draft.materials.map((m, i) => (
            <li key={m.id}>
              <input
                value={m.name}
                onChange={(e) => {
                  const next = [...draft.materials]
                  next[i] = { ...m, name: e.target.value, kind: inferMaterialKind(e.target.value) }
                  set('materials', next)
                }}
                onBlur={() => onSave(draft)}
                placeholder="文件名，如 机器学习导论.pdf"
              />
              <span className="kind-tag">{m.kind}</span>
              <span className="locator">读到第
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
        <label className="block-label">断点备注</label>
        <textarea
          value={task.progress.note}
          onChange={(e) => void onProgress({ note: e.target.value })}
          placeholder="上次读到哪、卡在哪个地方、有哪个疑问——换设备后最需要的就是这句"
          rows={2}
        />
      </section>

      <section className="block">
        <button className="btn small" onClick={() => setShowSteps((v) => !v)}>
          {showSteps ? '收起' : '需要我帮你理一理？'}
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
  else if (task.materials.length) steps.push(`从《${task.materials[0].name}》开始读，读到哪记到哪`)
  else steps.push('先把要用到的材料加进来')
  if (task.questions.length) steps.push(`复核 ${task.questions.length} 条待核查疑问`)
  steps.push('整理本阶段笔记，更新断点备注')
  return steps.slice(0, 3)
}
