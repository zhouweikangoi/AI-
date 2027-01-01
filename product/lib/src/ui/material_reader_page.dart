import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pdfrx/pdfrx.dart';
import 'package:uuid/uuid.dart';

import '../data/audio_player.dart';
import '../data/image_scale.dart';
import '../data/pdf_source.dart';
import '../data/task_repository.dart';
import '../domain/task.dart';
import '../state/material_providers.dart';
import '../state/task_providers.dart';
import 'annotation_layer.dart';
import 'format.dart';
import 'icons.dart';
import 'motion.dart';
import 'transcript.dart';

/// 材料阅读器：翻页、听音频时把位置写回任务，下次从这儿直接继续。
class MaterialReaderPage extends ConsumerStatefulWidget {
  const MaterialReaderPage({
    super.key,
    required this.taskId,
    required this.materialId,
    this.initialPage,
  });

  final String taskId;
  final String materialId;

  /// 从某条批注跳进来时直接翻到那一页；为空则用材料自己的断点。
  final int? initialPage;

  @override
  ConsumerState<MaterialReaderPage> createState() => _MaterialReaderPageState();
}

class _MaterialReaderPageState extends ConsumerState<MaterialReaderPage>
    with WidgetsBindingObserver {
  static const _saveDebounce = Duration(milliseconds: 500);
  static const _noteDebounce = Duration(milliseconds: 600);
  static const _positionStep = Duration(seconds: 5);

  late final TaskRepository _repository;

  final ValueNotifier<String> _pageLabel = ValueNotifier('');
  final ValueNotifier<List<Annotation>> _annotations = ValueNotifier(const []);

  Task? _task;
  StudyMaterial? _material;
  File? _file;
  bool _loading = true;
  String? _error;
  bool _taskGone = false;

  /// 写库串行：页码、笔记、转写、标注都会改同一个任务，后写的不能盖掉先写的。
  Future<void> _writeChain = Future.value();

  Timer? _saveTimer;
  int? _pendingPage;
  double? _pendingSeconds;

  Timer? _noteTimer;
  String? _pendingNote;

  /// 当前停留的页；写批注、手写标注都落在这一页。
  int _currentPage = 1;

  /// 打开时停在哪一页、什么时候打开的，用来判断“只是看了一眼”而不记账。
  int? _openedPage;
  DateTime? _openedAt;
  bool _interacted = false;

  /// 直接画在页面上：平时只读，打开标注模式才吃手势。
  bool _annotating = false;
  AnnotationTool _annotTool = AnnotationTool.pen;
  String _annotColor = annotationColors.first;
  bool _stylusOnly = false;
  bool _stylusModeChosen = false;

  /// 页面覆盖层不随阅读器重建，标注状态只能靠这个通知它们。
  final ValueNotifier<AnnotationSettings> _annotationSettings = ValueNotifier(
    const AnnotationSettings(),
  );

  /// 这次进来做的标注操作，撤销只撤自己刚做的：
  /// `String` = 新画的标注 id（撤销=删除），`List<String>` = 擦掉的标注 id（撤销=恢复）。
  final List<Object> _undoActions = [];

  /// 底栏「撤销」的可用状态；单独用通知，落一笔不必重建整个阅读器。
  final ValueNotifier<bool> _canUndo = ValueNotifier(false);

  /// 翻页跳转用的控制器；阅读器重建（如读满 30 页原地重开）也保持不变。
  final PdfViewerController _pdfController = PdfViewerController();

  MaterialAudioPlayer? _player;
  final _audioSubs = <StreamSubscription<void>>[];
  final ValueNotifier<Duration> _position = ValueNotifier(Duration.zero);
  final ValueNotifier<Duration> _duration = ValueNotifier(Duration.zero);
  final ValueNotifier<bool> _playing = ValueNotifier(false);
  final ValueNotifier<int> _activeSegment = ValueNotifier(-1);
  Duration _lastQueued = Duration.zero;
  bool _audioFailed = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _repository = ref.read(taskRepositoryProvider);
    _load();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // 切后台、锁屏、被系统回收前都可能没机会走 dispose，先把位置落盘。
    if (state != AppLifecycleState.paused &&
        state != AppLifecycleState.inactive &&
        state != AppLifecycleState.hidden) {
      return;
    }
    if (_player != null) {
      _queuePosition(seconds: _position.value.inMilliseconds / 1000);
    }
    _queueQuietReading();
    _saveTimer?.cancel();
    _noteTimer?.cancel();
    unawaited(_flush());
    unawaited(_flushNote());
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_stylusModeChosen) return;
    _stylusModeChosen = true;
    // 平板上默认只认手写笔：手掌和手指不会留下笔画，还能翻页缩放。
    final touchPlatform =
        defaultTargetPlatform == TargetPlatform.android ||
        defaultTargetPlatform == TargetPlatform.iOS;
    _stylusOnly =
        touchPlatform && MediaQuery.sizeOf(context).shortestSide >= 600;
    _annotationSettings.value = _annotationSettings.value.copyWith(
      stylusOnly: _stylusOnly,
    );
  }

  void _setAnnotating(bool value) {
    setState(() => _annotating = value);
    _annotationSettings.value = _annotationSettings.value.copyWith(
      editing: value,
    );
  }

  void _setTool(AnnotationTool tool) {
    setState(() => _annotTool = tool);
    _annotationSettings.value = _annotationSettings.value.copyWith(tool: tool);
  }

  void _setAnnotationColor(String color) {
    setState(() => _annotColor = color);
    _annotationSettings.value = _annotationSettings.value.copyWith(
      color: color,
    );
  }

  void _setStylusOnly(bool value) {
    setState(() => _stylusOnly = value);
    _annotationSettings.value = _annotationSettings.value.copyWith(
      stylusOnly: value,
    );
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _saveTimer?.cancel();
    _queueQuietReading();
    _noteTimer?.cancel();
    _flushOnDispose();
    _disposeAudio();
    _pageLabel.dispose();
    _annotations.dispose();
    _annotationSettings.dispose();
    _canUndo.dispose();
    // PdfViewerController 没有 dispose，它只是个轻量的通知器。
    _position.dispose();
    _duration.dispose();
    _playing.dispose();
    _activeSegment.dispose();
    super.dispose();
  }

  void _disposeAudio() {
    for (final sub in _audioSubs) {
      unawaited(sub.cancel());
    }
    _audioSubs.clear();
    final player = _player;
    _player = null;
    if (player != null) unawaited(player.dispose());
  }

  /// 页面关掉也要落盘，否则读了半页、写了一半关掉就白做了。
  void _flushOnDispose() {
    final task = _task;
    if (task == null || _taskGone) return;
    final page = _pendingPage;
    final seconds = _pendingSeconds;
    final note = _pendingNote;
    _pendingPage = null;
    _pendingSeconds = null;
    _pendingNote = null;
    if (page == null && seconds == null && note == null) return;

    var next = task;
    final material = task.materialById(widget.materialId);
    if (material == null) return;
    if (page != null || seconds != null) {
      next = next.withReadingPosition(
        materialId: material.id,
        page: page,
        timestamp: seconds,
        now: DateTime.now().toUtc(),
        device: currentDeviceKind(),
      );
    }
    if (note != null && next.materialById(material.id)?.note != note) {
      final current = next.materialById(material.id)!;
      next = next.withMaterial(
        current.copyWith(note: note),
        now: DateTime.now().toUtc(),
      );
    }
    if (identical(next, task)) return;
    unawaited(_repository.save(next));
  }

  Future<void> _load() async {
    try {
      final tasks =
          ref.read(tasksProvider).value ?? await ref.read(tasksProvider.future);
      final task = _findTask(tasks);
      if (task == null) {
        _fail('这个任务已被删除');
        return;
      }
      final material = task.materialById(widget.materialId);
      if (material == null) {
        _fail('这份材料已被移除');
        return;
      }

      File? file;
      if (material.filePath != null) {
        final resolved = await ref
            .read(materialStoreProvider)
            .resolve(material.filePath!);
        if (await resolved.exists()) file = resolved;
      }
      if (!mounted) return;

      setState(() {
        _task = task;
        _material = material;
        _file = file;
        _loading = false;
        if (file == null && material.kind != MaterialKind.note) {
          _error = '材料文件找不到了，可能被系统清理了';
        }
      });
      _syncAnnotations();

      if (material.kind == MaterialKind.pdf) {
        final page = widget.initialPage ?? material.page ?? 1;
        _currentPage = page;
        _openedPage = page;
        _openedAt = DateTime.now();
        _updatePageLabel(page, material.pageCount);
        // 第一次打开、或从某条批注跳进来时，把断点移到这一页。
        // 从批注跳进来是明确的“我要读这页”，直接记账。
        if (widget.initialPage != null) {
          _interacted = true;
          _onPageChanged(page);
        } else if (material.page == null) {
          _onPageChanged(page);
        }
      } else if (material.kind == MaterialKind.note) {
        _pageLabel.value = '纯笔记 · 自动保存';
      } else if (material.kind == MaterialKind.audio && file != null) {
        await _setupAudio(material, file);
      }
    } catch (_) {
      _fail('材料读取失败');
    }
  }

  void _fail(String message) {
    if (!mounted) return;
    setState(() {
      _error = message;
      _loading = false;
    });
  }

  Task? _findTask(List<Task>? tasks) {
    for (final task in tasks ?? const <Task>[]) {
      if (task.id == widget.taskId) return task;
    }
    return null;
  }

  void _syncAnnotations() {
    final material = _material;
    if (material == null) {
      _annotations.value = const [];
      return;
    }
    _annotations.value = (_task?.liveAnnotations ?? const <Annotation>[])
        .where((annotation) => annotation.materialId == material.id)
        .toList(growable: false);
  }

  Future<void> _setupAudio(StudyMaterial material, File file) async {
    final player = ref.read(materialAudioPlayerProvider)();
    _player = player;
    final startAt = Duration(
      milliseconds: ((material.timestamp ?? 0) * 1000).round(),
    );
    _position.value = startAt;
    _lastQueued = startAt;

    _audioSubs.addAll([
      player.positionStream.listen(_onAudioTick),
      player.durationStream.listen(_onAudioDuration),
      player.playingStream.listen((playing) {
        if (_playing.value == playing) return;
        _playing.value = playing;
      }),
      player.completeStream.listen((_) {
        _playing.value = false;
        _position.value = Duration.zero;
        _activeSegment.value = -1;
        _queuePosition(seconds: 0);
      }),
    ]);

    try {
      await player.load(file.path, startAt: startAt);
    } catch (_) {
      if (!mounted) return;
      setState(() => _audioFailed = true);
      return;
    }
  }

  void _onAudioTick(Duration position) {
    _position.value = position;
    _updateActiveSegment(position);
    if (!_playing.value) return;
    // 播放中每 5 秒记一次，既不会频繁写库，关掉应用也不至于丢太多。
    if ((position - _lastQueued).inMilliseconds.abs() <
        _positionStep.inMilliseconds) {
      return;
    }
    _lastQueued = position;
    _queuePosition(seconds: position.inMilliseconds / 1000);
  }

  void _updateActiveSegment(Duration position) {
    final material = _material;
    if (material == null || material.transcript.isEmpty) return;
    final seconds = position.inMilliseconds / 1000;
    var active = -1;
    for (var index = 0; index < material.transcript.length; index++) {
      final segment = material.transcript[index];
      if (seconds >= segment.start && seconds < segment.end) {
        active = index;
        break;
      }
    }
    if (_activeSegment.value != active) _activeSegment.value = active;
  }

  void _onAudioDuration(Duration duration) {
    if (duration <= Duration.zero) return;
    if (_duration.value != duration) _duration.value = duration;
    final material = _material;
    if (material == null) return;
    final seconds = duration.inMilliseconds / 1000;
    if (((material.duration ?? 0) - seconds).abs() < 1) return;
    unawaited(
      _write((latest) {
        final current = latest.materialById(widget.materialId);
        if (current == null || ((current.duration ?? 0) - seconds).abs() < 1) {
          return latest;
        }
        return latest.withMaterial(
          current.copyWith(duration: seconds),
          now: DateTime.now().toUtc(),
        );
      }),
    );
  }

  int get _pageOffset => _material?.pageOffset ?? 0;

  void _updatePageLabel(int page, int? pageCount) {
    final physical = physicalPageOf(page, _pageOffset);
    final base = pageCount == null
        ? '第 $page 页'
        : '第 $page 页 / 共 $pageCount 页';
    final location = physical == null
        ? base
        : '纸质 $physical · $base';
    final material = _material;
    final count = material == null
        ? 0
        : _annotations.value.where((a) => a.page == page).length;
    _pageLabel.value = count == 0 ? location : '$location · $count 条批注';
  }

  /// 顶栏「跳转」：直达某页；扫描版教材可先把当前页对齐到纸质页码，
  /// 之后页码、跳转都按纸质页算，目录/封面这些不计页数的部分自动被忽略。
  Future<void> _showJumpDialog() async {
    final material = _material;
    if (material == null || material.kind != MaterialKind.pdf) return;
    final result = await showDialog<_JumpResult>(
      context: context,
      builder: (_) => _JumpDialog(
        currentPage: _currentPage,
        pageCount: material.pageCount ?? 1,
        offset: _pageOffset,
      ),
    );
    if (result == null || !mounted) return;

    if (result.clearOffset || result.calibratedPhysicalPage != null) {
      final physical = result.calibratedPhysicalPage;
      final newOffset = physical == null ? 0 : _currentPage - physical;
      await _write((latest) {
        final current = latest.materialById(material.id);
        if (current == null || current.pageOffset == newOffset) return latest;
        return latest.withMaterial(
          current.copyWith(pageOffset: newOffset),
          now: DateTime.now().toUtc(),
        );
      });
      if (!mounted) return;
      _updatePageLabel(_currentPage, _material?.pageCount);
    }

    final target = result.jumpPage;
    if (target != null) {
      try {
        await _pdfController.goToPage(pageNumber: target);
        _onPageChanged(target);
      } catch (_) {
        _showSnack('这一页跳不过去');
      }
    }
  }

  void _onPageChanged(int page) {
    final material = _material;
    if (material == null) return;
    _currentPage = page;
    _updatePageLabel(page, material.pageCount);
    // 打开时 pdfrx 会先回调一次初始页；这一下不算“读过”，别急着写断点。
    if (!_interacted && page == _openedPage) return;
    _interacted = true;
    _pendingPage = page;
    _saveTimer?.cancel();
    _saveTimer = Timer(_saveDebounce, _flush);
  }

  /// 停在同一页看了很久再离开也该记下；只停留 8 秒以内不记，避免噪音。
  void _queueQuietReading() {
    final material = _material;
    final openedAt = _openedAt;
    if (material == null ||
        material.kind != MaterialKind.pdf ||
        _interacted ||
        openedAt == null) {
      return;
    }
    if (DateTime.now().difference(openedAt) < const Duration(seconds: 8)) {
      return;
    }
    final anchor = _task?.progress.anchor;
    if (anchor?.materialId == material.id && anchor?.page == _currentPage) {
      return;
    }
    _pendingPage = _currentPage;
  }

  void _queuePosition({int? page, double? seconds}) {
    _pendingPage = page ?? _pendingPage;
    _pendingSeconds = seconds ?? _pendingSeconds;
    _saveTimer?.cancel();
    _saveTimer = Timer(_saveDebounce, _flush);
  }

  Future<void> _flush() async {
    final page = _pendingPage;
    final seconds = _pendingSeconds;
    _pendingPage = null;
    _pendingSeconds = null;
    if (page == null && seconds == null) return;

    await _write((latest) {
      final material = latest.materialById(widget.materialId);
      if (material == null) return latest;
      final pageSame = page == null || material.page == page;
      final secondsSame = seconds == null || material.timestamp == seconds;
      if (pageSame && secondsSame) return latest;
      return latest.withReadingPosition(
        materialId: material.id,
        page: page,
        timestamp: seconds,
        now: DateTime.now().toUtc(),
        device: currentDeviceKind(),
      );
    });
  }

  /// 所有写库都排成一队，读的是流里最新的那一版。
  Future<void> _write(Task Function(Task latest) change) {
    final previous = _writeChain;
    final completer = Completer<void>();
    _writeChain = completer.future;
    return previous.then((_) async {
      try {
        if (_taskGone) return;
        // 流里的值可能还没跟上自己刚写的那一版，落后就用本地这份。
        final streamed = _findTask(ref.read(tasksProvider).value);
        final local = _task;
        final latest =
            streamed == null ||
                (local != null && streamed.updatedAt.isBefore(local.updatedAt))
            ? local
            : streamed;
        if (latest == null) {
          _taskGone = true;
          return;
        }
        final next = change(latest);
        if (identical(next, latest)) return;
        await _repository.save(next);
        _task = next;
        _material = next.materialById(widget.materialId) ?? _material;
        _syncAnnotations();
      } catch (_) {
        if (mounted) _showSnack('没保存上，请检查存储空间');
      } finally {
        completer.complete();
      }
    });
  }

  void _onNoteChanged(String text) {
    _pendingNote = text;
    _noteTimer?.cancel();
    _noteTimer = Timer(_noteDebounce, _flushNote);
  }

  Future<void> _flushNote() async {
    final text = _pendingNote;
    _pendingNote = null;
    if (text == null) return;
    await _write((latest) {
      final material = latest.materialById(widget.materialId);
      if (material == null || material.note == text) return latest;
      return latest.withMaterial(
        material.copyWith(note: text),
        now: DateTime.now().toUtc(),
      );
    });
    if (mounted && _material?.kind == MaterialKind.note) {
      // 写库失败时 _material 还是旧内容，别显示「已保存」骗人。
      _pageLabel.value = _material?.note == text ? '纯笔记 · 已保存' : '纯笔记 · 没保存上';
    }
  }

  Future<void> _askAnnotation() async {
    final material = _material;
    if (material == null) return;
    final isPdf = material.kind == MaterialKind.pdf;
    final page = isPdf ? _currentPage : 1;
    final text = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      builder: (_) =>
          _AnnotationSheet(title: isPdf ? '给第 $page 页记一条批注' : '给这张材料记一条批注'),
    );
    if (text == null || !mounted) return;
    await _saveAnnotation(text, page);
  }

  /// 批注与阅读进度都会写进同一个任务：先让位置落盘，再追加批注。
  Future<void> _saveAnnotation(String text, int page) async {
    _saveTimer?.cancel();
    await _flush();
    if (!mounted) return;

    final material = _material;
    if (material == null) {
      _taskGone = true;
      return;
    }
    final now = DateTime.now().toUtc();
    final annotation = Annotation(
      id: const Uuid().v4(),
      materialId: material.id,
      page: page,
      kind: AnnotationKind.note,
      color: '#fcd34d',
      note: text,
      createdAt: now,
      updatedAt: now,
    );
    await _write(
      (latest) => latest.copyWith(
        annotations: [...latest.annotations, annotation],
        updatedAt: now,
      ),
    );
    if (!mounted) return;
    if (_material?.kind == MaterialKind.pdf) {
      _updatePageLabel(_currentPage, _material?.pageCount);
    }
    _showSnack('批注已记下');
  }

  /// 页面上画完一笔就落盘，撤销只回退这次进来做的操作。
  Future<void> _commitStroke(
    int page,
    AnnotationKind kind,
    String color,
    List<RectD> rects,
    List<OffsetD> points,
  ) async {
    final material = _material;
    if (material == null) return;
    final now = DateTime.now().toUtc();
    final annotation = Annotation(
      id: const Uuid().v4(),
      materialId: material.id,
      page: page,
      kind: kind,
      color: color,
      rects: rects,
      points: points,
      createdAt: now,
      updatedAt: now,
    );
    _undoActions.add(annotation.id);
    // 底栏的「撤销」要跟着可用起来；画面本身靠标注通知刷新。
    _canUndo.value = true;
    await _write(
      (latest) => latest.copyWith(
        annotations: [...latest.annotations, annotation],
        updatedAt: now,
      ),
    );
    if (!mounted) return;
    if (material.kind == MaterialKind.pdf) {
      _updatePageLabel(page, material.pageCount);
    }
  }

  /// 橡皮擦扫掉一批标注（整条删除，用墓碑标记）。一次手势一个撤销步骤。
  Future<void> _eraseAnnotations(int page, List<String> ids) async {
    if (ids.isEmpty) return;
    final now = DateTime.now().toUtc();
    _undoActions.add(List<String>.unmodifiable(ids));
    _canUndo.value = true;
    await _write(
      (latest) => latest.copyWith(
        annotations: [
          for (final annotation in latest.annotations)
            ids.contains(annotation.id)
                ? annotation.copyWith(deleted: true, updatedAt: now)
                : annotation,
        ],
        updatedAt: now,
      ),
    );
    if (!mounted) return;
    if (_material?.kind == MaterialKind.pdf) {
      _updatePageLabel(_currentPage, _material?.pageCount);
    }
  }

  Future<void> _undoLast() async {
    if (_undoActions.isEmpty) return;
    final action = _undoActions.removeLast();
    _canUndo.value = _undoActions.isNotEmpty;
    final now = DateTime.now().toUtc();
    await _write((latest) {
      // String：撤销一次新画 → 删掉它；List：撤销一次擦除 → 恢复这批标注。
      return latest.copyWith(
        annotations: [
          for (final annotation in latest.annotations)
            if (action is String && annotation.id == action)
              annotation.copyWith(deleted: true, updatedAt: now)
            else if (action is List<String> && action.contains(annotation.id))
              annotation.copyWith(deleted: false, updatedAt: now)
            else
              annotation,
        ],
        updatedAt: now,
      );
    });
    if (!mounted) return;
    if (_material?.kind == MaterialKind.pdf) {
      _updatePageLabel(_currentPage, _material?.pageCount);
    }
  }

  Future<void> _togglePlay() async {
    final player = _player;
    if (player == null) return;
    try {
      if (_playing.value) {
        await player.pause();
        _lastQueued = _position.value;
        _queuePosition(seconds: _position.value.inMilliseconds / 1000);
        await _flush();
      } else {
        await player.play();
      }
    } catch (_) {
      if (mounted) _showSnack('播放失败了');
    }
  }

  /// 跳到某一秒。拖进度条、点转写句、±10 秒都走这里。
  Future<void> _seekTo(double seconds, {bool autoplay = false}) async {
    final player = _player;
    if (player == null) return;
    final target = Duration(milliseconds: (seconds * 1000).round());
    try {
      await player.seek(target);
      _position.value = target;
      _updateActiveSegment(target);
      _lastQueued = target;
      _queuePosition(seconds: seconds);
      if (autoplay && !_playing.value) await player.play();
    } catch (_) {
      if (mounted) _showSnack('这段跳不过去');
    }
  }

  Future<void> _editTranscript() async {
    final material = _material;
    if (material == null) return;
    final text = await showDialog<String>(
      context: context,
      builder: (_) => _TranscriptDialog(initial: material.transcript),
    );
    if (text == null || !mounted) return;

    final segments = parseTranscript(text, duration: material.duration);
    await _write((latest) {
      final current = latest.materialById(widget.materialId);
      if (current == null) return latest;
      return latest.withMaterial(
        current.copyWith(transcript: segments),
        now: DateTime.now().toUtc(),
      );
    });
    if (!mounted) return;
    // _write 只更新字段不触发重建，这里要主动刷新，否则页面上还是旧听写稿。
    setState(() {});
    _updateActiveSegment(_position.value);
    _showSnack(segments.isEmpty ? '听写稿已清空' : '听写稿已保存 ${segments.length} 句');
  }

  void _showSnack(String message) {
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(message)));
  }

  @override
  Widget build(BuildContext context) {
    // 只同步字段、不重建阅读器：PdfViewer 重建会重新打开文档。
    ref.listen(tasksProvider, (_, next) {
      final task = _findTask(next.value);
      if (task == null) {
        _taskGone = true;
        return;
      }
      _task = task;
      _material = task.materialById(widget.materialId) ?? _material;
      _syncAnnotations();
      if (_material?.kind == MaterialKind.pdf) {
        _updatePageLabel(_currentPage, _material?.pageCount);
      }
    });

    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final material = _material;
    // 标题和页码两行；字体放大后把工具栏一起加高，别让第二行被裁掉。
    final scaler = MediaQuery.textScalerOf(context);
    final toolbarHeight = (scaler.scale(14) * 1.3 + scaler.scale(11) * 1.3 + 12)
        .clamp(56.0, 120.0);

    return Scaffold(
      appBar: AppBar(
        toolbarHeight: toolbarHeight,
        titleSpacing: 0,
        title: Row(
          children: [
            Container(
              width: 30,
              height: 30,
              margin: const EdgeInsets.only(right: 10),
              decoration: BoxDecoration(
                color: scheme.primary.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(9),
              ),
              child: JixuIcon(
                _kindIcon(material?.kind),
                size: 17,
                color: scheme.primary,
                strokeWidth: 2.0,
              ),
            ),
            Expanded(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    material?.name ?? '材料',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: theme.textTheme.titleSmall?.copyWith(
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  ValueListenableBuilder<String>(
                    valueListenable: _pageLabel,
                    builder: (context, text, _) {
                      if (text.isEmpty) return const SizedBox.shrink();
                      return Text(
                        text,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.labelSmall?.copyWith(
                          color: scheme.onSurfaceVariant,
                        ),
                      );
                    },
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          if (material?.kind == MaterialKind.pdf)
            IconButton(
              key: const Key('reader-jump'),
              onPressed: _showJumpDialog,
              icon: JixuIcon(
                JixuGlyph.pageJump,
                size: 22,
                color: scheme.onSurfaceVariant,
              ),
              tooltip: '跳转到某一页 / 对齐纸质页码',
            ),
          if (_canAnnotate)
            IconButton(
              key: const Key('reader-add-annotation'),
              onPressed: _askAnnotation,
              icon: JixuIcon(
                JixuGlyph.editNote,
                size: 22,
                color: scheme.onSurfaceVariant,
              ),
              tooltip: '记一条文字批注',
            ),
          if (_canAnnotate)
            IconButton(
              key: const Key('reader-annotate'),
              onPressed: () => _setAnnotating(!_annotating),
              icon: AnimatedSwitcher(
                duration: JixuMotion.of(context, JixuMotion.quick),
                transitionBuilder: (child, animation) => ScaleTransition(
                  scale: animation,
                  child: FadeTransition(opacity: animation, child: child),
                ),
                child: JixuIcon(
                  _annotating ? JixuGlyph.check : JixuGlyph.pen,
                  key: ValueKey(_annotating),
                  size: 22,
                  color: _annotating
                      ? scheme.onSecondaryContainer
                      : scheme.onSurfaceVariant,
                  strokeWidth: 2.0,
                ),
              ),
              tooltip: _annotating ? '结束标注' : '在页面上手写 / 高亮',
              style: _annotating
                  ? IconButton.styleFrom(
                      backgroundColor: scheme.secondaryContainer,
                      foregroundColor: scheme.onSecondaryContainer,
                    )
                  : null,
            ),
        ],
      ),
      body: _buildBody(context),
      bottomNavigationBar: AnimatedSwitcher(
        duration: JixuMotion.of(context, JixuMotion.normal),
        transitionBuilder: (child, animation) => SizeTransition(
          sizeFactor: animation,
          alignment: Alignment.topCenter,
          child: FadeTransition(opacity: animation, child: child),
        ),
        child: _annotating && _canAnnotate
            ? ValueListenableBuilder<bool>(
                key: const ValueKey('annotation-toolbar'),
                valueListenable: _canUndo,
                builder: (context, canUndo, _) => _AnnotationToolbar(
                  tool: _annotTool,
                  color: _annotColor,
                  stylusOnly: _stylusOnly,
                  canUndo: canUndo,
                  onTool: _setTool,
                  onColor: _setAnnotationColor,
                  onStylusOnly: _setStylusOnly,
                  onUndo: _undoLast,
                  onDone: () => _setAnnotating(false),
                ),
              )
            : const SizedBox.shrink(key: ValueKey('annotation-toolbar-empty')),
      ),
    );
  }

  static JixuGlyph _kindIcon(MaterialKind? kind) => switch (kind) {
    MaterialKind.pdf => JixuGlyph.pdf,
    MaterialKind.image => JixuGlyph.image,
    MaterialKind.audio => JixuGlyph.audio,
    MaterialKind.note => JixuGlyph.note,
    null => JixuGlyph.brokenPage,
  };

  bool get _canAnnotate {
    final material = _material;
    if (material == null || _file == null) return false;
    return material.kind == MaterialKind.pdf ||
        material.kind == MaterialKind.image;
  }

  Widget _buildBody(BuildContext context) {
    if (_loading) {
      return const Center(child: CircularProgressIndicator());
    }
    final error = _error;
    if (error != null) {
      return _ReaderMessage(icon: JixuGlyph.brokenPage, message: error);
    }

    final material = _material;
    if (material == null) {
      return const _ReaderMessage(
        icon: JixuGlyph.brokenPage,
        message: '这份材料已经不在了',
      );
    }

    switch (material.kind) {
      case MaterialKind.note:
        return _NoteBody(
          key: ValueKey('note-${material.id}'),
          initial: material.note,
          onChanged: _onNoteChanged,
        );
      case MaterialKind.audio:
        if (_audioFailed) {
          return const _ReaderMessage(
            icon: JixuGlyph.audio,
            message: '这段录音打不开，文件可能不完整',
          );
        }
        return _buildAudioBody(material);
      case MaterialKind.pdf:
        final file = _file;
        if (file == null) {
          return const _ReaderMessage(
            icon: JixuGlyph.brokenPage,
            message: '材料文件找不到了',
          );
        }
        return _PdfBody(
          file: file,
          initialPage: widget.initialPage ?? material.page ?? 1,
          annotations: _annotations,
          settings: _annotationSettings,
          onCommit: _commitStroke,
          onErase: _eraseAnnotations,
          onPageChanged: _onPageChanged,
          controller: _pdfController,
        );
      case MaterialKind.image:
        final file = _file;
        if (file == null) {
          return const _ReaderMessage(
            icon: JixuGlyph.brokenPage,
            message: '材料文件找不到了',
          );
        }
        return _ImageBody(
          file: file,
          annotations: _annotations,
          settings: _annotationSettings,
          onCommit: _commitStroke,
          onErase: _eraseAnnotations,
        );
    }
  }

  Widget _buildAudioBody(StudyMaterial material) {
    final segments = material.transcript;
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Column(
      children: [
        Expanded(
          child: segments.isEmpty
              ? Center(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 32),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Container(
                          width: 64,
                          height: 64,
                          decoration: BoxDecoration(
                            color: scheme.surfaceContainerHighest.withValues(
                              alpha: 0.5,
                            ),
                            shape: BoxShape.circle,
                          ),
                          child: JixuIcon(
                            JixuGlyph.transcript,
                            size: 28,
                            color: scheme.onSurfaceVariant,
                          ),
                        ),
                        const SizedBox(height: 16),
                        Text(
                          '还没有听写稿。可以先听，听到重点时记一条批注；'
                          '有听写稿或字幕的话，点下面的「听写稿」贴进来，每句都能跳回去重听。',
                          textAlign: TextAlign.center,
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: scheme.onSurfaceVariant,
                            height: 1.6,
                          ),
                        ),
                      ],
                    ),
                  ),
                )
              : ValueListenableBuilder<int>(
                  valueListenable: _activeSegment,
                  builder: (context, active, _) => ListView.builder(
                    padding: const EdgeInsets.fromLTRB(8, 8, 8, 8),
                    itemCount: segments.length,
                    itemBuilder: (context, index) {
                      final segment = segments[index];
                      final isActive = index == active;
                      return Padding(
                        key: ValueKey('transcript-${segment.id}'),
                        padding: const EdgeInsets.only(bottom: 2),
                        child: AnimatedContainer(
                          duration: JixuMotion.of(context, JixuMotion.quick),
                          curve: Curves.easeOutCubic,
                          decoration: BoxDecoration(
                            color: isActive
                                ? scheme.primary.withValues(alpha: 0.1)
                                : Colors.transparent,
                            borderRadius: BorderRadius.circular(12),
                          ),
                          child: InkWell(
                            borderRadius: BorderRadius.circular(12),
                            onTap: () => _seekTo(segment.start, autoplay: true),
                            child: Padding(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 10,
                                vertical: 10,
                              ),
                              child: Row(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Container(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 7,
                                      vertical: 2,
                                    ),
                                    decoration: BoxDecoration(
                                      color: isActive
                                          ? scheme.primary
                                          : scheme.surfaceContainerHighest,
                                      borderRadius: BorderRadius.circular(6),
                                    ),
                                    child: Text(
                                      formatClock(segment.start),
                                      style: theme.textTheme.labelSmall
                                          ?.copyWith(
                                            color: isActive
                                                ? scheme.onPrimary
                                                : scheme.onSurfaceVariant,
                                            fontWeight: FontWeight.w600,
                                          ),
                                    ),
                                  ),
                                  const SizedBox(width: 10),
                                  Expanded(
                                    child: Text(
                                      segment.text,
                                      style: theme.textTheme.bodyMedium
                                          ?.copyWith(
                                            color: isActive
                                                ? scheme.onSurface
                                                : scheme.onSurfaceVariant,
                                            height: 1.4,
                                          ),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      );
                    },
                  ),
                ),
        ),
        _AudioControls(
          position: _position,
          duration: _duration,
          playing: _playing,
          onToggle: _togglePlay,
          onSeek: (duration) => _seekTo(duration.inMilliseconds / 1000),
          onEditTranscript: _editTranscript,
        ),
      ],
    );
  }
}

class _PdfBody extends StatefulWidget {
  const _PdfBody({
    required this.file,
    required this.initialPage,
    required this.annotations,
    required this.settings,
    required this.onCommit,
    required this.onPageChanged,
    this.onErase,
    this.controller,
  });

  final File file;
  final int initialPage;
  final ValueListenable<List<Annotation>> annotations;
  final ValueListenable<AnnotationSettings> settings;
  final AnnotationCommit onCommit;
  final AnnotationErase? onErase;
  final ValueChanged<int> onPageChanged;

  /// 由阅读器页持有：顶栏「跳转」要通过它直达某页；阅读器重建时不变。
  final PdfViewerController? controller;

  @override
  State<_PdfBody> createState() => _PdfBodyState();
}

class _PdfBodyState extends State<_PdfBody> {
  /// 页图缓存预算：一页扫描图的位图约 8MB，默认不设预算时要等整本缓存
  /// 超出 100MB 才淘汰；显式预算让翻页时更早释放旧页图片。
  static const _imageBudgetBytes = 48 * 1024 * 1024;

  /// PDFium 会把每页解析出来的对象缓存在文档里，只有关闭文档才释放；扫描版
  /// 每读一页约多占 10MB。连续读过这么多页并停手后，在当前页原地重开一次
  /// 文档，把峰值压住，避免读完整本 775 页的书时内存一路涨到 OOM。
  static const _pagesBeforeReopen = 30;
  static const _reopenIdleDelay = Duration(milliseconds: 600);

  final PdfImageCacheBudget _imageBudget = PdfImageCacheBudget(
    maximumBytes: _imageBudgetBytes,
  );
  final Set<int> _visitedPages = <int>{};
  Timer? _reopenTimer;
  PdfDocumentRef? _documentRef;
  bool _broken = false;
  int _generation = 0;
  late int _startPage;
  late int _currentPage;

  @override
  void initState() {
    super.initState();
    _startPage = widget.initialPage;
    _currentPage = widget.initialPage;
    _open();
  }

  @override
  void didUpdateWidget(covariant _PdfBody oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.file.path != widget.file.path) {
      _reopenTimer?.cancel();
      _reopenTimer = null;
      _generation = 0;
      _startPage = widget.initialPage;
      _currentPage = widget.initialPage;
      _visitedPages.clear();
      _open();
    }
  }

  @override
  void dispose() {
    _reopenTimer?.cancel();
    _imageBudget.dispose();
    super.dispose();
  }

  /// 按需读取文件而不是把整份 PDF 读进原生内存：530MB 的扫描版讲义走
  /// `PdfViewer.file` 会让 Native Heap 常驻多出 ~530MB，换成自定义文件访问后
  /// 只保留当前渲染页需要的块。
  void _open() {
    try {
      _documentRef = LocalPdfFile(
        widget.file,
      ).toDocumentRef(generation: _generation);
      _broken = false;
    } on FileSystemException {
      _documentRef = null;
      _broken = true;
    }
  }

  void _handlePageChanged(int page) {
    widget.onPageChanged(page);
    _currentPage = page;
    _visitedPages.add(page);
    _reopenTimer?.cancel();
    if (_visitedPages.length >= _pagesBeforeReopen) {
      _reopenTimer = Timer(_reopenIdleDelay, _reopenDocument);
    }
  }

  /// 停手后在新文档里从当前页继续，旧文档随旧 PdfViewer 一起释放，PDFium 的
  /// 文档级缓存也随之归还；当前页之后仍可正常向后翻。
  void _reopenDocument() {
    _reopenTimer = null;
    if (!mounted) return;
    setState(() {
      _generation++;
      _startPage = _currentPage;
      _visitedPages
        ..clear()
        ..add(_currentPage);
      _open();
    });
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final documentRef = _documentRef;
    if (_broken || documentRef == null) {
      return const _ReaderMessage(
        icon: JixuGlyph.brokenPage,
        message: '这个 PDF 打不开，文件可能已损坏',
      );
    }
    return PdfViewer(
      documentRef,
      key: ValueKey('pdf-${widget.file.path}-$_generation'),
      controller: widget.controller,
      initialPageNumber: _startPage,
      params: PdfViewerParams(
        backgroundColor: scheme.surfaceContainerHigh,
        // 只在页面进入可视区域时才测量尺寸/渲染：默认打开时要把 775 页全部
        // 量一遍（FPDF_LoadPage × 775），扫描版大书会因此多占几百 MB 原生内存。
        behaviorControlParams: const PdfViewerBehaviorControlParams(
          loadPageDimensionsOnDemand: true,
        ),
        imageCacheBudget: _imageBudget,
        maxImageBytesCachedOnMemory: _imageBudgetBytes,
        pageDropShadow: const BoxShadow(
          color: Color(0x26000000),
          blurRadius: 14,
          spreadRadius: 0,
          offset: Offset(0, 3),
        ),
        onPageChanged: (page) {
          if (page != null) _handlePageChanged(page);
        },
        // 标注直接画在页面上：平时只读，标注模式下才吃手写笔。
        pageOverlaysBuilder: (context, pageRect, page) => [
          Positioned.fill(
            child: AnnotationSurface(
              annotations: widget.annotations,
              page: page.pageNumber,
              settings: widget.settings,
              onCommit: widget.onCommit,
              onErase: widget.onErase,
            ),
          ),
        ],
        loadingBannerBuilder: (context, bytesDownloaded, totalBytes) =>
            const Center(child: CircularProgressIndicator()),
        errorBannerBuilder: (context, error, stackTrace, documentRef) =>
            const _ReaderMessage(
              icon: JixuGlyph.brokenPage,
              message: '这个 PDF 打不开，文件可能已损坏',
            ),
      ),
    );
  }
}

class _ImageBody extends StatefulWidget {
  const _ImageBody({
    required this.file,
    required this.annotations,
    required this.settings,
    required this.onCommit,
    this.onErase,
  });

  final File file;
  final ValueListenable<List<Annotation>> annotations;
  final ValueListenable<AnnotationSettings> settings;
  final AnnotationCommit onCommit;
  final AnnotationErase? onErase;

  @override
  State<_ImageBody> createState() => _ImageBodyState();
}

class _ImageBodyState extends State<_ImageBody> {
  late final ImageProvider _provider;
  ImageStream? _stream;
  ImageStreamListener? _listener;
  double? _aspectRatio;
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    // 超大图在解码阶段就降采样，避免整张位图（1 亿像素 ≈ 432MB）被解进内存。
    _provider = materialImageProvider(widget.file);
    _resolve();
  }

  @override
  void dispose() {
    _detach();
    super.dispose();
  }

  /// 监听只能解绑一次：成功/失败回调里已经解绑过的话，dispose 再解绑
  /// 会撞上「流已释放」的错误（图片损坏时重建界面就会走到这条路径）。
  void _detach() {
    final listener = _listener;
    if (listener == null) return;
    _listener = null;
    _stream?.removeListener(listener);
  }

  /// 先拿到图片宽高，才能把标注叠在图片本身上，而不是叠在黑边上。
  void _resolve() {
    final stream = _provider.resolve(const ImageConfiguration());
    late final ImageStreamListener listener;
    listener = ImageStreamListener(
      (info, _) {
        _detach();
        if (!mounted) return;
        setState(() {
          _aspectRatio = info.image.width / info.image.height;
        });
      },
      onError: (error, stackTrace) {
        _detach();
        if (!mounted) return;
        setState(() => _failed = true);
      },
    );
    _stream = stream;
    _listener = listener;
    stream.addListener(listener);
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    if (_failed) {
      return const _ReaderMessage(
        icon: JixuGlyph.brokenPage,
        message: '这张图片打不开',
      );
    }
    final ratio = _aspectRatio;
    return Container(
      color: scheme.surfaceContainerHigh,
      child: InteractiveViewer(
        maxScale: 6,
        child: Center(
          child: ratio == null
              // 还没量出宽高时先把图放出来，别用一个转圈挡住内容。
              ? Image(
                  image: _provider,
                  fit: BoxFit.contain,
                  errorBuilder: (context, error, stackTrace) =>
                      const _ReaderMessage(
                        icon: JixuGlyph.brokenPage,
                        message: '这张图片打不开',
                      ),
                )
              : AspectRatio(
                  aspectRatio: ratio,
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      Image(
                        image: _provider,
                        fit: BoxFit.fill,
                        errorBuilder: (context, error, stackTrace) =>
                            const _ReaderMessage(
                              icon: JixuGlyph.brokenPage,
                              message: '这张图片打不开',
                            ),
                      ),
                      AnnotationSurface(
                        annotations: widget.annotations,
                        page: 1,
                        settings: widget.settings,
                        onCommit: widget.onCommit,
                        onErase: widget.onErase,
                      ),
                    ],
                  ),
                ),
        ),
      ),
    );
  }
}

