import 'dart:convert';
import 'dart:io';

import 'package:drift/native.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:jixu_app/src/app.dart';
import 'package:jixu_app/src/data/app_database.dart';
import 'package:jixu_app/src/data/material_store.dart';
import 'package:jixu_app/src/data/task_repository.dart';
import 'package:jixu_app/src/domain/task.dart';
import 'package:jixu_app/src/state/material_providers.dart';
import 'package:jixu_app/src/state/task_providers.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pdfrx/pdfrx.dart';

/// 在真实系统上跑：PDFium 能打开真实讲义、阅读器不报错、批注能写进仓库。
///
/// 运行：flutter test integration_test/reader_test.dart -d windows（或设备 id）
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('真实 PDF 能在阅读器里打开并写批注', (tester) async {
    final temp = await _testDirectory();
    addTearDown(() => _cleanTemporaryDirectory(temp));
    // 有仓库样例就用真讲义；手机上没带样例时生成一份两页 PDF，仍走真实 PDFium。
    final sample = await _samplePdf(temp);

    // 走真实的导入流程：复制文件并用 PDFium 读页数。
    final store = MaterialStore(directory: temp);
    final imported = await store.import(sample, kind: MaterialKind.pdf);
    expect(imported.pageCount, greaterThan(1));

    final database = AppDatabase(NativeDatabase.memory());
    addTearDown(database.close);
    final repository = DriftTaskRepository(database);

    final now = DateTime.now().toUtc();
    final material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '机器学习导论-第三章.pdf',
      page: 1,
      pageCount: imported.pageCount,
      fingerprint: imported.fingerprint,
      filePath: imported.relativePath,
    );
    await repository.save(
      Task.create(
        id: 'reader-it',
        now: now,
        title: '第三章 决策树',
        course: '机器学习',
      ).copyWith(materials: [material]),
    );

    // 桌面用宽屏同屏布局；真机保持自己的屏幕尺寸，走窄屏列表进详情。
    if (Platform.isWindows) {
      tester.view.physicalSize = const Size(1280, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
    }

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          taskRepositoryProvider.overrideWithValue(repository),
          materialStoreProvider.overrideWithValue(store),
        ],
        child: const JixuApp(),
      ),
    );
    await tester.pumpAndSettle();

    // 窄屏先点任务进详情；宽屏材料已经在右侧，不用再点。
    await _openTask(tester, '第三章 决策树', '机器学习导论-第三章.pdf');
    await tester.tap(find.text('机器学习导论-第三章.pdf'));

    // 先等阅读器真正挂上 PDF 视图（或明确报错），再等加载结束。
    await _pumpUntil(
      tester,
      () =>
          find.byType(PdfViewer).evaluate().isNotEmpty ||
          find.text('材料文件找不到了，可能被系统清理了').evaluate().isNotEmpty ||
          find.text('这个 PDF 打不开，文件可能已损坏').evaluate().isNotEmpty,
    );
    expect(find.text('材料文件找不到了，可能被系统清理了'), findsNothing);
    expect(find.byType(PdfViewer), findsOneWidget);
    await _pumpUntil(
      tester,
      () => find.byType(CircularProgressIndicator).evaluate().isEmpty,
    );
    expect(find.text('这个 PDF 打不开，文件可能已损坏'), findsNothing);
    expect(find.text('第 1 页 / 共 ${imported.pageCount} 页'), findsOneWidget);

    // 往上拖，翻页位置要写回任务。
    await tester.drag(find.byType(PdfViewer), const Offset(0, -1500));
    await tester.pump(const Duration(seconds: 2));
    final movedTask = (await repository.watchAll().first).single;
    final moved = movedTask.materials.single.page;
    expect(moved, greaterThan(1));
    expect(
      movedTask.progress.lastDevice,
      Platform.isAndroid ? DeviceKind.phone : DeviceKind.desktop,
    );
    expect(movedTask.progress.anchor?.page, moved);

    // 批注落在当前页上。
    await tester.tap(find.byKey(const Key('reader-add-annotation')));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const Key('annotation-input')),
      '真实 PDF 上的批注',
    );
    await tester.pump();
    await tester.tap(find.byKey(const Key('annotation-save')));
    await _pumpUntil(
      tester,
      () => find.textContaining('1 条批注').evaluate().isNotEmpty,
    );

    final saved = (await repository.watchAll().first).single;
    expect(saved.liveAnnotations.single.note, '真实 PDF 上的批注');
    expect(saved.liveAnnotations.single.page, moved);

    // 先卸掉阅读器，让 PDFium 释放文件句柄。
    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
  });

  testWidgets('真实 PDF 上能手写标注，并写进任务', (tester) async {
    final temp = await _testDirectory();
    addTearDown(() => _cleanTemporaryDirectory(temp));
    final sample = await _samplePdf(temp);
    final store = MaterialStore(directory: temp);
    final imported = await store.import(sample, kind: MaterialKind.pdf);

    final database = AppDatabase(NativeDatabase.memory());
    addTearDown(database.close);
    final repository = DriftTaskRepository(database);
    final now = DateTime.now().toUtc();
    await repository.save(
      Task.create(id: 'ink-it', now: now, title: '手写标注').copyWith(
        materials: [
          StudyMaterial(
            id: 'm1',
            kind: MaterialKind.pdf,
            name: '讲义.pdf',
            page: 1,
            pageCount: imported.pageCount,
            fingerprint: imported.fingerprint,
            filePath: imported.relativePath,
          ),
        ],
      ),
    );

    if (Platform.isWindows) {
      tester.view.physicalSize = const Size(1280, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
    }

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          taskRepositoryProvider.overrideWithValue(repository),
          materialStoreProvider.overrideWithValue(store),
        ],
        child: const JixuApp(),
      ),
    );
    await tester.pumpAndSettle();

    await _openTask(tester, '手写标注', '讲义.pdf');
    await tester.tap(find.text('讲义.pdf'));
    await _pumpUntil(
      tester,
      () => find.byType(PdfViewer).evaluate().isNotEmpty,
    );
    await _pumpUntil(
      tester,
      () => find.byType(CircularProgressIndicator).evaluate().isEmpty,
    );

    await tester.tap(find.byKey(const Key('reader-annotate')));
    await _pumpUntil(
      tester,
      () => find.byKey(const Key('reader-annotate-done')).evaluate().isNotEmpty,
      timeout: const Duration(seconds: 30),
    );
    expect(
      find.byKey(const Key('annotation-surface')),
      findsWidgets,
      reason: '进入标注模式后页面上应该有一层可写的标注层',
    );

    // 直接画在页面上：用压感笔指针，手指留给翻页/缩放。
    // 页面比窗口高，取页面顶部往下 200px 的位置，保证落在可见区域里。
    final surface = find.byKey(const Key('annotation-surface')).first;
    final surfaceRect = tester.getRect(surface);
    final start = Offset(surfaceRect.center.dx, surfaceRect.top + 200);
    final pen = await tester.startGesture(
      start,
      kind: PointerDeviceKind.stylus,
    );
    await pen.moveBy(const Offset(40, 30));
    await pen.moveBy(const Offset(40, 20));
    await pen.up();
    await _pumpUntil(
      tester,
      () => find.textContaining('条批注').evaluate().isNotEmpty,
    );

    final saved = (await repository.watchAll().first).single;
    final annotation = saved.liveAnnotations.single;
    expect(annotation.kind, AnnotationKind.ink);
    expect(annotation.points.length, greaterThan(1));
    expect(annotation.page, 1);

    // 撤销：刚画的那一笔进墓碑，页面上不再计数。
    await tester.tap(find.byKey(const Key('reader-undo')));
    await _pumpUntil(
      tester,
      () => find.textContaining('条批注').evaluate().isEmpty,
    );
    final undone = (await repository.watchAll().first).single;
    expect(undone.liveAnnotations, isEmpty);

    await tester.tap(find.byKey(const Key('reader-annotate-done')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('reader-annotate-done')), findsNothing);

    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
  });

  testWidgets('损坏的 PDF 给出明确提示，不会崩溃', (tester) async {
    final temp = await _testDirectory();
    addTearDown(() => _cleanTemporaryDirectory(temp));
    await Directory('${temp.path}/materials').create(recursive: true);
    File('${temp.path}/materials/broken.pdf')
        .writeAsStringSync('%PDF-1.4 这不是一份完整的 PDF');

    final database = AppDatabase(NativeDatabase.memory());
    addTearDown(database.close);
    final repository = DriftTaskRepository(database);
    final now = DateTime.now().toUtc();
    await repository.save(
      Task.create(id: 'broken-it', now: now, title: '打不开的讲义').copyWith(
        materials: const [
          StudyMaterial(
            id: 'm1',
            kind: MaterialKind.pdf,
            name: 'broken.pdf',
            page: 1,
            filePath: 'materials/broken.pdf',
          ),
        ],
      ),
    );

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          taskRepositoryProvider.overrideWithValue(repository),
          materialStoreProvider
              .overrideWithValue(MaterialStore(directory: temp)),
        ],
        child: const JixuApp(),
      ),
    );
    await tester.pumpAndSettle();

    await _openTask(tester, '打不开的讲义', 'broken.pdf');
    await tester.tap(find.text('broken.pdf'));
    await _pumpUntil(
      tester,
      () =>
          find.text('这个 PDF 打不开，文件可能已损坏').evaluate().isNotEmpty,
    );

    expect(find.text('这个 PDF 打不开，文件可能已损坏'), findsOneWidget);
    expect(find.text('这个任务已被删除'), findsNothing);

    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
  });

  testWidgets('翻页后立刻退出，页码也会落盘', (tester) async {
    final temp = await _testDirectory();
    addTearDown(() => _cleanTemporaryDirectory(temp));
    final sample = await _samplePdf(temp);
    final store = MaterialStore(directory: temp);
    final imported = await store.import(sample, kind: MaterialKind.pdf);

    final database = AppDatabase(NativeDatabase.memory());
    addTearDown(database.close);
    final repository = DriftTaskRepository(database);
    final now = DateTime.now().toUtc();
    await repository.save(
      Task.create(id: 'quick-exit', now: now, title: '第三章').copyWith(
        materials: [
          StudyMaterial(
            id: 'm1',
            kind: MaterialKind.pdf,
            name: '讲义.pdf',
            page: 1,
            pageCount: imported.pageCount,
            fingerprint: imported.fingerprint,
            filePath: imported.relativePath,
          ),
        ],
      ),
    );

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          taskRepositoryProvider.overrideWithValue(repository),
          materialStoreProvider.overrideWithValue(store),
        ],
        child: const JixuApp(),
      ),
    );
    await tester.pumpAndSettle();

    await _openTask(tester, '第三章', '讲义.pdf');
    await tester.tap(find.text('讲义.pdf'));
    await _pumpUntil(
      tester,
      () =>
          find.byType(PdfViewer).evaluate().isNotEmpty ||
          find.text('这个 PDF 打不开，文件可能已损坏').evaluate().isNotEmpty,
    );
    await _pumpUntil(
      tester,
      () => find.byType(CircularProgressIndicator).evaluate().isEmpty,
    );

    await tester.drag(find.byType(PdfViewer), const Offset(0, -1500));
    // 500ms 防抖还没走完就返回，dispose 里必须补写一次。
    await tester.pump(const Duration(milliseconds: 300));
    tester.state<NavigatorState>(find.byType(Navigator).first).pop();
    await tester.pump(const Duration(milliseconds: 100));

    int? page;
    final deadline = DateTime.now().add(const Duration(seconds: 10));
    while (DateTime.now().isBefore(deadline)) {
      await tester.pump(const Duration(milliseconds: 100));
      page =
          (await repository.watchAll().first).single.materials.single.page;
      if (page != null && page > 1) break;
    }
    expect(page, greaterThan(1));
  });
}

