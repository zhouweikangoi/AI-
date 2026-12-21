import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import type { DeviceKind, Task } from './types'
import { DEVICE_LABEL, dueInfo, emptyProgress, newTask } from './types'
import { DEVICE_CAPABILITIES, deviceOverrideFromSearch } from './deviceModes'
import { deleteTask, getFile, getTask, listTasks, putTask } from './db'
import { mergeTasks } from './merge'
import { copyText, uuid } from './platform'
import ConflictPanel from './ConflictPanel'
import DeviceCompare from './DeviceCompare'
import TaskDetail from './TaskDetail'
import {
  applyChoice, conflictId, loadConflicts, mergeConflictList,
  removeConflict, saveConflicts, type PendingConflict,
} from './conflicts'
import {
  countPending, hasLocalChanges, isUploaded, loadBase, loadPairing, loadRevision,
  markUploaded, saveBase, savePairing, saveRevision, setSimulatedOffline, syncApi, type Pairing,
} from './sync'

type Notice = { kind: 'ok' | 'err'; text: string } | null
type SyncStatus = 'off' | 'idle' | 'syncing' | 'error' | 'conflict' | 'offline'

/** 首次建任务时提示「换设备要先开接续」，只提示一次 */
const JIXU_HINT_KEY = 'continuity.hint.pairing'

