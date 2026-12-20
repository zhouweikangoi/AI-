// 生成演示视频的标题/总结画面（真实产品截图内嵌，不依赖外部素材）。
import puppeteer from 'puppeteer-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CHROME, ROOT } from '../../tests/e2e-config.mjs'

const BUILD = process.env.VIDEO_BUILD || path.join(os.tmpdir(), 'jixu-video-build')
const OUT = path.join(BUILD, 'stills')
fs.mkdirSync(OUT, { recursive: true })

const baseCss = `
  *{box-sizing:border-box}
  html,body{margin:0;width:1920px;height:1080px;overflow:hidden}
  body{font-family:"Microsoft YaHei","Segoe UI",sans-serif;color:#1b2320;background:#f7f6f1}
  .brand{display:flex;align-items:center;gap:16px;font-weight:700}
  .brand .mark{display:grid;place-items:center;width:56px;height:56px;border-radius:14px;background:#0f766e;color:white;font-size:30px;line-height:1}
  .brand .name{font-size:34px;letter-spacing:.08em}
  .chip{display:inline-block;border:1px solid #cfcbc0;border-radius:999px;padding:8px 18px;font-size:22px;color:#48524d;background:#fff}
`

const shot = async (page, name, body, extraCss = '') => {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}${extraCss}</style></head><body>${body}</body></html>`
  await page.setContent(html, { waitUntil: 'load' })
  await page.evaluate(() => document.fonts.ready)
  await new Promise((r) => setTimeout(r, 180))
  await page.screenshot({ path: path.join(OUT, `${name}.png`) })
  console.log('still', name)
}

const dataImg = (file) => {
  const bytes = fs.readFileSync(path.join(ROOT, 'screenshots', file))
  return `data:image/png;base64,${bytes.toString('base64')}`
}

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] })
const page = await browser.newPage()
await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 })

/* ---------------- 00a 片头 ---------------- */
await shot(page, '00a-title', `
<div class="wrap">
  <header><div class="brand"><span class="mark">继</span><span class="name">继续</span></div><div class="kicker">第二十届全国大学生软件创新大赛 · 初赛演示</div></header>
  <main>
    <section class="left">
      <div class="eyebrow">AI 赋能学习生产力</div>
      <h1>继续</h1>
      <div class="sub">学习任务的<span>中场休息室</span></div>
      <p>换设备即恢复现场，断网不丢进度，多端改动不冲突。</p>
      <div class="journey"><span>课堂</span><i>→</i><span>通勤</span><i>→</i><span>图书馆</span><i>→</i><span>宿舍</span></div>
    </section>
    <section class="right">
      <div class="bookmark"></div>
      <div class="snapshot">
        <div class="snap-label">机器学习课程报告</div>
        <div class="snap-desc">读完第三章，整理模型对比与结论</div>
        <div class="last"><span class="amber"></span><div><small>上次做到</small><b>第 4 页 · 第 5 段</b></div></div>
        <div class="note">读到第 4 页，交叉熵那段公式没懂</div>
        <div class="go">继续</div>
        <div class="snap-foot"><span>2 份材料</span><span>3 处批注</span><span>3 件下一步</span></div>
      </div>
    </section>
  </main>
  <footer><span>本地优先</span><i></i><span>三端真实能力</span><i></i><span>AI 可插拔</span></footer>
