import type { DeviceKind } from './types'

export interface DeviceCapabilities {
  /** 这张端侧卡片上的一句话定位 */
  tagline: string
  importPdf: boolean
  importAudio: boolean
  record: boolean
  /** 允许在 PDF 里高亮、写段落笔记、手写、删除批注 */
  annotatePdf: boolean
  /** 允许编辑/复制/导出参考文献与移除材料 */
  manageCitations: boolean
  useAi: boolean
  deleteTask: boolean
}

/**
 * F10 的唯一能力来源：真实界面按这里裁剪，三端对照表也由它生成。
 * 不是按宽度简单缩排，而是同一份任务在不同端上只出现各自适合的操作。
 */
export const DEVICE_CAPABILITIES: Record<DeviceKind, DeviceCapabilities> = {
  phone: {
    tagline: '随手记',
    importPdf: false,
    importAudio: false,
    record: true,
    annotatePdf: false,
    manageCitations: false,
    useAi: false,
    deleteTask: false,
  },
  tablet: {
    tagline: '读与批注',
    importPdf: false,
    importAudio: false,
    record: false,
    annotatePdf: true,
    manageCitations: false,
    useAi: false,
    deleteTask: false,
  },
  desktop: {
    tagline: '完整整理',
    importPdf: true,
    importAudio: true,
    record: true,
    annotatePdf: true,
    manageCitations: true,
    useAi: true,
    deleteTask: true,
  },
}

export interface CapabilityRow {
  label: string
  phone: string
  tablet: string
  desktop: string
}

export const CAPABILITY_ROWS: CapabilityRow[] = [
  { label: '继续、记进度备注', phone: '完整', tablet: '完整', desktop: '完整' },
  { label: '课堂录音', phone: '可', tablet: '—', desktop: '可' },
  { label: '读 PDF', phone: '只读', tablet: '可批注', desktop: '可批注' },
  { label: '导入 PDF / 音频', phone: '—', tablet: '—', desktop: '可' },
  { label: '引用管理与导出', phone: '—', tablet: '—', desktop: '可' },
  { label: 'AI 下一步与问材料', phone: '—', tablet: '—', desktop: '可' },
  { label: '删除任务', phone: '—', tablet: '—', desktop: '可' },
]

/** 只接受三种合法值；URL 里的 ?device=phone|tablet|desktop 用于演示和自动化验证。 */
export function deviceOverrideFromSearch(search: string): DeviceKind | null {
  const value = new URLSearchParams(search).get('device')
  return value === 'phone' || value === 'tablet' || value === 'desktop' ? value : null
}
