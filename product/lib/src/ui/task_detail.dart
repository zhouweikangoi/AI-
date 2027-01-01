import 'dart:async';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:uuid/uuid.dart';

import '../data/material_picker.dart';
import '../data/import_progress.dart';
import '../data/material_store.dart';
import '../data/task_repository.dart';
import '../domain/task.dart';
import '../state/material_providers.dart';
import '../state/task_providers.dart';
import 'format.dart';
import 'icons.dart';
import 'material_reader_page.dart';
import 'motion.dart';
import 'recording_dialog.dart';
import 'resume.dart';

/// 窄屏从列表点进来的整页详情。
class TaskDetailPage extends StatelessWidget {
  const TaskDetailPage({super.key, required this.taskId});

  final String taskId;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('任务')),
      body: TaskDetailBody(taskId: taskId),
    );
  }
}

/// 始终从 tasksProvider 取最新版本，宽屏内嵌与独立路由共用同一份内容。
class TaskDetailBody extends ConsumerWidget {
  const TaskDetailBody({super.key, required this.taskId});

  final String taskId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(tasksProvider);
    if (async.hasError && !async.hasValue) {
      return const _MissingTask(message: '任务读取失败');
    }
    if (!async.hasValue) {
      return const Center(child: CircularProgressIndicator());
    }
    for (final task in async.requireValue) {
      if (task.id == taskId) {
        return TaskEditor(key: ValueKey(task.id), task: task);
      }
    }
    return const _MissingTask(message: '这个任务已被删除');
  }
}

class _MissingTask extends StatelessWidget {
  const _MissingTask({required this.message});

  final String message;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 56,
            height: 56,
            decoration: BoxDecoration(
              color: theme.colorScheme.surfaceContainerHighest.withValues(
                alpha: 0.5,
              ),
              shape: BoxShape.circle,
            ),
            child: JixuIcon(
              JixuGlyph.inbox,
              size: 28,
              color: theme.colorScheme.outline,
            ),
          ),
          const SizedBox(height: 14),
          Text(
            message,
            style: theme.textTheme.bodyMedium?.copyWith(
              color: theme.colorScheme.onSurfaceVariant,
            ),
          ),
        ],
      ),
    );
  }
}

enum _SaveState { dirty, saving, saved }

/// 任务编辑面：改动 300ms 后自动落盘，不需要「保存」按钮。
class TaskEditor extends ConsumerStatefulWidget {
  const TaskEditor({super.key, required this.task});

  final Task task;

  @override
  ConsumerState<TaskEditor> createState() => _TaskEditorState();
}

class _TaskEditorState extends ConsumerState<TaskEditor> {
  static const _debounceDuration = Duration(milliseconds: 300);
  static const _undoWindow = Duration(seconds: 5);

  late final TextEditingController _titleController;
  late final TextEditingController _courseController;
  late final TextEditingController _descriptionController;
  late final TextEditingController _progressController;
  late final TextEditingController _nextStepController;

  late final TaskRepository _repository;
  late Task _draft;
  late DateTime _lastSavedAt;

  Timer? _debounce;
  bool _saving = false;
  bool _importing = false;
  bool _recording = false;
  bool _adopting = false;
  MaterialImportProgress? _importProgress;
  String? _importingName;

  /// 补充说明默认收起：有内容才展开，没内容时任务详情不出现必须填的空。
  bool _showProgressField = false;
  _SaveState _state = _SaveState.saved;

  @override
  void initState() {
    super.initState();
    _repository = ref.read(taskRepositoryProvider);
    _draft = widget.task;
    _lastSavedAt = widget.task.updatedAt;
    _titleController = TextEditingController(text: widget.task.title)
      ..addListener(_onTitleChanged);
    _courseController = TextEditingController(text: widget.task.course ?? '')
      ..addListener(_onCourseChanged);
    _descriptionController = TextEditingController(
      text: widget.task.description,
    )..addListener(_onDescriptionChanged);
    _progressController = TextEditingController(text: widget.task.progress.note)
      ..addListener(_onProgressChanged);
    _showProgressField = widget.task.progress.note.trim().isNotEmpty;
    _nextStepController = TextEditingController();
  }

  @override
  void didUpdateWidget(covariant TaskEditor oldWidget) {
    super.didUpdateWidget(oldWidget);
    // 阅读器翻页等外部写入会推来新版本；自己还有没落盘的编辑时不覆盖。
    if (_state != _SaveState.saved || (_debounce?.isActive ?? false)) return;
    final next = widget.task;
    if (identical(next, _draft)) return;

    _adopting = true;
    try {
      _adoptIfIdle(_titleController, next.title);
      _adoptIfIdle(_courseController, next.course ?? '');
      _adoptIfIdle(_descriptionController, next.description);
      _adoptIfIdle(_progressController, next.progress.note);
    } finally {
      _adopting = false;
    }
    setState(() {
      _draft = next;
      _lastSavedAt = next.updatedAt;
    });
  }

  /// 正在拼写的框不能被外部版本覆盖，否则拼音候选会被打断、没上屏的内容直接消失。
  void _adoptIfIdle(TextEditingController controller, String text) {
    if (_isComposing(controller)) return;
    _setIfChanged(controller, text);
  }

  /// 输入法还在拼音/候选阶段时，text 里只有半成品。
  static bool _isComposing(TextEditingController controller) {
    final composing = controller.value.composing;
    return composing.isValid && !composing.isCollapsed;
  }

