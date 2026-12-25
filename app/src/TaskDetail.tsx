import { useEffect, useMemo, useRef, useState } from 'react'
import type { Annotation, Citation, DeviceKind, Material, Task, TranscriptSegment } from './types'
import { DEVICE_LABEL, colorLabel, dueInfo, emptyCitation, formatSeconds, inferMaterialKind, liveAnnotations } from './types'
import { DEVICE_CAPABILITIES } from './deviceModes'
import { deleteFile, fingerprint, getFile, listPageLayouts, putFile } from './db'
import { base64ToBlob, isUploaded, markUploaded, syncApi, type Pairing } from './sync'
import { docKeyOf, indexPdfBlob } from './pdfIndex'
import { readPdfMeta } from './pdfjs'
import PdfReader from './PdfReader'
import MiniPdf from './MiniPdf'
import Recorder from './Recorder'
import AudioPanel from './AudioPanel'
import MiniAudio from './MiniAudio'
import AiPanel from './AiPanel'
import CitationEditor from './CitationEditor'
import AiSettingsModal from './AiSettingsModal'
import ContinuationCard from './ContinuationCard'
import { collectCitations, citationFilled } from './citations'
import { buildIcs } from './calendar'
import { loadAiSettings, saveAiSettings, type AiSettings, type SourceRef } from './ai'
import { copyText, uuid } from './platform'

interface ReaderState {
  blob: Blob
  name: string
  materialId: string
  docKey: string
  page: number
  paragraph?: number
}
interface MiniReaderState {
  blob: Blob
  name: string
  materialId: string
  page: number
}
interface AudioState {
  blob: Blob
  materialId: string
  startAt: number
}

/** 课程输入框的候选列表 id（同一页面只会渲染一个任务详情） */
const COURSE_LIST_ID = 'jixu-course-options'

function normalizeTask(t: Task): Task {
  return { ...t, annotations: t.annotations ?? [], materials: t.materials ?? [] }
}

/**
 * 任务详情：把「继续」做成学习现场本身——
 * 材料（PDF/录音）、段落锚点、批注、转写、引用、AI 下一步、接续卡都在同一张任务里，
 * 全部字段随任务同步，跨设备接续时现场完整恢复。
 * 区块顺序：上次做到 → 材料 → 描述 → 批注 → 参考文献 → 下一步。
 */
