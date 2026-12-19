// 生成演示截图：三端对照、冲突面板、断网续传
// 用法：node tests/capture-shots.mjs
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import path from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const BASE = 'http://127.0.0.1:8787'
const PDF = 'C:/Users/15200/AppData/Local/Temp/test-doc.pdf'
const OUT = 'E:/python/project/人工智能挑战赛/新赛-软件创新大赛/screenshots'

const log = (...a) => console.log('[截图]', ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--force-device-scale-factor=2'],
})

try {
  const ctxA = await browser.createBrowserContext()
  const A = await ctxA.newPage()
  await A.setViewport({ width: 1560, height: 1000, deviceScaleFactor: 2 })
  await A.goto(BASE, { waitUntil: 'networkidle2' })

  // ===== 建一个内容完整的任务 =====
  await A.evaluate(() => {
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.includes('新建'))?.click()
  })
  await A.waitForSelector('.title-input', { timeout: 15000 })
  await sleep(600)
  await typeInto(A, '.title-input', '机器学习课程报告')
  await typeInto(A, 'textarea', '读完第三章，整理模型对比与结论', 0)
  const fi = await A.$('input[type=file][accept*="pdf"]')
  await fi.uploadFile(PDF)
  await sleep(2000)
  await typeInto(A, 'textarea', '读到第 4 页，交叉熵那段公式没懂', 1)
  await sleep(1500)

  // 开启接续
  await A.evaluate(() => {
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '开启接续')?.click()
  })
  await sleep(2000)
  const code = await A.evaluate(() => document.querySelector('.pair-title b')?.textContent.trim())
  log('接续码:', code)

  // ===== 截图1：三端对照 =====
  await A.evaluate(() => {
    ;[...document.querySelectorAll('.vs-btn')].find((b) => b.textContent.includes('三端对照'))?.click()
  })
  await sleep(1500)
  const compareEl = await A.$('.compare')
  await compareEl.screenshot({ path: path.join(OUT, '01-三端对照.png') })
  log('已保存 01-三端对照.png')

  // ===== 截图2：断网续传 =====
  await A.evaluate(() => {
    ;[...document.querySelectorAll('.vs-btn')].find((b) => b.textContent.includes('实际界面'))?.click()
  })
  await sleep(800)
  await A.evaluate(() => { document.querySelector('.switch input')?.click() })
  await sleep(2500)
  await typeInto(A, 'textarea', '断网时补记：老师说要加实验部分', 0)
  await sleep(1500)
  const offlineEl = await A.$('.app')
  await offlineEl.screenshot({ path: path.join(OUT, '02-断网续传.png') })
  log('已保存 02-断网续传.png')

  // 恢复网络
  await A.evaluate(() => { document.querySelector('.switch input')?.click() })
  await sleep(5000)

  // ===== 截图3：冲突人工确认 =====
  const ctxB = await browser.createBrowserContext()
  const B = await ctxB.newPage()
  await B.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 })
  await B.goto(BASE, { waitUntil: 'networkidle2' })
  await B.evaluate((c) => {
    const inp = document.querySelector('.code-input')
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(inp, c)
    inp.dispatchEvent(new Event('input', { bubbles: true }))
  }, code)
  await sleep(300)
  await B.evaluate(() => {
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '加入')?.click()
  })
  await sleep(6000)

  // B 断网，B 改描述
  await B.evaluate(() => { document.querySelector('.switch input')?.click() })
  await sleep(2000)
  await typeInto(B, 'textarea', '我觉得结论有问题，得先补实验', 0)
  await sleep(1200)

  // A 改描述并同步
  await typeInto(A, 'textarea', '第三章已读完，结论我认为成立', 0)
  await sleep(7000)

  // B 恢复网络 → 冲突出现
  await B.evaluate(() => { document.querySelector('.switch input')?.click() })
  await sleep(10000)

  const hasConflict = await B.$('.conflict-panel')
  if (!hasConflict) {
    log('⚠️ 未出现冲突面板，跳过该截图')
  } else {
    const panel = await B.$('.conflict-panel')
    await panel.screenshot({ path: path.join(OUT, '03-冲突人工确认.png') })
    log('已保存 03-冲突人工确认.png')

    // 顺便截一张整体界面（含冲突面板的上下文）
    const appEl = await B.$('.app')
    await appEl.screenshot({ path: path.join(OUT, '03b-冲突界面全貌.png') })
    log('已保存 03b-冲突界面全貌.png')
  }

  log('输出目录:', OUT)
  fs.readdirSync(OUT).forEach((f) => log('  ', f))
} finally {
  await browser.close()
}
