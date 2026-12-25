// 交付格式验证：截止日期 → .ics（系统日历 / Outlook / 飞书日历），参考文献 → .bib / .ris（Zotero / EndNote）。
// 下载内容按真实文件断言，而不是只看按钮存在。
import fs from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer-core'
import { BASE, CHROME, OUT_DIR, SAMPLE_PDF } from './e2e-config.mjs'

const log = (...a) => console.log('[导出验证]', ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 本地自然日 + offset 天，返回 input[type=date] 需要的 YYYY-MM-DD */
const ymd = (offset) => {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const compact = (value) => value.replace(/-/g, '')

const downloadDir = fs.mkdtempSync(path.join(OUT_DIR, 'downloads-'))

const waitFile = async (ext, timeout = 12000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const hit = fs.readdirSync(downloadDir)
      .filter((name) => name.endsWith(ext) && !name.endsWith('.crdownload'))
      .map((name) => path.join(downloadDir, name))
    if (hit.length) {
      const file = hit[0]
      if (fs.statSync(file).size > 0) return file
    }
    await sleep(150)
  }
  throw new Error(`未收到 ${ext} 下载文件，目录内：${fs.readdirSync(downloadDir).join(', ') || '（空）'}`)
}

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})

const clickButton = async (page, text) => {
  const clicked = await page.evaluate((label) => {
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === label)
    if (!btn) return false
    btn.click()
    return true
  }, text)
  if (!clicked) throw new Error(`未找到按钮：${text}`)
  await sleep(450)
}

const typeInto = async (page, selector, text) => {
  const el = await page.$(selector)
  if (!el) throw new Error(`未找到输入框：${selector}`)
  await el.click({ clickCount: 3 })
  await page.keyboard.press('Backspace')
  await el.type(text, { delay: 8 })
  await page.evaluate((s) => document.querySelector(s)?.blur(), selector)
  await sleep(500)
}

/** 日期输入框用原生 setter 赋值：直接键盘输入在部分 Chrome 版本上会被日期控件吞掉 */
const setDate = async (page, selector, value) => {
  await page.$eval(selector, (el, v) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, value)
  await page.evaluate((s) => document.querySelector(s)?.blur(), selector)
  await sleep(600)
}

let failed = false
const expect = (cond, msg) => { if (!cond) { failed = true; log(`❌ ${msg}`) } }

try {
  const page = await browser.newPage()
  const cdp = await page.createCDPSession()
  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir })
  await page.setViewport({ width: 1600, height: 1000 })
  await page.goto(BASE, { waitUntil: 'networkidle2' })

  // ---------- 截止日期 → .ics ----------
  await clickButton(page, '新建')
  await page.waitForSelector('.title-input', { timeout: 15000 })
  const title = '机器学习第三章复习'
  const course = '机器学习'
  const due = ymd(2)
  const dueEnd = ymd(3)
  await typeInto(page, '.title-input', title)
  await typeInto(page, '.course-input', course)
  await setDate(page, '.due-input', due)
  await clickButton(page, '加入日历')

  const icsFile = await waitFile('.ics')
  const ics = fs.readFileSync(icsFile, 'utf8')
  log('ICS 文件名:', path.basename(icsFile), '| 字节:', Buffer.byteLength(ics))
  expect(path.basename(icsFile).includes(title) && path.basename(icsFile).includes('截止'), 'ICS 文件名应取自任务标题')
  expect(ics.startsWith('BEGIN:VCALENDAR\r\n'), 'ICS 缺少 VCALENDAR 头')
  expect(ics.includes('END:VCALENDAR\r\n'), 'ICS 缺少 VCALENDAR 尾')
  expect(ics.includes(`DTSTART;VALUE=DATE:${compact(due)}`), 'ICS 截止日不正确')
  expect(ics.includes(`DTEND;VALUE=DATE:${compact(dueEnd)}`), 'ICS 全天事件结束日应为次日')
  expect(ics.includes(`SUMMARY:【${course}】${title}截止`), 'ICS 标题未带课程或任务名')
  expect(ics.includes('TRIGGER:-P1D'), 'ICS 缺少提前一天提醒')
  expect(!ics.replace(/\r\n/g, '').includes('\n'), 'ICS 出现非 CRLF 换行，部分日历会拒绝导入')
  const oversized = ics.split('\r\n').filter((line) => Buffer.byteLength(line) > 75)
  expect(oversized.length === 0, `ICS 存在超过 75 字节的行：${oversized[0]}`)

  // ---------- 参考文献 → .bib / .ris ----------
  const fileInput = await page.$('input[type=file][accept*="pdf"]')
  if (!fileInput) throw new Error('未找到导入 PDF 入口')
  await fileInput.uploadFile(SAMPLE_PDF)
  await page.waitForSelector('.cite-list li', { timeout: 20000 })
  await sleep(600)

  await clickButton(page, '导出 .bib')
  const bibFile = await waitFile('.bib')
  const bib = fs.readFileSync(bibFile, 'utf8')
  log('BIB 文件名:', path.basename(bibFile), '| 首行:', bib.split('\n')[0])
  expect(bib.trimStart().startsWith('@'), 'BibTeX 内容缺少条目起始符')
  expect(bib.includes('title'), 'BibTeX 缺少标题字段')

  await clickButton(page, '导出 RIS')
  const risFile = await waitFile('.ris')
  const ris = fs.readFileSync(risFile, 'utf8')
  log('RIS 文件名:', path.basename(risFile), '| 行数:', ris.split('\r\n').length)
  expect(path.basename(risFile).includes('参考文献'), 'RIS 文件名不正确')
  expect(/^TY  - \S+/m.test(ris), 'RIS 缺少类型标签 TY')
  expect(/^TI  - \S+/m.test(ris), 'RIS 缺少标题标签 TI')
  expect(/^ER  - /m.test(ris), 'RIS 缺少结束标签 ER')
  expect(ris.includes('机器学习导论'), 'RIS 未包含 PDF 自动读到的标题')

  log(failed ? '❌ 导出验证存在未通过项' : '✅ 导出验证通过：.ics 可导入日历，.bib / .ris 可导入文献管理器')
} catch (error) {
  failed = true
  log('❌ 导出验证异常:', error.stack || error.message)
} finally {
  await browser.close()
  if (!failed) fs.rmSync(downloadDir, { recursive: true, force: true })
}
if (failed) process.exitCode = 1
