// 生成演示截图（整套集大成功能）：
// 三端对照、断网续传、冲突人工确认、精读批注、悬浮小窗、录音点回原句、
// AI 问答与原文引用、接续卡、任务全景
// 用法：node tests/capture-shots.mjs （需先启动 server/server.mjs 并已 npm run build）
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import path from 'node:path'
import { BASE, CHROME, ROOT, SAMPLE_PDF, SAMPLE_WAV, realAiSettings } from './e2e-config.mjs'

const PDF = SAMPLE_PDF
const WAV = SAMPLE_WAV
const OUT = `${ROOT}/screenshots`

const log = (...a) => console.log('[截图]', ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const openPair = async (page) => {
  await page.click('.status-btn')
  await sleep(250)
}
const closePair = async (page) => {
  await page.keyboard.press('Escape')
  await sleep(200)
}
const waitFor = async (fn, timeout = 20000, interval = 250) => {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const v = await fn()
    if (v) return v
    await sleep(interval)
  }
  return null
}

fs.mkdirSync(OUT, { recursive: true })

const typeInto = async (page, selector, text, index = 0) => {
  const handles = await page.$$(selector)
  const el = handles[index]
  if (!el) throw new Error(`未找到输入框: ${selector}[${index}]`)
  await el.click({ clickCount: 3 })
  await page.keyboard.press('Backspace')
  await el.type(text, { delay: 8 })
  await page.evaluate(({ s, i }) => {
    const els = [...document.querySelectorAll(s)]
    els[i]?.blur()
  }, { s: selector, i: index })
  await sleep(400)
}

// 只有显式设置 E2E_REAL_AI=1 并提供 E2E_AI_* 时才调用真实模型。
const loadModelKey = () => realAiSettings()

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: [
    '--no-sandbox', '--disable-dev-shm-usage', '--force-device-scale-factor=2',
    '--autoplay-policy=no-user-gesture-required',
  ],
})

