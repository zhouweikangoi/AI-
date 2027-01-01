import 'dart:io';
import 'dart:typed_data';

import 'package:pdfrx/pdfrx.dart';

/// 按需读取本地 PDF 文件的文档源。
///
/// PDFium 的 `FPDF_LoadDocument`（pdfrx `PdfViewer.file` 走的路径）会把整份
/// 文件读进原生内存：530MB 的扫描版讲义打开后 Native Heap 直接多出 ~590MB。
/// 这里改用 `FPDF_LoadCustomDocument` 的按需回调，只读当前页真正用到的块，
/// 打开大文件时不再常驻一份与文件等大的缓冲。
class LocalPdfFile {
  LocalPdfFile(this.file) : fileSize = file.lengthSync();

  final File file;
  final int fileSize;

  RandomAccessFile? _raf;
  bool _disposed = false;

  /// PDFium 的读取回调：把从 [position] 起的 [size] 字节填进 [buffer]。
  ///
  /// 回调由 pdfrx 的 `NativeCallable.listener` 调度回 Dart 主 isolate 同步执行，
  /// 所以多个 PDFium 工作线程的读取不会并发进入这里，单一文件句柄即可。
  int _read(Uint8List buffer, int position, int size) {
    if (_disposed || position < 0 || position >= fileSize) return 0;
    final available = fileSize - position;
    final toRead = size < available ? size : available;
    final raf = _raf ??= file.openSync();
    raf.setPositionSync(position);
    var filled = 0;
    while (filled < toRead) {
      final read = raf.readIntoSync(buffer, filled, toRead);
      if (read <= 0) break;
      filled += read;
    }
    // 文件末尾不足的部分补零，避免 pdfrx 把短读当成读取失败。
    if (filled < size) buffer.fillRange(filled, size, 0);
    return size;
  }

  /// 关闭文件句柄，可重复调用。
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    final raf = _raf;
    _raf = null;
    if (raf != null) {
      try {
        raf.closeSync();
      } on FileSystemException {
        // 关闭失败不影响文档释放。
      }
    }
  }

  /// 给 [PdfViewer] 用的文档引用；文档释放时自动关掉文件句柄。
  ///
  /// [generation] 用于在大 PDF 读了很多页后原地重开文档（释放 PDFium 缓存）：
  /// 不同的后缀会得到独立的文档实例，不会复用旧缓存里的同一个文档。
  PdfDocumentRef toDocumentRef({int generation = 0}) {
    return PdfDocumentRefCustom(
      fileSize: fileSize,
      sourceName: generation == 0
          ? 'file%${file.path}'
          : 'file%${file.path}#$generation',
      read: _read,
      onDispose: dispose,
      useProgressiveLoading: true,
    );
  }
}

/// 用按需读取方式打开一次 PDF 并数页数，读完立即释放，不在内存里留文件副本。
Future<int?> countLocalPdfPages(String path) async {
  await pdfrxFlutterInitialize();
  final source = LocalPdfFile(File(path));
  PdfDocument? document;
  try {
    document = await PdfDocument.openCustom(
      fileSize: source.fileSize,
      sourceName: 'file%$path',
      read: source._read,
      onDispose: source.dispose,
      // 渐进模式只量第一页就能拿到总页数；逐页量 775 页会让导入时原生内存涨到 500MB+。
      useProgressiveLoading: true,
    );
    return document.pages.length;
  } finally {
    if (document != null) {
      await document.dispose();
    } else {
      source.dispose();
    }
  }
}
