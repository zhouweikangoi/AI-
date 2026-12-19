# Phase 1 视觉规范 —「继续」（视觉设计架构师 / 可执行版）

> 读法：第 1-4 节是 **改 token + 顶栏骨架**（一次性），第 5 节是逐屏清单（可并行），第 6-8 节是按钮/断点/文案红线。
> 全程 **只改视觉与文案，不改逻辑**；任何 class 名与红线文案见第 7 节，动不得。

---

## 1. 品牌与标识

| 项 | 规范值 |
|---|---|
| 品牌标 | 方形 28×28（390 宽下 24×24），`border-radius: 8px`，`background: var(--brand)`，白字，汉字 **「继」**，`font: 600 15px/1`，`letter-spacing: 0`（禁止 700 / 禁止渐变 / 禁止描边叠字） |
| 字标 | 文字 **「继续」**，`18px / 600 / letter-spacing: .08em`，色 `var(--ink)`；不可用英文副名、不可加「AI」「智能」「助手」 |
| 副标题 | **删掉**顶栏 `<p>换设备继续做，不用重新找</p>`（保留在 `aria-label` / `title` 里）。一句话定位语只出现在 manifest：**「学习，接着上次继续。」** |
| 顶栏底色 | **改白**：`background: var(--surface)` + `border-bottom: 1px solid var(--line)`，高度 48px（390 下 44px）。深绿实底顶栏是本次最大的「模板感」来源，必须去掉 |
| index.html | `<title>继续</title>`；`meta description` = `学习任务换设备继续做：断点、批注、录音、下一步，打开就是上次的位置。`；`theme-color` 保持 `#0f766e` |
| manifest | `name: "继续"`、`short_name: "继续"`、`description` 同上那句；`background_color: "#f7f6f1"`；`theme_color: "#0f766e"`；icon.svg 内文字改「继」 |

---

## 2. 视觉方向定位

**概念：书签桌面（Bookmark Desk）**——一张暖白纸面、一枚墨绿书签、**全页只有一个琥珀色标记「你上次停在哪里」**。

1. **一个暖色只说一件事**：琥珀 `--wait` 只用于「待续 / 待定」（断点、待同步、冲突需你决定）。一屏 amber 面积 ≤ 3%，只做点、细竖线、文字色，**不做色块填充**。
2. **白纸，不是仪表盘**：只允许 3 层表面（paper / surface / surface-sunken）+ 1 条 hairline；阴影只属于浮层，页面内不许有投影卡片。
3. **解释让位给位置**：说明句 **≤ 1 行、12px、muted**，能删就删；删不掉的信息改成一个视觉线索（一个点、一条竖线、一句 placeholder）。顶栏、区块标题里不出现「为什么/怎么用」的句子。

---

## 3. Token（直接替换 `:root`，旧值一律不再新增）

```css
:root{
  --paper:#f7f6f1; --surface:#fff; --surface-sunken:#f1efe8;
  --ink:#1b2320; --ink-2:#48524d; --muted:#6d7672;      /* muted 仅用于 white 面；paper 上用 ink-2 */
  --line:#e4e1d8; --line-strong:#cfcbc0;
  --brand:#0f766e; --brand-hover:#0b5f58; --brand-soft:#e6efed; --brand-ink:#0a4f49;
  --wait:#b45309; --wait-line:#e6d3a8; --wait-bg:#fbf4e6; --wait-dot:#d97706;
  --danger:#dc2626; --danger-hover:#b91c1c; --danger-soft:#fdeceb; --danger-line:#f3c6c2;
  --r-xs:4px; --r-sm:8px; --r-md:12px; --r-lg:16px;
  --sp-1:4px; --sp-2:8px; --sp-3:12px; --sp-4:16px; --sp-5:24px; --sp-6:32px;
  --shadow-1:0 1px 2px rgba(27,35,32,.06);
  --shadow-2:0 8px 24px rgba(27,35,32,.14), 0 1px 2px rgba(27,35,32,.08);
}
```
对比度：`--ink` on paper 14:1；`--ink-2` on paper 7.3:1；`--muted` on white 4.6:1（够 AA）；白字 on `--brand` 5.5:1；`--wait` on `--wait-bg` 4.9:1。

**旧色收敛表（必须全量替换，不允许残留）**