/** 离线事件：记录断网期间发生了什么、恢复后怎么处理（只在离线条里留最近 1 条） */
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
  const [viewportDevice, setViewportDevice] = useState<DeviceKind>(detectDevice)
  const [deviceOverride, setDeviceOverride] = useState<DeviceKind | null>(() => deviceOverrideFromSearch(location.search))
  const device = deviceOverride ?? viewportDevice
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
  // 视图模式：实际界面 / 三端对照。用 hash 记录，方便另开标签页对照。
  const [view, setView] = useState<'work' | 'compare'>(() =>
    location.hash.includes('compare') ? 'compare' : 'work')
  const [pending, setPending] = useState(0)
  const [offlineLog, setOfflineLog] = useState<OfflineEvent[]>([])
  const [pairOpen, setPairOpen] = useState(false)
  // 刚建好的任务：让标题输入框自动获得焦点
  const [autoFocusId, setAutoFocusId] = useState<string | null>(null)
  // 任务列表检索
  const [keyword, setKeyword] = useState('')
  const statusBtnRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const openPairRef = useRef<HTMLButtonElement>(null)
  const copyCodeRef = useRef<HTMLButtonElement>(null)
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
      { id: uuid(), time: new Date().toLocaleTimeString('zh-CN'), kind, text },
      ...prev,
    ].slice(0, 4))
  }, [])

  const refresh = useCallback(async () => {
    const all = await listTasks()
    setTasks(all)
    setSelectedId((cur) => (cur && all.some((t) => t.id === cur) ? cur : (all.find((t) => !t.deleted)?.id ?? null)))
  }, [])

  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    const onResize = () => setViewportDevice(detectDevice())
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

  /* ---------- 接续浮层：开合 / Esc / 点外部 / 焦点管理 ---------- */
  const closePair = useCallback((focusBack = false) => {
    setPairOpen(false)
    if (focusBack) window.requestAnimationFrame(() => statusBtnRef.current?.focus())
  }, [])

  useEffect(() => {
    if (!pairOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        closePair(true)
      }
    }
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null
      if (!t) return
      if (popRef.current?.contains(t)) return
      if (statusBtnRef.current?.contains(t)) return
      setPairOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onDown)
    }
  }, [pairOpen, closePair])

  // 打开时焦点落第一项：未开启 → 开启接续；已开启 → 复制
  useEffect(() => {
    if (!pairOpen) return
    const target = pairing ? copyCodeRef.current : openPairRef.current
    target?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairOpen])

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
          pushEvent('synced', `已补传 ${queuedRef.current} 项`)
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
      pushEvent('local', '已离线，改动存本机')
    } else if (wasOfflineRef.current) {
      wasOfflineRef.current = false
      pushEvent('restored', '网络回来了，正在补同步')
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

  const liveTasks = tasks.filter((t) => !t.deleted)
  const kw = keyword.trim().toLowerCase()
  const shownTasks = kw
    ? liveTasks.filter((t) =>
      `${t.title} ${t.course ?? ''} ${t.progress.note} ${t.description}`.toLowerCase().includes(kw))
    : liveTasks
  // 按课程分组：有课程的排前面，未分类收在最后；组内保持最近编辑优先
  const taskGroups: { course: string; tasks: Task[] }[] = []
  for (const t of shownTasks) {
    const course = (t.course ?? '').trim() || '未分类'
    const group = taskGroups.find((g) => g.course === course)
    if (group) group.tasks.push(t)
    else taskGroups.push({ course, tasks: [t] })
  }
  taskGroups.sort((a, b) => Number(a.course === '未分类') - Number(b.course === '未分类'))
  const courseOptions = [...new Set(liveTasks.map((t) => (t.course ?? '').trim()).filter(Boolean))].sort()
  // 只要有人填了课程就显示分组头；全是未分类时不显示，列表保持干净
  const showGroupHeads = taskGroups.some((g) => g.course !== '未分类')

  // 光标只落到刚建的那条任务上，切走之后不再抢焦点
  useEffect(() => {
    if (autoFocusId && selectedId !== autoFocusId) setAutoFocusId(null)
  }, [selectedId, autoFocusId])

  // 重新统计待同步条数，并在离线时记入离线事件
  const refreshPending = useCallback(async () => {
    const local = await listTasks()
    const n = countPending(local, loadBase())
    setPending(n)
    if (n > 0 && isOfflineRef.current) {
      queuedRef.current = n
      pushEvent('queued', `离线中 · ${n} 项待同步`)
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
      // 新建后光标直接落到任务名，省掉「再点一次输入框」这一步
      setAutoFocusId(t.id)
      await refreshPending()
      if (pairing) scheduleSync(pairing)
      else if (!localStorage.getItem(JIXU_HINT_KEY)) {
        // 首次建任务时提一次：想换设备接着做，得先开接续
        localStorage.setItem(JIXU_HINT_KEY, '1')
        setNotice({ kind: 'ok', text: '想换设备接着做？点右上角「未开启接续」开启' })
      }
    } catch (e) {
      setNotice({ kind: 'err', text: `没建成任务：${e instanceof Error ? e.message : '未知错误'}` })
    }
  }

  const handleDelete = async (id: string) => {
    const t = tasks.find((x) => x.id === id)
    if (!t) return
    // 打删除墓碑而非直接移除：墓碑会同步到其他设备，避免"远端少一条就误删本地"
    await putTask({ ...t, deleted: true, updatedAt: new Date().toISOString() })
    await refresh()
    await refreshPending()
    if (pairing) scheduleSync(pairing)
  }

  /**
   * 补传本地材料本体：材料只在导入那一刻上传，先导入后开启接续的场景下，
   * 另一台设备拿到的是「有材料但没有文件」。开启/加入接续后统一补一次。
   */
  const backfillFiles = useCallback(async (p: Pairing) => {
    const all = await listTasks()
    for (const t of all) {
      for (const m of t.materials ?? []) {
        if (!m.fileId || !m.fingerprint) continue
        if (isUploaded(p.code, m.fingerprint)) continue
        try {
          const stored = await getFile(m.fileId)
          if (!stored) continue
          // 服务端按内容哈希去重，重复上传不会产生多余副本
          await syncApi.putFile(p.code, p.token, m.fingerprint, stored.name, stored.type, stored.blob)
          markUploaded(p.code, m.fingerprint)
        } catch { /* 单个文件失败不影响其他材料，下次打开任务页会再试 */ }
      }
    }
  }, [])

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
      setNotice({ kind: 'ok', text: `接续码 ${p.code}` })
      void backfillFiles(p)
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : '建不了接续' })
    } finally {
      joiningRef.current = false
      setBusy(false)
    }
  }

  const handlePairJoin = async (rawCode?: string) => {
    const code = (rawCode ?? codeInput).trim()
    if (!/^\d{6}$/.test(code)) { setNotice({ kind: 'err', text: '接续码是 6 位数字' }); return }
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
      setNotice({ kind: 'ok', text: '已加入，正在同步' })
      void backfillFiles(p)
    } catch (e) {
      setNotice({ kind: 'err', text: e instanceof Error ? e.message : '加入失败' })
    } finally {
      joiningRef.current = false
      setBusy(false)
    }
  }

  const handleUnpair = () => {
    savePairing(null); setPairing(null); setConflicts([]); setSyncStatus('off')
    setNotice({ kind: 'ok', text: '已退出接续' })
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
        setNotice({ kind: 'ok', text: '已按你的选择改好' })
      } finally {
        syncLock.current = false
      }
    } catch {
      setNotice({ kind: 'err', text: '没保存上，再试一次' })
    } finally {
      resolvingRef.current = false
    }
  }

  // "先不处理"：保留冲突，继续挂着等用户有空再决定
  const handleDismissConflict = () => {
    setNotice({ kind: 'ok', text: '先放着，不会被覆盖' })
  }

  const copyPairCode = async () => {
    if (!pairing) return
    const r = await copyText(pairing.code)
    setNotice(r === 'ok'
      ? { kind: 'ok', text: '接续码已复制' }
      : { kind: 'err', text: '这个浏览器不让写剪贴板，请手动记下接续码' })
  }

  /** 加入链接：手机点一下就能加入，不用逐位输入 6 位码 */
  const copyJoinLink = async () => {
    if (!pairing) return
    const url = new URL(location.href)
    url.search = ''
    url.hash = ''
    url.searchParams.set('join', pairing.code)
    const r = await copyText(url.toString())
    setNotice(r === 'ok'
      ? { kind: 'ok', text: '加入链接已复制，发给另一台设备打开即可' }
      : { kind: 'err', text: '复制失败，请手动输入接续码' })
  }

  // 从分享链接进入（?join=123456）：自动加入，省掉手输接续码
  const urlJoinRef = useRef(false)
  useEffect(() => {
    if (urlJoinRef.current || pairing) return
    const code = new URLSearchParams(location.search).get('join') ?? ''
    if (!/^\d{6}$/.test(code)) return
    urlJoinRef.current = true
    setCodeInput(code)
    void handlePairJoin(code)
    const cleaned = new URL(location.href)
    cleaned.searchParams.delete('join')
    history.replaceState(null, '', cleaned)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairing])

  // 三端对照不是只能看的示意图：「在手机上打开」会切到真实界面并启用对应能力裁剪。
  // ?device=... 让演示可复现、可分享，也便于端到端测试直接进入指定端。
  const useDeviceMode = (kind: DeviceKind | null) => {
    setDeviceOverride(kind)
    setView('work')
    const url = new URL(location.href)
    if (kind) url.searchParams.set('device', kind)
    else url.searchParams.delete('device')
    url.hash = 'work'
    history.replaceState(null, '', url)
    window.scrollTo({ top: 0 })
  }

  const statusText = statusTextOf(syncStatus, pairing, pending, conflicts.length)
  const statusTone = statusToneOf(syncStatus, pairing, pending, conflicts.length)

  return (
    <div className={view === 'work' ? `app device-${device}` : 'app'} data-device={view === 'work' ? device : 'compare'}>
      <header className="topbar">
        <div className="brand" aria-label="继续：换设备接着做，不用重新找" title="换设备接着做，不用重新找">
          <span className="brand-mark" aria-hidden="true">继</span>
          <h1>继续</h1>
        </div>
        <div className="header-right">
          <button
            ref={statusBtnRef}
            type="button"
            className={`status-btn ${statusTone}`}
            aria-haspopup="dialog"
            aria-expanded={pairOpen}
            aria-label={`接续：${statusText}`}
            onClick={() => setPairOpen((v) => !v)}
          >
            <span className="status-dot" aria-hidden="true" />
            <span>{statusText}</span>
          </button>
        </div>
      </header>

      <div
        ref={popRef}
        className={pairOpen ? 'pairing-pop is-open' : 'pairing-pop'}
        role="dialog"
        aria-label="接续"
      >
          <div className="pair-head">
            <span className="pair-head-title">换设备接着做</span>
            <button type="button" className="icon-btn" onClick={() => closePair(true)} aria-label="关闭">×</button>
          </div>

          <div className={pairing ? 'pair-branch is-hidden' : 'pair-branch'}>
            <button ref={openPairRef} type="button" className="btn primary" onClick={() => void handlePairCreate()} disabled={busy}>
              开启接续
            </button>
            <div className="pair-divider" />
            <div className="pair-join-row">
              <input
                className="code-input"
                inputMode="numeric"
                maxLength={6}
                placeholder="6 位接续码"
                aria-label="接续码"
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value.replace(/\D/g, ''))}
                onKeyDown={(e) => { if (e.key === 'Enter') void handlePairJoin() }}
              />
              <button type="button" className="btn" onClick={() => void handlePairJoin()} disabled={busy}>加入</button>
            </div>
          </div>

          <div className={pairing ? 'pair-branch' : 'pair-branch is-hidden'}>
            <div className="pair-code-row">
              <span className="pair-title">接续码 <b>{pairing?.code ?? ''}</b></span>
              <button ref={copyCodeRef} type="button" className="btn small ghost" onClick={() => void copyPairCode()}>复制</button>
              <button type="button" className="btn small ghost" onClick={() => void copyJoinLink()}>复制加入链接</button>
            </div>
            <div className="pair-sync-row">
              <span className={`sync-state ${syncStatus}`}>
                {syncLabel(syncStatus)}{pairing && lastSync ? ` · ${lastSync}` : ''}
              </span>
              <span className={pending > 0 ? 'pending-chip' : 'pending-chip is-zero'}>{pending} 项待同步</span>
            </div>
            <div className="pair-exit-row">
              <button type="button" className="btn small ghost danger" onClick={handleUnpair}>退出接续</button>
            </div>
          </div>

          <div className="pair-foot">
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
      </div>

      {notice && (
        <div
          className={notice.kind === 'err' ? 'notice err' : 'notice ok'}
          role={notice.kind === 'err' ? 'alert' : 'status'}
          onClick={() => setNotice(null)}
        >
          {notice.text}
        </div>
      )}

      <section className={isOffline ? 'offline-banner' : 'offline-banner is-hidden'} aria-live="polite">
        <span className="offline-title">
          离线中，改动已存本机{pending > 0 ? `（${pending} 项待同步）` : ''}
        </span>
        <span className="offline-desc" />
        <ul className="offline-log">
          {offlineLog.slice(0, 1).map((e) => (
            <li key={e.id} className={`log-${e.kind}`}>
              <span className="log-time">{e.time}</span>{e.text}
            </li>
          ))}
        </ul>
      </section>

      <ConflictPanel
        conflicts={conflicts}
        onResolve={(c, choice, custom) => void handleResolveConflict(c, choice, custom)}
        onDismiss={() => handleDismissConflict()}
      />

      <div className={view === 'compare' ? 'layout compare-layout' : 'layout'}>
        <aside className="panel sidebar">
          <div className="panel-head">
            <span>我的任务{liveTasks.length > 0 ? `（${liveTasks.length}）` : ''}</span>
            <button type="button" className="btn small" onClick={() => void handleCreate()}>新建</button>
          </div>
          {liveTasks.length > 1 && (
            <div className="task-search">
              <input
                type="search"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜任务名 / 备注"
                aria-label="搜索任务"
              />
            </div>
          )}
          {liveTasks.length === 0 && <p className="empty small" style={{ padding: '10px 14px' }}>还没有任务</p>}
          {liveTasks.length > 0 && shownTasks.length === 0 && (
            <p className="empty small" style={{ padding: '10px 14px' }}>没有匹配的任务</p>
          )}
          <ul className="task-list">
            {taskGroups.map((g) => (
              <Fragment key={g.course}>
                {showGroupHeads && (
                  <li className="task-group-head">
                    <span>{g.course}</span>
                    <span className="task-group-count">{g.tasks.length}</span>
                  </li>
                )}
                {g.tasks.map((t) => {
                  const due = dueInfo(t.dueAt)
                  return (
                    <li
                      key={t.id}
                      className={t.id === selectedId ? 'task-item active' : 'task-item'}
                      role="button"
                      tabIndex={0}
                      aria-pressed={t.id === selectedId}
                      onClick={() => setSelectedId(t.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          setSelectedId(t.id)
                        }
                      }}
                    >
                      <div className="task-line">
                        <div className="task-title">{t.title || '未命名任务'}</div>
                        {due && (
                          <span className={`task-due ${due.tone}`} title={`截止 ${t.dueAt}`}>{due.short}</span>
                        )}
                      </div>
                      {t.progress.note && <div className="task-note">{t.progress.note}</div>}
                    </li>
                  )
                })}
              </Fragment>
            ))}
          </ul>
        </aside>

        <main className="panel main">
          {view === 'compare' ? (
            selected ? (
              <DeviceCompare
                task={selected}
                onUseDevice={(kind) => {
                  useDeviceMode(kind)
                }}
              />
            ) : (
              <div className="placeholder">
                <h2>先选一个任务</h2>
              </div>
            )
          ) : !selected ? (
            <div className="placeholder">
              <h2>开始第一个任务</h2>
              <p className="empty small">把要读的 PDF、要听的录音放进来，换设备也能接着做</p>
              <button type="button" className="btn primary" onClick={() => void handleCreate()}>新建学习任务</button>
            </div>
          ) : (
            <TaskDetail
              task={selected}
              device={device}
              pairing={pairing}
              autoFocusTitle={autoFocusId === selected.id}
              courseOptions={courseOptions}
              demotePrimary={conflicts.length > 0 || pairOpen}
              notify={(kind, text) => setNotice({ kind, text })}
              onSave={(next) => { void mutate(next) }}
              onDelete={() => void handleDelete(selected.id)}
            />
          )}
        </main>
      </div>

      <footer className="footer">
        <span className="footer-brand">继续 · 本地优先</span>
        <div className="footer-actions">
          {deviceOverride && (
            <>
              <span className="device-mode-note" role="status">
                {DEVICE_LABEL[device]}模式 · {DEVICE_CAPABILITIES[device].tagline}
              </span>
              <button
                type="button"
                className="vs-btn"
                onClick={() => useDeviceMode(null)}
              >
                自动适配
              </button>
            </>
          )}
          <button
            type="button"
            className={view === 'work' ? 'vs-btn active' : 'vs-btn'}
            onClick={() => {
              location.hash = 'work'
              setView('work')
              window.scrollTo({ top: 0 })
            }}
          >
            实际界面
          </button>
          <button
            type="button"
            className={view === 'compare' ? 'vs-btn active' : 'vs-btn'}
            onClick={() => {
              location.hash = 'compare'
              setView('compare')
              window.scrollTo({ top: 0 })
            }}
          >
            三端对照
          </button>
        </div>
      </footer>
    </div>
  )
}

function syncLabel(s: SyncStatus): string {
  return {
    off: '未开启接续', idle: '已同步', syncing: '同步中…',
    error: '同步失败', conflict: '有冲突待确认', offline: '离线中',
  }[s]
}

function statusTextOf(s: SyncStatus, pairing: Pairing | null, pending: number, conflicts: number): string {
  if (!pairing) return '未开启接续'
  if (conflicts > 0) return `${conflicts} 条等你决定`
  switch (s) {
    case 'idle': return pending > 0 ? `待同步 ${pending}` : '已同步'
    case 'syncing': return '同步中…'
    case 'offline': return pending > 0 ? `离线 · ${pending} 项待同步` : '离线'
    case 'error': return '同步失败'
    default: return '已同步'
  }
}

function statusToneOf(s: SyncStatus, pairing: Pairing | null, pending: number, conflicts: number): string {
  if (!pairing) return 'off'
  if (conflicts > 0) return 'wait'
  if (s === 'error') return 'danger'
  if (s === 'syncing') return 'syncing'
  if (s === 'offline' || (s === 'idle' && pending > 0)) return 'wait'
  return 'ok'
}
