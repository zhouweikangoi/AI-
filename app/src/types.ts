export type DeviceKind = 'phone' | 'tablet' | 'desktop'
export type MaterialKind = 'pdf' | 'image' | 'audio' | 'note'

export interface MaterialLocator {
  page?: number
  paragraph?: number
  timestamp?: number | null
}

export interface Material {
  id: string
  kind: MaterialKind
  name: string
  locator: MaterialLocator
  fingerprint: string
  /** 关联 IndexedDB 中存放的文件本体 id（PDF 可直接打开阅读） */
  fileId?: string
}

export interface Question {
  id: string
  text: string
  source: 'ocr' | 'audio' | 'handwriting' | 'manual'
  verified: boolean
}

export interface Progress {
  /** 最近一次编辑发生在哪台设备，由系统自动记录，用户无需填写 */
  lastDevice: DeviceKind
  /** 断点锚点：读到哪份材料的哪一页 */
  anchor: { materialId: string; page?: number; paragraph?: number } | null
  /** 断点备注：换设备后最有用的自由文本 */
  note: string
  updatedAt: string
}

export interface Task {
  id: string
  title: string
  description: string
  materials: Material[]
  questions: Question[]
  nextSteps: string[]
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

/** 由文件名推断材料类型，用户不必手动选 */
export function inferMaterialKind(name: string): MaterialKind {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  if (['pdf'].includes(ext)) return 'pdf'
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'heic'].includes(ext)) return 'image'
  if (['mp3', 'wav', 'm4a', 'aac', 'amr', 'ogg'].includes(ext)) return 'audio'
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
    id: crypto.randomUUID(),
    title: partial.title ?? '未命名任务',
    description: partial.description ?? '',
    materials: partial.materials ?? [],
    questions: partial.questions ?? [],
    nextSteps: partial.nextSteps ?? [],
    progress: partial.progress ?? emptyProgress(),
    createdAt: now,
    updatedAt: now,
  }
}
