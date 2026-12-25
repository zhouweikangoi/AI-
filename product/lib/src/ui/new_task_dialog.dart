import 'package:material_ui/material_ui.dart';
import 'package:uuid/uuid.dart';

import '../domain/task.dart';
import 'format.dart';
import 'icons.dart';

/// 弹窗只在「够宽也够高」的窗口里用：手机上 targetSdk 35+ 是 edge-to-edge，
/// 软键盘弹出时窗口不再缩放，弹窗会被键盘盖住、按钮点不到，所以手机一律整页。
///
/// 高度门槛取 600：横屏手机（约 373~411dp）仍走整页，桌面默认的 1280x720
/// 窗口（客户区 688dp）则能用上弹窗，不必因为比 720 矮一点就变整页。
const _dialogMinWidth = 600.0;
const _dialogMinHeight = 600.0;

/// 新建任务：只问三件事，细节进详情页再补。
Future<Task?> showNewTaskDialog(
  BuildContext context, {
  List<String> courses = const [],
}) {
  final size = MediaQuery.sizeOf(context);
  if (size.width < _dialogMinWidth || size.height < _dialogMinHeight) {
    return Navigator.of(context).push<Task>(
      MaterialPageRoute<Task>(
        fullscreenDialog: true,
        builder: (_) => Scaffold(
          appBar: AppBar(title: const Text('新建任务')),
          body: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(24, 12, 24, 24),
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 520),
                child: _NewTaskForm(courses: courses),
              ),
            ),
          ),
        ),
      ),
    );
  }
  return showDialog<Task>(
    context: context,
    builder: (_) => AlertDialog(
      title: const Text('新建任务'),
      scrollable: true,
      content: SizedBox(width: 420, child: _NewTaskForm(courses: courses)),
    ),
  );
}

class _NewTaskForm extends StatefulWidget {
  const _NewTaskForm({required this.courses});

  final List<String> courses;

  @override
  State<_NewTaskForm> createState() => _NewTaskFormState();
}

class _NewTaskFormState extends State<_NewTaskForm> {
  final _titleController = TextEditingController();
  final _courseController = TextEditingController();
  DateTime? _due;

  @override
  void dispose() {
    _titleController.dispose();
    _courseController.dispose();
    super.dispose();
  }

  void _submit() {
    final title = _titleController.text.trim();
    if (title.isEmpty) return;
    final course = _courseController.text.trim();
    Navigator.of(context).pop(
      Task.create(
        id: const Uuid().v4(),
        now: DateTime.now().toUtc(),
        title: title,
        course: course.isEmpty ? null : course,
        dueAt: _due == null ? null : todayYmd(now: _due),
      ),
    );
  }

  Future<void> _pickDue() async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: _due ?? now,
      firstDate: DateTime(now.year - 1),
      lastDate: DateTime(now.year + 5),
      helpText: '选择截止日期',
    );
    if (picked == null || !mounted) return;
    setState(() => _due = picked);
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        TextField(
          key: const Key('new-task-title'),
          controller: _titleController,
          autofocus: true,
          textInputAction: TextInputAction.done,
          onSubmitted: (_) => _submit(),
          decoration: const InputDecoration(
            labelText: '任务名称',
            hintText: '例如：机器学习 第三章',
          ),
        ),
        const SizedBox(height: 14),
        TextField(
          controller: _courseController,
          decoration: const InputDecoration(labelText: '课程（可选）'),
        ),
        if (widget.courses.isNotEmpty) ...[
          const SizedBox(height: 10),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              for (final course in widget.courses)
                ActionChip(
                  label: Text(course),
                  onPressed: () =>
                      setState(() => _courseController.text = course),
                ),
            ],
          ),
        ],
        const SizedBox(height: 10),
        Row(
          children: [
            TextButton.icon(
              onPressed: _pickDue,
              icon: JixuIcon(
                JixuGlyph.calendar,
                size: 18,
                color: Theme.of(context).colorScheme.primary,
                strokeWidth: 2.0,
              ),
              label: Text(_due == null ? '设置截止日期' : formatDate(_due!)),
            ),
            if (_due != null)
              IconButton(
                onPressed: () => setState(() => _due = null),
                icon: JixuIcon(
                  JixuGlyph.close,
                  size: 15,
                  color: Theme.of(context).colorScheme.onSurfaceVariant,
                ),
                tooltip: '清除截止日期',
                visualDensity: VisualDensity.compact,
              ),
          ],
        ),
        const SizedBox(height: 8),
        Row(
          mainAxisAlignment: MainAxisAlignment.end,
          children: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('取消'),
            ),
            const SizedBox(width: 8),
            ValueListenableBuilder<TextEditingValue>(
              valueListenable: _titleController,
              builder: (context, value, _) => FilledButton(
                onPressed: value.text.trim().isEmpty ? null : _submit,
                child: const Text('创建'),
              ),
            ),
          ],
        ),
      ],
    );
  }
}
