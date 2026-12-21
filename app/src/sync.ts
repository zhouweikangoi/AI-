import type { Task } from './types'

export interface Pairing { code: string; token: string }
export interface RemoteState { revision: number; tasks: Task[]; updatedAt: string }

const KEY_PAIR = 'continuity.pairing'
const KEY_BASE = 'continuity.base'
const KEY_REV = 'continuity.revision'

export class SyncError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

/** Blob 转 base64（分块读取，避免大文件一次性转字符串爆内存） */
export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer()
  const bytes = new Uint8Array(buf)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/** base64 转 Blob */
export function base64ToBlob(data: string, type: string): Blob {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: type || 'application/octet-stream' })
}

function apiBase(): string {
  // 与服务端同源托管时取当前域名；dev 模式回落到本地 8787
  return import.meta.env.DEV ? 'http://localhost:8787' : ''
}

/**
 * 模拟断网开关（仅用于演示与测试）。
 * 打开后所有同步请求立即失败，模拟"网络不通"，但不影响页面本身的使用。
 */
let simulatedOffline = false
export function setSimulatedOffline(v: boolean): void {
  simulatedOffline = v
}
export function isSimulatedOffline(): boolean {
  return simulatedOffline
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (simulatedOffline) {
    throw new SyncError('当前处于离线状态', 0)
  }
  let res: Response
  try {
    res = await fetch(apiBase() + path, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    })
  } catch {
    throw new SyncError('无法连接同步服务，请确认服务已启动', 0)
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new SyncError((data as { error?: string }).error || '请求失败', res.status)
  return data as T
}

export const syncApi = {
  create: () => request<Pairing>('/api/spaces', { method: 'POST', body: '{}' }),
  join: (code: string) => request<Pairing>('/api/spaces/join', {
    method: 'POST', body: JSON.stringify({ code }),
  }),
  pull: (code: string) => request<RemoteState>(`/api/spaces/${code}`, { method: 'GET' }),
  /** 上传文件本体到接续空间（按内容哈希索引） */
  putFile: async (code: string, token: string, hash: string, name: string, type: string, blob: Blob) => {
    const data = await blobToBase64(blob)
    return request<{ ok: true; hash: string; size: number }>(`/api/spaces/${code}/files/${hash}`, {
      method: 'PUT',
      body: JSON.stringify({ token, name, type, data }),
    })
  },
  /** 拉取文件本体 */
  getFile: (code: string, hash: string) =>
    request<{ hash: string; name: string; type: string; size: number; data: string }>(
      `/api/spaces/${code}/files/${hash}`, { method: 'GET' },
    ),
  push: (code: string, token: string, baseRevision: number, tasks: Task[]) =>
    request<{ ok: true; revision: number }>(`/api/spaces/${code}`, {
      method: 'POST',
      body: JSON.stringify({ token, baseRevision, tasks }),
    }),
  /** 带最新基线重试的推送：409 时用服务端返回的 revision 再试一次 */
  pushWithRetry: async (
    code: string,
    token: string,
    baseRevision: number,
    tasks: Task[],
    mergeRemote: (remote: RemoteState) => Task[],
  ): Promise<{ revision: number; tasks: Task[] }> => {
    try {
      const res = await syncApi.push(code, token, baseRevision, tasks)
      return { revision: res.revision, tasks }
    } catch (e) {
      if (!(e instanceof SyncError) || e.status !== 409) throw e
      // 基线过期：拉取服务端最新状态，合并后以最新 revision 重试
      const remote = await syncApi.pull(code)
      const merged = mergeRemote(remote)
      const res = await syncApi.push(code, token, remote.revision, merged)
      return { revision: res.revision, tasks: merged }
    }
  },
}

export function loadPairing(): Pairing | null {
  try {
    const raw = localStorage.getItem(KEY_PAIR)
    return raw ? (JSON.parse(raw) as Pairing) : null
  } catch {
    return null
  }
}
export function savePairing(p: Pairing | null): void {
  if (p) localStorage.setItem(KEY_PAIR, JSON.stringify(p))
  else localStorage.removeItem(KEY_PAIR)
}

export function loadBase(): Task[] {
  try {
    const raw = localStorage.getItem(KEY_BASE)
    return raw ? (JSON.parse(raw) as Task[]) : []
  } catch {
    return []
  }
}
export function saveBase(tasks: Task[]): void {
  localStorage.setItem(KEY_BASE, JSON.stringify(tasks))
}
export function loadRevision(): number {
  return Number(localStorage.getItem(KEY_REV) || 0)
}
export function saveRevision(rev: number): void {
  localStorage.setItem(KEY_REV, String(rev))
}

/**
 * 已上传到接续空间的文件指纹。
 * 服务端按哈希去重，但重复 PUT 仍要传一遍整份文件的 base64，
 * 大 PDF/录音每次打开任务页都重传一遍代价太高，这里记一笔便于跳过。
 */
const KEY_UPLOADED = 'continuity.uploaded'

function loadUploadedMap(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(KEY_UPLOADED)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string[]>) : {}
  } catch {
    return {}
  }
}

export function isUploaded(code: string, hash: string): boolean {
  if (!hash) return false
  return (loadUploadedMap()[code] ?? []).includes(hash)
}

export function markUploaded(code: string, hash: string): void {
  if (!hash) return
  try {
    const map = loadUploadedMap()
    const list = map[code] ?? []
    if (!list.includes(hash)) map[code] = [...list, hash]
    localStorage.setItem(KEY_UPLOADED, JSON.stringify(map))
  } catch { /* 记不下就下次再传 */ }
}

/**
 * 任务「内容签名」：剔除 updatedAt、progress.updatedAt、progress.lastDevice 这些
 * 每次本地保存都会变化的系统字段，只保留用户可见的真实内容。
 * 同步判定与待同步计数都必须以它为准，否则每次保存都会被误判为「有新改动」。
 */
export function contentSignature(t: Task): string {
  return JSON.stringify({
    ...t,
    updatedAt: '',
    progress: { ...t.progress, updatedAt: '', lastDevice: '' },
  })
}

/** 本地内容是否相对同步基线真的发生了变化 */
export function hasLocalChanges(local: Task[], base: Task[]): boolean {
  if (local.length !== base.length) return true
  const baseMap = new Map(base.map((t) => [t.id, t]))
  return local.some((t) => {
    const b = baseMap.get(t.id)
    return !b || contentSignature(b) !== contentSignature(t)
  })
}

/**
 * 统计本地有多少条任务尚未同步到接续空间。
 * 以「上次成功同步时的基线」为参照逐条比对，产出可展示的待同步条数。
 * 这是离线演示的核心：让"断网期间攒了多少改动"看得见。
 */
export function countPending(local: Task[], base: Task[]): number {
  const baseMap = new Map(base.map((t) => [t.id, t]))
  let pending = 0
  for (const t of local) {
    const b = baseMap.get(t.id)
    if (!b) { pending++; continue }
    if (contentSignature(b) !== contentSignature(t)) pending++
  }
  return pending
}
