// 三端对照验证：对照页数据与真实任务一致、三端呈现确有差异、能力矩阵完整
import puppeteer from 'puppeteer-core'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const BASE = 'http://127.0.0.1:8787'
const PDF = 'C:/Users/15200/AppData/Local/Temp/test-doc.pdf'

const log = (...a) => console.log('[三端验证]', ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})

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

try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1600, height: 1000 })
  await page.goto(BASE, { waitUntil: 'networkidle2' })

  // 建一个内容丰富的任务：标题、描述、PDF 材料、断点备注
  await page.evaluate(() => {
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.includes('新建'))?.click()
  })
  await page.waitForSelector('.title-input', { timeout: 15000 })
  await sleep(600)
  await typeInto(page, '.title-input', '机器学习课程报告')
  await typeInto(page, 'textarea', '读完第三章并整理结论', 0)
  const fi = await page.$('input[type=file][accept*="pdf"]')
  await fi.uploadFile(PDF)
  await sleep(2000)
  await typeInto(page, 'textarea', '读到第 4 页，公式没懂', 1)
  await sleep(1500)

  const real = await page.evaluate(() => ({
    title: document.querySelector('.title-input')?.value ?? '',
    desc: document.querySelectorAll('textarea')[0]?.value ?? '',
    note: document.querySelectorAll('textarea')[1]?.value ?? '',
    matName: document.querySelector('.material-name')?.textContent ?? '',
    matPage: document.querySelector('.material-page')?.textContent ?? '',
  }))
  log('真实界面数据:', JSON.stringify(real))

  // 切到三端对照
  await page.evaluate(() => {
    ;[...document.querySelectorAll('.vs-btn')].find((b) => b.textContent.includes('三端对照'))?.click()
  })
  await sleep(1200)

  const compare = await page.evaluate(() => {
    const grid = document.querySelector('.compare-grid')
    if (!grid) return { present: false }
    const cols = [...grid.querySelectorAll('.device-col')]
    return {
      present: true,
      heading: document.querySelector('.compare-head h2')?.textContent ?? '',
      devices: cols.map((c) => ({
        kind: [...c.classList].find((x) => x !== 'device-col') ?? '',
        name: c.querySelector('.device-name')?.textContent ?? '',
        caption: c.querySelector('.device-caption')?.textContent ?? '',
        shellWidth: c.querySelector('.device-shell')?.getBoundingClientRect().width ?? 0,
        title: c.querySelector('.mini-title')?.textContent ?? '',
        desc: c.querySelector('.mini-desc')?.textContent ?? '',
        note: c.querySelector('.mini-note')?.textContent ?? '',
        materials: [...c.querySelectorAll('.mini-materials li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim()),
        buttons: [...c.querySelectorAll('.mini-primary, .mini-ghost')].map((b) => b.textContent.trim()),
        bullets: [...c.querySelectorAll('.device-bullets li')].map((li) => li.textContent.trim()),
      })),
      matrixRows: document.querySelectorAll('.compare-matrix tbody tr').length,
      matrixHeader: [...document.querySelectorAll('.compare-matrix thead th')].map((t) => t.textContent.trim()),
    }
  })

  log('对照页存在:', compare.present, '| 标题:', compare.heading)
  if (!compare.present) { log('❌ 未找到三端对照视图'); process.exitCode = 1 }
  else {
    compare.devices.forEach((d) => {
      log(`  ${d.name}(${d.kind}) 宽${Math.round(d.shellWidth)}px | 「${d.caption}」`)
      log(`     标题:${d.title} | 描述:${d.desc}`)
      log(`     断点:${d.note}`)
      log(`     材料:${d.materials.length ? d.materials.join(' / ') : '（无）'}`)
      log(`     可执行操作:${d.buttons.join('、')}`)
    })
    log('  能力矩阵表头:', compare.matrixHeader.join(' | '), '| 行数:', compare.matrixRows)

    const [phone, tablet, desktop] = compare.devices
    const sameTitle = compare.devices.every((d) => d.title === real.title)
    const sameNote = compare.devices.every((d) => d.note === real.note)
    // 手机是轻量快捷操作（拍板书/记一句），电脑是重创作（整理成报告/汇总材料）
    const phoneIsLight = phone.buttons.some((b) => b.includes('拍板书') || b.includes('记一句'))
      && !phone.buttons.some((b) => b.includes('报告'))
    const desktopIsHeavy = desktop.buttons.some((b) => b.includes('报告') || b.includes('汇总'))
      && !desktop.buttons.some((b) => b.includes('拍板书'))
    const tabletHasMaterials = tablet.materials.length > 0
    const phoneNoMaterials = phone.materials.length === 0
    const widthsAsc = phone.shellWidth < tablet.shellWidth && tablet.shellWidth < desktop.shellWidth
    const matrixOk = compare.matrixRows >= 5 && compare.matrixHeader.length === 4

    const ok = sameTitle && sameNote && phoneIsLight && desktopIsHeavy && tabletHasMaterials
      && phoneNoMaterials && widthsAsc && matrixOk
    log(ok
      ? '✅ 三端对照成立：数据一致、呈现按设备裁剪、能力矩阵完整'
      : `❌ 未达成：sameTitle=${sameTitle} sameNote=${sameNote} phoneIsLight=${phoneIsLight} desktopIsHeavy=${desktopIsHeavy} tabletMat=${tabletHasMaterials} phoneNoMat=${phoneNoMaterials} widths=${widthsAsc} matrix=${matrixOk}`)
    if (!ok) process.exitCode = 1
  }

  await page.screenshot({ path: 'C:/Users/15200/AppData/Local/Temp/e2e-compare.png', fullPage: true })
  log('截图已保存')
} finally {
  await browser.close()
}
