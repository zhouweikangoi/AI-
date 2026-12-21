// 双设备协同验证（DOM 直接操作版，避免元素句柄在 React 重渲染中失效）
import puppeteer from 'puppeteer-core'
import path from 'node:path'
import { BASE, CHROME, OUT_DIR, SAMPLE_PDF } from './e2e-config.mjs'

const PDF = SAMPLE_PDF

const log = (...a) => console.log('[协同验证]', ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const openPair = async (page) => {
  await page.click('.status-btn')
  await sleep(250)
}
const closePair = async (page) => {
  await page.keyboard.press('Escape')
  await sleep(200)
}

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})

// 用原生 setter 写 input，确保 React 能感知
const setInput = (sel, val) => `(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return 'not-found';
  const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(val)});
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.blur();
  return 'ok';
})()`

try {
  const ctxA = await browser.createBrowserContext()
  const A = await ctxA.newPage()
  await A.setViewport({ width: 1400, height: 900 })
  await A.goto(BASE, { waitUntil: 'networkidle2' })

  // A 开启接续
  await openPair(A)
  await A.evaluate(() => {
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '开启接续')?.click()
  })
  await sleep(2000)
  const code = await A.evaluate(() => document.querySelector('.pair-title b')?.textContent.trim() ?? '')
  log('A 端接续码:', code)
  await closePair(A)

  // A 建任务并命名
  await A.evaluate(() => {
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.includes('新建'))?.click()
  })
  await A.waitForSelector('.title-input', { timeout: 15000 })
  await sleep(600)
  log('设置标题:', await A.evaluate(setInput('.title-input', '机器学习课程报告')))
  await sleep(1000)
  // 课程与截止日期也属于任务字段，应随任务一起同步到另一台设备
  log('设置课程:', await A.evaluate(setInput('.course-input', '机器学习')))
  await sleep(600)
  log('设置截止:', await A.evaluate(setInput('.due-input', '2027-01-10')))
  await sleep(1000)

  // A 导入 PDF
  const fiA = await A.$('input[type=file][accept*="pdf"]')
  await fiA.uploadFile(PDF)
  await sleep(2000)

  // A 打开 PDF 跳到第 4 页
  await A.evaluate(() => document.querySelector('.material-open')?.click())
  await A.waitForSelector('.reader-overlay', { timeout: 15000 })
  await sleep(2500)
  await A.evaluate(setInput('.page-jump', '4'))
  await A.evaluate(() => {
    const inp = document.querySelector('.page-jump')
    inp.dispatchEvent(new Event('input', { bubbles: true }))
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  await sleep(2000)
  log('A 端页码:', await A.evaluate(() => document.querySelector('.reader-page')?.textContent))

  await A.evaluate(() => {
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '关闭')?.click()
  })
  await sleep(1500)
  log('A 端材料行:', await A.evaluate(() => document.querySelector('.material-page')?.textContent))

  const srv1 = await (await fetch(`${BASE}/api/spaces/${code}`)).json()
  log('服务端此刻:', srv1.tasks.map((t) => `${t.title}(材料${t.materials.length})`), 'rev=', srv1.revision)

  // 设备 B：全新上下文（独立 localStorage / IndexedDB）
  const ctxB = await browser.createBrowserContext()
  const B = await ctxB.newPage()
  await B.setViewport({ width: 390, height: 844 })
  await B.goto(BASE, { waitUntil: 'networkidle2' })
  await openPair(B)
  await B.evaluate(setInput('.code-input', code))
  await sleep(300)
  await B.evaluate(() => {
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '加入')?.click()
  })
  await sleep(300)
  await closePair(B)
  await sleep(6000)

  const bTitles = await B.evaluate(() => [...document.querySelectorAll('.task-title')].map((e) => e.textContent))
  const bMat = await B.evaluate(() => document.querySelector('.material-page')?.textContent ?? '(无)')
  const bCourse = await B.evaluate(() => document.querySelector('.course-input')?.value ?? '')
  const bDue = await B.evaluate(() => document.querySelector('.due-input')?.value ?? '')
  log('B 端任务:', JSON.stringify(bTitles))
  log('B 端材料页码:', bMat)
  log('B 端课程/截止:', JSON.stringify({ course: bCourse, due: bDue }))

  await B.evaluate(() => document.querySelector('.material-open')?.click())
  await B.waitForSelector('.reader-overlay', { timeout: 15000 })
  await sleep(3000)
  const bReader = await B.evaluate(() => document.querySelector('.reader-page')?.textContent)
  const bCanvas = await B.evaluate(() => {
    const c = document.querySelector('.reader-canvas-wrap canvas')
    if (!c) return { found: false }
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
    let nw = 0
    for (let i = 0; i < d.length; i += 4) if (d[i] < 240 || d[i+1] < 240 || d[i+2] < 240) nw++
    return { found: true, w: c.width, h: c.height, nonWhite: nw }
  })
  log('B 端打开落在:', bReader)
  log('B 端 canvas:', JSON.stringify(bCanvas))

  await B.screenshot({ path: path.join(OUT_DIR, 'e2e-deviceB.png') })

  const ok = bTitles.includes('机器学习课程报告') && bMat.includes('4') && String(bReader).includes('4') && bCanvas.found && bCanvas.nonWhite > 0
    && bCourse === '机器学习' && bDue === '2027-01-10'
  log(ok
    ? '✅ 闭环成立：A 读到的第 4 页与课程/截止日期已同步到 B，B 点开直接落在第 4 页'
    : '❌ 闭环未达成')
  if (!ok) process.exitCode = 1
} finally {
  await browser.close()
}
