// 服务端黑盒测试：拉起真实进程，走真实 HTTP，不依赖任何第三方测试库。
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SERVER = path.resolve(__dirname, '..', 'server.mjs')
const DIST = path.resolve(__dirname, '..', '..', 'app', 'dist')

let tmpDir
let dataFile
let port
let base
let child

/** 找一个空闲端口，避免和本机正在跑的服务撞车。 */
async function freePort() {
  const srv = net.createServer()
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const { port: p } = srv.address()
  await new Promise((resolve) => srv.close(resolve))
  return p
}

function startServer() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        PORT: String(port),
        DATA_FILE: dataFile,
        AI_API_KEY: '',
        AI_BASE_URL: '',
        ASR_BASE_URL: '',
        ASR_API_KEY: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    const timer = setTimeout(() => {
      proc.kill()
      reject(new Error(`服务启动超时：${out}`))
    }, 8000)
    timer.unref()
    const onData = (chunk) => {
      out += chunk.toString()
      if (out.includes('同步服务已启动')) {
        clearTimeout(timer)
        resolve(proc)
      }
    }
    proc.stdout.on('data', onData)
    proc.stderr.on('data', onData)
    proc.on('exit', (code) => {
      clearTimeout(timer)
      if (!out.includes('同步服务已启动')) {
        reject(new Error(`服务提前退出（${code}）：${out}`))
      }
    })
  })
}

async function stopServer(proc) {
  if (!proc || proc.exitCode !== null) return
  await new Promise((resolve) => {
    proc.once('exit', resolve)
    proc.kill()
  })
}

async function request(pathname, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(base + pathname, {
    method,
    headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })
  const text = await res.text()
  let parsed = text
  try {
    parsed = JSON.parse(text)
  } catch {
    // 静态文件不是 JSON，保留原文。
  }
  return { status: res.status, headers: res.headers, body: parsed }
}

/** fetch 会先把 ../ 规范化掉，测路径穿越必须用原始请求行。 */
function rawRequest(rawPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: rawPath, method },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        )
      },
    )
    req.on('error', reject)
    req.end()
  })
}

/* ---------- 本地假上游，验证 AI 代理的请求格式与错误处理 ---------- */

let upstreamHandler = null
let lastUpstream = null
let mockServer
let mockBase

async function startMockUpstream() {
  mockServer = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const raw = Buffer.concat(chunks)
      lastUpstream = { method: req.method, url: req.url, headers: req.headers, raw }
      upstreamHandler(req, res, raw)
    })
  })
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve))
  mockBase = `http://127.0.0.1:${mockServer.address().port}/v1`
}

function mockJson(status, payload) {
  upstreamHandler = (_req, res) => {
    const body = JSON.stringify(payload)
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(body)
  }
}

let space

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jixu-server-test-'))
  dataFile = path.join(tmpDir, 'spaces.json')
  port = await freePort()
  base = `http://127.0.0.1:${port}`
  child = await startServer()
  await startMockUpstream()
})