| 旧值 | 新值 |
|---|---|
| `#f5f7f6` | `--paper` |
| `#ccfbf1` `#f0fdfa` `#ecfdf5` `#99f6e4` | `--brand-soft`（`#99f6e4` 边框一律改 `--line` 或删） |
| `#fffbeb` `#fffdf5` `#fef3c7` `#fde68a` | `--wait-bg` / `--wait-line` |
| `#92400e` `#78350f` `#b45309` `#a16207` | `--wait`（统一一种字色，不再 4 级棕） |
| `#eef2ff` `#4338ca` `#c7d2fe` `#ede9fe` `#6d28d9` `#ddd6fe` `#c4b5fd` `#f5f3ff` | **删除**靛蓝/紫族（`.tag`、`.kind-tag`、`.cite-key`、`.material-kind.audio` 全去掉彩色底，改 `--surface-sunken` + `--ink-2`） |
| `#f3f4f6` `#f9fafb` `#fafafa` `#fcfdfd` | `--surface-sunken` |
| `#e5e7eb` / `#d1d5db` | `--line` / `--line-strong` |
| `#fee2e2` `#fecaca` `#991b1b` | `--danger-soft` / `--danger-line` / `--danger-hover` |
| `0 14px 38px rgba(...,.28)` `0 18px 48px rgba(...,.28)` | `--shadow-2` |

**字号阶梯（只允许这 6 档，禁止随意取 10.5/12.5/13.5）**
`11`（单位/角标，`+0.02em`）、`12`（辅助、labels）、`13`（表单值、列表正文、批注）、`14`（正文基准，行高 1.65）、`16/600`（区块标题）、`20/600`（任务标题，`letter-spacing:-.01em`）、`28/600`（录音计时等数字）。字重只用 **400 / 500 / 600**。所有数字 `font-variant-numeric: tabular-nums`。
间距标尺 `4/8/12/16/24/32`；卡片内边距 16；区块上下 24（`.block{padding:20px 0}`，不再 14）；表单控件高 32（`padding:6px 10px`）。

---

## 4. 页面骨架：顶栏 · 状态 · 离线 · 页脚

**顶栏（48px，白底 1px 底线）**
- 左：品牌标 + 「继续」（唯一品牌位，无副标题）。
- 右：**6px 圆点 + 12px `--ink-2` 文字**的状态按钮（`<button aria-haspopup="dialog" aria-expanded>`，**不是胶囊**），点开「接续」浮层。文字取 6 态（不写「未开启」这类无动词的残句）：`未开启接续`(muted 点) / `已同步`(brand) / `同步中…`(brand 点 pulse) / `待同步 3`(wait) / `离线 · 3 项待同步`(wait) / `同步失败`(danger)；冲突时额外一枚同形态按钮 `1 条等你决定`(wait)。点钟点色 `--brand` / `--wait-dot` / `--danger`。
- 接续浮层（白 `--shadow-2`，`--r-md`，宽 320）内容只有 5 行：`接续码 929505`（`ui-monospace`, 16px, `letter-spacing:.14em`；仍用 `.pair-title b` 包裹）→ `复制` → `退出接续`（ghost 红字）→ 最近 3 条离线事件 → 最底 `模拟断网` 开关（`.switch input`）。
- **从顶栏移除**：`实际界面 / 三端对照` 视图切换（挪到页脚右端两个 12px 文字按钮，`.vs-btn` class 与文案保留，见第 9 节）、`● 在线` 独立胶囊（合并进状态点）、整条 `.syncbar`、`演示` 标签。

**离线提示的最小化形态**：不再整条黄色横幅。就是顶栏状态按钮变琥珀 + 文字 `离线 · 3 项待同步`；若必须留可见痕迹，保留 `.offline-banner` 容器，但退化为 **单行 28px 高、1px 下边线、无背景色** 的条：`离线中，改动已存本机（3 项待同步）`（`.offline-title` 放这句、`.offline-desc` 收起为空、`.offline-log` 只留 1 条最近事件）。**容器与 3 个 class 必须仍在 DOM 里**（见第 7 节）。

