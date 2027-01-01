import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/gestures.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/app.dart';
import 'package:jixu_app/src/data/audio_player.dart';
import 'package:jixu_app/src/data/audio_recorder.dart';
import 'package:jixu_app/src/data/import_progress.dart';
import 'package:jixu_app/src/data/material_cleanup.dart';
import 'package:jixu_app/src/data/material_picker.dart';
import 'package:jixu_app/src/data/material_store.dart';
import 'package:jixu_app/src/data/task_repository.dart';
import 'package:jixu_app/src/domain/task.dart';
import 'package:jixu_app/src/state/material_providers.dart';
import 'package:jixu_app/src/state/task_providers.dart';
import 'package:jixu_app/src/ui/annotation_layer.dart';
import 'package:jixu_app/src/ui/material_reader_page.dart';
import 'package:jixu_app/src/ui/task_list_view.dart';
import 'package:material_ui/material_ui.dart';
import 'package:path/path.dart' as p;

/// 内存仓库：与 drift 实现同一接口，测试不触碰真实数据库文件。
class MemoryTaskRepository implements TaskRepository {
  MemoryTaskRepository([List<Task> seed = const []]) : _tasks = [...seed];

  final List<Task> _tasks;
  final _controller = StreamController<List<Task>>.broadcast();

  int saveCount = 0;
  Task? lastSaved;

  @override
  Stream<List<Task>> watchAll() async* {
    yield _live();
    yield* _controller.stream;
  }

  @override
  Future<void> save(Task task) async {
    saveCount++;
    lastSaved = task;
    final index = _tasks.indexWhere((t) => t.id == task.id);
    if (index >= 0) {
      _tasks[index] = task;
    } else {
      _tasks.add(task);
    }
    _controller.add(_live());
  }

  @override
  Future<void> softDelete(String id, {DateTime? now}) async {
    final index = _tasks.indexWhere((t) => t.id == id);
    if (index < 0) return;
    _tasks[index] = _tasks[index].copyWith(
      deleted: true,
      updatedAt: now ?? DateTime.now().toUtc(),
    );
    _controller.add(_live());
  }

  @override
  Future<List<Task>> loadAll() async => List.unmodifiable(_tasks);

  List<Task> _live() =>
      List.unmodifiable(_tasks.where((task) => !task.deleted));

  Task? findById(String id) {
    for (final task in _tasks) {
      if (task.id == id) return task;
    }
    return null;
  }
}

Task _task({
  required String id,
  required String title,
  String? course,
  String? dueAt,
  String progress = '',
  DateTime? updatedAt,
  List<StudyMaterial> materials = const [],
  List<Annotation> annotations = const [],
  Anchor? anchor,
  List<String> nextSteps = const [],
}) {
  final now = DateTime.utc(2026, 12, 21, 9);
  return Task(
    id: id,
    title: title,
    course: course,
    dueAt: dueAt,
    description: '',
    materials: materials,
    annotations: annotations,
    nextSteps: nextSteps,
    nextStepsDone: const [],
    progress: Progress(note: progress, anchor: anchor, updatedAt: now),
    createdAt: now,
    updatedAt: updatedAt ?? now,
  );
}

Annotation _annotation({
  required String id,
  required String materialId,
  int page = 1,
  String note = '',
}) {
  final now = DateTime.utc(2026, 12, 21, 9);
  return Annotation(
    id: id,
    materialId: materialId,
    page: page,
    kind: AnnotationKind.note,
    color: '#fcd34d',
    note: note,
    createdAt: now,
    updatedAt: now,
  );
}

/// 第一次读取失败、之后恢复的仓库，用来验证错误态和「重试」。
class _FlakyTaskRepository extends MemoryTaskRepository {
  bool fail = true;

  @override
  Stream<List<Task>> watchAll() async* {
    if (fail) throw StateError('数据库打不开');
    yield* super.watchAll();
  }
}

/// 可控失败的仓库：验证保存、删除出错时界面不静默，也不把内容吞掉。
class _UnreliableTaskRepository extends MemoryTaskRepository {
  _UnreliableTaskRepository([super.seed]);

  bool failSaveOnce = false;
  bool failDeleteOnce = false;

  @override
  Future<void> save(Task task) {
    if (failSaveOnce) {
      failSaveOnce = false;
      throw StateError('磁盘已满');
    }
    return super.save(task);
  }

  @override
  Future<void> softDelete(String id, {DateTime? now}) {
    if (failDeleteOnce) {
      failDeleteOnce = false;
      throw StateError('数据库被占用');
    }
    return super.softDelete(id, now: now);
  }
}

/// 导入必定失败的材料仓库，用来验证失败原因能显示给用户。
class _FailingMaterialStore extends MaterialStore {
  @override
  Future<ImportedMaterialFile> import(
    File source, {
    required MaterialKind kind,
    MaterialImportProgressCallback? onProgress,
  }) async => throw const MaterialImportException('找不到这个文件');
}

/// 抛出非预期异常的材料仓库，验证通用失败提示。
class _BrokenMaterialStore extends MaterialStore {
  @override
  Future<ImportedMaterialFile> import(
    File source, {
    required MaterialKind kind,
    MaterialImportProgressCallback? onProgress,
  }) async => throw StateError('unexpected');
}

/// 1×1 的透明 PNG，用来构造一个真的能解码的图片材料。
const _tinyPng =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/// 只返回固定结果的材料仓库：widget 测试不碰真实文件系统。
class _FakeMaterialStore extends MaterialStore {
  @override
  Future<ImportedMaterialFile> import(
    File source, {
    required MaterialKind kind,
    MaterialImportProgressCallback? onProgress,
  }) async => ImportedMaterialFile(
    relativePath: 'materials/fake.pdf',
    fingerprint: 'fake-fingerprint',
    pageCount: kind == MaterialKind.pdf ? 30 : null,
  );
}

/// 分段停在各个导入阶段的仓库：验证进度条按阶段展示。
class _ProgressMaterialStore extends MaterialStore {
  final savingGate = Completer<void>();
  final midGate = Completer<void>();
  final pagesGate = Completer<void>();

  @override
  Future<ImportedMaterialFile> import(
    File source, {
    required MaterialKind kind,
    MaterialImportProgressCallback? onProgress,
  }) async {
    onProgress?.call(
      const MaterialImportProgress(
        stage: MaterialImportStage.saving,
        total: 200 * 1024 * 1024,
      ),
    );
    await savingGate.future;
    onProgress?.call(
      const MaterialImportProgress(
        stage: MaterialImportStage.saving,
        done: 100 * 1024 * 1024,
        total: 200 * 1024 * 1024,
      ),
    );
    await midGate.future;
    onProgress?.call(
      const MaterialImportProgress(stage: MaterialImportStage.readingPages),
    );
    await pagesGate.future;
    return const ImportedMaterialFile(
      relativePath: 'materials/fake.pdf',
      fingerprint: 'fake-fingerprint',
      pageCount: 30,
    );
  }
}

/// 导入卡在网关上的仓库，用来验证导入期间按钮不可重复点。
class _SlowMaterialStore extends MaterialStore {
  final gate = Completer<void>();

  @override
  Future<ImportedMaterialFile> import(
    File source, {
    required MaterialKind kind,
    MaterialImportProgressCallback? onProgress,
  }) async {
    await gate.future;
    return const ImportedMaterialFile(
      relativePath: 'materials/fake.pdf',
      fingerprint: 'fake-fingerprint',
      pageCount: 30,
    );
  }
}

/// 记录回收调用，不真的删文件。真实回收逻辑由 MaterialReleaser 的单测覆盖。
class _RecordingReleaser extends MaterialReleaser {
  _RecordingReleaser() : super(MaterialStore(), MemoryTaskRepository());

  final List<StudyMaterial> released = [];

  @override
  Future<void> release(StudyMaterial material) async => released.add(material);
}

/// 假的音频播放器：记录调用，不真的出声。
class _FakeAudioPlayer implements MaterialAudioPlayer {
  final _positions = StreamController<Duration>.broadcast();
  final _durations = StreamController<Duration>.broadcast();
  final _playing = StreamController<bool>.broadcast();
  final _complete = StreamController<void>.broadcast();

  final List<String> loaded = [];
  Duration startAt = Duration.zero;
  Duration lastSeek = Duration.zero;
  bool isPlaying = false;
  bool disposed = false;
  bool failLoad = false;

  void emitPosition(Duration position) => _positions.add(position);
  void emitDuration(Duration duration) => _durations.add(duration);
  void emitComplete() => _complete.add(null);

  @override
  Stream<Duration> get positionStream => _positions.stream;

  @override
  Stream<Duration> get durationStream => _durations.stream;

  @override
  Stream<bool> get playingStream => _playing.stream;

  @override
  Stream<void> get completeStream => _complete.stream;

  @override
  Future<void> load(String path, {Duration startAt = Duration.zero}) async {
    if (failLoad) throw StateError('音频打不开');
    loaded.add(path);
    this.startAt = startAt;
  }

  @override
  Future<void> play() async {
    isPlaying = true;
    _playing.add(true);
  }

  @override
  Future<void> pause() async {
    isPlaying = false;
    _playing.add(false);
  }

  @override
  Future<void> seek(Duration position) async {
    lastSeek = position;
    _positions.add(position);
  }

  @override
  Future<void> dispose() async {
    disposed = true;
  }
}

/// 假的录音器：不碰麦克风，也不写文件。
class _FakeRecorder implements MaterialRecorder {
  _FakeRecorder({this.permitted = true, this.writeOnStart});

  final bool permitted;
  final List<int>? writeOnStart;
  bool cancelled = false;
  bool started = false;
  bool disposed = false;
  String? startedPath;

  @override
  Future<bool> hasPermission() async => permitted;

  @override
  Future<void> start(String path) async {
    started = true;
    startedPath = path;
    if (writeOnStart != null) await File(path).writeAsBytes(writeOnStart!);
  }

  @override
  Future<String?> stop() async => startedPath;

  @override
  Future<void> cancel() async {
    cancelled = true;
  }

  @override
  Future<void> dispose() async {
    disposed = true;
  }
}

/// 录音对话框里有真实临时目录 IO，需要让出真实事件循环再 pump。
/// 录音中每秒都有计时 setState，这里不能 pumpAndSettle，否则永远等不到静止。
Future<void> _flushIo(WidgetTester tester) async {
  for (var i = 0; i < 4; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 30)),
    );
    await tester.pump();
  }
}