/// 纯笔记：正文直接在这里写，停手 600ms 自动落盘。
class _NoteBody extends StatefulWidget {
  const _NoteBody({super.key, required this.initial, required this.onChanged});

  final String initial;
  final ValueChanged<String> onChanged;

  @override
  State<_NoteBody> createState() => _NoteBodyState();
}

class _NoteBodyState extends State<_NoteBody> {
  late final TextEditingController _controller = TextEditingController(
    text: widget.initial,
  );

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 760),
          child: TextField(
            key: const Key('note-content'),
            controller: _controller,
            maxLines: null,
            expands: true,
            textAlignVertical: TextAlignVertical.top,
            keyboardType: TextInputType.multiline,
            style: theme.textTheme.bodyLarge?.copyWith(height: 1.7),
            decoration: const InputDecoration(
              hintText: '写点什么：这节课的提纲、老师强调的点、自己的疑问…',
              border: InputBorder.none,
              filled: false,
              contentPadding: EdgeInsets.zero,
            ),
            onChanged: widget.onChanged,
          ),
        ),
      ),
    );
  }
}

class _AudioControls extends StatefulWidget {
  const _AudioControls({
    required this.position,
    required this.duration,
    required this.playing,
    required this.onToggle,
    required this.onSeek,
    required this.onEditTranscript,
  });

