import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/domain/task.dart';
import 'package:jixu_app/src/ui/format.dart';
import 'package:material_ui/material_ui.dart';

void main() {
  group('parseYmd', () {
    test('合法日期按本地零点解析', () {
      final date = parseYmd('2026-02-28')!;
      expect(date.year, 2026);
      expect(date.month, 2);
      expect(date.day, 28);
      expect(date.hour, 0);
      expect(date.minute, 0);
    });

    test('非法格式与不存在的日期返回 null', () {
      expect(parseYmd(null), isNull);
      expect(parseYmd(''), isNull);
      expect(parseYmd('2026-2-3'), isNull);
      expect(parseYmd('2026/02/03'), isNull);
      expect(parseYmd('2026-02-30'), isNull);
      expect(parseYmd('2025-02-29'), isNull);
      expect(parseYmd('2024-02-29'), isNotNull);
    });
  });

  test('formatDate 不补零，formatDateTime 分钟补零', () {
    expect(formatDate(DateTime(2026, 1, 2)), '1月2日');
    expect(formatDateTime(DateTime(2026, 1, 2, 3, 4)), '1月2日 3:04');
  });

  group('dueColor 截止日期的语义色', () {
    final light = ColorScheme.fromSeed(seedColor: const Color(0xFF00695C));
    final dark = ColorScheme.fromSeed(
      seedColor: const Color(0xFF00695C),
      brightness: Brightness.dark,
    );

    test('过期用 error，三天内用 primary，更远用中性色', () {
      expect(dueColor(light, DueTone.over), light.error);
      expect(dueColor(dark, DueTone.over), dark.error);
      expect(dueColor(light, DueTone.soon), light.primary);
      expect(dueColor(dark, DueTone.soon), dark.primary);
      expect(dueColor(light, DueTone.later), light.onSurfaceVariant);
      expect(dueColor(dark, DueTone.later), dark.onSurfaceVariant);
    });

    test('今天在深浅主题下用不同的强调橙', () {
      expect(dueColor(light, DueTone.today), const Color(0xFFB45309));
      expect(dueColor(dark, DueTone.today), const Color(0xFFFFB86B));
    });

    test('底色是语义色的 12% 透明版本', () {
      final surface = dueSurface(light, DueTone.soon);
      expect(surface, light.primary.withValues(alpha: 0.12));
    });
  });

  group('currentDeviceKind 设备归类', () {
    tearDown(() => debugDefaultTargetPlatformOverride = null);

    test('Android / iOS 记为手机，桌面记为电脑', () {
      debugDefaultTargetPlatformOverride = TargetPlatform.android;
      expect(currentDeviceKind(), DeviceKind.phone);
      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      expect(currentDeviceKind(), DeviceKind.phone);
      debugDefaultTargetPlatformOverride = TargetPlatform.windows;
      expect(currentDeviceKind(), DeviceKind.desktop);
      debugDefaultTargetPlatformOverride = TargetPlatform.linux;
      expect(currentDeviceKind(), DeviceKind.desktop);
    });
  });
}
