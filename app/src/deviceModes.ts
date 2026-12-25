import type { DeviceKind } from './types'

export interface DeviceCapabilities {
  /** 这张端侧卡片上的一句话定位 */
  tagline: string
  importPdf: boolean
  importAudio: boolean
  record: boolean
  /** 允许在 PDF 里划词高亮、写段落笔记 */
  annotatePdf: boolean
  /** 允许手写笔迹：小屏手指画字不可用，只给有触控笔的平板与电脑 */
  ink: boolean
  /** 允许编辑参考文献、复制 GB/T 7714 */
  manageCitations: boolean
  /** 允许把参考文献导出成文件（.bib / .ris） */
  exportBib: boolean
  useAi: boolean
  deleteTask: boolean
}

/**
 * 三端能力的唯一来源：真实界面按这里裁剪，三端对照表也由它生成。
 * 只保留真实的硬件/交互差异——手机同样能导入材料、标重点、记笔记、问 AI；
 * 手机不做手写（手指写不清）、不做引用整理与删除任务（误触代价高）；
 * 平板多一支笔和引用整理；电脑再做导出与删除这类整理动作。
 */
export const DEVICE_CAPABILITIES: Record<DeviceKind, DeviceCapabilities> = {
  phone: {
    tagline: '随手读、随手标',
    importPdf: true,
    importAudio: true,
    record: true,
    annotatePdf: true,
    ink: false,
    manageCitations: false,
    exportBib: false,
    useAi: true,
    deleteTask: false,
  },
  tablet: {
    tagline: '读、批注、整引用',
    importPdf: true,
    importAudio: true,
    record: true,
    annotatePdf: true,
    ink: true,
    manageCitations: true,
    exportBib: false,
    useAi: true,
    deleteTask: false,
  },
  desktop: {
    tagline: '完整整理与交付',
    importPdf: true,
    importAudio: true,
    record: true,
    annotatePdf: true,
    ink: true,
    manageCitations: true,
    exportBib: true,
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
  { label: '截止日期加入日历（.ics）', phone: '可', tablet: '可', desktop: '可' },
  { label: '导入 PDF / 音频', phone: '可', tablet: '可', desktop: '可' },
  { label: '课堂录音', phone: '可', tablet: '可', desktop: '可' },
  { label: '读 PDF、高亮与段落笔记', phone: '可', tablet: '可', desktop: '可' },
  { label: 'AI 下一步与问材料', phone: '可', tablet: '可', desktop: '可' },
  { label: '手写批注', phone: '—', tablet: '可', desktop: '可' },
  { label: '引用编辑、复制 GB/T 7714', phone: '—', tablet: '可', desktop: '可' },
  { label: '导出 .bib / .ris', phone: '—', tablet: '—', desktop: '可' },
  { label: '删除任务', phone: '—', tablet: '—', desktop: '可' },
]

/** 只接受三种合法值；URL 里的 ?device=phone|tablet|desktop 用于演示和自动化验证。 */
export function deviceOverrideFromSearch(search: string): DeviceKind | null {
  const value = new URLSearchParams(search).get('device')
  return value === 'phone' || value === 'tablet' || value === 'desktop' ? value : null
}
