import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../domain/task.dart';
import '../state/material_providers.dart';
import '../state/task_providers.dart';
import 'icons.dart';
import 'material_reader_page.dart';
import 'motion.dart';
import 'new_task_dialog.dart';
import 'resume.dart';
import 'task_detail.dart';
import 'task_list_view.dart';

/// 应用主界面：宽屏左右分栏，窄屏列表进详情。
class TaskHomePage extends ConsumerStatefulWidget {
  const TaskHomePage({super.key});

  static const double wideBreakpoint = 900;

  @override
  ConsumerState<TaskHomePage> createState() => _TaskHomePageState();
}

class _TaskHomePageState extends ConsumerState<TaskHomePage> {
  Timer? _midnight;

  @override
  void initState() {
    super.initState();
    _scheduleMidnightRefresh();
    // 启动时清扫没有任务再引用的材料副本：撤销提示在无障碍朗读下不会自动消失，
    // 那一刻不会触发回收，靠这里兜底；崩溃留下的孤儿文件也一并清掉。
    Future.microtask(() async {
      try {
        await ref.read(materialReleaserProvider).sweep();
      } catch (_) {
        // 清扫失败不影响使用，下次启动还会再试。
      }
    });
  }

  @override
  void dispose() {
    _midnight?.cancel();
    super.dispose();
  }

