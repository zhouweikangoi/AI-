import 'package:uuid/uuid.dart';

import '../domain/task.dart';
import 'format.dart';

/// 转写文本 → 可编辑的一行一句：「00:12 这一句的内容」。
String transcriptToText(List<TranscriptSegment> segments) => segments
    .map((segment) => '${formatClock(segment.start)} ${segment.text}')
    .join('\n');

/// 把编辑框里的文本解析回转写句。
///
/// 每行开头可以带 `mm:ss`、`[mm:ss]` 或 `h:mm:ss`；没带时间的行会接在上一句后面，
/// 这样从别处粘贴一段纯文字也能存进来。每句的结束时间取下一句的开始时间。
List<TranscriptSegment> parseTranscript(String text, {double? duration}) {
  final entries = <({double start, String text})>[];
  final pattern = RegExp(
    r'^\[?(\d{1,2}):(\d{2})(?::(\d{2}))?\]?[\s:：\-—]*(.*)$',
  );

  for (final line in text.split('\n')) {
    final trimmed = line.trim();
    if (trimmed.isEmpty) continue;
    final match = pattern.firstMatch(trimmed);
    if (match == null) {
      if (entries.isEmpty) {
        entries.add((start: 0, text: trimmed));
      } else {
        final last = entries.removeLast();
        entries.add((start: last.start, text: '${last.text} $trimmed'));
      }
      continue;
    }
    final first = int.parse(match.group(1)!);
    final secondPart = int.parse(match.group(2)!);
    final third = match.group(3);
    final start = third == null
        ? first * 60 + secondPart
        : first * 3600 + secondPart * 60 + int.parse(third);
    final body = (match.group(4) ?? '').trim();
    if (body.isEmpty) continue;
    entries.add((start: start.toDouble(), text: body));
  }

  final id = const Uuid();
  return [
    for (var index = 0; index < entries.length; index++)
      TranscriptSegment(
        id: id.v4(),
        start: entries[index].start,
        end: _endOf(entries, index, duration),
        text: entries[index].text,
      ),
  ];
}

double _endOf(
  List<({double start, String text})> entries,
  int index,
  double? duration,
) {
  if (index + 1 < entries.length) return entries[index + 1].start;
  final last = entries[index].start + 3;
  if (duration == null || duration <= entries[index].start) return last;
  return duration;
}
