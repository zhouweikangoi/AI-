import '../domain/task.dart';
import 'material_store.dart';
import 'task_repository.dart';

/// 文件副本的回收：移除材料、删除任务后调用。
///
/// 一份讲义可能被多个任务同时引用（导入按内容指纹去重），所以不能「移除即删」，
/// 只有全库里再没有任务引用这个文件时，才删掉私有目录里的副本。
class MaterialReleaser {
  MaterialReleaser(this._store, this._repository);

  final MaterialStore _store;
  final TaskRepository _repository;

  Future<void> release(StudyMaterial material) async {
    final path = material.filePath;
    if (path == null) return;

    final tasks = await _repository.loadAll();
    final stillUsed = tasks.any(
      (task) =>
          !task.deleted &&
          task.materials.any((item) => item.fingerprint == material.fingerprint),
    );
    if (stillUsed) return;

    await _store.delete(path);
  }

  /// 启动时清扫：私有目录里没有任何任务再引用的副本。
  ///
  /// 主路径靠 [release] 即时回收；但撤销提示在无障碍朗读下不会自动消失，
  /// 那一刻不会触发回收，靠这次清扫兜底。崩溃、旧版本遗留的孤儿文件也一并清掉。
  Future<void> sweep() async {
    final copies = await _store.listCopies();
    if (copies.isEmpty) return;

    final tasks = await _repository.loadAll();
    final referenced = <String>{};
    for (final task in tasks) {
      // 与 release 同一套规则：已删除任务不再占用文件，
      // 否则删除任务后副本永远清不掉。
      if (task.deleted) continue;
      for (final material in task.materials) {
        final path = material.filePath;
        if (path != null) referenced.add(path);
      }
    }

    for (final copy in copies) {
      if (referenced.contains(copy)) continue;
      await _store.delete(copy);
    }
  }
}
