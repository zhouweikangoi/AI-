import 'dart:io';

import 'package:file_selector/file_selector.dart';
import 'package:path/path.dart' as p;

import '../domain/task.dart';
import 'material_store.dart';

/// 用户选中的待导入材料。
class PickedMaterialFile {
  const PickedMaterialFile({
    required this.file,
    required this.name,
    required this.kind,
  });

  final File file;
  final String name;
  final MaterialKind kind;
}

/// 选文件抽成函数类型，widget 测试可以注入固定文件，不弹系统对话框。
typedef MaterialFilePicker = Future<PickedMaterialFile?> Function();

const _imageExtensions = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];
const _audioExtensions = ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'flac'];

/// 系统文件选择器：PDF、图片和录音。
///
/// Windows 按扩展名过滤，Android 按 MIME 类型过滤，所以两边都传。
Future<PickedMaterialFile?> pickMaterialFile() async {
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
}) {
  final kind = materialKindForPath(path);
  final trimmed = name.trim();
  return PickedMaterialFile(
    file: File(path),
    name: trimmed.isEmpty ? p.basename(path) : trimmed,
    kind: kind,
  );
}
