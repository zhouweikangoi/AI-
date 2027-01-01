import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:path/path.dart' as p;

import '../domain/task.dart';
import 'app_paths.dart';
import 'import_progress.dart';
import 'pdf_source.dart';

/// 导入完成后的材料文件信息。路径相对应用私有目录，换平台后仍然有效。
class ImportedMaterialFile {
  const ImportedMaterialFile({
    required this.relativePath,
    required this.fingerprint,
    this.pageCount,
  });

  final String relativePath;
  final String fingerprint;
  final int? pageCount;
}

/// 导入失败时给用户看的原因，界面直接显示 message。
class MaterialImportException implements Exception {
  const MaterialImportException(this.message);

  final String message;

  @override
  String toString() => message;
}

/// 读取 PDF 页数。抽成参数便于测试替换，不必在单测里启动原生 PDFium。
typedef PdfPageCounter = Future<int?> Function(String absolutePath);

/// 同一时刻可能有多次导入（虽然界面会拦，但仓库自身也该安全），临时文件名加序号。
int _tempCounter = 0;

/// 收集 `sha256.startChunkedConversion` 产出的最终摘要。
class _DigestSink implements Sink<Digest> {
  Digest? value;

  @override
  void add(Digest data) => value = data;

  @override
  void close() {}
}

/// 材料文件仓库：文件本体只存在应用私有目录，数据库里只放相对路径和指纹。
///
/// 材料不做单独的 drift 表：它总是跟任务一起读写、单个任务数量很少，
/// 放在 Task payload 里省掉一次迁移，也让以后整条任务同步更直接。
/// 等到需要「按材料查所有笔记」时再拆表。
class MaterialStore {
  MaterialStore({Directory? directory, PdfPageCounter? pageCounter})
      : _directoryOverride = directory,
        _pageCounter = pageCounter ?? countLocalPdfPages;

  final Directory? _directoryOverride;
  final PdfPageCounter _pageCounter;

  Directory? _base;
  Directory? _materials;

  Future<Directory> _baseDirectory() async =>
      _base ??= _directoryOverride ?? await appDataDirectory();

  Future<Directory> _materialsDirectory() async {
    final cached = _materials;
    if (cached != null) return cached;
    final base = await _baseDirectory();
    final dir = Directory(p.join(base.path, 'materials'));
    await dir.create(recursive: true);
    return _materials = dir;
  }

  /// 复制文件进私有目录，按内容 SHA-256 去重。
  ///
  /// 同一份讲义重复导入（改名后再选一次、换设备后再导入）只会留一份副本；
  /// 边复制边算指纹，源文件只读一遍；文件先写 `.part` 临时名再改名，导入中途
  /// 被系统杀掉不会留下半个文件。[onProgress] 在保存过程与读页数阶段汇报进度。
  Future<ImportedMaterialFile> import(
    File source, {
    required MaterialKind kind,
    MaterialImportProgressCallback? onProgress,
  }) async {
    if (!await source.exists()) {
      throw const MaterialImportException('找不到这个文件');
    }
    final sourceLength = await source.length();
    if (sourceLength == 0) {
      throw const MaterialImportException('这个文件是空的');
    }

    final materials = await _materialsDirectory();
    final temp = File(
      p.join(
        materials.path,
        '.incoming-${DateTime.now().microsecondsSinceEpoch}-${_tempCounter++}.part',
      ),
    );
    RandomAccessFile? input;
    RandomAccessFile? output;
    var reported = 0;
    onProgress?.call(
      MaterialImportProgress(
        stage: MaterialImportStage.saving,
        total: sourceLength,
      ),
    );
    try {
      input = await source.open();
      output = await temp.open(mode: FileMode.write);
      final digestSink = _DigestSink();
      final hasher = sha256.startChunkedConversion(digestSink);
      final buffer = Uint8List(1024 * 1024);
      while (true) {
        final read = await input.readInto(buffer);
        if (read <= 0) break;
        await output.writeFrom(buffer, 0, read);
        hasher.add(Uint8List.sublistView(buffer, 0, read));
        reported += read;
        if (reported >= sourceLength || reported % buffer.length == 0) {
          onProgress?.call(
            MaterialImportProgress(
              stage: MaterialImportStage.saving,
              done: reported > sourceLength ? sourceLength : reported,
              total: sourceLength,
            ),
          );
        }
      }
      await output.flush();
      await output.close();
      output = null;
      await input.close();
      input = null;
      hasher.close();

      final fingerprint = digestSink.value.toString();
      final relativePath =
          'materials/$fingerprint${_extensionFor(source.path, kind)}';
      final target = await resolve(relativePath);
      final existed = await target.exists();
      if (existed) {
        await temp.delete();
      } else {
        await temp.rename(target.path);
      }

      onProgress?.call(
        const MaterialImportProgress(stage: MaterialImportStage.readingPages),
      );
      try {
        final pageCount =
            kind == MaterialKind.pdf ? await _pageCounter(target.path) : 1;
        return ImportedMaterialFile(
          relativePath: relativePath,
          fingerprint: fingerprint,
          pageCount: pageCount,
        );
      } catch (_) {
        // 有密码的讲义很常见，得说清是「需要密码」而不是「文件坏了」。
        final encrypted =
            kind == MaterialKind.pdf && await _looksEncrypted(target);
        // 打不开的 PDF 不留在库里，免得下次列表里出现一个点不开的材料。
        if (!existed) {
          try {
            await target.delete();
          } on FileSystemException {
            // 删不掉也不影响导入失败的结果。
          }
        }
        throw MaterialImportException(
          encrypted ? '这个 PDF 有密码，解密后才能导入' : '这个 PDF 打不开，换一个文件试试',
        );
      }
    } finally {
      try {
        await input?.close();
      } on FileSystemException {
        // 已关闭或句柄失效，忽略。
      }
      try {
        await output?.close();
      } on FileSystemException {
        // 中途失败时可能已关闭，忽略。
      }
      try {
        if (await temp.exists()) await temp.delete();
      } on FileSystemException {
        // 临时文件清不掉不影响导入结果，下次可回收。
      }
    }
  }

