import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';

import '../domain/task.dart';

/// 把 UTC 时间转成本地「12月21日 14:30」，界面里所有时间都走这里。
String formatDateTime(DateTime utc) {
  final d = utc.toLocal();
  final minute = d.minute.toString().padLeft(2, '0');
  return '${d.month}月${d.day}日 ${d.hour}:$minute';
}

String formatDate(DateTime date) => '${date.month}月${date.day}日';

/// 截止日期的语义色：过期最重，今天次之，三天内再用主题色，其余保持中性。
Color dueColor(ColorScheme scheme, DueTone tone) {
  final isDark = scheme.brightness == Brightness.dark;
  return switch (tone) {
    DueTone.over => scheme.error,
    DueTone.today => isDark ? const Color(0xFFFFB86B) : const Color(0xFFB45309),
    DueTone.soon => scheme.primary,
    DueTone.later => scheme.onSurfaceVariant,
  };
}

Color dueSurface(ColorScheme scheme, DueTone tone) =>
    dueColor(scheme, tone).withValues(alpha: 0.12);

/// 当前设备类型，写进进度里，跨端接续时知道上次停在什么设备上。
DeviceKind currentDeviceKind() => switch (defaultTargetPlatform) {
  TargetPlatform.android || TargetPlatform.iOS => DeviceKind.phone,
  _ => DeviceKind.desktop,
};

/// 批注颜色：#rrggbb 或 #aarrggbb；解析不了就用默认琥珀色。
Color annotationColor(String hex) {
  final raw = hex.trim().replaceFirst('#', '');
  final value = int.tryParse(raw, radix: 16);
  if (value == null) return const Color(0xFFFCD34D);
  return Color(raw.length <= 6 ? 0xFF000000 | value : value);
}

/// 秒 → mm:ss，超过一小时用 h:mm:ss。
String formatClock(double seconds) {
  final total = !seconds.isFinite || seconds <= 0 ? 0 : seconds.round();
  final hour = total ~/ 3600;
  final minute = (total % 3600) ~/ 60;
  final second = total % 60;
  String padded(int value) => value.toString().padLeft(2, '0');
  if (hour > 0) return '$hour:${padded(minute)}:${padded(second)}';
  return '${padded(minute)}:${padded(second)}';
}

/// YYYY-MM-DD → DateTime（本地零点），非法格式返回 null。
DateTime? parseYmd(String? value) {
  final raw = (value ?? '').trim();
  final match = RegExp(r'^(\d{4})-(\d{2})-(\d{2})$').firstMatch(raw);
  if (match == null) return null;
  final date = DateTime(
    int.parse(match.group(1)!),
    int.parse(match.group(2)!),
    int.parse(match.group(3)!),
  );
  if (date.year != int.parse(match.group(1)!) ||
      date.month != int.parse(match.group(2)!) ||
      date.day != int.parse(match.group(3)!)) {
    return null;
  }
  return date;
}
