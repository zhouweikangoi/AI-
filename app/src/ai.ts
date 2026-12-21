import type { Material, Task, TranscriptSegment } from './types'
import { colorLabel, dueInfo, formatSeconds } from './types'
import { listPageLayouts } from './db'
import { docKeyOf } from './pdfIndex'
import { blobToBase64 } from './sync'

/** 模型设置：OpenAI 兼容协议（DeepSeek / OpenAI / 硅基流动等） */
export interface AiSettings {
  baseUrl: string
  apiKey: string
  model: string
  asrBaseUrl: string
  asrModel: string
}

const AI_KEY = 'continuity.ai'

export function loadAiSettings(): AiSettings {
  const fallback: AiSettings = {
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-chat',
    asrBaseUrl: '',
    asrModel: '',
  }
  try {
    const raw = localStorage.getItem(AI_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<AiSettings>
    return { ...fallback, ...parsed }
  } catch {
    return fallback
  }
}

export function saveAiSettings(s: AiSettings): void {
  localStorage.setItem(AI_KEY, JSON.stringify(s))
}

export function aiConfigured(s: AiSettings): boolean {
  return s.apiKey.trim().length > 0 && s.baseUrl.trim().length > 0 && s.model.trim().length > 0
}

/**
 * 转写必须显式填转写模型：对话模型（deepseek-chat、gpt-4o-mini 等）没有
 * /audio/transcriptions 接口，用它去转写只会得到 404。
 */
export function asrConfigured(s: AiSettings): boolean {
  return s.apiKey.trim().length > 0 && s.asrModel.trim().length > 0
}

function apiBase(): string {
  return import.meta.env.DEV ? 'http://localhost:8787' : ''
}

export interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }

async function postJson<T>(path: string, body: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(apiBase() + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error('连不上同步服务')
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((data as { error?: string }).error || `请求失败（${res.status}）`)
  return data as T
}

export async function aiChat(settings: AiSettings, messages: ChatMessage[], temperature = 0.3): Promise<string> {
  const data = await postJson<{ content: string }>('/api/ai/chat', {
    config: { baseUrl: settings.baseUrl, apiKey: settings.apiKey, model: settings.model },
    messages, temperature,
  })
  return data.content
}

/** 用配置的语音模型转写整段录音（OpenAI 兼容 /audio/transcriptions） */
export async function transcribeAudio(
  settings: AiSettings,
  blob: Blob,
  duration: number,
): Promise<{ text: string; segments: TranscriptSegment[] }> {
  const audio = await blobToBase64(blob)
  const data = await postJson<{
    text: string
    duration: number
    segments: { id?: string; start: number; end: number; text: string }[]
  }>('/api/ai/transcribe', {
    audio,
    mime: blob.type || 'audio/webm',
    name: blob.type.includes('wav') ? 'recording.wav' : 'recording.webm',
    duration,
    language: 'zh',
    config: {
      baseUrl: settings.asrBaseUrl || settings.baseUrl,
      apiKey: settings.apiKey,
      model: settings.asrModel || settings.model,
    },
  })
  const segs: TranscriptSegment[] = (data.segments ?? []).map((s, i) => ({
    id: `tr-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`,
    start: Number(s.start) || 0,
    end: Number(s.end) || Number(s.start) || 0,
    text: String(s.text ?? '').trim(),
  })).filter((s) => s.text)
  if (!segs.length) {
    segs.push({ id: `tr-${Date.now()}-0`, start: 0, end: duration, text: data.text })
  }
  return { text: data.text, segments: segs }
}

/* ---------- 资料检索（本地轻量 RAG：给 AI 和回退模式共用） ---------- */

export interface SourceRef {
  key: string
  kind: 'pdf' | 'audio' | 'annotation'
  materialId: string
  materialName: string
  page?: number
  paragraph?: number
  timestamp?: number
  label: string
  text: string
}

/** 收集当前任务里所有可检索的文本：PDF 段落缓存 + 录音转写 + 批注 */
export async function collectSources(task: Task): Promise<SourceRef[]> {
  const sources: SourceRef[] = []
  for (const m of task.materials ?? []) {
    if (m.kind === 'pdf') {
      try {
        const layouts = await listPageLayouts(docKeyOf(m))
        for (const lay of layouts) {
          for (const p of lay.paragraphs) {
            const text = p.text.replace(/\s+/g, ' ').trim()
            if (!text) continue
            sources.push({
              key: `pdf:${m.id}:${lay.page}:${p.index}`,
              kind: 'pdf', materialId: m.id, materialName: m.name,
              page: lay.page, paragraph: p.index,
              label: `《${m.name}》第 ${lay.page} 页 · 第 ${p.index + 1} 段`,
              text,
            })
          }
        }
      } catch { /* 缓存不可用则跳过这份材料 */ }
    } else if (m.kind === 'audio') {
      for (let i = 0; i < (m.transcript ?? []).length; i++) {
        const seg = (m.transcript ?? [])[i]
        const text = seg.text.trim()
        if (!text) continue
        sources.push({
          key: `audio:${m.id}:${i}`,
          kind: 'audio', materialId: m.id, materialName: m.name,
          timestamp: seg.start,
          label: `《${m.name}》${formatSeconds(seg.start)} 处的原话`,
          text,
        })
      }
    }
  }
  for (const a of task.annotations ?? []) {
    if (a.deleted) continue
    const text = [a.quote, a.note].filter(Boolean).join(' — ').trim()
    if (!text) continue
    const m = task.materials.find((x) => x.id === a.materialId)
    sources.push({
      key: `ann:${a.id}`,
      kind: 'annotation', materialId: a.materialId, materialName: m?.name ?? '材料',
      page: a.page, paragraph: a.paragraph,
      label: `批注（${m?.name ?? '材料'} 第 ${a.page} 页${a.paragraph != null ? ` 第 ${a.paragraph + 1} 段` : ''} · ${colorLabel(a.color)}）`,
      text,
    })
  }
  return sources
}

function tokenize(text: string): string[] {
  const lower = text.toLowerCase()
  const tokens: string[] = []
  // 英文/数字词
  for (const w of lower.match(/[a-z0-9_]{2,}/g) ?? []) tokens.push(w)
  // 中文二元切分
  const cjkRuns = lower.match(/[\u3400-\u9fff]{1,}/g) ?? []
  for (const run of cjkRuns) {
    if (run.length === 1) { tokens.push(run); continue }
    for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2))
  }
  return tokens
}

