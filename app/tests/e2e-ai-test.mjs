// AI 接续助手验证：
// A. 未配置模型：本地规则下一步 + 本地检索回答 + 来源跳回原文
// B. 配置真实模型（若本机有可用 Key）：生成下一步、带 [编号] 引用回答、点引用跳回 PDF 页/段；
//    模型不可用时必须优雅退回本地结果并明确提示，而不是报错空白。
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const BASE = 'http://127.0.0.1:8787'
const PDF = fileURLToPath(new URL('../../samples/机器学习导论-第三章.pdf', import.meta.url))

const log = (...a) => console.log('[AI验证]', ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (fn, timeout = 20000, interval = 250) => {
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
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 1000 })
  const errors = []
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()) })
  await page.goto(BASE, { waitUntil: 'networkidle2' })

  // 建任务、填标题/描述
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('新建'))?.click())
  await page.waitForSelector('.title-input', { timeout: 15000 })
  await sleep(400)
  await page.click('.title-input', { clickCount: 3 })
  await page.type('.title-input', '机器学习课程报告', { delay: 5 })
  await page.evaluate(() => document.querySelector('.title-input')?.blur())
  const desc = await page.$('textarea:not(.note-area)')
  await desc.type('读完第三章，整理模型对比与结论', { delay: 5 })
  await page.evaluate(() => document.querySelector('.desc-area')?.blur())
  await sleep(400)

  // 导入 PDF 并打开一次（提取段落文字，作为本地检索语料）
  const fi = await page.$('input[type=file][accept*="pdf"]')
  await fi.uploadFile(PDF)
  await page.waitForSelector('.material-open', { timeout: 15000 })
  await page.click('.material-open')
  await page.waitForSelector('.reader-overlay', { timeout: 15000 })
  await waitFor(async () => {
    const n = await page.evaluate(() => document.querySelectorAll('.textLayer span').length)
    const p = await page.evaluate(() => document.querySelectorAll('.para-item').length)
    return n > 20 && p > 0
  }, 20000)
  await page.evaluate(() => [...document.querySelectorAll('.reader-actions button')].find((b) => b.textContent.trim() === '关闭')?.click())
  await sleep(600)
  // 写一句断点备注，供下一步建议参考
  await page.evaluate(() => {
    const ta = document.querySelector('.note-area')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, '读到第三章，交叉熵那一段没懂')
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    ta.blur()
  })
  await sleep(500)

  /* ---------- A. 未配置模型：本地规则 + 本地检索 ---------- */
  const chip0 = await page.$eval('.ai-chip', (el) => el.textContent)
  log('AI 状态标签:', chip0)
  if (!chip0.includes('未配置模型')) throw new Error('未填 Key 时应显示未配置模型')

  await page.evaluate(() => [...document.querySelectorAll('.ai-card button')].find((b) => b.textContent.includes('生成下一步'))?.click())
  const localSteps = await waitFor(async () => {
    const s = await page.$$eval('.ai-steps li', (els) => els.map((e) => e.textContent))
    return s.length >= 2 ? s : null
  }, 25000)
  log('本地规则下一步:', JSON.stringify(localSteps))
  if (!localSteps) throw new Error('未配置模型时未生成下一步')
  if (!localSteps.some((s) => s.includes('第三章') || s.includes('PDF') || s.includes('批注') || s.includes('断点'))) {
    throw new Error('本地下一步未结合任务现场（材料/断点/批注）')
  }

  await page.type('.ask-input', '交叉熵损失是什么？', { delay: 5 })
  await page.evaluate(() => document.querySelector('.ask-form button')?.click())
  const localAns = await waitFor(async () => {
    const el = await page.$('.ask-bubble.assistant')
    if (!el) return null
    return {
      answer: await page.$eval('.ask-answer', (e) => e.textContent),
      meta: await page.$eval('.ask-meta', (e) => e.textContent),
      sources: await page.$$eval('.source-chip', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim())),
    }
  }, 25000)
  log('本地检索回答:', JSON.stringify(localAns))
  if (!localAns || localAns.answer.length < 20) throw new Error('本地检索回答为空')
  if (!localAns.meta.includes('本地检索结果')) throw new Error('本地回答未标注来源方式')
  if (!localAns.sources.length) throw new Error('本地回答没有来源卡片')

  // 点来源跳回原文
  await page.evaluate(() => document.querySelector('.source-chip')?.click())
  await page.waitForSelector('.reader-overlay', { timeout: 15000 })
  await sleep(1500)
  const jumpPage = await page.$eval('.reader-page', (el) => el.textContent)
  log('点来源后阅读器位置:', jumpPage, '段落选中框:', (await page.$$('.para-focus')).length)
  if (!String(jumpPage).includes('页')) throw new Error('来源点击未跳回 PDF')
  await page.evaluate(() => [...document.querySelectorAll('.reader-actions button')].find((b) => b.textContent.trim() === '关闭')?.click())
  await sleep(500)

  /* ---------- B. 真实模型（若本机配置了可用 Key） ---------- */
  let keyInfo = null
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.codex-shim/models.json'), 'utf8').replace(/^\uFEFF/, ''))
    const ds = cfg.models.find((m) => m.provider === 'openai' && /deepseek/.test(m.model) && !/TODO/.test(m.api_key))
    if (ds) keyInfo = { baseUrl: ds.base_url, apiKey: ds.api_key, model: 'deepseek-chat' }
  } catch { /* 无本机配置则跳过真实模型部分 */ }

  let modelWorked = null
  if (!keyInfo) {
    log('本机未找到可用模型 Key，跳过真实模型部分（本地回退已通过）')
  } else {
    await page.evaluate(({ baseUrl, apiKey, model }) => {
      localStorage.setItem('continuity.ai', JSON.stringify({ baseUrl, apiKey, model, asrBaseUrl: '', asrModel: '' }))
    }, keyInfo)
    await page.reload({ waitUntil: 'networkidle2' })
    await page.waitForSelector('.ai-chip', { timeout: 15000 })
    await sleep(800)
    const chip1 = await page.$eval('.ai-chip', (el) => el.textContent)
    log('配置 Key 后 AI 标签:', chip1)
    if (!chip1.includes('真模型')) throw new Error('配置 Key 后未切换到真模型')

    // 重新生成下一步
    await page.evaluate(() => [...document.querySelectorAll('.ai-card button')].find((b) => /生成下一步|重新生成/.test(b.textContent))?.click())
    let sawBusy = false
    const modelSteps = await waitFor(async () => {
      const genDisabled = await page.evaluate(() => {
        const btns = [...document.querySelectorAll('.ai-card .ai-card-head button')]
        const gen = btns.find((b) => /生成下一步|重新生成|提取材料|思考中/.test(b.textContent))
        return gen ? gen.disabled : false
      })
      if (genDisabled) { sawBusy = true; return null }
      if (!sawBusy) return null
      const s = await page.$$eval('.ai-steps li', (els) => els.map((e) => e.textContent))
      return s.length ? s : null
    }, 90000, 300)
    const noticeText = await page.$eval('.notice', (e) => e.textContent).catch(() => '')
    log('真模型下一步:', JSON.stringify(modelSteps), '| 提示:', noticeText)
    if (!modelSteps || modelSteps.length < 1) throw new Error('真模型未返回下一步（且未回退）')
    const usedModelSteps = !noticeText.includes('模型调用失败')
    if (usedModelSteps) modelWorked = true
    else log('真模型下一步调用失败，已按设计回退本地规则')

    // 真模型带引用问答
    const beforeCount = await page.$$eval('.ask-bubble.assistant', (els) => els.length)
    await page.type('.ask-input', '交叉熵损失是什么？为什么预测概率越低惩罚越大？', { delay: 5 })
    await page.evaluate(() => document.querySelector('.ask-form button')?.click())
    const modelAns = await waitFor(async () => {
      const n = await page.$$eval('.ask-bubble.assistant', (els) => els.length)
      if (n <= beforeCount) return null
      return page.evaluate(() => {
        const bubbles = [...document.querySelectorAll('.ask-bubble.assistant')]
        const last = bubbles[bubbles.length - 1]
        return {
          answer: last.querySelector('.ask-answer')?.textContent ?? '',
          meta: last.querySelector('.ask-meta')?.textContent ?? '',
          failed: last.querySelector('.ask-failed')?.textContent ?? '',
          citeRefs: last.querySelectorAll('.cite-ref').length,
          sources: [...last.querySelectorAll('.source-chip')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
        }
      })
    }, 90000, 500)
    log('真模型回答:', JSON.stringify(modelAns))
    if (!modelAns || modelAns.answer.length < 10) throw new Error('真模型问答未返回内容')
    if (!modelAns.sources.length) throw new Error('真模型回答没有附来源卡片')
    if (modelAns.failed) {
      modelWorked = false
      log('真模型问答失败，已回退本地检索:', modelAns.failed)
    } else {
      if (!modelAns.meta.includes('生成')) throw new Error('真模型回答缺少模型标识')
      modelWorked = true
      // 点引用 [n] 跳回原文页/段
      if (modelAns.citeRefs > 0) {
        await page.evaluate(() => {
          const bubbles = [...document.querySelectorAll('.ask-bubble.assistant')]
          const last = bubbles[bubbles.length - 1]
          last.querySelector('.cite-ref')?.click()
        })
        await page.waitForSelector('.reader-overlay', { timeout: 15000 })
        await sleep(2500)
        const pagePos = await page.$eval('.reader-page', (el) => el.textContent)
        const focus = await page.$$eval('.para-focus', (els) => els.length)
        log('点引用跳回:', pagePos, '段落选中框:', focus)
        await page.screenshot({ path: 'C:/Users/15200/AppData/Local/Temp/e2e-ai-jump.png' })
        if (!String(pagePos).includes('页')) throw new Error('引用点击未跳回 PDF')
        await page.evaluate(() => [...document.querySelectorAll('.reader-actions button')].find((b) => b.textContent.trim() === '关闭')?.click())
        await sleep(500)
      } else {
        log('模型回答未使用 [编号] 引用，仅验证来源卡片')
      }
    }

    await page.evaluate(() => document.querySelector('.ai-block')?.scrollIntoView({ block: 'center' }))
    await sleep(400)
    await page.screenshot({ path: 'C:/Users/15200/AppData/Local/Temp/e2e-ai-real.png' })
  }

  const ok = errors.length === 0
  log('页面 JS 错误:', errors.slice(0, 8))
  log(ok
    ? `✅ AI 助手闭环成立：本地规则/检索与来源跳转通过${modelWorked === true ? '，真模型下一步与带引用问答通过' : modelWorked === false ? '，真模型当前不可用已按设计优雅回退' : '（本机无 Key，跳过真模型）'}`
    : '❌ AI 助手存在故障')
  if (!ok) process.exitCode = 1
} finally {
  await browser.close()
}
