import '../domain/task.dart';
import 'format.dart';

/// 自动续学的类型：决定图标和“继续”按钮落到哪。
enum ResumeKind { reading, listening, viewing, note, nextStep, done }

/// 自动生成的“上次停在哪”。
///
/// 全部来自阅读位置、批注、听写稿和下一步，不需要用户手填；
/// 没有可靠信号时返回 null，界面就显示“还没开始”，不编内容。
class ResumePoint {
  const ResumePoint({
    required this.text,
    this.detail,
    this.materialId,
    this.page,
    this.seconds,
    this.kind = ResumeKind.reading,
  });

  final String text;

  /// 补一行上下文：刚记的批注、当前听写句、笔记最后一句。
  final String? detail;

  final String? materialId;
  final int? page;
  final double? seconds;
  final ResumeKind kind;

  /// 有材料锚点才能一键继续；只有“下一步/已完成”时不可直接继续。
  bool get canContinue => materialId != null;
}

/// 按优先级算出一条续学摘要：材料锚点 → 笔记正文 → 下一步 → 已完成。
ResumePoint? resumePointOf(Task task) {
  final anchor = task.progress.anchor;
  final material = anchor == null ? null : task.materialById(anchor.materialId);
  if (anchor != null && material != null) {
    return _fromAnchor(task, material, anchor);
  }

  // 锚点指向的材料被删了，退回到最新一条有正文的笔记。
  for (final item in task.materials) {
    if (item.kind != MaterialKind.note) continue;
    if (item.note.trim().isEmpty) continue;
    return ResumePoint(
      text: '笔记《${item.name}》',
      detail: '写到：${_short(_lastLine(item.note))}',
      materialId: item.id,
      kind: ResumeKind.note,
    );
  }

  if (task.nextSteps.isNotEmpty) {
    return ResumePoint(
      text: '下一步：${task.nextSteps.first}',
      kind: ResumeKind.nextStep,
    );
  }
  if (task.nextStepsDone.isNotEmpty) {
    return const ResumePoint(text: '已完成', kind: ResumeKind.done);
  }
  return null;
}

ResumePoint _fromAnchor(Task task, StudyMaterial material, Anchor anchor) {
  switch (material.kind) {
    case MaterialKind.pdf:
      final page = anchor.page ?? material.page ?? 1;
      return ResumePoint(
        text: '读到《${material.name}》第 $page 页',
        detail: _annotationDetail(task, material, page),
        materialId: material.id,
        page: page,
      );
    case MaterialKind.audio:
      final seconds = anchor.timestamp ?? material.timestamp ?? 0;
      return ResumePoint(
        text: '听到《${material.name}》${formatClock(seconds)}',
        detail:
            _transcriptDetail(material, seconds) ??
            _annotationDetail(task, material, null),
        materialId: material.id,
        seconds: seconds,
        kind: ResumeKind.listening,
      );
    case MaterialKind.image:
      return ResumePoint(
        text: '看过《${material.name}》',
        detail: _annotationDetail(task, material, null),
        materialId: material.id,
        kind: ResumeKind.viewing,
      );
    case MaterialKind.note:
      return ResumePoint(
        text: '笔记《${material.name}》',
        detail: material.note.trim().isEmpty
            ? null
            : '写到：${_short(_lastLine(material.note))}',
        materialId: material.id,
        kind: ResumeKind.note,
      );
  }
}

/// 这一页最后一条有文字的批注，拿它当“刚才在想什么”。
String? _annotationDetail(Task task, StudyMaterial material, int? page) {
  Annotation? latest;
  for (final annotation in task.liveAnnotations) {
    if (annotation.materialId != material.id) continue;
    if (page != null && annotation.page != page) continue;
    final text = (annotation.note ?? annotation.quote ?? '').trim();
    if (text.isEmpty) continue;
    if (latest == null || annotation.updatedAt.isAfter(latest.updatedAt)) {
      latest = annotation;
    }
  }
  if (latest == null) return null;
  return '刚记：${_short(latest.note ?? latest.quote ?? '')}';
}

/// 停在录音的哪一句听写稿上。
String? _transcriptDetail(StudyMaterial material, double seconds) {
  for (final segment in material.transcript) {
    if (seconds >= segment.start && seconds < segment.end) {
      return '「${_short(segment.text)}」';
    }
  }
  return null;
}

String _lastLine(String text) {
  final lines = text
      .split('\n')
      .map((line) => line.trim())
      .where((line) => line.isNotEmpty)
      .toList();
  return lines.isEmpty ? '' : lines.last;
}

String _short(String text, [int max = 22]) {
  final flat = text.trim().replaceAll(RegExp(r'\s+'), ' ');
  final runes = flat.runes.toList(growable: false);
  if (runes.length <= max) return flat;
  // 按码点截断，别把表情的代理对切成半个字符。
  return '${String.fromCharCodes(runes.take(max))}…';
}
