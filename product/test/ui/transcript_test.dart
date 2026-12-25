import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/ui/format.dart';
import 'package:jixu_app/src/ui/transcript.dart';
import 'package:material_ui/material_ui.dart';

void main() {
  group('formatClock 时间显示', () {
    test('不足一小时用 mm:ss，秒数四舍五入', () {
      expect(formatClock(0), '00:00');
      expect(formatClock(5.4), '00:05');
      expect(formatClock(65), '01:05');
      expect(formatClock(599.6), '10:00');
    });

    test('超过一小时带小时段', () {
      expect(formatClock(3600), '1:00:00');
      expect(formatClock(3725), '1:02:05');
    });

    test('负数与非数字都按 0 处理', () {
      expect(formatClock(-3), '00:00');
      expect(formatClock(double.nan), '00:00');
      expect(formatClock(double.infinity), '00:00');
    });
  });

  group('annotationColor 颜色解析', () {
    test('支持 #rrggbb 与 #aarrggbb', () {
      expect(annotationColor('#fcd34d'), const Color(0xFFFCD34D));
      expect(annotationColor('#80fcd34d'), const Color(0x80FCD34D));
      expect(annotationColor('60a5fa'), const Color(0xFF60A5FA));
    });

    test('解析不了时回落到默认琥珀色', () {
      expect(annotationColor(''), const Color(0xFFFCD34D));
      expect(annotationColor('zzz'), const Color(0xFFFCD34D));
    });
  });

  group('转写文本解析', () {
    test('识别 mm:ss 与 h:mm:ss，没时间的行并进上一句', () {
      final segments = parseTranscript(
        '00:12 第一句\n00:45 第二句\n补一句\n[1:02:03] 第三句',
        duration: 4000,
      );

      expect(
        segments.map((segment) => segment.text),
        ['第一句', '第二句 补一句', '第三句'],
      );
      expect(segments[0].start, 12);
      expect(segments[1].start, 45);
      expect(segments[2].start, 3723);
      expect(segments[0].end, 45, reason: '结束时间取下一句的开始');
      expect(segments[1].end, 3723);
      expect(segments[2].end, 4000, reason: '最后一句收到录音结尾');
      expect(segments.map((segment) => segment.id).toSet(), hasLength(3));
    });

    test('第一行没时间就从 0 秒开始', () {
      final segments = parseTranscript('开场先点名\n00:30 正式内容');
      expect(segments.first.start, 0);
      expect(segments.first.end, 30);
      expect(segments.first.text, '开场先点名');
    });

    test('空文本得到空转写', () {
      expect(parseTranscript('   \n\n '), isEmpty);
    });

    test('转成文本再解析回来内容不变', () {
      final text = transcriptToText(
        parseTranscript('00:05 一句\n01:05 两句', duration: 100),
      );
      expect(text, '00:05 一句\n01:05 两句');
    });
  });
}
