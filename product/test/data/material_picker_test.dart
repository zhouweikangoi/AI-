import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/data/material_picker.dart';
import 'package:jixu_app/src/data/material_store.dart';
import 'package:jixu_app/src/domain/task.dart';
import 'package:path/path.dart' as p;

void main() {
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
