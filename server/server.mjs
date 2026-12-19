// 轻量同步服务端：零第三方依赖，仅用 Node 内置模块。
// 一个端口同时提供 API 与前端静态文件，手机/平板/电脑访问同一地址即可自动接续。
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DIST = path.resolve(__dirname, '..', 'app', 'dist')
const DATA_FILE = path.join(__dirname, 'data', 'spaces.json')
const PORT = Number(process.env.PORT || 8787)

let spaces = {}
try {
  spaces = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))
} catch {
  spaces = {}
}

// 原子写入：先写临时文件再改名，避免中途断电损坏数据
function persist() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true })
  const tmp = DATA_FILE + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(spaces, null, 2))
  fs.renameSync(tmp, DATA_FILE)
}

function genCode() {
  let code
  do { code = String(crypto.randomInt(100000, 1000000)) } while (spaces[code])
  return code
}
const genToken = () => crypto.randomBytes(16).toString('hex')

function json(res, status, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => {
      chunks.push(c)
      if (Buffer.concat(chunks).length > 5e6) { reject(new Error('请求体过大')); req.destroy() }
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) }
      catch (e) { reject(e) }
    })
    req.on('error', reject)
  })
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

function serveStatic(res, pathname) {
  let rel = decodeURIComponent(pathname)
  if (rel === '/' || rel === '') rel = '/index.html'
  let file = path.join(DIST, rel)
  if (!file.startsWith(DIST)) return json(res, 403, { error: 'forbidden' })
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) file = path.join(DIST, 'index.html')
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); res.end('not found'); return }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' })
    res.end(buf)
  })
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
  const p = url.pathname
  if (req.method === 'OPTIONS') return json(res, 204, {})

  try {
    if (p === '/api/health' && req.method === 'GET') {
      return json(res, 200, { ok: true, spaces: Object.keys(spaces).length, ts: Date.now() })
    }

    // 创建接续空间：返回 6 位配对码与写凭证
    if (p === '/api/spaces' && req.method === 'POST') {
      const code = genCode()
      const token = genToken()
      const now = new Date().toISOString()
      spaces[code] = { code, token, revision: 0, tasks: [], createdAt: now, updatedAt: now }
      persist()
      return json(res, 200, { code, token })
    }

    // 用配对码加入：拿到同一个写凭证
    if (p === '/api/spaces/join' && req.method === 'POST') {
      const body = await readBody(req)
      const code = String(body.code || '').trim()
      const s = spaces[code]
      if (!s) return json(res, 404, { error: '配对码不存在或已过期' })
      return json(res, 200, { code, token: s.token })
    }

    const m = p.match(/^\/api\/spaces\/(\d{6})$/)
    if (m) {
      const code = m[1]
      const s = spaces[code]
      if (!s) return json(res, 404, { error: '配对码不存在' })

      // 拉取当前状态
      if (req.method === 'GET') {
        return json(res, 200, { revision: s.revision, tasks: s.tasks, updatedAt: s.updatedAt })
      }

      // 推送：带基线版本号做乐观锁冲突检测
      if (req.method === 'POST') {
        const body = await readBody(req)
        if (body.token !== s.token) return json(res, 403, { error: '写入凭证无效' })
        if (!Array.isArray(body.tasks)) return json(res, 400, { error: 'tasks 必须是数组' })
        if (Number(body.baseRevision) !== s.revision) {
          return json(res, 409, {
            conflict: true, revision: s.revision, tasks: s.tasks, updatedAt: s.updatedAt,
          })
        }
        s.tasks = body.tasks
        s.revision += 1
        s.updatedAt = new Date().toISOString()
        persist()
        return json(res, 200, { ok: true, revision: s.revision, updatedAt: s.updatedAt })
      }
    }

    // 文件本体：按内容哈希索引，随接续空间同步
    // 任务同步只带元数据与页码；PDF 体积大，走独立通道，其他设备按需拉取
    const fm = p.match(/^\/api\/spaces\/(\d{6})\/files\/([a-f0-9]{16})$/)
    if (fm) {
      const [, code, hash] = fm
      const s = spaces[code]
      if (!s) return json(res, 404, { error: '配对码不存在' })

      // 上传文件（base64）
      if (req.method === 'PUT') {
        const body = await readBody(req)
        if (body.token !== s.token) return json(res, 403, { error: '写入凭证无效' })
        const b64 = String(body.data || '')
        const buf = Buffer.from(b64, 'base64')
        if (!s.files) s.files = {}
        if (!s.files[hash]) {
          s.files[hash] = { name: body.name || 'file', type: body.type || '', size: buf.length, data: buf.toString('base64') }
          persist()
        }
        return json(res, 200, { ok: true, hash, size: buf.length })
      }

      // 下载文件
      if (req.method === 'GET') {
        const f = s.files?.[hash]
        if (!f) return json(res, 404, { error: '文件不存在' })
        return json(res, 200, { hash, name: f.name, type: f.type, size: f.size, data: f.data })
      }
    }

    if (p.startsWith('/api/')) return json(res, 404, { error: '接口不存在' })
    return serveStatic(res, p)
  } catch (e) {
    return json(res, 400, { error: e instanceof Error ? e.message : '请求失败' })
  }
})

server.listen(PORT, () => {
  console.log(`同步服务已启动：http://localhost:${PORT}`)
  console.log(`前端页面：http://localhost:${PORT}/ （需先构建 app/dist）`)
})