  void _setIfChanged(TextEditingController controller, String text) {
    if (controller.text == text) return;
    controller.value = TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: text.length),
    );
  }

  @override
  void dispose() {
    _debounce?.cancel();
    if (_state != _SaveState.saved) {
      // 页面被关掉也要落盘：保存的是快照副本，不依赖 State 存活。
      unawaited(_repository.save(_draft));
    }
    _titleController.dispose();
    _courseController.dispose();
    _descriptionController.dispose();
    _progressController.dispose();
    _nextStepController.dispose();
    super.dispose();
  }

  void _onTitleChanged() {
    if (_adopting || _isComposing(_titleController)) return;
    final text = _titleController.text.trim();
    final title = text.isEmpty ? '未命名任务' : text;
    // 聚焦、移动光标也会触发 listener，内容没变就不该刷新 updatedAt。
    if (title == _draft.title) return;
    _update((task) => task.copyWith(title: title));
  }

  void _onCourseChanged() {
    if (_adopting || _isComposing(_courseController)) return;
    final text = _courseController.text.trim();
    if (text == (_draft.course ?? '')) return;
    _update(
      (task) => text.isEmpty
          ? task.copyWith(clearCourse: true)
          : task.copyWith(course: text),
    );
  }

  void _onDescriptionChanged() {
    if (_adopting || _isComposing(_descriptionController)) return;
    if (_descriptionController.text == _draft.description) return;
    _update((task) => task.copyWith(description: _descriptionController.text));
  }

  void _onProgressChanged() {
    if (_adopting || _isComposing(_progressController)) return;
    final text = _progressController.text;
    if (text == _draft.progress.note) return;
    _update(
      (task) => task.copyWith(
        progress: task.progress.copyWith(
          note: text,
          updatedAt: DateTime.now().toUtc(),
          lastDevice: currentDeviceKind(),
        ),
      ),
    );
  }

  void _addNextStep() {
    final text = _nextStepController.text.trim();
    if (text.isEmpty) return;
    if (_draft.nextSteps.contains(text) ||
        _draft.nextStepsDone.contains(text)) {
      _showSnack('这一步已经在清单里了');
      return;
    }
    _nextStepController.clear();
    _update((task) => task.copyWith(nextSteps: [...task.nextSteps, text]));
  }

  /// 勾上就移到已完成，取消勾就回到待办。
  void _toggleNextStep(String step, bool done) {
    _update((task) {
      final open = [...task.nextSteps]..remove(step);
      final closed = [...task.nextStepsDone]..remove(step);
      if (done) {
        closed.add(step);
      } else {
        open.add(step);
      }
      return task.copyWith(nextSteps: open, nextStepsDone: closed);
    });
  }

  void _removeNextStep(String step) {
    _update(
      (task) => task.copyWith(
        nextSteps: [...task.nextSteps]..remove(step),
        nextStepsDone: [...task.nextStepsDone]..remove(step),
      ),
    );
  }

  void _update(Task Function(Task current) change) {
    final next = change(_draft).copyWith(updatedAt: DateTime.now().toUtc());
    setState(() {
      _draft = next;
      _state = _SaveState.dirty;
    });
    _debounce?.cancel();
    _debounce = Timer(_debounceDuration, _flush);
  }

  Future<void> _flush() async {
    // 上一次写还没回来就让它写完后接着写，避免后发的旧快照覆盖新内容。
    if (_saving) return;
    _saving = true;
    try {
      while (true) {
        final snapshot = _draft;
        if (mounted) setState(() => _state = _SaveState.saving);
        await _repository.save(snapshot);
        if (!mounted) return;
        setState(() {
          _lastSavedAt = snapshot.updatedAt;
          _state = identical(snapshot, _draft)
              ? _SaveState.saved
              : _SaveState.dirty;
        });
        if (identical(snapshot, _draft)) return;
      }
    } catch (_) {
      // 磁盘满、数据库被占用都可能写不进去；内容还在编辑框里，别静默丢掉。
      if (!mounted) return;
      setState(() => _state = _SaveState.dirty);
      _showSnack('没保存上，请检查存储空间');
    } finally {
      _saving = false;
    }
  }

  Future<void> _pickDue() async {
    final now = DateTime.now();
    final first = DateTime(now.year - 1);
    final last = DateTime(now.year + 5);
    // 旧任务的截止日可能早于可选范围，不夹紧的话日期选择器会直接断言失败。
    final existing = parseYmd(_draft.dueAt) ?? now;
    final initial = existing.isBefore(first)
        ? first
        : (existing.isAfter(last) ? last : existing);
    final picked = await showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: first,
      lastDate: last,
      helpText: '选择截止日期',
    );
    if (picked == null || !mounted) return;
    _update((task) => task.copyWith(dueAt: todayYmd(now: picked)));
  }

  void _clearDue() => _update((task) => task.copyWith(clearDueAt: true));

  void _onImportProgress(MaterialImportProgress progress) {
    if (!mounted) return;
    setState(() {
      _importProgress = progress;
      final name = progress.name;
      if (name != null && name.isNotEmpty) _importingName = name;
    });
  }

  Future<void> _addMaterial() async {
    if (_importing) return;
    setState(() {
      _importing = true;
      _importProgress = const MaterialImportProgress(
        stage: MaterialImportStage.preparing,
      );
      _importingName = null;
    });
    PickedMaterialFile? picked;
    try {
      picked = await ref
          .read(materialFilePickerProvider)(onProgress: _onImportProgress);
      if (picked == null) return;
      if (!mounted) return;
      setState(() {
        _importingName = picked!.name;
        _importProgress = const MaterialImportProgress(
          stage: MaterialImportStage.saving,
        );
      });
      final imported = await ref.read(materialStoreProvider).import(
        picked.file,
        kind: picked.kind,
        onProgress: _onImportProgress,
      );
      if (!mounted) return;
      if (_draft.materials.any((m) => m.fingerprint == imported.fingerprint)) {
        _showSnack('这份材料已经在任务里了');
        return;
      }

      final material = StudyMaterial(
        id: const Uuid().v4(),
        kind: picked.kind,
        name: picked.name,
        page: picked.kind == MaterialKind.pdf ? 1 : null,
        pageCount: imported.pageCount,
        fingerprint: imported.fingerprint,
        filePath: imported.relativePath,
        source: 'import',
      );
      _update(
        (task) => task.copyWith(materials: [...task.materials, material]),
      );
    } on MaterialImportException catch (error) {
      if (mounted) _showSnack(error.message);
    } catch (_) {
      if (mounted) _showSnack('添加失败，请重试');
    } finally {
      // 选中文件的缓存副本在导入结束后就没用了，成功或失败都清掉，避免缓存越堆越大。
      final selected = picked;
      if (selected != null && selected.temporary) {
        try {
          if (selected.file.parent.existsSync()) {
            selected.file.parent.deleteSync(recursive: true);
          }
        } catch (_) {}
      }
      if (mounted) {
        setState(() {
          _importing = false;
          _importProgress = null;
          _importingName = null;
        });
      }
    }
  }

  /// 纯笔记：不导入文件，正文就在阅读器里写。
  Future<void> _addNote() async {
    final draft = await showDialog<_NoteDraft>(
      context: context,
      builder: (_) => const _NoteDraftDialog(),
    );
    if (draft == null || !mounted) return;
    final material = StudyMaterial(
      id: const Uuid().v4(),
      kind: MaterialKind.note,
      name: draft.name,
      note: draft.body,
      source: 'manual',
    );
    _update((task) => task.copyWith(materials: [...task.materials, material]));
    _showSnack('笔记已建好，点开就能接着写');
  }

  /// 录一段音，停止后直接存成音频材料，不用再走一次选文件。
  Future<void> _recordAudio() async {
    if (_recording) return;
    setState(() => _recording = true);
    try {
      final recorded = await showRecordingDialog(
        context,
        recorder: ref.read(materialRecorderProvider)(),
      );
      if (recorded == null || !mounted) return;
      try {
        final imported = await ref
            .read(materialStoreProvider)
            .import(recorded.file, kind: MaterialKind.audio);
        if (!mounted) return;
        final material = StudyMaterial(
          id: const Uuid().v4(),
          kind: MaterialKind.audio,
          name: '录音 ${formatDateTime(DateTime.now().toUtc())}',
          fingerprint: imported.fingerprint,
          filePath: imported.relativePath,
          duration: recorded.duration.inMilliseconds / 1000,
          source: 'record',
        );
        _update(
          (task) => task.copyWith(materials: [...task.materials, material]),
        );
        _showSnack('录音已存进材料');
      } finally {
        // 临时录音文件已经复制进私有目录，原件直接删掉。
        try {
          await recorded.file.parent.delete(recursive: true);
        } on FileSystemException {
          // 删不掉就留给系统清理。
        }
      }
    } on MaterialImportException catch (error) {
      if (mounted) _showSnack(error.message);
    } catch (_) {
      if (mounted) _showSnack('录音没保存上，请重试');
    } finally {
      if (mounted) setState(() => _recording = false);
    }
  }

  Future<void> _editCitation(StudyMaterial material) async {
    final citation = await showDialog<Citation>(
      context: context,
      builder: (_) => _CitationDialog(
        materialName: material.name,
        initial: material.citation ?? const Citation(),
      ),
    );
    if (citation == null || !mounted) return;
    _update(
      (task) => task.copyWith(
        materials: [
          for (final item in task.materials)
            if (item.id == material.id)
              item.copyWith(citation: citation)
            else
              item,
        ],
      ),
    );
    _showSnack(citation.isEmpty ? '引用信息已清空' : '引用信息已保存');
  }

  Future<void> _continueFromResume(ResumePoint resume) async {
    final material = _draft.materialById(resume.materialId!);
    if (material == null) return;
    await _openMaterial(material, page: resume.page);
  }

  Future<void> _openMaterial(StudyMaterial material, {int? page}) async {
    // 先把正在编辑的内容落盘，阅读器读到的就是最新任务。
    _debounce?.cancel();
    if (_state != _SaveState.saved) await _flush();
    if (!mounted) return;
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => MaterialReaderPage(
          taskId: widget.task.id,
          materialId: material.id,
          initialPage: page,
        ),
      ),
    );
  }

  Future<void> _removeMaterial(StudyMaterial material) async {
    final releaser = ref.read(materialReleaserProvider);
    final position = _draft.materials.indexWhere(
      (item) => item.id == material.id,
    );
    final anchor = _draft.progress.anchor;
    // 材料没了，挂在它上面的批注也一起进墓碑；撤销时再原样还回来。
    final removedAnnotations = _draft.annotations
        .where((a) => a.materialId == material.id && !a.deleted)
        .toList();
    final now = DateTime.now().toUtc();

    _update((task) {
      final materials = task.materials
          .where((item) => item.id != material.id)
          .toList();
      final annotations = [
        for (final annotation in task.annotations)
          removedAnnotations.any((item) => item.id == annotation.id)
              ? annotation.copyWith(deleted: true, updatedAt: now)
              : annotation,
      ];
      final progress = task.progress.anchor?.materialId == material.id
          ? task.progress.copyWith(clearAnchor: true)
          : task.progress;
      return task.copyWith(
        materials: materials,
        annotations: annotations,
        progress: progress,
      );
    });
    // 先把「已移除」落盘；副本要等撤销窗口结束才回收。
    _debounce?.cancel();
    await _flush();
    if (!mounted) return;

    final messenger = ScaffoldMessenger.of(context);
    messenger.hideCurrentSnackBar();
    final taskId = widget.task.id;
    final snack = messenger.showSnackBar(
      SnackBar(
        content: Text('已移除《${material.name}》'),
        duration: _undoWindow,
        // 带操作按钮的 SnackBar 默认会常驻（persist 默认取 action != null）：
        // 不开这一项，撤销条会一直停在屏幕底部，既挡住「删除」等按钮，
        // 也让 closed 永远不回调、副本永远不回收。
        persist: false,
        action: SnackBarAction(
          label: '撤销',
          onPressed: () => _restoreMaterial(
            taskId,
            material,
            position,
            anchor,
            removedAnnotations,
          ),
        ),
      ),
    );
    // 以 SnackBar 真正消失为准再回收：撤销窗口到了自动收起（timeout）或用户
    // 手动关掉，才删文件；点了「撤销」（action）时保留副本。
    unawaited(
      snack.closed.then((reason) {
        if (reason == SnackBarClosedReason.action) return;
        unawaited(releaser.release(material));
      }),
    );
  }

  /// 撤销移除：材料放回原来的位置，断点也一起还回来。
  ///
  /// SnackBar 是应用级的，返回列表后「撤销」还挂在屏幕底部。这时详情页已经销毁，
  /// 不能再靠界面状态，只能直接改数据，否则会出现「点了撤销什么也没发生」。
  void _restoreMaterial(
    String taskId,
    StudyMaterial material,
    int position,
    Anchor? anchor,
    List<Annotation> annotations,
  ) {
    if (!mounted) {
      unawaited(
        _restoreInBackground(taskId, material, position, anchor, annotations),
      );
      return;
    }
    _update((task) {
      if (task.materials.any((item) => item.id == material.id)) return task;
      final materials = [...task.materials];
      materials.insert(
        position > materials.length ? materials.length : position,
        material,
      );
      final progress =
          anchor != null &&
              anchor.materialId == material.id &&
              task.progress.anchor == null
          ? task.progress.copyWith(anchor: anchor)
          : task.progress;
      return task.copyWith(
        materials: materials,
        annotations: _unbury(task, annotations),
        progress: progress,
      );
    });
    _showSnack('已恢复《${material.name}》');
  }

  /// 撤销移除时把批注从墓碑里救回来。
  static List<Annotation> _unbury(Task task, List<Annotation> annotations) {
    final ids = annotations.map((a) => a.id).toSet();
    if (ids.isEmpty) return task.annotations;
    final now = DateTime.now().toUtc();
    return [
      for (final annotation in task.annotations)
        ids.contains(annotation.id)
            ? annotation.copyWith(deleted: false, updatedAt: now)
            : annotation,
    ];
  }

  Future<void> _restoreInBackground(
    String taskId,
    StudyMaterial material,
    int position,
    Anchor? anchor,
    List<Annotation> annotations,
  ) async {
    try {
      final tasks = await _repository.loadAll();
      Task? task;
      for (final item in tasks) {
        if (item.id == taskId) task = item;
      }
      if (task == null || task.deleted) return;
      if (task.materials.any((item) => item.id == material.id)) return;

      final materials = [...task.materials];
      materials.insert(
        position < 0
            ? 0
            : (position > materials.length ? materials.length : position),
        material,
      );
      final progress =
          anchor != null &&
              anchor.materialId == material.id &&
              task.progress.anchor == null
          ? task.progress.copyWith(anchor: anchor)
          : task.progress;
      await _repository.save(
        task.copyWith(
          materials: materials,
          annotations: _unbury(task, annotations),
          progress: progress,
          updatedAt: DateTime.now().toUtc(),
        ),
      );
    } catch (_) {
      // 撤销失败不该让应用崩；副本还在盘上，下次启动前都还有机会恢复。
    }
  }

  void _showSnack(String message) {
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(message)));
  }

  /// 按材料顺序、页码、创建时间排，和从头读到尾的顺序一致。
  List<_AnnotationEntry> get _annotationEntries {
    final entries = <_AnnotationEntry>[];
    for (final annotation in _draft.liveAnnotations) {
      final material = _draft.materialById(annotation.materialId);
      if (material == null) continue;
      entries.add(_AnnotationEntry(annotation: annotation, material: material));
    }
    entries.sort((a, b) {
      final byMaterial = _draft.materials
          .indexOf(a.material)
          .compareTo(_draft.materials.indexOf(b.material));
      if (byMaterial != 0) return byMaterial;
      final byPage = a.annotation.page.compareTo(b.annotation.page);
      if (byPage != 0) return byPage;
      return a.annotation.createdAt.compareTo(b.annotation.createdAt);
    });
    return entries;
  }

  Future<void> _openAnnotation(_AnnotationEntry entry) =>
      _openMaterial(entry.material, page: entry.annotation.page);

  Future<void> _removeAnnotation(Annotation annotation) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('删除这条批注？'),
        content: const Text('删除后，材料里的这条笔记就找不回来了。'),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('删除'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    final now = DateTime.now().toUtc();
    _update(
      (task) => task.copyWith(
        annotations: [
          for (final item in task.annotations)
            item.id == annotation.id
                ? item.copyWith(deleted: true, updatedAt: now)
                : item,
        ],
      ),
    );
    _showSnack('批注已删除');
  }

  Future<void> _confirmDelete() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('删除这个任务？'),
        content: const Text('删除后不会再出现在列表里。'),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('删除'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;

    // 先落盘再删除会把任务「复活」，所以这里直接放弃待保存内容。
    _debounce?.cancel();
    _state = _SaveState.saved;
    final releaser = ref.read(materialReleaserProvider);
    try {
      await _repository.softDelete(widget.task.id);
    } catch (_) {
      if (mounted) _showSnack('没删除成功，请重试');
      return;
    }
    // 任务删掉后，它独占的材料副本没有存在意义了；被别的任务共用的会保留。
    for (final material in _draft.materials) {
      await releaser.release(material);
    }
    if (!mounted) return;
    ref.read(selectedTaskIdProvider.notifier).select(null);
    final navigator = Navigator.of(context);
    if (navigator.canPop()) navigator.pop();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final due = dueInfo(_draft.dueAt);
    final resume = resumePointOf(_draft);

    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(24, 10, 24, 32),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 760),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // 头部是一张轻量卡片：任务名最大，课程与截止日期压在下面一行。
              Container(
                width: double.infinity,
                padding: const EdgeInsets.fromLTRB(18, 14, 18, 16),
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topLeft,
                    end: Alignment.bottomRight,
                    colors: [
                      scheme.primary.withValues(alpha: 0.09),
                      scheme.tertiary.withValues(alpha: 0.05),
                    ],
                  ),
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(
                    color: scheme.primary.withValues(alpha: 0.16),
                  ),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    // 提示文字填了内容就消失，读屏只剩内容；用 label 补上字段名。
                    Semantics(
                      label: '任务名称',
                      child: TextField(
                        key: const Key('task-title'),
                        controller: _titleController,
                        maxLines: null,
                        style: theme.textTheme.headlineSmall?.copyWith(
                          fontWeight: FontWeight.w700,
                        ),
                        decoration: const InputDecoration(
                          hintText: '任务名称',
                          filled: false,
                          border: InputBorder.none,
                          enabledBorder: InputBorder.none,
                          focusedBorder: InputBorder.none,
                          contentPadding: EdgeInsets.zero,
                          isDense: true,
                        ),
                      ),
                    ),
                    const SizedBox(height: 14),
                    Wrap(
                      spacing: 10,
                      runSpacing: 8,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        SizedBox(
                          width: 240,
                          child: Semantics(
                            label: '课程',
                            child: TextField(
                              key: const Key('task-course'),
                              controller: _courseController,
                              decoration: InputDecoration(
                                hintText: '课程',
                                prefixIcon: JixuIcon(
                                  JixuGlyph.book,
                                  size: 18,
                                  color: scheme.onSurfaceVariant,
                                  strokeWidth: 2.0,
                                ),
                                isDense: true,
                                contentPadding: const EdgeInsets.symmetric(
                                  horizontal: 12,
                                  vertical: 12,
                                ),
                              ),
                            ),
                          ),
                        ),
                        _DueButton(
                          due: due,
                          date: parseYmd(_draft.dueAt),
                          onPick: _pickDue,
                          onClear: _clearDue,
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 24),
              const _FieldLabel('要做什么', glyph: JixuGlyph.flag),
              const SizedBox(height: 8),
              TextField(
                key: const Key('task-description'),
                controller: _descriptionController,
                minLines: 3,
                maxLines: null,
                decoration: const InputDecoration(hintText: '这节课要解决的问题、要交的东西'),
              ),
              const SizedBox(height: 24),
              const _FieldLabel('材料', glyph: JixuGlyph.folder),
              const SizedBox(height: 8),
              _MaterialsSection(
                materials: _draft.materials,
                anchor: _draft.progress.anchor,
                importing: _importing,
                importProgress: _importProgress,
                importingName: _importingName,
                recording: _recording,
                onAdd: _addMaterial,
                onAddNote: _addNote,
                onRecord: _recordAudio,
                onOpen: _openMaterial,
                onRemove: _removeMaterial,
                onEditCitation: _editCitation,
              ),
              if (_draft.materials.isNotEmpty) ...[
                const SizedBox(height: 24),
                const _FieldLabel('批注', glyph: JixuGlyph.stickyNote),
                const SizedBox(height: 8),
                _AnnotationsSection(
                  entries: _annotationEntries,
                  onOpen: _openAnnotation,
                  onRemove: _removeAnnotation,
                ),
              ],
              const SizedBox(height: 24),
              const _FieldLabel('接着上次', glyph: JixuGlyph.continuePath),
              const SizedBox(height: 8),
              _ResumeCard(
                resume: resume,
                onContinue: resume != null && resume.canContinue
                    ? () => _continueFromResume(resume)
                    : null,
              ),
              const SizedBox(height: 8),
              if (_showProgressField)
                TextField(
                  key: const Key('task-progress'),
                  controller: _progressController,
                  minLines: 2,
                  maxLines: null,
                  style: theme.textTheme.bodySmall,
                  decoration: const InputDecoration(
                    hintText: '要补一句也可以（可选）：卡在哪里、下次先做什么',
                    isDense: true,
                  ),
                )
              else
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton.icon(
                    key: const Key('progress-note-toggle'),
                    onPressed: () => setState(() => _showProgressField = true),
                    icon: JixuIcon(
                      JixuGlyph.editNote,
                      size: 18,
                      color: scheme.primary,
                    ),
                    label: const Text('补一句（可选）'),
                    style: TextButton.styleFrom(
                      visualDensity: VisualDensity.compact,
                    ),
                  ),
                ),
              const SizedBox(height: 24),
              const _FieldLabel('下一步', glyph: JixuGlyph.checklist),
              const SizedBox(height: 8),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      key: const Key('next-step-input'),
                      controller: _nextStepController,
                      decoration: const InputDecoration(
                        hintText: '例如：做习题 3、重看第 4 页的子网划分',
                      ),
                      onSubmitted: (_) => _addNextStep(),
                    ),
                  ),
                  const SizedBox(width: 8),
                  FilledButton.tonal(
                    key: const Key('next-step-add'),
                    onPressed: _addNextStep,
                    child: const Text('添加'),
                  ),
                ],
              ),
              if (_draft.nextSteps.isNotEmpty ||
                  _draft.nextStepsDone.isNotEmpty) ...[
                const SizedBox(height: 4),
                for (final step in _draft.nextSteps)
                  _NextStepTile(
                    step: step,
                    done: false,
                    onToggle: () => _toggleNextStep(step, true),
                    onRemove: () => _removeNextStep(step),
                  ),
                for (final step in _draft.nextStepsDone)
                  _NextStepTile(
                    step: step,
                    done: true,
                    onToggle: () => _toggleNextStep(step, false),
                    onRemove: () => _removeNextStep(step),
                  ),
              ],
              const SizedBox(height: 24),
              const Divider(),
              const SizedBox(height: 8),
              Row(
                children: [
                  _SaveStatus(state: _state),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Text(
                      '最后保存 ${formatDateTime(_lastSavedAt)}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.labelSmall?.copyWith(
                        color: scheme.onSurfaceVariant,
                      ),
                    ),
                  ),
                  TextButton.icon(
                    onPressed: _confirmDelete,
                    icon: JixuIcon(JixuGlyph.trash, size: 18),
                    label: const Text('删除'),
                    style: TextButton.styleFrom(foregroundColor: scheme.error),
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

class _MaterialsSection extends StatelessWidget {
  const _MaterialsSection({
    required this.materials,
    required this.anchor,
    required this.importing,
    required this.importProgress,
    required this.importingName,
    required this.recording,
    required this.onAdd,
    required this.onAddNote,
    required this.onRecord,
    required this.onOpen,
    required this.onRemove,
    required this.onEditCitation,
  });

  final List<StudyMaterial> materials;
  final Anchor? anchor;
  final bool importing;
  final MaterialImportProgress? importProgress;
  final String? importingName;
  final bool recording;
  final VoidCallback onAdd;
  final VoidCallback onAddNote;
  final VoidCallback onRecord;
  final ValueChanged<StudyMaterial> onOpen;
  final ValueChanged<StudyMaterial> onRemove;
  final ValueChanged<StudyMaterial> onEditCitation;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;

    if (materials.isEmpty) {
      return Container(
        width: double.infinity,
        padding: const EdgeInsets.fromLTRB(14, 14, 14, 8),
        decoration: BoxDecoration(
          color: scheme.surfaceContainerHighest.withValues(alpha: 0.3),
          borderRadius: BorderRadius.circular(16),
          border: Border.all(
            color: scheme.outlineVariant.withValues(alpha: 0.7),
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: 36,
                  height: 36,
                  decoration: BoxDecoration(
                    color: scheme.primary.withValues(alpha: 0.1),
                    borderRadius: BorderRadius.circular(11),
                  ),
                  child: JixuIcon(
                    JixuGlyph.upload,
                    size: 19,
                    color: scheme.primary,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Padding(
                    padding: const EdgeInsets.only(top: 2),
                    child: Text(
                      '添加讲义 PDF、课件照片或录音，也可以直接写一份笔记；'
                      '下次从读到的位置继续。',
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: scheme.onSurfaceVariant,
                        height: 1.5,
                      ),
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Wrap(
              spacing: 2,
              children: [
                TextButton.icon(
                  key: const Key('material-add'),
                  onPressed: importing ? null : onAdd,
                  icon: JixuIcon(JixuGlyph.upload, size: 18),
                  label: Text(importing ? '添加中…' : '添加文件'),
                ),
                TextButton.icon(
                  key: const Key('material-add-note'),
                  onPressed: onAddNote,
                  icon: JixuIcon(JixuGlyph.editNote, size: 18),
                  label: const Text('写笔记'),
                ),
                TextButton.icon(
                  key: const Key('material-record'),
                  onPressed: recording ? null : onRecord,
                  icon: JixuIcon(JixuGlyph.mic, size: 18),
                  label: Text(recording ? '录音中…' : '录音'),
                ),
              ],
            ),
            if (importing)
              _ImportProgressRow(
                progress: importProgress,
                fallbackName: importingName,
              ),
          ],
        ),
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (final material in materials)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: _MaterialTile(
              key: ValueKey(material.id),
              material: material,
              resumeLabel: _resumeLabel(material, anchor),
              onOpen: () => onOpen(material),
              onRemove: () => onRemove(material),
              onEditCitation: () => onEditCitation(material),
            ),
          ),
        Wrap(
          spacing: 4,
          children: [
            TextButton.icon(
              key: const Key('material-add'),
              onPressed: importing ? null : onAdd,
              icon: JixuIcon(JixuGlyph.plus, size: 17),
              label: Text(importing ? '正在添加…' : '添加材料'),
            ),
            TextButton.icon(
              key: const Key('material-add-note'),
              onPressed: onAddNote,
              icon: JixuIcon(JixuGlyph.editNote, size: 18),
              label: const Text('写笔记'),
            ),
            TextButton.icon(
              key: const Key('material-record'),
              onPressed: recording ? null : onRecord,
              icon: JixuIcon(JixuGlyph.mic, size: 18),
              label: Text(recording ? '录音中…' : '录音'),
            ),
          ],
        ),
        if (importing)
          _ImportProgressRow(
            progress: importProgress,
            fallbackName: importingName,
          ),
      ],
    );
  }

  /// 每份材料各自记着读到哪儿，读过哪份都能直接接着看。
  ///
  /// 刚导入还没读过的材料 page 是 1，不显示「继续第 1 页」；只有 anchor
  /// 指向它（说明确实是从第 1 页读过的）才显示。
  static String? _resumeLabel(StudyMaterial material, Anchor? anchor) {
    final anchored = anchor?.materialId == material.id;
    switch (material.kind) {
      case MaterialKind.pdf:
        final page = material.page;
        if (page != null && page > 1) return '继续第 $page 页';
        final anchorPage = anchored ? anchor?.page : null;
        if (anchorPage != null && anchorPage > 1) return '继续第 $anchorPage 页';
        return null;
      case MaterialKind.audio:
        final seconds =
            material.timestamp ?? (anchored ? anchor?.timestamp : null);
        if (seconds != null && seconds > 1) {
          return '继续 ${formatClock(seconds)}';
        }
        return null;
      case MaterialKind.image:
      case MaterialKind.note:
        return null;
    }
  }
}

/// 导入进度条：选大文件时告诉学生现在在哪一步、处理了多少、文件多大。
class _ImportProgressRow extends StatelessWidget {
  const _ImportProgressRow({required this.progress, required this.fallbackName});

  final MaterialImportProgress? progress;
  final String? fallbackName;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final current = progress;
    final stage = current?.stage ?? MaterialImportStage.preparing;
    final name = (current?.name?.isNotEmpty ?? false)
        ? current!.name
        : fallbackName;
    final percent = current?.fraction;
    final action = switch (stage) {
      MaterialImportStage.preparing => '正在准备文件',
      MaterialImportStage.saving => '正在保存文件',
      MaterialImportStage.readingPages => '正在读取页数',
    };
    final label = name == null || name.isEmpty ? '$action…' : '$action《$name》';
    final total = current?.total ?? 0;
    final sizeText = total > 0
        ? '${_formatBytes(current?.done ?? 0)} / ${_formatBytes(total)}'
        : null;
    return Padding(
      key: const Key('material-import-progress'),
      padding: const EdgeInsets.only(top: 6, bottom: 2),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: scheme.onSurfaceVariant,
                  ),
                ),
              ),
              if (percent != null) ...[
                const SizedBox(width: 8),
                Text(
                  '${(percent * 100).round()}%',
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: scheme.primary,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ],
            ],
          ),
          const SizedBox(height: 6),
          ClipRRect(
            borderRadius: BorderRadius.circular(3),
            child: LinearProgressIndicator(
              key: const Key('material-import-bar'),
              value: percent,
              minHeight: 4,
              backgroundColor: scheme.surfaceContainerHighest,
            ),
          ),
          if (sizeText != null) ...[
            const SizedBox(height: 4),
            Text(
              sizeText,
              style: theme.textTheme.labelSmall?.copyWith(
                color: scheme.onSurfaceVariant,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

String _formatBytes(int bytes) {
  if (bytes >= 1024 * 1024 * 1024) {
    return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(1)} GB';
  }
  if (bytes >= 1024 * 1024) {
    final mb = bytes / (1024 * 1024);
    return '${mb >= 100 ? mb.toStringAsFixed(0) : mb.toStringAsFixed(1)} MB';
  }
  if (bytes >= 1024) return '${(bytes / 1024).round()} KB';
  return '$bytes B';
}

class _MaterialTile extends StatelessWidget {
  const _MaterialTile({
    super.key,
    required this.material,
    required this.resumeLabel,
    required this.onOpen,
    required this.onRemove,
    required this.onEditCitation,
  });

  final StudyMaterial material;
  final String? resumeLabel;
  final VoidCallback onOpen;
  final VoidCallback onRemove;
  final VoidCallback onEditCitation;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;

    return PressableScale(
      child: Material(
        color: theme.brightness == Brightness.dark
            ? scheme.surfaceContainerHigh
            : scheme.surfaceContainerLowest,
        borderRadius: BorderRadius.circular(14),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onOpen,
          child: Container(
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(14),
              border: Border.all(
                color: scheme.outlineVariant.withValues(alpha: 0.55),
              ),
            ),
            padding: const EdgeInsets.fromLTRB(12, 9, 2, 9),
            child: Row(
              children: [
                Container(
                  width: 38,
                  height: 38,
                  decoration: BoxDecoration(
                    color: scheme.primary.withValues(alpha: 0.1),
                    borderRadius: BorderRadius.circular(11),
                  ),
                  child: JixuIcon(
                    _icon,
                    size: 20,
                    color: scheme.primary,
                    strokeWidth: 2.0,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        material.name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.bodyMedium?.copyWith(
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const SizedBox(height: 2),
                      // 用 Wrap 而不是单行 Text.rich：2 倍字体加窄屏时宁可换行，
                      // 也不能把「继续第几页」挤掉或溢出。
                      Wrap(
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          if (resumeLabel != null)
                            Text(
                              resumeLabel!,
                              style: theme.textTheme.labelSmall?.copyWith(
                                color: scheme.primary,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          if (resumeLabel != null && subtitle.isNotEmpty)
                            Text(
                              ' · ',
                              style: theme.textTheme.labelSmall?.copyWith(
                                color: scheme.onSurfaceVariant,
                              ),
                            ),
                          Text(
                            subtitle,
                            style: theme.textTheme.labelSmall?.copyWith(
                              color: scheme.onSurfaceVariant,
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
                IconButton(
                  key: ValueKey('citation-edit-${material.id}'),
                  onPressed: onEditCitation,
                  icon: JixuIcon(
                    JixuGlyph.bookmark,
                    size: 17,
                    color: scheme.onSurfaceVariant,
                  ),
                  tooltip: '引用信息',
                  visualDensity: VisualDensity.compact,
                ),
                IconButton(
                  onPressed: onRemove,
                  icon: JixuIcon(
                    JixuGlyph.close,
                    size: 15,
                    color: scheme.onSurfaceVariant,
                  ),
                  tooltip: '移除材料',
                  visualDensity: VisualDensity.compact,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  JixuGlyph get _icon => switch (material.kind) {
    MaterialKind.pdf => JixuGlyph.pdf,
    MaterialKind.image => JixuGlyph.image,
    MaterialKind.audio => JixuGlyph.audio,
    MaterialKind.note => JixuGlyph.note,
  };

  /// 副标题把「是什么、多长、谁写的」压成一行，列表里一眼能分出来。
  String get subtitle {
    final parts = <String>[];
    switch (material.kind) {
      case MaterialKind.pdf:
        parts.add(
          material.pageCount == null ? 'PDF' : '共 ${material.pageCount} 页',
        );
      case MaterialKind.image:
        parts.add('图片');
      case MaterialKind.audio:
        final duration = material.duration;
        parts.add(
          duration == null || duration <= 0
              ? '录音'
              : '录音 · ${formatClock(duration)}',
        );
      case MaterialKind.note:
        final count = material.note.trim().runes.length;
        parts.add(count == 0 ? '空笔记' : '笔记 · $count 字');
    }
    final citation = material.citation?.label ?? '';
    if (citation.isNotEmpty) parts.add(citation);
    if (material.transcript.isNotEmpty) {
      parts.add('${material.transcript.length} 句听写稿');
    }
    return parts.join(' · ');
  }
}

/// 一条批注连同它所属的材料，界面要显示「哪份材料、第几页」。
class _AnnotationEntry {
  const _AnnotationEntry({required this.annotation, required this.material});

  final Annotation annotation;
  final StudyMaterial material;
}

class _AnnotationsSection extends StatelessWidget {
  const _AnnotationsSection({
    required this.entries,
    required this.onOpen,
    required this.onRemove,
  });

  final List<_AnnotationEntry> entries;
  final ValueChanged<_AnnotationEntry> onOpen;
  final ValueChanged<Annotation> onRemove;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;

    if (entries.isEmpty) {
      return Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 1),
            child: JixuIcon(
              JixuGlyph.editNote,
              size: 18,
              color: scheme.onSurfaceVariant,
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              '还没有批注。打开材料后，点右上角可以给当前页记一条文字批注，'
              '也可以手写或高亮标注。',
              style: theme.textTheme.bodySmall?.copyWith(
                color: scheme.onSurfaceVariant,
                height: 1.5,
              ),
            ),
          ),
        ],
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (final entry in entries)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Material(
              key: ValueKey('annotation-${entry.annotation.id}'),
              color: scheme.surfaceContainerHighest.withValues(alpha: 0.35),
              borderRadius: BorderRadius.circular(12),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: () => onOpen(entry),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 8, 2, 8),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Padding(
                        padding: const EdgeInsets.only(top: 2),
                        child: JixuIcon(
                          _icon(entry.annotation),
                          size: 18,
                          color: annotationColor(entry.annotation.color),
                          strokeWidth: 2.0,
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              _title(entry.annotation),
                              maxLines: 3,
                              overflow: TextOverflow.ellipsis,
                              style: theme.textTheme.bodyMedium,
                            ),
                            const SizedBox(height: 3),
                            Text(
                              _location(entry),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: theme.textTheme.labelSmall?.copyWith(
                                color: scheme.onSurfaceVariant,
                              ),
                            ),
                          ],
                        ),
                      ),
                      IconButton(
                        key: ValueKey(
                          'annotation-delete-${entry.annotation.id}',
                        ),
                        onPressed: () => onRemove(entry.annotation),
                        icon: JixuIcon(
                          JixuGlyph.close,
                          size: 15,
                          color: scheme.onSurfaceVariant,
                        ),
                        tooltip: '删除批注',
                        visualDensity: VisualDensity.compact,
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }

  static JixuGlyph _icon(Annotation annotation) => switch (annotation.kind) {
    AnnotationKind.note => JixuGlyph.stickyNote,
    AnnotationKind.ink => JixuGlyph.pen,
    AnnotationKind.highlight => JixuGlyph.highlighter,
  };

  static String _title(Annotation annotation) {
    if (annotation.kind == AnnotationKind.note) return annotation.note ?? '';
    return annotation.kind == AnnotationKind.ink ? '手写标注' : '高亮标注';
  }

  /// 图片没有页码，只报材料名；PDF 报页码，点开就回到那一页。
  static String _location(_AnnotationEntry entry) {
    if (entry.material.kind != MaterialKind.pdf) return entry.material.name;
    return '${entry.material.name} · 第 ${entry.annotation.page} 页';
  }
}

/// 新建纯笔记时对话框返回的内容。
class _NoteDraft {
  const _NoteDraft({required this.name, required this.body});

  final String name;
  final String body;
}

class _NoteDraftDialog extends StatefulWidget {
  const _NoteDraftDialog();

  @override
  State<_NoteDraftDialog> createState() => _NoteDraftDialogState();
}

class _NoteDraftDialogState extends State<_NoteDraftDialog> {
  final _name = TextEditingController(text: '笔记');
  final _body = TextEditingController();

  @override
  void dispose() {
    _name.dispose();
    _body.dispose();
    super.dispose();
  }

  void _save() {
    final name = _name.text.trim();
    Navigator.of(context)
        .pop(_NoteDraft(name: name.isEmpty ? '笔记' : name, body: _body.text));
  }

  @override
  Widget build(BuildContext context) {
    // 软键盘弹出后会挤掉一半高度：对话框可滚动、正文框给一个更矮的下限，
    // 否则内容被压扁，按钮还会叠在输入框上。
    return AlertDialog(
      scrollable: true,
      insetPadding: const EdgeInsets.symmetric(horizontal: 40, vertical: 12),
      title: Row(
        children: [
          JixuIcon(
            JixuGlyph.note,
            size: 20,
            color: Theme.of(context).colorScheme.primary,
            strokeWidth: 2.0,
          ),
          const SizedBox(width: 8),
          const Text('写一份笔记'),
        ],
      ),
      content: SizedBox(
        width: 520,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              key: const Key('note-name'),
              controller: _name,
              decoration: const InputDecoration(labelText: '名称'),
            ),
            const SizedBox(height: 12),
            TextField(
              key: const Key('note-body'),
              controller: _body,
              autofocus: true,
              minLines: 4,
              maxLines: 8,
              decoration: const InputDecoration(hintText: '这节课的提纲、老师强调的点…'),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          key: const Key('note-cancel'),
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('取消'),
        ),
        FilledButton(
          key: const Key('note-save'),
          onPressed: _save,
          child: const Text('建好'),
        ),
      ],
    );
  }
}

class _CitationDialog extends StatefulWidget {
  const _CitationDialog({required this.materialName, required this.initial});

  final String materialName;
  final Citation initial;

  @override
  State<_CitationDialog> createState() => _CitationDialogState();
}

class _CitationDialogState extends State<_CitationDialog> {
  late final _authors = TextEditingController(text: widget.initial.authors);
  late final _title = TextEditingController(text: widget.initial.title);
  late final _year = TextEditingController(text: widget.initial.year);
  late final _source = TextEditingController(text: widget.initial.source);
  late final _doi = TextEditingController(text: widget.initial.doi);
  late final _url = TextEditingController(text: widget.initial.url);

  @override
  void dispose() {
    _authors.dispose();
    _title.dispose();
    _year.dispose();
    _source.dispose();
    _doi.dispose();
    _url.dispose();
    super.dispose();
  }

  void _save() {
    Navigator.of(context).pop(
      Citation(
        authors: _authors.text.trim(),
        title: _title.text.trim(),
        year: _year.text.trim(),
        source: _source.text.trim(),
        doi: _doi.text.trim(),
        url: _url.text.trim(),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return AlertDialog(
      title: Row(
        children: [
          JixuIcon(
            JixuGlyph.bookmark,
            size: 20,
            color: theme.colorScheme.primary,
            strokeWidth: 2.0,
          ),
          const SizedBox(width: 8),
          const Text('引用信息'),
        ],
      ),
      content: SizedBox(
        width: 520,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                '以后写作业要标出处时，不用再翻回原文找。',
                style: theme.textTheme.bodySmall?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                '《${widget.materialName}》',
                style: theme.textTheme.titleSmall,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
              ),
              const SizedBox(height: 12),
              TextField(
                key: const Key('citation-authors'),
                controller: _authors,
                decoration: const InputDecoration(
                  labelText: '作者',
                  hintText: '张三, 李四',
                ),
              ),
              const SizedBox(height: 10),
              TextField(
                key: const Key('citation-title'),
                controller: _title,
                decoration: const InputDecoration(labelText: '标题'),
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      key: const Key('citation-year'),
                      controller: _year,
                      decoration: const InputDecoration(labelText: '年份'),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    flex: 2,
                    child: TextField(
                      key: const Key('citation-source'),
                      controller: _source,
                      decoration: const InputDecoration(
                        labelText: '出处',
                        hintText: '期刊 / 会议 / 课程',
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              TextField(
                key: const Key('citation-doi'),
                controller: _doi,
                decoration: const InputDecoration(labelText: 'DOI'),
              ),
              const SizedBox(height: 10),
              TextField(
                key: const Key('citation-url'),
                controller: _url,
                decoration: const InputDecoration(
                  labelText: '链接',
                  hintText: 'https://…',
                ),
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          key: const Key('citation-cancel'),
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('取消'),
        ),
        FilledButton(
          key: const Key('citation-save'),
          onPressed: _save,
          child: const Text('保存'),
        ),
      ],
    );
  }
}

/// 自动算出来的“接着上次”，不要求用户填。
class _ResumeCard extends StatelessWidget {
  const _ResumeCard({required this.resume, this.onContinue});

  final ResumePoint? resume;
  final VoidCallback? onContinue;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final point = resume;

    if (point == null) {
      return Container(
        key: const Key('resume-card'),
        width: double.infinity,
        padding: const EdgeInsets.fromLTRB(14, 14, 14, 14),
        decoration: BoxDecoration(
          color: scheme.surfaceContainerHighest.withValues(alpha: 0.3),
          borderRadius: BorderRadius.circular(16),
          border: Border.all(
            color: scheme.outlineVariant.withValues(alpha: 0.7),
          ),
        ),
        child: Row(
          children: [
            Container(
              width: 34,
              height: 34,
              decoration: BoxDecoration(
                color: scheme.surfaceContainerHighest.withValues(alpha: 0.7),
                shape: BoxShape.circle,
              ),
              child: JixuIcon(
                JixuGlyph.continuePath,
                size: 19,
                color: scheme.onSurfaceVariant,
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Text(
                '打开材料后会自动记下读到哪里，不用手动填。',
                style: theme.textTheme.bodySmall?.copyWith(
                  color: scheme.onSurfaceVariant,
                  height: 1.5,
                ),
              ),
            ),
          ],
        ),
      );
    }

    final icon = switch (point.kind) {
      ResumeKind.reading => JixuGlyph.book,
      ResumeKind.listening => JixuGlyph.audio,
      ResumeKind.viewing => JixuGlyph.image,
      ResumeKind.note => JixuGlyph.note,
      ResumeKind.nextStep => JixuGlyph.checklist,
      ResumeKind.done => JixuGlyph.check,
    };
    final detail = point.detail;

    return Container(
      key: const Key('resume-card'),
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(14, 12, 10, 12),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [
            scheme.primary.withValues(alpha: 0.12),
            scheme.tertiary.withValues(alpha: 0.06),
          ],
        ),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: scheme.primary.withValues(alpha: 0.24)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              color: scheme.primary,
              shape: BoxShape.circle,
            ),
            child: JixuIcon(
              icon,
              size: 19,
              color: scheme.onPrimary,
              strokeWidth: 2.0,
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  point.text,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.bodyMedium?.copyWith(
                    fontWeight: FontWeight.w600,
                  ),
                ),
                if (detail != null && detail.isNotEmpty) ...[
                  const SizedBox(height: 2),
                  Text(
                    detail,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: theme.textTheme.labelSmall?.copyWith(
                      color: scheme.onSurfaceVariant,
                    ),
                  ),
                ],
              ],
            ),
          ),
          if (onContinue != null)
            Padding(
              padding: const EdgeInsets.only(left: 8),
              child: FilledButton.tonalIcon(
                key: const Key('resume-continue'),
                onPressed: onContinue,
                icon: JixuIcon(JixuGlyph.play, size: 14),
                label: const Text('继续'),
              ),
            ),
        ],
      ),
    );
  }
}

class _FieldLabel extends StatelessWidget {
  const _FieldLabel(this.text, {this.glyph});

  final String text;
  final JixuGlyph? glyph;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final color = theme.colorScheme.onSurfaceVariant;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (glyph != null) ...[
          JixuIcon(glyph!, size: 16, color: color, strokeWidth: 2.0),
          const SizedBox(width: 6),
        ],
        Text(
          text,
          style: theme.textTheme.labelLarge?.copyWith(
            color: color,
            fontWeight: FontWeight.w600,
            letterSpacing: 0.3,
          ),
        ),
      ],
    );
  }
}

class _NextStepTile extends StatelessWidget {
  const _NextStepTile({
    required this.step,
    required this.done,
    required this.onToggle,
    required this.onRemove,
  });

  final String step;
  final bool done;
  final VoidCallback onToggle;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return AnimatedContainer(
      duration: JixuMotion.of(context, JixuMotion.quick),
      curve: Curves.easeOutCubic,
      margin: const EdgeInsets.only(bottom: 2),
      decoration: BoxDecoration(
        color: done
            ? scheme.surfaceContainerHighest.withValues(alpha: 0.35)
            : Colors.transparent,
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        children: [
          Checkbox(
            value: done,
            visualDensity: VisualDensity.compact,
            onChanged: (_) => onToggle(),
          ),
          Expanded(
            child: Text(
              step,
              style: theme.textTheme.bodyMedium?.copyWith(
                decoration: done ? TextDecoration.lineThrough : null,
                color: done ? scheme.onSurfaceVariant : null,
              ),
            ),
          ),
          IconButton(
            onPressed: onRemove,
            icon: JixuIcon(
              JixuGlyph.close,
              size: 17,
              color: scheme.onSurfaceVariant,
            ),
            tooltip: '删除这一步',
            visualDensity: VisualDensity.compact,
          ),
        ],
      ),
    );
  }
}

class _DueButton extends StatelessWidget {
  const _DueButton({
    required this.due,
    required this.date,
    required this.onPick,
    required this.onClear,
  });

  final DueInfo? due;
  final DateTime? date;
  final VoidCallback onPick;
  final VoidCallback onClear;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final tone = due?.tone;
    final color = tone == null
        ? scheme.onSurfaceVariant
        : dueColor(scheme, tone);

    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        OutlinedButton.icon(
          onPressed: onPick,
          icon: JixuIcon(
            JixuGlyph.calendar,
            size: 18,
            color: color,
            strokeWidth: 2.0,
          ),
          label: Text(
            date == null ? '设置截止日期' : '${formatDate(date!)}截止',
            style: TextStyle(color: color),
          ),
          style: OutlinedButton.styleFrom(
            side: BorderSide(
              color: tone == null
                  ? scheme.outlineVariant
                  : color.withValues(alpha: 0.4),
            ),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(24),
            ),
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          ),
        ),
        if (due != null)
          IconButton(
            onPressed: onClear,
            icon: JixuIcon(
              JixuGlyph.close,
              size: 15,
              color: scheme.onSurfaceVariant,
            ),
            tooltip: '清除截止日期',
            visualDensity: VisualDensity.compact,
          ),
      ],
    );
  }
}

class _SaveStatus extends StatelessWidget {
  const _SaveStatus({required this.state});

  final _SaveState state;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final (glyph, label, color) = switch (state) {
      _SaveState.dirty => (JixuGlyph.pen, '待保存', scheme.onSurfaceVariant),
      _SaveState.saving => (JixuGlyph.saving, '保存中', scheme.onSurfaceVariant),
      _SaveState.saved => (JixuGlyph.check, '已保存', scheme.primary),
    };
    return AnimatedSwitcher(
      duration: JixuMotion.of(context, JixuMotion.quick),
      child: Row(
        key: ValueKey(state),
        mainAxisSize: MainAxisSize.min,
        children: [
          JixuIcon(glyph, size: 15, color: color, strokeWidth: 2.0),
          const SizedBox(width: 4),
          Text(
            label,
            style: theme.textTheme.labelSmall?.copyWith(color: color),
          ),
        ],
      ),
    );
  }
}
