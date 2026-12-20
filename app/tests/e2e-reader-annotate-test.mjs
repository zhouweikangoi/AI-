// PDF 精读工作台验证：
// 段落提取 → 划词高亮 → 段落锚点 → 批注文字 → 手写 → 悬浮小窗 → 关窗回看
// → 引用自动生成/编辑 → 接续卡 → 另一台设备收到批注与段落断点
import puppeteer from 'puppeteer-core'
import { fileURLToPath } from 'node:url'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const BASE = 'http://127.0.0.1:8787'
const PDF = fileURLToPath(new URL('../../samples/机器学习导论-第三章.pdf', import.meta.url))

const log = (...a) => console.log('[精读验证]', ...a)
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

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})

try {
  const ctxA = await browser.createBrowserContext()
  const A = await ctxA.newPage()
  await A.setViewport({ width: 1440, height: 950 })
  const errors = []
  A.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  A.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()) })
  await A.goto(BASE, { waitUntil: 'networkidle2' })

  // 开启接续，便于最后验证批注/段落断点跨设备同步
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
  await sleep(400)
  await A.click('.title-input', { clickCount: 3 })
  await A.type('.title-input', '精读第三章', { delay: 6 })
  await A.evaluate(() => document.querySelector('.title-input')?.blur())
  await sleep(500)

  const fi = await A.$('input[type=file][accept*="pdf"]')
  await fi.uploadFile(PDF)
  const rowAppeared = await waitFor(() => A.$('.material-open'), 15000)
  log('材料行出现:', !!rowAppeared, await A.$eval('.material-row', (el) => el.textContent.replace(/\s+/g, ' ').trim()).catch(() => ''))
  if (!rowAppeared) throw new Error('导入 PDF 后未出现可打开的材料行')

  // 打开阅读器
  await A.click('.material-open')
  await A.waitForSelector('.reader-overlay', { timeout: 15000 })
  const layoutReady = await waitFor(async () => {
    const n = await A.evaluate(() => document.querySelectorAll('.textLayer span').length)
    const p = await A.evaluate(() => document.querySelectorAll('.para-item').length)
    return n > 20 && p > 0 ? { n, p } : null
  }, 20000)
  log('文本层 span / 段落数:', JSON.stringify(layoutReady))
  if (!layoutReady) throw new Error('文本层或段落提取未就绪')

  const paras = await A.$$eval('.para-item .para-text', (els) => els.map((e) => e.textContent ?? ''))
  log('第 1 页段落数:', paras.length, '前四段:', JSON.stringify(paras.slice(0, 4)))
  const hasSpacedCjk = paras.some((p) => /[\u4e00-\u9fff] [\u4e00-\u9fff]/.test(p))
  log('段落汉字间是否残留两端对齐空格:', hasSpacedCjk)
  if (hasSpacedCjk) log('残留空格的段落:', JSON.stringify(paras.filter((p) => /[\u4e00-\u9fff] [\u4e00-\u9fff]/.test(p))))

  // 1. 划词高亮
  const lineBox = await A.evaluate(() => {
    const spans = [...document.querySelectorAll('.textLayer span')].filter((s) => (s.textContent || '').length > 15)
    const el = spans[0]
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height, text: el.textContent }
  })
  log('划词目标行:', JSON.stringify(lineBox.text))
  await A.mouse.move(lineBox.x + 2, lineBox.y + lineBox.h / 2)
  await A.mouse.down()
  await A.mouse.move(lineBox.x + lineBox.w * 0.7, lineBox.y + lineBox.h / 2, { steps: 12 })
  await A.mouse.up()
  await sleep(400)
  const selText = await A.evaluate(() => window.getSelection()?.toString() ?? '')
  const hasBar = !!(await A.$('.sel-bar'))
  log('划词工具条:', hasBar, '选中文本:', JSON.stringify(selText.slice(0, 40)))
  if (!hasBar) throw new Error('划词后未出现高亮工具条')
  await A.click('.sel-color')
  await sleep(600)
  const hlCount = (await A.$$('.ann-hl')).length
  log('高亮矩形数:', hlCount)
  if (hlCount < 1) throw new Error('点颜色后未出现高亮')
  await A.screenshot({ path: 'C:/Users/15200/AppData/Local/Temp/e2e-reader-highlight.png' })

  // 2. 点段落 → 第 5 段设为断点
  await A.evaluate(() => document.querySelectorAll('.para-item .para-main')[4]?.click())
  await sleep(500)
  const readerPageAfterPara = await A.$eval('.reader-page', (el) => el.textContent)
  const focusCount = (await A.$$('.para-focus')).length
  log('选段后页眉:', readerPageAfterPara, '段落选中框:', focusCount)
  if (!readerPageAfterPara.includes('第 5 段') || focusCount < 1) throw new Error('段落锚点未生效')

  // 3. 段落笔记（点段落旁「批注」自动切到批注页并聚焦输入框）
  await A.evaluate(() => document.querySelectorAll('.para-item .para-note-btn')[4]?.click())
  await sleep(500)
  log('段落笔记自动聚焦:', await A.evaluate(() => document.activeElement?.className ?? ''))
  await A.keyboard.type('这一段是评估方法的核心前提，先记下来', { delay: 8 })
  await A.evaluate(() => { document.activeElement?.blur() })
  await sleep(600)
  const noteHlCount = (await A.$$('.ann-hl.note-hl')).length
  log('批注条目数:', (await A.$$('.ann-item')).length, '段落笔记底色框:', noteHlCount)
  if (noteHlCount < 1) throw new Error('段落笔记未在页面上标出')

  // 4. 给高亮补一条批注文字
  await A.focus('.ann-item:first-child .ann-note-input')
  await A.type('.ann-item:first-child .ann-note-input', '过拟合：训练误差降但验证误差升', { delay: 8 })
  await A.evaluate(() => { document.activeElement?.blur() })
  await sleep(600)
  const noteVal = await A.$eval('.ann-item:first-child .ann-note-input', (el) => el.value)
  log('高亮批注输入框值:', JSON.stringify(noteVal))

  // 4. 画笔手写
  const pageBox = await A.evaluate(() => document.querySelector('.pdf-page').getBoundingClientRect().toJSON())
  await A.evaluate(() => [...document.querySelectorAll('.tool-btn')].find((b) => b.textContent === '画笔')?.click())
  await sleep(200)
  await A.mouse.move(pageBox.x + 100, pageBox.y + 520)
  await A.mouse.down()
  await A.mouse.move(pageBox.x + 230, pageBox.y + 560, { steps: 10 })
  await A.mouse.up()
  await sleep(500)
  const inkCount = (await A.$$('.ink-layer polyline')).length
  log('手写笔迹:', inkCount)
  if (inkCount < 1) throw new Error('手写笔迹未保存')

  // 5. 悬浮小窗 → 展开
  await A.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '悬浮小窗')?.click())
  await sleep(1500)
  const miniOk = !!(await A.$('.mini-window')) && !!(await A.$('.mini-window canvas'))
  log('悬浮小窗出现:', miniOk)
  if (!miniOk) throw new Error('悬浮小窗未出现')
  await A.evaluate(() => [...document.querySelectorAll('.mini-window button')].find((b) => b.textContent.trim() === '展开')?.click())
  await sleep(2500)
  const readerAgain = await A.$eval('.reader-page', (el) => el.textContent).catch(() => 'NONE')
  log('展开后回到阅读器:', readerAgain)
  if (!String(readerAgain).includes('页')) throw new Error('悬浮小窗展开未回到阅读器')

  // 6. 关闭阅读器，检查断点与批注看板
  await A.evaluate(() => [...document.querySelectorAll('.reader-actions button')].find((b) => b.textContent.trim() === '关闭')?.click())
  await sleep(700)
  const anchorText = await A.$eval('.anchor-chip', (el) => el.textContent).catch(() => 'NONE')
  const board = await A.$$eval('.ann-board-item', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()))
  log('断点条:', anchorText)
  log('批注看板:', JSON.stringify(board))
  if (!String(anchorText).includes('第 1 页') || !String(anchorText).includes('第 5 段')) throw new Error('断点未记录到第 1 页第 5 段')
  if (board.length < 3) throw new Error('批注看板条目不足（应含高亮批注、段落笔记、手写）')
  if (!board.some((b) => b.includes('过拟合：训练误差降但验证误差升'))) throw new Error('高亮批注文字未落库')
  if (!board.some((b) => b.includes('这一段是评估方法的核心前提'))) throw new Error('段落笔记未落库')
  if (!board.some((b) => b.includes('手写'))) throw new Error('看板未包含手写批注')

  // 7. 引用：自动读取元数据并生成 GB/T 7714 / BibTeX
  const citeList = await A.$$eval('.cite-list li', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()))
  log('参考文献列表:', JSON.stringify(citeList))
  if (!citeList.length || !citeList[0].includes('机器学习导论')) throw new Error('PDF 元数据未自动生成引用')
  await A.evaluate(() => [...document.querySelectorAll('.material-actions button')].find((b) => b.textContent.trim() === '引用')?.click())
  await sleep(400)
  const gbt = await A.$eval('.cite-pre', (el) => el.textContent)
  await A.evaluate(() => [...document.querySelectorAll('.cite-tab')].find((b) => b.textContent.trim() === 'BibTeX')?.click())
  await sleep(250)
  const bib = await A.$eval('.cite-pre', (el) => el.textContent)
  log('GB/T:', gbt, '| BibTeX 首行:', bib.split('\n')[0])
  if (!gbt.includes('机器学习导论') || !bib.includes('@')) throw new Error('引用格式生成异常')
  await A.evaluate(() => [...document.querySelectorAll('.modal-foot button')].find((b) => b.textContent.includes('保存引用信息'))?.click())
  await sleep(400)

  // 8. 接续卡
  await A.evaluate(() => [...document.querySelectorAll('.head-actions button')].find((b) => b.textContent.trim() === '接续卡')?.click())
  await sleep(400)
  const card = await A.$eval('.card-pre', (el) => el.textContent)
  log('接续卡内容:', JSON.stringify(card.slice(0, 120)))
  if (!card.includes('精读第三章') || !card.includes('第 1 页')) throw new Error('接续卡内容不完整')
  await A.evaluate(() => [...document.querySelectorAll('.modal-head button')].find((b) => b.textContent.trim() === '关闭')?.click())
  await sleep(300)

  await A.screenshot({ path: 'C:/Users/15200/AppData/Local/Temp/e2e-reader-task.png' })

  // 9. 另一台设备加入，验证批注与段落断点同步
  const ctxB = await browser.createBrowserContext()
  const B = await ctxB.newPage()
  await B.setViewport({ width: 1280, height: 900 })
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
  const bReady = await waitFor(async () => {
    const title = await B.evaluate(() => document.querySelector('.task-title')?.textContent ?? '')
    if (title !== '精读第三章') return null
    const n = await B.evaluate(() => document.querySelectorAll('.ann-board-item').length)
    return n >= 3 ? title : null
  }, 15000)
  log('B 端收到任务与批注:', bReady)
  if (!bReady) throw new Error('另一台设备未收到任务/批注')
  const bAnchor = await B.$eval('.anchor-chip', (el) => el.textContent).catch(() => 'NONE')
  const bAnnCount = await B.$eval('.ann-count', (el) => el.textContent).catch(() => 'NONE')
  const bBoard = await B.$$eval('.ann-board-item', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()))
  log('B 端断点条:', bAnchor)
  log('B 端材料批注数:', bAnnCount)
  log('B 端批注看板:', JSON.stringify(bBoard))
  if (!String(bAnchor).includes('第 5 段')) throw new Error('B 端未同步到段落断点')
  if (!bBoard.some((b) => b.includes('过拟合')) || !bBoard.some((b) => b.includes('这一段是评估方法的核心前提')) || !bBoard.some((b) => b.includes('手写'))) throw new Error('B 端未同步到批注内容')

  const ok = !hasSpacedCjk && paras.length >= 5 && errors.length === 0
  log('页面 JS 错误:', errors.slice(0, 8))
  log(ok
    ? '✅ 精读工作台闭环成立：段落/高亮/笔记/手写/小窗/引用/接续卡全部可用且跨设备同步'
    : '❌ 精读工作台存在故障')
  if (!ok) process.exitCode = 1
} finally {
  await browser.close()
}