  final ValueNotifier<Duration> position;
  final ValueNotifier<Duration> duration;
  final ValueNotifier<bool> playing;
  final VoidCallback onToggle;
  final ValueChanged<Duration> onSeek;
  final VoidCallback onEditTranscript;

  @override
  State<_AudioControls> createState() => _AudioControlsState();
}

class _AudioControlsState extends State<_AudioControls> {
  /// 拖动进度条时先本地预览，松手才真的跳，避免一路 seek 卡顿。
  double? _drag;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Material(
      color: scheme.surfaceContainerHigh,
      elevation: 6,
      shadowColor: Colors.black26,
      borderRadius: const BorderRadius.vertical(top: Radius.circular(20)),
      clipBehavior: Clip.antiAlias,
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
          child: ValueListenableBuilder<Duration>(
            valueListenable: widget.duration,
            builder: (context, total, _) => ValueListenableBuilder<Duration>(
              valueListenable: widget.position,
              builder: (context, current, _) {
                final max = total.inMilliseconds.toDouble();
                final value = (_drag ?? current.inMilliseconds.toDouble())
                    .clamp(0.0, max > 0 ? max : 0.0);
                return Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Row(
                      children: [
                        Text(
                          formatClock((_drag ?? value) / 1000),
                          style: theme.textTheme.labelSmall?.copyWith(
                            color: scheme.onSurfaceVariant,
                          ),
                        ),
                        Expanded(
                          child: Slider(
                            key: const Key('audio-progress'),
                            value: max > 0 ? value : 0,
                            max: max > 0 ? max : 1,
                            onChanged: max > 0
                                ? (next) => setState(() => _drag = next)
                                : null,
                            onChangeEnd: max > 0
                                ? (next) {
                                    setState(() => _drag = null);
                                    widget.onSeek(
                                      Duration(milliseconds: next.round()),
                                    );
                                  }
                                : null,
                          ),
                        ),
                        Text(
                          formatClock(total.inMilliseconds / 1000),
                          style: theme.textTheme.labelSmall?.copyWith(
                            color: scheme.onSurfaceVariant,
                          ),
                        ),
                      ],
                    ),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        IconButton(
                          key: const Key('audio-back-10'),
                          onPressed: () => widget.onSeek(
                            Duration(
                              milliseconds: (value - 10000)
                                  .clamp(0, max)
                                  .round(),
                            ),
                          ),
                          icon: JixuIcon(
                            JixuGlyph.back10,
                            size: 22,
                            color: scheme.onSurfaceVariant,
                          ),
                          tooltip: '后退 10 秒',
                        ),
                        ValueListenableBuilder<bool>(
                          valueListenable: widget.playing,
                          builder: (context, isPlaying, _) => IconButton.filled(
                            key: const Key('audio-toggle'),
                            onPressed: widget.onToggle,
                            iconSize: 30,
                            style: IconButton.styleFrom(
                              minimumSize: const Size(56, 56),
                              maximumSize: const Size(56, 56),
                              backgroundColor: scheme.primary,
                              foregroundColor: scheme.onPrimary,
                            ),
                            icon: AnimatedSwitcher(
                              duration: JixuMotion.of(
                                context,
                                JixuMotion.quick,
                              ),
                              transitionBuilder: (child, animation) =>
                                  ScaleTransition(
                                    scale: animation,
                                    child: child,
                                  ),
                              child: JixuIcon(
                                isPlaying ? JixuGlyph.pause : JixuGlyph.play,
                                key: ValueKey(isPlaying),
                                size: 24,
                                color: scheme.onPrimary,
                              ),
                            ),
                            tooltip: isPlaying ? '暂停' : '播放',
                          ),
                        ),
                        IconButton(
                          key: const Key('audio-forward-10'),
                          onPressed: () => widget.onSeek(
                            Duration(
                              milliseconds: (value + 10000)
                                  .clamp(0, max)
                                  .round(),
                            ),
                          ),
                          icon: JixuIcon(
                            JixuGlyph.forward10,
                            size: 22,
                            color: scheme.onSurfaceVariant,
                          ),
                          tooltip: '前进 10 秒',
                        ),
                        Expanded(
                          child: Align(
                            alignment: Alignment.centerRight,
                            child: TextButton.icon(
                              key: const Key('transcript-edit'),
                              onPressed: widget.onEditTranscript,
                              style: TextButton.styleFrom(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 8,
                                ),
                                minimumSize: const Size(0, 40),
                                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                              ),
                              icon: JixuIcon(JixuGlyph.transcript, size: 18),
                              label: const Text(
                                '听写稿',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                );
              },
            ),
          ),
        ),
      ),
    );
  }
}