/// 样例 PDF：桌面端用仓库里的真讲义；真机上生成一份两页 PDF，
/// 仍然交给 PDFium 解析，只是内容简单。
Future<File> _samplePdf(Directory directory) async {
  final local = File('../samples/机器学习导论-第三章.pdf');
  if (await local.exists()) return local;
  final generated = File('${directory.path}/generated.pdf');
  generated.writeAsBytesSync(_buildPdf(4));
  return generated;
}

/// 生成一份最小但合法的多页 PDF：带 xref，PDFium 不用走修复流程。
List<int> _buildPdf(int pages) {
  final objects = <String>[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids ['
        '${List.generate(pages, (i) => '${3 + i * 2} 0 R').join(' ')}'
        '] /Count $pages >>',
  ];
  for (var i = 0; i < pages; i++) {
    objects.add(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] '
      '/Contents ${4 + i * 2} 0 R /Resources << >> >>',
    );
    objects.add('<< /Length 0 >>\nstream\n\nendstream');
  }

  final buffer = StringBuffer('%PDF-1.4\n');
  final offsets = <int>[];
  for (var i = 0; i < objects.length; i++) {
    offsets.add(buffer.length);
    buffer.write('${i + 1} 0 obj\n${objects[i]}\nendobj\n');
  }
  final xrefOffset = buffer.length;
  buffer.write('xref\n0 ${objects.length + 1}\n');
  buffer.write('0000000000 65535 f \n');
  for (final offset in offsets) {
    buffer.write('${offset.toString().padLeft(10, '0')} 00000 n \n');
  }
  buffer.write(
    'trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n'
    'startxref\n$xrefOffset\n%%EOF\n',
  );
  return utf8.encode(buffer.toString());
}

