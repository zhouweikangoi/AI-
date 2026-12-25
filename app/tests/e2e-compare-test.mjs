// F10 三端能力验证：不是看一张示意图，而是逐端进入真实界面，确认能力真的被裁剪。
// 覆盖：对照页与真实任务同源、无假按钮/未实现能力；手机可导入+批注+AI（无手写/引用/删除）；
// 平板加手写与引用；电脑全功能；三端共用同一份任务数据（含课程与截止日期）；视口自动切换。
import puppeteer from 'puppeteer-core'
import path from 'node:path'
import { BASE, CHROME, OUT_DIR, SAMPLE_PDF } from './e2e-config.mjs'

const PDF = SAMPLE_PDF
const log = (...a) => console.log('[三端验证]', ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 本地自然日 + offset 天，返回 input[type=date] 需要的 YYYY-MM-DD */
const ymd = (offset) => {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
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

const inspectWork = (page) => page.evaluate(() => {
  const app = document.querySelector('.app')
  const buttons = [...document.querySelectorAll('button')].map((b) => b.textContent.replace(/\s+/g, ' ').trim())
  const labels = [...document.querySelectorAll('.block-label')].map((e) => e.textContent.replace(/\s+/g, ' ').trim())
  return {
    deviceClass: [...(app?.classList ?? [])].find((c) => c.startsWith('device-')) ?? '',
    dataDevice: app?.getAttribute('data-device') ?? '',
    deviceNote: document.querySelector('.device-mode-note')?.textContent.replace(/\s+/g, ' ').trim() ?? '',
    hasAi: !!document.querySelector('.ai-block'),
    hasPdfImport: !!document.querySelector('input[type=file][accept*="pdf"]'),
    hasAudioImport: !!document.querySelector('input[type=file][accept*=".mp3"]'),
    hasDelete: buttons.includes('删除任务'),
    hasRecord: buttons.includes('录音'),
    hasCitationEdit: buttons.includes('引用'),
    hasExportBib: buttons.some((b) => b.includes('导出 .bib')),
    hasExportRis: buttons.some((b) => b.includes('导出 RIS')),
    hasCalendar: buttons.some((b) => b.includes('加入日历')),
    hasReferenceSection: labels.some((l) => l.startsWith('参考文献')),
    hasAnnotationSection: labels.some((l) => l.startsWith('批注')),
    hasMaterialRemove: !!document.querySelector('.material-actions .icon-btn'),
    hasMaterialOpen: !!document.querySelector('.material-open'),
    note: document.querySelector('.note-area')?.value ?? '',
    title: document.querySelector('.title-input')?.value ?? '',
    course: document.querySelector('.course-input')?.value ?? '',
    dueAt: document.querySelector('.due-input')?.value ?? '',
    dueChip: document.querySelector('.due-chip')?.textContent.trim() ?? '',
    groupHeads: [...document.querySelectorAll('.task-group-head')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
    taskDues: [...document.querySelectorAll('.task-due')].map((e) => e.textContent.trim()),
  }
})

const openAndInspectReader = async (page) => {
  await page.evaluate(() => document.querySelector('.material-open')?.click())
  await page.waitForSelector('.reader-overlay', { timeout: 15000 })
  await sleep(1500)
  const info = await page.evaluate(() => {
    const c = document.querySelector('.reader-canvas-wrap canvas')
    let nonWhite = 0
    if (c) {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      for (let i = 0; i < d.length; i += 4) if (d[i] < 240 || d[i + 1] < 240 || d[i + 2] < 240) nonWhite++
    }
    return {
      readOnly: document.querySelector('.reader-mode')?.textContent.trim() ?? '',
      toolButtons: document.querySelectorAll('.reader-tools .tool-btn').length,
      inkButton: [...document.querySelectorAll('.reader-tools .tool-btn')].some((b) => b.textContent.trim() === '画笔'),
      paragraphNoteButtons: document.querySelectorAll('.para-note-btn').length,
      nonWhite,
    }
  })
  await page.evaluate(() => {
    ;[...document.querySelectorAll('.reader-actions button')].find((b) => b.textContent.trim() === '关闭')?.click()
  })
  await sleep(350)
  return info
}

let failed = false
const fail = (msg) => { failed = true; log(`❌ ${msg}`) }
const expect = (cond, msg) => { if (!cond) fail(msg) }

try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1600, height: 1000 })
  await page.goto(BASE, { waitUntil: 'networkidle2' })

  // 建一个内容丰富的任务：标题、描述、PDF 材料、断点备注
  await clickButton(page, '新建')
  await page.waitForSelector('.title-input', { timeout: 15000 })
  await typeInto(page, '.title-input', '机器学习课程报告')
  await typeInto(page, 'textarea:not(.note-area)', '读完第三章并整理结论')
  const fi = await page.$('input[type=file][accept*="pdf"]')
  if (!fi) throw new Error('桌面端未找到导入 PDF 入口')
  await fi.uploadFile(PDF)
  await sleep(2200)
  await typeInto(page, '.note-area', '读到第 4 页，公式没懂')
  await sleep(900)
  // 课程分组与截止日期：填入后侧栏应出现课程分组、任务行显示截止标签
  await typeInto(page, '.course-input', '机器学习')
  const dueDate = ymd(2)
  await setDate(page, '.due-input', dueDate)

  const desktopReal = await inspectWork(page)
  const real = {
    title: desktopReal.title,
    desc: await page.$eval('.desc-area', (e) => e.value),
    note: desktopReal.note,
    course: desktopReal.course,
    dueAt: desktopReal.dueAt,
    matName: await page.$eval('.material-name', (e) => e.textContent ?? ''),
    matPage: await page.$eval('.material-page', (e) => e.textContent ?? ''),
  }
  log('真实电脑界面数据:', JSON.stringify(real))
  expect(desktopReal.dataDevice === 'desktop', '1600px 视口应自动识别为电脑端')
  expect(desktopReal.hasAi && desktopReal.hasPdfImport && desktopReal.hasDelete && desktopReal.hasCitationEdit
    && desktopReal.hasExportBib && desktopReal.hasExportRis, '电脑端应具备 AI、导入、引用导出（.bib/.ris）与删除等完整能力')
  expect(desktopReal.hasCalendar, '电脑端应能导出截止日历 .ics')
  expect(real.course === '机器学习' && real.dueAt === dueDate, '课程与截止日期没有保存到任务上')
  expect(desktopReal.groupHeads.some((h) => h.includes('机器学习')), '侧栏没有按课程分组')
  expect(desktopReal.taskDues.length > 0, '任务行没有显示截止日期标签')

  // ---------- 对照页：与真实任务同源，只展示已实现能力 ----------
  await clickButton(page, '三端对照')
  await page.waitForSelector('.compare-grid')
  await sleep(500)
  const compare = await page.evaluate(() => {
    const cols = [...document.querySelectorAll('.compare-grid .device-col')]
    return {
      heading: document.querySelector('.compare-head h2')?.textContent ?? '',
      columns: cols.map((c) => ({
        kind: [...c.classList].find((x) => x !== 'device-col') ?? '',
        title: c.querySelector('.mini-title')?.textContent ?? '',
        note: c.querySelector('.mini-note')?.textContent ?? '',
        caption: c.querySelector('.device-caption')?.textContent ?? '',
        shellWidth: c.querySelector('.device-shell')?.getBoundingClientRect().width ?? 0,
        screenButtons: c.querySelectorAll('.device-screen button').length,
        openButtons: [...c.querySelectorAll(':scope > button')].map((b) => b.textContent.trim()),
        materials: c.querySelectorAll('.mini-materials li').length,
      })),
      matrix: [...document.querySelectorAll('.compare-matrix tbody tr')].map((tr) =>
        [...tr.querySelectorAll('td')].map((td) => td.textContent.trim())),
      compareText: document.querySelector('.compare')?.textContent ?? '',
    }
  })
  log('对照页标题:', compare.heading, '| 矩阵行:', compare.matrix.length)
  expect(compare.heading.includes('一个任务，三台设备'), '对照页标题不正确')
  expect(compare.columns.map((c) => c.kind).join(',') === 'phone,tablet,desktop', '对照页三列顺序不正确')
  expect(compare.columns.every((c) => c.title === real.title && c.note === real.note), '三端预览没有使用同一份真实任务数据')
  expect(compare.columns.every((c) => c.screenButtons === 0), '预览卡片内不应再出现假按钮')
  expect(compare.columns.map((c) => c.openButtons.join('|')).join('/') === '在手机上打开/在平板上打开/在电脑上打开', '每端应只有一个进入真实界面的按钮')
  expect(compare.columns[0].shellWidth < compare.columns[1].shellWidth && compare.columns[1].shellWidth < compare.columns[2].shellWidth, '三端预览宽度应递增')
  expect(compare.columns[0].materials > 0 && compare.columns[1].materials > 0 && compare.columns[2].materials > 0, '手机也应能看到同一份材料')
  expect(!/拍板书|汇总全部材料|整理成报告|只读/.test(compare.compareText), '对照页仍包含未实现或过时能力文案')
  const matrixByLabel = Object.fromEntries(compare.matrix.map((r) => [r[0], r.slice(1)]))
  expect(matrixByLabel['读 PDF、高亮与段落笔记']?.join(',') === '可,可,可', '能力矩阵的 PDF 批注行不正确')
  expect(matrixByLabel['AI 下一步与问材料']?.join(',') === '可,可,可', '能力矩阵的 AI 行不正确')
  expect(matrixByLabel['课堂录音']?.join(',') === '可,可,可', '能力矩阵的录音行不正确')
  expect(matrixByLabel['截止日期加入日历（.ics）']?.join(',') === '可,可,可', '能力矩阵的日历导出行不正确')
  expect(matrixByLabel['手写批注']?.join(',') === '—,可,可', '能力矩阵的手写行不正确')
  expect(matrixByLabel['引用编辑、复制 GB/T 7714']?.join(',') === '—,可,可', '能力矩阵的引用编辑行不正确')
  expect(matrixByLabel['导出 .bib / .ris']?.join(',') === '—,—,可', '能力矩阵的参考文献导出行不正确')
  expect(matrixByLabel['删除任务']?.join(',') === '—,—,可', '能力矩阵的删除任务行不正确')

  // ---------- 手机：能导入、能批注、能问 AI；不做手写/引用整理/删除 ----------
  await clickButton(page, '在手机上打开')
  await page.waitForSelector('.app.device-phone .detail')
  await sleep(400)
  let state = await inspectWork(page)
  log('手机真实界面:', JSON.stringify(state))
  expect(new URL(page.url()).searchParams.get('device') === 'phone', '进入手机模式后 URL 应带 device=phone')
  expect(state.dataDevice === 'phone' && state.deviceClass === 'device-phone', '未进入手机真实界面')
  expect(state.deviceNote.includes('手机模式'), '缺少手机模式提示')
  expect(state.hasRecord && state.hasMaterialOpen && state.hasPdfImport && state.hasAudioImport && state.hasAi,
    '手机应保留导入、录音、AI 与继续阅读')
  expect(state.hasAnnotationSection && state.hasMaterialRemove, '手机应能查看批注并移除材料')
  expect(!state.hasDelete && !state.hasCitationEdit && !state.hasExportBib && !state.hasExportRis && !state.hasReferenceSection,
    '手机端仍露出桌面专属整理操作')
  expect(state.hasCalendar, '手机端也应能把截止日期导出到系统日历')
  expect(state.course === real.course && state.dueAt === real.dueAt, '手机没有读到同一份任务的课程与截止日期')
  expect(state.groupHeads.some((h) => h.includes('机器学习')), '手机侧栏没有课程分组信息')
  let reader = await openAndInspectReader(page)
  log('手机 PDF 阅读器:', JSON.stringify(reader))
  expect(reader.nonWhite > 1000, '手机端 PDF 未真实渲染')
  expect(reader.readOnly === '' && reader.toolButtons === 1 && !reader.inkButton, '手机 PDF 应可高亮，但不提供手写工具')
  expect(reader.paragraphNoteButtons > 0, '手机应能为段落写笔记')

  // 手机补一句备注，后面由电脑端验证读到同一份更新
  await typeInto(page, '.note-area', '手机补的一句：周五前问老师')
  await sleep(800)
  expect((await inspectWork(page)).note === '手机补的一句：周五前问老师', '手机端不能编辑进度备注')

  // ---------- 平板：手机能力 + 手写 + 引用整理，仍不做导出与删除 ----------
  await clickButton(page, '三端对照')
  await page.waitForSelector('.compare-grid')
  await clickButton(page, '在平板上打开')
  await page.waitForSelector('.app.device-tablet .detail')
  await sleep(400)
  state = await inspectWork(page)
  log('平板真实界面:', JSON.stringify(state))
  expect(state.dataDevice === 'tablet' && state.deviceClass === 'device-tablet', '未进入平板真实界面')
  expect(state.hasAnnotationSection && state.hasMaterialOpen && state.hasAi && state.hasPdfImport && state.hasRecord
    && state.hasCitationEdit && state.hasReferenceSection && state.hasMaterialRemove,
  '平板应可读、批注、导入、录音并整理引用')
  expect(!state.hasDelete && !state.hasExportBib && !state.hasExportRis, '平板端仍露出电脑专属的导出/删除能力')
  expect(state.hasCalendar, '平板端也应能导出截止日历')
  reader = await openAndInspectReader(page)
  log('平板 PDF 阅读器:', JSON.stringify(reader))
  expect(reader.readOnly === '' && reader.toolButtons === 2 && reader.inkButton && reader.paragraphNoteButtons > 0,
    '平板阅读器应具备批注与手写工具')
  expect(state.note === '手机补的一句：周五前问老师', '平板没有读到手机端刚改的同一份任务')

  // ---------- 电脑：恢复全部能力 ----------
  await clickButton(page, '三端对照')
  await page.waitForSelector('.compare-grid')
  await clickButton(page, '在电脑上打开')
  await page.waitForSelector('.app.device-desktop .detail')
  await sleep(400)
  state = await inspectWork(page)
  log('电脑真实界面:', JSON.stringify(state))
  expect(state.dataDevice === 'desktop' && state.deviceClass === 'device-desktop', '未回到电脑真实界面')
  expect(state.hasAi && state.hasPdfImport && state.hasAudioImport && state.hasDelete && state.hasCitationEdit
    && state.hasExportBib && state.hasExportRis && state.hasCalendar && state.hasReferenceSection && state.hasAnnotationSection && state.hasRecord,
  '电脑端没有恢复全部能力')
  expect(state.note === '手机补的一句：周五前问老师', '电脑没有读到手机端刚改的同一份任务')
  expect(state.course === '机器学习' && state.dueAt === dueDate, '电脑没有读到同一份任务的课程与截止日期')
  reader = await openAndInspectReader(page)
  expect(reader.readOnly === '' && reader.toolButtons === 2 && reader.inkButton && reader.paragraphNoteButtons > 0,
    '电脑阅读器应可批注与手写')

  // ---------- 真实视口响应：无参数时按窗口宽度自动切换，而不是只看演示开关 ----------
  const autoPage = await browser.newPage()
  await autoPage.setViewport({ width: 390, height: 844 })
  await autoPage.goto(BASE, { waitUntil: 'networkidle2' })
  await autoPage.waitForSelector('.detail')
  await sleep(500)
  let auto = await inspectWork(autoPage)
  log('390px 自动识别:', JSON.stringify({ mode: auto.deviceClass, ai: auto.hasAi, record: auto.hasRecord, importPdf: auto.hasPdfImport }))
  expect(auto.dataDevice === 'phone' && auto.hasAi && auto.hasRecord && auto.hasPdfImport, '390px 视口未自动进入手机能力视图')
  expect(new URL(autoPage.url()).searchParams.get('device') === null, '自动识别不应依赖 URL 参数')
  await autoPage.setViewport({ width: 1400, height: 1000 })
  await sleep(500)
  auto = await inspectWork(autoPage)
  log('1400px 自动识别:', JSON.stringify({ mode: auto.deviceClass, ai: auto.hasAi, delete: auto.hasDelete, importPdf: auto.hasPdfImport }))
  expect(auto.dataDevice === 'desktop' && auto.hasAi && auto.hasDelete && auto.hasPdfImport, '窗口变宽后未自动恢复电脑能力')
  await autoPage.close()

  await page.screenshot({ path: path.join(OUT_DIR, 'e2e-compare.png'), fullPage: true })
  log(failed ? '❌ 三端能力验证存在未通过项' : '✅ 三端能力验证通过：真实界面按端裁剪，同一任务数据互通，视口自动适配')
} catch (error) {
  failed = true
  log('❌ 三端能力验证异常:', error.stack || error.message)
} finally {
  await browser.close()
}
if (failed) process.exitCode = 1
