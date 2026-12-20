// 录制视频中的真实界面片段（CDP Page.screencast + 可见指针）。
// 用法：E2E_BASE=http://127.0.0.1:8793 VIDEO_SPACE=450602 node tools/demo/record-live.mjs [场景id ...]
// 片段输出到 VIDEO_BUILD/live/<场景id>/frames，再由 build-video.mjs 编码。
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BASE, CHROME } from '../../tests/e2e-config.mjs'

const BUILD = process.env.VIDEO_BUILD || path.join(os.tmpdir(), 'jixu-video-build')
const LIVE = path.join(BUILD, 'live')
fs.mkdirSync(LIVE, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const W = 1600
const H = 900

const CURSOR_JS = () => {
  if (document.getElementById('video-demo-cursor')) return
  const style = document.createElement('style')
  style.id = 'video-demo-cursor-style'
  style.textContent = '#video-demo-cursor{position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;width:24px;height:26px;filter:drop-shadow(0 2px 3px rgba(0,0,0,.32));transition:transform .035s linear}#video-demo-ring{position:fixed;left:0;top:0;z-index:2147483646;width:38px;height:38px;margin:-19px 0 0 -19px;border-radius:50%;border:3px solid rgba(15,118,110,.65);pointer-events:none;opacity:0;transform:translate(-100px,-100px)}'
  document.head.appendChild(style)
  const cursor = document.createElement('div')
  cursor.id = 'video-demo-cursor'
  cursor.innerHTML = '<svg width="24" height="26" viewBox="0 0 24 26"><path d="M2 1.5v19.2l5.1-4.7 3.5 7.5 3.3-1.6-3.5-7.1h6.8L2 1.5z" fill="#ffffff" stroke="#0a4f49" stroke-width="1.8" stroke-linejoin="round"/></svg>'
  document.body.appendChild(cursor)
  const ring = document.createElement('div')
  ring.id = 'video-demo-ring'
  document.body.appendChild(ring)
  let at = { x: 900, y: 520 }
  document.addEventListener('mousemove', (e) => {
    at = { x: e.clientX, y: e.clientY }
    cursor.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`
  }, true)
  document.addEventListener('mousedown', () => {
    ring.style.transform = `translate(${at.x}px, ${at.y}px)`
    ring.animate([{ opacity: 0.9, width: '20px', height: '20px', margin: '-10px 0 0 -10px' }, { opacity: 0, width: '64px', height: '64px', margin: '-32px 0 0 -32px' }], { duration: 420, easing: 'ease-out' })
  }, true)
}

const installCursor = (page) => page.evaluate(CURSOR_JS)

const findExpr = ({ selector, text, index, exact }) => {
  const els = [...document.querySelectorAll(selector)]
  const norm = (s) => s.replace(/\s+/g, ' ').trim()
  if (text == null) return els[index] ?? null
  const matches = els.filter((el) => exact ? norm(el.textContent || '') === text : norm(el.textContent || '').includes(text))
  return matches[index] ?? null
}

async function locate(page, options, scroll = true) {
  const { selector = 'button', text = null, index = 0, exact = true } = options
  const info = await page.evaluate(({ selector, text, index, exact, scroll, serializedFind }) => {
    const find = eval(`(${serializedFind})`)
    const el = find({ selector, text, index, exact })
    if (!el) return null
    if (scroll) el.scrollIntoView({ block: 'center', behavior: 'auto' })
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, top: r.top, bottom: r.bottom }
  }, { selector, text, index, exact, scroll, serializedFind: findExpr.toString() })
  return info
}

async function hoverEl(page, options, steps = 16, settle = 220) {
  const info = await locate(page, options, true)
  if (!info) throw new Error(`hoverEl 未找到：${JSON.stringify(options)}`)
  await sleep(180)
  const fresh = await locate(page, { ...options, text: options.text ?? null }, false)
  await page.mouse.move(fresh.x, fresh.y, { steps })
  await sleep(settle)
}

async function clickEl(page, options, { hoverWait = 160, after = 520, steps = 14 } = {}) {
  const info = await locate(page, options, true)
  if (!info) throw new Error(`clickEl 未找到：${JSON.stringify(options)}`)
  await sleep(180)
  const fresh = await locate(page, options, false)
  if (!fresh) throw new Error(`clickEl 滚动后未找到：${JSON.stringify(options)}`)
  await page.mouse.move(fresh.x, fresh.y, { steps })
  await sleep(hoverWait)
  await page.mouse.click(fresh.x, fresh.y)
  await sleep(after)
}

async function typeInto(page, selector, text) {
  await clickEl(page, { selector }, { hoverWait: 100, after: 180 })
  await page.keyboard.down('Control')
  await page.keyboard.press('KeyA')
  await page.keyboard.up('Control')
  await page.keyboard.press('Backspace')
  await page.keyboard.type(text, { delay: 22 })
  await page.keyboard.press('Tab')
  await sleep(500)
}

async function resetWork(page) {
  await page.goto('about:blank')
  await page.goto(BASE, { waitUntil: 'networkidle2' })
  await page.waitForSelector('.detail', { timeout: 20000 })
  await page.evaluate(() => window.scrollTo(0, 0))
  await installCursor(page)
  await page.mouse.move(920, 470, { steps: 8 })
  await sleep(650)
}

async function record(page, id) {
  const dir = path.join(LIVE, id)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const frames = []
  const state = { startEpoch: 0, endEpoch: 0 }
  const client = await page.createCDPSession()
  client.on('Page.screencastFrame', async ({ data, sessionId }) => {
    try {
      if (!state.startEpoch) {
        await client.send('Page.screencastFrameAck', { sessionId })
        return
      }
      const now = Date.now() - state.startEpoch
      const file = `${String(frames.length).padStart(6, '0')}.jpg`
      fs.writeFileSync(path.join(dir, file), Buffer.from(data, 'base64'))
      frames.push({ file, t: now })
      await client.send('Page.screencastFrameAck', { sessionId })
    } catch { /* 停止录制后忽略最后一个 ACK 错误 */ }
  })
  await client.send('Page.startScreencast', { format: 'jpeg', quality: 82, maxWidth: W, maxHeight: H, everyNthFrame: 1 })
  state.startEpoch = Date.now()
  console.log(`[${id}] start`)
  async function at(sec) {
    const remain = state.startEpoch + sec * 1000 - Date.now()
    if (remain > 0) await sleep(remain)
  }
  async function finish(duration) {
    await at(duration - 0.05)
    state.endEpoch = Date.now() - state.startEpoch
    try { await client.send('Page.stopScreencast') } catch { /* ignore */ }
    fs.writeFileSync(path.join(dir, 'frames.json'), JSON.stringify({ duration, end: state.endEpoch, fps: 1, frames }, null, 2))
    console.log(`[${id}] done: ${frames.length} frames, ${state.endEpoch}ms`)
    await sleep(250)
  }
  return { at, finish }
}

async function joinSeeded(page, code) {
  await page.evaluate((c) => {
    document.querySelector('.status-btn')?.click()
    const inp = document.querySelector('.code-input')
    if (!inp) return
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(inp, c)
    inp.dispatchEvent(new Event('input', { bubbles: true }))
  }, code)
  await sleep(350)
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '加入')?.click())
  await sleep(3500)
  await page.keyboard.press('Escape')
  await page.waitForSelector('.detail', { timeout: 20000 })
  await sleep(1000)
}

/* ------------------------------------------------------------------ */
/* 场景 01 · 三端真实能力                                                */
/* ------------------------------------------------------------------ */
async function scene01(page) {
  await resetWork(page)
  const rec = await record(page, '01-device')
  await rec.at(2.8)
  await clickEl(page, { selector: 'button', text: '三端对照' }, { after: 700 })
  await rec.at(8.3)
  await hoverEl(page, { selector: '.device-col.phone > button' }, 12, 120)
  await rec.at(8.7)
  await clickEl(page, { selector: '.device-col.phone > button' }, { after: 950 })
  await rec.at(11.2)
  await hoverEl(page, { selector: '.note-area' }, 22, 500)
  await rec.at(13.0)
  await hoverEl(page, { selector: '.material-open' }, 22, 500)
  await rec.at(15.3)
  await clickEl(page, { selector: 'button', text: '三端对照' }, { after: 550 })
  await rec.at(16.2)
  await clickEl(page, { selector: '.device-col.tablet > button' }, { after: 800 })
  await rec.at(17.7)
  await hoverEl(page, { selector: '.ann-count' }, 16, 450)
  await rec.at(19.6)
  await clickEl(page, { selector: 'button', text: '三端对照' }, { after: 550 })
  await rec.at(20.35)
  await clickEl(page, { selector: '.device-col.desktop > button' }, { after: 850 })
  await rec.at(22.7)
  await page.evaluate(() => document.querySelector('.ai-block')?.scrollIntoView({ block: 'center', behavior: 'auto' }))
  await sleep(350)
  await page.mouse.move(1140, 590, { steps: 22 })
  await rec.at(25.2)
  await hoverEl(page, { selector: '.ai-card .ai-card-head button' }, 12, 340)
  await rec.at(26.6)
  await clickEl(page, { selector: 'button', text: '三端对照' }, { after: 500 })
  await rec.at(27.6)
  await hoverEl(page, { selector: '.device-col.phone > button' }, 16, 350)
  await rec.at(28.25)
  await clickEl(page, { selector: '.device-col.phone > button' }, { after: 900 })
  await rec.at(30.7)
  await hoverEl(page, { selector: '.device-mode-note' }, 14, 450)
  await rec.at(32.1)
  await hoverEl(page, { selector: '.material-open' }, 18, 500)
  await rec.at(34.2)
  await page.mouse.move(800, 460, { steps: 25 })
  await rec.at(36.5)
  await hoverEl(page, { selector: '.description-placeholder, .desc-area' }, 18, 550)
  await rec.finish(41.4)
}

/* ------------------------------------------------------------------ */
/* 场景 02 · 录音与点回原话                                              */
/* ------------------------------------------------------------------ */
async function scene02(page) {
  await resetWork(page)
  const rec = await record(page, '02-audio')
  await rec.at(0.9)
  await clickEl(page, { selector: '.anchor-chip button' }, { after: 500 })
  await page.waitForSelector('.audio-panel', { timeout: 15000 })
  await sleep(1600)
  await rec.at(5.5)
  await hoverEl(page, { selector: '.seg-item:nth-child(1) .seg-time' }, 18, 500)
  await rec.at(7.0)
  await clickEl(page, { selector: '.seg-item:nth-child(2) .seg-time' }, { after: 900 })
  await rec.at(10.0)
  await hoverEl(page, { selector: '.rate-btn', text: '1.5x' }, 16, 350)
  await rec.at(11.5)
  await clickEl(page, { selector: '.rate-btn', text: '1.5x' }, { after: 700 })
  await rec.at(13.55)
  await clickEl(page, { selector: '.audio-actions button', text: '悬浮小窗' }, { after: 1000 })
  await rec.at(16.0)
  await hoverEl(page, { selector: '.mini-window .mini-audio-controls button', text: '上一句' }, 18, 420)
  await rec.at(18.0)
  await clickEl(page, { selector: '.mini-window button', text: '上一句' }, { after: 900 })
  await rec.at(20.8)
  await hoverEl(page, { selector: '.note-area' }, 22, 420)
  await rec.at(23.6)
  await clickEl(page, { selector: '.mini-window button', text: '下一句' }, { after: 900 })
  await rec.at(25.4)
  await hoverEl(page, { selector: '.mini-audio-cur' }, 12, 500)
  await rec.finish(29.2)
}

/* ------------------------------------------------------------------ */
/* 场景 03 · 断网续传                                                    */
/* ------------------------------------------------------------------ */
async function scene03(page) {
  await resetWork(page)
  const rec = await record(page, '03-offline')
  await rec.at(0.8)
  await clickEl(page, { selector: '.status-btn' }, { after: 420 })
  await rec.at(1.8)
  await clickEl(page, { selector: '.switch-track' }, { after: 420 })
  await page.keyboard.press('Escape')
  await sleep(500)
  await rec.at(3.0)
  await typeInto(page, '.note-area', '断网也要接着记，先弄懂交叉熵公式')
  await rec.at(8.4)
  await clickEl(page, { selector: '.status-btn' }, { after: 480 })
  await rec.at(10.0)
  await hoverEl(page, { selector: '.pending-chip' }, 18, 600)
  await rec.at(13.2)
  await page.keyboard.press('Escape')
  await rec.at(14.7)
  await clickEl(page, { selector: '.status-btn' }, { after: 420 })
  await rec.at(15.5)
  await clickEl(page, { selector: '.switch-track' }, { after: 700 })
  await page.keyboard.press('Escape')
  await rec.at(19.3)
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'auto' }))
  await rec.at(21.8)
  await clickEl(page, { selector: '.status-btn' }, { after: 600 })
  await rec.at(22.9)
  await hoverEl(page, { selector: '.sync-state' }, 12, 500)
  await rec.finish(24.1)
}

/* ------------------------------------------------------------------ */
/* 场景 04 · PDF 精读                                                    */
/* ------------------------------------------------------------------ */
async function scene04(page) {
  await resetWork(page)
  const rec = await record(page, '04-reading')
  await rec.at(0.7)
  await clickEl(page, { selector: '.material-open:not(.audio)' }, { after: 450 })
  await page.waitForSelector('.reader-overlay', { timeout: 15000 })
  await page.waitForFunction(() => /第\s*\d+\s*\/\s*\d+\s*页/.test(document.querySelector('.reader-page')?.textContent || ''), { timeout: 15000 })
  await sleep(1200)
  await rec.at(6.2)
  await clickEl(page, { selector: '.para-list .para-item:nth-child(3) .para-main' }, { after: 850 })
  await rec.at(8.6)
  await clickEl(page, { selector: '.para-list .para-item:nth-child(5) .para-main' }, { after: 850 })
  await rec.at(10.8)
  await hoverEl(page, { selector: '.tool-btn', text: '画笔' }, 16, 550)
  await rec.at(12.6)
  await hoverEl(page, { selector: '.tool-btn', text: '文本' }, 16, 400)
  await rec.at(14.1)
  await clickEl(page, { selector: '.side-tab', text: '批注', exact: false }, { after: 1000 })
  await rec.at(16.2)
  await hoverEl(page, { selector: '.ann-list .ann-item:nth-child(2) .ann-note-input' }, 18, 600)
  await rec.at(19.0)
  await page.evaluate(() => {
    const el = document.querySelector('.ann-list .ann-item:nth-child(2) .ann-note-input')
    if (el) el.scrollIntoView({ block: 'center', behavior: 'auto' })
  })
  await sleep(500)
  await page.mouse.move(1080, 610, { steps: 15 })
  await rec.at(20.4)
  await clickEl(page, { selector: '.reader-actions button', text: '关闭' }, { after: 650 })
  await rec.at(21.25)
  await clickEl(page, { selector: '.ann-board-actions button', text: '定位' }, { after: 1000 })
  await page.waitForSelector('.reader-overlay', { timeout: 15000 })
  await sleep(1600)
  await rec.at(24.3)
  await page.mouse.move(800, 520, { steps: 18 })
  await rec.finish(26.9)
}

/* ------------------------------------------------------------------ */
/* 场景 05 · 冲突人工确认（独立双上下文现场）                             */
/* ------------------------------------------------------------------ */
async function setupConflict(browser) {
  const ctxA = await browser.createBrowserContext()
  const A = await ctxA.newPage()
  await A.setViewport({ width: W, height: H })
  await A.goto(BASE, { waitUntil: 'networkidle2' })
  await A.evaluate(() => document.querySelector('.status-btn')?.click())
  await sleep(250)
  await A.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '开启接续')?.click())
  await sleep(2200)
  const code = await A.$eval('.pair-title b', (el) => el.textContent.trim())
  await A.keyboard.press('Escape')
  await sleep(300)
  await A.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('新建'))?.click())
  await A.waitForSelector('.title-input')
  await sleep(400)
  const pasteValue = async (p, sel, text) => {
    const el = await p.$(sel)
    await el.click({ clickCount: 3 })
    await p.keyboard.press('Backspace')
    await el.type(text, { delay: 8 })
    await p.evaluate((s) => document.querySelector(s)?.blur(), sel)
    await sleep(400)
  }
  await pasteValue(A, '.title-input', '课程报告（冲突演示）')
  await pasteValue(A, 'textarea:not(.note-area)', '初始描述：准备补实验')
  await sleep(1800)

  const ctxB = await browser.createBrowserContext()
  const B = await ctxB.newPage()
  await B.setViewport({ width: W, height: H })
  await B.goto(BASE, { waitUntil: 'networkidle2' })
  await installCursor(B)
  await B.evaluate(() => document.querySelector('.status-btn')?.click())
  await sleep(250)
  await B.type('.code-input', code, { delay: 35 })
  await sleep(250)
  await B.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '加入')?.click())
  await sleep(3200)
  await B.keyboard.press('Escape')
  await B.waitForSelector('.detail', { timeout: 15000 })
  await sleep(1700)
  console.log('[05-conflict] joined', code, await B.$eval('.title-input', (el) => el.value))

  // B 离线；A 改描述并推到服务端
  await B.evaluate(() => document.querySelector('.switch input')?.click())
  await sleep(1300)
  await pasteValue(A, 'textarea:not(.note-area)', 'A 版本：这部分我看完了，结论成立。')
  await sleep(6000)

  // B 离线改同一字段，再恢复网络触发冲突
  await pasteValue(B, 'textarea:not(.note-area)', 'B 版本：我觉得结论有问题，得先补实验。')
  await sleep(1400)
  await B.evaluate(() => document.querySelector('.switch input')?.click())
  await B.waitForSelector('.conflict-panel', { timeout: 25000 })
  await sleep(1400)
  await B.evaluate(() => window.scrollTo(0, 0))
  await sleep(450)
  return { B, code }
}

async function scene05(browser) {
  const { B, code } = await setupConflict(browser)
  const panelInfo = await B.evaluate(() => ({
    title: document.querySelector('.conflict-panel-title')?.textContent?.trim(),
    versions: [...document.querySelectorAll('.conflict-item .version-body')].map((e) => e.textContent.trim()),
  }))
  console.log('[05-conflict] ready', code, JSON.stringify(panelInfo))
  await installCursor(B)
  const rec = await record(B, '05-conflict')
  await rec.at(0.7)
  await hoverEl(B, { selector: '.conflict-panel-title' }, 14, 500)
  await rec.at(3.6)
  await hoverEl(B, { selector: '.conflict-item .version:nth-child(1) .version-body' }, 18, 700)
  await rec.at(6.6)
  await hoverEl(B, { selector: '.conflict-item .version:nth-child(2) .version-body' }, 18, 700)
  await rec.at(10.0)
  await hoverEl(B, { selector: '.conflict-field' }, 16, 700)
  await rec.at(12.0)
  await page_mouseIdle(B, 12.2, 17.5)
  await rec.at(17.7)
  await clickEl(B, { selector: '.conflict-item .version:nth-child(2) button' }, { after: 900 })
  await rec.at(20.2)
  await B.evaluate(() => window.scrollTo(0, 0))
  await B.mouse.move(910, 470, { steps: 18 })
  await rec.at(22.1)
  await hoverEl(B, { selector: '.status-btn' }, 14, 600)
  await rec.finish(23.8)
}

// 光标在画面中轻移，避免长段讲解画面静止
async function page_mouseIdle(page, from, to) {
  const start = Date.now()
  const end = to * 1000
  let i = 0
  while (Date.now() < end) {
    i++
    const t = Math.min(1, (Date.now() - start) / Math.max(1, end - start))
    const x = 850 + Math.sin(i * 0.8) * 95 - t * 120
    const y = 420 + Math.cos(i * 0.55) * 45
    await page.mouse.move(x, y, { steps: 5 })
    await sleep(350)
  }
}

/* ------------------------------------------------------------------ */
const wanted = process.argv.slice(2)
const should = (id) => !wanted.length || wanted.includes(id)
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
})
try {
  const seeded = ['01-device', '02-audio', '03-offline', '04-reading'].filter(should)
  if (seeded.length) {
    const code = process.env.VIDEO_SPACE
    if (!code) throw new Error('需要设置 VIDEO_SPACE 为已有演示空间的 6 位接续码')
    const ctx = await browser.createBrowserContext()
    const page = await ctx.newPage()
    await page.setViewport({ width: W, height: H })
    await page.goto(BASE, { waitUntil: 'networkidle2' })
    await installCursor(page)
    await joinSeeded(page, code)
    if (should('01-device')) await scene01(page)
    if (should('02-audio')) await scene02(page)
    if (should('03-offline')) await scene03(page)
    if (should('04-reading')) await scene04(page)
  }
  if (should('05-conflict')) await scene05(browser)
} finally {
  await browser.close()
}
