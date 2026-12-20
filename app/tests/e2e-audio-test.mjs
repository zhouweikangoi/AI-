// 课堂录音与「点回原话」验证：
// 导入音频 → 加转写句 → 点句子跳播 → 倍速 → 悬浮小窗 → 展开 → 断点时间
// → 另一台设备从接续空间取到录音并点句回听
import puppeteer from 'puppeteer-core'
import { fileURLToPath } from 'node:url'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const BASE = 'http://127.0.0.1:8787'
const WAV = fileURLToPath(new URL('../../samples/课堂录音示例.wav', import.meta.url))

const log = (...a) => console.log('[录音验证]', ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const openPair = async (page) => {
  await page.click('.status-btn')
  await sleep(250)
}
const closePair = async (page) => {
  await page.keyboard.press('Escape')
  await sleep(200)
}
const waitFor = async (fn, timeout = 15000, interval = 200) => {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const v = await fn()
    if (v) return v
    await sleep(interval)
  }
  return null
}

const setRange = (page, value) => page.evaluate((v) => {
  const inp = document.querySelector('.audio-range')
  if (!inp) return false
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(inp, String(v))
  inp.dispatchEvent(new Event('input', { bubbles: true }))
  inp.dispatchEvent(new Event('change', { bubbles: true }))
  return true
}, value)

const audioState = (page) => page.evaluate(() => {
  const a = document.querySelector('audio')
  return a ? { t: Number(a.currentTime.toFixed(2)), paused: a.paused, rate: a.playbackRate, dur: Number(a.duration.toFixed(2)) } : null
})

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
})

