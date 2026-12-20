// 录音功能验证（Chromium 假麦克风）：
// 打开录音面板 → 开始录音（计时/音量条）→ 停止并保存 → 自动成为任务材料并打开转写面板
import puppeteer from 'puppeteer-core'
import path from 'node:path'
import { BASE, CHROME, OUT_DIR } from './e2e-config.mjs'

const log = (...a) => console.log('[录音验证]', ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (fn, timeout = 15000, interval = 200) => {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const v = await fn()
    if (v) return v
    await sleep(interval)
  }
  return null
}

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: [
    '--no-sandbox', '--disable-dev-shm-usage',
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
})

try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1360, height: 900 })
  const errors = []
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()) })
  await page.goto(BASE, { waitUntil: 'networkidle2' })

  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('新建'))?.click())
  await page.waitForSelector('.title-input', { timeout: 15000 })
  await sleep(300)
  await page.click('.title-input', { clickCount: 3 })
  await page.type('.title-input', '课堂现场录音', { delay: 5 })
  await page.evaluate(() => document.querySelector('.title-input')?.blur())

  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('录音'))?.click())
  await page.waitForSelector('.recorder-panel', { timeout: 10000 })
  await sleep(400)
  log('录音面板已打开')
  await page.screenshot({ path: path.join(OUT_DIR, 'e2e-record-idle.png') })

  await page.evaluate(() => [...document.querySelectorAll('.recorder-foot button')].find((b) => b.textContent.includes('开始录音'))?.click())
  await sleep(1200)
  const hint = await page.$eval('.rec-hint', (el) => el.textContent).catch(() => 'NONE')
  await sleep(1800)
  const timer = await page.$eval('.rec-time', (el) => el.textContent).catch(() => 'NONE')
  const barCount = await page.$$eval('.rec-level span', (els) => els.length).catch(() => 0)
  log('录音中提示:', hint, '| 计时:', timer, '| 音量条格数:', barCount)
  if (!String(timer).match(/\d{2}:\d{2}/) || String(timer).startsWith('00:00')) throw new Error('录音计时未走动')
  if (barCount < 10) throw new Error('音量条未渲染')
  await page.screenshot({ path: path.join(OUT_DIR, 'e2e-record-live.png') })

  await page.evaluate(() => [...document.querySelectorAll('.recorder-foot button')].find((b) => b.textContent.includes('停止并保存'))?.click())
  const panel = await waitFor(() => page.$('.audio-panel'), 15000)
  if (!panel) throw new Error('停止录音后未自动打开转写面板')
  const meta = await waitFor(async () => {
    const d = await page.evaluate(() => {
      const a = document.querySelector('.audio-panel audio')
      if (!a || !a.src.startsWith('blob:')) return null
      // MediaRecorder 生成的 webm 在部分 Chromium 里 duration 为 Infinity，属正常现象
      return { dur: Number.isFinite(a.duration) ? Number(a.duration.toFixed(1)) : String(a.duration), ready: a.readyState }
    })
    return d
  }, 10000)
  const title = await page.$eval('.audio-title', (el) => el.textContent)
  const sub = await page.$eval('.audio-sub', (el) => el.textContent)
  log('保存后转写面板:', title, '|', sub, '| 音频元数据:', JSON.stringify(meta))
  if (!title.includes('.webm')) throw new Error('录音未保存为 webm 文件')
  if (!meta || !sub.match(/00:0\d/)) throw new Error('录音回放元数据未加载')
  await page.evaluate(() => document.querySelector('.audio-play')?.click())
  // 回放起始可能受解码/调度影响，最多等 8 秒，而不是用一次固定 sleep 判死。
  let playState = null
  const playDeadline = Date.now() + 8000
  while (Date.now() < playDeadline) {
    playState = await page.evaluate(() => {
      const a = document.querySelector('.audio-panel audio')
      return a ? { t: Number(a.currentTime.toFixed(2)), paused: a.paused } : null
    })
    if (playState && !playState.paused && playState.t > 0.05) break
    await sleep(150)
  }
  log('录音回放:', JSON.stringify(playState))
  if (!playState || playState.paused || playState.t <= 0.05) throw new Error('保存后的录音无法回放')
  await page.evaluate(() => document.querySelector('.audio-play')?.click())
  await sleep(200)
  await page.screenshot({ path: path.join(OUT_DIR, 'e2e-record-saved.png') })

  // 关闭面板，任务页材料行应显示录音与时长
  await page.evaluate(() => [...document.querySelectorAll('.audio-actions button')].find((b) => b.textContent.trim() === '关闭')?.click())
  await sleep(600)
  const row = await page.$eval('.material-open.audio', (el) => el.textContent.replace(/\s+/g, ' ').trim()).catch(() => 'NONE')
  log('任务页材料行:', row)
  if (!String(row).includes('录音') || !String(row).includes('未转写')) throw new Error('录音材料行显示异常')

  const ok = errors.length === 0
  log('页面 JS 错误:', errors.slice(0, 8))
  log(ok
    ? '✅ 录音闭环成立：假麦克风录制 → 停止保存为 .webm → 自动打开转写面板回放 → 任务材料落库'
    : '❌ 录音功能存在故障')
  if (!ok) process.exitCode = 1
} finally {
  await browser.close()
}