  /// 加密 PDF 的 trailer 里一定有 `/Encrypt`，只看文件尾部就够，不必整份读。
  static Future<bool> _looksEncrypted(File file) async {
    const window = 4096;
    try {
      final length = await file.length();
      if (length == 0) return false;
      final start = length > window ? length - window : 0;
      final handle = await file.open();
      try {
        await handle.setPosition(start);
        final bytes = await handle.read(length - start);
        return latin1.decode(bytes, allowInvalid: true).contains('/Encrypt');
      } finally {
        await handle.close();
      }
    } on FileSystemException {
      return false;
    }
  }

  /// 相对路径 → 真实文件。
  ///
  /// 存的是带 `/` 的相对路径，在 Windows 上按平台分隔符拼回来。
  Future<File> resolve(String relativePath) async {
    final base = await _baseDirectory();
    return File(p.joinAll([base.path, ...relativePath.split('/')]));
  }

  /// 删掉私有目录里的副本。文件本来就不在时什么也不做。
  Future<void> delete(String relativePath) async {
    final file = await resolve(relativePath);
    try {
      if (await file.exists()) await file.delete();
    } on FileSystemException {
      // 删不掉就留着，下次还有机会回收，不该因此让界面报错。
    }
  }

  /// 私有目录里现存的副本，返回相对路径。
  ///
  /// 只认已经写完的文件：导入中途留下的 `.part` 不参与回收判断。
  Future<List<String>> listCopies() async {
    final dir = await _materialsDirectory();
    final copies = <String>[];
    await for (final entity in dir.list()) {
      if (entity is! File) continue;
      final name = p.basename(entity.path);
      if (name.endsWith('.part')) continue;
      copies.add('materials/$name');
    }
    return copies;
  }

  static String _extensionFor(String path, MaterialKind kind) {
    if (kind == MaterialKind.pdf) return '.pdf';
    final ext = p.extension(path).toLowerCase();
    if (kind == MaterialKind.audio) {
      const audioExtensions = {
        '.mp3',
        '.m4a',
        '.aac',
        '.wav',
        '.ogg',
        '.opus',
        '.flac',
      };
      return audioExtensions.contains(ext) ? ext : '.m4a';
    }
    const imageExtensions = {'.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'};
    if (!imageExtensions.contains(ext)) return '.jpg';
    return ext == '.jpeg' ? '.jpg' : ext;
  }
}