</div>`, `
.wrap{padding:56px 100px 50px;height:100%;display:flex;flex-direction:column;background:radial-gradient(circle at 82% 20%,#e6efed 0,transparent 35%),#f7f6f1}
header{display:flex;justify-content:space-between;align-items:center}
.kicker{font-size:22px;color:#6d7672;letter-spacing:.03em}
main{flex:1;display:grid;grid-template-columns:1.05fr .95fr;align-items:center;gap:30px}
.eyebrow{font-size:28px;color:#0f766e;font-weight:700;letter-spacing:.18em;margin-bottom:12px}
h1{font-size:190px;line-height:1.05;margin:0 0 10px;letter-spacing:.06em;font-weight:800;color:#123c36}
.sub{font-size:58px;font-weight:700;margin-bottom:26px}
.sub span{color:#0f766e}
.left p{font-size:30px;color:#48524d;margin:0 0 36px}
.journey{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.journey span{font-size:27px;background:#fff;border:1px solid #e4e1d8;border-radius:999px;padding:10px 24px;box-shadow:0 4px 14px rgba(27,35,32,.04)}
.journey i{font-style:normal;color:#b45309;font-size:26px}
.right{position:relative;display:flex;justify-content:center}
.snapshot{width:650px;background:#fff;border:1px solid #e4e1d8;border-radius:26px;padding:42px 46px 34px;box-shadow:0 30px 70px rgba(27,35,32,.12);position:relative;z-index:2}
.bookmark{position:absolute;right:84px;top:-22px;width:56px;height:150px;background:#0f766e;z-index:3;clip-path:polygon(0 0,100% 0,100% 100%,50% 82%,0 100%)}
.snap-label{font-size:35px;font-weight:700}
.snap-desc{font-size:23px;color:#6d7672;margin-top:8px}
.last{display:flex;align-items:center;gap:18px;margin-top:36px;border-left:4px solid #e6d3a8;padding-left:20px}
.amber{width:10px;height:10px;border-radius:50%;background:#d97706}
.last small{display:block;font-size:20px;color:#6d7672}
.last b{display:block;font-size:34px;color:#7a4309;margin-top:2px}
.note{margin-top:22px;border:1px solid #e4e1d8;border-radius:10px;padding:16px 20px;font-size:24px;color:#48524d;background:#faf9f6}
.go{margin-top:26px;background:#0f766e;color:white;text-align:center;border-radius:10px;padding:17px;font-size:30px;font-weight:600}
.snap-foot{display:flex;justify-content:space-between;color:#6d7672;font-size:20px;margin-top:32px}
footer{display:flex;align-items:center;gap:22px;font-size:21px;color:#6d7672}
footer i{width:4px;height:4px;border-radius:50%;background:#b7b3a9}
`)

/* ---------------- 00b 学习现场 ---------------- */
await shot(page, '00b-field', `
<div class="wrap">
  <header><div class="brand"><span class="mark">继</span><span class="name">继续</span></div><div class="kicker">接续的不是文件</div></header>
  <h1>是完整的<span>学习现场</span>。</h1>
  <p class="lead">同一份任务，跨过设备与中断，仍然知道从哪里接着做。</p>
  <div class="cards">
    <div class="card amber-card"><div class="tag">01</div><h2>做到哪</h2><p>上次做到的位置，精确到 PDF 的页、段，或录音的秒。</p><div class="foot">第 4 页 · 第 5 段</div></div>
    <div class="card"><div class="tag">02</div><h2>卡在哪</h2><p>把一句“没懂”留在现场，下次打开不用重新回忆。</p><div class="foot">交叉熵那段公式没懂</div></div>
    <div class="card"><div class="tag">03</div><h2>留下了什么</h2><p>高亮、段落笔记、手写、录音转写和文献引用一起接续。</p><div class="foot">3 处批注 · 2 句转写 · 1 条引用</div></div>
    <div class="card"><div class="tag">04</div><h2>下一步做什么</h2><p>AI 结合任务与材料给出建议，回答可以点回原文核对。</p><div class="foot">3 件下一步 · 带引用问答</div></div>
  </div>
</div>`, `
.wrap{padding:56px 100px 48px;height:100%;display:flex;flex-direction:column;background:radial-gradient(circle at 10% 90%,#e6efed 0,transparent 32%),#f7f6f1}
header{display:flex;justify-content:space-between;align-items:center}
.kicker{font-size:24px;color:#6d7672}
h1{font-size:90px;line-height:1.2;margin:46px 0 8px;letter-spacing:-.02em}
h1 span{color:#0f766e}
.lead{font-size:31px;color:#48524d;margin:0 0 42px}
.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:26px}
.card{background:#fff;border:1px solid #e4e1d8;border-radius:22px;padding:32px 30px 28px;min-height:400px;display:flex;flex-direction:column;box-shadow:0 12px 30px rgba(27,35,32,.05)}
.amber-card{border-top:5px solid #d9b36c}
.tag{font-size:20px;color:#6d7672;font-weight:700;letter-spacing:.08em}
.card h2{font-size:38px;margin:16px 0 18px}
.card p{font-size:25px;line-height:1.75;color:#48524d;margin:0;flex:1}
.card .foot{font-size:21px;color:#0f766e;background:#e6efed;border-radius:9px;padding:12px 14px;line-height:1.45}
.amber-card .tag{color:#b45309}.amber-card .foot{color:#7a4309;background:#fbf4e6}
.bottom{margin-top:auto;font-size:29px;color:#6d7672;border-top:1px solid #e4e1d8;padding-top:24px}
`)

/* ---------------- 06a 电脑完整现场 ---------------- */
await shot(page, '06a-workspace', `
<div class="wrap">
  <div class="left">
    <div class="small">宿舍 · 电脑完整整理</div>
    <h1>学习现场，<br><span>已经等在这里。</span></h1>
    <p>打开任务就能看到上次做到、材料、批注、参考文献和下一步；不用把几个工具重新拼起来。</p>
    <div class="pills"><span>材料 2 份</span><span>批注 3 处</span><span>转写 2 句</span><span>参考文献 1 条</span></div>
  </div>
  <div class="shot"><img src="${dataImg('09-任务全景.png')}" alt=""></div>
</div>`, `
.wrap{height:100%;display:grid;grid-template-columns:520px 1fr;gap:40px;align-items:center;padding:70px 86px;background:radial-gradient(circle at 8% 15%,#e6efed 0,transparent 30%),#f7f6f1}
.small{font-size:25px;color:#0f766e;font-weight:700;letter-spacing:.12em}
h1{font-size:70px;line-height:1.25;margin:24px 0 28px;letter-spacing:-.02em}
h1 span{color:#0f766e}
.left p{font-size:28px;line-height:1.8;color:#48524d;margin:0 0 32px}
.pills{display:flex;flex-wrap:wrap;gap:12px}.pills span{font-size:21px;background:#fff;border:1px solid #e4e1d8;border-radius:999px;padding:8px 16px;color:#48524d}
.shot{height:940px;display:flex;align-items:center;justify-content:center;overflow:hidden}
.shot img{max-height:100%;max-width:100%;border-radius:18px;box-shadow:0 28px 60px rgba(27,35,32,.18);display:block}
`)

/* ---------------- 06d 接续卡 ---------------- */
await shot(page, '06d-card', `
<div class="wrap">
  <div class="left">
    <div class="small">F4 · 接续卡</div>
    <h1>把整个现场，<br><span>压成一张卡。</span></h1>
    <p>即使暂时没有同步，也能把上次做到、材料、批注和下一步复制给另一台设备。</p>
    <div class="line"><span>复制</span><i>→</i><span>粘贴</span><i>→</i><span>接着做</span></div>
  </div>
  <div class="card-wrap"><img src="${dataImg('08-接续卡.png')}" alt=""></div>
</div>`, `
.wrap{height:100%;display:grid;grid-template-columns:620px 1fr;gap:50px;align-items:center;padding:66px 110px;background:radial-gradient(circle at 90% 20%,#e6efed 0,transparent 34%),#f7f6f1}
.small{font-size:25px;color:#b45309;font-weight:700;letter-spacing:.1em}
h1{font-size:82px;line-height:1.25;margin:22px 0 28px;letter-spacing:-.02em}
h1 span{color:#0f766e}
p{font-size:30px;line-height:1.8;color:#48524d;margin:0 0 36px}
.line{display:flex;gap:18px;align-items:center;font-size:27px;color:#0a4f49;font-weight:600}.line i{font-style:normal;color:#b45309}
.line span{background:#fff;border:1px solid #e4e1d8;border-radius:999px;padding:9px 24px}
.card-wrap{display:flex;justify-content:center}.card-wrap img{height:790px;border-radius:16px;box-shadow:0 24px 60px rgba(27,35,32,.18)}
`)

/* ---------------- 07a 工程底座 ---------------- */
await shot(page, '07a-architecture', `
<div class="wrap">
  <header><div class="brand light"><span class="mark">继</span><span class="name">继续</span></div><div class="kicker">工程底座 · 本地优先</div></header>
  <h1>这份现场，为什么能接得上？</h1>
  <p class="sub">本地优先 + 极简同步 + 可插拔 AI</p>
  <div class="arch">
    <div class="devices">
      <div class="device"><b>手机</b><span>随手记 · 只读</span></div>
      <div class="device"><b>平板</b><span>阅读 · 批注</span></div>
      <div class="device"><b>电脑</b><span>完整整理 · AI</span></div>
    </div>
    <div class="arrow">→</div>
    <div class="box local"><div class="box-tag">浏览器 · 本地优先</div><strong>IndexedDB</strong><span>任务 / 文件 / 段落缓存</span><small>所有编辑先落本机</small><small>断网照常使用</small></div>
    <div class="arrow">⇄</div>
    <div class="box server"><div class="box-tag">同步服务 · Node 内置模块</div><strong>零第三方依赖</strong><span>6 位接续码 · 空间隔离</span><small>版本号乐观锁 · 字段级三方合并</small><small>文件本体按需通道</small></div>
    <div class="arrow optional">可选 →</div>
    <div class="box ai"><div class="box-tag">AI · 可插拔</div><strong>OpenAI 兼容</strong><span>下一步 · 带引用问答</span><small>无 Key 自动回退本地规则/检索</small></div>
  </div>
  <div class="strip"><span>接续卡兜底</span><i></i><span>失败可回退</span><i></i><span>数据留在自己的设备与空间</span><i></i><span>跨品牌设备可用</span></div>
</div>`, `
.wrap{padding:56px 92px 48px;height:100%;display:flex;flex-direction:column;background:radial-gradient(circle at 85% 0,#18443f 0,transparent 40%),#102e2a;color:#f4f3ec}
.brand .mark{background:#e6efed;color:#0a4f49}.light .name{color:#fff}
.kicker{font-size:23px;color:#a8c9c3;letter-spacing:.08em}
h1{font-size:70px;margin:60px 0 6px;font-weight:700}
.sub{font-size:32px;color:#a8c9c3;margin:0 0 56px}
.arch{display:flex;align-items:stretch;gap:17px;height:440px}
.devices{display:flex;flex-direction:column;gap:16px;width:205px}
.device{flex:1;border:1px solid #35615b;border-radius:16px;background:rgba(255,255,255,.04);padding:18px 20px;display:flex;flex-direction:column;justify-content:center}
.device b{font-size:28px}.device span{font-size:19px;color:#a8c9c3;margin-top:5px}
.box{flex:1;border:1px solid #35615b;border-radius:18px;background:rgba(255,255,255,.055);padding:26px 24px;display:flex;flex-direction:column;justify-content:center}
.box strong{font-size:32px;color:#fff;margin:10px 0 12px}
.box span{font-size:23px;color:#d9e8e5;margin-bottom:12px}.box small{font-size:20px;color:#a8c9c3;line-height:1.75}
.box-tag{font-size:19px;color:#f1c98b;letter-spacing:.04em;font-weight:600}
.local{flex:1.05}.server{flex:1.3}.ai{flex:1.05}
.arrow{align-self:center;font-size:38px;color:#e6d3a8;flex:none}.arrow.optional{font-size:20px;width:50px;text-align:center}
.strip{margin-top:auto;border-top:1px solid #35615b;padding-top:26px;display:flex;align-items:center;gap:20px;font-size:23px;color:#c8dad6}.strip i{width:5px;height:5px;border-radius:50%;background:#e6d3a8}
`)

/* ---------------- 07b 验证 ---------------- */
await shot(page, '07b-testing', `
<div class="wrap">
  <header><div class="brand"><span class="mark">继</span><span class="name">继续</span></div><div class="kicker">工程验证 · 可复现</div></header>
  <h1>三个变化，<span>都做成可重复验证。</span></h1>
  <div class="cards">
    <div class="card"><div class="num">01</div><h2>网络变化</h2><p>断网继续编辑，本地排队；恢复后自动补传、合并。</p><code>e2e-offline-test.mjs</code></div>
    <div class="card"><div class="num">02</div><h2>设备能力不同</h2><p>真实界面按端裁剪，三端任务数据互通。</p><code>e2e-compare-test.mjs</code></div>
    <div class="card"><div class="num">03</div><h2>内容发生修改</h2><p>字段级三方合并，同一字段冲突由用户裁决。</p><code>e2e-conflict-test.mjs</code></div>
  </div>
  <div class="terminal">
    <div class="term-top"><i></i><i></i><i></i><span>app · 隔离端到端测试</span></div>
    <div class="cmd"><b>$</b> cd app && npm test</div>
    <div class="ok">✓ 9 套真实 Chrome 端到端脚本通过</div>
    <div class="meta">自动启动隔离端口与临时数据 · 任一失败返回非零退出码 · 默认不调用真实模型</div>
  </div>
</div>`, `
.wrap{padding:56px 96px 48px;height:100%;display:flex;flex-direction:column;background:radial-gradient(circle at 92% 8%,#e6efed 0,transparent 34%),#f7f6f1}
header{display:flex;justify-content:space-between;align-items:center}.kicker{font-size:23px;color:#6d7672}
h1{font-size:68px;margin:42px 0 30px;letter-spacing:-.02em}h1 span{color:#0f766e}
.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:24px}
.card{background:#fff;border:1px solid #e4e1d8;border-radius:18px;padding:25px 28px;min-height:250px;display:flex;flex-direction:column}
.num{font-size:19px;font-weight:700;color:#b45309;letter-spacing:.08em}
.card h2{font-size:32px;margin:8px 0 10px}.card p{font-size:22px;line-height:1.65;color:#48524d;margin:0 0 15px;flex:1}
code{font-family:Consolas,monospace;font-size:19px;color:#0a4f49;background:#e6efed;border-radius:7px;padding:8px 10px;align-self:flex-start}
.terminal{margin-top:26px;background:#102e2a;border-radius:18px;padding:0 0 22px;color:#eaf4f1;overflow:hidden;box-shadow:0 20px 50px rgba(16,46,42,.15)}
.term-top{height:44px;background:#173d38;display:flex;align-items:center;gap:8px;padding:0 20px}.term-top i{width:11px;height:11px;border-radius:50%;background:#527e76}.term-top span{margin-left:10px;color:#a8c9c3;font-size:18px}
.cmd{font-family:Consolas,"Microsoft YaHei",monospace;font-size:33px;padding:18px 28px 8px}.cmd b{color:#e6d3a8}
.ok{font-size:28px;color:#a7e7d3;padding:0 28px 6px;font-weight:600}.meta{font-size:21px;color:#a8c9c3;padding:0 28px}
.more{margin-top:auto;display:flex;align-items:center;gap:10px;font-size:20px;color:#6d7672}.more em{font-style:normal;background:#fff;border:1px solid #e4e1d8;border-radius:999px;padding:5px 15px;font-family:Consolas,monospace;font-size:18px;color:#48524d}
`)

/* ---------------- 08 结尾 ---------------- */
await shot(page, '08-ending', `
<div class="wrap">
  <div class="mark big">继</div>
  <h1>继续</h1>
  <p>不打断学习。</p>
  <p class="last">换一台设备，<span>接着刚才那一步。</span></p>
</div>`, `
.wrap{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;background:radial-gradient(circle at 50% 38%,#e6efed 0,transparent 42%),#f7f6f1;text-align:center}
.mark.big{display:grid;place-items:center;width:110px;height:110px;border-radius:26px;background:#0f766e;color:#fff;font-size:62px;font-weight:700;margin-bottom:22px}
h1{font-size:168px;line-height:1.08;margin:0;letter-spacing:.08em;color:#123c36}
p{font-size:48px;color:#48524d;margin:24px 0 0}.last{font-size:60px;font-weight:600;margin-top:26px}.last span{color:#0f766e}
.foot{position:absolute;bottom:56px;font-size:23px;color:#6d7672;letter-spacing:.05em}
`)

await browser.close()
