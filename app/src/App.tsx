import { useCallback, useEffect, useRef, useState } from 'react'
import type { DeviceKind, Material, Task } from './types'
import { DEVICE_LABEL, emptyProgress, inferMaterialKind, newTask } from './types'
import { deleteFile, deleteTask, fingerprint, getFile, getTask, listTasks, putFile, putTask } from './db'
import { mergeTasks } from './merge'
import ConflictPanel from './ConflictPanel'
import DeviceCompare from './DeviceCompare'
import {
  applyChoice, conflictId, loadConflicts, mergeConflictList,
  removeConflict, saveConflicts, type PendingConflict,
} from './conflicts'
import PdfReader from './PdfReader'
import {
  base64ToBlob, countPending, loadBase, loadPairing, loadRevision,
  saveBase, savePairing, saveRevision, setSimulatedOffline, syncApi, type Pairing,
} from './sync'

type Notice = { kind: 'ok' | 'err'; text: string } | null
type SyncStatus = 'off' | 'idle' | 'syncing' | 'error' | 'conflict' | 'offline'

/** 离线事件：用于在界面上呈现"断网期间发生了什么、恢复后怎么处理的" */
interface OfflineEvent {
  id: string
  time: string
  kind: 'local' | 'queued' | 'restored' | 'synced'
  text: string
}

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
  const [conflicts, setConflicts] = useState<PendingConflict[]>(() => loadConflicts())
  // 同步流程需要读到最新的冲突列表（useCallback 闭包），用 ref 镜像
  const conflictsRef = useRef<PendingConflict[]>(conflicts)
  useEffect(() => {
    conflictsRef.current = conflicts
  }, [conflicts])
  const [codeInput, setCodeInput] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const [lastSync, setLastSync] = useState<string>('')
  const [busy, setBusy] = useState(false)
  const [simulatedOffline, setSimulatedOfflineState] = useState(false)
  // 视图模式：实际界面 / 三端对照。用 hash 记录，演示时可另开标签页对照。
  const [view, setView] = useState<'work' | 'compare'>(() =>
    location.hash.includes('compare') ? 'compare' : 'work')
  const [pending, setPending] = useState(0)
  const [offlineLog, setOfflineLog] = useState<OfflineEvent[]>([])
  const syncLock = useRef(false)
  const joiningRef = useRef(false)
  // 用 ref 记录跨异步边界的同步状态，避免闭包读到旧值
  const isOfflineRef = useRef(false)
  const resolvingRef = useRef(false)
  const wasOfflineRef = useRef(false)
  const queuedRef = useRef(0)

  const isOffline = !online || simulatedOffline

  // 记录离线事件，让断网期间发生了什么在界面上留痕
  const pushEvent = useCallback((kind: OfflineEvent['kind'], text: string) => {
    setOfflineLog((prev) => [
      { id: crypto.randomUUID(), time: new Date().toLocaleTimeString('zh-CN'), kind, text },
      ...prev,
    ].slice(0, 12))
  }, [])

  const refresh = useCallback(async () => {
    const all = await listTasks()
    setTasks(all)
    setSelectedId((cur) => (cur && all.some((t) => t.id === cur) ? cur : (all.find((t) => !t.deleted)?.id ?? null)))
  }, [])

  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    const onResize = () => setDevice(detectDevice())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  useEffect(() => {
    const onHash = () => setView(location.hash.includes('compare') ? 'compare' : 'work')
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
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

  // 后台自动同步。
  // 关键：推送基线必须用服务端当前 revision，不能用本地缓存值——否则一旦错过一次更新，
  // 本地 revision 与服务端错位，之后每次推送都会被 409 拒绝，形成永久失联。
  const doSync = useCallback(async (p: Pairing) => {
    if (syncLock.current) return
    // 正在处理冲突：等处理完再同步，避免远端版抢在用户裁决前被采纳
    if (resolvingRef.current) return
    syncLock.current = true
    setSyncStatus('syncing')
    try {
      const local = await listTasks()
      const base = loadBase()
      setPending(countPending(local, base))

      if (isOfflineRef.current) {
        // 离线：保留本地状态，不做任何网络请求，标记为待同步
        setSyncStatus('offline')
        return
      }

      const remote = await syncApi.pull(p.code)

      const localDirty = JSON.stringify(local) !== JSON.stringify(base)

      if (!localDirty) {
        // 本地无改动：只需确认远端有更新时拉下来
        if (remote.revision !== loadRevision()) {
          await applyRemote(remote)
        } else {
          await refresh()
        }
        saveRevision(remote.revision)
        setSyncStatus('idle')
        setPending(0)
      } else {
        // 本地有改动：以服务端当前 revision 为基线推送，冲突时自动合并重试
        // 未解决的冲突字段不得自动采纳远端值——用户还没做选择，改动不能被悄悄覆盖
        const pendingFields = new Set(conflictsRef.current.map((c) => `${c.taskId}:${c.field}`))
        const result = mergeTasks(base, local, remote.tasks, pendingFields)
        const remoteChanged = remote.revision !== loadRevision()
        // 推送用 pushTasks：冲突字段沿用远端版本，用户确认前服务端保持原样。
        // 只要还有未解决的冲突，就必须走 pushTasks——否则会用本地版覆盖服务端。
        const hasPending = result.conflicts.length > 0
        const merged = (remoteChanged || hasPending) ? result.pushTasks : local

        const out = await syncApi.pushWithRetry(
          p.code, p.token, remote.revision, merged,
          (r) => mergeTasks(base, local, r.tasks, pendingFields).pushTasks,
        )

        // 本地保留自己的版本（冲突字段），等服务端版本与用户选择
        await applyTasks(result.tasks, local)
        // 基线用 baseTasks：冲突字段保留祖先值，保证下一轮仍能检出冲突
        saveBase(result.baseTasks)
        saveRevision(out.revision)

        // 记录新冲突：与已有冲突合并持久化，用户不处理就一直挂着
        if (remoteChanged && result.conflicts.length) {
          const incoming: PendingConflict[] = result.conflicts.map((c) => ({
            id: conflictId(c.taskId, c.field),
            taskId: c.taskId,
            taskTitle: c.taskTitle,
            field: c.field,
            fieldLabel: c.fieldLabel,
            localValue: c.local,
            remoteValue: c.remote,
            detectedAt: new Date().toISOString(),
          }))
          const next = mergeConflictList(conflictsRef.current, incoming)
          conflictsRef.current = next
          saveConflicts(next)
          setConflicts(next)
          setSyncStatus('conflict')
        } else if (remoteChanged) {
          setSyncStatus('idle')
        } else {
          setSyncStatus('idle')
        }
        const remain = countPending(out.tasks, out.tasks)
        setPending(remain)
        if (wasOfflineRef.current && remain === 0) {
          // 从离线恢复并补齐同步：明确告诉用户断网期间的改动已经送出去了
          pushEvent('synced', `网络恢复，${queuedRef.current} 项离线期间的改动已自动同步`)
          queuedRef.current = 0
        }
        await refresh()
      }
      setLastSync(new Date().toLocaleTimeString('zh-CN'))
    } catch {
      setSyncStatus(isOfflineRef.current ? 'offline' : 'error')
    } finally {
      syncLock.current = false
    }
  }, [refresh])

  // 离线状态切换时：记录事件，并在恢复网络后立即尝试补同步
  useEffect(() => {
    const prev = isOfflineRef.current
    isOfflineRef.current = isOffline
    if (prev === isOffline) return
    if (isOffline) {
      wasOfflineRef.current = true
      pushEvent('local', '已断网：你的记录会保存在本机，恢复网络后自动同步')
    } else if (wasOfflineRef.current) {
      wasOfflineRef.current = false
      pushEvent('restored', '网络已恢复，正在自动补同步…')
      if (pairing) void doSync(pairing)
    }
  }, [isOffline, pushEvent, pairing, doSync])

  // 用远端任务覆盖本地（含删除本地多余项）
  const applyRemote = useCallback(async (remote: { revision: number; tasks: Task[] }) => {
    const local = await listTasks()
    await applyTasks(remote.tasks, local)
    saveBase(remote.tasks)
    saveRevision(remote.revision)
    await refresh()
  }, [refresh])

  // 写入合并后的任务集。
  // 删除规则：只有当远端携带明确墓碑（deleted=true）时才真正移除本地任务。
  // 「远端没有这条」不等于「对方删了」——可能是本地刚创建还没同步上去，因此绝不据此删除。
  const applyTasks = useCallback(async (next: Task[], local: Task[]) => {
    const tombstoned = new Set(next.filter((t) => t.deleted).map((t) => t.id))
    for (const t of next) {
      if (t.deleted) {
        await deleteTask(t.id)
      } else {
        await putTask(t)
      }
    }
    for (const t of local) {
      if (tombstoned.has(t.id)) await deleteTask(t.id)
    }
  }, [])

  useEffect(() => {
    if (!pairing) { setSyncStatus('off'); return }
    // 加入流程尚未完成时不要启动同步，避免与 handlePairJoin 的写入并发、互相覆盖
    if (joiningRef.current) return
    void doSync(pairing)
    const timer = setInterval(() => {
      if (!joiningRef.current) void doSync(pairing)
    }, 5000)
    return () => clearInterval(timer)
  }, [pairing, doSync, tasks])

  const selected = tasks.find((t) => t.id === selectedId) ?? null

  // 重新统计待同步条数，并在离线时记入离线事件
  const refreshPending = useCallback(async () => {
    const local = await listTasks()
    const n = countPending(local, loadBase())
    setPending(n)
    if (n > 0 && isOfflineRef.current) {
      queuedRef.current = n
      pushEvent('queued', `离线中：又改了 ${n} 处，已排队等待同步`)
    }
  }, [pushEvent])

  const mutate = async (next: Task) => {
    const withStamp = {
      ...next,
      updatedAt: new Date().toISOString(),
      progress: { ...next.progress, lastDevice: device, updatedAt: new Date().toISOString() },
    }
    await putTask(withStamp)
    setTasks((prev) => prev.map((t) => (t.id === withStamp.id ? withStamp : t)))
    await refreshPending()
  }

  const handleCreate = async () => {
    try {
      const t = newTask({
        title: '新学习任务',
        description: '',
        progress: emptyProgress(device),
      })
      await putTask(t)
      await refresh()
      setSelectedId(t.id)
      await refreshPending()
    } catch (e) {
      setNotice({ kind: 'err', text: `创建失败：${e instanceof Error ? e.message : '未知错误'}` })
    }
  }

  const handleDelete = async (id: string) => {
    const t = tasks.find((x) => x.id === id)
    if (!t) return
    // 打删除墓碑而非直接移除：墓碑会同步到其他设备，避免"远端少一条就误删本地"
    await putTask({ ...t, deleted: true, updatedAt: new Date().toISOString() })
    await refresh()
    await refreshPending()
    setNotice({ kind: 'ok', text: '任务已删除' })
  }

  const handlePairCreate = async () => {
    setBusy(true)
    joiningRef.current = true
    try {
      const p = await syncApi.create()
      // base 设为当前本地状态：首次同步只需推送本地已有的任务
      saveBase(await listTasks()); saveRevision(0); setConflicts([])
      savePairing(p)
      await refresh()
      setPairing(p)
      setNotice({ kind: 'ok', text: `接续码 ${p.code} 已生成，在其他设备输入它即可自动接续` })
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : '创建失败' })
    } finally {
      joiningRef.current = false
      setBusy(false)
    }
  }

  const handlePairJoin = async () => {
    const code = codeInput.trim()
    if (!/^\d{6}$/.test(code)) { setNotice({ kind: 'err', text: '请输入 6 位数字接续码' }); return }
    setBusy(true)
    joiningRef.current = true
    try {
      const p = await syncApi.join(code)
      // 加入他人空间：先拉取远端作为基线，本地独有任务会在下次同步中合并上传，不会覆盖对方
      const remote = await syncApi.pull(p.code)
      const local = await listTasks()
      const pendingFields = new Set(conflictsRef.current.map((c) => `${c.taskId}:${c.field}`))
      const merged = mergeTasks([], local, remote.tasks, pendingFields)
      await applyTasks(merged.tasks, local)
      saveBase(merged.tasks)
      saveRevision(remote.revision)
      savePairing(p)
      await refresh()
      setPairing(p)
      // 加入他人的空间时，若本地任务与远端同名字段不同，交由用户确认
      if (merged.conflicts.length) {
        const incoming: PendingConflict[] = merged.conflicts.map((c) => ({
          id: conflictId(c.taskId, c.field),
          taskId: c.taskId, taskTitle: c.taskTitle,
          field: c.field, fieldLabel: c.fieldLabel,
          localValue: c.local, remoteValue: c.remote,
          detectedAt: new Date().toISOString(),
        }))
        const next = mergeConflictList(conflictsRef.current, incoming)
        conflictsRef.current = next
        saveConflicts(next)
        setConflicts(next)
      }
      setNotice({ kind: 'ok', text: '已加入，任务正在同步' })
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : '加入失败' })
    } finally {
      joiningRef.current = false
      setBusy(false)
    }
  }

  const handleUnpair = () => {
    savePairing(null); setPairing(null); setConflicts([]); setSyncStatus('off')
    setNotice({ kind: 'ok', text: '已退出接续，任务仍保存在本机' })
  }

  // 强制推送当前本地状态：用于冲突处理——用户的选择就是最终裁决，
  // 不能再经过合并逻辑（否则冲突字段又会被远端值覆盖）。
  const forcePush = useCallback(async (p: Pairing) => {
    const local = await listTasks()
    const remote = await syncApi.pull(p.code)
    const out = await syncApi.pushWithRetry(p.code, p.token, remote.revision, local, () => local)
    saveBase(local)
    saveRevision(out.revision)
    await refresh()
  }, [refresh])

  // 用户对冲突做出选择：把选定版本写回本机，并解除该字段的锁定
  const handleResolveConflict = async (
    conflict: PendingConflict,
    choice: 'local' | 'remote' | 'custom',
    custom?: unknown,
  ) => {
    const task = await getTask(conflict.taskId)
    if (!task) return
    // 处理期间阻止常规同步介入（远端版会在推送前被自动采纳回来）。
    // 若同步正在进行则等待其结束，不能丢弃用户的操作。
    resolvingRef.current = true
    try {
      while (syncLock.current) await new Promise((r) => setTimeout(r, 60))
      syncLock.current = true
      try {
        const updated = applyChoice(task, conflict, choice, custom)
        await putTask(updated)

        // 同步基线也要更新到选定版本，否则下一轮合并还会把这次选择判成新冲突
        const base = loadBase()
        const nextBase = base.map((t) => (t.id === updated.id ? updated : t))
        if (!nextBase.some((t) => t.id === updated.id)) nextBase.push(updated)
        saveBase(nextBase)

        const next = removeConflict(conflictsRef.current, conflict.id)
        conflictsRef.current = next
        saveConflicts(next)
        setConflicts(next)
        await refresh()

        // 用户的裁决直接生效：把选定结果推给另一台设备
        if (pairing) {
          await forcePush(pairing)
        }
        setNotice({ kind: 'ok', text: `已按你的选择处理「${conflict.fieldLabel}」` })
      } finally {
        syncLock.current = false
      }
    } catch {
      setNotice({ kind: 'err', text: '处理冲突时出错，请稍后重试' })
    } finally {
      resolvingRef.current = false
    }
  }

  // "先不处理"：保留冲突，继续挂着等用户有空再决定
  const handleDismissConflict = () => {
    setNotice({ kind: 'ok', text: '这条先放着，等你有空再决定——在此之前不会被覆盖' })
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
          <div className="view-switch" role="tablist" aria-label="视图切换">
            <button
              className={view === 'work' ? 'vs-btn active' : 'vs-btn'}
              onClick={() => { location.hash = 'work'; setView('work') }}
            >
              实际界面
            </button>
            <button
              className={view === 'compare' ? 'vs-btn active' : 'vs-btn'}
              onClick={() => { location.hash = 'compare'; setView('compare') }}
            >
              三端对照
            </button>
          </div>
          <span className={`net-chip ${isOffline ? 'off' : 'on'}`}>
            {isOffline ? '○ 离线中，本地照用' : '● 在线'}
          </span>
        </div>
      </header>

      {notice && <div className={`notice ${notice.kind}`}>{notice.text}</div>}

      <section className="syncbar">
        <div className="sync-left">
          {!pairing ? (
            <>
              <span className="pair-title">开启接续后，任务会在你的设备间自动同步</span>
              <button className="btn primary small" onClick={() => void handlePairCreate()} disabled={busy}>开启接续</button>
              <span className="pair-or">已有接续码？</span>
              <input
                className="code-input" inputMode="numeric" maxLength={6} placeholder="6 位数字"
                value={codeInput} onChange={(e) => setCodeInput(e.target.value.replace(/\D/g, ''))}
              />
              <button className="btn small" onClick={() => void handlePairJoin()} disabled={busy}>加入</button>
            </>
          ) : (
            <>
              <span className="pair-title">接续码 <b>{pairing.code}</b></span>
              <button className="btn small" onClick={() => void navigator.clipboard?.writeText(pairing.code)}>复制</button>
              <span className={`sync-state ${syncStatus}`}>{syncLabel(syncStatus)}{lastSync ? ` · ${lastSync}` : ''}</span>
              {pending > 0 && <span className="pending-chip">{pending} 项待同步</span>}
              <span className="pair-hint">在其他设备输入此码即可接续</span>
              <button className="btn small danger" onClick={handleUnpair}>退出</button>
            </>
          )}
        </div>

        <div className="demo-switch">
          <span className="demo-label">演示</span>
          <label className="switch">
            <input
              type="checkbox"
              checked={simulatedOffline}
              onChange={(e) => {
                const v = e.target.checked
                setSimulatedOffline(v)
                setSimulatedOfflineState(v)
              }}
            />
            <span className="switch-track"><span className="switch-thumb" /></span>
            <span className="switch-text">模拟断网</span>
          </label>
        </div>
      </section>

      {isOffline && (
        <section className="offline-banner">
          <div className="offline-title">当前处于离线状态</div>
          <div className="offline-desc">
            你可以照常阅读 PDF、记录断点、修改任务。所有改动都保存在本机
            {pending > 0 ? `，当前有 <b>${pending}</b> 项改动排队等待同步` : ''}。
            网络恢复后会自动补上，不需要你手动操作。
          </div>
          {offlineLog.length > 0 && (
            <ul className="offline-log">
              {offlineLog.slice(0, 4).map((e) => (
                <li key={e.id} className={`log-${e.kind}`}>
                  <span className="log-time">{e.time}</span>{e.text}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <ConflictPanel
        conflicts={conflicts}
        onResolve={(c, choice, custom) => void handleResolveConflict(c, choice, custom)}
        onDismiss={() => handleDismissConflict()}
      />

      <div className={view === 'compare' ? 'layout compare-layout' : 'layout'}>
        <aside className="panel sidebar">
          <div className="panel-head">
            <span>我的任务</span>
            <button className="btn small primary" onClick={() => void handleCreate()}>＋ 新建</button>
          </div>
          {tasks.length === 0 && <p className="empty">还没有任务。点「＋ 新建」开始。</p>}
          <ul className="task-list">
            {tasks.filter((t) => !t.deleted).map((t) => (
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
          {view === 'compare' ? (
            selected ? (
              <DeviceCompare
                task={selected}
                onUseDevice={(kind) => {
                  // 跳到对应设备的实际界面：改变视口宽度即可触发响应式切换
                  const w = kind === 'phone' ? 390 : kind === 'tablet' ? 820 : 1440
                  window.open(`${location.pathname}#work`, '_blank')
                  setNotice({ kind: 'ok', text: `已在新标签页打开（建议把窗口宽度调成 ${w}px 体验${kind === 'phone' ? '手机' : kind === 'tablet' ? '平板' : '电脑'}视图）` })
                }}
              />
            ) : (
              <div className="placeholder">
                <h2>先选一个任务</h2>
                <p>左边选一个任务，就能看到它在三种设备上的样子。</p>
              </div>
            )
          ) : !selected ? (
            <div className="placeholder">
              <h2>选一个任务</h2>
              <p>左边新建或选择一个任务继续。</p>
            </div>
          ) : (
            <TaskDetail
              task={selected}
              pairing={pairing}
              notify={(kind, text) => setNotice({ kind, text })}
              onSave={(next) => { void mutate(next) }}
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
    offline: '离线中，等待恢复',
  }[s]
}

function TaskDetail({
  task, pairing, notify, onSave, onDelete,
}: {
  task: Task
  pairing: Pairing | null
  notify: (kind: 'ok' | 'err', text: string) => void
  onSave: (t: Task) => void
  onDelete: () => void
}) {
  const [draft, setDraft] = useState<Task>(task)
  const [showSteps, setShowSteps] = useState(false)
  const [reader, setReader] = useState<{ blob: Blob; name: string; materialId: string; page: number } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const taskIdRef = useRef(task.id)
  const dirtyRef = useRef(false)
  // 用 ref 镜像最新草稿：onBlur 提交时读到的一定是最新值，
  // 而不是 React 重渲染前的旧闭包（否则快速输入后立刻失焦会丢改动）。
  const draftRef = useRef(draft)

  // 切换任务时重置草稿；同一任务收到远端更新时，仅在本地没有未保存改动时才采纳，
  // 否则会覆盖用户正在输入的内容。
  useEffect(() => {
    if (taskIdRef.current !== task.id) {
      taskIdRef.current = task.id
      dirtyRef.current = false
      draftRef.current = task
      setDraft(task)
      return
    }
    if (!dirtyRef.current) {
      draftRef.current = task
      setDraft(task)
    }
  }, [task])

  const set = <K extends keyof Task>(key: K, value: Task[K]) => {
    dirtyRef.current = true
    // 同步更新 ref，保证紧随其后的失焦提交能读到最新值
    const next = { ...draftRef.current, [key]: value }
    draftRef.current = next
    setDraft(next)
  }

  // 保存草稿：写入本机并清除脏标记
  const commit = (t: Task) => {
    dirtyRef.current = false
    draftRef.current = t
    onSave(t)
  }

  // 失焦提交：始终以 ref 中的最新草稿为准，避免旧闭包丢改动
  const commitLatest = () => {
    if (dirtyRef.current) commit(draftRef.current)
  }

  // 即时保存：输入过程中就落库（节流），避免用户改完直接切走导致丢失。
  // 用于描述、断点备注这类"边写边存"的长文本。
  const saveTimer = useRef<number | null>(null)
  const saveSoon = () => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null
      if (dirtyRef.current) commit(draftRef.current)
    }, 300)
  }
  useEffect(() => () => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
  }, [])

  // 导入本地 PDF：存进 IndexedDB；若已开启接续，同时上传到接续空间供其他设备取用
  const importPdf = async (file: File | undefined) => {
    if (!file) return
    try {
      const fileId = crypto.randomUUID()
      const fp = await fingerprint(file)
      await putFile({
        id: fileId, name: file.name, type: file.type, size: file.size,
        blob: file, addedAt: new Date().toISOString(),
      })
      const m: Material = {
        id: crypto.randomUUID(), kind: 'pdf', name: file.name,
        locator: { page: 1 }, fingerprint: fp, fileId,
      }
      const next = [...draftRef.current.materials, m]
      set('materials', next)
      commit({ ...draftRef.current, materials: next })

      // 上传文件本体，让其他设备也能打开同一份材料
      if (pairing) {
        try {
          await syncApi.putFile(pairing.code, pairing.token, fp, file.name, file.type, file)
        } catch {
          notify('err', '材料已保存，但未能上传到接续空间（其他设备可能无法打开）')
        }
      }
    } catch {
      // 文件过大或存储失败时，退化为只记文件名
      const m: Material = {
        id: crypto.randomUUID(), kind: 'pdf', name: file.name,
        locator: { page: 1 }, fingerprint: '',
      }
      const next = [...draftRef.current.materials, m]
      set('materials', next)
      commit({ ...draftRef.current, materials: next })
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  // 打开材料：本地有文件直接读；本地没有则从接续空间自动下载
  const openMaterial = async (m: Material) => {
    if (m.kind !== 'pdf') return
    let blob: Blob | undefined
    if (m.fileId) {
      const stored = await getFile(m.fileId)
      if (stored) blob = stored.blob
    }
    if (!blob && m.fingerprint && pairing) {
      try {
        const remote = await syncApi.getFile(pairing.code, m.fingerprint)
        blob = base64ToBlob(remote.data, remote.type)
        if (m.fileId) {
          await putFile({
            id: m.fileId, name: remote.name, type: remote.type,
            size: remote.size, blob, addedAt: new Date().toISOString(),
          })
        }
      } catch {
        notify('err', '该材料尚未同步到接续空间，请先在有文件的设备上打开一次')
        return
      }
    }
    if (!blob) {
      notify('err', '本地没有这份材料，请重新导入')
      return
    }
    setReader({
      blob, name: m.name, materialId: m.id, page: m.locator.page ?? 1,
    })
  }

  // 阅读器翻页：自动回写材料页码与任务锚点（零输入的进度快照）
  const onPageChange = async (page: number) => {
    if (!reader) return
    const nextMaterials = draftRef.current.materials.map((m) =>
      m.id === reader.materialId ? { ...m, locator: { ...m.locator, page } } : m,
    )
    set('materials', nextMaterials)
    commit({
      ...draftRef.current,
      materials: nextMaterials,
      progress: {
        ...draft.progress,
        anchor: { materialId: reader.materialId, page },
        updatedAt: new Date().toISOString(),
      },
    })
  }

  const removeMaterial = async (m: Material) => {
    const next = draftRef.current.materials.filter((x) => x.id !== m.id)
    set('materials', next)
    commit({ ...draftRef.current, materials: next })
    if (m.fileId) await deleteFile(m.fileId)
  }

  return (
    <div className="detail">
      <div className="detail-head">
        <div className="grow">
          <input
            className="title-input"
            value={draft.title}
            onChange={(e) => set('title', e.target.value)}
            onBlur={() => commitLatest()}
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
          onChange={(e) => { set('description', e.target.value); saveSoon() }}
          onBlur={() => commitLatest()}
          placeholder="一句话说清这项任务是做什么的，方便你想起它"
          rows={2}
        />
      </section>

      <section className="block">
        <div className="block-head">
          <label className="block-label">材料</label>
          <button className="btn small" onClick={() => fileInputRef.current?.click()}>＋ 导入 PDF</button>
          <input
            ref={fileInputRef} type="file" accept="application/pdf,.pdf" hidden
            onChange={(e) => void importPdf(e.target.files?.[0])}
          />
        </div>
        <p className="hint-line">点 PDF 直接打开并跳到你上次读到的页；翻页会自动记下断点。</p>
        {draft.materials.length === 0 && (
          <p className="empty small">还没有材料。导入一份 PDF，或手填一条材料名。</p>
        )}
        <ul className="material-list">
          {draft.materials.map((m) => (
            <li key={m.id}>
              {m.kind === 'pdf' && m.fileId ? (
                <button className="material-open" onClick={() => void openMaterial(m)} title="打开并跳到上次读到的页">
                  <span className="material-name">{m.name || '未命名.pdf'}</span>
                  <span className="material-page">第 {m.locator.page ?? 1} 页</span>
                </button>
              ) : (
                <>
                  <input
                    value={m.name}
                    onChange={(e) => {
                      const next = [...draftRef.current.materials]
                      next[next.findIndex((x) => x.id === m.id)] = {
                        ...m, name: e.target.value, kind: inferMaterialKind(e.target.value),
                      }
                      set('materials', next)
                    }}
                    onBlur={() => commitLatest()}
                    placeholder="材料名，如 机器学习导论.pdf"
                  />
                  <span className="kind-tag">{m.kind}</span>
                  <span className="locator">第 {m.locator.page ?? 1} 页</span>
                </>
              )}
              <button className="icon-btn" onClick={() => void removeMaterial(m)} aria-label="移除材料">×</button>
            </li>
          ))}
        </ul>
      </section>

      <section className="block">
        <label className="block-label">断点备注</label>
        <textarea
          value={draft.progress.note}
          onChange={(e) => { set('progress', { ...draftRef.current.progress, note: e.target.value }); saveSoon() }}
          onBlur={() => commitLatest()}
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

      {reader && (
        <PdfReader
          blob={reader.blob}
          fileName={reader.name}
          startPage={reader.page}
          onPageChange={(p) => void onPageChange(p)}
          onClose={() => setReader(null)}
        />
      )}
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
