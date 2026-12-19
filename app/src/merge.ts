import type { Task } from './types'

export interface ConflictItem {
  taskId: string
  taskTitle: string
  field: string
  fieldLabel: string
  local: unknown
  remote: unknown
}

export interface MergeResult {
  /** 合并后写入本地的任务集：冲突字段保留本地版本，供用户对比与选择 */
  tasks: Task[]
  /** 实际推送到服务端的任务集：冲突字段沿用远端版本，避免未确认就单方面覆盖 */
  pushTasks: Task[]
  /** 下次同步的基线：冲突字段保留原始祖先值，使冲突能被持续检出 */
  baseTasks: Task[]
  conflicts: ConflictItem[]
  acceptedRemote: number
}

const FIELD_LABEL: Record<string, string> = {
  title: '任务名', description: '描述',
  materials: '材料', questions: '疑问', nextSteps: '下一步', progress: '进度快照',
}

function changed(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) !== JSON.stringify(b)
}

/**
 * 三方合并：以 base（上次同步的共同祖先）为基准，判断每个字段被本地/远端哪一方改过。
 * - 只有一方改 → 自动采纳
 * - 两端都改且不一致 → 记为冲突，**保留本地版本**，交由用户人工确认
 *
 * @param pendingFields 已存在但用户尚未处理的冲突字段（形如 "taskId:field"）。
 *   这些字段即使检测到远端更新，也不得自动采纳远端值，
 *   否则用户还没做选择，改动就被悄悄覆盖了。
 */