/// 记批注的底部面板：只收一段文字，保存后由阅读器追加到任务。
class _AnnotationSheet extends StatefulWidget {
  const _AnnotationSheet({required this.title});

  final String title;

  @override
  State<_AnnotationSheet> createState() => _AnnotationSheetState();
}

class _AnnotationSheetState extends State<_AnnotationSheet> {
  final _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final text = _controller.text.trim();
    return Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        20,
        20,
        20 + MediaQuery.viewInsetsOf(context).bottom,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              JixuIcon(
                JixuGlyph.editNote,
                size: 20,
                color: theme.colorScheme.primary,
                strokeWidth: 2.0,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(widget.title, style: theme.textTheme.titleMedium),
              ),
            ],
          ),
          const SizedBox(height: 12),
          TextField(
            key: const Key('annotation-input'),
            controller: _controller,
            autofocus: true,
            minLines: 3,
            maxLines: 6,
            decoration: const InputDecoration(hintText: '写点什么，下次翻到这页就能看到'),
            onChanged: (_) => setState(() {}),
          ),
          const SizedBox(height: 12),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              TextButton(
                key: const Key('annotation-cancel'),
                onPressed: () => Navigator.of(context).pop(),
                child: const Text('取消'),
              ),
              const SizedBox(width: 8),
              FilledButton(
                key: const Key('annotation-save'),
                onPressed: text.isEmpty
                    ? null
                    : () => Navigator.of(context).pop(text),
                child: const Text('保存'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// 标注模式的底栏：笔/高亮、颜色、撤销、仅手写笔、完成。
class _AnnotationToolbar extends StatelessWidget {
  const _AnnotationToolbar({
    required this.tool,
    required this.color,
    required this.stylusOnly,
    required this.canUndo,
    required this.onTool,
    required this.onColor,
    required this.onStylusOnly,
    required this.onUndo,
    required this.onDone,
  });

  final AnnotationTool tool;
  final String color;
  final bool stylusOnly;
  final bool canUndo;
  final ValueChanged<AnnotationTool> onTool;
  final ValueChanged<String> onColor;
  final ValueChanged<bool> onStylusOnly;
  final VoidCallback onUndo;
  final VoidCallback onDone;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Material(
      color: scheme.surfaceContainerHigh,
      elevation: 8,
      shadowColor: Colors.black26,
      borderRadius: const BorderRadius.vertical(top: Radius.circular(20)),
      clipBehavior: Clip.antiAlias,
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 10),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Wrap(
                spacing: 8,
                runSpacing: 10,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  ChoiceChip(
                    key: const Key('reader-tool-ink'),
                    label: const Text('手写'),
                    avatar: JixuIcon(
                      JixuGlyph.pen,
                      size: 16,
                      color: tool == AnnotationTool.pen
                          ? scheme.onSecondaryContainer
                          : scheme.onSurfaceVariant,
                      strokeWidth: 2.0,
                    ),
                    selected: tool == AnnotationTool.pen,
                    onSelected: (_) => onTool(AnnotationTool.pen),
                  ),
                  ChoiceChip(
                    key: const Key('reader-tool-highlight'),
                    label: const Text('高亮'),
                    avatar: JixuIcon(
                      JixuGlyph.highlighter,
                      size: 16,
                      color: tool == AnnotationTool.highlighter
                          ? scheme.onSecondaryContainer
                          : scheme.onSurfaceVariant,
                      strokeWidth: 2.0,
                    ),
                    selected: tool == AnnotationTool.highlighter,
                    onSelected: (_) => onTool(AnnotationTool.highlighter),
                  ),
                  ChoiceChip(
                    key: const Key('reader-tool-eraser'),
                    label: const Text('橡皮擦'),
                    avatar: JixuIcon(
                      JixuGlyph.eraser,
                      size: 16,
                      color: tool == AnnotationTool.eraser
                          ? scheme.onSecondaryContainer
                          : scheme.onSurfaceVariant,
                      strokeWidth: 2.0,
                    ),
                    selected: tool == AnnotationTool.eraser,
                    onSelected: (_) => onTool(AnnotationTool.eraser),
                  ),
                  for (final item in annotationColors)
                    InkResponse(
                      key: ValueKey('reader-color-$item'),
                      onTap: () => onColor(item),
                      radius: 22,
                      child: AnimatedContainer(
                        duration: JixuMotion.of(context, JixuMotion.quick),
                        width: 34,
                        height: 34,
                        padding: const EdgeInsets.all(4),
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          border: Border.all(
                            color: item == color
                                ? scheme.onSurface
                                : scheme.outlineVariant.withValues(alpha: 0.8),
                            width: item == color ? 2 : 1,
                          ),
                        ),
                        child: Container(
                          alignment: Alignment.center,
                          decoration: BoxDecoration(
                            color: annotationColor(item),
                            shape: BoxShape.circle,
                          ),
                          child: item == color
                              ? JixuIcon(
                                  JixuGlyph.check,
                                  size: 14,
                                  color: Colors.black.withValues(alpha: 0.7),
                                  strokeWidth: 2.6,
                                )
                              : null,
                        ),
                      ),
                    ),
                  IconButton(
                    key: const Key('reader-undo'),
                    onPressed: canUndo ? onUndo : null,
                    icon: JixuIcon(JixuGlyph.undo, size: 20),
                    tooltip: '撤销刚画的一处',
                    style: canUndo
                        ? IconButton.styleFrom(
                            backgroundColor: scheme.surfaceContainerHighest,
                            foregroundColor: scheme.onSurface,
                          )
                        : null,
                  ),
                  FilterChip(
                    key: const Key('reader-stylus-only'),
                    label: const Text('仅手写笔'),
                    avatar: JixuIcon(
                      JixuGlyph.touch,
                      size: 16,
                      color: stylusOnly
                          ? scheme.onSecondaryContainer
                          : scheme.onSurfaceVariant,
                    ),
                    selected: stylusOnly,
                    onSelected: onStylusOnly,
                  ),
                  FilledButton.tonal(
                    key: const Key('reader-annotate-done'),
                    onPressed: onDone,
                    style: FilledButton.styleFrom(
                      visualDensity: VisualDensity.compact,
                      minimumSize: const Size(0, 36),
                      padding: const EdgeInsets.symmetric(horizontal: 16),
                    ),
                    child: const Text('完成'),
                  ),
                ],
              ),
              const SizedBox(height: 4),
              Row(
                children: [
                  JixuIcon(
                    JixuGlyph.info,
                    size: 13,
                    color: scheme.onSurfaceVariant,
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      stylusOnly ? '手写笔书写，手指翻页缩放' : '手指或手写笔都能写；双指照样翻页缩放',
                      style: theme.textTheme.labelSmall?.copyWith(
                        color: scheme.onSurfaceVariant,
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// 「跳转」对话框的返回值：跳去哪一页 + 是否顺带调整纸质页码对齐。
class _JumpResult {
  const _JumpResult({this.jumpPage, this.calibratedPhysicalPage, this.clearOffset = false});

  /// 要跳到的 PDF 页码（已换算好）；null 表示不跳。
  final int? jumpPage;

  /// 把当前页标为纸质第几页；null 表示不动对齐。
  final int? calibratedPhysicalPage;

  /// 清除纸质页码对齐。
  final bool clearOffset;
}

/// 跳页对话框：直达某页，扫描版教材可把当前页对齐到纸质页码。
class _JumpDialog extends StatefulWidget {
  const _JumpDialog({
    required this.currentPage,
    required this.pageCount,
    required this.offset,
  });

  final int currentPage;
  final int pageCount;
  final int offset;

  @override
  State<_JumpDialog> createState() => _JumpDialogState();
}

class _JumpDialogState extends State<_JumpDialog> {
  late final TextEditingController _jump = TextEditingController();
  late final TextEditingController _calibrate = TextEditingController();

  /// 输入按哪种页码解释：对齐后默认按纸质页码，未对齐只有 PDF 页码。
  late bool _physical = widget.offset != 0;

  int? _parse(String text) {
    final value = int.tryParse(text.trim());
    if (value == null || value <= 0) return null;
    return value;
  }

  String? _jumpError() {
    final value = _parse(_jump.text);
    if (value == null) return null;
    final offset = widget.offset;
    final target = _physical ? value + offset : value;
    if (target < 1 || target > widget.pageCount) {
      return _physical
          ? '纸质第 $value 页不在这本书里（正文共 ${widget.pageCount - offset} 页）'
          : '页码要在 1 到 ${widget.pageCount} 之间';
    }
    return null;
  }

  void _go() {
    final error = _jumpError();
    if (error != null) {
      setState(() {});
      return;
    }
    final value = _parse(_jump.text)!;
    final target = _physical ? value + widget.offset : value;
    final calibrateText = _parse(_calibrate.text);
    Navigator.of(context).pop(
      _JumpResult(
        jumpPage: target,
        calibratedPhysicalPage: calibrateText,
      ),
    );
  }

  @override
  void dispose() {
    _jump.dispose();
    _calibrate.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final offset = widget.offset;
    final physical = physicalPageOf(widget.currentPage, offset);
    return AlertDialog(
      scrollable: true,
      insetPadding: const EdgeInsets.symmetric(horizontal: 40, vertical: 12),
      title: Row(
        children: [
          JixuIcon(
            JixuGlyph.pageJump,
            size: 20,
            color: theme.colorScheme.primary,
            strokeWidth: 2.0,
          ),
          const SizedBox(width: 8),
          const Expanded(child: Text('跳转到某一页')),
        ],
      ),
      content: SizedBox(
        width: 420,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              physical == null
                  ? '当前在第 ${widget.currentPage} 页，共 ${widget.pageCount} 页'
                  : '当前：纸质第 $physical 页（PDF 第 ${widget.currentPage} 页 / 共 ${widget.pageCount} 页）',
              style: theme.textTheme.bodySmall?.copyWith(
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
            const SizedBox(height: 12),
            if (offset != 0) ...[
              SegmentedButton<bool>(
                segments: const [
                  ButtonSegment(value: true, label: Text('纸质页码')),
                  ButtonSegment(value: false, label: Text('PDF 页码')),
                ],
                selected: {_physical},
                onSelectionChanged: (selection) =>
                    setState(() => _physical = selection.first),
              ),
              const SizedBox(height: 10),
            ],
            TextField(
              key: const Key('jump-input'),
              controller: _jump,
              autofocus: true,
              keyboardType: TextInputType.number,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              decoration: InputDecoration(
                labelText: offset != 0 && _physical
                    ? '纸质页码（正文第 1 页 = PDF 第 ${offset + 1} 页）'
                    : '页码（1 到 ${widget.pageCount}）',
                errorText: _jumpError(),
              ),
              onSubmitted: (_) => _go(),
              onChanged: (_) => setState(() {}),
            ),
            const Divider(height: 24),
            Text(
              '对齐纸质书页码：翻到纸质第 1 页（比如正文开头），'
              '把它的纸质页码填在下面，之后页码显示和跳转都按纸质页算，'
              '前面的目录、封面会被自动忽略。',
              style: theme.textTheme.bodySmall?.copyWith(
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    key: const Key('calibrate-input'),
                    controller: _calibrate,
                    keyboardType: TextInputType.number,
                    inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                    decoration: InputDecoration(
                      labelText: '当前页（第 ${widget.currentPage} 页）是纸质第…页',
                      hintText: '例：1',
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                FilledButton.tonal(
                  key: const Key('calibrate-apply'),
                  onPressed: () {
                    final value = _parse(_calibrate.text);
                    if (value == null) return;
                    Navigator.of(context).pop(
                      _JumpResult(calibratedPhysicalPage: value),
                    );
                  },
                  child: const Text('对齐'),
                ),
              ],
            ),
            if (offset != 0)
              Align(
                alignment: Alignment.centerRight,
                child: TextButton(
                  key: const Key('calibrate-clear'),
                  onPressed: () =>
                      Navigator.of(context).pop(const _JumpResult(clearOffset: true)),
                  child: const Text('清除对齐'),
                ),
              ),
          ],
        ),
      ),
      actions: [
        TextButton(
          key: const Key('jump-cancel'),
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('取消'),
        ),
        FilledButton(
          key: const Key('jump-go'),
          onPressed: _go,
          child: const Text('跳转'),
        ),
      ],
    );
  }
}

/// 转写编辑框：一行一句，保存时由阅读器解析成句子。
class _TranscriptDialog extends StatefulWidget {
  const _TranscriptDialog({required this.initial});

  final List<TranscriptSegment> initial;

  @override
  State<_TranscriptDialog> createState() => _TranscriptDialogState();
}

class _TranscriptDialogState extends State<_TranscriptDialog> {
  late final TextEditingController _controller = TextEditingController(
    text: transcriptToText(widget.initial),
  );

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    // 软键盘弹出后会挤掉一半高度：对话框可滚动、输入框给一个更矮的下限，
    // 否则内容被压扁，按钮还会叠在输入框上。
    return AlertDialog(
      scrollable: true,
      insetPadding: const EdgeInsets.symmetric(horizontal: 40, vertical: 12),
      title: Row(
        children: [
          JixuIcon(
            JixuGlyph.transcript,
            size: 20,
            color: theme.colorScheme.primary,
            strokeWidth: 2.0,
          ),
          const SizedBox(width: 8),
          const Expanded(child: Text('听写稿 / 字幕')),
        ],
      ),
      content: SizedBox(
        width: 520,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              '每行一句，开头写 mm:ss，例如「00:12 这一页讲了过拟合」。'
              '点句子就能跳回去重听。',
              style: theme.textTheme.bodySmall,
            ),
            const SizedBox(height: 12),
            TextField(
              key: const Key('transcript-input'),
              controller: _controller,
              minLines: 5,
              maxLines: 10,
              decoration: const InputDecoration(
                hintText: '00:00 开场\n00:12 第一句',
              ),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          key: const Key('transcript-cancel'),
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('取消'),
        ),
        FilledButton(
          key: const Key('transcript-save'),
          onPressed: () => Navigator.of(context).pop(_controller.text),
          child: const Text('保存'),
        ),
      ],
    );
  }
}

class _ReaderMessage extends StatelessWidget {
  const _ReaderMessage({required this.icon, required this.message});

  final JixuGlyph icon;
  final String message;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 60,
            height: 60,
            decoration: BoxDecoration(
              color: theme.colorScheme.surfaceContainerHighest.withValues(
                alpha: 0.5,
              ),
              shape: BoxShape.circle,
            ),
            child: JixuIcon(
              icon,
              size: 28,
              color: theme.colorScheme.outline,
              strokeWidth: 1.8,
            ),
          ),
          const SizedBox(height: 14),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 32),
            child: Text(
              message,
              textAlign: TextAlign.center,
              style: theme.textTheme.bodyMedium?.copyWith(
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
