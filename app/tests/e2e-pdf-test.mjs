// 端到端验证：导入 PDF → 打开阅读器 → 跳页 → 断点自动记录 → 同步
import puppeteer from 'puppeteer-core'
import { fileURLToPath } from 'node:url'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const BASE = 'http://127.0.0.1:8787'
const PDF = fileURLToPath(new URL('../../samples/机器学习导论-第三章.pdf', import.meta.url))

const log = (...a) => console.log('[验证]', ...a)

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--allow-file-access-from-files'],
})

try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1280, height: 900 })
  const errors = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })

  await page.goto(BASE, { waitUntil: 'networkidle2' })
  log('页面已打开')

  // 1. 新建任务
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('button')]
    btns.find((b) => b.textContent.includes('新建'))?.click()
  })
  await new Promise((r) => setTimeout(r, 600))

  // 填任务名
  const titleInput = await page.$('.title-input')
  await titleInput.click({ clickCount: 3 })
  await titleInput.type('机器学习课程报告')
  await page.evaluate(() => document.querySelector('.title-input')?.blur())
  await new Promise((r) => setTimeout(r, 400))

  // 2. 导入 PDF
  const fileInput = await page.$('input[type=file][accept*="pdf"]')
  if (!fileInput) throw new Error('未找到 PDF 文件输入框')
  await fileInput.uploadFile(PDF)
  await new Promise((r) => setTimeout(r, 1500))

  const matCount = await page.$$eval('.material-list li', (els) => els.length)
  log('材料行数:', matCount)
  const matText = await page.$eval('.material-list li', (el) => el.textContent)
  log('材料行内容:', JSON.stringify(matText))

  // 3. 打开 PDF 阅读器
  const openBtn = await page.$('.material-open')
  if (!openBtn) throw new Error('未找到「打开 PDF」按钮')
  await openBtn.click()
  await new Promise((r) => setTimeout(r, 2500))

  const readerVisible = await page.$('.reader-overlay')
  log('阅读器已打开:', !!readerVisible)

  const pageInfo = await page.$eval('.reader-page', (el) => el.textContent).catch(() => '(无)')
  log('页码指示:', pageInfo)

  // 4. 检查 canvas 是否真的渲染了内容（非纯白）
  const canvasStats = await page.evaluate(() => {
    const c = document.querySelector('.reader-canvas-wrap canvas')
    if (!c) return { found: false }
    const ctx = c.getContext('2d')
    const d = ctx.getImageData(0, 0, c.width, c.height).data
    let nonWhite = 0
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] < 240 || d[i + 1] < 240 || d[i + 2] < 240) nonWhite++
    }
    return { found: true, w: c.width, h: c.height, nonWhite, total: d.length / 4 }
  })
  log('canvas 渲染:', JSON.stringify(canvasStats))
  if (!canvasStats.found) throw new Error('canvas 未渲染')
  if (!canvasStats.nonWhite) throw new Error('canvas 是空白的，PDF 未真正渲染')

  // 5. 跳到第 3 页
  const jump = await page.$('.page-jump')
  await jump.click({ clickCount: 3 })
  await jump.type('3')
  await jump.press('Enter')
  await new Promise((r) => setTimeout(r, 1800))
  const afterJump = await page.$eval('.reader-page', (el) => el.textContent)
  log('跳转后页码:', afterJump)

  const canvasAfter = await page.evaluate(() => {
    const c = document.querySelector('.reader-canvas-wrap canvas')
    const ctx = c.getContext('2d')
    const d = ctx.getImageData(0, 0, c.width, c.height).data
    let nonWhite = 0
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] < 240 || d[i + 1] < 240 || d[i + 2] < 240) nonWhite++
    }
    return nonWhite
  })
  log('跳转后 canvas 非白像素:', canvasAfter)
  if (canvasAfter === canvasStats.nonWhite) {
    log('⚠️ 跳转后像素数完全相同，可能未真正换页')
  } else {
    log('✅ 跳页后画面确实变了')
  }

  // 6. 关闭阅读器，检查断点是否自动记录
  await page.evaluate(() => {
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '关闭')?.click()
  })
  await new Promise((r) => setTimeout(r, 900))

  const recorded = await page.evaluate(() => {
    const el = document.querySelector('.material-page')
    return el ? el.textContent : '(未找到)'
  })
  log('材料行显示的页码（应为第 3 页）:', recorded)

  const anchor = await page.evaluate(async () => {
    const dbs = await indexedDB.databases()
    return dbs.map((d) => d.name)
  })
  log('IndexedDB 库:', anchor.join(', '))

  if (errors.length) {
    log('⚠️ 页面错误:')
    errors.forEach((e) => log('   ', e))
  } else {
    log('✅ 无 JS 错误')
  }

  // 截图存档
  await page.screenshot({ path: 'C:/Users/15200/AppData/Local/Temp/e2e-reader.png' })
  log('截图已保存')
} finally {
  await browser.close()
}