  /// 截止标签是「今天/明天/已过期」，按当天算的；开着过夜要重算一次，
  /// 否则第二天还显示昨天的判断。
  void _scheduleMidnightRefresh() {
    final now = DateTime.now();
    final nextMidnight = DateTime(now.year, now.month, now.day + 1);
    _midnight = Timer(
      nextMidnight.difference(now) + const Duration(seconds: 1),
      () {
        if (!mounted) return;
        setState(() {});
        _scheduleMidnightRefresh();
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(tasksProvider);
    final selectedId = ref.watch(selectedTaskIdProvider);
    final tasks = async.value ?? const <Task>[];
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;

    return LayoutBuilder(
      builder: (context, constraints) {
        final wide = constraints.maxWidth >= TaskHomePage.wideBreakpoint;
        final selected = wide ? _resolveSelected(tasks, selectedId) : null;
        return Scaffold(
          appBar: AppBar(
            title: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  width: 30,
                  height: 30,
                  decoration: BoxDecoration(
                    gradient: LinearGradient(
                      begin: Alignment.topLeft,
                      end: Alignment.bottomRight,
                      colors: [
                        scheme.primary,
                        Color.lerp(scheme.primary, scheme.tertiary, 0.7)!,
                      ],
                    ),
                    borderRadius: BorderRadius.circular(9),
                    boxShadow: [
                      BoxShadow(
                        color: scheme.primary.withValues(alpha: 0.28),
                        blurRadius: 8,
                        offset: const Offset(0, 2),
                      ),
                    ],
                  ),
                  child: JixuIcon(
                    JixuGlyph.brand,
                    size: 18,
                    color: scheme.onPrimary,
                    strokeWidth: 2.0,
                    accent: scheme.onPrimary.withValues(alpha: 0.55),
                  ),
                ),
                const SizedBox(width: 10),
                const Flexible(
                  child: Text(
                    '继续吧',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ],
            ),
          ),
          body: _buildBody(context, ref, async, tasks, wide, selected),
          // 宽屏把「新建任务」收进列表栏，浮在整屏右下角会盖住右侧详情。
          floatingActionButton: wide
              ? null
              : FloatingActionButton.extended(
                  onPressed: () => _createTask(context, ref, wide: wide),
                  icon: JixuIcon(
                    JixuGlyph.plus,
                    size: 20,
                    color: scheme.onPrimaryContainer,
                  ),
                  label: const Text('新建任务'),
                ),
        );
      },
    );
  }

  Widget _buildBody(
    BuildContext context,
    WidgetRef ref,
    AsyncValue<List<Task>> async,
    List<Task> tasks,
    bool wide,
    Task? selected,
  ) {
    if (async.hasError && !async.hasValue) {
      return _ErrorState(
        message: '任务读取失败',
        onRetry: () => ref.invalidate(tasksProvider),
      );
    }
    if (!async.hasValue) {
      return const _LoadingState();
    }
    if (tasks.isEmpty) {
      return _EmptyState(onCreate: () => _createTask(context, ref, wide: wide));
    }

    final list = TaskListView(
      tasks: tasks,
      selectedId: selected?.id,
      onOpen: (task) => _openTask(context, ref, task, wide: wide),
      onContinue: (task) => _continueTask(context, task),
    );
    final recent = _recentResume(tasks);
    final listWithBanner = Column(
      children: [
        if (recent != null)
          _ResumeBanner(
            task: recent.task,
            resume: recent.resume,
            onContinue: () => _continueTask(context, recent.task),
          ),
        Expanded(child: list),
      ],
    );
    if (!wide) return listWithBanner;

    return Row(
      children: [
        SizedBox(
          width: 380,
          child: ColoredBox(
            color: Theme.of(context).colorScheme.surfaceContainerLow,
            child: Stack(
              children: [
                Positioned.fill(child: listWithBanner),
                Positioned(
                  right: 12,
                  bottom: 12,
                  child: FloatingActionButton.extended(
                    onPressed: () => _createTask(context, ref, wide: wide),
                    icon: JixuIcon(
                      JixuGlyph.plus,
                      size: 20,
                      color: Theme.of(context).colorScheme.onPrimaryContainer,
                    ),
                    label: const Text('新建任务'),
                  ),
                ),
              ],
            ),
          ),
        ),
        const VerticalDivider(width: 1),
        Expanded(
          child: selected == null
              ? const _NoSelection()
              : TaskDetailBody(taskId: selected.id),
        ),
      ],
    );
  }

  void _openTask(
    BuildContext context,
    WidgetRef ref,
    Task task, {
    required bool wide,
  }) {
    if (wide) {
      ref.read(selectedTaskIdProvider.notifier).select(task.id);
      return;
    }
    Navigator.of(context).push(
      MaterialPageRoute<void>(builder: (_) => TaskDetailPage(taskId: task.id)),
    );
  }

  /// 一键续学：直接回到材料那一页/那一秒，不经过详情。
  void _continueTask(BuildContext context, Task task) {
    final resume = resumePointOf(task);
    final materialId = resume?.materialId;
    if (resume == null || materialId == null) return;
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => MaterialReaderPage(
          taskId: task.id,
          materialId: materialId,
          initialPage: resume.page,
        ),
      ),
    );
  }

  /// 最近 12 小时内有可续位置的任务，用来做首页「接着上次」。
  static ({Task task, ResumePoint resume})? _recentResume(List<Task> tasks) {
    final now = DateTime.now().toUtc();
    ({Task task, ResumePoint resume})? best;
    for (final task in tasks) {
      final resume = resumePointOf(task);
      if (resume == null || !resume.canContinue) continue;
      if (now.difference(task.updatedAt) > const Duration(hours: 12)) continue;
      if (best == null || task.updatedAt.isAfter(best.task.updatedAt)) {
        best = (task: task, resume: resume);
      }
    }
    return best;
  }

  Future<void> _createTask(
    BuildContext context,
    WidgetRef ref, {
    required bool wide,
  }) async {
    final courses = <String>{
      for (final task in ref.read(tasksProvider).value ?? const <Task>[])
        if ((task.course ?? '').trim().isNotEmpty) task.course!.trim(),
    }.toList()..sort();

    final task = await showNewTaskDialog(context, courses: courses);
    if (task == null) return;
    try {
      await ref.read(taskRepositoryProvider).save(task);
    } catch (_) {
      if (!context.mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(const SnackBar(content: Text('没创建成功，请重试')));
      return;
    }
    if (!context.mounted) return;

    if (wide) {
      ref.read(selectedTaskIdProvider.notifier).select(task.id);
    } else {
      await Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => TaskDetailPage(taskId: task.id),
        ),
      );
    }
  }

  /// 选中的任务被删掉时回落到第一条，右侧不留空白。
  static Task? _resolveSelected(List<Task> tasks, String? id) {
    for (final task in tasks) {
      if (task.id == id) return task;
    }
    return tasks.isEmpty ? null : tasks.first;
  }
}

/// 首页顶部「接着上次」：最近一次学习停在哪，一键回到那里。
class _ResumeBanner extends StatelessWidget {
  const _ResumeBanner({
    required this.task,
    required this.resume,
    required this.onContinue,
  });

