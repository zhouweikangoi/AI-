import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/ui/format.dart';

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
}