**页脚**：`任务保存在本机…` 长句 **删除**；`.offline-badge ● 离线可用` 与顶栏状态重复 **删除**。页脚只留一行（高 36px、`border-top:1px solid var(--line)`）：左 `继续 · 本地优先`（11px muted），右 **常驻两个 12px 文字按钮** `实际界面`、`三端对照`（`.vs-btn`，无底无框、`--muted`，hover 变 `--ink` 下划线）——**禁用 `hidden` / `display:none` / 条件渲染**，e2e-compare 要点击它们。

---

## 5. 逐屏视觉改动清单

| 区域 | 现状问题（截图核对） | 改法 | 期望量级 |
|---|---|---|---|
| 主界面 · 任务列表 | 白卡 + 浅绿整块 active + 列表头「＋ 新建」为主按钮 | 侧栏改 `--surface-sunken` 无边框；active = 白底 + 左侧 2px `--brand` 竖条 + 字重 600（去整块浅绿）；「＋ 新建」降次按钮 sm；空状态只一句 12px | 侧栏视觉元素 ≤4 种（标题 / 项 / 时间 / 竖条） |
| 主界面 · 任务详情 | 8 个 block 等权重；5 段 hint-line；每块右上挤按钮；`PDF / ▶ 录音` 彩色标签 | **断点升为标题下第一块**（左 2px `--wait` 竖条 + 唯一主按钮 `继续`）；顺序：断点 → 材料 → 描述 → 批注 → 参考文献（**CSS 折叠**，`max-height`/`overflow` 收起，`.ann-board-item` / `.cite-list li` 节点必须留在 DOM）；删除全部 `.hint-line`，空态改 placeholder / 单行 12px；材料 kind 标签去彩底改 11px `--ink-2` 文字 | 首屏 1 主按钮、≤4 次按钮、说明文字 0 行 |
| PDF 精读工作台 | 顶栏 11 个控件（文本/画笔/3 色点/撤销/收起侧栏/悬浮/上页/下页/页码/关闭）+ 底部快捷键长句 | 顶栏只 2 组：左「文件名(ellipsis) + `1/4 · §5`」；右 `[悬浮] [关闭]`；工具组下移到侧栏顶部一行（`.tool-btn` 保留）；3 个色点合并为一组 20px 点；右侧栏宽 280，tab 去下划线改 2px `--brand` 底边 | 顶栏控件 11 → 5；底部文案 0 行（入 title） |
| 录音面板 | 左列 320px 塞 8 个控件 + 当前句青边卡 + tip 长句；倍速 4 个按钮 | 当前句卡改 `--brand-soft` 无边框；**倍速保留 4 个 `.rate-btn`（`1x/1.25x/1.5x/2x`），只降视觉**：28px 高、无底无框、仅选中态 `--brand-soft`+`--brand`；tip 删；`.seg-time` 去绿边，仅 active 反白 `--brand`；「AI 转写」降次按钮 | 左列控件视觉权重 −1 级，色块 0 |
| AI 面板 | 双卡并排 + 4 个彩色 chip + 长空态说明 | **保留 `.ai-grid` 双卡结构**（`.ai-card` / `.ai-card-head button` / `.ai-steps li` / `.ask-form` / `.ask-answer` / `.source-chip` 均在测试路径上，不合并）；只改视觉：两卡统一 `--surface` + 1px `--line`，删空态长句为 12px 单行；模型状态压到右下 11px 灰字（`.ai-chip` 节点与「未配置模型 / 真模型」文案保留）；`.source-chip` 去绿底改 1px `--line` 无底文字；`.cite-ref` 保留 brand-soft 小底 | 面板主色面积 ≈ 0 |
| 接续卡 | 标题「学习接续卡」+ 说明长句 + 绿底 pre + 头部/底部各一个「关闭」 | 标题「接续卡」；删说明句；`pre` 白底 + 1px `--line` + 13/1.8；**头部按钮保留文字「关闭」（`.modal-head button` 精确 `关闭`，勿改 ×）、底部主按钮 `复制接续卡`、次按钮 `关闭`**；宽 560 | 文案 2 行 → 0 行 |
| 三端对照 | 三个黑壳 mock + 大段说明 + 彩色矩阵单元格 | 定位降级为「评审辅助页」：页首说明压到 1 行 12px；壳色 `#2a312e`、`border-radius:18px`、去内阴影；矩阵去色块改 ✓/·/— + `--ink-2`（`.compare-matrix td.yes/.mid/.no` 保留但只改文字色） | 页面文字量 −50%，彩色块 0 |
| 冲突确认 | 琥珀横幅 + 两行说明 + 青/蓝两个版本卡 | 面板白底 + `border-left:4px solid var(--wait)`；标题 14/600；删 `.conflict-panel-sub`；两版本卡统一白底（不再青/蓝），头部 12px muted「这台设备 / 另一台」；`保留这个` = primary，`用这个` = secondary；`先不处理` 提到面板右上（12px 文字）；`两个都不满意？手动改一下` 改 ghost 无下划线 | 色块 2 → 0，只留 1 条 amber 竖线 |
| 悬浮小窗 | 头部 brand 实底 + 半透明按钮 + 重阴影 | 头部改 `--surface` + 顶部 2px `--brand` 线，标题 `--ink`；按钮改 24×24 ghost 图标；阴影统一 `--shadow-2`；宽 320（移动 340） | 悬浮窗边框层 3 → 1 |

