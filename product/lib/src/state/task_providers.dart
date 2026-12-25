import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../data/app_database.dart';
import '../data/task_repository.dart';
import '../domain/task.dart';

/// 本地数据库。测试里整体覆盖为内存实现，不会真的打开文件。
final databaseProvider = Provider<AppDatabase>((ref) {
  final database = AppDatabase();
  ref.onDispose(database.close);
  return database;
});

final taskRepositoryProvider = Provider<TaskRepository>(
  (ref) => DriftTaskRepository(ref.watch(databaseProvider)),
);

/// 未删除的全部任务，随数据库变化自动推送。
final tasksProvider = StreamProvider<List<Task>>(
  (ref) => ref.watch(taskRepositoryProvider).watchAll(),
);

/// 宽屏时列表与详情同屏，用选中的任务 id 连接两者。
class SelectedTaskId extends Notifier<String?> {
  @override
  String? build() => null;

  void select(String? id) => state = id;
}

final selectedTaskIdProvider =
    NotifierProvider<SelectedTaskId, String?>(SelectedTaskId.new);