export interface RankedSource extends SourceRef {
  score: number
}

export function rankSources(query: string, sources: SourceRef[], topK = 5): RankedSource[] {
  const qTokens = [...new Set(tokenize(query))]
  if (!qTokens.length) return []
  const ranked: RankedSource[] = []
  for (const s of sources) {
    const hay = s.text.toLowerCase()
    let score = 0
    for (const t of qTokens) {
      if (hay.includes(t)) score += t.length >= 3 ? 2 : 1
    }
    if (score > 0) {
      const labelHay = s.label.toLowerCase()
      if (qTokens.some((t) => labelHay.includes(t))) score += 0.5
      ranked.push({ ...s, score })
    }
  }
  ranked.sort((a, b) => b.score - a.score || a.text.length - b.text.length)
  return ranked.slice(0, topK)
}

export function sourceContextBlock(sources: SourceRef[]): string {
  return sources.map((s, i) => `[${i + 1}] ${s.label}：${s.text.slice(0, 900)}`).join('\n')
}

/** 精简任务现场描述（AI 提示词与接续卡共用） */
export function describeTaskState(task: Task): string {
  const lines: string[] = []
  lines.push(`任务：${task.title}`)
  if (task.description.trim()) lines.push(`目标：${task.description.trim()}`)
  const anchor = task.progress.anchor
  if (anchor) {
    const m = task.materials.find((x) => x.id === anchor.materialId)
    const parts: string[] = []
    if (m) parts.push(`《${m.name}》`)
    if (anchor.page) parts.push(`第 ${anchor.page} 页`)
    if (anchor.paragraph != null) parts.push(`第 ${anchor.paragraph + 1} 段`)
    if (anchor.timestamp != null) parts.push(formatSeconds(anchor.timestamp))
    if (parts.length) lines.push(`上次做到：${parts.join(' ')}`)
  }
  if (task.progress.note.trim()) lines.push(`备注：${task.progress.note.trim()}`)
  if (task.materials.length) {
    lines.push(`材料（${task.materials.length} 份）：${task.materials.map((m) => {
      const extra: string[] = []
      if (m.kind === 'pdf') extra.push('PDF')
      if (m.kind === 'audio') extra.push('录音')
      if (m.transcript?.length) extra.push(`转写 ${m.transcript.length} 段`)
      return `${m.name}（${extra.join('，') || m.kind}）`
    }).join('；')}`)
  }
  const liveAnns = (task.annotations ?? []).filter((a) => !a.deleted)
  if (liveAnns.length) {
    lines.push(`批注：共 ${liveAnns.length} 条，最近几条——` + liveAnns.slice(-3).map((a) =>
      `${a.kind === 'ink' ? '手写' : a.kind === 'highlight' ? '高亮' : '批注'}：${(a.note || a.quote || '').slice(0, 80)}`).join('；'))
  }
  if (task.questions.length) lines.push(`待核查疑问：${task.questions.map((q) => q.text).join('；')}`)
  return lines.join('\n')
}