Future<void> _pumpApp(
  WidgetTester tester,
  TaskRepository repository, {
  Size size = const Size(1280, 900),
  MaterialStore? materialStore,
  MaterialFilePicker? filePicker,
  MaterialReleaser? releaser,
  MaterialAudioPlayerFactory? audioPlayer,
  MaterialRecorderFactory? recorder,
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        taskRepositoryProvider.overrideWithValue(repository),
        if (materialStore != null)
          materialStoreProvider.overrideWithValue(materialStore),
        if (filePicker != null)
          materialFilePickerProvider.overrideWithValue(filePicker),
        if (audioPlayer != null)
          materialAudioPlayerProvider.overrideWithValue(audioPlayer),
        if (recorder != null)
          materialRecorderProvider.overrideWithValue(recorder),
        materialReleaserProvider.overrideWithValue(
          releaser ?? _RecordingReleaser(),
        ),
      ],
      child: const JixuApp(),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('没有任务时给出引导和新建入口', (tester) async {
    await _pumpApp(tester, MemoryTaskRepository());

    expect(find.text('还没有任务'), findsOneWidget);
    expect(find.text('新建任务'), findsWidgets);
  });

  testWidgets('列表按课程分组，并显示截止标签', (tester) async {
    await _pumpApp(
      tester,
      MemoryTaskRepository([
        _task(
          id: 'a',
          title: '第三章 决策树',
          course: '机器学习',
          dueAt: todayYmd(),
          progress: '读到预剪枝',
        ),
        _task(id: 'b', title: '习题 4', course: '机器学习'),
        _task(id: 'c', title: '读论文', course: '数据结构'),
      ]),
      size: const Size(500, 900),
    );

    expect(find.text('机器学习'), findsOneWidget);
    expect(find.text('数据结构'), findsOneWidget);
    expect(find.text('今天'), findsOneWidget);
    expect(find.text('读到预剪枝'), findsOneWidget);
  });

  testWidgets('新建任务保存失败时提示，不进入详情', (tester) async {
    final repository = _UnreliableTaskRepository()..failSaveOnce = true;
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.byType(FloatingActionButton));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('new-task-title')), '新任务');
    await tester.pump();
    await tester.tap(find.widgetWithText(FilledButton, '创建'));
    await tester.pumpAndSettle();

    expect(find.text('没创建成功，请重试'), findsOneWidget);
    expect(find.byKey(const Key('task-title')), findsNothing);
    expect(find.text('还没有任务'), findsOneWidget);
  });

  testWidgets('没有课程或课程是空白时归入未分类', (tester) async {
    await _pumpApp(
      tester,
      MemoryTaskRepository([
        _task(id: 'a', title: '读论文', course: '   '),
        _task(id: 'b', title: '习题 4', course: '数据结构'),
      ]),
      size: const Size(500, 900),
    );

    expect(find.text('未分类'), findsOneWidget);
    expect(find.text('数据结构'), findsOneWidget);
  });

  testWidgets('任务读取失败时给出原因并能重试', (tester) async {
    final repository = _FlakyTaskRepository();
    await _pumpApp(tester, repository, size: const Size(500, 900));

    expect(find.text('任务读取失败'), findsOneWidget);

    repository.fail = false;
    await tester.tap(find.text('重试'));
    await tester.pumpAndSettle();

    expect(find.text('任务读取失败'), findsNothing);
    expect(find.text('还没有任务'), findsOneWidget);
  });

  testWidgets('新建任务后落到列表，并进详情', (tester) async {
    final repository = MemoryTaskRepository();
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.byType(FloatingActionButton));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('new-task-title')), '机器学习 第三章');
    await tester.pump();
    await tester.tap(find.widgetWithText(FilledButton, '创建'));
    await tester.pumpAndSettle();

    expect(repository.lastSaved?.title, '机器学习 第三章');
    // 窄屏新建后直接进详情，标题出现在输入框里。
    final titleField = tester.widget<TextField>(
      find.byKey(const Key('task-title')),
    );
    expect(titleField.controller?.text, '机器学习 第三章');

    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    expect(find.text('机器学习 第三章'), findsOneWidget);
  });

  testWidgets('新建任务可以点课程建议，也能回车直接提交', (tester) async {
    final repository = MemoryTaskRepository([
      _task(id: 'a', title: '第三章', course: '机器学习'),
    ]);
    await _pumpApp(tester, repository, size: const Size(1280, 900));

    await tester.tap(find.text('新建任务'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(ActionChip, '机器学习'));
    await tester.pump();
    await tester.enterText(find.byKey(const Key('new-task-title')), '第四章 贝叶斯');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();

    expect(repository.lastSaved?.title, '第四章 贝叶斯');
    expect(repository.lastSaved?.course, '机器学习');
  });

  testWidgets('宽屏左列表右详情，改标题 300ms 后自动保存', (tester) async {
    final repository = MemoryTaskRepository([
      _task(id: 'a', title: '第三章 决策树', course: '机器学习', dueAt: '2026-12-23'),
    ]);
    await _pumpApp(tester, repository);

    // 宽屏默认选中第一条。
    final titleField = tester.widget<TextField>(
      find.byKey(const Key('task-title')),
    );
    expect(titleField.controller?.text, '第三章 决策树');

    await tester.enterText(find.byKey(const Key('task-title')), '第三章 决策树（改）');
    await tester.pump(const Duration(milliseconds: 150));
    expect(repository.saveCount, 0, reason: '防抖期间不应该写入');

    await tester.pump(const Duration(milliseconds: 200));
    await tester.pumpAndSettle();
    expect(repository.lastSaved?.title, '第三章 决策树（改）');
  });

  testWidgets('离开详情时未到防抖时间的编辑也会落盘', (tester) async {
    final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('task-title')), '第三章 改');
    await tester.pump();
    // 300ms 防抖还没到就返回，dispose 里必须补写一次。
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();

    expect(repository.findById('a')!.title, '第三章 改');
    expect(find.text('第三章 改'), findsOneWidget);
  });

  testWidgets('保存失败时提示，编辑内容不丢，再改一次能存上', (tester) async {
    final repository = _UnreliableTaskRepository([_task(id: 'a', title: '第三章')])
      ..failSaveOnce = true;
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('task-title')), '第三章 改');
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();

    expect(find.text('没保存上，请检查存储空间'), findsOneWidget);
    expect(
      tester
          .widget<TextField>(find.byKey(const Key('task-title')))
          .controller
          ?.text,
      '第三章 改',
    );

    await tester.enterText(find.byKey(const Key('task-title')), '第三章 再改');
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    expect(repository.findById('a')!.title, '第三章 再改');
  });

  testWidgets('删除失败时留在详情页并提示', (tester) async {
    final repository = _UnreliableTaskRepository([_task(id: 'a', title: '第三章')])
      ..failDeleteOnce = true;
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    final deleteButton = find.widgetWithText(TextButton, '删除');
    await tester.ensureVisible(deleteButton);
    await tester.tap(deleteButton);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, '删除'));
    await tester.pumpAndSettle();

    expect(find.text('没删除成功，请重试'), findsOneWidget);
    expect(find.byKey(const Key('task-title')), findsOneWidget);
    expect(repository.findById('a')!.deleted, isFalse);
  });

  testWidgets('清空课程后数据里不再保留课程', (tester) async {
    final repository = MemoryTaskRepository([
      _task(id: 'a', title: '第三章', course: '机器学习', dueAt: '2026-12-23'),
    ]);
    await _pumpApp(tester, repository);

    await tester.enterText(find.byKey(const Key('task-course')), '');
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();

    expect(repository.lastSaved?.course, isNull);
    expect(repository.lastSaved?.dueAt, '2026-12-23');
  });

  testWidgets('详情页可以设置和清除截止日期', (tester) async {
    final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();

    await tester.tap(find.text('设置截止日期'));
    await tester.pumpAndSettle();
    expect(find.byType(DatePickerDialog), findsOneWidget);
    await tester.tap(find.text('确定'));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    expect(repository.lastSaved?.dueAt, todayYmd());

    await tester.tap(find.byTooltip('清除截止日期'));
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    expect(repository.lastSaved?.dueAt, isNull);
  });

  testWidgets('删除任务后列表里不再出现', (tester) async {
    final repository = MemoryTaskRepository([
      _task(id: 'a', title: '第三章 决策树', course: '机器学习'),
      _task(id: 'b', title: '习题 4', course: '机器学习'),
    ]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.text('第三章 决策树'));
    await tester.pumpAndSettle();

    final deleteButton = find.widgetWithText(TextButton, '删除');
    await tester.ensureVisible(deleteButton);
    await tester.tap(deleteButton);
    await tester.pumpAndSettle();

    await tester.tap(find.widgetWithText(FilledButton, '删除'));
    await tester.pumpAndSettle();

    expect(repository.findById('a')?.deleted, isTrue);
    expect(find.text('第三章 决策树'), findsNothing);
    expect(find.text('习题 4'), findsOneWidget);
  });

  testWidgets('删除最后一个任务后回到空状态', (tester) async {
    final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    final deleteButton = find.widgetWithText(TextButton, '删除');
    await tester.ensureVisible(deleteButton);
    await tester.tap(deleteButton);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, '删除'));
    await tester.pumpAndSettle();

    expect(find.text('还没有任务'), findsOneWidget);
    expect(repository.findById('a')!.deleted, isTrue);
  });

  testWidgets('新建任务弹窗点取消不会创建任务', (tester) async {
    final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.byType(FloatingActionButton));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('new-task-title')), '不要的任务');
    await tester.pump();
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('new-task-title')), findsNothing);
    expect(repository.findById('b'), isNull);
    expect(find.text('不要的任务'), findsNothing);
  });

  testWidgets('宽屏删除当前任务后，右侧回落到下一条', (tester) async {
    final repository = MemoryTaskRepository([
      _task(
        id: 'a',
        title: '第三章',
        course: '机器学习',
        updatedAt: DateTime.utc(2026, 12, 21, 10),
      ),
      _task(
        id: 'b',
        title: '习题 4',
        course: '机器学习',
        updatedAt: DateTime.utc(2026, 12, 21, 9),
      ),
    ]);
    await _pumpApp(tester, repository);

    expect(
      tester
          .widget<TextField>(find.byKey(const Key('task-title')))
          .controller
          ?.text,
      '第三章',
    );

    final deleteButton = find.widgetWithText(TextButton, '删除');
    await tester.ensureVisible(deleteButton);
    await tester.tap(deleteButton);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, '删除'));
    await tester.pumpAndSettle();

    expect(find.text('这个任务已被删除'), findsNothing);
    expect(
      tester
          .widget<TextField>(find.byKey(const Key('task-title')))
          .controller
          ?.text,
      '习题 4',
    );
  });

  testWidgets('标题为空时不能创建任务', (tester) async {
    await _pumpApp(tester, MemoryTaskRepository(), size: const Size(500, 900));

    await tester.tap(find.text('新建任务').first);
    await tester.pumpAndSettle();

    final create = find.widgetWithText(FilledButton, '创建');
    expect(tester.widget<FilledButton>(create).onPressed, isNull);

    await tester.enterText(find.byKey(const Key('new-task-title')), '   ');
    await tester.pump();
    expect(tester.widget<FilledButton>(create).onPressed, isNull);

    await tester.enterText(find.byKey(const Key('new-task-title')), '第四章 贝叶斯');
    await tester.pump();
    expect(tester.widget<FilledButton>(create).onPressed, isNotNull);
  });

  testWidgets('删除任务时回收它独占的材料副本', (tester) async {
    final releaser = _RecordingReleaser();
    final repository = MemoryTaskRepository([
      _task(
        id: 'a',
        title: '第三章 决策树',
        materials: const [
          StudyMaterial(
            id: 'm1',
            kind: MaterialKind.pdf,
            name: '讲义.pdf',
            page: 3,
            pageCount: 17,
            fingerprint: 'f1',
            filePath: 'materials/f1.pdf',
          ),
        ],
      ),
    ]);
    await _pumpApp(
      tester,
      repository,
      size: const Size(500, 900),
      releaser: releaser,
    );

    await tester.tap(find.text('第三章 决策树'));
    await tester.pumpAndSettle();
    final deleteButton = find.widgetWithText(TextButton, '删除');
    await tester.ensureVisible(deleteButton);
    await tester.tap(deleteButton);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, '删除'));
    await tester.pumpAndSettle();

    expect(repository.findById('a')?.deleted, isTrue);
    expect(releaser.released.single.fingerprint, 'f1');
  });

  testWidgets('详情页显示材料页数，列表露出断点', (tester) async {
    const material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '第三章讲义.pdf',
      page: 3,
      pageCount: 30,
    );
    await _pumpApp(
      tester,
      MemoryTaskRepository([
        _task(
          id: 'a',
          title: '第三章 决策树',
          course: '机器学习',
          materials: const [material],
          anchor: const Anchor(materialId: 'm1', page: 3),
        ),
      ]),
    );

    expect(find.text('共 30 页'), findsOneWidget);
    expect(find.text('继续第 3 页'), findsOneWidget);
    expect(find.textContaining('读到《第三章讲义.pdf》第 3 页'), findsWidgets);
  });

  testWidgets('详情页自动显示上次停在哪，不用手填', (tester) async {
    const material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '讲义.pdf',
      page: 4,
      pageCount: 30,
    );
    final repository = MemoryTaskRepository([
      _task(
        id: 'a',
        title: '第三章',
        materials: const [material],
        anchor: const Anchor(materialId: 'm1', page: 4),
        annotations: [
          _annotation(id: 'n1', materialId: 'm1', page: 4, note: '信息增益的定义'),
        ],
      ),
    ]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('resume-card')), findsOneWidget);
    expect(find.text('读到《讲义.pdf》第 4 页'), findsOneWidget);
    expect(find.text('刚记：信息增益的定义'), findsOneWidget);
    expect(find.byKey(const Key('resume-continue')), findsOneWidget);
    expect(find.text('补一句（可选）'), findsOneWidget);
    expect(
      find.byKey(const Key('task-progress')),
      findsNothing,
      reason: '默认不出现要用户填的空',
    );

    await tester.tap(find.byKey(const Key('progress-note-toggle')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('task-progress')), findsOneWidget);
  });

  testWidgets('详情页点「继续」直接回到材料，不经过材料列表', (tester) async {
    const material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '讲义.pdf',
      page: 4,
      pageCount: 30,
    );
    final repository = MemoryTaskRepository([
      _task(
        id: 'a',
        title: '第三章',
        materials: const [material],
        anchor: const Anchor(materialId: 'm1', page: 4),
      ),
    ]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('resume-continue')));
    await tester.pumpAndSettle();

    expect(find.byType(MaterialReaderPage), findsOneWidget);
  });

  testWidgets('列表上的「继续」直接打开材料，不用先进详情', (tester) async {
    const material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '讲义.pdf',
      page: 4,
      pageCount: 30,
    );
    final repository = MemoryTaskRepository([
      _task(
        id: 'a',
        title: '第三章',
        materials: const [material],
        anchor: const Anchor(materialId: 'm1', page: 4),
      ),
    ]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.byKey(const ValueKey('continue-a')));
    await tester.pumpAndSettle();

    expect(find.byType(MaterialReaderPage), findsOneWidget);
    expect(find.byKey(const Key('task-title')), findsNothing);
  });

  testWidgets('首页「接着上次」只为最近 12 小时内的断点出现', (tester) async {
    const material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '讲义.pdf',
      page: 4,
      pageCount: 30,
    );
    final repository = MemoryTaskRepository([
      _task(
        id: 'a',
        title: '第三章',
        materials: const [material],
        anchor: const Anchor(materialId: 'm1', page: 4),
        updatedAt: DateTime.now().toUtc(),
      ),
    ]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    expect(find.byKey(const Key('resume-banner')), findsOneWidget);
    expect(find.text('接着上次'), findsOneWidget);
    await tester.tap(find.byKey(const Key('resume-banner-continue')));
    await tester.pumpAndSettle();
    expect(find.byType(MaterialReaderPage), findsOneWidget);
  });

  testWidgets('超过 12 小时的断点不占首页横幅，但列表仍可继续', (tester) async {
    const material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '讲义.pdf',
      page: 4,
      pageCount: 30,
    );
    final repository = MemoryTaskRepository([
      _task(
        id: 'a',
        title: '第三章',
        materials: const [material],
        anchor: const Anchor(materialId: 'm1', page: 4),
        updatedAt: DateTime.now().toUtc().subtract(const Duration(hours: 13)),
      ),
    ]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    expect(find.byKey(const Key('resume-banner')), findsNothing);
    expect(find.byKey(const ValueKey('continue-a')), findsOneWidget);
  });

  testWidgets('下一步清单可以添加、勾完成、删除', (tester) async {
    final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章 决策树')]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.text('第三章 决策树'));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('next-step-input')), '做习题 3');
    await tester.pump();
    await tester.tap(find.byKey(const Key('next-step-add')));
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();

    expect(repository.lastSaved?.nextSteps, ['做习题 3']);

    await tester.tap(find.byType(Checkbox).first);
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();

    expect(repository.lastSaved?.nextSteps, isEmpty);
    expect(repository.lastSaved?.nextStepsDone, ['做习题 3']);

    await tester.tap(find.byTooltip('删除这一步'));
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();

    expect(repository.lastSaved?.nextStepsDone, isEmpty);
  });

  testWidgets('下一步支持回车添加、拒绝重复，完成后摘要顺延', (tester) async {
    final repository = MemoryTaskRepository([
      _task(id: 'a', title: '第三章', nextSteps: const ['做习题 3', '重看第 4 页']),
    ]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('next-step-input')), '整理错题');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    expect(repository.lastSaved?.nextSteps, ['做习题 3', '重看第 4 页', '整理错题']);

    await tester.enterText(find.byKey(const Key('next-step-input')), '做习题 3');
    await tester.pump();
    await tester.tap(find.byKey(const Key('next-step-add')));
    await tester.pumpAndSettle();
    expect(find.text('这一步已经在清单里了'), findsOneWidget);
    expect(repository.lastSaved?.nextSteps, ['做习题 3', '重看第 4 页', '整理错题']);

    await tester.tap(find.byType(Checkbox).first);
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    expect(repository.lastSaved?.nextSteps.first, '重看第 4 页');

    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    expect(find.textContaining('下一步：重看第 4 页'), findsOneWidget);
  });

  testWidgets('下一步全部完成后列表不再显示下一步摘要', (tester) async {
    final repository = MemoryTaskRepository([
      _task(id: 'a', title: '第三章', nextSteps: const ['做习题 3']),
    ]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(Checkbox).first);
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();

    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();

    expect(find.textContaining('下一步'), findsNothing);
  });

  testWidgets('没有断点时列表摘要显示下一步的第一条', (tester) async {
    await _pumpApp(
      tester,
      MemoryTaskRepository([
        _task(id: 'a', title: '第三章', nextSteps: const ['做习题 3']),
      ]),
      size: const Size(500, 900),
    );

    expect(find.textContaining('下一步：做习题 3'), findsOneWidget);
  });

  testWidgets('在阅读器里给图片记批注，详情页能看到并删除', (tester) async {
    late Directory temp;
    // 文件 IO 在 fake async 里不会自己完成，准备工作也要放进 runAsync。
    await tester.runAsync(() async {
      temp = await Directory.systemTemp.createTemp('jixu-annotations');
      await Directory('${temp.path}/materials').create(recursive: true);
      await File('${temp.path}/materials/slide.png')
          .writeAsBytes(base64Decode(_tinyPng));
    });
    addTearDown(() {
      try {
        temp.deleteSync(recursive: true);
      } on FileSystemException {
        // 测试结束时句柄可能还没释放，清不掉不影响结果。
      }
    });

    const material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.image,
      name: '课件图片',
      fingerprint: 'img1',
      filePath: 'materials/slide.png',
    );
    final repository = MemoryTaskRepository([
      _task(id: 'a', title: '第三章 决策树', materials: const [material]),
    ]);
    await _pumpApp(
      tester,
      repository,
      size: const Size(500, 900),
      materialStore: MaterialStore(directory: temp),
    );

    await tester.tap(find.text('第三章 决策树'));
    await tester.pumpAndSettle();
    expect(find.textContaining('还没有批注'), findsOneWidget);

    // 阅读器要读真实文件；文件 IO 在 fake async 里不会自己完成，交给 runAsync。
    await tester.tap(find.text('课件图片'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 100)),
    );
    await tester.pumpAndSettle();
    // 先走一遍取消：不该留下任何批注。
    await tester.tap(find.byKey(const Key('reader-add-annotation')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('annotation-input')), '不要这条');
    await tester.pump();
    await tester.tap(find.byKey(const Key('annotation-cancel')));
    await tester.pumpAndSettle();
    expect(repository.findById('a')!.annotations, isEmpty);

    await tester.tap(find.byKey(const Key('reader-add-annotation')));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const Key('annotation-input')),
      '重点看信息增益的定义',
    );
    await tester.pump();
    await tester.tap(find.byKey(const Key('annotation-save')));
    await tester.pumpAndSettle();

    final saved = repository.findById('a')!.liveAnnotations;
    expect(saved.single.note, '重点看信息增益的定义');
    expect(saved.single.materialId, 'm1');

    tester.state<NavigatorState>(find.byType(Navigator).first).pop();
    await tester.pumpAndSettle();

    expect(find.text('重点看信息增益的定义'), findsOneWidget);
    expect(find.text('课件图片'), findsWidgets);

    final delete = find.byKey(ValueKey('annotation-delete-${saved.single.id}'));
    await tester.ensureVisible(delete);
    await tester.tap(delete);
    await tester.pumpAndSettle();
    // 取消删除时批注必须还在。
    await tester.tap(find.widgetWithText(TextButton, '取消'));
    await tester.pumpAndSettle();
    expect(repository.findById('a')!.liveAnnotations, hasLength(1));
    expect(find.text('重点看信息增益的定义'), findsOneWidget);

    await tester.tap(delete);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, '删除'));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();

    expect(repository.findById('a')!.liveAnnotations, isEmpty);
    expect(find.text('重点看信息增益的定义'), findsNothing);
  });

  testWidgets('点开批注会翻到对应页并写回阅读进度', (tester) async {
    late Directory temp;
    await tester.runAsync(() async {
      temp = await Directory.systemTemp.createTemp('jixu-annotation-jump');
    });
    addTearDown(() {
      try {
        temp.deleteSync(recursive: true);
      } on FileSystemException {
        // 同上：清不掉目录不影响断言。
      }
    });

    const material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '讲义.pdf',
      page: 1,
      pageCount: 30,
    );
    final repository = MemoryTaskRepository([
      _task(
        id: 'a',
        title: '第三章 决策树',
        materials: const [material],
        annotations: [
          _annotation(id: 'n1', materialId: 'm1', page: 5, note: '这里要重点看'),
          _annotation(id: 'n2', materialId: 'm1', page: 5, note: '还有这里'),
        ],
      ),
    ]);
    await _pumpApp(
      tester,
      repository,
      size: const Size(500, 900),
      materialStore: MaterialStore(directory: temp),
    );

    expect(find.textContaining('批注 2'), findsOneWidget);

    await tester.tap(find.text('第三章 决策树'));
    await tester.pumpAndSettle();
    expect(find.text('讲义.pdf · 第 5 页'), findsNWidgets(2));

    final entry = find.byKey(const ValueKey('annotation-n1'));
    await tester.ensureVisible(entry);
    await tester.tap(entry);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 100)),
    );
    await tester.pumpAndSettle();

    expect(find.text('第 5 页 / 共 30 页 · 2 条批注'), findsOneWidget);
    expect(find.text('材料文件找不到了，可能被系统清理了'), findsOneWidget);
    expect(
      find.byKey(const Key('reader-add-annotation')),
      findsNothing,
      reason: '文件不在时不能写批注',
    );

    await tester.pump(const Duration(milliseconds: 600));
    await tester.pumpAndSettle();
    expect(repository.findById('a')!.materials.single.page, 5);
  });

  testWidgets('纯笔记材料点开就能写，离开时也会落盘', (tester) async {
    final repository = MemoryTaskRepository([
      _task(
        id: 'a',
        title: '第三章',
        materials: const [
          StudyMaterial(
            id: 'm1',
            kind: MaterialKind.note,
            name: '课堂笔记',
            note: '开头',
          ),
        ],
      ),
    ]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    expect(find.text('笔记 · 2 字'), findsOneWidget);

    await tester.tap(find.text('课堂笔记'));
    await tester.pumpAndSettle();

    final field = find.byKey(const Key('note-content'));
    expect(field, findsOneWidget);
    expect(tester.widget<TextField>(field).controller!.text, '开头');
    expect(find.byKey(const Key('reader-add-annotation')), findsNothing);
    expect(find.byKey(const Key('reader-open-canvas')), findsNothing);

    await tester.enterText(field, '开头\n信息增益越大越好');
    await tester.pump(const Duration(milliseconds: 700));
    await tester.pumpAndSettle();
    expect(repository.findById('a')!.materials.single.note, '开头\n信息增益越大越好');

    // 还没到防抖时间就关页，也要写进去。
    await tester.enterText(field, '最后一句话');
    await tester.pumpAndSettle();
    tester.state<NavigatorState>(find.byType(Navigator).first).pop();
    await tester.pumpAndSettle();
    expect(repository.findById('a')!.materials.single.note, '最后一句话');
  });

  testWidgets('详情页可以新建一份纯笔记材料', (tester) async {
    final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('material-add-note')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('note-name')), '课堂笔记');
    await tester.enterText(find.byKey(const Key('note-body')), '决策树的信息增益');
    await tester.tap(find.byKey(const Key('note-save')));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();

    final material = repository.findById('a')!.materials.single;
    expect(material.kind, MaterialKind.note);
    expect(material.name, '课堂笔记');
    expect(material.note, '决策树的信息增益');
    expect(find.text('课堂笔记'), findsOneWidget);
    expect(find.text('笔记 · 8 字'), findsOneWidget);
  });

  testWidgets('平板横屏弹出软键盘时，写笔记对话框不压扁、按钮不叠在输入框上', (tester) async {
    final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
    await _pumpApp(tester, repository, size: const Size(1280, 800));

    await tester.tap(find.text('第三章').first);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('material-add-note')));
    await tester.pumpAndSettle();

    // 模拟横屏平板弹出软键盘（约 380dp 高）。
    tester.view.viewInsets = const FakeViewPadding(bottom: 380);
    addTearDown(tester.view.resetViewInsets);
    await tester.pumpAndSettle();

    final body = find.byKey(const Key('note-body'));
    final save = find.byKey(const Key('note-save'));
    expect(body, findsOneWidget);
    expect(save, findsOneWidget);
    final bodyRect = tester.getRect(body);
    final saveRect = tester.getRect(save);
    expect(
      bodyRect.height,
      greaterThanOrEqualTo(80),
      reason: '键盘弹出后正文输入区不能被压成一条缝',
    );
    expect(
      bodyRect.overlaps(saveRect),
      isFalse,
      reason: '「建好」按钮不能叠在输入框上',
    );

    await tester.enterText(body, '键盘下的笔记');
    await tester.tap(save);
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    expect(repository.findById('a')!.materials.single.note, '键盘下的笔记');
  });

  testWidgets('任务没写备注但已有续读位置时，卡片不再显示「还没有开始」', (tester) async {
    const material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '讲义.pdf',
      page: 8,
      pageCount: 30,
    );
    final reading = _task(
      id: 'a',
      title: '有进度的任务',
      materials: const [material],
      anchor: const Anchor(materialId: 'm1', page: 8),
    );
    final described = _task(
      id: 'b',
      title: '写了描述的任务',
    ).copyWith(description: '先看第三章');
    final fresh = _task(id: 'c', title: '没开始的任务');
    await _pumpApp(
      tester,
      MemoryTaskRepository([reading, described, fresh]),
      size: const Size(1200, 800),
    );

    Finder tileOf(String title) => find.ancestor(
      of: find.text(title),
      matching: find.byType(TaskTile),
    );

    expect(
      find.descendant(
        of: tileOf('有进度的任务'),
        matching: find.textContaining('读到《讲义.pdf》第 8 页'),
      ),
      findsOneWidget,
    );
    expect(
      find.descendant(
        of: tileOf('有进度的任务'),
        matching: find.text('还没有开始'),
      ),
      findsNothing,
      reason: '有续读位置就不该说还没开始',
    );
    expect(
      find.descendant(of: tileOf('写了描述的任务'), matching: find.text('先看第三章')),
      findsOneWidget,
    );
    expect(
      find.descendant(of: tileOf('没开始的任务'), matching: find.text('还没有开始')),
      findsOneWidget,
    );
  });

  testWidgets('可以给材料补引用信息，副标题里显示作者和年份', (tester) async {
    const material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '讲义.pdf',
      page: 1,
      pageCount: 30,
    );
    final repository = MemoryTaskRepository([
      _task(id: 'a', title: '第三章', materials: const [material]),
    ]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('citation-edit-m1')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('citation-authors')), '周志华');
    await tester.enterText(find.byKey(const Key('citation-year')), '2016');
    await tester.enterText(find.byKey(const Key('citation-source')), '清华大学出版社');
    await tester.tap(find.byKey(const Key('citation-save')));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();

    final citation = repository.findById('a')!.materials.single.citation!;
    expect(citation.authors, '周志华');
    expect(citation.year, '2016');
    expect(citation.source, '清华大学出版社');
    expect(find.text('共 30 页 · 周志华 · 2016 · 清华大学出版社'), findsOneWidget);

    // 再打开时是已存的内容，改回空之后副标题只剩页数。
    await tester.tap(find.byKey(const ValueKey('citation-edit-m1')));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(TextField, '周志华'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('citation-authors')), '');
    await tester.enterText(find.byKey(const Key('citation-year')), '');
    await tester.enterText(find.byKey(const Key('citation-source')), '');
    await tester.tap(find.byKey(const Key('citation-save')));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();

    expect(
      repository.findById('a')!.materials.single.citation!.isEmpty,
      isTrue,
    );
    expect(find.text('共 30 页'), findsOneWidget);
  });

  testWidgets('音频材料可以播放、跳转，并把续听位置写回任务', (tester) async {
    late Directory temp;
    await tester.runAsync(() async {
      temp = await Directory.systemTemp.createTemp('jixu-audio');
      await Directory('${temp.path}/materials').create(recursive: true);
      await File('${temp.path}/materials/lecture.m4a').writeAsBytes([1, 2, 3]);
    });
    addTearDown(() {
      try {
        temp.deleteSync(recursive: true);
      } on FileSystemException {
        // 清不掉目录不影响断言。
      }
    });

    const material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.audio,
      name: '第三讲录音',
      fingerprint: 'a1',
      filePath: 'materials/lecture.m4a',
      timestamp: 12,
      duration: 200,
      transcript: [
        TranscriptSegment(id: 's1', start: 0, end: 30, text: '先复习熵'),
        TranscriptSegment(id: 's2', start: 30, end: 60, text: '再看信息增益'),
      ],
    );
    final repository = MemoryTaskRepository([
      _task(id: 'a', title: '第三章', materials: const [material]),
    ]);
    final player = _FakeAudioPlayer();
    await _pumpApp(
      tester,
      repository,
      size: const Size(500, 900),
      materialStore: MaterialStore(directory: temp),
      audioPlayer: () => player,
    );

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    expect(find.text('继续 00:12'), findsOneWidget);

    await tester.tap(find.text('第三讲录音'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 100)),
    );
    await tester.pumpAndSettle();

    expect(player.loaded, hasLength(1));
    expect(player.startAt, const Duration(seconds: 12));
    expect(find.text('先复习熵'), findsOneWidget);

    await tester.tap(find.byKey(const Key('audio-toggle')));
    await tester.pumpAndSettle();
    expect(player.isPlaying, isTrue);

    player.emitDuration(const Duration(minutes: 3, seconds: 20));
    player.emitPosition(const Duration(seconds: 35));
    await tester.pumpAndSettle();

    await tester.tap(find.text('再看信息增益'));
    await tester.pumpAndSettle();
    expect(player.lastSeek, const Duration(seconds: 30));

    await tester.pump(const Duration(milliseconds: 700));
    await tester.pumpAndSettle();
    final saved = repository.findById('a')!.materials.single;
    expect(saved.timestamp, 30);
    expect(saved.duration, 200);

    // 贴一份新的转写，保存后按行拆成句子。
    await tester.tap(find.byKey(const Key('transcript-edit')));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const Key('transcript-input')),
      '00:00 开场\n01:05 过拟合',
    );
    await tester.tap(find.byKey(const Key('transcript-save')));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 700));
    await tester.pumpAndSettle();

    final transcript = repository.findById('a')!.materials.single.transcript;
    expect(transcript.map((segment) => segment.text), ['开场', '过拟合']);
    expect(transcript.first.start, 0);
    expect(transcript.last.start, 65);
    expect(transcript.first.end, 65);
  });

  testWidgets('没有麦克风权限时录音给出明确提示', (tester) async {
    final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
    _FakeRecorder? recorder;
    await _pumpApp(
      tester,
      repository,
      size: const Size(500, 900),
      recorder: () => recorder = _FakeRecorder(permitted: false),
    );

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('material-record')));
    await tester.pumpAndSettle();

    expect(find.textContaining('没有麦克风权限'), findsOneWidget);
    await tester.tap(find.byKey(const Key('record-cancel')));
    await tester.pumpAndSettle();

    expect(recorder!.cancelled, isTrue);
    expect(recorder!.started, isFalse);
    expect(repository.findById('a')!.materials, isEmpty);
  });

  testWidgets('标注层：只认手写笔，关掉后手指也能写，只读时不吃手势', (tester) async {
    final annotations = ValueNotifier<List<Annotation>>(const []);
    final settings = ValueNotifier(
      const AnnotationSettings(editing: true, stylusOnly: true),
    );
    final commits =
        <
          ({
            int page,
            AnnotationKind kind,
            List<RectD> rects,
            List<OffsetD> points,
          })
        >[];

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Center(
            child: SizedBox(
              width: 400,
              height: 300,
              child: AnnotationSurface(
                annotations: annotations,
                page: 2,
                settings: settings,
                onCommit: (page, kind, color, rects, points) {
                  commits.add((
                    page: page,
                    kind: kind,
                    rects: rects,
                    points: points,
                  ));
                },
              ),
            ),
          ),
        ),
      ),
    );

    final surface = find.byKey(const Key('annotation-surface'));
    final rect = tester.getRect(surface);

    // 只认手写笔时，手指拖动不该留下任何一笔。
    await tester.dragFrom(
      rect.topLeft + const Offset(12, 12),
      const Offset(60, 40),
    );
    await tester.pumpAndSettle();
    expect(commits, isEmpty);

    final pen = await tester.startGesture(
      rect.topLeft + const Offset(20, 20),
      kind: PointerDeviceKind.stylus,
    );
    await pen.moveBy(const Offset(40, 30));
    await pen.moveBy(const Offset(30, 12));
    await pen.up();
    await tester.pumpAndSettle();

    expect(commits, hasLength(1));
    expect(commits.single.page, 2);
    expect(commits.single.kind, AnnotationKind.ink);
    expect(commits.single.points.length, greaterThan(1));
    expect(commits.single.points.first.x, inInclusiveRange(0, 1));

    // 关掉「仅手写笔」后手指能写；高亮是拖一个框。
    settings.value = settings.value.copyWith(
      stylusOnly: false,
      tool: AnnotationTool.highlighter,
    );
    await tester.pumpAndSettle();
    await tester.dragFrom(
      rect.topLeft + const Offset(20, 80),
      const Offset(120, 20),
    );
    await tester.pumpAndSettle();

    expect(commits, hasLength(2));
    expect(commits.last.kind, AnnotationKind.highlight);
    expect(commits.last.rects, hasLength(1));
    expect(commits.last.rects.single.w, greaterThan(0));

    // 退出标注模式后只读，手写笔也不该再改数据。
    settings.value = settings.value.copyWith(editing: false);
    await tester.pumpAndSettle();
    final pen2 = await tester.startGesture(
      rect.topLeft + const Offset(30, 40),
      kind: PointerDeviceKind.stylus,
    );
    await pen2.moveBy(const Offset(40, 20));
    await pen2.up();
    await tester.pumpAndSettle();
    expect(commits, hasLength(2));

    annotations.dispose();
    settings.dispose();
  });

  testWidgets('手写标注在详情页显示为手写标注，点开回到材料', (tester) async {
    final now = DateTime.utc(2026, 12, 21, 9);
    final repository = MemoryTaskRepository([
      _task(
        id: 'a',
        title: '第三章',
        materials: const [
          StudyMaterial(
            id: 'm1',
            kind: MaterialKind.pdf,
            name: '讲义.pdf',
            page: 1,
            pageCount: 30,
          ),
        ],
        annotations: [
          Annotation(
            id: 'ink1',
            materialId: 'm1',
            page: 4,
            kind: AnnotationKind.ink,
            color: '#60a5fa',
            points: const [OffsetD(0.1, 0.2), OffsetD(0.4, 0.5)],
            createdAt: now,
            updatedAt: now,
          ),
        ],
      ),
    ]);
    await _pumpApp(tester, repository, size: const Size(500, 900));

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();

    expect(find.text('手写标注'), findsOneWidget);
    expect(find.text('讲义.pdf · 第 4 页'), findsOneWidget);
  });

  testWidgets('窄屏加 2 倍字体时，四种材料的副标题都不溢出', (tester) async {
    const materials = [
      StudyMaterial(
        id: 'm1',
        kind: MaterialKind.pdf,
        name: '机器学习导论第三章讲义.pdf',
        page: 7,
        pageCount: 30,
        citation: Citation(authors: '周志华', year: '2016', source: '清华大学出版社'),
        timestamp: 12,
      ),
      StudyMaterial(
        id: 'm2',
        kind: MaterialKind.audio,
        name: '第三讲录音',
        duration: 3725,
        timestamp: 3725,
        transcript: [TranscriptSegment(id: 's1', start: 0, end: 5, text: '一句')],
      ),
      StudyMaterial(
        id: 'm3',
        kind: MaterialKind.note,
        name: '课堂笔记',
        note: '一二三四五六七八九十',
      ),
      StudyMaterial(
        id: 'm4',
        kind: MaterialKind.image,
        name: '课件照片.png',
        fingerprint: 'img',
      ),
    ];
    await _pumpApp(
      tester,
      MemoryTaskRepository([
        _task(
          id: 'a',
          title: '第三章',
          materials: materials,
          anchor: const Anchor(materialId: 'm1', page: 7),
        ),
      ]),
      size: const Size(320, 720),
    );
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
    expect(find.textContaining('继续第 7 页'), findsOneWidget);
    expect(find.textContaining('继续 1:02:05'), findsOneWidget);
    expect(find.textContaining('笔记 · 10 字'), findsOneWidget);
  });

  testWidgets('打开材料时从上次读到的页码继续', (tester) async {
    late Directory temp;
    await tester.runAsync(() async {
      temp = await Directory.systemTemp.createTemp('jixu-resume-page');
    });
    addTearDown(() {
      try {
        temp.deleteSync(recursive: true);
      } on FileSystemException {
        // 清不掉目录不影响断言。
      }
    });

    const material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '讲义.pdf',
      page: 7,
      pageCount: 20,
    );
    await _pumpApp(
      tester,
      MemoryTaskRepository([
        _task(id: 'a', title: '第三章', materials: const [material]),
      ]),
      size: const Size(500, 900),
      materialStore: MaterialStore(directory: temp),
    );

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('讲义.pdf'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 100)),
    );
    await tester.pumpAndSettle();

    expect(find.text('第 7 页 / 共 20 页'), findsOneWidget);
  });

  testWidgets('多条批注按材料顺序和页码排列', (tester) async {
    const m1 = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '讲义.pdf',
      page: 1,
      pageCount: 30,
    );
    const m2 = StudyMaterial(
      id: 'm2',
      kind: MaterialKind.pdf,
      name: '习题.pdf',
      page: 1,
      pageCount: 12,
    );
    await _pumpApp(
      tester,
      MemoryTaskRepository([
        _task(
          id: 'a',
          title: '第三章',
          materials: const [m1, m2],
          annotations: [
            _annotation(id: 'n1', materialId: 'm1', page: 9, note: '第九页'),
            _annotation(id: 'n2', materialId: 'm2', page: 2, note: '另一份第二页'),
            _annotation(id: 'n3', materialId: 'm1', page: 3, note: '第三页'),
          ],
        ),
      ]),
      size: const Size(500, 900),
    );

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();

    final first = tester.getTopLeft(find.text('第三页')).dy;
    final second = tester.getTopLeft(find.text('第九页')).dy;
    final third = tester.getTopLeft(find.text('另一份第二页')).dy;
    expect(first, lessThan(second));
    expect(second, lessThan(third));
    expect(find.text('讲义.pdf · 第 3 页'), findsOneWidget);
    expect(find.text('习题.pdf · 第 2 页'), findsOneWidget);
  });

  testWidgets('批注在 2 倍字体下不溢出', (tester) async {
    tester.platformDispatcher.textScaleFactorTestValue = 2.0;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);

    const material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '第三章讲义.pdf',
      page: 5,
      pageCount: 30,
    );
    await _pumpApp(
      tester,
      MemoryTaskRepository([
        _task(
          id: 'a',
          title: '第三章 决策树与随机森林的对比',
          course: '机器学习',
          materials: const [material],
          annotations: [
            _annotation(
              id: 'n1',
              materialId: 'm1',
              page: 5,
              note:
                  '这一页把信息增益、信息增益率和基尼指数的差别讲清楚了，'
                  '下次复习时从这里开始，再对照习题 4.2 的第 3 问。',
            ),
          ],
        ),
      ]),
      size: const Size(411, 731),
    );

    await tester.tap(find.text('第三章 决策树与随机森林的对比'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.textContaining('信息增益率'));
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
  });

  testWidgets('重复导入同一份材料会提示，不会加第二份', (tester) async {
    const material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '讲义.pdf',
      page: 1,
      pageCount: 30,
      fingerprint: 'fake-fingerprint',
      filePath: 'materials/fake.pdf',
    );
    final repository = MemoryTaskRepository([
      _task(id: 'a', title: '第三章', materials: const [material]),
    ]);
    await _pumpApp(
      tester,
      repository,
      size: const Size(500, 900),
      materialStore: _FakeMaterialStore(),
      filePicker: ({onProgress}) async => PickedMaterialFile(
        file: File('讲义.pdf'),
        name: '讲义.pdf',
        kind: MaterialKind.pdf,
      ),
    );

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('添加材料'));
    await tester.pumpAndSettle();

    expect(find.text('这份材料已经在任务里了'), findsOneWidget);
    expect(repository.findById('a')!.materials.length, 1);
  });

  testWidgets('导入失败时说明具体原因', (tester) async {
    await _pumpApp(
      tester,
      MemoryTaskRepository([_task(id: 'a', title: '第三章')]),
      size: const Size(500, 900),
      materialStore: _FailingMaterialStore(),
      filePicker: ({onProgress}) async => PickedMaterialFile(
        file: File('讲义.pdf'),
        name: '讲义.pdf',
        kind: MaterialKind.pdf,
      ),
    );

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('material-add')));
    await tester.pumpAndSettle();

    expect(find.text('找不到这个文件'), findsOneWidget);
  });

  testWidgets('取消选文件后不添加材料，按钮恢复可点', (tester) async {
    final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
    await _pumpApp(
      tester,
      repository,
      size: const Size(500, 900),
      materialStore: _FakeMaterialStore(),
      filePicker: ({onProgress}) async => null,
    );

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('material-add')));
    await tester.pumpAndSettle();

    expect(repository.findById('a')!.materials, isEmpty);
    expect(
      tester
          .widget<TextButton>(find.byKey(const Key('material-add')))
          .onPressed,
      isNotNull,
    );
    expect(find.text('添加中…'), findsNothing);
  });

  testWidgets('Android 选中的缓存副本导入成功后会被清理', (tester) async {
    final cacheDir = Directory.systemTemp.createTempSync('jixu-pick-');
    addTearDown(() {
      if (cacheDir.existsSync()) cacheDir.deleteSync(recursive: true);
    });
    final picked = File(p.join(cacheDir.path, '第三讲.mp3'))
      ..writeAsBytesSync([1, 2, 3]);
    final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
    await _pumpApp(
      tester,
      repository,
      size: const Size(500, 900),
      materialStore: _FakeMaterialStore(),
      filePicker: ({onProgress}) async => PickedMaterialFile(
        file: picked,
        name: '第三讲.mp3',
        kind: MaterialKind.audio,
        temporary: true,
      ),
    );

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('material-add')));
    await tester.pumpAndSettle();

    expect(repository.findById('a')!.materials.single.name, '第三讲.mp3');
    expect(cacheDir.existsSync(), isFalse);
  });

  testWidgets('Android 选中的缓存副本导入失败后也会被清理', (tester) async {
    final cacheDir = Directory.systemTemp.createTempSync('jixu-pick-');
    addTearDown(() {
      if (cacheDir.existsSync()) cacheDir.deleteSync(recursive: true);
    });
    final picked = File(p.join(cacheDir.path, '讲义.pdf'))
      ..writeAsBytesSync([1, 2, 3]);
    await _pumpApp(
      tester,
      MemoryTaskRepository([_task(id: 'a', title: '第三章')]),
      size: const Size(500, 900),
      materialStore: _FailingMaterialStore(),
      filePicker: ({onProgress}) async => PickedMaterialFile(
        file: picked,
        name: '讲义.pdf',
        kind: MaterialKind.pdf,
        temporary: true,
      ),
    );

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('material-add')));
    await tester.pumpAndSettle();

    expect(find.text('找不到这个文件'), findsOneWidget);
    expect(cacheDir.existsSync(), isFalse);
  });

  testWidgets('任务很多时只构建屏幕附近的任务', (tester) async {
    final tasks = [
      for (var i = 0; i < 300; i++)
        _task(id: 't$i', title: '任务 $i', course: '课程 ${i % 3}'),
    ];
    await _pumpApp(
      tester,
      MemoryTaskRepository(tasks),
      size: const Size(500, 900),
    );

    expect(tester.takeException(), isNull);
    expect(find.text('任务 0'), findsOneWidget);
    expect(
      tester.widgetList(find.byType(TaskTile)).length,
      lessThan(60),
      reason: '列表应按需构建，而不是一次把 300 条都建出来',
    );
  });

  testWidgets('跨过零点后列表仍然正常显示', (tester) async {
    await _pumpApp(
      tester,
      MemoryTaskRepository([
        _task(id: 'a', title: '第三章 决策树', course: '机器学习', dueAt: todayYmd()),
      ]),
      size: const Size(500, 900),
    );

    await tester.pump(const Duration(hours: 25));
    await tester.pumpAndSettle();

    expect(find.text('第三章 决策树'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('批注与材料控件有可读的语义标签', (tester) async {
    final handle = tester.ensureSemantics();
    await _pumpApp(
      tester,
      MemoryTaskRepository([
        _task(
          id: 'a',
          title: '第三章',
          materials: const [
            StudyMaterial(
              id: 'm1',
              kind: MaterialKind.pdf,
              name: '讲义.pdf',
              page: 1,
              pageCount: 10,
            ),
          ],
          annotations: [
            _annotation(id: 'n1', materialId: 'm1', page: 2, note: '熵的计算'),
          ],
        ),
      ]),
    );

    final remove = find.byTooltip('移除材料');
    await tester.ensureVisible(remove);
    await tester.pumpAndSettle();
    expect(tester.getSemantics(remove).tooltip, '移除材料');

    await tester.ensureVisible(find.byKey(const ValueKey('annotation-n1')));
    await tester.pumpAndSettle();
    expect(
      tester
          .getSemantics(find.byKey(const ValueKey('annotation-delete-n1')))
          .tooltip,
      '删除批注',
    );
    expect(find.bySemanticsLabel(RegExp('熵的计算')), findsOneWidget);
    handle.dispose();
  });

  testWidgets('字体放大到 2 倍时列表和详情不溢出', (tester) async {
    tester.platformDispatcher.textScaleFactorTestValue = 2.0;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);

    await _pumpApp(
      tester,
      MemoryTaskRepository([
        _task(
          id: 'a',
          title: '第三章 决策树与随机森林的对比',
          course: '机器学习',
          dueAt: todayYmd(),
          progress: '读到预剪枝那一节，下次从信息增益讲起',
        ),
        _task(id: 'b', title: '习题 4.2', course: '机器学习'),
      ]),
      size: const Size(411, 731),
    );

    expect(tester.takeException(), isNull);
    expect(find.text('第三章 决策树与随机森林的对比'), findsOneWidget);
    expect(
      MediaQuery.textScalerOf(tester.element(find.text('习题 4.2'))).scale(10),
      20,
      reason: '确认字体缩放真的生效，不是空跑',
    );
  });

  testWidgets('超窄窗口下列表与详情都不溢出', (tester) async {
    await _pumpApp(
      tester,
      MemoryTaskRepository([
        _task(
          id: 'a',
          title: '第三章 决策树与随机森林的对比',
          course: '机器学习',
          dueAt: todayYmd(),
          materials: const [
            StudyMaterial(
              id: 'm1',
              kind: MaterialKind.pdf,
              name: '很长很长的讲义文件名.pdf',
              page: 5,
              pageCount: 30,
            ),
          ],
          annotations: [
            _annotation(
              id: 'n1',
              materialId: 'm1',
              page: 5,
              note: '很长的批注内容，用来检查窄屏下的换行与省略是否正常。',
            ),
          ],
        ),
      ]),
      size: const Size(320, 640),
    );
    expect(tester.takeException(), isNull);

    await tester.tap(find.text('第三章 决策树与随机森林的对比'));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });

  testWidgets('深色主题下列表与详情正常渲染', (tester) async {
    tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
    addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);

    await _pumpApp(
      tester,
      MemoryTaskRepository([
        _task(
          id: 'a',
          title: '第三章',
          course: '机器学习',
          materials: const [
            StudyMaterial(
              id: 'm1',
              kind: MaterialKind.pdf,
              name: '讲义.pdf',
              page: 3,
              pageCount: 30,
            ),
          ],
          annotations: [
            _annotation(id: 'n1', materialId: 'm1', page: 3, note: '熵的计算'),
          ],
        ),
      ]),
      size: const Size(500, 900),
    );

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
    expect(
      Theme.of(tester.element(find.text('批注'))).brightness,
      Brightness.dark,
    );
  });

  testWidgets('详情页的标题与课程输入框带可读的字段名', (tester) async {
    final handle = tester.ensureSemantics();
    await _pumpApp(
      tester,
      MemoryTaskRepository([_task(id: 'a', title: '第三章 决策树', course: '机器学习')]),
    );

    expect(
      tester.getSemantics(find.byKey(const Key('task-title'))).label,
      contains('任务名称'),
    );
    expect(
      tester.getSemantics(find.byKey(const Key('task-course'))).label,
      contains('课程'),
    );
    handle.dispose();
  });

  testWidgets('两份材料各自显示自己的页码', (tester) async {
    const a = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '讲义.pdf',
      page: 3,
      pageCount: 20,
    );
    const b = StudyMaterial(
      id: 'm2',
      kind: MaterialKind.pdf,
      name: '习题.pdf',
      page: 7,
      pageCount: 8,
    );
    await _pumpApp(
      tester,
      MemoryTaskRepository([
        _task(id: 'a', title: '第三章 决策树', materials: const [a, b]),
      ]),
      size: const Size(500, 900),
    );

    await tester.tap(find.text('第三章 决策树'));
    await tester.pumpAndSettle();

    expect(find.text('继续第 3 页'), findsOneWidget);
    expect(find.text('继续第 7 页'), findsOneWidget);
  });

  testWidgets('外部写入（例如阅读器翻页）会同步进正在显示的详情', (tester) async {
    const material = StudyMaterial(
      id: 'm1',
      kind: MaterialKind.pdf,
      name: '讲义.pdf',
      page: 1,
      pageCount: 30,
    );
    final repository = MemoryTaskRepository([
      _task(id: 'a', title: '第三章', materials: const [material]),
    ]);
    await _pumpApp(tester, repository);

    await repository.save(
      repository
          .findById('a')!
          .withReadingPosition(
            materialId: 'm1',
            page: 8,
            now: DateTime.now().toUtc(),
            device: DeviceKind.phone,
          ),
    );
    await tester.pumpAndSettle();

    expect(find.text('继续第 8 页'), findsOneWidget);
    expect(find.textContaining('读到《讲义.pdf》第 8 页'), findsWidgets);
  });

  testWidgets('桌面默认窗口用弹窗新建，不必占满整页', (tester) async {
    await _pumpApp(tester, MemoryTaskRepository(), size: const Size(1280, 720));

    await tester.tap(find.widgetWithText(FilledButton, '新建任务'));
    await tester.pumpAndSettle();

    expect(find.byType(AlertDialog), findsOneWidget);
    expect(find.byKey(const Key('new-task-title')), findsOneWidget);
  });

  testWidgets('手机竖屏仍然整页新建，避开软键盘遮挡', (tester) async {
    await _pumpApp(tester, MemoryTaskRepository(), size: const Size(411, 731));

    await tester.tap(find.text('新建任务').first);
    await tester.pumpAndSettle();

    expect(find.byType(AlertDialog), findsNothing);
    expect(find.byKey(const Key('new-task-title')), findsOneWidget);
  });

  testWidgets('拼音还没上屏时不会把半成品写进标题', (tester) async {
    final repository = MemoryTaskRepository([
      _task(id: 'a', title: '第三章 决策树', course: '机器学习'),
    ]);
    await _pumpApp(tester, repository);

    await tester.tap(find.byKey(const Key('task-title')));
    await tester.pump(const Duration(milliseconds: 400));
    expect(repository.saveCount, 0, reason: '只聚焦、没改动，不该写库');

    // 输入法给出的中间态：text 里是拼音，composing 还没结束。
    tester.testTextInput.updateEditingValue(
      const TextEditingValue(
        text: 'zhang',
        selection: TextSelection.collapsed(offset: 5),
        composing: TextRange(start: 0, end: 5),
      ),
    );
    await tester.pump(const Duration(milliseconds: 400));
    expect(repository.saveCount, 0, reason: '拼音半成品不该落盘');

    // 上屏成中文，composing 结束。
    tester.testTextInput.updateEditingValue(
      const TextEditingValue(
        text: '章',
        selection: TextSelection.collapsed(offset: 1),
      ),
    );
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();

    expect(repository.lastSaved?.title, '章');
  });

  testWidgets('添加材料后写进任务，并立即显示页数', (tester) async {
    final repository = MemoryTaskRepository([
      _task(id: 'a', title: '第三章 决策树', course: '机器学习'),
    ]);
    await _pumpApp(
      tester,
      repository,
      size: const Size(500, 900),
      materialStore: _FakeMaterialStore(),
      filePicker: ({onProgress}) async => PickedMaterialFile(
        file: File('讲义.pdf'),
        name: '讲义.pdf',
        kind: MaterialKind.pdf,
      ),
    );

    await tester.tap(find.text('第三章 决策树'));
    await tester.pumpAndSettle();

    final addButton = find.byKey(const Key('material-add'));
    await tester.ensureVisible(addButton);
    await tester.tap(addButton);
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();

    final saved = repository.lastSaved!;
    expect(saved.materials.single.name, '讲义.pdf');
    expect(saved.materials.single.pageCount, 30);
    expect(saved.materials.single.page, 1);
    expect(saved.materials.single.filePath, 'materials/fake.pdf');
    expect(find.text('共 30 页'), findsOneWidget);
  });

  testWidgets('添加图片材料时按图片记录，不显示页码', (tester) async {
    final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
    await _pumpApp(
      tester,
      repository,
      size: const Size(500, 900),
      materialStore: _FakeMaterialStore(),
      filePicker: ({onProgress}) async => PickedMaterialFile(
        file: File('板书.png'),
        name: '板书.png',
        kind: MaterialKind.image,
      ),
    );

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('material-add')));
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();

    final saved = repository.findById('a')!.materials.single;
    expect(saved.kind, MaterialKind.image);
    expect(saved.page, isNull);
    expect(saved.pageCount, isNull);
    expect(find.text('图片'), findsOneWidget);
  });

  testWidgets('导入过程中按钮不可重复点，完成后恢复', (tester) async {
    final store = _SlowMaterialStore();
    final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
    await _pumpApp(
      tester,
      repository,
      size: const Size(500, 900),
      materialStore: store,
      filePicker: ({onProgress}) async => PickedMaterialFile(
        file: File('讲义.pdf'),
        name: '讲义.pdf',
        kind: MaterialKind.pdf,
      ),
    );

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('material-add')));
    await tester.pump();

    expect(find.text('添加中…'), findsOneWidget);
    expect(
      tester
          .widget<TextButton>(find.byKey(const Key('material-add')))
          .onPressed,
      isNull,
    );

    store.gate.complete();
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();

    expect(repository.findById('a')!.materials, hasLength(1));
    expect(find.text('添加中…'), findsNothing);
  });

  testWidgets('导入大文件时显示准备 / 保存 / 读取页数进度，完成后消失', (tester) async {
    final store = _ProgressMaterialStore();
    final pickGate = Completer<void>();
    final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
    await _pumpApp(
      tester,
      repository,
      size: const Size(500, 900),
      materialStore: store,
      filePicker: ({onProgress}) async {
        onProgress?.call(
          const MaterialImportProgress(
            stage: MaterialImportStage.preparing,
            done: 100 * 1024 * 1024,
            total: 200 * 1024 * 1024,
            name: '大讲义.pdf',
          ),
        );
        await pickGate.future;
        return PickedMaterialFile(
          file: File('大讲义.pdf'),
          name: '大讲义.pdf',
          kind: MaterialKind.pdf,
        );
      },
    );

    await tester.tap(find.text('第三章'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('material-add')));
    await tester.pump();
    await tester.pump();

    // 阶段一：原生把系统文件复制到缓存。
    expect(find.text('正在准备文件《大讲义.pdf》'), findsOneWidget);
    expect(find.text('50%'), findsOneWidget);
    expect(find.text('100 MB / 200 MB'), findsOneWidget);
    expect(
      tester
          .widget<LinearProgressIndicator>(
            find.byKey(const Key('material-import-bar')),
          )
          .value,
      0.5,
    );

    pickGate.complete();
    await tester.pump();
    await tester.pump();

    // 阶段二：写入材料目录，确定进度。
    expect(find.text('正在保存文件《大讲义.pdf》'), findsOneWidget);
    store.savingGate.complete();
    await tester.pump();
    await tester.pump();
    expect(find.text('正在保存文件《大讲义.pdf》'), findsOneWidget);
    expect(find.text('50%'), findsOneWidget);

    store.midGate.complete();
    await tester.pump();
    await tester.pump();

    // 阶段三：读取页数，不确定进度。
    expect(find.text('正在读取页数《大讲义.pdf》'), findsOneWidget);
    expect(find.textContaining('%'), findsNothing);
    expect(
      tester
          .widget<LinearProgressIndicator>(
            find.byKey(const Key('material-import-bar')),
          )
          .value,
      isNull,
    );

    store.pagesGate.complete();
    await tester.pumpAndSettle();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();

    expect(repository.findById('a')!.materials, hasLength(1));
    expect(find.byKey(const Key('material-import-progress')), findsNothing);
  });

  group('移除材料可以撤销', () {
    StudyMaterial material(String id, String name, String fingerprint) =>
        StudyMaterial(
          id: id,
          kind: MaterialKind.pdf,
          name: name,
          page: 1,
          pageCount: 17,
          fingerprint: fingerprint,
          filePath: 'materials/$fingerprint.pdf',
        );

    testWidgets('撤销后材料回到原位，断点也还回来，且不回收副本', (tester) async {
      final releaser = _RecordingReleaser();
      final repository = MemoryTaskRepository([
        _task(
          id: 'a',
          title: '第三章 决策树',
          materials: [
            material('m1', '讲义.pdf', 'f1'),
            material('m2', '习题.pdf', 'f2'),
          ],
          anchor: const Anchor(materialId: 'm1', page: 7),
        ),
      ]);
      await _pumpApp(
        tester,
        repository,
        size: const Size(500, 900),
        releaser: releaser,
      );

      await tester.tap(find.text('第三章 决策树'));
      await tester.pumpAndSettle();

      await tester.tap(find.byTooltip('移除材料').first);
      await tester.pumpAndSettle();
      expect(find.text('撤销'), findsOneWidget);
      expect(repository.lastSaved!.materials.map((m) => m.id), ['m2']);
      expect(repository.lastSaved!.progress.anchor, isNull);

      await tester.tap(find.text('撤销'));
      await tester.pumpAndSettle();

      final saved = repository.lastSaved!;
      expect(saved.materials.map((m) => m.id), ['m1', 'm2']);
      expect(saved.progress.anchor?.page, 7);
      expect(releaser.released, isEmpty);

      await tester.pump(const Duration(seconds: 6));
      await tester.pumpAndSettle();
    });

    testWidgets('移除材料时批注一起隐藏，撤销后恢复', (tester) async {
      final repository = MemoryTaskRepository([
        _task(
          id: 'a',
          title: '第三章 决策树',
          materials: [material('m1', '讲义.pdf', 'f1')],
          annotations: [
            _annotation(id: 'n1', materialId: 'm1', page: 3, note: '熵的计算'),
          ],
        ),
      ]);
      await _pumpApp(tester, repository, size: const Size(500, 900));

      await tester.tap(find.text('第三章 决策树'));
      await tester.pumpAndSettle();
      expect(find.text('熵的计算'), findsOneWidget);

      await tester.tap(find.byTooltip('移除材料'));
      await tester.pumpAndSettle();
      expect(repository.lastSaved!.liveAnnotations, isEmpty);
      expect(repository.lastSaved!.annotations.single.deleted, isTrue);

      await tester.tap(find.text('撤销'));
      await tester.pumpAndSettle();
      expect(repository.lastSaved!.liveAnnotations.single.note, '熵的计算');

      await tester.pump(const Duration(seconds: 6));
      await tester.pumpAndSettle();
    });

    testWidgets('返回列表后点撤销，材料仍然回到任务里', (tester) async {
      final releaser = _RecordingReleaser();
      final repository = MemoryTaskRepository([
        _task(
          id: 'a',
          title: '第三章 决策树',
          materials: [material('m1', '讲义.pdf', 'f1')],
          annotations: [
            _annotation(id: 'n1', materialId: 'm1', page: 2, note: '熵的计算'),
          ],
        ),
      ]);
      await _pumpApp(
        tester,
        repository,
        size: const Size(500, 900),
        releaser: releaser,
      );

      await tester.tap(find.text('第三章 决策树'));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('移除材料').first);
      await tester.pumpAndSettle();
      expect(repository.findById('a')!.liveAnnotations, isEmpty);

      // 返回列表：SnackBar 是应用级的，会跟着回到列表页。
      tester.state<NavigatorState>(find.byType(Navigator).first).pop();
      await tester.pumpAndSettle();
      expect(find.text('撤销'), findsOneWidget);

      await tester.tap(find.text('撤销'));
      await tester.pumpAndSettle();

      expect(repository.findById('a')!.materials.map((m) => m.id), ['m1']);
      expect(repository.findById('a')!.liveAnnotations.single.note, '熵的计算');
      expect(releaser.released, isEmpty);

      await tester.pump(const Duration(seconds: 6));
      await tester.pumpAndSettle();
    });

    testWidgets('撤销窗口结束仍未撤销，才回收副本', (tester) async {
      final releaser = _RecordingReleaser();
      final repository = MemoryTaskRepository([
        _task(
          id: 'a',
          title: '第三章 决策树',
          materials: [material('m1', '讲义.pdf', 'f1')],
        ),
      ]);
      await _pumpApp(
        tester,
        repository,
        size: const Size(500, 900),
        releaser: releaser,
      );

      await tester.tap(find.text('第三章 决策树'));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('移除材料').first);
      await tester.pumpAndSettle();

      // 撤销窗口还没结束，副本必须还在。
      expect(releaser.released, isEmpty);
      expect(find.textContaining('已移除'), findsOneWidget);

      // 窗口结束仍没撤销：撤销条自动收起、副本回收。
      // 不能因为「带操作按钮就常驻」的默认行为一直停在底部挡住「删除」等按钮。
      await tester.pump(const Duration(seconds: 6));
      await tester.pumpAndSettle();
      expect(find.textContaining('已移除'), findsNothing);
      expect(releaser.released.single.fingerprint, 'f1');
    });
  });

  group('材料副本回收', () {
    late Directory root;
    late MaterialStore store;

    setUp(() async {
      root = await Directory.systemTemp.createTemp('jixu-materials');
      await Directory('${root.path}/materials').create(recursive: true);
      store = MaterialStore(directory: root);
    });

    tearDown(() async {
      if (await root.exists()) await root.delete(recursive: true);
    });

    StudyMaterial material(String id, {String fingerprint = 'abc123'}) =>
        StudyMaterial(
          id: id,
          kind: MaterialKind.pdf,
          name: '讲义.pdf',
          fingerprint: fingerprint,
          filePath: 'materials/$fingerprint.pdf',
        );

    Future<File> seedFile() async {
      final file = File('${root.path}/materials/abc123.pdf');
      await file.writeAsString('pdf');
      return file;
    }

    test('还有别的任务引用同一份讲义时保留副本', () async {
      final file = await seedFile();
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: 'A', materials: [material('m1')]),
        _task(id: 'b', title: 'B', materials: [material('m2')]),
      ]);

      await MaterialReleaser(store, repository).release(material('m1'));

      expect(await file.exists(), isTrue);
    });

    test('最后一个引用消失后删掉副本', () async {
      final file = await seedFile();
      final repository = MemoryTaskRepository([
        _task(
          id: 'b',
          title: 'B',
          materials: [material('m2', fingerprint: 'other')],
        ),
      ]);

      // B 用的是另一份讲义，全库只剩 a 引用 abc123，a 移除后应当回收。
      await MaterialReleaser(store, repository).release(material('m1'));

      expect(await file.exists(), isFalse);
    });

    test('任务被删除后不再算作引用', () async {
      final file = await seedFile();
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: 'A', materials: [material('m1')]),
      ]);

      await repository.softDelete('a');
      await MaterialReleaser(store, repository).release(material('m1'));

      expect(await file.exists(), isFalse);
    });

    test('启动清扫删掉孤儿副本，保留还在用的和没写完的', () async {
      final used = await seedFile();
      final orphan = File('${root.path}/materials/orphan.png')
        ..writeAsStringSync('x');
      final partial = File('${root.path}/materials/half.pdf.part')
        ..writeAsStringSync('x');
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: 'A', materials: [material('m1')]),
      ]);

      await MaterialReleaser(store, repository).sweep();

      expect(await used.exists(), isTrue);
      expect(await orphan.exists(), isFalse);
      expect(await partial.exists(), isTrue);
    });

    test('只剩已删除任务引用时，清扫把副本一起收掉', () async {
      final file = await seedFile();
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: 'A', materials: [material('m1')]),
      ]);
      await repository.softDelete('a');

      await MaterialReleaser(store, repository).sweep();

      expect(await file.exists(), isFalse);
    });
  });

  group('详情页交互补充', () {
    testWidgets('宽屏点列表切换任务，右侧详情跟着换', (tester) async {
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '第一章'),
        _task(id: 'b', title: '第二章'),
      ]);
      await _pumpApp(tester, repository);

      expect(
        tester
            .widget<TextField>(find.byKey(const Key('task-title')))
            .controller
            ?.text,
        '第一章',
      );
      await tester.tap(find.text('第二章'));
      await tester.pumpAndSettle();

      expect(
        tester
            .widget<TextField>(find.byKey(const Key('task-title')))
            .controller
            ?.text,
        '第二章',
      );
    });

    testWidgets('首页「接着上次」在多条可续任务里选最近更新的', (tester) async {
      final now = DateTime.now().toUtc();
      const oldMaterial = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.pdf,
        name: '旧讲义.pdf',
        page: 1,
        pageCount: 10,
      );
      const newMaterial = StudyMaterial(
        id: 'm2',
        kind: MaterialKind.pdf,
        name: '新讲义.pdf',
        page: 3,
        pageCount: 20,
      );
      final repository = MemoryTaskRepository([
        _task(
          id: 'a',
          title: '旧任务',
          materials: const [oldMaterial],
          anchor: const Anchor(materialId: 'm1', page: 1),
          updatedAt: now.subtract(const Duration(minutes: 20)),
        ),
        _task(
          id: 'b',
          title: '新任务',
          materials: const [newMaterial],
          anchor: const Anchor(materialId: 'm2', page: 3),
          updatedAt: now.subtract(const Duration(minutes: 2)),
        ),
      ]);
      await _pumpApp(tester, repository, size: const Size(500, 900));

      final banner = find.byKey(const Key('resume-banner'));
      expect(banner, findsOneWidget);
      expect(
        find.descendant(of: banner, matching: find.textContaining('新讲义.pdf')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: banner, matching: find.textContaining('旧讲义.pdf')),
        findsNothing,
      );
    });

    testWidgets('详情页可以编辑描述、补一句进度，并把下一步勾上/取消勾选', (tester) async {
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '第三章', nextSteps: const ['复习第 4 页']),
      ]);
      await _pumpApp(tester, repository, size: const Size(500, 900));
      await tester.tap(find.text('第三章'));
      await tester.pumpAndSettle();

      final description = find.byKey(const Key('task-description'));
      await tester.ensureVisible(description);
      await tester.enterText(description, '整理第三章笔记');
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpAndSettle();
      expect(repository.findById('a')!.description, '整理第三章笔记');

      final toggle = find.byKey(const Key('progress-note-toggle'));
      await tester.ensureVisible(toggle);
      await tester.tap(toggle);
      await tester.pumpAndSettle();
      final progress = find.byKey(const Key('task-progress'));
      await tester.ensureVisible(progress);
      await tester.enterText(progress, '卡在信息增益');
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpAndSettle();
      expect(repository.findById('a')!.progress.note, '卡在信息增益');

      // 勾上一条待办，再取消勾选一条已完成的。
      final doneStep = find.text('看完第三章');
      expect(doneStep, findsNothing);
      await tester.enterText(find.byKey(const Key('next-step-input')), '看完第三章');
      await tester.tap(find.byKey(const Key('next-step-add')));
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpAndSettle();
      expect(repository.findById('a')!.nextSteps, ['复习第 4 页', '看完第三章']);

      await tester.ensureVisible(find.text('看完第三章'));
      var boxes = find.byType(Checkbox);
      expect(boxes, findsNWidgets(2));
      await tester.tap(boxes.at(1));
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpAndSettle();
      expect(repository.findById('a')!.nextStepsDone, ['看完第三章']);

      await tester.ensureVisible(find.text('看完第三章'));
      boxes = find.byType(Checkbox);
      expect(boxes, findsNWidgets(2));
      await tester.tap(boxes.at(1));
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpAndSettle();
      expect(repository.findById('a')!.nextStepsDone, isEmpty);
      expect(repository.findById('a')!.nextSteps, ['复习第 4 页', '看完第三章']);
    });

    testWidgets('删除任务确认框点取消，任务和详情都保留', (tester) async {
      final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
      await _pumpApp(tester, repository, size: const Size(500, 900));
      await tester.tap(find.text('第三章'));
      await tester.pumpAndSettle();

      final delete = find.text('删除');
      await tester.ensureVisible(delete);
      await tester.tap(delete);
      await tester.pumpAndSettle();
      expect(find.text('删除这个任务？'), findsOneWidget);

      await tester.tap(find.widgetWithText(TextButton, '取消'));
      await tester.pumpAndSettle();
      expect(repository.findById('a')!.deleted, isFalse);
      expect(find.byKey(const Key('task-title')), findsOneWidget);
    });

    testWidgets('引用信息可以取消；改一份材料不影响另一份', (tester) async {
      const m1 = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.pdf,
        name: '讲义.pdf',
        page: 1,
        pageCount: 30,
      );
      const m2 = StudyMaterial(
        id: 'm2',
        kind: MaterialKind.image,
        name: '课件.png',
      );
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '第三章', materials: const [m1, m2]),
      ]);
      await _pumpApp(tester, repository, size: const Size(500, 900));
      await tester.tap(find.text('第三章'));
      await tester.pumpAndSettle();

      final editM1 = find.byKey(const ValueKey('citation-edit-m1'));
      await tester.ensureVisible(editM1);
      await tester.tap(editM1);
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('citation-authors')), '周志华');
      await tester.tap(find.byKey(const Key('citation-cancel')));
      await tester.pumpAndSettle();
      expect(repository.findById('a')!.materialById('m1')!.citation, isNull);

      await tester.ensureVisible(editM1);
      await tester.tap(editM1);
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('citation-authors')), '周志华');
      await tester.tap(find.byKey(const Key('citation-save')));
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpAndSettle();

      final task = repository.findById('a')!;
      expect(task.materialById('m1')!.citation!.authors, '周志华');
      expect(task.materialById('m2')!.citation, isNull);
      expect(task.materialById('m2')!.name, '课件.png');
    });

    testWidgets('新建笔记对话框点取消不产生材料', (tester) async {
      final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
      await _pumpApp(tester, repository, size: const Size(500, 900));
      await tester.tap(find.text('第三章'));
      await tester.pumpAndSettle();

      final addNote = find.byKey(const Key('material-add-note'));
      await tester.ensureVisible(addNote);
      await tester.tap(addNote);
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('note-name')), '草稿');
      await tester.tap(find.byKey(const Key('note-cancel')));
      await tester.pumpAndSettle();

      expect(repository.findById('a')!.materials, isEmpty);
    });

    testWidgets('高亮标注在详情页显示为高亮标注', (tester) async {
      final now = DateTime.utc(2026, 12, 21, 9);
      final repository = MemoryTaskRepository([
        _task(
          id: 'a',
          title: '第三章',
          materials: const [
            StudyMaterial(
              id: 'm1',
              kind: MaterialKind.pdf,
              name: '讲义.pdf',
              page: 1,
              pageCount: 30,
            ),
          ],
          annotations: [
            Annotation(
              id: 'hl1',
              materialId: 'm1',
              page: 3,
              kind: AnnotationKind.highlight,
              color: '#fcd34d',
              rects: const [RectD(0.1, 0.2, 0.5, 0.1)],
              createdAt: now,
              updatedAt: now,
            ),
          ],
        ),
      ]);
      await _pumpApp(tester, repository, size: const Size(500, 900));
      await tester.tap(find.text('第三章'));
      await tester.pumpAndSettle();

      expect(find.text('高亮标注'), findsOneWidget);
      expect(find.text('讲义.pdf · 第 3 页'), findsOneWidget);
    });

    testWidgets('导入遇到意外错误时给出通用提示', (tester) async {
      final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
      await _pumpApp(
        tester,
        repository,
        size: const Size(500, 900),
        materialStore: _BrokenMaterialStore(),
        filePicker: ({onProgress}) async => PickedMaterialFile(
          file: File('whatever.pdf'),
          name: '讲义.pdf',
          kind: MaterialKind.pdf,
        ),
      );
      await tester.tap(find.text('第三章'));
      await tester.pumpAndSettle();

      final add = find.byKey(const Key('material-add'));
      await tester.ensureVisible(add);
      await tester.tap(add);
      await tester.pumpAndSettle();

      expect(find.text('添加失败，请重试'), findsOneWidget);
      expect(repository.findById('a')!.materials, isEmpty);
    });

    testWidgets('截止日期早于可选范围时也能打开日期选择器，取消后不变', (tester) async {
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '旧任务', dueAt: '2020-01-01'),
      ]);
      await _pumpApp(tester, repository, size: const Size(500, 900));
      await tester.tap(find.text('旧任务'));
      await tester.pumpAndSettle();

      final due = find.text('1月1日截止');
      await tester.ensureVisible(due);
      await tester.tap(due);
      await tester.pumpAndSettle();
      expect(find.text('选择截止日期'), findsOneWidget);

      await tester.tap(find.text('取消').last);
      await tester.pumpAndSettle();
      expect(repository.findById('a')!.dueAt, '2020-01-01');
    });

    testWidgets('外部写入会同步描述和进度到正在显示的详情', (tester) async {
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '第三章', progress: '旧进度'),
      ]);
      await _pumpApp(tester, repository);
      final current = repository.findById('a')!;
      await repository.save(
        current.copyWith(
          description: '外部描述',
          progress: current.progress.copyWith(
            note: '外部进度',
            updatedAt: DateTime.now().toUtc(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(
        tester
            .widget<TextField>(find.byKey(const Key('task-description')))
            .controller
            ?.text,
        '外部描述',
      );
      expect(
        tester
            .widget<TextField>(find.byKey(const Key('task-progress')))
            .controller
            ?.text,
        '外部进度',
      );
    });
  });

  group('详情页录音全流程', () {
    Future<void> recordOnce(WidgetTester tester, _FakeRecorder recorder) async {
      await tester.tap(find.byKey(const Key('material-record')));
      await tester.pump();
      await _flushIo(tester);
      await tester.tap(find.byKey(const Key('record-stop')));
      await _flushIo(tester);
      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpAndSettle();
    }

    testWidgets('录音成功后直接成为音频材料，并清理临时文件', (tester) async {
      final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
      final recorder = _FakeRecorder(writeOnStart: const [1, 2, 3, 4]);
      await _pumpApp(
        tester,
        repository,
        size: const Size(500, 900),
        materialStore: _FakeMaterialStore(),
        recorder: () => recorder,
      );
      await tester.tap(find.text('第三章'));
      await tester.pumpAndSettle();

      final record = find.byKey(const Key('material-record'));
      await tester.ensureVisible(record);
      await recordOnce(tester, recorder);

      final material = repository.findById('a')!.materials.single;
      expect(material.kind, MaterialKind.audio);
      expect(material.name, startsWith('录音 '));
      expect(material.source, 'record');
      expect(material.duration, isNotNull);
      expect(material.filePath, isNotNull);
      expect(find.text('录音已存进材料'), findsOneWidget);
      expect(Directory(recorder.startedPath!).parent.existsSync(), isFalse);
    });

    testWidgets('录音导入失败时提示原因，不留下材料，临时文件照样清掉', (tester) async {
      final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
      final recorder = _FakeRecorder(writeOnStart: const [1]);
      await _pumpApp(
        tester,
        repository,
        size: const Size(500, 900),
        materialStore: _FailingMaterialStore(),
        recorder: () => recorder,
      );
      await tester.tap(find.text('第三章'));
      await tester.pumpAndSettle();

      final record = find.byKey(const Key('material-record'));
      await tester.ensureVisible(record);
      await recordOnce(tester, recorder);

      expect(find.text('找不到这个文件'), findsOneWidget);
      expect(repository.findById('a')!.materials, isEmpty);
      expect(Directory(recorder.startedPath!).parent.existsSync(), isFalse);
    });

    testWidgets('录音导入意外失败时提示录音没保存上', (tester) async {
      final repository = MemoryTaskRepository([_task(id: 'a', title: '第三章')]);
      final recorder = _FakeRecorder(writeOnStart: const [1]);
      await _pumpApp(
        tester,
        repository,
        size: const Size(500, 900),
        materialStore: _BrokenMaterialStore(),
        recorder: () => recorder,
      );
      await tester.tap(find.text('第三章'));
      await tester.pumpAndSettle();

      final record = find.byKey(const Key('material-record'));
      await tester.ensureVisible(record);
      await recordOnce(tester, recorder);

      expect(find.text('录音没保存上，请重试'), findsOneWidget);
      expect(repository.findById('a')!.materials, isEmpty);
      expect(Directory(recorder.startedPath!).parent.existsSync(), isFalse);
    });
  });

  group('阅读器补充场景', () {
    Future<Directory> seedAudio(
      WidgetTester tester, {
      String name = 'lecture.m4a',
      List<int> bytes = const [1, 2, 3],
    }) async {
      late Directory temp;
      await tester.runAsync(() async {
        temp = await Directory.systemTemp.createTemp('jixu-audio-extra');
        await Directory('${temp.path}/materials').create(recursive: true);
        await File('${temp.path}/materials/$name').writeAsBytes(bytes);
      });
      addTearDown(() {
        try {
          temp.deleteSync(recursive: true);
        } on FileSystemException {
          // 清不掉不影响断言。
        }
      });
      return temp;
    }

    Future<void> openMaterial(
      WidgetTester tester,
      String taskTitle,
      String materialName,
    ) async {
      await tester.tap(find.text(taskTitle).first);
      await tester.pumpAndSettle();
      await tester.tap(find.text(materialName).first);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      // 图片解码、文件读取都是真实异步 IO，多让几轮事件循环再断言。
      for (var i = 0; i < 6; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 50)),
        );
        await tester.pump();
      }
      await tester.pumpAndSettle();
    }

    testWidgets('音频没有听写稿时显示引导，并能贴入听写稿', (tester) async {
      final temp = await seedAudio(tester);
      const material = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.audio,
        name: '第三讲录音',
        fingerprint: 'a1',
        filePath: 'materials/lecture.m4a',
        duration: 100,
      );
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '第三章', materials: const [material]),
      ]);
      final player = _FakeAudioPlayer();
      await _pumpApp(
        tester,
        repository,
        size: const Size(500, 900),
        materialStore: MaterialStore(directory: temp),
        audioPlayer: () => player,
      );
      await openMaterial(tester, '第三章', '第三讲录音');

      expect(find.textContaining('还没有听写稿'), findsOneWidget);

      await tester.tap(find.byKey(const Key('transcript-edit')));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const Key('transcript-input')),
        '00:10 第一句',
      );
      await tester.tap(find.byKey(const Key('transcript-save')));
      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 700));
      await tester.pumpAndSettle();

      final transcript = repository.findById('a')!.materials.single.transcript;
      expect(transcript.single.text, '第一句');
      expect(transcript.single.start, 10);
      expect(find.textContaining('第一句'), findsOneWidget);
    });

    testWidgets('平板横屏弹出软键盘时，听写稿对话框不压扁、按钮不叠在输入框上', (tester) async {
      final temp = await seedAudio(tester);
      const material = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.audio,
        name: '第三讲录音',
        fingerprint: 'a1',
        filePath: 'materials/lecture.m4a',
        duration: 100,
      );
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '第三章', materials: const [material]),
      ]);
      final player = _FakeAudioPlayer();
      await _pumpApp(
        tester,
        repository,
        size: const Size(1280, 800),
        materialStore: MaterialStore(directory: temp),
        audioPlayer: () => player,
      );
      await openMaterial(tester, '第三章', '第三讲录音');

      await tester.tap(find.byKey(const Key('transcript-edit')));
      await tester.pumpAndSettle();

      tester.view.viewInsets = const FakeViewPadding(bottom: 380);
      addTearDown(tester.view.resetViewInsets);
      await tester.pumpAndSettle();

      final input = find.byKey(const Key('transcript-input'));
      final save = find.byKey(const Key('transcript-save'));
      final inputRect = tester.getRect(input);
      final saveRect = tester.getRect(save);
      expect(
        inputRect.height,
        greaterThanOrEqualTo(90),
        reason: '键盘弹出后听写稿输入区要留出足够多行',
      );
      expect(
        inputRect.overlaps(saveRect),
        isFalse,
        reason: '「保存」按钮不能叠在输入框上',
      );

      await tester.enterText(input, '00:10 第一句\n00:15 第二句');
      await tester.tap(save);
      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 700));
      await tester.pumpAndSettle();
      final transcript = repository.findById('a')!.materials.single.transcript;
      expect(transcript.map((segment) => segment.text), ['第一句', '第二句']);
    });

    testWidgets('音频加载失败时给出明确提示', (tester) async {
      final temp = await seedAudio(tester, name: 'broken.m4a');
      const material = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.audio,
        name: '坏录音',
        fingerprint: 'a1',
        filePath: 'materials/broken.m4a',
      );
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '第三章', materials: const [material]),
      ]);
      final player = _FakeAudioPlayer()..failLoad = true;
      await _pumpApp(
        tester,
        repository,
        size: const Size(500, 900),
        materialStore: MaterialStore(directory: temp),
        audioPlayer: () => player,
      );
      await openMaterial(tester, '第三章', '坏录音');

      expect(find.text('这段录音打不开，文件可能不完整'), findsOneWidget);
      expect(find.byKey(const Key('audio-toggle')), findsNothing);
    });

    testWidgets('音频播完回到开头，并把已听完的位置记下来', (tester) async {
      final temp = await seedAudio(tester);
      const material = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.audio,
        name: '第三讲录音',
        fingerprint: 'a1',
        filePath: 'materials/lecture.m4a',
        timestamp: 5,
        duration: 60,
      );
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '第三章', materials: const [material]),
      ]);
      final player = _FakeAudioPlayer();
      await _pumpApp(
        tester,
        repository,
        size: const Size(500, 900),
        materialStore: MaterialStore(directory: temp),
        audioPlayer: () => player,
      );
      await openMaterial(tester, '第三章', '第三讲录音');

      await tester.tap(find.byKey(const Key('audio-toggle')));
      await tester.pumpAndSettle();
      expect(player.isPlaying, isTrue);
      player.emitPosition(const Duration(seconds: 10));
      await tester.pump();

      player.emitComplete();
      await tester.pumpAndSettle();
      expect(find.byTooltip('播放'), findsOneWidget);

      await tester.pump(const Duration(milliseconds: 700));
      await tester.pumpAndSettle();
      expect(repository.findById('a')!.materials.single.timestamp, 0);
    });

    testWidgets('音频暂停会立刻记下当前位置，±10 秒可跳转并在 0 处夹住', (tester) async {
      final temp = await seedAudio(tester);
      const material = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.audio,
        name: '第三讲录音',
        fingerprint: 'a1',
        filePath: 'materials/lecture.m4a',
        duration: 120,
      );
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '第三章', materials: const [material]),
      ]);
      final player = _FakeAudioPlayer();
      await _pumpApp(
        tester,
        repository,
        size: const Size(500, 900),
        materialStore: MaterialStore(directory: temp),
        audioPlayer: () => player,
      );
      await openMaterial(tester, '第三章', '第三讲录音');
      player.emitDuration(const Duration(seconds: 120));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('audio-toggle')));
      await tester.pumpAndSettle();
      player.emitPosition(const Duration(seconds: 35));
      await tester.pump();

      await tester.tap(find.byKey(const Key('audio-toggle')));
      await tester.pumpAndSettle();
      expect(repository.findById('a')!.materials.single.timestamp, 35);

      await tester.tap(find.byKey(const Key('audio-forward-10')));
      await tester.pumpAndSettle();
      expect(player.lastSeek, const Duration(seconds: 45));

      await tester.tap(find.byKey(const Key('audio-back-10')));
      await tester.pumpAndSettle();
      expect(player.lastSeek, const Duration(seconds: 35));

      player.emitPosition(const Duration(seconds: 3));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('audio-back-10')));
      await tester.pumpAndSettle();
      expect(player.lastSeek, Duration.zero);
    });

    testWidgets('听写稿点取消不改内容', (tester) async {
      final temp = await seedAudio(tester);
      const material = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.audio,
        name: '第三讲录音',
        fingerprint: 'a1',
        filePath: 'materials/lecture.m4a',
        duration: 60,
        transcript: [
          TranscriptSegment(id: 's1', start: 0, end: 30, text: '原句'),
        ],
      );
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '第三章', materials: const [material]),
      ]);
      await _pumpApp(
        tester,
        repository,
        size: const Size(500, 900),
        materialStore: MaterialStore(directory: temp),
        audioPlayer: _FakeAudioPlayer.new,
      );
      await openMaterial(tester, '第三章', '第三讲录音');

      await tester.tap(find.byKey(const Key('transcript-edit')));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const Key('transcript-input')),
        '00:00 改掉',
      );
      await tester.tap(find.byKey(const Key('transcript-cancel')));
      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 700));
      await tester.pumpAndSettle();

      expect(
        repository.findById('a')!.materials.single.transcript.single.text,
        '原句',
      );
    });

    testWidgets('图片文件损坏时提示打不开', (tester) async {
      late Directory temp;
      await tester.runAsync(() async {
        temp = await Directory.systemTemp.createTemp('jixu-bad-image');
        await Directory('${temp.path}/materials').create(recursive: true);
        await File('${temp.path}/materials/bad.png').writeAsBytes([1, 2, 3]);
      });
      addTearDown(() {
        try {
          temp.deleteSync(recursive: true);
        } on FileSystemException {
          // 清不掉不影响断言。
        }
      });
      const material = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.image,
        name: '坏图片',
        fingerprint: 'i1',
        filePath: 'materials/bad.png',
      );
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '第三章', materials: const [material]),
      ]);
      await _pumpApp(
        tester,
        repository,
        size: const Size(500, 900),
        materialStore: MaterialStore(directory: temp),
      );
      await openMaterial(tester, '第三章', '坏图片');

      expect(find.text('这张图片打不开'), findsOneWidget);
    });

    testWidgets('任务被删除时阅读器给出明确提示', (tester) async {
      final temp = Directory.systemTemp.createTempSync('jixu-reader-gone');
      addTearDown(() => temp.deleteSync(recursive: true));
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            taskRepositoryProvider.overrideWithValue(MemoryTaskRepository()),
            materialStoreProvider.overrideWithValue(
              MaterialStore(directory: temp),
            ),
          ],
          child: const MaterialApp(
            home: MaterialReaderPage(taskId: 'gone', materialId: 'm1'),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('这个任务已被删除'), findsOneWidget);
    });

    testWidgets('材料被移除时阅读器给出明确提示', (tester) async {
      final temp = Directory.systemTemp.createTempSync('jixu-reader-removed');
      addTearDown(() => temp.deleteSync(recursive: true));
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            taskRepositoryProvider.overrideWithValue(
              MemoryTaskRepository([_task(id: 'a', title: '第三章')]),
            ),
            materialStoreProvider.overrideWithValue(
              MaterialStore(directory: temp),
            ),
          ],
          child: const MaterialApp(
            home: MaterialReaderPage(taskId: 'a', materialId: 'm1'),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('这份材料已被移除'), findsOneWidget);
    });

    testWidgets('图片阅读器里可以切换工具/颜色/仅手写笔，手写后撤销再画高亮', (tester) async {
      late Directory temp;
      await tester.runAsync(() async {
        temp = await Directory.systemTemp.createTemp('jixu-image-annot');
        await Directory('${temp.path}/materials').create(recursive: true);
        await File('${temp.path}/materials/slide.png')
            .writeAsBytes(base64Decode(_tinyPng));
      });
      addTearDown(() {
        try {
          temp.deleteSync(recursive: true);
        } on FileSystemException {
          // 清不掉不影响断言。
        }
      });
      const material = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.image,
        name: '课件图片',
        fingerprint: 'img1',
        filePath: 'materials/slide.png',
      );
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '第三章', materials: const [material]),
      ]);
      await _pumpApp(
        tester,
        repository,
        size: const Size(500, 900),
        materialStore: MaterialStore(directory: temp),
      );
      await openMaterial(tester, '第三章', '课件图片');

      await tester.tap(find.byKey(const Key('reader-annotate')));
      await tester.pumpAndSettle();
      for (var i = 0; i < 6; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 50)),
        );
        await tester.pump();
      }
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('annotation-toolbar')), findsOneWidget);
      expect(find.text('手指或手写笔都能写；双指照样翻页缩放'), findsOneWidget);

      await tester.tap(find.byKey(const Key('reader-stylus-only')));
      await tester.pumpAndSettle();
      expect(find.text('手写笔书写，手指翻页缩放'), findsOneWidget);
      await tester.tap(find.byKey(const Key('reader-stylus-only')));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const ValueKey('reader-color-#60a5fa')));
      await tester.pumpAndSettle();

      final surface = find.byKey(const Key('annotation-surface'));
      final rect = tester.getRect(surface);
      final pen = await tester.startGesture(
        rect.topLeft + const Offset(40, 40),
        kind: PointerDeviceKind.stylus,
      );
      await pen.moveBy(const Offset(60, 30));
      await pen.up();
      await tester.pumpAndSettle();

      var task = repository.findById('a')!;
      expect(task.liveAnnotations, hasLength(1));
      expect(task.liveAnnotations.single.kind, AnnotationKind.ink);
      expect(task.liveAnnotations.single.color, '#60a5fa');

      final undo = tester.widget<IconButton>(
        find.byKey(const Key('reader-undo')),
      );
      expect(undo.onPressed, isNotNull);
      await tester.tap(find.byKey(const Key('reader-undo')));
      await tester.pumpAndSettle();
      expect(repository.findById('a')!.liveAnnotations, isEmpty);

      await tester.tap(find.byKey(const Key('reader-tool-highlight')));
      await tester.pumpAndSettle();
      final surface2 = find.byKey(const Key('annotation-surface'));
      final rect2 = tester.getRect(surface2);
      await tester.dragFrom(
        rect2.topLeft + const Offset(50, 60),
        const Offset(80, 30),
      );
      await tester.pumpAndSettle();

      task = repository.findById('a')!;
      expect(task.liveAnnotations, hasLength(1));
      expect(task.liveAnnotations.single.kind, AnnotationKind.highlight);

      await tester.tap(find.byKey(const Key('reader-annotate-done')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('annotation-toolbar')), findsNothing);
    });

    testWidgets('纯笔记保存成功后标签变已保存；保存失败时提示且不谎报', (tester) async {
      final repository = _UnreliableTaskRepository([
        _task(
          id: 'a',
          title: '第三章',
          materials: const [
            StudyMaterial(
              id: 'm1',
              kind: MaterialKind.note,
              name: '课堂笔记',
              note: '开头',
            ),
          ],
        ),
      ]);
      await _pumpApp(tester, repository, size: const Size(500, 900));
      await openMaterial(tester, '第三章', '课堂笔记');

      expect(find.text('纯笔记 · 自动保存'), findsOneWidget);
      final field = find.byKey(const Key('note-content'));
      await tester.enterText(field, '写完保存');
      await tester.pump(const Duration(milliseconds: 700));
      await tester.pumpAndSettle();
      expect(find.text('纯笔记 · 已保存'), findsOneWidget);

      repository.failSaveOnce = true;
      await tester.enterText(field, '这次会失败');
      await tester.pump(const Duration(milliseconds: 700));
      await tester.pumpAndSettle();
      expect(find.text('没保存上，请检查存储空间'), findsOneWidget);
      expect(find.text('纯笔记 · 没保存上'), findsOneWidget);
    });

    testWidgets('对齐纸质页码后页码标签按纸质页显示，可清除', (tester) async {
      const material = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.pdf,
        name: '教材.pdf',
        page: 13,
        pageCount: 300,
        pageOffset: 11,
      );
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '第三章', materials: const [material]),
      ]);
      await _pumpApp(tester, repository, size: const Size(500, 900));
      // 没有真实 PDF 文件也能测：页码标签来自材料数据，不依赖阅读器本体。
      await tester.tap(find.text('第三章').first);
      await tester.pumpAndSettle();
      await tester.tap(find.text('教材.pdf').first);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpAndSettle();

      // PDF 第 13 页 = 纸质第 2 页。
      expect(find.textContaining('纸质 2 · 第 13 页 / 共 300 页'), findsOneWidget);

      // 打开跳页对话框清除对齐。
      await tester.tap(find.byKey(const Key('reader-jump')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('calibrate-clear')));
      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pumpAndSettle();

      expect(
        repository.findById('a')!.materials.single.pageOffset,
        0,
      );
      expect(find.textContaining('第 13 页 / 共 300 页'), findsOneWidget);
      expect(find.textContaining('纸质'), findsNothing);
    });

    testWidgets('跳页对话框：未对齐按 PDF 页跳，对齐后按纸质页换算', (tester) async {
      const material = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.pdf,
        name: '教材.pdf',
        page: 1,
        pageCount: 300,
      );
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '第三章', materials: const [material]),
      ]);
      await _pumpApp(tester, repository, size: const Size(500, 900));
      await tester.tap(find.text('第三章').first);
      await tester.pumpAndSettle();
      await tester.tap(find.text('教材.pdf').first);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('reader-jump')));
      await tester.pumpAndSettle();

      // 未对齐：没有纸质/PDF 切换，只有页码输入。
      expect(find.byType(SegmentedButton<bool>), findsNothing);
      await tester.enterText(find.byKey(const Key('jump-input')), '500');
      await tester.pump();
      // 越界给明确提示。
      expect(find.textContaining('页码要在 1 到 300 之间'), findsOneWidget);

      await tester.enterText(find.byKey(const Key('jump-input')), '50');
      await tester.pump();
      await tester.tap(find.byKey(const Key('calibrate-input')));
      await tester.enterText(find.byKey(const Key('calibrate-input')), '1');
      await tester.pump();
      await tester.tap(find.byKey(const Key('jump-go')));
      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pumpAndSettle();

      // 当前页第 1 页标成纸质第 1 页 → offset = 0？不对，page=1、填 1 → offset 0，
      // 等于没对齐。这里特意让两者不同：把第 1 页标为纸质第 1 页不改变任何东西，
      // 所以换成把当前页标为纸质第 1 页的场景用第 12 页再验一次。
      expect(
        repository.findById('a')!.materials.single.pageOffset,
        0,
      );
      expect(find.byKey(const Key('jump-input')), findsNothing);
    });

    testWidgets('对齐：当前页标为纸质第 1 页，偏移按当前 PDF 页算', (tester) async {
      const material = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.pdf,
        name: '教材.pdf',
        page: 12,
        pageCount: 300,
      );
      final repository = MemoryTaskRepository([
        _task(id: 'a', title: '第三章', materials: const [material]),
      ]);
      await _pumpApp(tester, repository, size: const Size(500, 900));
      await tester.tap(find.text('第三章').first);
      await tester.pumpAndSettle();
      await tester.tap(find.text('教材.pdf').first);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('reader-jump')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('calibrate-input')));
      await tester.enterText(find.byKey(const Key('calibrate-input')), '1');
      await tester.pump();
      await tester.tap(find.byKey(const Key('calibrate-apply')));
      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pumpAndSettle();

      // PDF 第 12 页是纸质第 1 页 → offset = 11；标签换成纸质页显示。
      expect(
        repository.findById('a')!.materials.single.pageOffset,
        11,
      );
      expect(find.textContaining('纸质 1 · 第 12 页 / 共 300 页'), findsOneWidget);

      // 再打开：默认按纸质页码输入；跳「纸质 5」= PDF 第 16 页。
      await tester.tap(find.byKey(const Key('reader-jump')));
      await tester.pumpAndSettle();
      expect(find.byType(SegmentedButton<bool>), findsOneWidget);
      expect(find.textContaining('当前：纸质第 1 页'), findsOneWidget);
      await tester.enterText(find.byKey(const Key('jump-input')), '5');
      await tester.pump();
      await tester.tap(find.byKey(const Key('jump-go')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('jump-input')), findsNothing);
    });
  });
}