---

## 6. 按钮视觉体系

| 类型 | 样式 | 尺寸 | 使用上限与落位 |
|---|---|---|---|
| 主按钮 `.btn.primary` | `background:var(--brand)`, 白字, **无阴影**, `border-radius:8px`；hover `--brand-hover`；active 不下沉 | h36（sm 28）`padding:0 14px` 13px/500 | **一屏最多 1 个**（当前 = 断点条的「继续」）。当弹层/冲突面板打开时，主按钮让给该处。`新建`、`录音`、`AI 转写`、`生成下一步` **全部降级** |
| 次按钮 `.btn` | 白底 + `1px --line-strong` + `--ink`；hover `--surface-sunken` | 同上 | 区块标题右侧右对齐，**最多 3 个**，间距 8；超出收进 `更多 ▾` |
| 幽灵 `.btn.ghost` | 无边框无底，hover 才出 `--surface-sunken` | sm/32px | 行内工具（引用、编辑、定位）；行尾操作默认 `opacity:.55`，行 hover 才到 1 |
| 图标按钮 `.icon-btn` | 28×28，`--muted`，`border-radius:6px`，hover `--surface-sunken`+`--ink` | 28 固定 | 只放 `×`、折叠箭头等**无文字**场景；`aria-label` 必须有且**名单固定**：`关闭悬浮小窗`（e2e 按此 aria-label 精确点 `.mini-window` 里的按钮）、`移除材料`、`删除批注`。凡测试按文字点的关闭（`.reader-actions` / `.audio-actions` / `.modal-head`）**一律保留文字「关闭」，不得换成 ×** |
| 链接 `.link-btn` / `.conflict-later` | 12px `--brand`，hover 下划线 | — | 次要到「不占位」的操作（先不处理、手动改一下、更多） |
| 危险 `.btn.danger` | 默认 = 幽灵 + 红字；hover 仅描边变 `--danger-line`；**只有确认弹层里**才允许 `--danger` 实底 | — | 删除任务放标题右侧且默认红字描边；不在顶栏/同步区出现 |

位置铁律：**页面级操作 → 标题行右侧（主按钮最右）；区块操作 → 区块标题行右侧；行内操作 → 行尾右对齐；弹层操作 → `modal-foot` 右对齐、主按钮最右**。同一行按钮间距 8，按钮组与文本间距 16。按钮文案 **不加 emoji、不加 `＋` 以外的前缀符号**（现 `＋ 导入 PDF`、`● 录音` 统一成 `导入 PDF` / `录音`，`●` 删除；`＋ 新建` 保留「新建」二字即可）。

---

## 7. 响应式（390 / 820 / 1440）

| | 390（手机） | 820（平板） | 1440（桌面） |
|---|---|---|---|
| 顶栏 | 高 44，品牌 24×24 + 「继续」16px；状态只留圆点（文字 11px） | 高 48 | 高 48 |
| 布局 | 单列；任务列表折叠为顶栏下 52px **横向滚动条**（`.task-item` 变 chip，去 `.task-note`） | `240px 1fr` | `300px 1fr`，`padding:16px 24px`，栅格最大宽 1240 居中 |
| 主按钮 | 断点条内按钮整行 40 高（`flex:1`） | 内联 36 | 内联 36 |
| 按钮组 | 标题行操作换行后靠右，超出 3 个收进 `更多` | ≤3 内联 | ≤3 内联 |
| 分段 | 区块间距 16，卡片内边距 12 | 20 / 14 | 24 / 16 |
| 弹层 | **底部抽屉**：`border-radius:16px 16px 0 0`，宽 100%，高 92vh | `min(92vw,560px)` | 默认 560；阅读器 1240；录音 1000 |
| 侧栏（阅读器/录音） | 折叠到顶部，`max-height:32vh` | 同现状 | 280 / 320 固定 |