after(async () => {
  await stopServer(child)
  if (mockServer) await new Promise((resolve) => mockServer.close(resolve))
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

test('健康检查返回空状态和 CORS/缓存头', async () => {
  const res = await request('/api/health')
  assert.equal(res.status, 200)
  assert.equal(res.body.ok, true)
  assert.equal(res.body.spaces, 0)
  assert.equal(typeof res.body.ts, 'number')
  assert.equal(res.headers.get('access-control-allow-origin'), '*')
  assert.equal(res.headers.get('cache-control'), 'no-store')
})

test('OPTIONS 预检返回 204 与允许的方法', async () => {
  const res = await request('/api/spaces', { method: 'OPTIONS' })
  assert.equal(res.status, 204)
  assert.equal(res.headers.get('access-control-allow-origin'), '*')
  assert.match(res.headers.get('access-control-allow-methods'), /POST/)
  assert.match(res.headers.get('access-control-allow-headers'), /Content-Type/i)
})

test('创建接续空间：6 位配对码 + 32 位写凭证', async () => {
  const res = await request('/api/spaces', { method: 'POST' })
  assert.equal(res.status, 200)
  assert.match(res.body.code, /^\d{6}$/)
  assert.match(res.body.token, /^[a-f0-9]{32}$/)
  space = res.body

  const health = await request('/api/health')
  assert.equal(health.body.spaces, 1)
})

test('加入空间：配对码正确拿同一凭证，错误/缺失返回 404', async () => {
  const ok = await request('/api/spaces/join', { method: 'POST', body: { code: space.code } })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.token, space.token)

  const wrong = await request('/api/spaces/join', { method: 'POST', body: { code: '000000' } })
  assert.equal(wrong.status, 404)
  assert.equal(wrong.body.error, '配对码不存在或已过期')

  const empty = await request('/api/spaces/join', { method: 'POST', body: {} })
  assert.equal(empty.status, 404)
})

test('非法 JSON 返回 400，空请求体按空对象落到配对码不存在', async () => {
  const bad = await request('/api/spaces/join', { method: 'POST', body: '{bad json' })
  assert.equal(bad.status, 400)
  assert.equal(typeof bad.body.error, 'string')

  const noBody = await fetch(base + '/api/spaces/join', { method: 'POST' })
  const res = await noBody.json()
  assert.equal(noBody.status, 404, '空请求体按 {} 解析，落到配对码不存在')
  assert.equal(res.error, '配对码不存在或已过期')
})

test('拉取状态：初始 revision 0、tasks 为空', async () => {
  const res = await request(`/api/spaces/${space.code}`)
  assert.equal(res.status, 200)
  assert.equal(res.body.revision, 0)
  assert.deepEqual(res.body.tasks, [])
  assert.equal(typeof res.body.updatedAt, 'string')
})

test('不存在的配对码返回 404，且不会泄露其它空间', async () => {
  const res = await request('/api/spaces/999999')
  assert.equal(res.status, 404)
  assert.equal(res.body.error, '配对码不存在')

  const push = await request('/api/spaces/999999', { method: 'POST', body: { token: space.token, baseRevision: 0, tasks: [] } })
  assert.equal(push.status, 404)
})

test('推送：校验写凭证与 tasks 类型', async () => {
  const noToken = await request(`/api/spaces/${space.code}`, { method: 'POST', body: { baseRevision: 0, tasks: [] } })
  assert.equal(noToken.status, 403)
  assert.equal(noToken.body.error, '写入凭证无效')

  const badToken = await request(`/api/spaces/${space.code}`, { method: 'POST', body: { token: 'deadbeef', baseRevision: 0, tasks: [] } })
  assert.equal(badToken.status, 403)

  const badTasks = await request(`/api/spaces/${space.code}`, { method: 'POST', body: { token: space.token, baseRevision: 0, tasks: 'oops' } })
  assert.equal(badTasks.status, 400)
  assert.equal(badTasks.body.error, 'tasks 必须是数组')
})

test('推送：基线版本不一致返回 409 和当前数据，成功后 revision 递增', async () => {
  const tasks = [{ id: 't1', title: '第三章', payload: { any: 'thing' }, updatedAt: '2026-12-21T09:00:00.000Z' }]
  const stale = await request(`/api/spaces/${space.code}`, { method: 'POST', body: { token: space.token, baseRevision: 5, tasks } })
  assert.equal(stale.status, 409)
  assert.equal(stale.body.conflict, true)
  assert.equal(stale.body.revision, 0)
  assert.deepEqual(stale.body.tasks, [])

  const ok = await request(`/api/spaces/${space.code}`, { method: 'POST', body: { token: space.token, baseRevision: 0, tasks } })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.ok, true)
  assert.equal(ok.body.revision, 1)
  assert.equal(typeof ok.body.updatedAt, 'string')

  const state = await request(`/api/spaces/${space.code}`)
  assert.equal(state.body.revision, 1)
  assert.deepEqual(state.body.tasks, tasks)

  // 拿旧基线再推：必须拿到当前 revision 与 tasks，而不是覆盖。
  const conflict = await request(`/api/spaces/${space.code}`, { method: 'POST', body: { token: space.token, baseRevision: 0, tasks: [] } })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.body.revision, 1)
  assert.deepEqual(conflict.body.tasks, tasks)
})

