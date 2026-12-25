/** 截止日期 → iCalendar（.ics）：系统日历、Outlook、飞书日历都能直接导入 */

export interface CalendarTask {
  id: string
  title: string
  course?: string
  /** 本地自然日 YYYY-MM-DD */
  dueAt: string
  note?: string
}

const pad = (n: number) => String(n).padStart(2, '0')

function parseDay(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const day = new Date(y, mo - 1, d)
  // 排除 2026-02-30 这类被 Date 自动进位的非法日期
  if (day.getFullYear() !== y || day.getMonth() !== mo - 1 || day.getDate() !== d) return null
  return day
}

const ymd = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`

function utcStamp(d: Date): string {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`
    + `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
}

/** ICS 文本转义：反斜杠、分号、逗号、换行 */
function escapeText(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n')
}

/** RFC 5545 折行：每行不超过 75 字节（UTF-8），续行以空格开头 */
function fold(line: string): string {
  const encoder = new TextEncoder()
  let out = ''
  let bytes = 0
  for (const ch of line) {
    const size = encoder.encode(ch).length
    if (bytes + size > 75 && bytes > 0) {
      out += '\r\n '
      bytes = 1
    }
    out += ch
    bytes += size
  }
  return out
}

/**
 * 生成包含这些任务截止日的日历文件；全天事件，提前一天提醒。
 * 没有合法截止日时返回空串，调用方据此提示。
 */
export function buildIcs(tasks: CalendarTask[], now = new Date()): string {
  const stamp = utcStamp(now)
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Jixu//Learning Tasks//CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ]
  let count = 0
  for (const t of tasks) {
    const due = parseDay(t.dueAt)
    if (!due) continue
    const end = new Date(due.getFullYear(), due.getMonth(), due.getDate() + 1)
    const course = t.course?.trim()
    const summary = `${course ? `【${course}】` : ''}${t.title.trim() || '学习任务'}截止`
    const description = [
      `截止：${t.dueAt.trim()}`,
      t.note?.trim() ? `上次做到：${t.note.trim()}` : '',
    ].filter(Boolean).join('\n')
    count++
    lines.push(
      'BEGIN:VEVENT',
      `UID:${t.id}@jixu`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${ymd(due)}`,
      `DTEND;VALUE=DATE:${ymd(end)}`,
      `SUMMARY:${escapeText(summary)}`,
      `DESCRIPTION:${escapeText(description)}`,
      'STATUS:CONFIRMED',
      'BEGIN:VALARM',
      'TRIGGER:-P1D',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeText(summary)}`,
      'END:VALARM',
      'END:VEVENT',
    )
  }
  if (!count) return ''
  lines.push('END:VCALENDAR')
  return `${lines.map(fold).join('\r\n')}\r\n`
}