try {
  const ctxA = await browser.createBrowserContext()
  const A = await ctxA.newPage()
  await A.setViewport({ width: 1440, height: 950 })
  const errors = []
  A.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  A.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()) })
  await A.goto(BASE, { waitUntil: 'networkidle2' })

  await openPair(A)
  await A.evaluate(() => {
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '开启接续')?.click()
  })
  await sleep(1800)
  const code = await A.evaluate(() => document.querySelector('.pair-title b')?.textContent.trim() ?? '')
  log('接续码:', code)
  await closePair(A)

  await A.evaluate(() => {
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.includes('新建'))?.click()
  })
  await A.waitForSelector('.title-input', { timeout: 15000 })
  await sleep(300)
  await A.click('.title-input', { clickCount: 3 })
  await A.type('.title-input', '机器学习第三讲', { delay: 5 })
  await A.evaluate(() => document.querySelector('.title-input')?.blur())

  const ai = await A.$('input[type=file][accept*="audio"]')
  await ai.uploadFile(WAV)
  await A.waitForSelector('.audio-panel', { timeout: 15000 })
  const meta = await waitFor(async () => {
    const s = await audioState(A)
    return s && s.dur > 1 ? s : null
  }, 10000)
  log('音频时长:', JSON.stringify(meta), '页眉:', await A.$eval('.audio-sub', (el) => el.textContent))
  if (!meta) throw new Error('音频元数据未加载')
  const sub0 = await A.$eval('.audio-sub', (el) => el.textContent)
  if (!sub0.includes('转写 0 句')) throw new Error('初始转写句数应为 0')

  // 第 1 句（0s）
  await A.evaluate(() => [...document.querySelectorAll('.transcript-tools button')].find((b) => b.textContent.includes('加一句'))?.click())
  await sleep(300)
  await A.keyboard.type('同学们，今天讲模型评估与选择', { delay: 6 })
  await A.evaluate(() => { document.activeElement?.blur() })
  await sleep(400)

  // 第 2 句（6s）
  await setRange(A, 6)
  await sleep(300)
  await A.evaluate(() => [...document.querySelectorAll('.transcript-tools button')].find((b) => b.textContent.includes('加一句'))?.click())
  await sleep(300)
  await A.keyboard.type('交叉熵衡量预测分布和真实分布的差异', { delay: 6 })
  await A.evaluate(() => { document.activeElement?.blur() })
  await sleep(400)

  const segs = await A.$$eval('.seg-item', (els) => els.map((e) => `${e.querySelector('.seg-time')?.textContent} ${e.querySelector('textarea')?.value}`))
  log('转写句:', JSON.stringify(segs))
  if (segs.length !== 2 || !segs[0].includes('模型评估') || !segs[1].includes('交叉熵')) throw new Error('转写句未正确保存')

  // 点第 1 句 → 跳回 0s 并播放
  await A.evaluate(() => document.querySelector('.seg-item .seg-time')?.click())
  await sleep(900)
  const st1 = await audioState(A)
  const activeText = await A.$eval('.seg-item.active .seg-text', (el) => el.value ?? el.textContent).catch(() => 'NONE')
  log('点第 1 句后:', JSON.stringify(st1), '高亮句:', activeText)
  if (!st1 || st1.t >= 2 || st1.paused) throw new Error('点转写句未跳播到原话')
  if (!String(activeText).includes('模型评估')) throw new Error('当前句高亮不对')

  // 倍速 1.5x
  await A.evaluate(() => [...document.querySelectorAll('.rate-btn')].find((b) => b.textContent.trim() === '1.5x')?.click())
  await sleep(200)
  const stRate = await audioState(A)
  log('1.5x 倍速后 playbackRate:', stRate?.rate)
  if (Math.abs((stRate?.rate ?? 0) - 1.5) > 0.01) throw new Error('倍速未生效')

  // 拖到 8.2s 后缩成悬浮小窗
  await setRange(A, 8.2)
  await sleep(300)
  await A.evaluate(() => [...document.querySelectorAll('.audio-actions button')].find((b) => b.textContent.trim() === '悬浮小窗')?.click())
  await sleep(1000)
  const miniOk = !!(await A.$('.mini-window.mini-audio'))
  const miniLine = await A.$eval('.mini-audio-line', (el) => el.textContent).catch(() => 'NONE')
  const miniCur = await A.$eval('.mini-audio-cur', (el) => el.textContent).catch(() => 'NONE')
  log('悬浮听录音小窗:', miniOk, '当前句:', miniLine, '时间:', miniCur)
  if (!miniOk || !String(miniLine).includes('交叉熵')) throw new Error('悬浮小窗未显示当前句')
  await A.screenshot({ path: 'C:/Users/15200/AppData/Local/Temp/e2e-audio-mini.png' })

  // 小窗点「上一句」回到第 1 句
  await A.evaluate(() => [...document.querySelectorAll('.mini-window button')].find((b) => b.textContent.trim() === '上一句')?.click())
  await sleep(500)
  const miniAfterPrev = await A.$eval('.mini-audio-line', (el) => el.textContent)
  log('小窗上一句后:', miniAfterPrev)
  if (!miniAfterPrev.includes('模型评估')) throw new Error('小窗上一句未生效')

  // 展开回大面板
  await A.evaluate(() => [...document.querySelectorAll('.mini-window button')].find((b) => b.textContent.trim() === '展开')?.click())
  await A.waitForSelector('.audio-panel', { timeout: 10000 })
  await sleep(800)
  const stExpanded = await audioState(A)
  log('展开回面板:', JSON.stringify(stExpanded))
  if (!stExpanded || Math.abs(stExpanded.t) > 1) throw new Error('展开后未回到原时间点')

  await A.screenshot({ path: 'C:/Users/15200/AppData/Local/Temp/e2e-audio-panel.png' })

  // 关闭 → 任务页显示转写句数、断点时间
  await A.evaluate(() => [...document.querySelectorAll('.audio-actions button')].find((b) => b.textContent.trim() === '关闭')?.click())
  await sleep(600)
  const row = await A.$eval('.material-open.audio', (el) => el.textContent.replace(/\s+/g, ' ').trim()).catch(() => 'NONE')
  const anchor = await A.$eval('.anchor-chip', (el) => el.textContent).catch(() => 'NONE')
  log('任务页材料行:', row)
  log('断点条:', anchor)
  if (!String(row).includes('转写 2 句')) throw new Error('材料行未显示转写句数')
  if (!String(anchor).includes('00:0')) throw new Error('断点条未记录听到的时间')

  // 等 A 把带录音的任务推上去（音频本体也需上传）
  await sleep(2000)
  const srv = await (await fetch(`${BASE}/api/spaces/${code}`)).json()
  log('服务端任务材料:', JSON.stringify(srv.tasks?.map((t) => ({ title: t.title, mats: t.materials?.map((m) => `${m.kind}:${m.name}:转写${m.transcript?.length ?? 0}`) }))))
  log('A 端同步状态:', await A.$eval('.sync-state', (el) => el.textContent).catch(() => 'NONE'))

  // 另一台设备加入并从接续空间取录音
  const ctxB = await browser.createBrowserContext()
  const B = await ctxB.newPage()
  await B.setViewport({ width: 390, height: 844 })
  await B.goto(BASE, { waitUntil: 'networkidle2' })
  await openPair(B)
  await B.evaluate((c) => {
    const inp = document.querySelector('.code-input')
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(inp, c)
    inp.dispatchEvent(new Event('input', { bubbles: true }))
  }, code)
  await sleep(300)
  await B.evaluate(() => {
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '加入')?.click()
  })
  await sleep(300)
  await closePair(B)
  const bRow = await waitFor(async () => {
    const text = await B.evaluate(() => document.querySelector('.material-open.audio')?.textContent ?? '')
    return text.includes('转写 2 句') ? text.replace(/\s+/g, ' ').trim() : null
  }, 15000)
  log('B 端材料行:', bRow)
  if (!bRow) {
    log('B 端任务标题:', await B.evaluate(() => document.querySelector('.task-title')?.textContent ?? '(无任务)'))
    log('B 端材料区:', await B.evaluate(() => document.querySelector('.material-list')?.textContent?.replace(/\s+/g, ' ').trim() ?? '(无材料区)'))
    log('B 端同步状态:', await B.evaluate(() => document.querySelector('.sync-state')?.textContent ?? '(无)'))
    throw new Error('B 端未同步到录音与转写')
  }
  await B.evaluate(() => document.querySelector('.material-open.audio')?.click())
  const bPanel = await waitFor(() => B.$('.audio-panel'), 15000)
  if (!bPanel) throw new Error('B 端未能从接续空间取到录音打开')
  await sleep(1200)
  const bSegs = await B.$$eval('.seg-item .seg-time', (els) => els.map((e) => e.textContent))
  log('B 端转写句时间:', JSON.stringify(bSegs))
  await B.evaluate(() => document.querySelectorAll('.seg-item .seg-time')[0]?.click())
  await sleep(800)
  const bState = await B.evaluate(() => { const a = document.querySelector('audio'); return a ? { t: a.currentTime, paused: a.paused } : null })
  log('B 端点第 1 句后播放状态:', JSON.stringify(bState))
  if (!bState || bState.t > 2 || bState.paused) throw new Error('B 端点句回听失败')
  await B.screenshot({ path: 'C:/Users/15200/AppData/Local/Temp/e2e-audio-B.png' })

  const ok = errors.length === 0
  log('页面 JS 错误:', errors.slice(0, 8))
  log(ok
    ? '✅ 录音闭环成立：转写点句回听、倍速、悬浮小窗、断点时间与跨设备取回录音全部通过'
    : '❌ 录音功能存在故障')
  if (!ok) process.exitCode = 1
} finally {
  await browser.close()
}
