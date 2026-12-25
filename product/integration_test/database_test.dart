import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:jixu_app/src/data/app_database.dart';
import 'package:jixu_app/src/data/task_repository.dart';
import 'package:jixu_app/src/domain/task.dart';

/// 在真实设备/系统上跑：验证应用数据目录可写、drift 能打开 sqlite 文件，
/// 并且写入、读回、软删除都按预期工作。
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('打开真实数据库，写入后读回', (tester) async {
    final database = AppDatabase();
    addTearDown(database.close);
    final repository = DriftTaskRepository(database);

    final now = DateTime.now().toUtc();
    final task = Task.create(
      id: 'integration-check',
      now: now,
      title: '数据库自检',
      course: '自检',
      dueAt: todayYmd(now: now),
    );

    await repository.save(task);
    final tasks = await repository.watchAll().first;
    expect(tasks.map((t) => t.id), contains('integration-check'));

    // 收尾：软删除，别在真实数据里留一条可见任务。
    await repository.softDelete('integration-check');
    final afterDelete = await repository.watchAll().first;
    expect(afterDelete.map((t) => t.id), isNot(contains('integration-check')));
  });
}