export default function TaskDetail({
  task, device, pairing, notify, onSave, onDelete, demotePrimary = false, autoFocusTitle = false,
  courseOptions = [],
}: {
  task: Task
  /** 当前端的真实能力：同一份任务在这里按设备裁剪操作，而不是只改样式 */
  device: DeviceKind
  pairing: Pairing | null
  notify: (kind: 'ok' | 'err', text: string) => void
  onSave: (t: Task) => void
  onDelete: () => void
  /** 冲突面板展开时，页内主按钮让给冲突面板里的「保留这个」 */
  demotePrimary?: boolean
  /** 刚新建的任务：标题直接进入可编辑状态 */
  autoFocusTitle?: boolean
  /** 已有课程名，作为课程输入框的候选，避免同一门课手打出两种写法 */
  courseOptions?: string[]
}) {
  const caps = DEVICE_CAPABILITIES[device]
  const [draft, setDraft] = useState<Task>(() => normalizeTask(task))
  const [reader, setReader] = useState<ReaderState | null>(null)
  const [miniReader, setMiniReader] = useState<MiniReaderState | null>(null)
  const [audio, setAudio] = useState<AudioState | null>(null)
  const [miniAudio, setMiniAudio] = useState<AudioState | null>(null)
  const [recorderOpen, setRecorderOpen] = useState(false)
  const [citationFor, setCitationFor] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [cardOpen, setCardOpen] = useState(false)
  const [aiSettings, setAiSettings] = useState<AiSettings>(() => loadAiSettings())
  // 删除类操作统一二段确认：第一次点击只是把按钮变成「再点一次删除」
  const [confirmTaskDelete, setConfirmTaskDelete] = useState(false)
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)
  const confirmTimer = useRef<number | null>(null)

  const pdfInputRef = useRef<HTMLInputElement>(null)
  const audioInputRef = useRef<HTMLInputElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const taskIdRef = useRef(task.id)
  const dirtyRef = useRef(false)
  // 用 ref 镜像最新草稿：异步回写、失焦提交读到的都是最新值
  const draftRef = useRef(draft)

  useEffect(() => {
    if (taskIdRef.current !== task.id) {
      taskIdRef.current = task.id
      dirtyRef.current = false
      const fresh = normalizeTask(task)
      draftRef.current = fresh
      setDraft(fresh)
      setReader(null); setMiniReader(null); setAudio(null); setMiniAudio(null)
      setRecorderOpen(false); setCitationFor(null); setCardOpen(false)
      setConfirmTaskDelete(false); setConfirmRemoveId(null)
      return
    }
    if (!dirtyRef.current) {
      const fresh = normalizeTask(task)
      draftRef.current = fresh
      setDraft(fresh)
    }
  }, [task])

  // 新建任务：标题直接可编辑，省掉「再点一次输入框」
  useEffect(() => {
    if (!autoFocusTitle) return
    const el = titleRef.current
    if (!el) return
    el.focus()
    el.select()
  }, [autoFocusTitle, task.id])

  // 打开任务页时补传一次材料本体：覆盖「先导入材料、后开启接续」的顺序
  useEffect(() => {
    if (!pairing) return
    let cancelled = false
    void (async () => {
      for (const m of draftRef.current.materials) {
        if (cancelled) return
        if (!m.fileId || !m.fingerprint) continue
        if (isUploaded(pairing.code, m.fingerprint)) continue
        const stored = await getFile(m.fileId)
        if (!stored || cancelled) continue
        try {
          await syncApi.putFile(pairing.code, pairing.token, m.fingerprint, stored.name, stored.type, stored.blob)
          markUploaded(pairing.code, m.fingerprint)
        } catch { /* 网络不好时下次打开再试 */ }
      }
    })()
    return () => { cancelled = true }
  }, [pairing, task.id])

  useEffect(() => () => {
    if (confirmTimer.current !== null) window.clearTimeout(confirmTimer.current)
  }, [])

  const set = <K extends keyof Task>(key: K, value: Task[K]) => {
    dirtyRef.current = true
    const next = { ...draftRef.current, [key]: value }
    draftRef.current = next
    setDraft(next)
  }

  const commit = (t: Task) => {
    dirtyRef.current = false
    draftRef.current = t
    onSave(t)
  }

  const commitLatest = () => {
    if (dirtyRef.current) commit(draftRef.current)
  }

  // 即时保存：长文本输入过程中节流落库，避免改完直接切走丢改动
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

  const liveAnns = useMemo(() => liveAnnotations(draft), [draft])
  const cite = useMemo(() => collectCitations(draft), [draft.materials]) // eslint-disable-line react-hooks/exhaustive-deps

  const uploadIfPaired = async (fp: string, name: string, type: string, blob: Blob) => {
    if (!pairing) return
    // 已经传过的文件不再重复传（服务端按哈希去重，但重复 PUT 仍要传整份 base64）
    if (isUploaded(pairing.code, fp)) return
    try {
      await syncApi.putFile(pairing.code, pairing.token, fp, name, type, blob)
      markUploaded(pairing.code, fp)
    } catch {
      notify('err', '已存本机，还没传到其他设备')
    }
  }

  const loadMaterialBlob = async (m: Material): Promise<Blob | null> => {
    if (m.fileId) {
      const stored = await getFile(m.fileId)
      if (stored) return stored.blob
    }
    if (m.fingerprint && pairing && (m.kind === 'pdf' || m.kind === 'audio')) {
      try {
        const remote = await syncApi.getFile(pairing.code, m.fingerprint)
        const blob = base64ToBlob(remote.data, remote.type)
        // 服务端已有这份文件，记一笔，避免之后又把它重新上传一遍
        markUploaded(pairing.code, m.fingerprint)
        if (m.fileId) {
          await putFile({
            id: m.fileId, name: remote.name, type: remote.type,
            size: remote.size, blob, addedAt: new Date().toISOString(),
          })
        }
        return blob
      } catch {
        return null
      }
    }
    return null
  }

  /* ---------- 导入材料 ---------- */

  const importPdf = async (file: File | undefined) => {
    if (!file) return
    try {
      const fileId = uuid()
      const fp = await fingerprint(file)
      await putFile({
        id: fileId, name: file.name, type: file.type || 'application/pdf', size: file.size,
        blob: file, addedAt: new Date().toISOString(),
      })
      // 顺手读取 PDF 属性里的标题/作者，自动补全引用信息（用户可再改）
      let citation: Citation | undefined
      try {
        const meta = await readPdfMeta(file)
        if (meta.title || meta.author) {
          citation = {
            ...emptyCitation(),
            title: meta.title || file.name.replace(/\.pdf$/i, ''),
            authors: meta.author,
          }
        }
      } catch { /* 元数据读不到不影响导入 */ }
      const m: Material = {
        id: uuid(), kind: 'pdf', name: file.name,
        locator: { page: 1 }, fingerprint: fp, fileId, citation, source: 'import',
      }
      const next = [...draftRef.current.materials, m]
      set('materials', next)
      commit({ ...draftRef.current, materials: next })
      await uploadIfPaired(fp, file.name, file.type || 'application/pdf', file)
    } catch {
      // 文件过大或存储失败时，退化为只记文件名
      const m: Material = {
        id: uuid(), kind: 'pdf', name: file.name,
        locator: { page: 1 }, fingerprint: '',
      }
      const next = [...draftRef.current.materials, m]
      set('materials', next)
      commit({ ...draftRef.current, materials: next })
    } finally {
      if (pdfInputRef.current) pdfInputRef.current.value = ''
    }
  }

  const importAudio = async (file: File | undefined) => {
    if (!file) return
    try {
      const fileId = uuid()
      const fp = await fingerprint(file)
      const type = file.type || 'audio/mpeg'
      await putFile({ id: fileId, name: file.name, type, size: file.size, blob: file, addedAt: new Date().toISOString() })
      const m: Material = {
        id: uuid(), kind: 'audio', name: file.name,
        locator: { timestamp: 0 }, fingerprint: fp, fileId, transcript: [], source: 'import',
      }
      const next = [...draftRef.current.materials, m]
      set('materials', next)
      commit({ ...draftRef.current, materials: next })
      await uploadIfPaired(fp, file.name, type, file)
      setAudio({ blob: file, materialId: m.id, startAt: 0 })
    } catch {
      notify('err', '这个音频打不开，换 mp3 试试')
    } finally {
      if (audioInputRef.current) audioInputRef.current.value = ''
    }
  }

  const handleRecorded = async (material: Material, blob: Blob) => {
    try {
      if (material.fileId) {
        await putFile({
          id: material.fileId, name: material.name, type: blob.type || 'audio/webm',
          size: blob.size, blob, addedAt: new Date().toISOString(),
        })
      }
      const next = [...draftRef.current.materials, material]
      set('materials', next)
      commit({ ...draftRef.current, materials: next })
      setRecorderOpen(false)
      setAudio({ blob, materialId: material.id, startAt: 0 })
      await uploadIfPaired(material.fingerprint, material.name, blob.type || 'audio/webm', blob)
      if ((material.transcript?.length ?? 0) === 0) {
        notify('ok', '录音已保存；这次没有实时转写，可在面板里「AI 转写」或「加一句」补文字')
      }
    } catch (e) {
      notify('err', e instanceof Error ? e.message : '没保存上，再试一次')
    }
  }

  /* ---------- 打开材料 ---------- */

  const openReaderAt = async (m: Material, page: number, paragraph?: number) => {
    const blob = await loadMaterialBlob(m)
    if (!blob) {
      notify('err', '这份材料还没传到接续空间：去导入它的设备上打开一次任务页，会自动补传')
      return
    }
    // 本地有文件就顺手补传一次：服务端按哈希去重，重复上传不产生副本
    if (m.fingerprint) void uploadIfPaired(m.fingerprint, m.name, blob.type || 'application/pdf', blob)
    setReader({ blob, name: m.name, materialId: m.id, docKey: docKeyOf(m), page, paragraph })
  }

  const openAudioAt = async (m: Material, startAt: number) => {
    const blob = await loadMaterialBlob(m)
    if (!blob) {
      notify('err', '这段录音还没传到接续空间：去录制它的设备上打开一次任务页，会自动补传')
      return
    }
    if (m.fingerprint) void uploadIfPaired(m.fingerprint, m.name, blob.type || 'audio/webm', blob)
    setAudio({ blob, materialId: m.id, startAt })
  }

  const openMaterial = async (m: Material) => {
    if (m.kind === 'pdf') {
      await openReaderAt(m, m.locator.page ?? 1, m.locator.paragraph)
    } else if (m.kind === 'audio') {
      await openAudioAt(m, m.locator.timestamp ?? 0)
    } else {
      notify('ok', '这类材料只记名称和位置')
    }
  }

  const removeMaterial = async (m: Material) => {
    const now = new Date().toISOString()
    const nextMaterials = draftRef.current.materials.filter((x) => x.id !== m.id)
    const nextAnns = (draftRef.current.annotations ?? []).map((a) =>
      a.materialId === m.id && !a.deleted ? { ...a, deleted: true, updatedAt: now } : a)
    set('materials', nextMaterials)
    set('annotations', nextAnns)
    commit({ ...draftRef.current, materials: nextMaterials, annotations: nextAnns })
    if (m.fileId) await deleteFile(m.fileId)
  }

  /* ---------- 阅读与听力的进度回写 ---------- */

  const handleReaderPage = (page: number, _total: number) => {
    const r = reader
    if (!r) return
    const materialId = r.materialId
    const nextMaterials = draftRef.current.materials.map((m) =>
      m.id === materialId ? { ...m, locator: { ...m.locator, page } } : m)
    set('materials', nextMaterials)
    commit({
      ...draftRef.current,
      materials: nextMaterials,
      progress: { ...draftRef.current.progress, anchor: { materialId, page } },
    })
  }

  const handleReaderParagraph = (page: number, paragraph: number) => {
    const r = reader
    if (!r) return
    const materialId = r.materialId
    const nextMaterials = draftRef.current.materials.map((m) =>
      m.id === materialId ? { ...m, locator: { ...m.locator, page, paragraph } } : m)
    set('materials', nextMaterials)
    commit({
      ...draftRef.current,
      materials: nextMaterials,
      progress: { ...draftRef.current.progress, anchor: { materialId, page, paragraph } },
    })
  }

  const handleReaderMeta = (meta: { title?: string; author?: string }) => {
    const r = reader
    if (!r) return
    const m = draftRef.current.materials.find((x) => x.id === r.materialId)
    if (!m) return
    // 用户已经补过引用信息就不覆盖
    if (m.citation && (m.citation.title?.trim() || m.citation.authors?.trim())) return
    const citation: Citation = {
      ...emptyCitation(), ...(m.citation ?? {}),
      title: meta.title || m.citation?.title || m.name.replace(/\.pdf$/i, ''),
      authors: meta.author || m.citation?.authors || '',
    }
    const nextMaterials = draftRef.current.materials.map((x) => (x.id === m.id ? { ...x, citation } : x))
    set('materials', nextMaterials)
    commit({ ...draftRef.current, materials: nextMaterials })
  }

  const handleMiniPage = (page: number) => {
    const mr = miniReader
    if (!mr) return
    const materialId = mr.materialId
    const nextMaterials = draftRef.current.materials.map((m) =>
      m.id === materialId ? { ...m, locator: { ...m.locator, page } } : m)
    set('materials', nextMaterials)
    commit({
      ...draftRef.current,
      materials: nextMaterials,
      progress: { ...draftRef.current.progress, anchor: { materialId, page } },
    })
  }

  const updateTranscript = (materialId: string, segments: TranscriptSegment[]) => {
    const nextMaterials = draftRef.current.materials.map((m) =>
      m.id === materialId ? { ...m, transcript: segments } : m)
    set('materials', nextMaterials)
    commit({ ...draftRef.current, materials: nextMaterials })
  }

  const updateDuration = (materialId: string, duration: number) => {
    const nextMaterials = draftRef.current.materials.map((m) =>
      m.id === materialId ? { ...m, duration } : m)
    set('materials', nextMaterials)
    commit({ ...draftRef.current, materials: nextMaterials })
  }

  const updateAudioAnchor = (materialId: string, timestamp: number) => {
    const nextMaterials = draftRef.current.materials.map((m) =>
      m.id === materialId ? { ...m, locator: { ...m.locator, timestamp } } : m)
    const cur = draftRef.current.progress.anchor
    // 录音只更新这份材料自己的位置；只有当断点本来就是空的、或本来就指向这份录音时，
    // 才把它写成「上次做到」。否则刚在 PDF 记下的第几页第几段会被录音悄悄顶掉。
    const takeOver = !cur || cur.materialId === materialId
    set('materials', nextMaterials)
    commit({
      ...draftRef.current,
      materials: nextMaterials,
      progress: takeOver
        ? { ...draftRef.current.progress, anchor: { materialId, timestamp } }
        : draftRef.current.progress,
    })
  }

  /* ---------- 批注 ---------- */

  const upsertAnnotation = (a: Annotation) => {
    const cur = draftRef.current.annotations ?? []
    const exists = cur.some((x) => x.id === a.id)
    const next = exists ? cur.map((x) => (x.id === a.id ? a : x)) : [...cur, a]
    set('annotations', next)
    commit({ ...draftRef.current, annotations: next })
  }

  const deleteAnnotation = (id: string) => {
    const now = new Date().toISOString()
    const next = (draftRef.current.annotations ?? []).map((x) =>
      x.id === id ? { ...x, deleted: true, updatedAt: now } : x)
    set('annotations', next)
    commit({ ...draftRef.current, annotations: next })
  }

  const jumpToSource = async (s: SourceRef) => {
    const m = draftRef.current.materials.find((x) => x.id === s.materialId)
    if (!m) { notify('err', '这份材料已经删掉了'); return }
    if (s.kind === 'audio' || m.kind === 'audio') {
      await openAudioAt(m, s.timestamp ?? m.locator.timestamp ?? 0)
    } else if (m.kind === 'pdf') {
      await openReaderAt(m, s.page ?? 1, s.paragraph)
    }
  }

  const jumpToAnchor = () => {
    const a = draftRef.current.progress.anchor
    if (!a) return
    const m = draftRef.current.materials.find((x) => x.id === a.materialId)
    if (!m) return
    if (m.kind === 'pdf') void openReaderAt(m, a.page ?? 1, a.paragraph)
    else if (m.kind === 'audio') void openAudioAt(m, a.timestamp ?? 0)
  }

  /** 给 AI 问材料 / 生成下一步前，确保 PDF 的段落文字已提取（打开过阅读器的已有缓存） */
  const ensureIndexed = async () => {
    for (const m of draftRef.current.materials) {
      if (m.kind !== 'pdf') continue
      const key = docKeyOf(m)
      let cached = 0
      try { cached = (await listPageLayouts(key)).length } catch { cached = 0 }
      if (cached > 0) continue
      const blob = await loadMaterialBlob(m)
      if (!blob) continue
      try { await indexPdfBlob(blob, key, 40) } catch { /* 索引失败时跳过，AI 仍可用其他材料 */ }
    }
  }

  const updateSteps = (steps: string[]) => {
    // 重新生成时，已完成勾选只保留仍然存在的那几条
    const kept = (draftRef.current.nextStepsDone ?? []).filter((d) => steps.includes(d))
    set('nextSteps', steps)
    set('nextStepsDone', kept)
    commit({ ...draftRef.current, nextSteps: steps, nextStepsDone: kept })
  }

  const toggleStepDone = (step: string) => {
    const done = draftRef.current.nextStepsDone ?? []
    const nextDone = done.includes(step) ? done.filter((d) => d !== step) : [...done, step]
    set('nextStepsDone', nextDone)
    commit({ ...draftRef.current, nextStepsDone: nextDone })
  }

  /* ---------- 删除类操作：二段确认 ---------- */
  const armConfirm = (reset: () => void, ms = 4000) => {
    if (confirmTimer.current !== null) window.clearTimeout(confirmTimer.current)
    confirmTimer.current = window.setTimeout(() => { reset(); confirmTimer.current = null }, ms)
  }

  const requestTaskDelete = () => {
    if (!confirmTaskDelete) {
      setConfirmTaskDelete(true)
      armConfirm(() => setConfirmTaskDelete(false))
      return
    }
    if (confirmTimer.current !== null) window.clearTimeout(confirmTimer.current)
    setConfirmTaskDelete(false)
    onDelete()
  }

  const requestRemoveMaterial = (m: Material) => {
    if (confirmRemoveId !== m.id) {
      setConfirmRemoveId(m.id)
      armConfirm(() => setConfirmRemoveId(null))
      return
    }
    if (confirmTimer.current !== null) window.clearTimeout(confirmTimer.current)
    setConfirmRemoveId(null)
    void removeMaterial(m)
  }

  const saveCitation = (materialId: string, citation: Citation) => {
    const nextMaterials = draftRef.current.materials.map((m) =>
      m.id === materialId ? { ...m, citation: citationFilled(citation) ? citation : undefined } : m)
    set('materials', nextMaterials)
    commit({ ...draftRef.current, materials: nextMaterials })
  }

  const copyGbt = async () => {
    const r = await copyText(cite.gbt)
    notify(r === 'ok' ? 'ok' : 'err',
      r === 'ok' ? `已复制 ${cite.entries.length} 条引用` : '浏览器不让写剪贴板，请手动选中复制')
  }

  const saveText = (name: string, text: string, type: string) => {
    const blob = new Blob([text], { type })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 2000)
  }

  const exportBib = () => {
    saveText(`${draftRef.current.title || '任务'}-参考文献.bib`, cite.bib, 'text/plain;charset=utf-8')
    notify('ok', '已导出 .bib')
  }

  const exportRis = () => {
    saveText(`${draftRef.current.title || '任务'}-参考文献.ris`, cite.ris, 'application/x-research-info-systems;charset=utf-8')
    notify('ok', '已导出 .ris')
  }

  /** 截止日期 → 系统日历 / Outlook / 飞书日历都能导入的 .ics */
  const exportIcs = () => {
    const t = draftRef.current
    const ics = buildIcs([{ id: t.id, title: t.title, course: t.course, dueAt: t.dueAt ?? '', note: t.progress.note }])
    if (!ics) {
      notify('err', '先填截止日期，再导出日历')
      return
    }
    saveText(`${t.title || '任务'}-截止.ics`, ics, 'text/calendar;charset=utf-8')
    notify('ok', '已导出 .ics，可导入系统日历')
  }

  const anchor = draft.progress.anchor
  const anchorMat = anchor ? draft.materials.find((m) => m.id === anchor.materialId) : undefined
  const anchorPos: string[] = []
  if (anchor?.page) anchorPos.push(`第 ${anchor.page} 页`)
  if (anchor?.paragraph != null) anchorPos.push(`第 ${anchor.paragraph + 1} 段`)
  if (anchor?.timestamp != null) anchorPos.push(formatSeconds(anchor.timestamp))
  const anchorText = anchor && anchorMat
    ? `《${anchorMat.name}》${anchorPos.length ? ` ${anchorPos.join(' · ')}` : ''}`
    : ''

  const annCount = (materialId: string) => liveAnns.filter((a) => a.materialId === materialId).length
  const due = dueInfo(draft.dueAt)
  const citeMaterial = citationFor ? draft.materials.find((m) => m.id === citationFor) : undefined
  const audioMaterial = audio ? draft.materials.find((m) => m.id === audio.materialId) : undefined
  const miniAudioMaterial = miniAudio ? draft.materials.find((m) => m.id === miniAudio.materialId) : undefined

  return (
    <div className="detail">
      <div className="detail-head">
        <div className="grow">
          <input
            ref={titleRef}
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
          <div className="task-meta">
            <label className="meta-field">
              <span className="meta-label">课程</span>
              <input
                className="course-input"
                list={COURSE_LIST_ID}
                value={draft.course ?? ''}
                onChange={(e) => { set('course', e.target.value); saveSoon() }}
                onBlur={() => commitLatest()}
                placeholder="如：机器学习"
                aria-label="课程"
              />
            </label>
            <label className="meta-field">
              <span className="meta-label">截止</span>
              <input
                className="due-input"
                type="date"
                value={draft.dueAt ?? ''}
                onChange={(e) => { set('dueAt', e.target.value); saveSoon() }}
                onBlur={() => commitLatest()}
                aria-label="截止日期"
              />
            </label>
            {due && <span className={`due-chip ${due.tone}`}>{due.text}</span>}
            {due && (
              <button
                className="btn small ghost"
                onClick={exportIcs}
                title="下载 .ics，可导入系统日历 / Outlook / 飞书日历"
              >
                加入日历
              </button>
            )}
          </div>
          <datalist id={COURSE_LIST_ID}>
            {courseOptions.map((c) => <option key={c} value={c} />)}
          </datalist>
        </div>
        <div className="head-actions">
          <button className="btn" onClick={() => setCardOpen(true)}>接续卡</button>
          {caps.deleteTask && (
            <button
              className={confirmTaskDelete ? 'btn danger armed' : 'btn danger'}
              onClick={requestTaskDelete}
            >
              {confirmTaskDelete ? '再点一次删除' : '删除任务'}
            </button>
          )}
        </div>
      </div>

      {/* 上次做到：主按钮「继续」的位置 */}
      <section className="block">
        <label className="block-label">上次做到</label>
        {anchor && anchorMat ? (
          <div className="anchor-chip">
            <span className="anchor-pin" aria-hidden="true" />
            <span className="anchor-text">{anchorText}</span>
            <button className={demotePrimary ? 'btn' : 'btn primary'} onClick={() => jumpToAnchor()}>继续</button>
          </div>
        ) : (
          <p className="empty small">打开材料，位置会记在这里</p>
        )}
        <textarea
          className="note-area"
          value={draft.progress.note}
          onChange={(e) => { set('progress', { ...draftRef.current.progress, note: e.target.value }); saveSoon() }}
          onBlur={() => commitLatest()}
          placeholder="上次读到哪、卡在哪，写一句"
          aria-label="备注"
          rows={2}
        />
      </section>

      {/* 材料 */}
      <section className="block">
        <div className="block-head">
          <label className="block-label">材料</label>
          {(caps.importPdf || caps.importAudio || caps.record) && (
            <div className="head-actions">
              {caps.importPdf && (
                <label className="btn small">
                  导入 PDF
                  <input
                    ref={pdfInputRef}
                    type="file"
                    accept="application/pdf,.pdf"
                    className="file-input-hidden"
                    aria-label="导入 PDF 文件"
                    onChange={(e) => void importPdf(e.target.files?.[0])}
                  />
                </label>
              )}
              {caps.importAudio && (
                <label className="btn small">
                  导入音频
                  <input
                    ref={audioInputRef}
                    type="file"
                    accept="audio/*,.mp3,.m4a,.wav,.webm,.ogg,.aac"
                    className="file-input-hidden"
                    aria-label="导入音频文件"
                    onChange={(e) => void importAudio(e.target.files?.[0])}
                  />
                </label>
              )}
              {caps.record && <button className="btn small" onClick={() => setRecorderOpen(true)}>录音</button>}
            </div>
          )}
        </div>
        {draft.materials.length === 0 && (
          <p className="empty small">还没有材料</p>
        )}
        <ul className="material-list">
          {draft.materials.map((m) => (
            <li key={m.id} className="material-row">
              {m.kind === 'pdf' && m.fileId ? (
                <button
                  className="material-open"
                  onClick={() => void openMaterial(m)}
                  title="打开"
                  aria-label={`打开 ${m.name || '未命名.pdf'}，第 ${m.locator.page ?? 1} 页`}
                >
                  <span className="material-kind pdf">PDF</span>
                  <span className="material-name">{m.name || '未命名.pdf'}</span>
                  <span className="material-page">
                    第 {m.locator.page ?? 1} 页{m.locator.paragraph != null ? ` · 第 ${m.locator.paragraph + 1} 段` : ''}
                  </span>
                </button>
              ) : m.kind === 'audio' && m.fileId ? (
                <button
                  className="material-open audio"
                  onClick={() => void openMaterial(m)}
                  title="打开"
                  aria-label={`打开 ${m.name}，${m.duration ? formatSeconds(m.duration) : '音频'}`}
                >
                  <span className="material-kind audio">录音</span>
                  <span className="material-name">{m.name}</span>
                  <span className="material-meta">
                    {m.duration ? formatSeconds(m.duration) : '音频'}
                    {(m.transcript?.length ?? 0) > 0 ? ` · 转写 ${m.transcript!.length} 句` : ' · 未转写'}
                  </span>
                </button>
              ) : (
                <div className="material-manual">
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
                    placeholder="材料名"
                    aria-label="材料名"
                  />
                  <span className="kind-tag">{m.kind}</span>
                  <span className="locator">第 {m.locator.page ?? 1} 页</span>
                </div>
              )}
              <div className="material-actions">
                {caps.manageCitations && m.kind === 'pdf' && m.fileId && (
                  <button className="btn small ghost" onClick={() => setCitationFor(m.id)} title="编辑文献引用信息">
                    引用
                  </button>
                )}
                {m.kind === 'pdf' && annCount(m.id) > 0 && (
                  <span className="ann-count" title="这份材料上的批注数">{annCount(m.id)} 处批注</span>
                )}
                {confirmRemoveId === m.id ? (
                  <button
                    className="btn small danger armed"
                    onClick={() => requestRemoveMaterial(m)}
                    aria-label="确认移除这份材料"
                  >确认移除</button>
                ) : (
                  <button
                    className="icon-btn"
                    onClick={() => requestRemoveMaterial(m)}
                    aria-label="移除材料"
                    title="移除这份材料（点两次确认）"
                  >×</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>

      {/* 描述 */}
      <section className="block">
        <label className="block-label">描述</label>
        <textarea
          className="desc-area"
          value={draft.description}
          onChange={(e) => { set('description', e.target.value); saveSoon() }}
          onBlur={() => commitLatest()}
          placeholder="这项任务是做什么的"
          aria-label="描述"
          rows={2}
        />
      </section>

      {/* 批注：三端都能查看与定位；手机可高亮与写段落笔记，只是不提供手写 */}
      {caps.annotatePdf && <section className="block">
        <div className="block-head">
          <label className="block-label">批注（{liveAnns.length}）</label>
        </div>
        {liveAnns.length === 0 ? (
          <p className="empty small">在 PDF 里选文字、点段落就能加批注</p>
        ) : (
          <ul className="ann-board">
            {liveAnns.map((a) => {
              const m = draft.materials.find((x) => x.id === a.materialId)
              return (
                <li key={a.id} className="ann-board-item">
                  <span className="ann-dot" style={{ background: a.color }} />
                  <div className="ann-board-main">
                    <div className="ann-board-meta">
                      {m?.name ?? '材料'} · 第 {a.page} 页{a.paragraph != null ? ` · 第 ${a.paragraph + 1} 段` : ''} · {a.kind === 'ink' ? '手写' : a.kind === 'highlight' ? '高亮' : '批注'} · {colorLabel(a.color)}
                    </div>
                    {a.quote && <div className="ann-board-quote">“{a.quote.slice(0, 100)}{a.quote.length > 100 ? '…' : ''}”</div>}
                    {a.note && <div className="ann-board-note">{a.note}</div>}
                  </div>
                  <div className="ann-board-actions">
                    {m && (m.kind === 'pdf' || m.kind === 'audio') && (
                      <button
                        className="btn small"
                        onClick={() => {
                          if (m.kind === 'pdf') void openReaderAt(m, a.page, a.paragraph)
                          else void openAudioAt(m, m.locator.timestamp ?? 0)
                        }}
                      >定位</button>
                    )}
                    <button className="icon-btn" onClick={() => deleteAnnotation(a.id)} aria-label="删除批注">×</button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>}

      {/* 参考文献 */}
      {caps.manageCitations && <section className="block">
        <div className="block-head">
          <label className="block-label">参考文献（{cite.entries.length}）</label>
          <div className="head-actions">
            {cite.entries.length > 0 && (
              <>
                <button className="btn small" onClick={() => void copyGbt()}>复制 GB/T 7714</button>
                {caps.exportBib && <button className="btn small" onClick={exportBib}>导出 .bib</button>}
                {caps.exportBib && <button className="btn small" onClick={exportRis}>导出 RIS</button>}
              </>
            )}
          </div>
        </div>
        {cite.entries.length === 0 ? (
          <p className="empty small">给 PDF 点「引用」补全，这里自动生成</p>
        ) : (
          <ul className="cite-list">
            {cite.entries.map((e) => (
              <li key={e.material.id}>
                <span className="cite-key">{e.key}</span>
                <span className="cite-text">{e.gbt}</span>
                <button className="btn small ghost" onClick={() => setCitationFor(e.material.id)}>编辑</button>
              </li>
            ))}
          </ul>
        )}
      </section>}

      {caps.useAi && <AiPanel
        task={draft}
        settings={aiSettings}
        onUpdateSteps={updateSteps}
        onToggleStep={toggleStepDone}
        onOpenSettings={() => setSettingsOpen(true)}
        onJumpSource={(s) => void jumpToSource(s)}
        ensureIndexed={ensureIndexed}
        notify={notify}
      />}

      {/* PDF 阅读器 */}
      {reader && (
        <PdfReader
          blob={reader.blob}
          fileName={reader.name}
          materialId={reader.materialId}
          docKey={reader.docKey}
          startPage={reader.page}
          startParagraph={reader.paragraph}
          annotations={draft.annotations ?? []}
          onUpsertAnnotation={upsertAnnotation}
          onDeleteAnnotation={deleteAnnotation}
          onPageChange={handleReaderPage}
          onParagraphChange={handleReaderParagraph}
          onMeta={handleReaderMeta}
          onMinimize={(page) => {
            const r = reader
            if (!r) return
            setReader(null)
            setMiniReader({ blob: r.blob, name: r.name, materialId: r.materialId, page })
          }}
          onClose={() => setReader(null)}
          readOnly={!caps.annotatePdf}
          allowInk={caps.ink}
        />
      )}

      {/* 悬浮阅读小窗 */}
      {miniReader && (
        <MiniPdf
          blob={miniReader.blob}
          fileName={miniReader.name}
          page={miniReader.page}
          onPageChange={(p) => handleMiniPage(p)}
          onExpand={(p) => {
            const mr = miniReader
            setMiniReader(null)
            if (mr) {
              const m = draftRef.current.materials.find((x) => x.id === mr.materialId)
              setReader({
                blob: mr.blob, name: mr.name, materialId: mr.materialId, docKey: docKeyOf(m ?? { id: mr.materialId }),
                page: p, paragraph: m?.locator.paragraph,
              })
            }
          }}
          onClose={() => setMiniReader(null)}
        />
      )}

      {/* 录音面板 */}
      {audio && audioMaterial && (
        <AudioPanel
          blob={audio.blob}
          material={audioMaterial}
          startAt={audio.startAt}
          aiSettings={aiSettings}
          allowAi={caps.useAi}
          onTranscriptChange={(segs) => updateTranscript(audio.materialId, segs)}
          onDurationChange={(d) => updateDuration(audio.materialId, d)}
          onAnchorChange={(t) => updateAudioAnchor(audio.materialId, t)}
          onMinimize={(t) => {
            const cur = audio
            setAudio(null)
            setMiniAudio({ blob: cur.blob, materialId: cur.materialId, startAt: t })
          }}
          onClose={() => setAudio(null)}
          notify={notify}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      )}

      {/* 悬浮录音小窗 */}
      {miniAudio && miniAudioMaterial && (
        <MiniAudio
          blob={miniAudio.blob}
          material={miniAudioMaterial}
          startAt={miniAudio.startAt}
          onAnchorChange={(t) => updateAudioAnchor(miniAudio.materialId, t)}
          onExpand={(t) => {
            const cur = miniAudio
            setMiniAudio(null)
            setAudio({ blob: cur.blob, materialId: cur.materialId, startAt: t })
          }}
          onClose={() => setMiniAudio(null)}
        />
      )}

      {recorderOpen && caps.record && (
        <Recorder onSaved={handleRecorded} onClose={() => setRecorderOpen(false)} />
      )}

      {citeMaterial && caps.manageCitations && (
        <CitationEditor
          material={citeMaterial}
          onSave={(c) => saveCitation(citeMaterial.id, c)}
          onClose={() => setCitationFor(null)}
          notify={notify}
        />
      )}

      {settingsOpen && (
        <AiSettingsModal
          settings={aiSettings}
          onSave={(s) => {
            setAiSettings(s)
            saveAiSettings(s)
            notify('ok', s.apiKey.trim() ? '已保存' : '已清除 Key，用本地检索')
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {cardOpen && (
        <ContinuationCard
          task={draft}
          onClose={() => setCardOpen(false)}
          notify={notify}
          onJumpAnchor={jumpToAnchor}
        />
      )}
    </div>
  )
}
