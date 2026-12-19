// F11 冲突人工确认验证：
// A 与 B 同时改同一字段 → A 收到冲突提示 → 用户选择保留哪版 → 结果正确同步
import puppeteer from 'puppeteer-core'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const BASE = 'http://127.0.0.1:8787'

const log = (...a) => console.log('[冲突验证]', ...a)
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

// 用真实键盘输入（React 受控组件对合成事件不稳定）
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

const readConflicts = (page) => page.evaluate(() => {
  const panel = document.querySelector('.conflict-panel')
  if (!panel) return { present: false, items: [] }
  return {
    present: true,
    title: panel.querySelector('.conflict-panel-title')?.textContent ?? '',
    items: [...panel.querySelectorAll('.conflict-item')].map((li) => ({
      task: li.querySelector('.conflict-task')?.textContent ?? '',
      field: li.querySelector('.conflict-field')?.textContent ?? '',
      versions: [...li.querySelectorAll('.version')].map((v) => ({
        label: v.querySelector('.version-label')?.textContent ?? '',
        body: v.querySelector('.version-body')?.textContent.trim() ?? '',
      })),
    })),
  }
})

try {
  const ctxA = await browser.createBrowserContext()
  const A = await ctxA.newPage()
  await A.setViewport({ width: 1400, height: 900 })
  A.on('console', (m) => { const t = m.text(); if (t.includes('[DBG')) console.log('[A]', t) })
  await A.goto(BASE, { waitUntil: 'networkidle2' })

  // A 开启接续并建任务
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
  await typeInto(A, 'textarea:not(.note-area)', '初始描述', 0)
  await sleep(1500)

  // B 加入
  const ctxB = await browser.createBrowserContext()
  const B = await ctxB.newPage()
  await B.setViewport({ width: 390, height: 844 })
  B.on('console', (m) => { const t = m.text(); if (t.includes('[DBG')) console.log('[B]', t) })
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
  await sleep(5000)

  const bTitle = await B.evaluate(() => document.querySelector('.task-title')?.textContent ?? '(无)')
  log('B 端已加入，任务:', bTitle)

  // ===== 制造冲突：B 断开网络（A 端不受影响），两边各改同一字段 =====
  log('--- B 端断网，两边同时改「描述」---')
  await B.evaluate(() => { document.querySelector('.switch input').click() })
  await sleep(1500)

  // A 改描述并同步到服务端
  await typeInto(A, 'textarea:not(.note-area)', 'A 写的描述：这部分我看完了', 0)
  await sleep(6000) // 等 A 同步完成
  const srv1 = await (await fetch(`${BASE}/api/spaces/${code}`)).json()
  log('A 同步后服务端描述:', srv1.tasks[0]?.description)

  // B 在离线状态下改同一字段（不同内容）
  await typeInto(B, 'textarea:not(.note-area)', 'B 写的描述：我觉得结论有问题', 0)
  await sleep(1500)
  const bLocalDesc = await B.evaluate(() => document.querySelector('.desc-area')?.value ?? '(无)')
  log('B 离线改完后本地描述:', bLocalDesc)

  // B 恢复网络 → 触发冲突检测
  await B.evaluate(() => { document.querySelector('.switch input').click() })
  await sleep(9000)

  // ===== 验证冲突面板 =====
  const c = await readConflicts(B)
  log('B 端冲突面板存在:', c.present, '| 标题:', c.title)
  if (c.items.length) {
    const item = c.items[0]
    log('  冲突任务:', item.task, '| 字段:', item.field)
    item.versions.forEach((v) => log(`  ${v.label}: ${v.body}`))
  }

  // 服务端此刻仍应是 A 的版本（冲突未解决前不得被覆盖）
  const srv2 = await (await fetch(`${BASE}/api/spaces/${code}`)).json()
  log('冲突未解决时服务端描述:', srv2.tasks[0]?.description)

  if (!c.present || c.items.length === 0) {
    log('❌ 未出现冲突面板')
    process.exitCode = 1
  } else {
    // ===== 用户选择：采用对方（A）的版本 =====
    log('--- 用户选择「用这个」（采用另一台设备的版本）---')
    await B.evaluate(() => {
      const item = document.querySelector('.conflict-item')
      const remoteVer = item.querySelectorAll('.version')[1]
      remoteVer.querySelector('button').click()
    })
    await sleep(8000)

    const after = await readConflicts(B)
    const stillHas = after.items.some((i) => i.field === '描述')
    log('处理后该条冲突是否仍在:', stillHas ? '仍在（未解决）' : '已移除')
    const srv3 = await (await fetch(`${BASE}/api/spaces/${code}`)).json()
    log('处理后服务端描述:', srv3.tasks[0]?.description)

    const bDesc = await B.evaluate(() => document.querySelector('.desc-area')?.value ?? '(无)')
    log('B 端当前描述:', bDesc)

    // A 端也应收到最终一致的结果
    await sleep(6000)
    const aDesc = await A.evaluate(() => document.querySelector('.desc-area')?.value ?? '(无)')
    log('A 端当前描述:', aDesc)

    const chosen = srv3.tasks[0]?.description
    const ok = !stillHas
      && chosen === 'A 写的描述：这部分我看完了'
      && bDesc === chosen
      && aDesc === chosen
    log(ok
      ? '✅ 冲突人工确认闭环成立：用户选择后两端与服务端完全一致'
      : '❌ 冲突处理后未达成一致')
    if (!ok) process.exitCode = 1
  }
} finally {
  await browser.close()
}
