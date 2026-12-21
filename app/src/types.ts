import { uuid } from './platform'

export type DeviceKind = 'phone' | 'tablet' | 'desktop'
export type MaterialKind = 'pdf' | 'image' | 'audio' | 'note'

export interface MaterialLocator {
  page?: number
  paragraph?: number
  timestamp?: number | null
}

/** 文献引用信息：每份材料都可当作文献管理（对标 Zotero 的引用能力） */
export interface Citation {
  authors: string
  title: string
  year: string
  source: string
  doi?: string
  url?: string
}

/** 转写段：录音里的一句话，带起止时间，用于「点击转写回听原话」 */
export interface TranscriptSegment {
  id: string
  start: number
  end: number
  text: string
}

export interface Material {
  id: string
  kind: MaterialKind
  name: string
  locator: MaterialLocator
  fingerprint: string
  /** 关联 IndexedDB 中存放的文件本体 id（PDF / 音频可直接打开） */
  fileId?: string
  /** 文献引用信息（PDF 导入时自动读取元数据，可手动补全） */
  citation?: Citation
  /** 音频时长（秒） */
  duration?: number
  /** 录音转写段（课堂录音、音频材料） */
  transcript?: TranscriptSegment[]
  /** 材料来源：录音器录制 / 导入文件 / 手动填写 */
  source?: 'record' | 'import' | 'manual'
}

export interface Question {
  id: string
  text: string
  source: 'ocr' | 'audio' | 'handwriting' | 'manual'
  verified: boolean
}

/** 相对页面的归一化矩形（0..1），换设备、换缩放比例后仍能落在同一处 */
export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface Point {
  x: number
  y: number
}

/** 一页里按版面切出的一个段落（坐标为相对页面的 0..1 归一化值） */
export interface PageParagraph {
  index: number
  text: string
  rect: Rect
  lineRects: Rect[]
}

/** 单页版面提取结果（本地缓存，可按同一算法在任意设备复现） */
export interface PageLayout {
  page: number
  width: number
  height: number
  paragraphs: PageParagraph[]
}

export type AnnotationKind = 'highlight' | 'note' | 'ink'

/**
 * 批注：PDF 上的高亮、段落笔记、手写笔迹。
 * 挂在任务上随任务同步，按 id 并集合并、按 updatedAt 取新；
 * 删除用 deleted 墓碑表示，避免另一端把已删批注又合并回来。
 */
export interface Annotation {
  id: string
  materialId: string
  page: number
  /** 所属段落序号（从 0 开始，与段落提取结果一一对应） */
  paragraph?: number
  kind: AnnotationKind
  /** 高亮/画笔颜色（十六进制） */
  color: string
  /** 被高亮的原文摘录，或段落原文 */
  quote?: string
  /** 用户写的批注文字 */
  note?: string
  /** 高亮位置（归一化矩形，可跨行） */
  rects?: Rect[]
  /** 手写笔迹（归一化坐标点） */
  points?: Point[]
  createdAt: string
  updatedAt: string
  deleted?: boolean
}

export interface Progress {
  /** 最近一次编辑发生在哪台设备，由系统自动记录，用户无需填写 */
  lastDevice: DeviceKind
  /** 断点锚点：读到哪份材料的哪一页、第几段，或听到哪段录音的第几秒 */
  anchor: {
    materialId: string
    page?: number
    paragraph?: number
    timestamp?: number | null
  } | null
  /** 断点备注：换设备后最有用的自由文本 */
  note: string
  updatedAt: string
}

export interface Task {
  id: string
  title: string
  /** 所属课程：侧栏按它分组，同一门课的任务收在一起 */
  course?: string
  /** 截止日期（YYYY-MM-DD）：过期任务在侧栏标红 */
  dueAt?: string
  description: string
  materials: Material[]
  questions: Question[]
  nextSteps: string[]
  /** 已完成的下一步（存原文字，跨设备合并时随 nextSteps 一起同步） */
  nextStepsDone?: string[]
  /** 阅读/听力过程中的批注（PDF 高亮、笔记、手写） */
  annotations: Annotation[]
  progress: Progress
  /** 删除墓碑：删除后保留记录并同步，收到墓碑的设备才真正移除，避免误删 */
  deleted?: boolean
  createdAt: string
  updatedAt: string
}

