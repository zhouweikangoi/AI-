import { useEffect, useMemo, useRef, useState } from 'react'
import type { Annotation, Citation, Material, Task, TranscriptSegment } from './types'
import { DEVICE_LABEL, colorLabel, emptyCitation, formatSeconds, inferMaterialKind, liveAnnotations } from './types'
import { deleteFile, fingerprint, getFile, listPageLayouts, putFile } from './db'
import { base64ToBlob, syncApi, type Pairing } from './sync'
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
import { loadAiSettings, saveAiSettings, type AiSettings, type SourceRef } from './ai'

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

function normalizeTask(t: Task): Task {
  return { ...t, annotations: t.annotations ?? [], materials: t.materials ?? [] }
}

/**
 * 任务详情：把「接续」做成学习现场本身——
 * 材料（PDF/录音）、段落锚点、批注、转写、引用、AI 助手、接续卡都在同一张任务里，
 * 全部字段随任务同步，跨设备接续时现场完整恢复。
 */
export default function TaskDetail({
  task, pairing, notify, onSave, onDelete,
}: {
  task: Task
  pairing: Pairing | null
  notify: (kind: 'ok' | 'err', text: string) => void
  onSave: (t: Task) => void
  onDelete: () => void
}) {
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

  const pdfInputRef = useRef<HTMLInputElement>(null)
  const audioInputRef = useRef<HTMLInputElement>(null)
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
      return
    }
    if (!dirtyRef.current) {
      const fresh = normalizeTask(task)
      draftRef.current = fresh
      setDraft(fresh)
    }
  }, [task])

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
    try {
      await syncApi.putFile(pairing.code, pairing.token, fp, name, type, blob)
    } catch {
      notify('err', '文件已存本机，但未能上传到接续空间（其他设备暂时打不开）')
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
      const fileId = crypto.randomUUID()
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
        id: crypto.randomUUID(), kind: 'pdf', name: file.name,
        locator: { page: 1 }, fingerprint: fp, fileId, citation, source: 'import',
      }
      const next = [...draftRef.current.materials, m]
      set('materials', next)
      commit({ ...draftRef.current, materials: next })
      await uploadIfPaired(fp, file.name, file.type || 'application/pdf', file)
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
      if (pdfInputRef.current) pdfInputRef.current.value = ''
    }
  }

  const importAudio = async (file: File | undefined) => {
    if (!file) return
    try {
      const fileId = crypto.randomUUID()
      const fp = await fingerprint(file)
      const type = file.type || 'audio/mpeg'
      await putFile({ id: fileId, name: file.name, type, size: file.size, blob: file, addedAt: new Date().toISOString() })
      const m: Material = {
        id: crypto.randomUUID(), kind: 'audio', name: file.name,
        locator: { timestamp: 0 }, fingerprint: fp, fileId, transcript: [], source: 'import',
      }
      const next = [...draftRef.current.materials, m]
      set('materials', next)
      commit({ ...draftRef.current, materials: next })
      await uploadIfPaired(fp, file.name, type, file)
      setAudio({ blob: file, materialId: m.id, startAt: 0 })
    } catch {
      notify('err', '导入音频失败，请确认文件格式（支持 mp3 / m4a / wav / webm 等）')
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
      notify('ok', '录音已保存到任务：点转写句可回听原话')
      await uploadIfPaired(material.fingerprint, material.name, blob.type || 'audio/webm', blob)
    } catch (e) {
      notify('err', e instanceof Error ? e.message : '保存录音失败')
    }
  }

  /* ---------- 打开材料 ---------- */

  const openReaderAt = async (m: Material, page: number, paragraph?: number) => {
    const blob = await loadMaterialBlob(m)
    if (!blob) {
      notify('err', '本地没有这份材料，且未能从接续空间取到（请先在有文件的设备上打开一次）')
      return
    }
    setReader({ blob, name: m.name, materialId: m.id, docKey: docKeyOf(m), page, paragraph })
  }

  const openAudioAt = async (m: Material, startAt: number) => {
    const blob = await loadMaterialBlob(m)
    if (!blob) {
      notify('err', '本地没有这段录音，且未能从接续空间取到（请先在有录音的设备上打开一次）')
      return
    }
    setAudio({ blob, materialId: m.id, startAt })
  }

  const openMaterial = async (m: Material) => {
    if (m.kind === 'pdf') {
      await openReaderAt(m, m.locator.page ?? 1, m.locator.paragraph)
    } else if (m.kind === 'audio') {
      await openAudioAt(m, m.locator.timestamp ?? 0)
    } else {
      notify('ok', '这类材料只记录名称和位置，无需打开文件')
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
    set('materials', nextMaterials)
    commit({
      ...draftRef.current,
      materials: nextMaterials,
      progress: { ...draftRef.current.progress, anchor: { materialId, timestamp } },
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
    if (!m) { notify('err', '这条来源对应的材料已被移除'); return }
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
    set('nextSteps', steps)
    commit({ ...draftRef.current, nextSteps: steps })
  }

  const saveCitation = (materialId: string, citation: Citation) => {
    const nextMaterials = draftRef.current.materials.map((m) =>
      m.id === materialId ? { ...m, citation: citationFilled(citation) ? citation : undefined } : m)
    set('materials', nextMaterials)
    commit({ ...draftRef.current, materials: nextMaterials })
    notify('ok', '引用信息已保存')
  }

  const copyGbt = async () => {
    try {
      await navigator.clipboard.writeText(cite.gbt)
      notify('ok', `已复制 ${cite.entries.length} 条 GB/T 7714 引用`)
    } catch {
      notify('err', '复制失败，请手动选择文本复制')
    }
  }

  const exportBib = () => {
    const blob = new Blob([cite.bib], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${draftRef.current.title || '任务'}-参考文献.bib`
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 2000)
    notify('ok', `已导出 ${cite.entries.length} 条 BibTeX 到 .bib 文件`)
  }

  const anchor = draft.progress.anchor
  const anchorMat = anchor ? draft.materials.find((m) => m.id === anchor.materialId) : undefined
  const anchorText = anchor && anchorMat
    ? `《${anchorMat.name}》${anchor.page ? ` 第 ${anchor.page} 页` : ''}${anchor.paragraph != null ? ` 第 ${anchor.paragraph + 1} 段` : ''}${anchor.timestamp != null ? ` · ${formatSeconds(anchor.timestamp)}` : ''}`
    : ''

  const annCount = (materialId: string) => liveAnns.filter((a) => a.materialId === materialId).length
  const citeMaterial = citationFor ? draft.materials.find((m) => m.id === citationFor) : undefined
  const audioMaterial = audio ? draft.materials.find((m) => m.id === audio.materialId) : undefined
  const miniAudioMaterial = miniAudio ? draft.materials.find((m) => m.id === miniAudio.materialId) : undefined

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
        <div className="head-actions">
          <button className="btn" onClick={() => setCardOpen(true)}>接续卡</button>
          <button className="btn danger" onClick={onDelete}>删除任务</button>
        </div>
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
          <div className="head-actions">
            <button className="btn small" onClick={() => pdfInputRef.current?.click()}>＋ 导入 PDF</button>
            <button className="btn small" onClick={() => audioInputRef.current?.click()}>＋ 导入音频</button>
            <button className="btn small primary" onClick={() => setRecorderOpen(true)}>● 录音</button>
          </div>
          <input
            ref={pdfInputRef} type="file" accept="application/pdf,.pdf" hidden
            onChange={(e) => void importPdf(e.target.files?.[0])}
          />
          <input
            ref={audioInputRef} type="file" accept="audio/*,.mp3,.m4a,.wav,.webm,.ogg,.aac" hidden
            onChange={(e) => void importAudio(e.target.files?.[0])}
          />
        </div>
        <p className="hint-line">
          点 PDF 回到上次那一页那一段并继续批注；点录音打开转写面板，点任意一句回听原话。
        </p>
        {draft.materials.length === 0 && (
          <p className="empty small">还没有材料。可以导入 PDF 或课堂录音，也可以直接点「录音」。</p>
        )}
        <ul className="material-list">
          {draft.materials.map((m) => (
            <li key={m.id} className="material-row">
              {m.kind === 'pdf' && m.fileId ? (
                <button className="material-open" onClick={() => void openMaterial(m)} title="打开并跳到上次读到的页与段落">
                  <span className="material-kind pdf">PDF</span>
                  <span className="material-name">{m.name || '未命名.pdf'}</span>
                  <span className="material-page">
                    第 {m.locator.page ?? 1} 页{m.locator.paragraph != null ? ` · 第 ${m.locator.paragraph + 1} 段` : ''}
                  </span>
                </button>
              ) : m.kind === 'audio' && m.fileId ? (
                <button className="material-open audio" onClick={() => void openMaterial(m)} title="打开录音并点转写回听原话">
                  <span className="material-kind audio">▶ 录音</span>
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
                    placeholder="材料名，如 机器学习导论.pdf"
                  />
                  <span className="kind-tag">{m.kind}</span>
                  <span className="locator">第 {m.locator.page ?? 1} 页</span>
                </div>
              )}
              <div className="material-actions">
                {m.kind === 'pdf' && m.fileId && (
                  <button className="btn small ghost" onClick={() => setCitationFor(m.id)} title="编辑文献引用信息">
                    引用
                  </button>
                )}
                {m.kind === 'pdf' && annCount(m.id) > 0 && (
                  <span className="ann-count" title="这份材料上的批注数">{annCount(m.id)} 处批注</span>
                )}
                <button className="icon-btn" onClick={() => void removeMaterial(m)} aria-label="移除材料">×</button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="block">
        <label className="block-label">断点</label>
        {anchor && anchorMat ? (
          <div className="anchor-chip">
            <span className="anchor-pin">●</span>
            <span className="anchor-text">正在这里：{anchorText}</span>
            <button className="btn small primary" onClick={() => jumpToAnchor()}>继续</button>
          </div>
        ) : (
          <p className="hint-line">还没有断点：打开 PDF 翻页或点段落，或打开录音点一句转写，系统会自动记住位置。</p>
        )}
        <textarea
          className="note-area"
          value={draft.progress.note}
          onChange={(e) => { set('progress', { ...draftRef.current.progress, note: e.target.value }); saveSoon() }}
          onBlur={() => commitLatest()}
          placeholder="断点备注：上次读到哪、卡在哪个地方、有哪个疑问——换设备后最需要的就是这句"
          rows={2}
        />
      </section>

      <section className="block">
        <div className="block-head">
          <label className="block-label">批注与摘录（{liveAnns.length}）</label>
        </div>
        {liveAnns.length === 0 ? (
          <p className="hint-line">在 PDF 里选中文字点颜色即可高亮，点段落旁的「批注」写想法，也可以用画笔手写；批注会随任务同步到其他设备。</p>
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
      </section>

      <section className="block">
        <div className="block-head">
          <label className="block-label">参考文献（{cite.entries.length}）</label>
          <div className="head-actions">
            {cite.entries.length > 0 && (
              <>
                <button className="btn small" onClick={() => void copyGbt()}>复制 GB/T 7714</button>
                <button className="btn small" onClick={exportBib}>导出 .bib</button>
              </>
            )}
          </div>
        </div>
        {cite.entries.length === 0 ? (
          <p className="hint-line">给 PDF 材料点「引用」补全作者/标题/年份/来源，这里会自动生成 GB/T 7714 引用与 BibTeX，可一键复制或导出成 .bib 给 Zotero / LaTeX 用。</p>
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
      </section>

      <AiPanel
        task={draft}
        settings={aiSettings}
        onUpdateSteps={updateSteps}
        onOpenSettings={() => setSettingsOpen(true)}
        onJumpSource={(s) => void jumpToSource(s)}
        ensureIndexed={ensureIndexed}
        notify={notify}
      />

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

      {recorderOpen && (
        <Recorder onSaved={handleRecorded} onClose={() => setRecorderOpen(false)} />
      )}

      {citeMaterial && (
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
            notify('ok', s.apiKey.trim() ? `模型设置已保存：${s.model || '自定义模型'}` : '已清除模型 Key，将使用本地规则与检索')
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
