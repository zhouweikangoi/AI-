# 继续吧 · Flutter 客户端

「继续吧」的 Windows / Android 桌面与移动客户端：本地优先，把学习任务变成下次能直接接着做的现场。

> 跨设备接续（接续码同步、冲突确认）由仓库根目录的 Web 版 `app/` + `server/` 提供；
> 本客户端是单机版本地实现，数据全部落在本机应用私有目录。

## 能做什么

- **任务**：新建、自动保存（300ms 防抖，无需保存按钮）、课程、截止日期、下一步清单可勾选
- **续学**：首页顶部「继续上次」横幅，自动定位上次停下的任务与位置，一键回到现场
- **材料**：导入 PDF / 图片 / 音频，或新建纯笔记；材料文件按内容哈希存本机
- **阅读器**：PDF 翻页、页码记忆、页内标注（高亮 / 手写，可撤销）、纯笔记自动保存
- **音频**：录音、播放、±10 秒、转写句高亮与点句回听
- **界面**：Material 3 明暗主题；全套自绘图标（`lib/src/ui/icons.dart`）；统一动效预算（`lib/src/ui/motion.dart`，≤300ms，随系统「减少动态效果」归零）

## 目录

| 路径 | 说明 |
|---|---|
| `lib/src/app.dart` | 应用入口与 Material 3 主题（种子色 `#2E6E62`，圆角/按钮/输入框统一语法） |
| `lib/src/ui/` | 页面与组件：首页、任务列表、任务详情、材料阅读器、标注层、图标、动效 |
| `lib/src/domain/task.dart` | 任务领域模型（任务、材料、进度、批注） |
| `lib/src/data/` | drift 数据库、任务仓库、材料存储与选择器、音频播放/录音 |
| `lib/src/state/` | Riverpod 3 状态提供者 |
| `test/` | 单元与 Widget 测试（含 320 宽 + 2 倍字体、深色主题、减少动效回归） |
| `integration_test/` | 数据库、阅读器、性能集成测试 |

## 环境

- Flutter 3.50.3 / Dart 3.14.3
- Windows 10+（桌面端）或 Android 设备 / 模拟器

## 运行

```bash
cd product
flutter pub get
flutter run -d windows      # 或 -d android
```

修改 drift 表结构后重新生成代码：

```bash
dart run build_runner build --delete-conflicting-outputs
```

## 测试

```bash
flutter analyze
flutter test --concurrency=1                 # 单元 + Widget 测试；内存紧张时用串行
flutter test integration_test -d windows     # 集成测试（需已连接 Windows 设备）
```

## 构建发布包

```bash
flutter build windows --release   # 产物：build/windows/x64/runner/Release/
flutter build apk --release       # 产物：build/app/outputs/flutter-apk/app-release.apk
```

- Windows 构建使用仓库内 `NuGet.Config`；网络受限时可把 `NUGET_PACKAGES` / `NUGET_HTTP_CACHE_PATH` / `TEMP` 指到可写目录。
- 若 Android 构建报 `GeneratedPluginRegistrant.java` 重复注册，删除
  `android/app/src/main/java/io/flutter/plugins/GeneratedPluginRegistrant.java` 后重新构建。

## 数据位置

- Windows：`%LOCALAPPDATA%\com.jixu\jixu_app\`（`jixu.sqlite` 与材料文件）
- Android：应用支持目录（由 `path_provider` 解析）

卸载或删除该目录即清空本地数据。

## 已知限制

- 本客户端不含接续码同步；跨设备接续请使用 Web 版（见根目录 `README.md` / `RUN.md`）。
- 实时转写与 AI 能力不在本客户端，音频仅支持本地播放与已有转写文本的高亮回听。
