import type { Annotation, Material, MaterialLocator, Task, TranscriptSegment } from './types'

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
  title: '任务名', course: '课程', dueAt: '截止日期', description: '描述',
  materials: '材料', questions: '疑问', nextSteps: '下一步',
  nextStepsDone: '下一步完成情况', progress: '进度快照',
}

function changed(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) !== JSON.stringify(b)
}

/**
 * 批注合并：按 id 取并集，同一条取 updatedAt 更晚的版本（删除墓碑随之传播）。
 * 批注是「只增不改彼此」的数据，两端分别新增高亮/笔记应当都保留，而不是互相覆盖，
 * 所以不做整字段冲突裁决。
 */
export function mergeAnnotations(
  local: Annotation[] = [],
  remote: Annotation[] = [],
): Annotation[] {
  const map = new Map<string, Annotation>()
  for (const a of local) map.set(a.id, a)
  for (const a of remote) {
    const cur = map.get(a.id)
    if (!cur) { map.set(a.id, a); continue }
    const newer = (a.updatedAt ?? '') > (cur.updatedAt ?? '')
    if (newer || ((a.updatedAt ?? '') === (cur.updatedAt ?? '') && a.deleted && !cur.deleted)) {
      map.set(a.id, a)
    }
  }
  return [...map.values()].sort(
    (x, y) => (x.createdAt ?? '').localeCompare(y.createdAt ?? '') || x.id.localeCompare(y.id),
  )
}

/**
 * 转写段合并：
 * - 只有一边改过 → 取改过的一边
 * - 两边都改过 → 按 id 并集：同一句取相对基线改过的一侧（都改过取较新一侧），
 *   基线里存在而某端删掉的句子删除生效；两端各自新增的句子都保留
 */
function mergeTranscript(
  base: TranscriptSegment[] | undefined,
  local: TranscriptSegment[] | undefined,
  remote: TranscriptSegment[] | undefined,
  preferLocal: boolean,
): TranscriptSegment[] | undefined {
  const b = base ?? []
  const l = local ?? []
  const r = remote ?? []
  const lChanged = changed(l, b)
  const rChanged = changed(r, b)
  if (lChanged && !rChanged) return l
  if (!lChanged && rChanged) return r
  if (!changed(l, r)) return l
  const bMap = new Map(b.map((s) => [s.id, s]))
  const lMap = new Map(l.map((s) => [s.id, s]))
  const rMap = new Map(r.map((s) => [s.id, s]))
  const ids = new Set([...lMap.keys(), ...rMap.keys()])
  const out: TranscriptSegment[] = []
  for (const id of ids) {
    const bs = bMap.get(id)
    const ls = lMap.get(id)
    const rs = rMap.get(id)
    if (!ls || !rs) {
      // 只在一边存在：基线里本来就有 → 被另一边删除了；基线里没有 → 这一边新增的
      if (bs) continue
      const only = ls ?? rs
      if (only) out.push(only)
      continue
    }
    if (!changed(ls, rs)) { out.push(ls); continue }
    const lc = changed(ls, bs)
    const rc = changed(rs, bs)
    if (lc && !rc) out.push(ls)
    else if (!lc && rc) out.push(rs)
    else out.push(preferLocal ? ls : rs)
  }
  return out.sort((a, b2) => a.start - b2.start || a.id.localeCompare(b2.id))
}

function mergeLocator(
  b: MaterialLocator | undefined,
  l: MaterialLocator,
  r: MaterialLocator,
  preferLocal: boolean,
): MaterialLocator {
  const out: MaterialLocator = {}
  const keys: (keyof MaterialLocator)[] = ['page', 'paragraph', 'timestamp']
  for (const k of keys) {
    const bv = b?.[k]
    const lv = l[k]
    const rv = r[k]
    let v: number | null | undefined
    if (changed(lv, bv) && !changed(rv, bv)) v = lv
    else if (!changed(lv, bv) && changed(rv, bv)) v = rv
    else if (changed(lv, rv)) v = preferLocal ? lv : rv
    else v = lv
    if (v === undefined) continue
    if (k === 'page') { if (v !== null) out.page = v }
    else if (k === 'paragraph') { if (v !== null) out.paragraph = v }
    else out.timestamp = v
  }
  return out
}

