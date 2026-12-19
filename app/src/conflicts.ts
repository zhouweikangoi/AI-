import type { Task } from './types'

/**
 * 待人工确认的冲突。
 * 冲突一旦产生就持久化，直到用户明确选择为止——
 * 在此之前，任何同步都不得用远端版本静默覆盖本地。
 */
export interface PendingConflict {
  /** 稳定标识：taskId + 字段名 */
  id: string
  taskId: string
  taskTitle: string
  /** 字段原始名，用于写回任务 */
  field: string
  fieldLabel: string
  localValue: unknown
  remoteValue: unknown
  detectedAt: string
}

const KEY = 'continuity.conflicts'

export function conflictId(taskId: string, field: string): string {
  return `${taskId}:${field}`
}

export function loadConflicts(): PendingConflict[] {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? (JSON.parse(raw) as PendingConflict[]) : []
  } catch {
    return []
  }
}

export function saveConflicts(list: PendingConflict[]): void {
  localStorage.setItem(KEY, JSON.stringify(list))
}

/** 记录新冲突；同一任务同一字段只保留一条，避免重复提示 */
export function mergeConflictList(
  existing: PendingConflict[],
  incoming: PendingConflict[],
): PendingConflict[] {
  const map = new Map(existing.map((c) => [c.id, c]))
  for (const c of incoming) map.set(c.id, c)
  return [...map.values()]
}

/** 已被用户处理的冲突不再重复提示 */
export function removeConflict(list: PendingConflict[], id: string): PendingConflict[] {
  return list.filter((c) => c.id !== id)
}

/** 判断某个任务的某个字段是否处于待确认状态 */
export function isLocked(list: PendingConflict[], taskId: string, field: string): boolean {
  return list.some((c) => c.taskId === taskId && c.field === field)
}

/**
 * 把用户的选择应用到任务上。
 * choice = 'local' 保留本机版本；'remote' 采用对方版本；'custom' 使用用户手动编辑的内容。
 */
export function applyChoice(
  task: Task,
  conflict: PendingConflict,
  choice: 'local' | 'remote' | 'custom',
  customValue?: unknown,
): Task {
  const next = { ...task }
  const value = choice === 'local' ? conflict.localValue
    : choice === 'remote' ? conflict.remoteValue
      : customValue
  if (conflict.field === 'progress') {
    // 进度快照只就「断点备注」做取舍，其余是系统字段
    next.progress = { ...next.progress, note: typeof value === 'string' ? value : String(value ?? '') }
  } else {
    ;(next as unknown as Record<string, unknown>)[conflict.field] = value
  }
  next.updatedAt = new Date().toISOString()
  return next
}

/** 把字段值转成可读文本，用于冲突对比展示 */
export function describeValue(v: unknown): string {
  if (v === null || v === undefined) return '（空）'
  if (typeof v === 'string') return v.trim() === '' ? '（空）' : v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) {
    if (v.length === 0) return '（空列表）'
    return v.map((x) => {
      if (typeof x === 'string') return x
      if (x && typeof x === 'object') {
        const o = x as Record<string, unknown>
        const name = o.name ?? o.text ?? o.title ?? ''
        const page = o.locator && typeof o.locator === 'object'
          ? (o.locator as Record<string, unknown>).page
          : undefined
        return page ? `${name}（第${page}页）` : String(name)
      }
      return JSON.stringify(x)
    }).join('\n')
  }
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    const note = o.note
    if (typeof note === 'string' && note.trim() !== '') return note
    return Object.entries(o)
      .filter(([k]) => k !== 'updatedAt')
      .map(([k, val]) => `${k}: ${String(val)}`)
      .join('\n')
  }
  return String(v)
}

/** 该字段是否适合手动编辑（仅文本类） */
export function isTextField(field: string): boolean {
  return field === 'title' || field === 'description' || field === 'nextSteps'
}
