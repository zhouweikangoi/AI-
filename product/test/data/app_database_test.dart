import 'dart:io';

import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/data/app_database.dart';
import 'package:jixu_app/src/data/task_repository.dart';
import 'package:jixu_app/src/domain/task.dart';
import 'package:path/path.dart' as p;

void main() {
  test('文件数据库开启 WAL 与 NORMAL 同步，表结构完整', () async {
    final directory = Directory.systemTemp.createTempSync('jixu_db_pragma_');
    final file = File(p.join(directory.path, 'jixu.sqlite'));
    final database = AppDatabase(NativeDatabase(file));
    addTearDown(() async {
      await database.close();
      if (directory.existsSync()) directory.deleteSync(recursive: true);
    });

    final journal = await database
        .customSelect('PRAGMA journal_mode')
        .getSingle();
    final synchronous = await database
        .customSelect('PRAGMA synchronous')
        .getSingle();
    final table = await database
        .customSelect(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tasks'",
        )
        .get();
    expect(journal.data.values.first.toString().toLowerCase(), 'wal');
    expect(synchronous.data.values.first, 1, reason: 'NORMAL = 1');
    expect(table, hasLength(1));
  });

  test('任务表列与领域字段一一对应，可用于过滤和排序', () {
    final database = AppDatabase(NativeDatabase.memory());
    addTearDown(database.close);

    final rows = database.taskRows;
    expect(rows.id.name, 'id');
    expect(rows.title.name, 'title');
    expect(rows.course.name, 'course');
    expect(rows.dueAt.name, 'due_at');
    expect(rows.payload.name, 'payload');
    expect(rows.deleted.name, 'deleted');
    expect(rows.createdAt.name, 'created_at');
    expect(rows.updatedAt.name, 'updated_at');
    expect(rows.primaryKey.map((column) => column.name), ['id']);
    expect(rows.tableName, 'tasks');
  });

  test('同一数据库上多次写入后读取到最新版本', () async {
    final database = AppDatabase(NativeDatabase.memory());
    addTearDown(database.close);
    final repository = DriftTaskRepository(database);
    final now = DateTime.utc(2026, 12, 21, 9);

    await repository.save(Task.create(id: 't', now: now, title: '第一版'));
    await repository.save(
      Task.create(id: 't', now: now, title: '第二版', course: '机器学习'),
    );

    final all = await repository.loadAll();
    expect(all, hasLength(1));
    expect(all.single.title, '第二版');
    expect(all.single.course, '机器学习');
  });
}