export function mergeTasks(
  base: Task[],
  local: Task[],
  remote: Task[],
  pendingFields: Set<string> = new Set(),
): MergeResult {
  const baseMap = new Map(base.map((t) => [t.id, t]))
  const localMap = new Map(local.map((t) => [t.id, t]))
  const remoteMap = new Map(remote.map((t) => [t.id, t]))
  const ids = new Set([...localMap.keys(), ...remoteMap.keys()])

  const tasks: Task[] = []
  const pushTasks: Task[] = []
  const baseTasks: Task[] = []
  const conflicts: ConflictItem[] = []
  let acceptedRemote = 0

  for (const id of ids) {
    const l = localMap.get(id)
    const r = remoteMap.get(id)
    const b = baseMap.get(id)

    // 远端新增，本地没有 → 直接采纳
    if (!l && r) { tasks.push(r); pushTasks.push(r); baseTasks.push(r); acceptedRemote++; continue }
    // 本地新增，远端没有 → 保留本地
    if (l && !r) { tasks.push(l); pushTasks.push(l); baseTasks.push(l); continue }
    if (!l || !r) continue

    // 两端都有：逐字段三方合并
    const merged: Task = { ...l }
    // 推送版本：冲突字段沿用远端值，使服务端在用户确认前保持原样
    const toPush: Task = { ...l }
    // 基线版本：冲突字段保留原始祖先值。否则基线会被推成其中一方，
    // 下一轮合并就误判为「只有一方改过」，把另一方静默推上去。
    const toBase: Task = { ...l }

    // 删除优先：任一端打了墓碑，合并结果就是墓碑（删除是显式意图，不能被编辑覆盖）
    if (l.deleted || r.deleted) {
      merged.deleted = true
      merged.updatedAt = new Date().toISOString()
      toPush.deleted = true
      toBase.deleted = true
      tasks.push(merged)
      pushTasks.push(toPush)
      baseTasks.push(toBase)
      continue
    }

    const fields: (keyof Task)[] = [
      'title', 'description',
      'materials', 'questions', 'nextSteps',
    ]
    for (const f of fields) {
      const lv = l[f]
      const rv = r[f]
      const bv = b ? b[f] : undefined
      const localChanged = changed(lv, bv)
      const remoteChanged = changed(rv, bv)
      const pending = pendingFields.has(`${id}:${f}`)

      if (!localChanged && remoteChanged) {
        if (pending) {
          // 该字段有未处理的冲突：本地保留自己的版本，服务端也保持原样，等用户决定
          conflicts.push({
            taskId: id, taskTitle: l.title, field: f,
            fieldLabel: FIELD_LABEL[f] ?? String(f), local: lv, remote: rv,
          })
          // 服务端沿用远端值，基线沿用祖先值，两者都不能被本地版顶掉
          ;(toPush as unknown as Record<string, unknown>)[f] = rv
          if (b) {
            ;(toBase as unknown as Record<string, unknown>)[f] = bv
          } else {
            ;(toBase as unknown as Record<string, unknown>)[f] = rv
          }
        } else {
          ;(merged as unknown as Record<string, unknown>)[f] = rv
          ;(toPush as unknown as Record<string, unknown>)[f] = rv
          ;(toBase as unknown as Record<string, unknown>)[f] = rv
          acceptedRemote++
        }
      } else if (localChanged && remoteChanged && changed(lv, rv)) {
        // 两端都改且不同 → 冲突。本地保留自己的版本，推送时沿用远端版本，
        // 这样在用户做出选择之前，服务端不会被任何一方单方面覆盖。
        conflicts.push({
          taskId: id, taskTitle: l.title, field: f,
          fieldLabel: FIELD_LABEL[f] ?? String(f), local: lv, remote: rv,
        })
        ;(toPush as unknown as Record<string, unknown>)[f] = rv
        // 基线保留祖先值，让下一轮仍能检出这次冲突
        if (b) {
          ;(toBase as unknown as Record<string, unknown>)[f] = bv
        } else {
          ;(toBase as unknown as Record<string, unknown>)[f] = rv
        }
      }
      // 只有本地改 / 两端一致 → 保留本地（merged 初值即本地）
    }

    // 进度快照单独处理：只有「断点备注」是用户写的内容，值得让用户决定。
    // lastDevice、updatedAt 是系统字段，两台设备不同是正常的，不该报冲突。
    const lNote = l.progress?.note ?? ''
    const rNote = r.progress?.note ?? ''
    const bNote = b?.progress?.note ?? ''
    const noteLocalChanged = changed(lNote, bNote)
    const noteRemoteChanged = changed(rNote, bNote)
    const notePending = pendingFields.has(`${id}:progress`)
    if (noteLocalChanged && noteRemoteChanged && changed(lNote, rNote)) {
      conflicts.push({
        taskId: id, taskTitle: l.title, field: 'progress',
        fieldLabel: FIELD_LABEL.progress, local: lNote, remote: rNote,
      })
      // 服务端沿用远端断点备注，基线沿用祖先值
      merged.progress = { ...l.progress, note: lNote }
      toPush.progress = { ...r.progress, note: rNote }
      toBase.progress = { ...(b?.progress ?? l.progress), note: bNote }
    } else if (noteLocalChanged && !noteRemoteChanged) {
      // 只有本地改了断点备注 → 正常采纳本地
      merged.progress = { ...l.progress, note: lNote }
      toPush.progress = { ...l.progress, note: lNote }
      toBase.progress = { ...l.progress, note: lNote }
    } else if (!noteLocalChanged && noteRemoteChanged) {
      if (!notePending) {
        merged.progress = { ...l.progress, note: rNote }
        toPush.progress = { ...r.progress, note: rNote }
        toBase.progress = { ...r.progress, note: rNote }
        acceptedRemote++
      } else {
        conflicts.push({
          taskId: id, taskTitle: l.title, field: 'progress',
          fieldLabel: FIELD_LABEL.progress, local: lNote, remote: rNote,
        })
        toPush.progress = { ...r.progress, note: rNote }
        toBase.progress = { ...(b?.progress ?? l.progress), note: bNote }
      }
    }
    tasks.push(merged)
    pushTasks.push(toPush)
    baseTasks.push(toBase)
  }

  return { tasks, pushTasks, baseTasks, conflicts, acceptedRemote }
}