try {
  const ctxA = await browser.createBrowserContext()
  const A = await ctxA.newPage()
  await A.setViewport({ width: 1560, height: 1000, deviceScaleFactor: 2 })
  const errors = []
  A.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  await A.goto(BASE, { waitUntil: 'networkidle2' })

  // ===== 准备任务 =====
  await openPair(A)
  await A.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '开启接续')?.click())
  await sleep(1800)
  const code = await A.evaluate(() => document.querySelector('.pair-title b')?.textContent.trim() ?? '')
  log('接续码:', code)
  await closePair(A)

  await A.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('新建'))?.click())
  await A.waitForSelector('.title-input', { timeout: 15000 })
  await sleep(500)
  await typeInto(A, '.title-input', '机器学习课程报告')
  await typeInto(A, 'textarea:not(.note-area)', '读完第三章，整理模型对比与结论', 0)
  const fi = await A.$('input[type=file][accept*="pdf"]')
  await fi.uploadFile(PDF)
  await A.waitForSelector('.material-open', { timeout: 15000 })
  await sleep(1200)
  await typeInto(A, '.note-area', '读到第 4 页，交叉熵那段公式没懂', 0)
  await sleep(1000)

  // ===== 04 精读批注 =====
  await A.click('.material-open')
  await A.waitForSelector('.reader-overlay', { timeout: 15000 })
  await waitFor(async () => {
    const n = await A.evaluate(() => document.querySelectorAll('.textLayer span').length)
    const p = await A.evaluate(() => document.querySelectorAll('.para-item').length)
    return n > 20 && p > 0
  }, 20000)
  await sleep(600)
  // 划词高亮
  const lineBox = await A.evaluate(() => {
    const spans = [...document.querySelectorAll('.textLayer span')].filter((s) => (s.textContent || '').length > 15)
    const el = spans[0]
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height }
  })
  await A.mouse.move(lineBox.x + 2, lineBox.y + lineBox.h / 2)
  await A.mouse.down()
  await A.mouse.move(lineBox.x + lineBox.w * 0.66, lineBox.y + lineBox.h / 2, { steps: 12 })
  await A.mouse.up()
  await sleep(400)
  await A.click('.sel-color')
  await sleep(500)
  // 段落笔记
  await A.evaluate(() => document.querySelectorAll('.para-item .para-note-btn:not(.para-hl-btn)')[4]?.click())
  await sleep(500)
  await A.keyboard.type('这一段是评估方法的核心前提，先记下来', { delay: 8 })
  await A.evaluate(() => { document.activeElement?.blur() })
  await sleep(500)
  // 高亮批注
  await A.focus('.ann-item:first-child .ann-note-input')
  await A.type('.ann-item:first-child .ann-note-input', '过拟合：训练误差降但验证误差升', { delay: 8 })
  await A.evaluate(() => { document.activeElement?.blur() })
  await sleep(500)
  // 手写
  const pageBox = await A.evaluate(() => document.querySelector('.pdf-page').getBoundingClientRect().toJSON())
  await A.evaluate(() => [...document.querySelectorAll('.tool-btn')].find((b) => b.textContent === '画笔')?.click())
  await sleep(200)
  await A.mouse.move(pageBox.x + 90, pageBox.y + 600)
  await A.mouse.down()
  await A.mouse.move(pageBox.x + 200, pageBox.y + 626, { steps: 10 })
  await A.mouse.move(pageBox.x + 300, pageBox.y + 602, { steps: 10 })
  await A.mouse.up()
  await sleep(600)
  // 选一个段落作为断点（第 1 页第 5 段），再切回批注页
  await A.evaluate(() => [...document.querySelectorAll('.side-tab')].find((b) => b.textContent.includes('本页段落'))?.click())
  await sleep(300)
  await A.evaluate(() => document.querySelectorAll('.para-item .para-main')[4]?.click())
  await sleep(400)
  await A.evaluate(() => [...document.querySelectorAll('.side-tab')].find((b) => b.textContent.includes('批注'))?.click())
  await sleep(400)
  await A.screenshot({ path: path.join(OUT, '04-精读批注.png') })
  log('已保存 04-精读批注.png')

  // ===== 05 悬浮小窗 =====
  await A.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '悬浮小窗')?.click())
  await sleep(1500)
  await A.screenshot({ path: path.join(OUT, '05-悬浮小窗.png') })
  log('已保存 05-悬浮小窗.png')
  await A.evaluate(() => document.querySelector('.mini-window button[aria-label="关闭悬浮小窗"]')?.click())
  await sleep(600)

  // ===== 06 录音与点回原话 =====
  const ai = await A.$('input[type=file][accept*="audio"]')
  await ai.uploadFile(WAV)
  await A.waitForSelector('.audio-panel', { timeout: 15000 })
  await waitFor(() => A.evaluate(() => {
    const a = document.querySelector('.audio-panel audio')
    return a && a.readyState >= 1
  }), 10000)
  await sleep(500)
  await A.evaluate(() => [...document.querySelectorAll('.transcript-tools button')].find((b) => b.textContent.includes('加一句'))?.click())
  await sleep(300)
  await A.keyboard.type('同学们，今天讲模型评估与选择', { delay: 6 })
  await A.evaluate(() => { document.activeElement?.blur() })
  await sleep(400)
  await A.evaluate(() => {
    const inp = document.querySelector('.audio-range')
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(inp, '6')
    inp.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await sleep(300)
  await A.evaluate(() => [...document.querySelectorAll('.transcript-tools button')].find((b) => b.textContent.includes('加一句'))?.click())
  await sleep(300)
  await A.keyboard.type('交叉熵衡量预测分布和真实分布的差异', { delay: 6 })
  await A.evaluate(() => { document.activeElement?.blur() })
  await sleep(500)
  // 点第二句跳播并高亮当前句
  await A.evaluate(() => document.querySelectorAll('.seg-item .seg-time')[1]?.click())
  await sleep(700)
  await A.screenshot({ path: path.join(OUT, '06-录音点回原句.png') })
  log('已保存 06-录音点回原句.png')
  await A.evaluate(() => [...document.querySelectorAll('.audio-actions button')].find((b) => b.textContent.trim() === '关闭')?.click())
  await sleep(600)

  // ===== 07 AI 问答与原文引用 =====
  const model = loadModelKey()
  if (model) {
    await A.evaluate(({ baseUrl, apiKey, modelName }) => {
      localStorage.setItem('continuity.ai', JSON.stringify({ baseUrl, apiKey, model: modelName, asrBaseUrl: '', asrModel: '' }))
    }, { baseUrl: model.baseUrl, apiKey: model.apiKey, modelName: model.model })
    await A.reload({ waitUntil: 'networkidle2' })
    await A.waitForSelector('.ai-chip', { timeout: 15000 })
    await sleep(900)
  }
  await A.evaluate(() => [...document.querySelectorAll('.ai-card button')].find((b) => /生成下一步|重新生成/.test(b.textContent))?.click())
  let sawBusy = false
  const steps = await waitFor(async () => {
    const st = await A.evaluate(() => {
      const btns = [...document.querySelectorAll('.ai-card .ai-card-head button')]
      const gen = btns.find((b) => /生成下一步|重新生成|提取材料|思考中/.test(b.textContent))
      return { busy: gen ? gen.disabled : false, n: document.querySelectorAll('.ai-steps li').length }
    })
    if (st.busy) { sawBusy = true; return null }
    if (!sawBusy) return null
    return st.n >= 1 ? st.n : null
  }, 90000, 300)
  log('下一步条数:', steps ?? 0)
  await A.type('.ask-input', '过拟合和欠拟合有什么区别？', { delay: 5 })
  await A.evaluate(() => document.querySelector('.ask-form button')?.click())
  const ans = await waitFor(async () => {
    const b = await A.$('.ask-bubble.assistant')
    if (!b) return null
    return A.evaluate(() => {
      const last = [...document.querySelectorAll('.ask-bubble.assistant')].pop()
      return last ? { meta: last.querySelector('.ask-meta')?.textContent ?? '', len: (last.querySelector('.ask-answer')?.textContent ?? '').length } : null
    })
  }, 90000, 400)
  log('AI 回答:', JSON.stringify(ans))
  // 回答区可滚动：截图从回答开头展示，避免只看到末尾的“补充”
  await A.evaluate(() => document.querySelector('.ask-log')?.scrollTo(0, 0))
  await A.evaluate(() => document.querySelector('.ai-block')?.scrollIntoView({ block: 'center' }))
  await sleep(500)
  await A.screenshot({ path: path.join(OUT, '07-AI问答与原文引用.png') })
  log('已保存 07-AI问答与原文引用.png')

  // ===== 08 接续卡 =====
  await A.evaluate(() => [...document.querySelectorAll('.head-actions button')].find((b) => b.textContent.trim() === '接续卡')?.click())
  await A.waitForSelector('.card-pre', { timeout: 5000 })
  await sleep(400)
  const cardModal = await A.$('.card-modal')
  await cardModal.screenshot({ path: path.join(OUT, '08-接续卡.png') })
  log('已保存 08-接续卡.png')
  await A.evaluate(() => [...document.querySelectorAll('.modal-head button')].find((b) => b.textContent.trim() === '关闭')?.click())
  await sleep(400)

  // ===== 09 任务全景 =====
  await A.evaluate(() => window.scrollTo(0, 0))
  await sleep(300)
  await A.screenshot({ path: path.join(OUT, '09-任务全景.png'), fullPage: true })
  log('已保存 09-任务全景.png')

  // ===== 01 三端对照 =====
  await A.evaluate(() => [...document.querySelectorAll('.vs-btn')].find((b) => b.textContent.includes('三端对照'))?.click())
  await sleep(1500)
  const compareEl = await A.$('.compare')
  if (compareEl) await compareEl.screenshot({ path: path.join(OUT, '01-三端对照.png') })
  log('已保存 01-三端对照.png')

  // ===== 01b / 01c 真实手机与平板界面：证明三端差异不是示意图 =====
  for (const [mode, width, height, file] of [
    ['phone', 430, 932, '01b-手机真实界面.png'],
    ['tablet', 834, 1112, '01c-平板真实界面.png'],
  ]) {
    const D = await ctxA.newPage()
    await D.setViewport({ width, height, deviceScaleFactor: 2 })
    await D.goto(`${BASE}/?device=${mode}#work`, { waitUntil: 'networkidle2' })
    await D.waitForSelector('.detail', { timeout: 15000 })
    await sleep(800)
    await D.screenshot({ path: path.join(OUT, file), fullPage: true })
    log(`已保存 ${file}`)
    await D.close()
  }

  // ===== 02 断网续传 =====
  await A.evaluate(() => [...document.querySelectorAll('.vs-btn')].find((b) => b.textContent.includes('实际界面'))?.click())
  await sleep(800)
  await A.evaluate(() => document.querySelector('.switch input')?.click())
  await sleep(2500)
  await typeInto(A, 'textarea:not(.note-area)', '断网时补记：老师说要加实验部分', 0)
  await sleep(1500)
  const appEl = await A.$('.app')
  if (appEl) await appEl.screenshot({ path: path.join(OUT, '02-断网续传.png') })
  log('已保存 02-断网续传.png')
  await A.evaluate(() => document.querySelector('.switch input')?.click())
  await sleep(5000)

  // ===== 03 冲突人工确认 =====
  const ctxB = await browser.createBrowserContext()
  const B = await ctxB.newPage()
  await B.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 })
  await B.goto(BASE, { waitUntil: 'networkidle2' })
  await openPair(B)
  await B.evaluate((c) => {
    const inp = document.querySelector('.code-input')
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(inp, c)
    inp.dispatchEvent(new Event('input', { bubbles: true }))
  }, code)
  await sleep(300)
  await B.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '加入')?.click())
  await sleep(300)
  await closePair(B)
  await sleep(6000)

  await B.evaluate(() => document.querySelector('.switch input')?.click())
  await sleep(2000)
  await typeInto(B, 'textarea:not(.note-area)', '我觉得结论有问题，得先补实验', 0)
  await sleep(1200)
  await typeInto(A, 'textarea:not(.note-area)', '第三章已读完，结论我认为成立', 0)
  await sleep(7000)
  await B.evaluate(() => document.querySelector('.switch input')?.click())
  await sleep(10000)

  const panel = await B.$('.conflict-panel')
  if (!panel) {
    log('⚠️ 未出现冲突面板，跳过冲突截图')
  } else {
    await panel.screenshot({ path: path.join(OUT, '03-冲突人工确认.png') })
    log('已保存 03-冲突人工确认.png')
    const bApp = await B.$('.app')
    if (bApp) await bApp.screenshot({ path: path.join(OUT, '03b-冲突界面全貌.png') })
    log('已保存 03b-冲突界面全貌.png')
  }

  log('页面错误:', errors.slice(0, 5))
  log('输出目录:', OUT)
  fs.readdirSync(OUT).filter((f) => f.endsWith('.png')).forEach((f) => log('  ', f))
} finally {
  await browser.close()
}
