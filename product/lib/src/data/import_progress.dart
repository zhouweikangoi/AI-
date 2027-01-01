import 'package:flutter/foundation.dart';

/// 导入一份材料要经过的阶段，界面按阶段给出对应提示。
enum MaterialImportStage {
  /// 系统选择器选完文件后，原生侧把 `content://` 流式复制到应用缓存。
  preparing,

  /// 边校验（SHA-256）边写进应用私有材料目录。
  saving,

  /// PDF 读取页数（需要打开一次文档）。
  readingPages,
}

/// 一次导入的进度快照。
@immutable
class MaterialImportProgress {
  const MaterialImportProgress({
    required this.stage,
    this.done = 0,
    this.total = 0,
    this.name,
  });

  final MaterialImportStage stage;

  /// 已处理字节数 / 总字节数；[total] 为 0 表示总量未知（不确定进度）。
  final int done;
  final int total;

  /// 选中的文件名，原生阶段传回，Dart 侧随后由界面补上。
  final String? name;

  /// 0–1 的确定进度；总量未知或为 0 时返回 null，界面显示不确定进度条。
  double? get fraction {
    if (total <= 0) return null;
    final value = done / total;
    if (value.isNaN || value.isInfinite) return null;
    return value.clamp(0.0, 1.0).toDouble();
  }

  @override
  bool operator ==(Object other) =>
      other is MaterialImportProgress &&
      other.stage == stage &&
      other.done == done &&
      other.total == total &&
      other.name == name;

  @override
  int get hashCode => Object.hash(stage, done, total, name);

  @override
  String toString() =>
      'MaterialImportProgress($stage, $done/$total${name == null ? '' : ', $name'})';
}

typedef MaterialImportProgressCallback =
    void Function(MaterialImportProgress progress);