/// 桌面端集成测试进程可能是低完整性级别，写不了系统临时目录；
/// 真机直接用系统临时目录。
Future<Directory> _testDirectory() async {
  if (!Platform.isWindows) {
    return Directory.systemTemp.createTemp('jixu-reader-it');
  }
  final fallback = Directory('build/integration_reader');
  if (!fallback.existsSync()) fallback.createSync(recursive: true);
  return fallback;
}

void _cleanTemporaryDirectory(Directory directory) {
  try {
    for (final entity in directory.listSync()) {
      entity.deleteSync(recursive: true);
    }
    if (!Platform.isWindows) directory.deleteSync(recursive: true);
  } on FileSystemException {
    // PdfViewer 可能还握着文件句柄，清不掉不影响结果。
  }
}

/// 窄屏列表和详情不同屏：材料不在当前界面时，先点任务进入详情。
Future<void> _openTask(
  WidgetTester tester,
  String title,
  String materialName,
) async {
  if (find.text(materialName).evaluate().isNotEmpty) return;
  await tester.tap(find.text(title).first);
  await tester.pumpAndSettle();
}

/// 真机上没有 fake async，只能按真实时间轮询界面状态。
Future<void> _pumpUntil(
  WidgetTester tester,
  bool Function() done, {
  Duration timeout = const Duration(seconds: 40),
}) async {
  final deadline = DateTime.now().add(timeout);
  while (!done()) {
    if (DateTime.now().isAfter(deadline)) {
      fail('等待界面状态超时');
    }
    await tester.pump(const Duration(milliseconds: 100));
  }
}