---

## 8. 红线：禁止项 · 文案变更点 · e2e 兼容白名单

**禁止（reject 条件）**：新增大面积彩色背景条；新增 pill 徽章（现有 `.tag/.kind-tag/.auto-tag/.ai-chip/.sync-state/.pending-chip/.net-chip` 只允许存在 ≤2 个且必须是无底文字或 6px 点）；阴影超过 `--shadow-2`；任何说明句超过 **22 个汉字**；`opacity` 低于 .55 的文字；emoji 图标；渐变；按钮文案带句子。

**文案变更点（删/改，均无测试断言，安全）**：顶栏副标题 `换设备继续做，不用重新找`；`.syncbar` 全部（`开启接续后…自动同步`、`已有接续码？`、`在其他设备输入此码即可接续`、`演示` 标签）；`.offline-banner` 长段描述 → 一行；`.footer-hint` 与 `.offline-badge`；`.conflict-panel-sub`；TaskDetail 5 处 `.hint-line`、占位句 `一句话说清这项任务…` / `断点备注：上次读到哪…` 均缩到 ≤18 字；`学习接续卡` → `接续卡`；`.placeholder` 文案；`.side-hint`、`.tool-hint`、`.audio-tip`、`.rec-foot-hint`、`.ask-meta`、`.ai-hint`、`.matrix-note` 全部删除或压到 1 行 11px。

**必须先 grep 再动的约束（自动测试依赖，改了就红）**：
1. 按钮文案**精确匹配** `开启接续`（4 个用例）、`加入`、`关闭`（**4 个层面各自保留文字「关闭」**：`.reader-actions button`、`.audio-actions button`、`.modal-head button`，且无选择器限定时全文第一个精确「关闭」仍须是阅读器那颗）、`1.5x`（`.rate-btn`，4 个倍速率按钮都要在）、`.vs-btn` 文案含 `实际界面` / `三端对照`（可挪到页脚，但必须常驻可见、可点，禁 `hidden`/`display:none`）。
2. 按钮文案**包含匹配**：`新建`、`录音`、`生成下一步`、`开始录音`、`停止并保存`、`加一句`、`保存引用信息`、`用这个`/`保留这个`（冲突用例点 `.version` 第 2 个里的 `button`）。
3. `.switch input`：**始终存在于 DOM 且是页面第一个 `.switch`**（模拟断网；可放进默认收起的浮层，用 CSS 显隐，**不要条件渲染**）。同理 `.offline-banner` + `.offline-title` + `.offline-desc` + `.offline-log li`、`.pending-chip` 必须保留节点（可样式退化，不可卸载）。
4. class 名不可改：`.pair-title b`（接续码文本）、`.code-input`、`.title-input`、`.material-open` / `.material-page` / `.material-kind` / `.material-meta`、`.ann-count`、`.anchor-chip`、`.ann-board-item`、`.reader-overlay` / `.reader-page`、`.tool-btn`（`画笔` 精确）、`.side-tab`（含 `本页段落` / `批注`）、`.card-pre` / `.card-modal` / `.modal-foot button`、`.ask-input` / `.ask-answer` / `.ask-meta` / `.ask-form button` / `.ai-chip`（含 `未配置模型` / `真模型`）、`.ai-card button`、`.audio-*` `.seg-*` `.mini-*`（`{悬浮,展开,上一句}` 逻辑所在）、`.conflict-panel` / `.conflict-item` / `.conflict-task` / `.conflict-field` / `.version`、`.compare-grid` / `.device-col` / `.device-shell` / `.device-name` / `.device-caption` / `.mini-title` / `.mini-desc` / `.mini-note` / `.mini-primary` / `.mini-ghost` / `.compare-matrix`（表头 4 列、行 ≥5）。
5. `.material-row` 的文案断言：`转写 N 句`、`未转写`、`.material-page` 里的 `第 N 页` / `第 N 段`、`.anchor-chip` 里的 `第 N 页` / `第 N 段` / `00:0x` 时间格式 —— 这些**格式**不能改写。

