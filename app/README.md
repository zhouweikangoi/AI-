# 学习接续助手 · 应用骨架

第 1–2 周里程碑：本地优先 PWA + 任务卡（F1）+ 自动接续（F4）+ PDF 材料定位（F3）。

## 运行

```bash
cd app
npm install
npm run build      # 类型检查 + 生产构建

cd ../server
node server.mjs    # 或双击 start-server.bat
```

浏览器打开 http://localhost:8787 —— 同步服务端同时托管前端页面与 API。

多设备演示：手机/平板与电脑连同一局域网，访问 `http://电脑IP:8787` 即可。

## 已实现

| 功能 | 说明 |
|---|---|
| 任务卡 F1 | 任务名 + 一句描述 + 材料清单 + 断点备注 |
| 进度快照 F2 | 断点备注自动保存；设备与时间由系统记录 |
| 材料定位 F3 | **点 PDF 直接打开并跳到上次读到的页**，翻页自动记录断点 |
| 自动接续 F4 | 配对码 6 位加入，任务在设备间自动同步，无需手动导入导出 |
| 设备能力不同 F10 | 响应式三端布局（手机 / 平板 / 电脑自动切换） |
| 网络变化 F9 | **断网时照常使用并排队记录，恢复网络后自动补同步**；界面显示待同步条数与事件日志 |
| 冲突处理 F11 | 版本号乐观锁 + 三方字段级合并；两端同改时**并排展示两个版本由用户裁决**，裁决前服务端保持原样不覆盖 |
| 离线可用 | Service Worker 缓存应用外壳；IndexedDB 本地存储 |

## 断网续传怎么演示

1. 顶部「演示」区打开 **模拟断网** 开关
2. 顶部出现橙色离线横幅，状态变为「离线中，等待恢复」
3. 照常读 PDF、改标题、写断点备注 —— 横幅下方实时显示「离线中：又改了 N 处，已排队等待同步」
4. 关闭开关 → 自动提示「网络已恢复，正在自动补同步…」，待同步条数归零
5. 另一台设备已自动收到全部改动

也可以直接断真实网络（拔网线 / 关 WiFi），逻辑完全一致，界面会自动切到离线态。

## 三个关键设计决策

### 1. 接续靠后台自动同步，不靠手动导出

手动「导出 JSON → 发给另一台设备 → 导入」在有同步服务后是多余且自相矛盾的，因此已移除。
架构为 **local-first**：每台设备本地完整可用（IndexedDB），联网时后台同步（5 秒轮询）。

### 2. 删除用墓碑表达，不靠「对方没有这条」

删除若表现为「远端缺这条任务」，任何一次滞后的网络响应都会让本地任务被误删。
因此删除会保留记录并打上 `deleted` 标记同步，其他设备收到墓碑后才真正移除。

### 3. 推送基线永远取服务端当前 revision

客户端缓存的 revision 一旦与服务端错位，之后每次推送都会被 409 拒绝，形成永久失联。
因此推送前先拉取最新状态，冲突时以服务端 revision 重试。

此外 **Service Worker 不缓存 `/api/` 响应**——缓存旧 revision 会让客户端永远用过期基线推送。

### 4. 冲突由用户裁决，服务端在裁决前冻结

两端同时改了同一处时：
- 冲突面板并排展示「这台设备上的」与「另一台设备上的」，用户选一个（也可手动改）；
- **服务端在用户做出选择之前保持原样**，不会被任何一方单方面覆盖；
- 用户选择后，该结果强制推送给所有设备，两端与服务端最终完全一致；
- 冲突未解决前持续挂起，不因后续同步被悄悄消化。

## 同步协议

```
POST /api/spaces                 创建接续空间 → { code, token }
POST /api/spaces/join            用配对码加入 → { code, token }
GET  /api/spaces/:code           拉取 → { revision, tasks }
POST /api/spaces/:code           推送 { token, baseRevision, tasks } → revision 不匹配返回 409
PUT  /api/spaces/:code/files/:hash   上传文件本体（base64）
GET  /api/spaces/:code/files/:hash   下载文件本体
```

文件本体走独立通道：任务同步只带元数据与页码，PDF 体积大，其他设备按需拉取。

## 端到端测试

```bash
cd app
node tests/e2e-pdf-test.mjs     # PDF 渲染 / 跳页 / 断点自动记录
node tests/e2e-sync-test.mjs    # 双设备：A 读第4页 → B 自动同步 → B 点开落在第4页
node tests/e2e-offline-test.mjs # 断网续传：断网修改 → 排队 → 恢复自动补同步 → B 端收到
node tests/e2e-conflict-test.mjs # 冲突人工确认：两端同改 → 并排对比 → 用户裁决 → 三方一致
```

用本机 Chrome 无头模式驱动，断言 canvas 真实渲染像素、页码一致性、同步结果。
需要 `npm install --no-save puppeteer-core`。

## 目录结构

```
app/
├── public/
│   ├── manifest.webmanifest   # PWA 清单
│   ├── sw.js                  # Service Worker（API 不缓存，避免基线过期）
│   └── icon*.svg
├── src/
│   ├── types.ts               # 数据模型（Task / Progress / Material / 墓碑）
│   ├── db.ts                  # IndexedDB：任务表 + 文件表
│   ├── sync.ts                # 同步客户端（配对 / 拉取 / 推送 / 文件通道）
│   ├── merge.ts               # 三方字段级合并（本地版/推送版/基线版三份输出）
│   ├── conflicts.ts           # 冲突持久化与裁决
│   ├── ConflictPanel.tsx      # 冲突人工确认界面
│   ├── PdfReader.tsx          # PDF 阅读器（canvas 渲染 + 跳页）
│   ├── App.tsx                # 主界面
│   └── styles.css
└── tests/                     # 端到端测试
```

## 合规

代码与文档均为匿名，不含任何学校、学院、指导教师或成员身份信息。
