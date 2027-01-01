import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/data/import_progress.dart';
import 'package:jixu_app/src/data/material_store.dart';
import 'package:jixu_app/src/domain/task.dart';
import 'package:path/path.dart' as p;

void main() {
  late Directory temp;

  MaterialStore storeWith({Future<int?> Function(String)? pageCounter}) =>
      MaterialStore(
        directory: temp,
        pageCounter: pageCounter ?? (_) async => 12,
      );

  setUp(() async {
    temp = await Directory.systemTemp.createTemp('jixu-material-');
  });

  tearDown(() async {
    if (await temp.exists()) await temp.delete(recursive: true);
  });

  test('导入 PDF 复制进私有目录，返回指纹、相对路径与页数', () async {
    final source = File(p.join(temp.path, '讲义.pdf'));
    await source.writeAsBytes(List<int>.generate(64, (i) => i));

    final imported = await storeWith().import(source, kind: MaterialKind.pdf);

    final digest = sha256.convert(await source.readAsBytes()).toString();
    expect(imported.fingerprint, digest);
    expect(imported.relativePath, 'materials/$digest.pdf');
    expect(imported.pageCount, 12);

    final copied = await storeWith().resolve(imported.relativePath);
    expect(await copied.exists(), isTrue);
    expect(await copied.readAsBytes(), await source.readAsBytes());
    expect(p.isWithin(temp.path, copied.path), isTrue);
  });

  test('同一份内容重复导入只留一份副本', () async {
    final first = File(p.join(temp.path, 'a.pdf'))..writeAsBytesSync([1, 2, 3]);
    final second = File(p.join(temp.path, 'b.pdf'))
      ..writeAsBytesSync([1, 2, 3]);

    final a = await storeWith().import(first, kind: MaterialKind.pdf);
    final b = await storeWith().import(second, kind: MaterialKind.pdf);

    expect(b.relativePath, a.relativePath);
    final files = Directory(p.join(temp.path, 'materials'))
        .listSync()
        .whereType<File>()
        .toList();
    expect(files, hasLength(1));
  });

  test('不同内容落到不同文件', () async {
    final a = File(p.join(temp.path, 'a.pdf'))..writeAsBytesSync([1, 2, 3]);
    final b = File(p.join(temp.path, 'b.pdf'))..writeAsBytesSync([4, 5, 6]);

    final first = await storeWith().import(a, kind: MaterialKind.pdf);
    final second = await storeWith().import(b, kind: MaterialKind.pdf);

    expect(second.relativePath, isNot(first.relativePath));
  });

  test('空文件直接拒绝，不创建材料目录', () async {
    final source = File(p.join(temp.path, 'empty.pdf'))..writeAsBytesSync([]);

    await expectLater(
      storeWith().import(source, kind: MaterialKind.pdf),
      throwsA(
        isA<MaterialImportException>().having(
          (error) => error.message,
          'message',
          '这个文件是空的',
        ),
      ),
    );
    expect(Directory(p.join(temp.path, 'materials')).existsSync(), isFalse);
  });

  test('打不开的 PDF 不会留下半个文件', () async {
    final source = File(p.join(temp.path, 'broken.pdf'))..writeAsBytesSync([1]);

    await expectLater(
      storeWith(pageCounter: (_) async => throw const FormatException('bad'))
          .import(source, kind: MaterialKind.pdf),
      throwsA(isA<MaterialImportException>()),
    );

    final files = Directory(p.join(temp.path, 'materials'))
        .listSync()
        .whereType<File>()
        .toList();
    expect(files, isEmpty);
  });

  test('有密码的 PDF 单独提示，不说成文件坏了', () async {
    final bytes =
        '%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer\n<< /Root 1 0 R /Encrypt 2 0 R >>\n%%EOF\n';
    final source = File(p.join(temp.path, 'locked.pdf'))
      ..writeAsStringSync(bytes);

    await expectLater(
      storeWith(pageCounter: (_) async => throw const FormatException('locked'))
          .import(source, kind: MaterialKind.pdf),
      throwsA(
        isA<MaterialImportException>().having(
          (error) => error.message,
          'message',
          '这个 PDF 有密码，解密后才能导入',
        ),
      ),
    );
  });

  test('图片按 1 页记录，扩展名统一小写', () async {
    final source = File(p.join(temp.path, '课件.JPEG'))
      ..writeAsBytesSync([9, 9, 9]);

    final imported = await storeWith().import(source, kind: MaterialKind.image);

    expect(imported.pageCount, 1);
    expect(imported.relativePath, endsWith('.jpg'));
  });

  test('音频按原扩展名保存，认不出的扩展名回落到 m4a', () async {
    final source = File(p.join(temp.path, 'lecture.MP3'))
      ..writeAsBytesSync([1, 2, 3]);

    final imported = await storeWith().import(source, kind: MaterialKind.audio);

    expect(imported.relativePath, endsWith('.mp3'));
    expect(
      await (await storeWith().resolve(imported.relativePath)).exists(),
      isTrue,
    );

    final weird = File(p.join(temp.path, 'lecture.bin'))
      ..writeAsBytesSync([4, 5, 6]);
    final fallback = await storeWith().import(weird, kind: MaterialKind.audio);
    expect(fallback.relativePath, endsWith('.m4a'));
  });

  test('相对路径统一用斜杠，换平台也能还原', () async {
    final source = File(p.join(temp.path, 'note.pdf'))..writeAsBytesSync([7]);

    final imported = await storeWith().import(source, kind: MaterialKind.pdf);

    expect(imported.relativePath.contains('\\'), isFalse);
    expect(imported.relativePath, startsWith('materials/'));
    expect(
      await (await storeWith().resolve(imported.relativePath)).exists(),
      isTrue,
    );
  });

  test('源文件不存在时给出明确原因，不创建副本', () async {
    final missing = File(p.join(temp.path, 'nope.pdf'));

    await expectLater(
      storeWith().import(missing, kind: MaterialKind.pdf),
      throwsA(
        isA<MaterialImportException>().having(
          (error) => error.message,
          'message',
          '找不到这个文件',
        ),
      ),
    );
    expect(Directory(p.join(temp.path, 'materials')).existsSync(), isFalse);
  });

  test('普通损坏的 PDF 提示换一个文件，不说成有密码', () async {
    final source = File(p.join(temp.path, 'broken.pdf'))
      ..writeAsBytesSync(List<int>.filled(32, 1));

    await expectLater(
      storeWith(pageCounter: (_) async => throw const FormatException('bad'))
          .import(source, kind: MaterialKind.pdf),
      throwsA(
        isA<MaterialImportException>().having(
          (error) => error.message,
          'message',
          '这个 PDF 打不开，换一个文件试试',
        ),
      ),
    );
  });

  test('读页数返回 null 时照常导入，不误判成损坏', () async {
    final source = File(p.join(temp.path, 'scan.pdf'))
      ..writeAsBytesSync([1, 2, 3]);

    final imported = await storeWith(pageCounter: (_) async => null)
        .import(source, kind: MaterialKind.pdf);

    expect(imported.pageCount, isNull);
    expect(
      await (await storeWith().resolve(imported.relativePath)).exists(),
      isTrue,
    );
  });

  test('重复导入时读页数失败，不删掉之前已经落盘的副本', () async {
    final source = File(p.join(temp.path, '讲义.pdf'))
      ..writeAsBytesSync([1, 2, 3]);
    final first = await storeWith().import(source, kind: MaterialKind.pdf);

    await expectLater(
      storeWith(pageCounter: (_) async => throw const FormatException('bad'))
          .import(source, kind: MaterialKind.pdf),
      throwsA(isA<MaterialImportException>()),
    );
    expect(
      await (await storeWith().resolve(first.relativePath)).exists(),
      isTrue,
    );
  });

  test('delete 删除副本；副本本来就不在时不报错', () async {
    final source = File(p.join(temp.path, 'a.pdf'))..writeAsBytesSync([1]);
    final store = storeWith();
    final imported = await store.import(source, kind: MaterialKind.pdf);
    final copy = await store.resolve(imported.relativePath);
    expect(await copy.exists(), isTrue);

    await store.delete(imported.relativePath);
    expect(await copy.exists(), isFalse);
    await store.delete(imported.relativePath);
  });

  test('listCopies 只列写完的副本，跳过 .part 临时文件', () async {
    final source = File(p.join(temp.path, 'a.pdf'))..writeAsBytesSync([1]);
    final store = storeWith();
    final imported = await store.import(source, kind: MaterialKind.pdf);
    final materials = Directory(p.join(temp.path, 'materials'));
    File(p.join(materials.path, 'half.pdf.part')).writeAsBytesSync([2]);

    final copies = await store.listCopies();

    expect(copies, [imported.relativePath]);
  });

  test('图片扩展名：jpeg 归一成 jpg，认不出的回落 jpg，bmp 原样保留', () async {
    final store = storeWith();
    final jpeg = File(p.join(temp.path, 'a.JPEG'))..writeAsBytesSync([1]);
    final unknown = File(p.join(temp.path, 'b.heic'))..writeAsBytesSync([2]);
    final bmp = File(p.join(temp.path, 'c.bmp'))..writeAsBytesSync([3]);

    expect(
      (await store.import(jpeg, kind: MaterialKind.image)).relativePath,
      endsWith('.jpg'),
    );
    expect(
      (await store.import(unknown, kind: MaterialKind.image)).relativePath,
      endsWith('.jpg'),
    );
    expect(
      (await store.import(bmp, kind: MaterialKind.image)).relativePath,
      endsWith('.bmp'),
    );
  });

  test('音频扩展名统一小写保留，m4a/aac/flac 等都能认出', () async {
    final store = storeWith();
    for (final ext in ['m4a', 'aac', 'wav', 'ogg', 'opus', 'flac']) {
      final source = File(p.join(temp.path, 'voice.$ext'))
        ..writeAsBytesSync([ext.hashCode & 0xff]);
      final imported = await store.import(source, kind: MaterialKind.audio);
      expect(imported.relativePath, endsWith('.$ext'), reason: ext);
      expect(imported.pageCount, 1);
    }
  });

  test('导入大文件时按阶段汇报进度，保存进度单调递增到总量', () async {
    final source = File(p.join(temp.path, 'big.pdf'));
    final bytes = List<int>.generate(2500 * 1024, (i) => i & 0xff);
    await source.writeAsBytes(bytes);
    final events = <MaterialImportProgress>[];

    final imported = await storeWith().import(
      source,
      kind: MaterialKind.pdf,
      onProgress: events.add,
    );

    expect(imported.pageCount, 12);
    final saving = events
        .where((event) => event.stage == MaterialImportStage.saving)
        .toList();
    expect(saving, isNotEmpty);
    expect(saving.first.done, 0);
    expect(saving.first.total, bytes.length);
    expect(saving.last.done, bytes.length);
    expect(saving.last.fraction, 1.0);
    for (var i = 1; i < saving.length; i++) {
      expect(saving[i].done, greaterThanOrEqualTo(saving[i - 1].done));
      expect(saving[i].done, lessThanOrEqualTo(bytes.length));
    }
    // 中间要有真实可见的进度，而不是只有 0% 直接跳 100%。
    expect(
      saving.any((event) => event.done > 0 && event.done < bytes.length),
      isTrue,
    );
    // 保存完之后才进入读取页数阶段，且读页数是不确定进度。
    expect(events.last.stage, MaterialImportStage.readingPages);
    expect(events.last.fraction, isNull);
    expect(
      events.indexWhere((event) => event.stage == MaterialImportStage.readingPages),
      greaterThan(events.lastIndexWhere((event) => event.stage == MaterialImportStage.saving)),
    );
  });

  test('MaterialImportException.toString 直接返回原因', () {
    expect(const MaterialImportException('文件太大').toString(), '文件太大');
  });
}
