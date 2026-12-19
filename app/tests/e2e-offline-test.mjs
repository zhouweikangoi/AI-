// 断网续传验证：断网 → 本地多次修改（待同步数增长）→ 恢复 → 自动补同步 → 另一设备收到
import puppeteer from 'puppeteer-core'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const BASE = 'http://127.0.0.1:8787'
const PDF = 'C:/Users/15200/AppData/Local/Temp/test-doc.pdf'

const log = (...a) => console.log('[断网验证]', ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const openPair = async (page) => {
  await page.click('.status-btn')
  await sleep(250)
}
const closePair = async (page) => {
  await page.keyboard.press('Escape')
  await sleep(200)
}


// 用真实键盘输入模拟用户填写（比合成事件更贴近真实行为）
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
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})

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

const readPending = (page) => page.evaluate(() => {
  const el = document.querySelector('.pending-chip')
  return el ? el.textContent.trim() : '(无待同步标记)'
})

const readBanner = (page) => page.evaluate(() => {
  const b = document.querySelector('.offline-banner')
  if (!b) return '(无离线横幅)'
  return {
    title: b.querySelector('.offline-title')?.textContent ?? '',
    desc: b.querySelector('.offline-desc')?.textContent.replace(/\s+/g, ' ').trim() ?? '',
    logs: [...b.querySelectorAll('.offline-log li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim()),
  }
})

try {
  const ctxA = await browser.createBrowserContext()
  const A = await ctxA.newPage()
  await A.setViewport({ width: 1400, height: 900 })
  await A.goto(BASE, { waitUntil: 'networkidle2' })

  // 开启接续并建任务
  await openPair(A)
  await A.evaluate(() => {
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '开启接续')?.click()
  })
  await sleep(2000)
  const code = await A.evaluate(() => document.querySelector('.pair-title b')?.textContent.trim())
  log('接续码:', code)
  await closePair(A)

  await A.evaluate(() => {
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.includes('新建'))?.click()
  })
  await A.waitForSelector('.title-input', { timeout: 15000 })
  await sleep(600)
  await typeInto(A, '.title-input', '课程报告')
  await sleep(800)

  const fi = await A.$('input[type=file][accept*="pdf"]')
  await fi.uploadFile(PDF)
  await sleep(2500)

  // 等首次同步完成
  await sleep(6000)
  const serverBefore = await (await fetch(`${BASE}/api/spaces/${code}`)).json()
  log('断网前服务端:', serverBefore.tasks.map((t) => `${t.title}|材料${t.materials.length}`), 'rev=', serverBefore.revision)
  log('断网前待同步:', await readPending(A))

  // ---- 断网 ----
  log('--- 打开「模拟断网」开关 ---')
  await A.evaluate(() => {
    const cb = document.querySelector('.switch input')
    if (!cb) throw new Error('未找到演示开关')
    cb.click()
  })
  await sleep(2500)

  const banner1 = await readBanner(A)
  log('离线横幅标题:', banner1.title)
  log('离线横幅说明:', banner1.desc.slice(0, 90))

  // 断网期间做多次本地修改
  log('--- 断网期间本地修改 ---')
  await typeInto(A, '.title-input', '课程报告（离线改的标题）')
  await sleep(700)
  await typeInto(A, 'textarea:not(.note-area)', '断网时补的一段描述', 0)
  await sleep(700)
  await typeInto(A, '.note-area', '断网时记下的断点：第 4 页有个公式没懂', 0)
  await sleep(900)

  const pendingOffline = await readPending(A)
  log('离线期间待同步计数:', pendingOffline)
  const banner2 = await readBanner(A)
  log('离线事件日志:')
  banner2.logs.forEach((l) => log('   ', l))

  // 断网期间打开 PDF（离线可用性）
  const canOpenPdf = await A.evaluate(async () => {
    const btn = document.querySelector('.material-open')
    if (!btn) return 'no-button'
    btn.click()
    return 'clicked'
  })
  await sleep(2500)
  const readerOffline = await A.evaluate(() => document.querySelector('.reader-page')?.textContent ?? '(未打开)')
  log('断网期间打开 PDF:', canOpenPdf, '→', readerOffline)
  await A.evaluate(() => {
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '关闭')?.click()
  })
  await sleep(800)

  // 服务端此刻应仍是断网前的内容
  const serverDuring = await (await fetch(`${BASE}/api/spaces/${code}`)).json()
  log('断网期间服务端（应未变）:', serverDuring.tasks.map((t) => t.title), 'rev=', serverDuring.revision)

  // ---- 恢复网络 ----
  log('--- 关闭「模拟断网」开关 ---')
  await A.evaluate(() => {
    document.querySelector('.switch input')?.click()
  })
  await sleep(8000)

  const pendingAfter = await readPending(A)
  log('恢复后待同步计数:', pendingAfter)
  const serverAfter = await (await fetch(`${BASE}/api/spaces/${code}`)).json()
  log('恢复后服务端:', serverAfter.tasks.map((t) => `${t.title}|描述:${t.description}|断点:${t.progress.note}`), 'rev=', serverAfter.revision)

  // ---- 另一设备验证收到 ----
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
  await sleep(6000)

  const bTitle = await B.evaluate(() => document.querySelector('.task-title')?.textContent ?? '(无)')
  const bNote = await B.evaluate(() => document.querySelector('.note-area')?.value ?? '(无)')
  log('B 端任务标题:', bTitle)
  log('B 端断点备注:', bNote)

  await A.screenshot({ path: 'C:/Users/15200/AppData/Local/Temp/e2e-offline-restored.png' })

  // 判定
  const ok = serverAfter.tasks[0]?.title === '课程报告（离线改的标题）'
    && serverAfter.tasks[0]?.description === '断网时补的一段描述'
    && serverAfter.tasks[0]?.progress?.note?.includes('断网时记下的断点')
    && bTitle === '课程报告（离线改的标题）'
    && bNote.includes('断网时记下的断点')
    && readerOffline.includes('页')
  log(ok
    ? '✅ 断网续传闭环成立：离线改动全部补同步，另一设备完整收到'
    : '❌ 断网续传未达成闭环')
} finally {
  await browser.close()
}
