import type { ContinuityCard, Task } from './types'

const SCHEMA = 'continuity-card/v1' as const

export function buildCard(task: Task): ContinuityCard {
  return {
    schema: SCHEMA,
    cardId: crypto.randomUUID(),
    exportedAt: new Date().toISOString(),
    task,
    baseVersion: 1,
  }
}

export function serializeCard(card: ContinuityCard): string {
  return JSON.stringify(card, null, 2)
}

export function parseCard(text: string): ContinuityCard {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('文件不是有效的 JSON')
  }
  const c = data as Partial<ContinuityCard>
  if (c.schema !== SCHEMA) throw new Error('接续卡版本不匹配或格式不正确')
  if (!c.task || !c.task.id) throw new Error('接续卡缺少任务主体')
  if (!Array.isArray(c.task.materials) || !Array.isArray(c.task.questions)) {
    throw new Error('接续卡结构不完整')
  }
  return c as ContinuityCard
}

export function downloadCard(card: ContinuityCard): void {
  const blob = new Blob([serializeCard(card)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  const safe = card.task.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || 'task'
  a.download = `接续卡_${safe}_${Date.now()}.json`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function readCardFile(file: File): Promise<ContinuityCard> {
  return file.text().then(parseCard)
}
