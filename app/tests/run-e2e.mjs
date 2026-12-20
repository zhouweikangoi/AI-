// 一键端到端入口：启动隔离的数据文件与端口，逐个运行脚本，任何失败都返回非零退出码。
// 可选环境变量：CHROME_PATH、E2E_FILTER（只跑文件名包含该字符串的脚本）、
// E2E_KEEP_GOING=1（失败后继续）、E2E_REAL_AI=1 + E2E_AI_*（显式启用真模型分支）。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(__dirname, '..')
const SERVER = path.resolve(APP_DIR, '..', 'server', 'server.mjs')
const DIST_INDEX = path.resolve(APP_DIR, 'dist', 'index.html')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close((error) => error ? reject(error) : resolve(port))
    })
  })
}

function run(command, args, options) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'inherit', ...options })
    child.once('error', (error) => resolve({ code: 1, error }))
    child.once('exit', (code, signal) => resolve({ code: code ?? (signal ? 1 : 0) }))
  })
}

async function waitForHealth(base, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/health`)
      if (res.ok) return
    } catch { /* 服务端启动中 */ }
    await sleep(200)
  }
  throw new Error(`隔离服务在 ${timeoutMs}ms 内未就绪：${base}`)
}

if (!fs.existsSync(DIST_INDEX)) {
  console.error('未找到 app/dist/index.html，请先在 app 目录执行 npm run build')
  process.exit(1)
}

const port = await freePort()
const base = `http://127.0.0.1:${port}`
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'jixu-e2e-'))
const outDir = path.join(temp, 'artifacts')
const dataFile = path.join(temp, 'spaces.json')
fs.mkdirSync(outDir, { recursive: true })

const env = {
  ...process.env,
  PORT: String(port),
  DATA_FILE: dataFile,
  E2E_BASE: base,
  E2E_OUT_DIR: outDir,
  // 默认切断环境中的模型密钥，只有显式设置了 E2E_REAL_AI=1 才原样传递 E2E_AI_*。
  AI_API_KEY: '',
  AI_BASE_URL: '',
  AI_MODEL: '',
}

const server = spawn(process.execPath, [SERVER], {
  cwd: path.dirname(SERVER),
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
})
let serverLog = ''
server.stdout.on('data', (chunk) => { serverLog += chunk.toString() })
server.stderr.on('data', (chunk) => { serverLog += chunk.toString() })

let exitCode = 0
try {
  await waitForHealth(base)
  console.log(`[e2e] 隔离服务：${base}，数据：${temp}`)

  const filter = process.env.E2E_FILTER || ''
  const tests = fs.readdirSync(__dirname)
    .filter((name) => /^e2e-.*-test\.mjs$/.test(name))
    .filter((name) => !filter || name.includes(filter))
    .sort()

  for (const name of tests) {
    console.log(`\n[e2e] ▶ ${name}`)
    const result = await run(process.execPath, [path.join(__dirname, name)], { cwd: APP_DIR, env })
    if (result.error) console.error(`[e2e] 启动失败：${result.error.message}`)
    if (result.code !== 0) {
      exitCode = result.code || 1
      console.error(`[e2e] ✗ ${name} 退出码 ${exitCode}`)
      if (process.env.E2E_KEEP_GOING !== '1') break
    } else {
      console.log(`[e2e] ✓ ${name}`)
    }
  }
  if (!tests.length) {
    console.error('[e2e] 没有匹配的测试脚本')
    exitCode = 1
  }
} catch (error) {
  console.error(`[e2e] ${error.stack || error.message}`)
  if (serverLog) console.error(serverLog)
  exitCode = 1
} finally {
  server.kill()
  await sleep(200)
  if (exitCode === 0) {
    fs.rmSync(temp, { recursive: true, force: true })
  } else {
    console.error(`[e2e] 失败现场已保留：${temp}`)
  }
}

process.exit(exitCode)
