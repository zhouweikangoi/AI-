import 'package:material_ui/material_ui.dart';

import '../domain/task.dart';
import 'format.dart';
import 'icons.dart';
import 'motion.dart';
import 'resume.dart';

/// 任务列表：按课程分组，组内由仓库排好序（截止日近的在前）。
class TaskListView extends StatelessWidget {
  const TaskListView({
    super.key,
    required this.tasks,
    required this.onOpen,
    this.onContinue,
    this.selectedId,
  });

  final List<Task> tasks;
  final String? selectedId;
  final ValueChanged<Task> onOpen;

  /// 有可续位置时，卡片上的「继续」直接回到材料，不先进详情。
  final ValueChanged<Task>? onContinue;

  @override
  Widget build(BuildContext context) {
    final entries = _buildEntries(tasks);
    return ListView.builder(
      padding: const EdgeInsets.fromLTRB(8, 4, 8, 96),
      itemCount: entries.length,
      itemBuilder: (context, index) {
        final entry = entries[index];
        if (entry is _SectionHeader) {
          return _SectionTitle(title: entry.title, count: entry.count);
        }
        final task = (entry as _TaskEntry).task;
        return TaskTile(
          task: task,
          selected: task.id == selectedId,
          onTap: () => onOpen(task),
          onContinue: onContinue == null ? null : () => onContinue!(task),
        );
      },
    );
  }

  static List<_Entry> _buildEntries(List<Task> tasks) {
    final groups = <String, List<Task>>{};
    for (final task in tasks) {
      final key = (task.course ?? '').trim();
      (groups[key] ??= <Task>[]).add(task);
    }
    final named = groups.keys.where((key) => key.isNotEmpty).toList()..sort();
    final entries = <_Entry>[];
    for (final key in [...named, if (groups.containsKey('')) '']) {
      final items = groups[key]!;
      entries.add(
        _SectionHeader(title: key.isEmpty ? '未分类' : key, count: items.length),
      );
      for (final task in items) {
        entries.add(_TaskEntry(task));
      }
    }
    return entries;
  }
}

sealed class _Entry {
  const _Entry();
}

class _SectionHeader extends _Entry {
  const _SectionHeader({required this.title, required this.count});

  final String title;
  final int count;
}

class _TaskEntry extends _Entry {
  const _TaskEntry(this.task);

  final Task task;
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle({required this.title, required this.count});

  final String title;
  final int count;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final muted = scheme.onSurfaceVariant;
    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 20, 10, 8),
      child: Row(
        children: [
          Container(
            width: 3,
            height: 14,
            decoration: BoxDecoration(
              color: scheme.primary.withValues(alpha: 0.55),
              borderRadius: BorderRadius.circular(2),
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: theme.textTheme.labelLarge?.copyWith(
                color: muted,
                fontWeight: FontWeight.w600,
                letterSpacing: 0.4,
              ),
            ),
          ),
          const SizedBox(width: 8),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
            decoration: BoxDecoration(
              color: scheme.surfaceContainerHighest.withValues(alpha: 0.55),
              borderRadius: BorderRadius.circular(20),
            ),
            child: Text(
              '$count',
              style: theme.textTheme.labelSmall?.copyWith(color: muted),
            ),
          ),
        ],
      ),
    );
  }
}

class TaskTile extends StatelessWidget {
  const TaskTile({
    super.key,
    required this.task,
    required this.selected,
    required this.onTap,
    this.onContinue,
  });

