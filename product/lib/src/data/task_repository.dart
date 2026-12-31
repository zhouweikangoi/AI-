import 'dart:convert';

import 'package:drift/drift.dart';

import '../domain/task.dart';
import 'app_database.dart';

/// 任务仓库：界面与存储之间的唯一接口。
///
/// 抽成接口有两个用途：测试里换成内存实现；以后接同步时替换实现而不动界面。
abstract interface class TaskRepository {
  /// 未删除的任务，按「截止日近的在前、没有截止日的在后、同一天按最近更新」排序。
  Stream<List<Task>> watchAll();

  Future<void> save(Task task);

  /// 软删除：只打删除标记，另一台设备不会把已删任务合并回来。
  Future<void> softDelete(String id, {DateTime? now});

  /// 全部任务，含已删除的。回收材料副本时要看全库引用关系。
  Future<List<Task>> loadAll();
}

class DriftTaskRepository implements TaskRepository {
  DriftTaskRepository(this._db);

  final AppDatabase _db;

  @override
  Stream<List<Task>> watchAll() {
    final query = _db.select(_db.taskRows)
      ..where((row) => row.deleted.equals(false));
    return query.watch().map((rows) {
      final tasks = rows.map(_toTask).toList()..sort(compareTasks);
      return List.unmodifiable(tasks);
    });
  }

  @override
  Future<void> save(Task task) async {
    await _db
        .into(_db.taskRows)
        .insertOnConflictUpdate(
          TaskRowsCompanion.insert(
            id: task.id,
            title: Value(task.title),
            payload: jsonEncode(task.toJson()),
            createdAt: task.createdAt.toUtc(),
            updatedAt: task.updatedAt.toUtc(),
            course: Value(task.course),
            dueAt: Value(task.dueAt),
            deleted: Value(task.deleted),
          ),
        );
  }

  @override
  Future<void> softDelete(String id, {DateTime? now}) async {
    final row = await (_db.select(
      _db.taskRows,
    )..where((row) => row.id.equals(id))).getSingleOrNull();
    if (row == null) return;
    final task = _toTask(row);
    if (task.deleted) return;
    await save(
      task.copyWith(deleted: true, updatedAt: (now ?? DateTime.now()).toUtc()),
    );
  }

  @override
  Future<List<Task>> loadAll() async {
    final rows = await _db.select(_db.taskRows).get();
    return rows.map(_toTask).toList();
  }

  /// payload 是事实来源；Payload 读不出来时用列值兜底，
  /// 保证一条脏数据不会让整张列表消失。
  Task _toTask(TaskRecord row) {
    try {
      final decoded = jsonDecode(row.payload);
      if (decoded is Map<String, dynamic>) {
        final task = Task.fromJson(decoded);
        if (task.id == row.id) return task;
      }
    } catch (_) {
      // 不是合法 JSON、字段类型不对都落到下面的兜底逻辑，单行坏数据不拖垮整张列表。
    }
    return Task(
      id: row.id,
      title: row.title.isEmpty ? '未命名任务' : row.title,
      course: row.course,
      dueAt: row.dueAt,
      description: '',
      materials: const [],
      annotations: const [],
      nextSteps: const [],
      nextStepsDone: const [],
      progress: Progress(note: '', updatedAt: row.updatedAt),
      deleted: row.deleted,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    );
  }
}

/// 列表顺序：截止日近的在前；没有截止日的排最后；同一天按最近更新。
int compareTasks(Task a, Task b) {
  final aDue = a.dueAt;
  final bDue = b.dueAt;
  if (aDue != bDue) {
    if (aDue == null) return 1;
    if (bDue == null) return -1;
    final byDue = aDue.compareTo(bDue);
    if (byDue != 0) return byDue;
  }
  return b.updatedAt.compareTo(a.updatedAt);
}
