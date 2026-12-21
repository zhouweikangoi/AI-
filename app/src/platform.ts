/**
 * 浏览器能力兜底层。
 * 手机常用局域网 http://192.168.x.x:8787 打开，这不是安全上下文：
 * crypto.randomUUID / crypto.subtle / navigator.clipboard / navigator.mediaDevices 会整体缺失。
 * 这里给出不依赖安全上下文的等价实现，避免「新建任务」「复制」「导入材料」直接报错。
 */

/** 生成 UUID：非安全上下文下用 getRandomValues 手写 v4 */
export function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

export type CopyResult = 'ok' | 'manual'

/**
 * 复制文本：优先 Clipboard API，失败或不可用时退回隐藏 textarea + execCommand。
 * 返回 'manual' 表示两条路都不通，调用方应提示用户手动选中复制。
 */
export async function copyText(text: string): Promise<CopyResult> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return 'ok'
    }
  } catch { /* 落到下面的兜底 */ }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.top = '-1000px'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    ta.setSelectionRange(0, text.length)
    const ok = document.execCommand('copy')
    ta.remove()
    return ok ? 'ok' : 'manual'
  } catch {
    return 'manual'
  }
}

/** 当前页面是否具备麦克风录音能力（局域网 http 下 mediaDevices 为 undefined） */
export function canRecord(): boolean {
  return typeof navigator.mediaDevices?.getUserMedia === 'function'
}
