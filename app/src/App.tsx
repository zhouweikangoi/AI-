import { useCallback, useEffect, useRef, useState } from 'react'
import type { DeviceKind, Task } from './types'
import { emptyProgress, newTask } from './types'
import { deleteTask, getTask, listTasks, putTask } from './db'
import { mergeTasks } from './merge'
import ConflictPanel from './ConflictPanel'
import DeviceCompare from './DeviceCompare'
import TaskDetail from './TaskDetail'
import {
  applyChoice, conflictId, loadConflicts, mergeConflictList,
  removeConflict, saveConflicts, type PendingConflict,
} from './conflicts'
import {
  countPending, hasLocalChanges, loadBase, loadPairing, loadRevision,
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
  // 本地写入纪元：每次用户保存 +1。同步轮次读到旧纪元时丢弃回写，避免覆盖新改动。
  const localEpoch = useRef(0)
  // 本地存储写入串行化：用户保存与同步回写按顺序落库，不会互相穿插覆盖。
  const writeChain = useRef<Promise<unknown>>(Promise.resolve())
  const serializedWrites = useCallback((fn: () => Promise<void>): Promise<void> => {
    const run = writeChain.current.then(fn, fn)
    writeChain.current = run.then(() => undefined, () => undefined)
    return run
  }, [])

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
    let retry = false
    try {
      const local = await listTasks()
      // 记录读取本地快照时的写入纪元：网络往返期间若本地又保存了新改动，
      // 本轮结果基于旧快照，绝不能拿它回写本地（会覆盖用户刚存下的改动），
      // 丢弃后立即重跑下一轮。
      const epochAtStart = localEpoch.current
      const base = loadBase()
      setPending(countPending(local, base))

      if (isOfflineRef.current) {
        // 离线：保留本地状态，不做任何网络请求，标记为待同步
        setSyncStatus('offline')
        return
      }

      const remote = await syncApi.pull(p.code)
      if (localEpoch.current !== epochAtStart) {
        retry = true
        return
      }

      const localDirty = hasLocalChanges(local, base)

      if (!localDirty) {
        // 本地无改动：只在远端确有更新时拉下来。
        // 注意不能在「远端也没变」时无条件 refresh——那会生成全新的 tasks 引用，
        // 触发本文件的同步 effect 再次进入 doSync，形成空转的同步风暴，
        // 还可能用旧的读取结果覆盖用户刚提交的改动。
        if (remote.revision !== loadRevision()) {
          let stale = false
          await serializedWrites(async () => {
            if (localEpoch.current !== epochAtStart) { stale = true; return }
            await applyRemote(remote)
          })
          if (stale) { retry = true; return }
        } else {
          saveRevision(remote.revision)
        }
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

        // 推送期间本地又变了：本轮不能用旧快照回写本地任务（会覆盖刚存下的改动），
        // 但服务端已经收下了这次推送——基线与 revision 必须同步推进到「刚推上去的版本」，
        // 否则下一轮会把这次自己推上去的远端版本误判成「对方改的」，凭空冒出冲突。
        let stale = localEpoch.current !== epochAtStart
        await serializedWrites(async () => {
          if (localEpoch.current !== epochAtStart) stale = true
          if (stale) {
            // 基线用 baseTasks：冲突字段保留祖先值，保证下一轮仍能检出冲突
            saveBase(result.baseTasks)
            saveRevision(out.revision)
            return
          }
          // 本地保留自己的版本（冲突字段），等服务端版本与用户选择
          await applyTasks(result.tasks, local)
          saveBase(result.baseTasks)
          saveRevision(out.revision)
        })
        if (stale) { retry = true; return }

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
      if (retry) {
        window.setTimeout(() => {
          if (!syncLock.current && !isOfflineRef.current) void doSync(p)
        }, 100)
      }
    }
  }, [refresh])

  // 本地保存后尽快安排一次同步（合并节流）。
  // 不再把 tasks 放进同步 effect 的依赖：同步回写会刷新任务列表，
  // 若据此再次触发同步，一旦某轮出现内容不一致就会形成满速空转的同步风暴。
  const syncSoonRef = useRef<number | null>(null)
  const scheduleSync = useCallback((p: Pairing) => {
    if (syncSoonRef.current !== null) return
    syncSoonRef.current = window.setTimeout(() => {
      syncSoonRef.current = null
      if (!isOfflineRef.current) void doSync(p)
    }, 300)
  }, [doSync])
  useEffect(() => () => {
    if (syncSoonRef.current !== null) window.clearTimeout(syncSoonRef.current)
  }, [])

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
  }, [pairing, doSync])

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
    // 同步给纪元加一：正在进行的同步轮次看到纪元变化就会放弃回写旧快照
    localEpoch.current += 1
    await serializedWrites(async () => {
      await putTask(withStamp)
    })
    setTasks((prev) => prev.map((t) => (t.id === withStamp.id ? withStamp : t)))
    await refreshPending()
    if (pairing) scheduleSync(pairing)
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
      if (pairing) scheduleSync(pairing)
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
    if (pairing) scheduleSync(pairing)
  }

  const handlePairCreate = async () => {
    setBusy(true)
    joiningRef.current = true
    try {
      const p = await syncApi.create()
      // 基线设为空集：当前本地已有的任务都视为「待推送的新增」，首次同步全部推到新空间
      saveBase([]); saveRevision(0); setConflicts([])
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
            {pending > 0 && <>，当前有 <b>{pending}</b> 项改动排队等待同步</>}。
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
