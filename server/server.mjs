// 轻量同步服务端：零第三方依赖，仅用 Node 内置模块。
// 一个端口同时提供 API 与前端静态文件，手机/平板/电脑访问同一地址即可自动接续。
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DIST = path.resolve(__dirname, '..', 'app', 'dist')
const DATA_FILE = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(__dirname, 'data', 'spaces.json')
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
    'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  })
  res.end(body)
}

const DEFAULT_BODY_LIMIT = 5e6
// 音频/PDF 走 base64 上传，体积远大于任务元数据，单独放宽上限
const FILE_BODY_LIMIT = 120e6

function readBody(req, limit = DEFAULT_BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => {
      chunks.push(c)
      if (Buffer.concat(chunks).length > limit) { reject(new Error('请求体过大')); req.destroy() }
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) }
      catch (e) { reject(e) }
    })
    req.on('error', reject)
  })
}

/* ---------- AI 代理：OpenAI 兼容协议（DeepSeek / OpenAI / 硅基流动等） ---------- */
// API Key 由客户端每次请求携带，服务端不落盘、不写日志；也可用环境变量兜底。

function aiConfig(body, keyName = 'config') {
  const c = (body && body[keyName]) || {}
  const baseUrl = String(c.baseUrl || process.env.AI_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, '')
  const apiKey = String(c.apiKey || process.env.AI_API_KEY || '')
  const model = String(c.model || process.env.AI_MODEL || 'deepseek-chat')
  return { baseUrl, apiKey, model }
}

async function aiChat(body) {
  const { baseUrl, apiKey, model } = aiConfig(body)
  if (!apiKey) return { status: 400, error: '尚未配置模型 API Key，请在「模型设置」里填写' }
  if (!Array.isArray(body.messages) || body.messages.length === 0) return { status: 400, error: 'messages 不能为空' }
  let upstream
  try {
    upstream = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: body.messages,
        temperature: typeof body.temperature === 'number' ? body.temperature : 0.3,
        stream: false,
      }),
      signal: AbortSignal.timeout(90_000),
    })
  } catch (e) {
    return { status: 502, error: `无法连接模型服务：${e instanceof Error ? e.message : '网络错误'}` }
  }
  const data = await upstream.json().catch(() => ({}))
  if (!upstream.ok) {
    return { status: 502, error: data?.error?.message || `模型服务返回 ${upstream.status}` }
  }
  const content = data?.choices?.[0]?.message?.content ?? ''
  if (!content) return { status: 502, error: '模型没有返回内容' }
  return { status: 200, data: { content, model: data.model || model, usage: data.usage || null } }
}

async function aiTranscribe(body) {
  const c = body.config || {}
  const { baseUrl, apiKey, model } = aiConfig({
    config: {
      ...c,
      baseUrl: c.asrBaseUrl || c.baseUrl || process.env.ASR_BASE_URL,
      model: c.asrModel || c.model || process.env.ASR_MODEL,
    },
  })
  if (!apiKey) return { status: 400, error: '尚未配置语音转写模型，请在「模型设置」里填写' }
  if (!body.audio) return { status: 400, error: '缺少音频数据' }

  const buf = Buffer.from(String(body.audio), 'base64')
  const tryOnce = async (rich) => {
    const form = new FormData()
    form.append('file', new File([buf], body.name || 'audio.webm', { type: body.mime || 'audio/webm' }))
    form.append('model', model)
    if (body.language) form.append('language', body.language)
    if (rich) {
      form.append('response_format', 'verbose_json')
      form.append('timestamp_granularities[]', 'segment')
    }
    return fetch(`${baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(120_000),
    })
  }

  let upstream
  try {
    upstream = await tryOnce(true)
    if (!upstream.ok) {
      const text = await upstream.text().catch(() => '')
      // 部分模型不支持 verbose_json / 分段时间戳：退回最小请求，只取全文
      if (upstream.status === 400 && /verbose|timestamp|response_format/i.test(text)) {
        upstream = await tryOnce(false)
      } else {
        return { status: 502, error: parseUpstreamError(text) || `转写服务返回 ${upstream.status}` }
      }
    }
  } catch (e) {
    return { status: 502, error: `无法连接转写服务：${e instanceof Error ? e.message : '网络错误'}` }
  }
  const data = await upstream.json().catch(() => ({}))
  if (!upstream.ok) {
    return { status: 502, error: data?.error?.message || `转写服务返回 ${upstream.status}` }
  }
  const segments = Array.isArray(data.segments)
    ? data.segments.map((s, i) => ({
        id: `seg-${i}`,
        start: Number(s.start) || 0,
        end: Number(s.end) || Number(s.start) || 0,
        text: String(s.text || '').trim(),
      })).filter((s) => s.text)
    : []
  const text = String(data.text || segments.map((s) => s.text).join('')).trim()
  if (!text) return { status: 502, error: '转写结果为空' }
  return {
    status: 200,
    data: {
      text,
      language: data.language || body.language || '',
      duration: Number(data.duration) || Number(body.duration) || 0,
      segments,
    },
  }
}

function parseUpstreamError(text) {
  try {
    const d = JSON.parse(text)
    return d?.error?.message || d?.message || ''
  } catch {
    return ''
  }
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
  const file = path.resolve(DIST, '.' + rel)
  // 用相对路径判断是否越出 DIST，避免 dist-evil 这类同前缀目录绕过 startsWith。
  const relative = path.relative(DIST, file)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return json(res, 403, { error: 'forbidden' })
  }
  const target = fs.existsSync(file) && fs.statSync(file).isFile()
    ? file
    : path.join(DIST, 'index.html')
  fs.readFile(target, (err, buf) => {
    if (err) { res.writeHead(404); res.end('not found'); return }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(target)] || 'application/octet-stream' })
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
        const body = await readBody(req, FILE_BODY_LIMIT)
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

    // AI 对话代理（OpenAI 兼容 /chat/completions）
    if (p === '/api/ai/chat' && req.method === 'POST') {
      const body = await readBody(req, 2e6)
      const out = await aiChat(body)
      return json(res, out.status, out.status === 200 ? out.data : { error: out.error })
    }

    // AI 语音转写代理（OpenAI 兼容 /audio/transcriptions）
    if (p === '/api/ai/transcribe' && req.method === 'POST') {
      const body = await readBody(req, FILE_BODY_LIMIT)
      const out = await aiTranscribe(body)
      return json(res, out.status, out.status === 200 ? out.data : { error: out.error })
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