/**
 * 单份材料合并：逐字段沿用「谁改过取谁，都改过取较新一侧」；
 * 阅读位置（页/段/秒）与转写段单独细粒度合并。
 * 这样一台设备翻页/加批注、另一台设备补引用或改转写，不会互相覆盖成冲突。
 */
function mergeMaterial(
  b: Material | undefined,
  l: Material,
  r: Material,
  preferLocal: boolean,
): Material {
  const pick = <K extends keyof Material>(key: K): Material[K] => {
    const lv = l[key]
    const rv = r[key]
    const bv = b ? b[key] : undefined
    const lc = changed(lv, bv)
    const rc = changed(rv, bv)
    if (lc && !rc) return lv
    if (!lc && rc) return rv
    if (changed(lv, rv)) return preferLocal ? lv : rv
    return lv
  }
  const out: Material = { ...(preferLocal ? l : r) }
  out.id = l.id
  out.kind = pick('kind')
  out.name = pick('name')
  out.fingerprint = pick('fingerprint')
  out.locator = mergeLocator(b?.locator, l.locator ?? {}, r.locator ?? {}, preferLocal)
  const fileId = pick('fileId')
  if (fileId !== undefined) out.fileId = fileId
  const citation = pick('citation')
  if (citation !== undefined) out.citation = citation
  const duration = pick('duration')
  if (duration !== undefined) out.duration = duration
  const source = pick('source')
  if (source !== undefined) out.source = source
  const transcript = mergeTranscript(b?.transcript, l.transcript, r.transcript, preferLocal)
  if (transcript !== undefined) out.transcript = transcript
  return out
}

/**
 * 材料列表合并（不做整字段冲突裁决）：
 * - 两端各自新增的材料都保留
 * - 一端移除（基线里存在、这一端没有）→ 移除生效
 * - 两端都有的同一份材料按 mergeMaterial 细粒度合并
 */
export function mergeMaterials(
  base: Material[] = [],
  local: Material[] = [],
  remote: Material[] = [],
  preferLocal: boolean,
): Material[] {
  const bMap = new Map(base.map((m) => [m.id, m]))
  const lMap = new Map(local.map((m) => [m.id, m]))
  const rMap = new Map(remote.map((m) => [m.id, m]))
  const ids = new Set([...lMap.keys(), ...rMap.keys()])
  const out: Material[] = []
  for (const id of ids) {
    const b = bMap.get(id)
    const l = lMap.get(id)
    const r = rMap.get(id)
    if (!l && !r) continue
    if (!l && r) {
      if (!b) out.push(r)
      continue
    }
    if (l && !r) {
      if (!b) out.push(l)
      continue
    }
    if (l && r) out.push(mergeMaterial(b, l, r, preferLocal))
  }
  return out
}