**给 frontend 的落地顺序**：① 换 `:root` token（第 3 节）→ ② 顶栏白化 + 品牌改名 + 状态按钮（第 1、4 节）→ ③ 删 topbar/offline/footer 的文案与胶囊（第 8 节变更点）→ ④ 按第 5 节逐屏收敛色块与控件数 → ⑤ 按钮层级重排（第 6 节）→ ⑥ 跑 `tests/e2e-*.mjs` 全量回归。

---

## 9. 与 Phase 2 对齐的修订（覆盖前文冲突处）

Phase 2 复核后以下 6 条以此处为准，前文若仍有旧措辞以本节为准：

| # | 原 Phase 1 措辞 | 修订后（已回写正文） | 测试依据 |
|---|---|---|---|
| 1 | 接续卡「头部只留 ×」 | 头部保留文字按钮 **关闭**；模型设置 / 引用编辑器 `.modal-head` 同理 | `capture-shots:228`、`reader-annotate:188`、`offline:129`、`sync:70` 用 `trim()==='关闭'` |
| 2 | 录音「倍速 4 按钮 → 1 个循环按钮」 | **保留 4 个 `.rate-btn`**，只降视觉到 28px ghost | `audio-test:108` 精确点 `1.5x` 并断言 `playbackRate≈1.5` |
| 3 | 页脚右 `三端对照` 用 `<span hidden>` | **常驻可见**两个 `.vs-btn` 文字按钮（无底无框） | `compare-test:60`、`capture-shots:238/245` 需点击 |
| 4 | AI 面板「单卡」 | **保留 `.ai-grid` 双卡**，只去色块/去长句 | `ai-test:79/139/143` 依赖 `.ai-card button`、`.ai-card-head button`、`.ask-form`、`.source-chip` |
| 5 | 批注 / 参考文献「折叠」 | **CSS 折叠**（节点留 DOM） | `reader-annotate:158/168/210/217` 读 `.ann-board-item` / `.cite-list li` |
| 6 | 顶栏状态 = 文案 `● 离线` 等 | 状态为 `<button>`（`aria-haspopup="dialog"`），6 态文案见第 4 节，未开启态写 **「未开启接续」**；冲突另加 `1 条等你决定` | 无断言，但用户需知道可点开 |
| 7 | 图标按钮 aria-label 泛化 | 固定名单，含 **`关闭悬浮小窗`**（`.mini-window` 内）；`移除材料`、`删除批注`、`跳转到页码`、`播放进度`、`任务名称`、`向材料提问`、`手动编辑合并内容`、`删除这一句` 逐字不改 | `capture-shots:146` |

### 9.1 「关闭」字样的 DOM 顺序规则（对 ux「任何弹层不得写关闭」的精确化）

`document.querySelectorAll('button').find(b => b.textContent.trim() === '关闭')` 会命中**全文第一个**文字恰为「关闭」的按钮，**CSS 隐藏的按钮照样命中**（仍 `textContent` 匹配）。因此：

- **允许且必须保留**文字「关闭」的三处（都定位在阅读器之后或按选择器限定）：`.reader-actions button`、`.audio-actions button`、`.modal-head button`（接续卡 / 引用编辑器 / 模型设置）。
- **禁止**在**阅读器之前渲染的常驻区域**里出现任何 `textContent.trim() === '关闭'` 的按钮（含 CSS 折叠/隐藏状态下）：顶栏、顶栏「接续」浮层、离线条、冲突面板、侧栏、页脚。这些位置一律用 `×`（`aria-label="关闭"` 不参与 `textContent`，安全）或文字 `收起`。
- 冲突态文案定稿：**`1 条等你决定`**（与 ux §… 一致，不加「有」）。6 态全文：`未开启接续` / `已同步` / `同步中…` / `待同步 3` / `离线 · 3 项待同步` / `同步失败`；冲突另挂 `1 条等你决定`。
- `.rate-btn`：视觉高 28px，**触控目标由 padding / 伪元素补到 32px（手机 40px）**，不得把按钮本体撑高破坏「一行 4 个」的节奏。
