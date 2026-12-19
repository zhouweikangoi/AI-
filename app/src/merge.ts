import type { Task } from './types'

export interface ConflictItem {
  taskId: string
  taskTitle: string
  field: string
  local: unknown
  remote: unknown
}

export interface MergeResult {
  tasks: Task[]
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

// 三方合并：以 base（上次同步的共同祖先）为基准，判断每个字段被本地/远端哪一方改过。
// 只有一方改 → 自动采纳；两方都改且不一致 → 记录冲突，默认保留本地版本等待人工确认。
export function mergeTasks(base: Task[], local: Task[], remote: Task[]): MergeResult {
  const baseMap = new Map(base.map((t) => [t.id, t]))
  const localMap = new Map(local.map((t) => [t.id, t]))
  const remoteMap = new Map(remote.map((t) => [t.id, t]))
  const ids = new Set([...localMap.keys(), ...remoteMap.keys()])

  const tasks: Task[] = []
  const conflicts: ConflictItem[] = []
  let acceptedRemote = 0

  for (const id of ids) {
    const l = localMap.get(id)
    const r = remoteMap.get(id)
    const b = baseMap.get(id)

    // 远端新增，本地没有 → 直接采纳
    if (!l && r) { tasks.push(r); acceptedRemote++; continue }
    // 本地新增，远端没有 → 保留本地
    if (l && !r) { tasks.push(l); continue }
    if (!l || !r) continue

    // 两端都有：逐字段三方合并
    const merged: Task = { ...l }

    // 删除优先：任一端打了墓碑，合并结果就是墓碑（删除是显式意图，不能被编辑覆盖）
    if (l.deleted || r.deleted) {
      merged.deleted = true
      merged.updatedAt = new Date().toISOString()
      tasks.push(merged)
      continue
    }

    const fields: (keyof Task)[] = [
      'title', 'description',
      'materials', 'questions', 'nextSteps', 'progress',
    ]
    for (const f of fields) {
      const lv = l[f]
      const rv = r[f]
      const bv = b ? b[f] : undefined
      const localChanged = changed(lv, bv)
      const remoteChanged = changed(rv, bv)

      if (!localChanged && remoteChanged) {
        // 只有远端改了 → 采纳远端
        ;(merged as unknown as Record<string, unknown>)[f] = rv
        acceptedRemote++
      } else if (localChanged && remoteChanged && changed(lv, rv)) {
        // 两端都改且不同 → 冲突，默认保留本地
        conflicts.push({
          taskId: id,
          taskTitle: l.title,
          field: FIELD_LABEL[f] ?? String(f),
          local: lv,
          remote: rv,
        })
      }
      // 只有本地改 / 两端一致 → 保留本地（merged 初值即本地）
    }
    tasks.push(merged)
  }

  return { tasks, conflicts, acceptedRemote }
}