/** 本地规则版「下一步」：未配置模型或调用失败时兜底，保证功能离线可用 */
export function heuristicSteps(task: Task): string[] {
  const steps: string[] = []
  const anchor = task.progress.anchor
  const m = anchor ? task.materials.find((x) => x.id === anchor.materialId) : undefined
  if (anchor && m) {
    if (anchor.timestamp != null) steps.push(`从《${m.name}》${formatSeconds(anchor.timestamp)} 处继续听，补全这一段的转写`)
    else steps.push(`打开《${m.name}》${anchor.page ? `第 ${anchor.page} 页` : ''}${anchor.paragraph != null ? ` 第 ${anchor.paragraph + 1} 段` : ''}，从上次做到的地方继续`)
  } else if (task.materials.length) {
    steps.push(`从《${task.materials[0].name}》开始，读到哪记到哪`)
  } else {
    steps.push('先把要用的 PDF 或录音加进来')
  }
  const liveAnns = (task.annotations ?? []).filter((a) => !a.deleted)
  if (liveAnns.some((a) => a.kind === 'note' && !a.note) || liveAnns.length === 0 && task.materials.some((x) => x.kind === 'pdf')) {
    steps.push('给刚标出的重点补一句批注，说明它为什么重要')
  }
  if (task.materials.some((x) => x.kind === 'audio')) {
    steps.push('回听录音里标了疑问的片段，把没听懂的地方改成一条待核查疑问')
  }
  if (task.questions.length) steps.push(`复核 ${task.questions.length} 条待核查疑问，能解决的划掉`)
  steps.push('整理本阶段笔记，用一句话更新备注')
  return steps.slice(0, 3)
}

/** 让模型基于任务现场给出可执行的 3 件下一步 */
export async function generateSteps(settings: AiSettings, task: Task, contextSources: SourceRef[]): Promise<string[]> {
  const sys = [
    '你是「继续」里的学习助手。学生刚在另一台设备上接着做这项任务，请根据任务现场给出接下来最值得做的 3 件事。',
    '要求：每条不超过 40 个汉字，具体可执行（指明哪份材料、哪一页/哪一段或哪段录音），不要空话。',
    '只输出 JSON，格式为 {"steps":["...","...","..."]}，不要输出其他文字。',
  ].join('\n')
  const user = describeTaskState(task) + (contextSources.length ? `\n\n相关材料摘录：\n${sourceContextBlock(contextSources.slice(0, 4))}` : '')
  const content = await aiChat(settings, [{ role: 'system', content: sys }, { role: 'user', content: user }], 0.4)
  const parsed = parseStepsJson(content)
  if (!parsed) throw new Error('模型返回的格式无法解析，请重试')
  return parsed.slice(0, 3)
}

export function parseStepsJson(content: string): string[] | null {
  const tryParse = (s: string): string[] | null => {
    try {
      const obj = JSON.parse(s) as { steps?: unknown }
      if (Array.isArray(obj.steps)) {
        const list = obj.steps.map((x) => String(x).trim()).filter(Boolean)
        if (list.length) return list
      }
    } catch { /* 继续尝试 */ }
    return null
  }
  const direct = tryParse(content.trim())
  if (direct) return direct
  const m = content.match(/\{[\s\S]*\}/)
  if (m) {
    const inner = tryParse(m[0])
    if (inner) return inner
  }
  // 退化：按行提取编号列表
  const lines = content.split(/\r?\n/).map((l) => l.replace(/^\s*(?:\d+[.、)]|[-*•])\s*/, '').trim()).filter((l) => l.length > 3)
  return lines.length ? lines.slice(0, 3) : null
}

