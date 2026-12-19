export type TaskScenario = '课程项目' | '论文阅读' | '实验报告' | '其他'
export type DeviceKind = 'phone' | 'tablet' | 'desktop'
export type SceneKind = 'classroom' | 'commute' | 'library' | 'dormitory'

export interface MaterialLocator {
  page?: number
  paragraph?: number
  timestamp?: number | null
}

export interface Material {
  id: string
  kind: 'pdf' | 'image' | 'audio' | 'note'
  name: string
  locator: MaterialLocator
  fingerprint: string
}

export interface Question {
  id: string
  text: string
  source: 'ocr' | 'audio' | 'handwriting' | 'manual'
  verified: boolean
}

export interface Progress {
  lastDevice: DeviceKind
  lastScene: SceneKind
  anchor: { materialId: string; page?: number; paragraph?: number } | null
  note: string
  updatedAt: string
}

export interface Task {
  id: string
  title: string
  description: string
  scenario: TaskScenario
  deadline: string
  materials: Material[]
  questions: Question[]
  nextSteps: string[]
  progress: Progress
  createdAt: string
  updatedAt: string
}

export interface ContinuityCard {
  schema: 'continuity-card/v1'
  cardId: string
  exportedAt: string
  task: Task
  baseVersion: number
}

export const SCENE_LABEL: Record<SceneKind, string> = {
  classroom: '课堂',
  commute: '通勤',
  library: '图书馆',
  dormitory: '宿舍',
}

export const DEVICE_LABEL: Record<DeviceKind, string> = {
  phone: '手机',
  tablet: '平板',
  desktop: '电脑',
}

export function emptyProgress(): Progress {
  return {
    lastDevice: 'desktop',
    lastScene: 'dormitory',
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
    scenario: partial.scenario ?? '课程项目',
    deadline: partial.deadline ?? '',
    materials: partial.materials ?? [],
    questions: partial.questions ?? [],
    nextSteps: partial.nextSteps ?? [],
    progress: partial.progress ?? emptyProgress(),
    createdAt: now,
    updatedAt: now,
  }
}