  final Task task;
  final ResumePoint resume;
  final VoidCallback onContinue;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 8, 8, 0),
      child: FadeSlideIn(
        child: PressableScale(
          child: Material(
            key: const Key('resume-banner'),
            color: Colors.transparent,
            borderRadius: BorderRadius.circular(16),
            clipBehavior: Clip.antiAlias,
            child: Ink(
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
                border: Border.all(
                  color: scheme.primary.withValues(alpha: 0.22),
                ),
              ),
              child: InkWell(
                onTap: onContinue,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 10, 10, 10),
                  child: Row(
                    children: [
                      Container(
                        width: 36,
                        height: 36,
                        decoration: BoxDecoration(
                          color: scheme.primary,
                          shape: BoxShape.circle,
                          boxShadow: [
                            BoxShadow(
                              color: scheme.primary.withValues(alpha: 0.3),
                              blurRadius: 10,
                              offset: const Offset(0, 3),
                            ),
                          ],
                        ),
                        child: JixuIcon(
                          JixuGlyph.play,
                          size: 20,
                          color: scheme.onPrimary,
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              '接着上次',
                              style: theme.textTheme.labelMedium?.copyWith(
                                color: scheme.primary,
                                fontWeight: FontWeight.w700,
                                letterSpacing: 0.4,
                              ),
                            ),
                            const SizedBox(height: 3),
                            Text(
                              task.title,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: theme.textTheme.titleSmall?.copyWith(
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              resume.text,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: theme.textTheme.labelSmall?.copyWith(
                                color: scheme.onSurfaceVariant,
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 8),
                      FilledButton(
                        key: const Key('resume-banner-continue'),
                        onPressed: onContinue,
                        style: FilledButton.styleFrom(
                          visualDensity: VisualDensity.compact,
                          minimumSize: const Size(0, 36),
                          padding: const EdgeInsets.symmetric(horizontal: 16),
                        ),
                        child: const Text('继续'),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _NoSelection extends StatelessWidget {
  const _NoSelection();

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 56,
            height: 56,
            decoration: BoxDecoration(
              color: scheme.surfaceContainerHighest.withValues(alpha: 0.5),
              shape: BoxShape.circle,
            ),
            child: JixuIcon(
              JixuGlyph.touch,
              size: 30,
              color: scheme.onSurfaceVariant,
            ),
          ),
          const SizedBox(height: 12),
          Text(
            '从左侧选一个任务',
            style: theme.textTheme.bodyMedium?.copyWith(
              color: scheme.onSurfaceVariant,
            ),
          ),
        ],
      ),
    );
  }
}

class _EmptyState extends StatelessWidget {
  const _EmptyState({required this.onCreate});

  final VoidCallback onCreate;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Center(
      child: FadeSlideIn(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 360),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  width: 96,
                  height: 96,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    gradient: RadialGradient(
                      colors: [
                        scheme.primary.withValues(alpha: 0.18),
                        scheme.primary.withValues(alpha: 0.03),
                      ],
                    ),
                    border: Border.all(
                      color: scheme.primary.withValues(alpha: 0.18),
                    ),
                  ),
                  child: JixuIcon(
                    JixuGlyph.stack,
                    size: 54,
                    color: scheme.primary,
                    strokeWidth: 1.5,
                    accent: scheme.tertiary,
                  ),
                ),
                const SizedBox(height: 20),
                Text('还没有任务', style: theme.textTheme.titleMedium),
                const SizedBox(height: 8),
                Text(
                  '把一节课、一份讲义变成可以接着做的地方。\n下次打开，直接从停下的那一页继续。',
                  textAlign: TextAlign.center,
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: scheme.onSurfaceVariant,
                    height: 1.6,
                  ),
                ),
                const SizedBox(height: 24),
                FilledButton.icon(
                  onPressed: onCreate,
                  icon: JixuIcon(
                    JixuGlyph.plus,
                    size: 18,
                    color: scheme.onPrimary,
                  ),
                  label: const Text('新建任务'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _LoadingState extends StatelessWidget {
  const _LoadingState();

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const SizedBox(
            width: 28,
            height: 28,
            child: CircularProgressIndicator(strokeWidth: 2.6),
          ),
          const SizedBox(height: 14),
          Text(
            '正在读取任务…',
            style: theme.textTheme.bodySmall?.copyWith(
              color: theme.colorScheme.onSurfaceVariant,
            ),
          ),
        ],
      ),
    );
  }
}

class _ErrorState extends StatelessWidget {
  const _ErrorState({required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 56,
            height: 56,
            decoration: BoxDecoration(
              color: scheme.errorContainer,
              shape: BoxShape.circle,
            ),
            child: JixuIcon(
              JixuGlyph.error,
              size: 28,
              color: scheme.onErrorContainer,
            ),
          ),
          const SizedBox(height: 14),
          Text(message, style: theme.textTheme.bodyMedium),
          const SizedBox(height: 14),
          OutlinedButton.icon(
            onPressed: onRetry,
            icon: JixuIcon(JixuGlyph.undo, size: 17),
            label: const Text('重试'),
          ),
        ],
      ),
    );
  }
}
