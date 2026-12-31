import 'dart:convert';
import 'dart:io';

import 'package:drift/drift.dart' show Value;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/data/app_database.dart';
import 'package:jixu_app/src/data/task_repository.dart';
import 'package:jixu_app/src/domain/task.dart';

/// 真实 SQLite（内存库）跑一遍仓库，覆盖 widget 测试碰不到的表结构与 SQL。
void main() {
  late AppDatabase database;
  late DriftTaskRepository repository;

  setUp(() {
    database = AppDatabase(NativeDatabase.memory());
    repository = DriftTaskRepository(database);
  });

  tearDown(() => database.close());

  Task task({
    required String id,
    required String title,
    String? course,
    String? dueAt,
    DateTime? updatedAt,
  }) {
    final now = DateTime.utc(2026, 12, 21, 9);
    return Task.create(
      id: id,
      now: now,
      title: title,
      course: course,
      dueAt: dueAt,
    ).copyWith(updatedAt: updatedAt ?? now);
  }

  test('保存后读回，字段与 JSON 完全一致', () async {
    final original = task(
      id: 't1',
      title: '机器学习 第三章',
      course: '机器学习',
      dueAt: '2026-12-23',
    );
    await repository.save(original);

    final tasks = await repository.watchAll().first;
    expect(tasks, hasLength(1));
    expect(tasks.single.toJson(), original.toJson());
  });

  test('重复保存同一条是更新而不是插入', () async {
    await repository.save(task(id: 't1', title: '原标题'));
    await repository.save(task(id: 't1', title: '新标题'));

    final tasks = await repository.watchAll().first;
    expect(tasks, hasLength(1));
    expect(tasks.single.title, '新标题');
  });

  test('软删除后列表里没有，但行还在库里留给同步', () async {
    await repository.save(task(id: 't1', title: '要删的'));
    await repository.save(task(id: 't2', title: '留下的'));

    await repository.softDelete('t1');

    final tasks = await repository.watchAll().first;
    expect(tasks.map((t) => t.id), ['t2']);

    final rows = await database.select(database.taskRows).get();
    expect(rows, hasLength(2));
    expect(rows.firstWhere((row) => row.id == 't1').deleted, isTrue);
  });

  test('软删除不存在的 id 不会凭空建行', () async {
    await repository.softDelete('ghost');

    final rows = await database.select(database.taskRows).get();
    expect(rows, isEmpty);
  });

  test('重复软删除保持幂等，不刷新更新时间', () async {
    final first = DateTime.utc(2026, 12, 21, 9);
    final second = DateTime.utc(2026, 12, 22, 9);
    await repository.save(task(id: 't1', title: '要删的'));

    await repository.softDelete('t1', now: first);
    await repository.softDelete('t1', now: second);

    final rows = await database.select(database.taskRows).get();
    expect(rows.single.deleted, isTrue);
    expect(rows.single.updatedAt.toUtc(), first);
  });

  test('列表按截止日排序，没有截止日的排最后', () async {
    final now = DateTime.utc(2026, 12, 21, 9);
    await repository.save(task(id: 'none', title: '无截止'));
    await repository.save(task(id: 'later', title: '晚', dueAt: '2026-12-30'));
    await repository.save(task(id: 'soon', title: '早', dueAt: '2026-12-22'));
    await repository.save(
      task(
        id: 'soon-old',
        title: '早但更旧',
        dueAt: '2026-12-22',
        updatedAt: now.subtract(const Duration(hours: 2)),
      ),
    );

    final tasks = await repository.watchAll().first;
    expect(tasks.map((t) => t.id), ['soon', 'soon-old', 'later', 'none']);
  });

  test('payload 损坏时用列值兜底，不让任务消失', () async {
    await database
        .into(database.taskRows)
        .insert(
          TaskRowsCompanion.insert(
            id: 'broken',
            title: Value('坏数据'),
            payload: '{不是 JSON',
            createdAt: DateTime.utc(2026, 12, 21),
            updatedAt: DateTime.utc(2026, 12, 21),
          ),
        );

    final tasks = await repository.watchAll().first;
    expect(tasks.single.id, 'broken');
    expect(tasks.single.title, '坏数据');
  });

  test('loadAll 含已删除任务，供回收副本时判断引用关系', () async {
    await repository.save(task(id: 'live', title: '留下的'));
    await repository.save(task(id: 'gone', title: '删掉的'));
    await repository.softDelete('gone');

    final all = await repository.loadAll();
    expect(all.map((t) => t.id).toSet(), {'live', 'gone'});
    expect(all.firstWhere((t) => t.id == 'gone').deleted, isTrue);
  });

  test('payload 里的 id 与行不一致时用列值兜底', () async {
    final other = task(id: 'other', title: '别的任务');
    await database
        .into(database.taskRows)
        .insert(
          TaskRowsCompanion.insert(
            id: 'row-id',
            title: const Value('行里的标题'),
            payload: jsonEncode(other.toJson()),
            createdAt: DateTime.utc(2026, 12, 21),
            updatedAt: DateTime.utc(2026, 12, 21),
          ),
        );

    final tasks = await repository.watchAll().first;
    expect(tasks.single.id, 'row-id');
    expect(tasks.single.title, '行里的标题');
  });

  test('payload 字段类型不对时也只影响这一行，不会让整张列表消失', () async {
    await repository.save(task(id: 'good', title: '正常任务'));
    await database
        .into(database.taskRows)
        .insert(
          TaskRowsCompanion.insert(
            id: 'bad-id-type',
            title: const Value('标题类型错的'),
            payload: '{"id": 123}',
            createdAt: DateTime.utc(2026, 12, 21),
            updatedAt: DateTime.utc(2026, 12, 21),
          ),
        );
    await database
        .into(database.taskRows)
        .insert(
          TaskRowsCompanion.insert(
            id: 'bad-list',
            title: const Value('列表类型错的'),
            payload: '{"id": "bad-list", "title": "坏的", "materials": "oops"}',
            createdAt: DateTime.utc(2026, 12, 21),
            updatedAt: DateTime.utc(2026, 12, 21),
          ),
        );

    final tasks = await repository.watchAll().first;
    expect(tasks.map((t) => t.id).toSet(), {'good', 'bad-id-type', 'bad-list'});
    expect(tasks.firstWhere((t) => t.id == 'bad-id-type').title, '标题类型错的');
    expect(tasks.firstWhere((t) => t.id == 'bad-list').title, '列表类型错的');
  });

  test('文件数据库：写入后关掉重开还能读到（WAL 生效）', () async {
    final directory = Directory.systemTemp.createTempSync('jixu_db_');
    final file = File('${directory.path}${Platform.pathSeparator}jixu.sqlite');
    try {
      var opened = AppDatabase(NativeDatabase(file));
      await DriftTaskRepository(opened)
          .save(task(id: 't1', title: '持久化', course: '机器学习'));
      await opened.close();
      expect(file.existsSync(), isTrue, reason: '数据库文件应该真的落到磁盘上');

      opened = AppDatabase(NativeDatabase(file));
      final tasks = await DriftTaskRepository(opened).watchAll().first;
      expect(tasks.single.title, '持久化');
      expect(tasks.single.course, '机器学习');
      await opened.close();
    } finally {
      directory.deleteSync(recursive: true);
    }
  });
}
