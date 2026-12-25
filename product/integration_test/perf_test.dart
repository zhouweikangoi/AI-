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
import 'package:jixu_app/src/ui/task_list_view.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pdfrx/pdfrx.dart';

/// 流畅性基准：在真实设备上量几个关键动作的耗时，数字打到控制台，
/// 阈值放得很宽，只拦「数量级退化」（比如每次都重建整页）。
///
/// 运行：flutter test integration_test/perf_test.dart -d windows
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('300 个任务连续滚动 20 屏的构建量保持稳定', (tester) async {
    final database = AppDatabase(NativeDatabase.memory());
    addTearDown(database.close);
    final repository = DriftTaskRepository(database);
    final now = DateTime.now().toUtc();
    for (var index = 0; index < 300; index++) {
      await repository.save(
        Task.create(
          id: 'perf-$index',
          now: now,
          title: '任务 $index',
          course: '课程 ${index % 12}',
        ).copyWith(description: '第 $index 条说明'),
      );
    }

    if (Platform.isWindows) {
      tester.view.physicalSize = const Size(500, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
    }

    final stopwatch = Stopwatch()..start();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          taskRepositoryProvider.overrideWithValue(repository),
          materialStoreProvider
              .overrideWithValue(MaterialStore(directory: _scratchDirectory())),
        ],
        child: const JixuApp(),
      ),
    );
    await tester.pumpAndSettle();
    debugPrint('perf: 300 任务首屏 ${stopwatch.elapsedMilliseconds}ms');

    final list = find.byType(ListView).first;
    stopwatch
      ..reset()
      ..start();
    var maxTiles = 0;
    for (var index = 0; index < 20; index++) {
      await tester.drag(list, const Offset(0, -700));
      await tester.pump();
      final tiles = find.byType(TaskTile).evaluate().length;
      if (tiles > maxTiles) maxTiles = tiles;
    }
    stopwatch.stop();
    debugPrint(
      'perf: 滚动 20 屏 ${stopwatch.elapsedMilliseconds}ms，'
      '单屏最多构建 $maxTiles 张卡片',
    );

    expect(maxTiles, lessThan(80), reason: '列表必须按需构建');
    expect(stopwatch.elapsed, lessThan(const Duration(seconds: 30)));
  });

  testWidgets('真实 PDF 打开与标注底图渲染的耗时', (tester) async {
    final temp = _scratchDirectory();
    final sample = _samplePdf(temp);
    final store = MaterialStore(directory: temp);
    final imported = await store.import(sample, kind: MaterialKind.pdf);

    final database = AppDatabase(NativeDatabase.memory());
    addTearDown(database.close);
    final repository = DriftTaskRepository(database);
    await repository.save(
      Task.create(
        id: 'perf-pdf',
        now: DateTime.now().toUtc(),
        title: '流畅性检查',
      ).copyWith(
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

    if (find.text('讲义.pdf').evaluate().isEmpty) {
      await tester.tap(find.text('流畅性检查').first);
      await tester.pumpAndSettle();
    }

    final openWatch = Stopwatch()..start();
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
    openWatch.stop();
    debugPrint('perf: 打开 PDF 到首屏 ${openWatch.elapsedMilliseconds}ms');
    expect(openWatch.elapsed, lessThan(const Duration(seconds: 15)));

    final annotateWatch = Stopwatch()..start();
    await tester.tap(find.byKey(const Key('reader-annotate')));
    await _pumpUntil(
      tester,
      () => find.byKey(const Key('reader-annotate-done')).evaluate().isNotEmpty,
      timeout: const Duration(seconds: 20),
    );
    final center = tester.getCenter(find.byType(PdfViewer));
    final pen = await tester.startGesture(
      center,
      kind: PointerDeviceKind.stylus,
    );
    await pen.moveBy(const Offset(30, 20));
    await pen.up();
    await _pumpUntil(
      tester,
      () => find.textContaining('条批注').evaluate().isNotEmpty,
    );
    annotateWatch.stop();
    debugPrint('perf: 进标注模式并落一笔 ${annotateWatch.elapsedMilliseconds}ms');
    expect(annotateWatch.elapsed, lessThan(const Duration(seconds: 10)));

    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
  });
}

/// 桌面端集成测试进程可能是低完整性级别，写不了系统临时目录；
/// 真机直接用系统临时目录。
Directory _scratchDirectory() {
  if (!Platform.isWindows) {
    return Directory.systemTemp.createTempSync('jixu-perf');
  }
  final dir = Directory('build/integration_perf');
  if (!dir.existsSync()) dir.createSync(recursive: true);
  return dir;
}

File _samplePdf(Directory directory) {
  final local = File('../samples/机器学习导论-第三章.pdf');
  if (local.existsSync()) return local;
  final generated = File('${directory.path}/generated.pdf');
  generated.writeAsBytesSync(_buildPdf(4));
  return generated;
}

/// 最小但合法的 PDF：带 xref，PDFium 不用走修复流程。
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
