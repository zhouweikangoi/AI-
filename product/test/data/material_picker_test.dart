import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/data/import_progress.dart';
import 'package:jixu_app/src/data/material_picker.dart';
import 'package:jixu_app/src/data/material_store.dart';
import 'package:jixu_app/src/domain/task.dart';
import 'package:path/path.dart' as p;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('Android 原生文件选择通道', () {
    const channel = MethodChannel('com.jixu.jixu_app/file_picker');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

    tearDown(() => messenger.setMockMethodCallHandler(channel, null));

    test('取消选择返回 null', () async {
      messenger.setMockMethodCallHandler(channel, (call) async {
        expect(call.method, 'pick');
        return null;
      });

      expect(await pickAndroidMaterialFile(channel: channel), isNull);
    });

    test('选中的缓存副本标记为临时文件', () async {
      messenger.setMockMethodCallHandler(channel, (call) async {
        return {
          'path': p.join('cache', 'picked', 'id1', '第三讲.mp3'),
          'name': '第三讲.mp3',
          'mime': 'audio/mpeg',
        };
      });

      final picked = await pickAndroidMaterialFile(channel: channel);

      expect(picked, isNotNull);
      expect(picked!.name, '第三讲.mp3');
      expect(picked.kind, MaterialKind.audio);
      expect(picked.temporary, isTrue);
      expect(picked.file.path, p.join('cache', 'picked', 'id1', '第三讲.mp3'));
    });

    test('原生复制大文件时通过通道回报进度', () async {
      final progress = <MaterialImportProgress>[];
      messenger.setMockMethodCallHandler(channel, (call) async {
        expect(call.method, 'pick');
        await messenger.handlePlatformMessage(
          channel.name,
          const StandardMethodCodec().encodeMethodCall(
            MethodCall('pickProgress', {
              'done': 100,
              'total': 400,
              'name': '大讲义.pdf',
            }),
          ),
          (_) {},
        );
        return {
          'path': p.join('cache', 'picked', 'id3', '大讲义.pdf'),
          'name': '大讲义.pdf',
          'mime': 'application/pdf',
        };
      });

      final picked = await pickAndroidMaterialFile(
        channel: channel,
        onProgress: progress.add,
      );

      expect(picked!.name, '大讲义.pdf');
      expect(progress, [
        const MaterialImportProgress(
          stage: MaterialImportStage.preparing,
          done: 100,
          total: 400,
          name: '大讲义.pdf',
        ),
      ]);
      expect(progress.single.fraction, 0.25);
    });

    test('名字为空时用缓存文件名兜底', () async {
      messenger.setMockMethodCallHandler(channel, (call) async {
        return {
          'path': p.join('cache', 'picked', 'id2', 'slides.pdf'),
          'name': '',
        };
      });

      final picked = await pickAndroidMaterialFile(channel: channel);

      expect(picked!.name, 'slides.pdf');
      expect(picked.kind, MaterialKind.pdf);
    });

    test('返回缺少 path 时报找不到文件', () async {
      messenger.setMockMethodCallHandler(channel, (call) async {
        return {'name': 'x.pdf'};
      });

      expect(
        () => pickAndroidMaterialFile(channel: channel),
        throwsA(
          isA<MaterialImportException>().having(
            (error) => error.message,
            'message',
            '找不到这个文件',
          ),
        ),
      );
    });

    test('原生读取失败转成可读提示', () async {
      messenger.setMockMethodCallHandler(channel, (call) async {
        throw PlatformException(code: 'pick_failed', message: '磁盘已满');
      });

      expect(
        () => pickAndroidMaterialFile(channel: channel),
        throwsA(
          isA<MaterialImportException>().having(
            (error) => error.message,
            'message',
            '读取文件失败，请重试',
          ),
        ),
      );
    });

    test('选到不支持的文件类型：删掉缓存副本，不留垃圾', () async {
      late Directory dir;
      late File cached;
      await Directory.systemTemp.createTemp('jixu-picker-test').then((temp) {
        addTearDown(() {
          if (temp.existsSync()) temp.deleteSync(recursive: true);
        });
        dir = Directory(p.join(temp.path, 'picked', 'id9'))
          ..createSync(recursive: true);
        cached = File(p.join(dir.path, '压缩包.zip'))
          ..writeAsBytesSync([1, 2, 3]);
      });
      messenger.setMockMethodCallHandler(channel, (call) async {
        return {
          'path': cached.path,
          'name': '压缩包.zip',
          'mime': 'application/zip',
        };
      });

      await expectLater(
        pickAndroidMaterialFile(channel: channel),
        throwsA(
          isA<MaterialImportException>().having(
            (error) => error.message,
            'message',
            '只能添加 PDF、图片或音频',
          ),
        ),
      );

      expect(dir.existsSync(), isFalse, reason: '缓存里的临时副本应该随失败一起删掉');
    });
  });

  group('materialKindForPath 按扩展名分类', () {
    test('PDF 不区分大小写', () {
      expect(materialKindForPath('讲义.pdf'), MaterialKind.pdf);
      expect(materialKindForPath('SCAN.PDF'), MaterialKind.pdf);
    });

    test('常见图片与音频扩展名都能认出', () {
      for (final ext in ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']) {
        expect(materialKindForPath('课件.$ext'), MaterialKind.image, reason: ext);
      }
      for (final ext in ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'flac']) {
        expect(materialKindForPath('录音.$ext'), MaterialKind.audio, reason: ext);
      }
      expect(materialKindForPath('录音.MP3'), MaterialKind.audio);
    });

    test('不支持的扩展名给出可读提示', () {
      for (final path in ['课件.pptx', '压缩包.zip', '没有扩展名', '文件.']) {
        expect(
          () => materialKindForPath(path),
          throwsA(
            isA<MaterialImportException>().having(
              (error) => error.message,
              'message',
              '只能添加 PDF、图片或音频',
            ),
          ),
          reason: path,
        );
      }
    });
  });

  group('pickedMaterialFileFrom 构造待导入材料', () {
    test('保留文件名与原始路径', () {
      final picked = pickedMaterialFileFrom(
        path: p.join('tmp', 'lecture.m4a'),
        name: '  第三讲  ',
      );

      expect(picked.file.path, p.join('tmp', 'lecture.m4a'));
      expect(picked.name, '第三讲');
      expect(picked.kind, MaterialKind.audio);
    });

    test('名字为空或全空白时用文件名兜底', () {
      final picked = pickedMaterialFileFrom(
        path: p.join('tmp', 'slides.pdf'),
        name: '   ',
      );

      expect(picked.name, 'slides.pdf');
      expect(picked.kind, MaterialKind.pdf);
    });

    test('类型不支持时抛出 MaterialImportException', () {
      expect(
        () => pickedMaterialFileFrom(path: 'a.docx', name: '论文'),
        throwsA(isA<MaterialImportException>()),
      );
    });
  });
}