  final Task task;
  final bool selected;
  final VoidCallback onTap;
  final VoidCallback? onContinue;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final due = dueInfo(task.dueAt);
    final accent = due == null
        ? scheme.outlineVariant
        : dueColor(scheme, due.tone);
    final muted = scheme.onSurfaceVariant;
    final resume = resumePointOf(task);
    final hasOwnText = _hasOwnText(task);
    final resumeInSnippet = !hasOwnText && (resume?.canContinue ?? false);
    final radius = BorderRadius.circular(14);
    final cardColor = theme.brightness == Brightness.dark
        ? scheme.surfaceContainerHigh
        : scheme.surfaceContainerLowest;

    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: PressableScale(
        child: AnimatedContainer(
          duration: JixuMotion.of(context, JixuMotion.quick),
          curve: Curves.easeOutCubic,
          decoration: BoxDecoration(
            color: selected
                ? scheme.secondaryContainer.withValues(alpha: 0.55)
                : cardColor,
            borderRadius: radius,
            border: Border.all(
              color: selected
                  ? scheme.primary.withValues(alpha: 0.35)
                  : scheme.outlineVariant.withValues(alpha: 0.55),
            ),
          ),
          child: Material(
            type: MaterialType.transparency,
            borderRadius: radius,
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: onTap,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(12, 11, 12, 11),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      width: 4,
                      height: 42,
                      margin: const EdgeInsets.only(top: 2, right: 10),
                      decoration: BoxDecoration(
                        color: accent,
                        borderRadius: BorderRadius.circular(3),
                      ),
                    ),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            task.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.titleMedium?.copyWith(
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          const SizedBox(height: 3),
                          Text(
                            _snippet(task, resume),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.bodySmall?.copyWith(
                              color: muted,
                            ),
                          ),
                          const SizedBox(height: 6),
                          Row(
                            children: [
                              Expanded(
                                child: Text(
                                  _meta(task, resume, resumeShown: resumeInSnippet),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: theme.textTheme.labelSmall?.copyWith(
                                    color: muted.withValues(alpha: 0.8),
                                  ),
                                ),
                              ),
                              if (onContinue != null &&
                                  resume != null &&
                                  resume.canContinue) ...[
                                const SizedBox(width: 4),
                                FilledButton.tonalIcon(
                                  key: ValueKey('continue-${task.id}'),
                                  onPressed: onContinue,
                                  icon: JixuIcon(JixuGlyph.play, size: 13),
                                  label: const Text('继续'),
                                  style: FilledButton.styleFrom(
                                    visualDensity: VisualDensity.compact,
                                    minimumSize: const Size(0, 30),
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 10,
                                    ),
                                    tapTargetSize:
                                        MaterialTapTargetSize.shrinkWrap,
                                    textStyle: theme.textTheme.labelSmall
                                        ?.copyWith(fontWeight: FontWeight.w600),
                                  ),
                                ),
                              ],
                            ],
                          ),
                        ],
                      ),
                    ),
                    if (due != null) ...[
                      const SizedBox(width: 8),
                      Padding(
                        padding: const EdgeInsets.only(top: 2),
                        child: _DueChip(info: due),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  /// 有没有用户自己写的进度备注或描述（有才用它们当副标题）。
  static bool _hasOwnText(Task task) {
    for (final raw in [task.progress.note, task.description]) {
      if (raw.split('\n').first.trim().isNotEmpty) return true;
    }
    return false;
  }

  /// 副标题：优先进度备注/描述；空白任务已经读过、听过时用续读位置，
  /// 别一边写「还没有开始」一边写「读到第 8 页」。
  static String _snippet(Task task, ResumePoint? resume) {
    for (final raw in [task.progress.note, task.description]) {
      final firstLine = raw.split('\n').first.trim();
      if (firstLine.isNotEmpty) return firstLine;
    }
    if (resume != null && resume.canContinue) return resume.text;
    return '还没有开始';
  }

  static String _meta(
    Task task,
    ResumePoint? resume, {
    required bool resumeShown,
  }) {
    final parts = <String>[];
    if (resume != null && !resumeShown) parts.add(resume.text);
    parts.add('${formatDateTime(task.updatedAt)} 更新');
    if (task.materials.isNotEmpty) parts.add('材料 ${task.materials.length}');
    if (task.liveAnnotations.isNotEmpty) {
      parts.add('批注 ${task.liveAnnotations.length}');
    }
    return parts.join(' · ');
  }
}

class _DueChip extends StatelessWidget {
  const _DueChip({required this.info});

  final DueInfo info;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
      decoration: BoxDecoration(
        color: dueSurface(scheme, info.tone),
        borderRadius: BorderRadius.circular(20),
        border: Border.all(
          color: dueColor(scheme, info.tone).withValues(alpha: 0.28),
        ),
      ),
      child: Text(
        info.short,
        style: TextStyle(
          fontSize: 11,
          fontWeight: FontWeight.w700,
          color: dueColor(scheme, info.tone),
        ),
      ),
    );
  }
}
