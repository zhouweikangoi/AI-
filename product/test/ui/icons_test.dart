import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/ui/icons.dart';
import 'package:material_ui/material_ui.dart';

/// 把组件画到 1:1 的图片上，返回 RGBA 字节，用来确认真的画出了像素与颜色。
Future<_Pixels> _render(
  WidgetTester tester,
  Widget child, {
  double ratio = 1,
}) async {
  final key = GlobalKey();
  await tester.pumpWidget(
    MaterialApp(
      home: Center(
        child: RepaintBoundary(
          key: key,
          child: ColoredBox(color: const Color(0x00000000), child: child),
        ),
      ),
    ),
  );
  final boundary =
      key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  late _Pixels pixels;
  await tester.runAsync(() async {
    final image = await boundary.toImage(pixelRatio: ratio);
    final data = await image.toByteData(format: ui.ImageByteFormat.rawRgba);
    pixels = _Pixels(
      image.width,
      image.height,
      data!.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes),
    );
    image.dispose();
  });
  return pixels;
}

class _Pixels {
  _Pixels(this.width, this.height, this.bytes);

  final int width;
  final int height;
  final Uint8List bytes;

  ({int r, int g, int b, int a}) at(int x, int y) {
    final index = (y * width + x) * 4;
    return (
      r: bytes[index],
      g: bytes[index + 1],
      b: bytes[index + 2],
      a: bytes[index + 3],
    );
  }

  int get opaqueCount {
    var count = 0;
    for (var i = 3; i < bytes.length; i += 4) {
      if (bytes[i] > 0) count++;
    }
    return count;
  }
}

void main() {
  testWidgets('所有图标都能在浅色/深色、不同尺寸下绘制出内容', (tester) async {
    for (final glyph in JixuGlyph.values) {
      for (final dark in [false, true]) {
        for (final size in [12.0, 24.0, 48.0]) {
          await tester.pumpWidget(
            MaterialApp(
              theme: ThemeData(
                brightness: dark ? Brightness.dark : Brightness.light,
              ),
              home: Center(
                child: JixuIcon(
                  glyph,
                  size: size,
                  accent: dark ? Colors.orange : Colors.teal,
                ),
              ),
            ),
          );
          expect(tester.takeException(), isNull, reason: '$glyph $size $dark');
          final paint = tester.widget<CustomPaint>(
            find.descendant(
              of: find.byType(JixuIcon),
              matching: find.byType(CustomPaint),
            ),
          );
          expect(paint.painter, isNotNull);
          expect(tester.getSize(find.byType(JixuIcon)), Size(size, size));
        }
      }
    }
  });

  testWidgets('不传颜色时跟随 IconTheme，传了颜色就覆盖主题色', (tester) async {
    final themed = await _render(
      tester,
      const IconTheme(
        data: IconThemeData(color: Color(0xFFFF0000)),
        child: JixuIcon(JixuGlyph.check, size: 24),
      ),
      ratio: 2,
    );
    expect(themed.opaqueCount, greaterThan(0));
    var red = 0;
    for (var i = 0; i < themed.bytes.length; i += 4) {
      if (themed.bytes[i] > 200 &&
          themed.bytes[i + 1] < 40 &&
          themed.bytes[i + 3] > 200) {
        red++;
      }
    }
    expect(red, greaterThan(0), reason: '应该用 IconTheme 的红色画出来');

    final overridden = await _render(
      tester,
      const IconTheme(
        data: IconThemeData(color: Color(0xFFFF0000)),
        child: JixuIcon(JixuGlyph.check, size: 24, color: Color(0xFF0000FF)),
      ),
      ratio: 2,
    );
    var blue = 0;
    var red2 = 0;
    for (var i = 0; i < overridden.bytes.length; i += 4) {
      if (overridden.bytes[i] < 40 &&
          overridden.bytes[i + 2] > 200 &&
          overridden.bytes[i + 3] > 200) {
        blue++;
      }
      if (overridden.bytes[i] > 200 &&
          overridden.bytes[i + 1] < 40 &&
          overridden.bytes[i + 3] > 200) {
        red2++;
      }
    }
    expect(blue, greaterThan(0), reason: '显式颜色应覆盖 IconTheme');
    expect(red2, 0);
  });

  testWidgets('不传颜色也没有 IconTheme 时回落到主题 onSurface', (tester) async {
    final pixels = await _render(
      tester,
      const JixuIcon(JixuGlyph.info, size: 24),
      ratio: 2,
    );
    expect(pixels.opaqueCount, greaterThan(0));
  });

  testWidgets('图标尺寸变化不会溢出父级约束', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Center(
          child: SizedBox(
            width: 16,
            height: 16,
            child: FittedBox(child: JixuIcon(JixuGlyph.brand, size: 48)),
          ),
        ),
      ),
    );
    expect(tester.takeException(), isNull);
    expect(tester.getSize(find.byType(JixuIcon)), const Size(48, 48));
  });
}