test('文件通道：凭证校验、上传、下载与缺失提示', async () => {
  const hash = '0123456789abcdef'
  const data = Buffer.from('hello pdf bytes').toString('base64')

  const noToken = await request(`/api/spaces/${space.code}/files/${hash}`, { method: 'PUT', body: { data } })
  assert.equal(noToken.status, 403)

  const missingBefore = await request(`/api/spaces/${space.code}/files/${hash}`)
  assert.equal(missingBefore.status, 404)
  assert.equal(missingBefore.body.error, '文件不存在')

  const put = await request(`/api/spaces/${space.code}/files/${hash}`, {
    method: 'PUT',
    body: { token: space.token, data, name: '讲义.pdf', type: 'application/pdf' },
  })
  assert.equal(put.status, 200)
  assert.deepEqual(put.body, { ok: true, hash, size: 15 })

  const got = await request(`/api/spaces/${space.code}/files/${hash}`)
  assert.equal(got.status, 200)
  assert.equal(got.body.hash, hash)
  assert.equal(got.body.name, '讲义.pdf')
  assert.equal(got.body.type, 'application/pdf')
  assert.equal(got.body.size, 15)
  assert.equal(got.body.data, data)

  // 同一内容哈希重复上传不覆盖已有文件。
  const again = await request(`/api/spaces/${space.code}/files/${hash}`, {
    method: 'PUT',
    body: { token: space.token, data: Buffer.from('changed').toString('base64'), name: '新名字.pdf' },
  })
  assert.equal(again.status, 200)
  const still = await request(`/api/spaces/${space.code}/files/${hash}`)
  assert.equal(still.body.name, '讲义.pdf')
  assert.equal(still.body.data, data)
})

test('文件通道：未知配对码 404、非法哈希格式落到接口不存在', async () => {
  const unknown = await request('/api/spaces/999999/files/0123456789abcdef')
  assert.equal(unknown.status, 404)
  assert.equal(unknown.body.error, '配对码不存在')

  const shortHash = await request(`/api/spaces/${space.code}/files/abc`)
  assert.equal(shortHash.status, 404)
  assert.equal(shortHash.body.error, '接口不存在')

  const upper = await request(`/api/spaces/${space.code}/files/0123456789ABCDEF`)
  assert.equal(upper.status, 404)
  assert.equal(upper.body.error, '接口不存在')

  const wrongMethod = await request(`/api/spaces/${space.code}/files/0123456789abcdef`, { method: 'POST', body: {} })
  assert.equal(wrongMethod.status, 404)
  assert.equal(wrongMethod.body.error, '接口不存在')
})

