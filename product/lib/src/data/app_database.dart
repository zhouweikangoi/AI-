import 'package:drift/drift.dart';
import 'package:drift_flutter/drift_flutter.dart';

import 'app_paths.dart';

part 'app_database.g.dart';

/// 任务表。
///
/// `payload` 存完整 Task JSON，是唯一的事实来源；其余列只用于过滤、排序和分组。
/// 领域模型加字段时不必立刻迁移表结构，而常用查询仍然走 SQL 而不是全表扫 JSON。
@DataClassName('TaskRecord')
class TaskRows extends Table {
  @override
  String get tableName => 'tasks';
  TextColumn get id => text()();

  TextColumn get title => text().withDefault(const Constant(''))();

  TextColumn get course => text().nullable()();

  /// 本地自然日 YYYY-MM-DD，可直接按字符串比较排序。
  TextColumn get dueAt => text().nullable()();

  TextColumn get payload => text()();

  BoolColumn get deleted => boolean().withDefault(const Constant(false))();

  DateTimeColumn get createdAt => dateTime()();

  DateTimeColumn get updatedAt => dateTime()();

  @override
  Set<Column<Object>> get primaryKey => {id};
}

@DriftDatabase(tables: [TaskRows])
class AppDatabase extends _$AppDatabase {
  AppDatabase([QueryExecutor? executor]) : super(executor ?? _openConnection());

  @override
  int get schemaVersion => 1;

  @override
  MigrationStrategy get migration => MigrationStrategy(
        onCreate: (m) async {
          await m.createAll();
        },
        beforeOpen: (details) async {
          // WAL：写入不阻塞读取，异常退出时已提交的数据也不会丢。
          // 放这里而不是 setup 回调，Linux/Windows/Android 走同一条路径。
          await customStatement('PRAGMA journal_mode = WAL');
          await customStatement('PRAGMA synchronous = NORMAL');
        },
      );
}

QueryExecutor _openConnection() => driftDatabase(
      name: 'jixu',
      native: const DriftNativeOptions(databaseDirectory: appDataDirectory),
    );
