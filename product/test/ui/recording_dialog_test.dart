import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/data/audio_recorder.dart';
import 'package:jixu_app/src/ui/recording_dialog.dart';
import 'package:material_ui/material_ui.dart';

class _FakeRecorder implements MaterialRecorder {
  _FakeRecorder({
    this.permission = true,
    this.permissionError,
    this.startError,
    this.stopError,
    this.cancelError,
    this.writeOnStart,
    this.permissionGate,
    this.startGate,
  });

  bool permission;
  Object? permissionError;
  Object? startError;
  Object? stopError;
  Object? cancelError;
  List<int>? writeOnStart;
  Completer<void>? permissionGate;
  Completer<void>? startGate;

  bool permissionAsked = false;
  bool started = false;
  bool stopped = false;
  bool cancelled = false;
  bool disposed = false;
  String? startedPath;

  @override
  Future<bool> hasPermission() async {
    permissionAsked = true;
    if (permissionGate != null) await permissionGate!.future;
    if (permissionError != null) throw permissionError!;
    return permission;
  }

  @override
  Future<void> start(String path) async {
    started = true;
    startedPath = path;
    if (startGate != null) await startGate!.future;
    if (startError != null) throw startError!;
    if (writeOnStart != null) {
      await File(path).writeAsBytes(writeOnStart!);
    }
  }

  @override
  Future<String?> stop() async {
    stopped = true;
    if (stopError != null) throw stopError!;
    return startedPath;
  }

  @override
  Future<void> cancel() async {
    cancelled = true;
    if (cancelError != null) throw cancelError!;
  }

  @override
  Future<void> dispose() async {
    disposed = true;
  }
}

class _Host {
  _Host(this.recorder);

  final MaterialRecorder recorder;
  RecordedAudio? result;
  bool closed = false;
}