test('AI 对话代理：缺 Key、空消息、连不上上游分别给出明确错误', async () => {
  const noKey = await request('/api/ai/chat', { method: 'POST', body: { messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(noKey.status, 400)
  assert.match(noKey.body.error, /尚未配置模型 API Key/)

  const noMessages = await request('/api/ai/chat', {
    method: 'POST',
    body: { config: { apiKey: 'sk-test', baseUrl: mockBase }, messages: [] },
  })
  assert.equal(noMessages.status, 400)
  assert.equal(noMessages.body.error, 'messages 不能为空')

  const unreachable = await request('/api/ai/chat', {
    method: 'POST',
    body: { config: { apiKey: 'sk-test', baseUrl: 'http://127.0.0.1:1/v1' }, messages: [{ role: 'user', content: 'hi' }] },
  })
  assert.equal(unreachable.status, 502)
  assert.match(unreachable.body.error, /无法连接模型服务/)
})

test('AI 对话代理：转发模型、消息与默认温度，返回内容和用量', async () => {
  mockJson(200, {
    model: 'mock-chat',
    choices: [{ message: { content: '这是回答' } }],
    usage: { prompt_tokens: 3, completion_tokens: 5 },
  })
  const res = await request('/api/ai/chat', {
    method: 'POST',
    body: {
      config: { apiKey: 'sk-test', baseUrl: mockBase, model: 'my-model' },
      messages: [{ role: 'user', content: '问题' }],
    },
  })
  assert.equal(res.status, 200)
  assert.equal(res.body.content, '这是回答')
  assert.equal(res.body.model, 'mock-chat')
  assert.deepEqual(res.body.usage, { prompt_tokens: 3, completion_tokens: 5 })

  assert.equal(lastUpstream.method, 'POST')
  assert.equal(lastUpstream.url, '/v1/chat/completions')
  assert.equal(lastUpstream.headers.authorization, 'Bearer sk-test')
  const sent = JSON.parse(lastUpstream.raw.toString('utf8'))
  assert.equal(sent.model, 'my-model')
  assert.equal(sent.temperature, 0.3)
  assert.equal(sent.stream, false)
  assert.deepEqual(sent.messages, [{ role: 'user', content: '问题' }])

  const withTemp = await request('/api/ai/chat', {
    method: 'POST',
    body: {
      config: { apiKey: 'sk-test', baseUrl: mockBase },
      messages: [{ role: 'user', content: '问题' }],
      temperature: 0.9,
    },
  })
  assert.equal(withTemp.status, 200)
  assert.equal(JSON.parse(lastUpstream.raw.toString('utf8')).temperature, 0.9)
})

test('AI 对话代理：上游报错、空内容、非 JSON 都转成 502 且带可读原因', async () => {
  mockJson(401, { error: { message: 'invalid api key' } })
  const unauthorized = await request('/api/ai/chat', {
    method: 'POST',
    body: { config: { apiKey: 'sk-bad', baseUrl: mockBase }, messages: [{ role: 'user', content: 'x' }] },
  })
  assert.equal(unauthorized.status, 502)
  assert.equal(unauthorized.body.error, 'invalid api key')

  mockJson(200, { choices: [] })
  const empty = await request('/api/ai/chat', {
    method: 'POST',
    body: { config: { apiKey: 'sk-test', baseUrl: mockBase }, messages: [{ role: 'user', content: 'x' }] },
  })
  assert.equal(empty.status, 502)
  assert.equal(empty.body.error, '模型没有返回内容')

  upstreamHandler = (_req, res) => {
    res.writeHead(500, { 'Content-Type': 'text/plain' })
    res.end('boom')
  }
  const broken = await request('/api/ai/chat', {
    method: 'POST',
    body: { config: { apiKey: 'sk-test', baseUrl: mockBase }, messages: [{ role: 'user', content: 'x' }] },
  })
  assert.equal(broken.status, 502)
  assert.equal(broken.body.error, '模型服务返回 500')
})

test('AI 转写代理：缺配置、缺音频返回 400', async () => {
  const noKey = await request('/api/ai/transcribe', { method: 'POST', body: { audio: 'AAAA' } })
  assert.equal(noKey.status, 400)
  assert.match(noKey.body.error, /尚未配置语音转写模型/)

  const noAudio = await request('/api/ai/transcribe', {
    method: 'POST',
    body: { config: { apiKey: 'sk-test', baseUrl: mockBase } },
  })
  assert.equal(noAudio.status, 400)
  assert.equal(noAudio.body.error, '缺少音频数据')
})

test('AI 转写代理：把音频和模型字段发给上游，整理分句并过滤空白句', async () => {
  mockJson(200, {
    text: ' 第一句 第二句 ',
    language: 'zh',
    duration: 12.5,
    segments: [
      { start: 0, end: 5, text: ' 第一句 ' },
      { start: 5, end: 10, text: '   ' },
      { start: 10, end: '12.5', text: '第二句' },
    ],
  })
  const res = await request('/api/ai/transcribe', {
    method: 'POST',
    body: {
      config: { apiKey: 'sk-test', asrBaseUrl: mockBase, asrModel: 'asr-model' },
      audio: Buffer.from('fake-audio').toString('base64'),
      name: 'voice.webm',
      mime: 'audio/webm',
      language: 'zh',
    },
  })
  assert.equal(res.status, 200)
  assert.equal(res.body.text, '第一句 第二句')
  assert.equal(res.body.language, 'zh')
  assert.equal(res.body.duration, 12.5)
  assert.deepEqual(res.body.segments, [
    { id: 'seg-0', start: 0, end: 5, text: '第一句' },
    { id: 'seg-2', start: 10, end: 12.5, text: '第二句' },
  ])

  assert.equal(lastUpstream.url, '/v1/audio/transcriptions')
  assert.equal(lastUpstream.headers.authorization, 'Bearer sk-test')
  const form = lastUpstream.headers['content-type']
  assert.match(form, /^multipart\/form-data; boundary=/)
  const raw = lastUpstream.raw.toString('utf8')
  assert.match(raw, /name="model"[\s\S]*asr-model/)
  assert.match(raw, /name="file"; filename="voice.webm"/)
  assert.match(raw, /fake-audio/)
  assert.match(raw, /name="response_format"[\s\S]*verbose_json/)
  assert.match(raw, /name="timestamp_granularities\[\]"[\s\S]*segment/)
  assert.match(raw, /name="language"[\s\S]*zh/)
})

test('AI 转写代理：上游没给分句时从 text 兜底；空结果与上游错误转 502', async () => {
  mockJson(200, { text: ' 只有整段文字 ' })
  const plain = await request('/api/ai/transcribe', {
    method: 'POST',
    body: { config: { apiKey: 'sk-test', baseUrl: mockBase }, audio: 'AAAA', duration: 8 },
  })
  assert.equal(plain.status, 200)
  assert.equal(plain.body.text, '只有整段文字')
  assert.deepEqual(plain.body.segments, [])
  assert.equal(plain.body.duration, 8)

  mockJson(200, { text: '   ', segments: [{ start: 0, end: 1, text: ' ' }] })
  const empty = await request('/api/ai/transcribe', {
    method: 'POST',
    body: { config: { apiKey: 'sk-test', baseUrl: mockBase }, audio: 'AAAA' },
  })
  assert.equal(empty.status, 502)
  assert.equal(empty.body.error, '转写结果为空')

  mockJson(503, { error: { message: 'asr overloaded' } })
  const failed = await request('/api/ai/transcribe', {
    method: 'POST',
    body: { config: { apiKey: 'sk-test', baseUrl: mockBase }, audio: 'AAAA' },
  })
  assert.equal(failed.status, 502)
  assert.equal(failed.body.error, 'asr overloaded')
})

test('静态资源：首页可访问；越界路径返回 403，同前缀兄弟目录也拦住', async () => {
  const hasDist = fs.existsSync(path.join(DIST, 'index.html'))
  const home = await rawRequest('/')
  if (hasDist) {
    assert.equal(home.status, 200)
    assert.match(home.headers['content-type'], /text\/html/)
    assert.ok(home.body.includes('<html') || home.body.includes('<!doctype'))

    const spa = await rawRequest('/some/spa/route')
    assert.equal(spa.status, 200)
    assert.match(spa.headers['content-type'], /text\/html/)
  } else {
    assert.equal(home.status, 404)
  }

  // 编码后的 ../ 不会被 URL 解析器提前折叠，必须由静态服务自己拦住；
  // 同前缀兄弟目录 dist-evil 是 startsWith 判断的经典漏网场景。
  for (const rawPath of [
    '/..%2Fdist-evil%2Fx',
    '/..%2Fserver%2Fserver.mjs',
    '/%2e%2e%2fserver%2fserver.mjs',
    '/assets/..%2F..%2Fserver%2Fserver.mjs',
  ]) {
    const res = await rawRequest(rawPath)
    assert.equal(res.status, 403, rawPath)
    assert.equal(JSON.parse(res.body).error, 'forbidden')
  }

  // 未编码的 ../ 会被 WHATWG URL 折叠回 DIST 内，最多回落到首页，绝不能读到服务端源码。
  const plain = await rawRequest('/../server/server.mjs')
  assert.equal(plain.status, hasDist ? 200 : 404)
  assert.ok(!plain.body.includes('同步服务已启动'))
})

test('未知接口返回 404 JSON；根路径之外的 API 不会被当成静态文件', async () => {
  const res = await request('/api/unknown')
  assert.equal(res.status, 404)
  assert.equal(res.body.error, '接口不存在')

  const wrongMethod = await request('/api/spaces', { method: 'PUT' })
  assert.equal(wrongMethod.status, 404)
  assert.equal(wrongMethod.body.error, '接口不存在')
})

test('数据落盘并在重启后恢复：空间、任务与文件都还在', async () => {
  const saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'))
  assert.ok(saved[space.code], 'spaces.json 应包含创建的空间')
  assert.equal(saved[space.code].token, space.token)
  assert.equal(saved[space.code].revision, 1)
  assert.equal(saved[space.code].tasks.length, 1)
  assert.ok(saved[space.code].files['0123456789abcdef'])

  await stopServer(child)
  child = await startServer()

  const health = await request('/api/health')
  assert.equal(health.status, 200)
  assert.equal(health.body.spaces, 1)

  const state = await request(`/api/spaces/${space.code}`)
  assert.equal(state.status, 200)
  assert.equal(state.body.revision, 1)
  assert.equal(state.body.tasks[0].title, '第三章')

  const join = await request('/api/spaces/join', { method: 'POST', body: { code: space.code } })
  assert.equal(join.status, 200)
  assert.equal(join.body.token, space.token)

  const file = await request(`/api/spaces/${space.code}/files/0123456789abcdef`)
  assert.equal(file.status, 200)
  assert.equal(file.body.name, '讲义.pdf')
})
