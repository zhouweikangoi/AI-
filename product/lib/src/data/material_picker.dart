import 'dart:io';

import 'package:file_selector/file_selector.dart';
import 'package:flutter/services.dart';
import 'package:path/path.dart' as p;

import '../domain/task.dart';
import 'import_progress.dart';
import 'material_store.dart';

/// 用户选中的待导入材料。
class PickedMaterialFile {
  const PickedMaterialFile({
    required this.file,
    required this.name,
    required this.kind,
    this.temporary = false,
  });

  final File file;
  final String name;
  final MaterialKind kind;

  /// 来自 Android 缓存目录的副本，导入结束后需要删掉所在目录。
  final bool temporary;
}

/// 选文件抽成函数类型，widget 测试可以注入固定文件，不弹系统对话框。
///
/// [onProgress] 在 Android 上汇报「系统文件复制到应用缓存」的进度，
/// 让大文件在选完之后也有可见的进度反馈。
typedef MaterialFilePicker =
    Future<PickedMaterialFile?> Function({
      MaterialImportProgressCallback? onProgress,
    });

const _imageExtensions = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];
const _audioExtensions = ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'flac'];

const _androidChannel = MethodChannel('com.jixu.jixu_app/file_picker');

/// 系统文件选择器：PDF、图片和录音。
///
/// Windows 按扩展名过滤，Android 按 MIME 类型过滤，所以两边都传。
/// Android 不走 file_selector：它会把选中文件整个读进内存，大文件直接 OOM 闪退，
/// 这里改走原生通道，由 MainActivity 在后台线程流式复制到缓存目录。
Future<PickedMaterialFile?> pickMaterialFile({
  MaterialImportProgressCallback? onProgress,
}) async {
  if (Platform.isAndroid) {
    return pickAndroidMaterialFile(onProgress: onProgress);
  }
  final picked = await openFile(
    acceptedTypeGroups: const [
      XTypeGroup(
        label: 'PDF',
        extensions: ['pdf'],
        mimeTypes: ['application/pdf'],
      ),
      XTypeGroup(
        label: '图片',
        extensions: _imageExtensions,
        mimeTypes: ['image/*'],
      ),
      XTypeGroup(
        label: '音频',
        extensions: _audioExtensions,
        mimeTypes: ['audio/*'],
      ),
    ],
  );
  if (picked == null) return null;
  return pickedMaterialFileFrom(path: picked.path, name: picked.name);
}

/// 调 Android 原生选择器；取消返回 null，其余结果指向缓存里的临时副本。
Future<PickedMaterialFile?> pickAndroidMaterialFile({
  MethodChannel channel = _androidChannel,
  MaterialImportProgressCallback? onProgress,
}) async {
  // 原生侧在后台线程流式复制 content:// 到缓存，边拷边通过同一个通道回报进度。
  channel.setMethodCallHandler((call) async {
    if (call.method != 'pickProgress') return null;
    final args = call.arguments;
    if (args is Map) {
      final done = args['done'];
      final total = args['total'];
      final name = args['name'];
      onProgress?.call(
        MaterialImportProgress(
          stage: MaterialImportStage.preparing,
          done: done is int ? done : 0,
          total: total is int ? total : 0,
          name: name is String && name.isNotEmpty ? name : null,
        ),
      );
    }
    return null;
  });
  Map<String, dynamic>? result;
  try {
    result = await channel.invokeMapMethod<String, dynamic>('pick');
  } on PlatformException {
    throw const MaterialImportException('读取文件失败，请重试');
  } finally {
    channel.setMethodCallHandler(null);
  }
  if (result == null) return null;
  final path = result['path'];
  if (path is! String || path.trim().isEmpty) {
    throw const MaterialImportException('找不到这个文件');
  }
  final name = result['name'];
  try {
    return pickedMaterialFileFrom(
      path: path,
      name: name is String ? name : '',
      temporary: true,
    );
  } on MaterialImportException {
    // 原生侧已经把整个文件复制进缓存目录，但类型用不上：先删掉这份副本再报错，
    // 否则每选错一次文件，缓存里都会永久多一份（可能是上百 MB 的）副本。
    _discardTemporaryCopy(path);
    rethrow;
  }
}

void _discardTemporaryCopy(String filePath) {
  try {
    final dir = File(filePath).parent;
    if (dir.existsSync()) dir.deleteSync(recursive: true);
  } catch (_) {
    // 清不掉也不影响给用户的提示；系统缓存目录最终会被回收。
  }
}

/// 按扩展名判断材料类型；不认识时抛出 [MaterialImportException]。
MaterialKind materialKindForPath(String path) {
  final extension = p.extension(path).toLowerCase().replaceFirst('.', '');
  if (extension == 'pdf') return MaterialKind.pdf;
  if (_imageExtensions.contains(extension)) return MaterialKind.image;
  if (_audioExtensions.contains(extension)) return MaterialKind.audio;
  throw const MaterialImportException('只能添加 PDF、图片或音频');
}

/// 把选中的文件包装成待导入材料；名字为空时用文件名兜底。
PickedMaterialFile pickedMaterialFileFrom({
  required String path,
  required String name,
  bool temporary = false,
}) {
  final kind = materialKindForPath(path);
  final trimmed = name.trim();
  return PickedMaterialFile(
    file: File(path),
    name: trimmed.isEmpty ? p.basename(path) : trimmed,
    kind: kind,
    temporary: temporary,
  );
}