Future<_Host> _openDialog(WidgetTester tester, _FakeRecorder recorder) async {
  final host = _Host(recorder);
  await tester.pumpWidget(
    MaterialApp(
      locale: const Locale('zh', 'CN'),
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      home: Scaffold(
        body: Builder(
          builder: (context) => TextButton(
            onPressed: () async {
              final result = await showRecordingDialog(
                context,
                recorder: recorder,
              );
              host.result = result;
              host.closed = true;
            },
            child: const Text('打开录音'),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('打开录音'));
  await tester.pump();
  return host;
}

/// 录音对话框里有真实的临时目录 IO，需要让出真实事件循环再 pump。
/// 录音中每秒都有计时 setState，这里不能 pumpAndSettle，否则永远等不到静止。
Future<void> _flushIo(WidgetTester tester) async {
  for (var i = 0; i < 4; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 30)),
    );
    await tester.pump();
  }
}

void main() {
  testWidgets('没有麦克风权限：说明原因、只留关闭按钮，关掉时释放录音器', (tester) async {
    final recorder = _FakeRecorder(permission: false);
    final host = await _openDialog(tester, recorder);
    await _flushIo(tester);

    expect(find.textContaining('没有麦克风权限'), findsOneWidget);
    expect(find.byKey(const Key('record-stop')), findsNothing);
    expect(find.text('关闭'), findsOneWidget);

    await tester.tap(find.byKey(const Key('record-cancel')));
    await tester.pumpAndSettle();
    expect(host.closed, isTrue);
    expect(host.result, isNull);
    expect(recorder.started, isFalse);
    expect(recorder.disposed, isTrue);
  });

  testWidgets('申请权限抛异常：给出设备暂时录不了的提示', (tester) async {
    final recorder = _FakeRecorder(permissionError: StateError('no mic'));
    final host = await _openDialog(tester, recorder);
    await _flushIo(tester);

    expect(find.text('这个设备暂时录不了音，检查一下麦克风。'), findsOneWidget);
    expect(find.byKey(const Key('record-stop')), findsNothing);
    await tester.tap(find.byKey(const Key('record-cancel')));
    await tester.pumpAndSettle();
    expect(host.closed, isTrue);
    expect(recorder.disposed, isTrue);
  });

  testWidgets('开始录音失败：给出设备暂时录不了的提示', (tester) async {
    final recorder = _FakeRecorder(startError: StateError('busy'));
    final host = await _openDialog(tester, recorder);
    await _flushIo(tester);

    expect(find.text('这个设备暂时录不了音，检查一下麦克风。'), findsOneWidget);
    expect(find.byKey(const Key('record-stop')), findsNothing);
    await tester.tap(find.byKey(const Key('record-cancel')));
    await tester.pumpAndSettle();
    expect(host.closed, isTrue);
  });

  testWidgets('正常录音：显示计时，停止后返回文件和时长并释放录音器', (tester) async {
    final recorder = _FakeRecorder(writeOnStart: [1, 2, 3, 4]);
    final host = await _openDialog(tester, recorder);
    await _flushIo(tester);

    expect(find.byKey(const Key('record-stop')), findsOneWidget);
    expect(find.text('00:00'), findsOneWidget);
    expect(find.text('正在录音，说完点「停止」。'), findsOneWidget);

    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 60)),
    );
    await tester.tap(find.byKey(const Key('record-stop')));
    await _flushIo(tester);
    await tester.pumpAndSettle();

    expect(host.closed, isTrue);
    final result = host.result;
    expect(result, isNotNull);
    expect(result!.file.existsSync(), isTrue);
    expect(result.file.readAsBytesSync(), [1, 2, 3, 4]);
    expect(result.duration, greaterThanOrEqualTo(Duration.zero));
    expect(recorder.stopped, isTrue);
    expect(recorder.disposed, isTrue);

    result.file.parent.deleteSync(recursive: true);
  });

  testWidgets('停止时没有文件：提示没有录到声音，还能再停一次或取消', (tester) async {
    final recorder = _FakeRecorder(); // 不写文件
    final host = await _openDialog(tester, recorder);
    await _flushIo(tester);

    await tester.tap(find.byKey(const Key('record-stop')));
    await _flushIo(tester);

    expect(host.closed, isFalse);
    expect(find.text('没有录到声音，检查一下麦克风。'), findsOneWidget);
    expect(find.text('关闭'), findsOneWidget);

    // 清理对话框创建的临时目录。
    final dir = Directory(recorder.startedPath!).parent;
    addTearDown(() {
      if (dir.existsSync()) dir.deleteSync(recursive: true);
    });

    await tester.tap(find.byKey(const Key('record-cancel')));
    await tester.pumpAndSettle();
    expect(host.closed, isTrue);
    expect(recorder.cancelled, isTrue);
  });

  testWidgets('停止时文件是空的：同样提示没有录到声音', (tester) async {
    final recorder = _FakeRecorder(writeOnStart: const []);
    final host = await _openDialog(tester, recorder);
    await _flushIo(tester);

    await tester.tap(find.byKey(const Key('record-stop')));
    await _flushIo(tester);

    expect(host.closed, isFalse);
    expect(find.text('没有录到声音，检查一下麦克风。'), findsOneWidget);
    final dir = Directory(recorder.startedPath!).parent;
    addTearDown(() {
      if (dir.existsSync()) dir.deleteSync(recursive: true);
    });
    await tester.tap(find.byKey(const Key('record-cancel')));
    await tester.pumpAndSettle();
  });

  testWidgets('停止时抛异常：提示录音没保存上，可再试', (tester) async {
    final recorder = _FakeRecorder(stopError: StateError('disk'));
    final host = await _openDialog(tester, recorder);
    await _flushIo(tester);
    final dir = Directory(recorder.startedPath!).parent;
    addTearDown(() {
      if (dir.existsSync()) dir.deleteSync(recursive: true);
    });

    await tester.tap(find.byKey(const Key('record-stop')));
    await tester.pumpAndSettle();

    expect(host.closed, isFalse);
    expect(find.text('录音没保存上，再试一次。'), findsOneWidget);
    await tester.tap(find.byKey(const Key('record-cancel')));
    await tester.pumpAndSettle();
    expect(host.closed, isTrue);
  });

  testWidgets('录音中取消：调用取消、关闭对话框、返回空', (tester) async {
    final recorder = _FakeRecorder(writeOnStart: [1]);
    final host = await _openDialog(tester, recorder);
    await _flushIo(tester);
    final dir = Directory(recorder.startedPath!).parent;
    addTearDown(() {
      if (dir.existsSync()) dir.deleteSync(recursive: true);
    });

    await tester.tap(find.byKey(const Key('record-cancel')));
    await tester.pumpAndSettle();

    expect(host.closed, isTrue);
    expect(host.result, isNull);
    expect(recorder.cancelled, isTrue);
    expect(recorder.disposed, isTrue);
  });

  testWidgets('取消失败也不卡住对话框', (tester) async {
    final recorder = _FakeRecorder(cancelError: StateError('busy'));
    final host = await _openDialog(tester, recorder);
    await _flushIo(tester);

    await tester.tap(find.byKey(const Key('record-cancel')));
    await tester.pumpAndSettle();

    expect(host.closed, isTrue);
    expect(recorder.cancelled, isTrue);
  });

  testWidgets('还在申请权限时关闭对话框：不再开始录音', (tester) async {
    final gate = Completer<void>();
    final recorder = _FakeRecorder(permissionGate: gate);
    final host = await _openDialog(tester, recorder);
    await tester.pump();

    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    await tester.tap(find.byKey(const Key('record-cancel')));
    await tester.pumpAndSettle();
    expect(host.closed, isTrue);
    expect(recorder.cancelled, isTrue);

    gate.complete();
    await tester.pumpAndSettle();
    expect(recorder.started, isFalse);
    expect(recorder.disposed, isTrue);
  });

  testWidgets('开始录音期间关闭对话框：恢复后主动取消这次录音', (tester) async {
    final gate = Completer<void>();
    final recorder = _FakeRecorder(startGate: gate);
    final host = await _openDialog(tester, recorder);
    // 等 _start 走到 recorder.start 并卡在门上。
    for (var i = 0; i < 6 && !recorder.started; i++) {
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 20)),
      );
      await tester.pump();
    }
    expect(recorder.started, isTrue);
    final dir = Directory(recorder.startedPath!).parent;
    addTearDown(() {
      if (dir.existsSync()) dir.deleteSync(recursive: true);
    });

    await tester.tap(find.byKey(const Key('record-cancel')));
    await tester.pumpAndSettle();
    expect(host.closed, isTrue);

    gate.complete();
    await _flushIo(tester);
    expect(recorder.cancelled, isTrue);
  });

  testWidgets('录音中取消：临时录音目录被清掉，不留垃圾', (tester) async {
    final recorder = _FakeRecorder(writeOnStart: [1, 2, 3]);
    final host = await _openDialog(tester, recorder);
    await _flushIo(tester);
    final dir = Directory(recorder.startedPath!).parent;
    expect(dir.existsSync(), isTrue);

    await tester.tap(find.byKey(const Key('record-cancel')));
    await tester.pumpAndSettle();

    expect(host.closed, isTrue);
    expect(host.result, isNull);
    expect(dir.existsSync(), isFalse, reason: '取消录音后临时目录应该被删掉');
  });

  testWidgets('系统返回键关掉录音对话框：同样清理临时目录', (tester) async {
    final recorder = _FakeRecorder(writeOnStart: [1, 2, 3]);
    final host = await _openDialog(tester, recorder);
    await _flushIo(tester);
    final dir = Directory(recorder.startedPath!).parent;
    expect(dir.existsSync(), isTrue);

    // 键盘/系统返回键走路由 pop，不经过「取消」按钮。
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();

    expect(host.closed, isTrue);
    expect(host.result, isNull);
    expect(recorder.disposed, isTrue);
    expect(dir.existsSync(), isFalse, reason: '返回键关闭后也不该留下临时录音');
  });

  testWidgets('停止成功后临时文件交给调用方，不会被对话框提前删掉', (tester) async {
    final recorder = _FakeRecorder(writeOnStart: [1, 2, 3]);
    final host = await _openDialog(tester, recorder);
    await _flushIo(tester);

    await tester.tap(find.byKey(const Key('record-stop')));
    await _flushIo(tester);
    await tester.pumpAndSettle();

    final result = host.result;
    expect(result, isNotNull);
    expect(result!.file.existsSync(), isTrue);
    expect(result.file.parent.existsSync(), isTrue);
    // 调用方（任务详情）负责在导入后删除，这里手动收尾。
    result.file.parent.deleteSync(recursive: true);
  });
}
