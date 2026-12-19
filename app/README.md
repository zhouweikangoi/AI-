# 学习接续助手 · 应用骨架

第 1 周最小可演示闭环：本地优先 PWA + 任务卡（F1）+ 接续卡（F4）。

## 运行

```bash
npm install
npm run dev        # 开发预览
npm run build      # 类型检查 + 生产构建
npm run preview    # 预览构建产物
```

浏览器打开终端提示的地址（默认 http://localhost:5173）。

## 离线与安装

- 通过 http/localhost 访问一次后，Service Worker 会缓存应用外壳，**之后断网也能打开**。
- 支持在浏览器中「安装到桌面/主屏」，以独立窗口运行，无浏览器地址栏。
- 所有任务数据存于浏览器 IndexedDB，**不上传、不依赖服务器**。

> 注意：直接用 `file://` 双击 `index.html` 时，PWA 安装和 Service Worker 不可用（浏览器安全限制），但应用功能本身仍可运行。要验证离线能力请用 `npm run preview` 起本地服务。

## 已实现

| 功能 | 说明 |
|---|---|
| 任务卡 F1 | 新建 / 编辑 / 删除任务，含目标、场景、材料清单、断点备注 |
| 进度快照 F2 | 记录场景、设备、断点备注，自动保存到本机 |
| 接续卡 F4 | 导出为 JSON 文件；换设备导入即恢复任务与进度现场 |
| 设备能力不同 F10 | 响应式三端视图（手机 / 平板 / 电脑自动切换布局） |
| 离线可用 | Service Worker 缓存外壳 + IndexedDB 本地存储 |

## 接续演示（最小闭环）

1. 在 A 设备新建一个任务，填目标、加材料、写断点备注。
2. 点「导出接续卡」，得到 `.json` 文件。
3. 在 B 设备打开本应用，点「导入接续卡」选择该文件。
4. 任务与进度现场完整恢复。

## 目录结构

```
app/
├── public/
│   ├── manifest.webmanifest   # PWA 清单
│   ├── sw.js                  # Service Worker 离线缓存
│   └── icon*.svg              # 图标
└── src/
    ├── types.ts               # 数据模型（Task / ContinuityCard）
    ├── db.ts                  # IndexedDB 存储层
    ├── card.ts                # 接续卡生成 / 校验 / 导入导出
    ├── App.tsx                # 主界面
    ├── main.tsx               # 入口 + SW 注册
    └── styles.css             # 响应式样式
```

## 合规

仓库内代码与文档均为匿名，不含任何学校、学院、指导教师或成员身份信息。
