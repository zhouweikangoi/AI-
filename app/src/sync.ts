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

function apiBase(): string {
  // 与服务端同源托管时取当前域名；dev 模式回落到本地 8787
  return import.meta.env.DEV ? 'http://localhost:8787' : ''
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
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
  push: (code: string, token: string, baseRevision: number, tasks: Task[]) =>
    request<{ ok: true; revision: number }>(`/api/spaces/${code}`, {
      method: 'POST',
      body: JSON.stringify({ token, baseRevision, tasks }),
    }),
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
