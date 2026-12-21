import type { PageLayout, Task } from './types'

const DB_NAME = 'continuity-learning'
const DB_VERSION = 3
const TASK_STORE = 'tasks'
const BLOB_STORE = 'files'
const PAGE_STORE = 'pages'

export interface StoredPageLayout extends PageLayout {
  key: string
  docKey: string
  extractedAt: string
}

export interface StoredFile {
  id: string
  name: string
  type: string
  size: number
  blob: Blob
  addedAt: string
}

let dbPromise: Promise<IDBDatabase> | null = null

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  const p = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(TASK_STORE)) {
        const store = db.createObjectStore(TASK_STORE, { keyPath: 'id' })
        store.createIndex('updatedAt', 'updatedAt', { unique: false })
      }
      if (!db.objectStoreNames.contains(BLOB_STORE)) {
        db.createObjectStore(BLOB_STORE, { keyPath: 'id' })
      }
      // v3：PDF 段落版面缓存（key = docKey:page），供段落锚点与 AI 检索复用
      if (!db.objectStoreNames.contains(PAGE_STORE)) {
        const pageStore = db.createObjectStore(PAGE_STORE, { keyPath: 'key' })
        pageStore.createIndex('docKey', 'docKey', { unique: false })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
    // 旧连接未关闭会导致版本升级被阻塞。此时明确报错，而不是让所有事务静默挂起。
    req.onblocked = () => reject(new Error('数据库升级被其他标签页阻塞，请关闭其他页面后重试'))
  }).catch((e) => {
    // 失败后清空缓存，允许下次重试
    dbPromise = null
    throw e
  })
  dbPromise = p
  return p
}

/** 给 IndexedDB 事务加超时保护：避免异常情况下调用方永久挂起 */
function withTimeout<T>(p: Promise<T>, ms = 8000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('本地存储操作超时')), ms)
    p.then(
      (v) => { clearTimeout(timer); resolve(v) },
      (e) => { clearTimeout(timer); reject(e) },
    )
  })
}

/* ---------- 任务 ---------- */

export async function listTasks(): Promise<Task[]> {
  const db = await withTimeout(openDB())
  return new Promise((resolve, reject) => {
    const tx = db.transaction(TASK_STORE, 'readonly')
    const req = tx.objectStore(TASK_STORE).getAll()
    req.onsuccess = () => resolve((req.result as Task[]).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
    req.onerror = () => reject(req.error)
  })
}

export async function getTask(id: string): Promise<Task | undefined> {
  const db = await withTimeout(openDB())
  return new Promise((resolve, reject) => {
    const req = db.transaction(TASK_STORE, 'readonly').objectStore(TASK_STORE).get(id)
    req.onsuccess = () => resolve(req.result as Task | undefined)
    req.onerror = () => reject(req.error)
  })
}

export async function putTask(task: Task): Promise<void> {
  const db = await withTimeout(openDB())
  return new Promise((resolve, reject) => {
    const tx = db.transaction(TASK_STORE, 'readwrite')
    tx.objectStore(TASK_STORE).put(task)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

export async function deleteTask(id: string): Promise<void> {
  const db = await withTimeout(openDB())
  return new Promise((resolve, reject) => {
    const tx = db.transaction(TASK_STORE, 'readwrite')
    tx.objectStore(TASK_STORE).delete(id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

/* ---------- 文件（PDF 本体） ---------- */

export async function putFile(file: StoredFile): Promise<void> {
  const db = await withTimeout(openDB())
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BLOB_STORE, 'readwrite')
    tx.objectStore(BLOB_STORE).put(file)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

export async function getFile(id: string): Promise<StoredFile | undefined> {
  const db = await withTimeout(openDB())
  return new Promise((resolve, reject) => {
    const req = db.transaction(BLOB_STORE, 'readonly').objectStore(BLOB_STORE).get(id)
    req.onsuccess = () => resolve(req.result as StoredFile | undefined)
    req.onerror = () => reject(req.error)
  })
}

export async function deleteFile(id: string): Promise<void> {
  const db = await withTimeout(openDB())
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BLOB_STORE, 'readwrite')
    tx.objectStore(BLOB_STORE).delete(id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

/* ---------- 段落版面缓存 ---------- */

export async function getPageLayout(docKey: string, page: number): Promise<StoredPageLayout | undefined> {
  const db = await withTimeout(openDB())
  return new Promise((resolve, reject) => {
    const req = db.transaction(PAGE_STORE, 'readonly').objectStore(PAGE_STORE).get(`${docKey}:${page}`)
    req.onsuccess = () => resolve(req.result as StoredPageLayout | undefined)
    req.onerror = () => reject(req.error)
  })
}

export async function putPageLayout(layout: PageLayout, docKey: string): Promise<void> {
  const db = await withTimeout(openDB())
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PAGE_STORE, 'readwrite')
    tx.objectStore(PAGE_STORE).put({ ...layout, key: `${docKey}:${layout.page}`, docKey, extractedAt: new Date().toISOString() })
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

export async function listPageLayouts(docKey: string): Promise<StoredPageLayout[]> {
  const db = await withTimeout(openDB())
  return new Promise((resolve, reject) => {
    const req = db.transaction(PAGE_STORE, 'readonly').objectStore(PAGE_STORE).index('docKey').getAll(docKey)
    req.onsuccess = () => resolve((req.result as StoredPageLayout[]).sort((a, b) => a.page - b.page))
    req.onerror = () => reject(req.error)
  })
}

/**
 * 计算内容指纹，用于识别材料是否在另一端被改动（F11 的前提）。
 * 局域网 http 下 crypto.subtle 不存在，退化用 FNV-1a 双种子哈希：
 * 这里只需要「同一文件稳定得同一值」，不承担加密用途。
 */
export async function fingerprint(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer()
  if (crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', buf)
    return Array.from(new Uint8Array(digest).slice(0, 8))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  }
  const bytes = new Uint8Array(buf)
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 0x01000193) >>> 0
    h2 = Math.imul(h2 + bytes[i] + 1, 0x85ebca6b) >>> 0
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
}