/**
 * 三方合并：以 base（上次同步的共同祖先）为基准，判断每个字段被本地/远端哪一方改过。
 * - 只有一方改 → 自动采纳
 * - 两端都改且不一致 → 记为冲突，**保留本地版本**，交由用户人工确认
 * - 批注、材料、断点锚点这类「系统自动记录 / 增量数据」单独按并集或时间合并，不打扰用户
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

    // 批注：按 id 并集合并，两端各自新增的高亮/笔记都保留
    const mergedAnnotations = mergeAnnotations(l.annotations ?? [], r.annotations ?? [])
    merged.annotations = mergedAnnotations
    toPush.annotations = mergedAnnotations
    toBase.annotations = mergedAnnotations

    // 材料：列表级并集 + 单份材料细粒度合并，不当作整字段冲突
    const localNewer = (l.progress?.updatedAt ?? '') >= (r.progress?.updatedAt ?? '')
    const mergedMaterials = mergeMaterials(b?.materials ?? [], l.materials ?? [], r.materials ?? [], localNewer)
    merged.materials = mergedMaterials
    toPush.materials = mergedMaterials
    toBase.materials = mergedMaterials

    const fields: (keyof Task)[] = [
      'title', 'course', 'dueAt', 'description',
      'questions', 'nextSteps', 'nextStepsDone',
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

    // 进度快照：只有「断点备注」是用户写的内容，值得让用户决定。
    // lastDevice、updatedAt 是系统字段，两台设备不同是正常的，不该报冲突。
    const lNote = l.progress?.note ?? ''
    const rNote = r.progress?.note ?? ''
    const bNote = b?.progress?.note ?? ''
    const noteLocalChanged = changed(lNote, bNote)
    const noteRemoteChanged = changed(rNote, bNote)
    const notePending = pendingFields.has(`${id}:progress`)
    let noteLocal = lNote
    let notePush = lNote
    let noteBase = lNote
    if (noteLocalChanged && noteRemoteChanged && changed(lNote, rNote)) {
      conflicts.push({
        taskId: id, taskTitle: l.title, field: 'progress',
        fieldLabel: FIELD_LABEL.progress, local: lNote, remote: rNote,
      })
      // 服务端沿用远端断点备注，基线沿用祖先值
      noteLocal = lNote
      notePush = rNote
      noteBase = bNote
    } else if (noteLocalChanged && !noteRemoteChanged) {
      // 只有本地改了断点备注 → 正常采纳本地
      noteLocal = lNote; notePush = lNote; noteBase = lNote
    } else if (!noteLocalChanged && noteRemoteChanged) {
      if (!notePending) {
        noteLocal = rNote; notePush = rNote; noteBase = rNote
        acceptedRemote++
      } else {
        conflicts.push({
          taskId: id, taskTitle: l.title, field: 'progress',
          fieldLabel: FIELD_LABEL.progress, local: lNote, remote: rNote,
        })
        noteLocal = lNote; notePush = rNote; noteBase = bNote
      }
    } else if (changed(lNote, rNote)) {
      // 两端都改成了同一个值以外的情形已在上方覆盖；这里兜底保持本地
      noteLocal = lNote; notePush = lNote; noteBase = lNote
    }

    // 断点锚点（读到哪一页哪一段 / 听到哪一秒）：系统自动记录的位置，三方合并
    // - 只有远端移动了锚点（本地只是在改文字）→ 采纳远端位置，不能把别人读到哪覆盖掉
    // - 两端都移动了 → 取整体快照更新更晚的一方
    const lAnchor = l.progress?.anchor ?? null
    const rAnchor = r.progress?.anchor ?? null
    const bAnchor = b?.progress?.anchor ?? null
    const anchorLocalChanged = changed(lAnchor, bAnchor)
    const anchorRemoteChanged = changed(rAnchor, bAnchor)
    let anchor = lAnchor
    if (anchorRemoteChanged && !anchorLocalChanged) {
      anchor = rAnchor
      acceptedRemote++
    } else if (anchorRemoteChanged && anchorLocalChanged && changed(lAnchor, rAnchor)) {
      anchor = (r.progress?.updatedAt ?? '') > (l.progress?.updatedAt ?? '') ? rAnchor : lAnchor
    }

    const baseProgress = b?.progress ?? l.progress
    merged.progress = {
      ...l.progress,
      lastDevice: l.progress?.lastDevice ?? 'desktop',
      note: noteLocal,
      anchor,
    }
    toPush.progress = {
      ...l.progress,
      note: notePush,
      anchor,
    }
    toBase.progress = {
      ...baseProgress,
      note: noteBase,
      anchor,
    }

    tasks.push(merged)
    pushTasks.push(toPush)
    baseTasks.push(toBase)
  }

  return { tasks, pushTasks, baseTasks, conflicts, acceptedRemote }
}