/** 基于检索到的材料片段回答问题，回答里的 [1][2] 与传入的 sources 顺序对应 */
export async function askMaterials(settings: AiSettings, task: Task, sources: SourceRef[], question: string): Promise<string> {
  const sys = [
    '你是「继续」里的学习助手，负责根据学生提供的任务现场和材料片段回答问题。',
    '规则：1) 只根据给出的材料片段和任务信息回答，不要编造材料里没有的内容；2) 用到某条材料时在句末用 [编号] 标注来源（例如 [1]、[2]）；3) 材料里找不到答案时，明确说“材料里没有找到”，并建议学生去读哪一段或哪段录音；4) 用简洁的中文回答，必要时分点。',
  ].join('\n')
  const user = [
    describeTaskState(task),
    '',
    '材料片段：',
    sourceContextBlock(sources) || '（暂无可用材料文字，请基于任务现场谨慎回答，并提醒学生先打开材料或转写录音）',
    '',
    `学生的问题：${question}`,
  ].join('\n')
  return aiChat(settings, [{ role: 'system', content: sys }, { role: 'user', content: user }], 0.2)
}

/** 未配置模型时的「问问材料」：直接从最相关原文里截出片段作答 */
export function extractiveAnswer(ranked: RankedSource[]): string {
  if (!ranked.length) return '材料里没找到相关内容。先打开 PDF 逐页看过，或确认录音已转写。'
  const lines = ['先给你材料里最相关的原文：']
  ranked.slice(0, 3).forEach((s, i) => {
    lines.push(`${i + 1}. ${s.label}：“${s.text.slice(0, 180)}${s.text.length > 180 ? '…' : ''}”`)
  })
  return lines.join('\n')
}

/** 生成「接续卡」纯文本：换设备时一眼看清现场，可直接复制到聊天窗口或备忘录 */
export function buildContinuationCard(task: Task): string {
  const anchor = task.progress.anchor
  const m = anchor ? task.materials.find((x) => x.id === anchor.materialId) : undefined
  const liveAnns = (task.annotations ?? []).filter((a) => !a.deleted)
  const lines: string[] = []
  lines.push(`【接续卡】${task.title}`)
  if (task.course?.trim()) lines.push(`课程：${task.course.trim()}`)
  const due = dueInfo(task.dueAt)
  if (due) lines.push(`截止：${task.dueAt}（${due.text}）`)
  if (task.description.trim()) lines.push(`目标：${task.description.trim()}`)
  if (anchor && m) {
    const pos: string[] = [`《${m.name}》`]
    if (anchor.page) pos.push(`第 ${anchor.page} 页`)
    if (anchor.paragraph != null) pos.push(`第 ${anchor.paragraph + 1} 段`)
    if (anchor.timestamp != null) pos.push(`听到 ${formatSeconds(anchor.timestamp)}`)
    lines.push(`上次做到：${pos.join(' ')}`)
  } else {
    lines.push('上次做到：（还没记）')
  }
  if (task.progress.note.trim()) lines.push(`备注：${task.progress.note.trim()}`)
  if (task.materials.length) {
    lines.push('材料：')
    task.materials.forEach((x) => {
      const bits: string[] = [x.kind === 'pdf' ? 'PDF' : x.kind === 'audio' ? '录音' : x.kind]
      if (x.locator.page) bits.push(`第 ${x.locator.page} 页`)
      if (x.transcript?.length) bits.push(`转写 ${x.transcript.length} 段`)
      if (x.citation?.authors || x.citation?.year) bits.push([x.citation.authors, x.citation.year].filter(Boolean).join(' '))
      lines.push(`  - ${x.name}（${bits.join('，')}）`)
    })
  }
  if (liveAnns.length) {
    lines.push(`批注 ${liveAnns.length} 条：`)
    liveAnns.slice(-4).forEach((a) => {
      const what = a.note?.trim() || a.quote?.trim() || (a.kind === 'ink' ? '手写笔迹' : '')
      if (what) lines.push(`  - 第 ${a.page} 页：${what.slice(0, 80)}`)
    })
  }
  if (task.nextSteps.length) {
    lines.push('下一步：')
    task.nextSteps.forEach((s, i) => lines.push(`  ${i + 1}. ${s}`))
  }
  lines.push(`（生成于 ${new Date().toLocaleString('zh-CN')}）`)
  return lines.join('\n')
}

/** 为没有转写时的音频片段给出占位（例如手动标注时用） */
export function makeSegment(start: number, end: number, text: string): TranscriptSegment {
  return { id: `seg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, start, end, text }
}

export function pickAudioName(prefix = '录音'): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${prefix} ${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}.webm`
}

export function materialHasTranscript(m: Material): boolean {
  return Array.isArray(m.transcript) && m.transcript.length > 0
}