export const DEVICE_LABEL: Record<DeviceKind, string> = {
  phone: '手机',
  tablet: '平板',
  desktop: '电脑',
}

/** 高亮与画笔的配色 */
export const HL_COLORS = [
  { key: 'amber', label: '重点', value: '#fcd34d' },
  { key: 'green', label: '结论', value: '#86efac' },
  { key: 'pink', label: '疑问', value: '#f9a8d4' },
  { key: 'blue', label: '定义', value: '#93c5fd' },
]
export const INK_COLORS = [
  { key: 'red', label: '红', value: '#dc2626' },
  { key: 'blue', label: '蓝', value: '#2563eb' },
  { key: 'ink', label: '黑', value: '#111827' },
]
export function colorLabel(value: string): string {
  return [...HL_COLORS, ...INK_COLORS].find((c) => c.value === value)?.label ?? '标记'
}

/** 由文件名推断材料类型，用户不必手动选 */
export function inferMaterialKind(name: string): MaterialKind {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  if (['pdf'].includes(ext)) return 'pdf'
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'heic'].includes(ext)) return 'image'
  if (['mp3', 'wav', 'm4a', 'aac', 'amr', 'ogg', 'webm'].includes(ext)) return 'audio'
  return 'note'
}

export function emptyProgress(device: DeviceKind = 'desktop'): Progress {
  return {
    lastDevice: device,
    anchor: null,
    note: '',
    updatedAt: new Date().toISOString(),
  }
}

export function newTask(partial: Partial<Task> = {}): Task {
  const now = new Date().toISOString()
  return {
    id: uuid(),
    title: partial.title ?? '未命名任务',
    description: partial.description ?? '',
    materials: partial.materials ?? [],
    questions: partial.questions ?? [],
    nextSteps: partial.nextSteps ?? [],
    nextStepsDone: partial.nextStepsDone ?? [],
    annotations: partial.annotations ?? [],
    progress: partial.progress ?? emptyProgress(),
    createdAt: now,
    updatedAt: now,
  }
}

export function emptyCitation(): Citation {
  return { authors: '', title: '', year: '', source: '', doi: '', url: '' }
}

export interface DueInfo {
  /** 详情页用的完整说明 */
  text: string
  /** 侧栏用的短标签 */
  short: string
  tone: 'over' | 'today' | 'soon' | 'later'
}

/** 截止日期的紧迫度：按本地自然日算，过期/今天/三天内/更远 */
export function dueInfo(dueAt?: string): DueInfo | null {
  const raw = (dueAt ?? '').trim()
  if (!raw) return null
  const d = new Date(`${raw}T00:00:00`)
  if (Number.isNaN(d.getTime())) return null
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const days = Math.round((d.getTime() - today.getTime()) / 86_400_000)
  if (days < 0) return { text: `已过期 ${-days} 天`, short: '已过期', tone: 'over' }
  if (days === 0) return { text: '今天截止', short: '今天', tone: 'today' }
  if (days === 1) return { text: '明天截止', short: '明天', tone: 'soon' }
  if (days <= 3) return { text: `${days} 天后截止`, short: `${days} 天`, tone: 'soon' }
  return {
    text: `${d.getMonth() + 1} 月 ${d.getDate()} 日截止`,
    short: `${d.getMonth() + 1}/${d.getDate()}`,
    tone: 'later',
  }
}

/** 未删除的批注（兼容旧数据中缺失 annotations 字段的情况） */
export function liveAnnotations(task: Pick<Task, 'annotations'>): Annotation[] {
  return (task.annotations ?? []).filter((a) => !a.deleted)
}

export function formatSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/** 把按行拆分的段落文本还原成连续文字：中文换行不插空格，英文换行补一个空格 */
export function flowText(s: string): string {
  return s
    .replace(/([\u3400-\u9fff\u3000-\u303f])\n(?=[\u3400-\u9fff\u3000-\u303f])/g, '$1')
    .replace(/\s*\n\s*/g, ' ')
}
