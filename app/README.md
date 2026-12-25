# 继续 · 前端

「继续」是 AI 多设备接续学习系统。本目录是响应式 PWA 前端（React 19 + TypeScript + Vite + IndexedDB + pdfjs-dist），与 `../server/` 的零依赖同步服务一起运行。

## 运行

```bash
cd app
npm ci
npm run build       # tsc --noEmit && vite build

cd ../server
node server.mjs     # 或双击 start-server.bat
```

浏览器打开 <http://localhost:8787>。手机 / 平板与电脑连同一局域网后访问 `http://电脑IP:8787`。

前端源码改动后重新 `npm run build`；服务端直接托管 `app/dist`。

## 当前功能

| 功能 | 说明 |
|---|---|
| 任务与进度 | 任务名、描述、材料、进度备注；上次做到精确到 PDF 页/段、录音秒 |
| 自动接续 | 6 位接续码；本地优先 IndexedDB；版本号乐观锁、字段级三方合并、离线队列、删除墓碑 |
| 冲突人工确认 | 两端同改同一文本字段时并排对比，由用户裁决，裁决前服务端保持原样 |
| **三端真实能力（F10）** | 手机：继续、进度备注、导入材料、高亮/段落笔记、录音、AI 问材料；平板：再加手写与引用整理；电脑：再加 `.bib` / `.ris` 导出与删除任务。三端共用同一份任务数据，截止日期均可导出 `.ics` 进日历 |
| PDF 精读 | 段落提取、四色划词高亮、段落笔记、手写、目录、批注看板、可拖动悬浮小窗 |
| 录音与转写 | 浏览器录音/导入音频、转写句点回原话、倍速、悬浮小窗、秒级断点、跨设备取回 |
| 引用管理 | PDF 元数据读标题/作者；GB/T 7714 与 BibTeX 预览、复制、导出 `.bib` / `.ris` |
| 截止进日历 | 截止日期一键导出 `.ics`（全天事件、提前一天提醒），系统日历 / Outlook / 飞书日历可导入 |
| AI 下一步与问材料 | OpenAI 兼容真模型或本地规则/检索回退；回答带可点击 `[编号]` 与来源卡片，跳回页/段/秒 |
| 接续卡 | 把任务现场压成可复制文本，作为无同步时的兜底 |

初赛未纳入：拍照/OCR、多材料汇总生成报告、疑问自动整理。界面不放置这些未实现入口。

## 三端模式怎么验证

- 窗口宽度自动识别：`<640px` 手机、`640–1023px` 平板、`≥1024px` 电脑。
- 也可打开 `/?device=phone#work`、`/?device=tablet#work`、`/?device=desktop#work`；底部显示当前模式与「自动适配」。
- 页脚「三端对照」展示同一任务的三端预览与真实能力表。卡片内只是不可点的预览，点「在手机上/平板上/电脑上打开」进入真实界面，按钮与 PDF 工具会按端真实增减。
- 能力唯一定义在 `src/deviceModes.ts`，真实界面（`App.tsx` / `TaskDetail.tsx` / `PdfReader.tsx` / `AudioPanel.tsx`）与对照表都读取同一份配置。

## 测试

```bash
cd app
npm run build
npm test
```

`npm test` 自动启动随机端口的隔离服务与临时数据文件，运行 `tests/e2e-*-test.mjs` 共 10 套真实 Chrome 端到端脚本；任一失败非零退出，不读写 `server/data/` 或你正在运行的服务。

常用变量：`CHROME_PATH` 指向本机 Chrome；`E2E_FILTER=compare` 只跑指定脚本；`E2E_KEEP_GOING=1` 失败后继续。默认关闭真实模型分支，需显式设置 `E2E_REAL_AI=1` 与 `E2E_AI_BASE_URL` / `E2E_AI_API_KEY` / `E2E_AI_MODEL`。详见根目录 `RUN.md`。

演示截图由 `node tests/capture-shots.mjs` 生成到 `../screenshots/`（需先构建并启动服务）。

## 目录

```text
app/
├── public/
│   ├── manifest.webmanifest
│   ├── sw.js                    # API 不走缓存，避免同步基线过期
│   └── icon*.svg
├── src/
│   ├── types.ts / db.ts         # 任务模型、IndexedDB
│   ├── sync.ts / merge.ts       # 同步、三方合并
│   ├── conflicts.ts / ConflictPanel.tsx
│   ├── deviceModes.ts           # F10 三端能力唯一来源
│   ├── DeviceCompare.tsx        # 三端真实能力预览
│   ├── TaskDetail.tsx / PdfReader.tsx / AudioPanel.tsx
│   ├── ai.ts / AiPanel.tsx / AiSettingsModal.tsx
│   ├── CitationEditor.tsx / citations.ts
│   └── App.tsx / styles.css
└── tests/
    ├── run-e2e.mjs              # 一键隔离测试入口
    ├── e2e-config.mjs           # 路径、端口、Chrome、显式真模型配置
    ├── e2e-*-test.mjs           # 10 套端到端脚本
    └── capture-shots.mjs        # 演示截图
```

## 合规

代码与文档均为匿名，不含学校、学院、指导教师或成员身份信息；开源依赖见根目录计划书。
