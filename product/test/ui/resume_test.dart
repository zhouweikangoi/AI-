import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/domain/task.dart';
import 'package:jixu_app/src/ui/resume.dart';

Task _task({
  List<StudyMaterial> materials = const [],
  List<Annotation> annotations = const [],
  List<String> nextSteps = const [],
  List<String> nextStepsDone = const [],
  Anchor? anchor,
}) {
  final now = DateTime.utc(2026, 12, 21, 9);
  return Task.create(id: 't', now: now).copyWith(
    materials: materials,
    annotations: annotations,
    nextSteps: nextSteps,
    nextStepsDone: nextStepsDone,
    progress: Progress(note: '', anchor: anchor, updatedAt: now),
  );
}

Annotation _note({
  required String id,
  required String materialId,
  required int page,
  required String text,
  int minutes = 0,
}) {
  final at = DateTime.utc(2026, 12, 21, 9, minutes);
  return Annotation(
    id: id,
    materialId: materialId,
    page: page,
    kind: AnnotationKind.note,
    color: '#fcd34d',
    note: text,
    createdAt: at,
    updatedAt: at,
  );
}

void main() {
  group('resumePointOf 自动续学', () {
    test('新任务没有任何信号时返回 null，不编内容', () {
      expect(resumePointOf(_task()), isNull);
    });

    test('PDF 带出页码和这一页最后一条批注', () {
      const material = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.pdf,
        name: '讲义.pdf',
        page: 4,
        pageCount: 30,
      );
      final point = resumePointOf(
        _task(
          materials: const [material],
          anchor: const Anchor(materialId: 'm1', page: 4),
          annotations: [
            _note(id: 'a1', materialId: 'm1', page: 4, text: '旧的一条'),
            _note(
              id: 'a2',
              materialId: 'm1',
              page: 4,
              text: '信息增益的定义',
              minutes: 5,
            ),
            _note(
              id: 'a3',
              materialId: 'm1',
              page: 5,
              text: '下一页的',
              minutes: 9,
            ),
          ],
        ),
      )!;

      expect(point.text, '读到《讲义.pdf》第 4 页');
      expect(point.detail, '刚记：信息增益的定义');
      expect(point.canContinue, isTrue);
      expect(point.page, 4);
      expect(point.kind, ResumeKind.reading);
    });

    test('录音带出秒数和当前听写句', () {
      const material = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.audio,
        name: '第三讲',
        timestamp: 754,
        transcript: [
          TranscriptSegment(id: 's1', start: 0, end: 30, text: '先复习熵'),
          TranscriptSegment(id: 's2', start: 700, end: 800, text: '再看信息增益'),
        ],
      );
      final point = resumePointOf(
        _task(
          materials: const [material],
          anchor: const Anchor(materialId: 'm1', timestamp: 754),
        ),
      )!;

      expect(point.text, '听到《第三讲》12:34');
      expect(point.detail, '「再看信息增益」');
      expect(point.seconds, 754);
      expect(point.kind, ResumeKind.listening);
    });

    test('没有锚点时退到笔记最后一句', () {
      final point = resumePointOf(
        _task(
          materials: const [
            StudyMaterial(
              id: 'n1',
              kind: MaterialKind.note,
              name: '课堂笔记',
              note: '第一行\n\n最后一句写在这里',
            ),
          ],
        ),
      )!;

      expect(point.text, '笔记《课堂笔记》');
      expect(point.detail, '写到：最后一句写在这里');
      expect(point.kind, ResumeKind.note);
      expect(point.canContinue, isTrue);
    });

    test('再退到下一步，全部完成时显示已完成', () {
      final next = resumePointOf(_task(nextSteps: const ['复习第 4 页']))!;
      expect(next.text, '下一步：复习第 4 页');
      expect(next.canContinue, isFalse);
      expect(next.kind, ResumeKind.nextStep);

      final done = resumePointOf(_task(nextStepsDone: const ['复习第 4 页']))!;
      expect(done.text, '已完成');
      expect(done.kind, ResumeKind.done);
    });

    test('锚点指向的材料被删掉时，不显示坏位置', () {
      final point = resumePointOf(
        _task(
          anchor: const Anchor(materialId: 'gone', page: 8),
          nextSteps: const ['重看第 2 页'],
        ),
      )!;
      expect(point.text, '下一步：重看第 2 页');
      expect(point.canContinue, isFalse);
    });

    test('图片只记看过，不编页码', () {
      final point = resumePointOf(
        _task(
          materials: const [
            StudyMaterial(id: 'm1', kind: MaterialKind.image, name: '课件.png'),
          ],
          anchor: const Anchor(materialId: 'm1', page: 1),
        ),
      )!;
      expect(point.text, '看过《课件.png》');
      expect(point.page, isNull);
      expect(point.kind, ResumeKind.viewing);
    });

    test('录音没有听写稿时，用最近一条批注当上下文', () {
      final point = resumePointOf(
        _task(
          materials: const [
            StudyMaterial(
              id: 'm1',
              kind: MaterialKind.audio,
              name: '第三讲',
              timestamp: 40,
            ),
          ],
          anchor: const Anchor(materialId: 'm1', timestamp: 40),
          annotations: [
            _note(id: 'a1', materialId: 'm1', page: 1, text: '这里没听清'),
            _note(id: 'a2', materialId: 'm1', page: 1, text: '   ', minutes: 5),
          ],
        ),
      )!;
      expect(point.text, '听到《第三讲》00:40');
      expect(point.detail, '刚记：这里没听清');
      expect(point.kind, ResumeKind.listening);
    });

    test('锚点在纯笔记上时，空正文不编详情，有正文取最后一句', () {
      final empty = resumePointOf(
        _task(
          materials: const [
            StudyMaterial(id: 'n1', kind: MaterialKind.note, name: '空白笔记'),
          ],
          anchor: const Anchor(materialId: 'n1'),
        ),
      )!;
      expect(empty.text, '笔记《空白笔记》');
      expect(empty.detail, isNull);
      expect(empty.kind, ResumeKind.note);

      final filled = resumePointOf(
        _task(
          materials: const [
            StudyMaterial(
              id: 'n1',
              kind: MaterialKind.note,
              name: '课堂笔记',
              note: '第一行\n第二行\n\n',
            ),
          ],
          anchor: const Anchor(materialId: 'n1'),
        ),
      )!;
      expect(filled.detail, '写到：第二行');
    });

    test('PDF 锚点没写页码时退回材料自己的页码', () {
      final point = resumePointOf(
        _task(
          materials: const [
            StudyMaterial(
              id: 'm1',
              kind: MaterialKind.pdf,
              name: '讲义.pdf',
              page: 9,
              pageCount: 20,
            ),
          ],
          anchor: const Anchor(materialId: 'm1'),
        ),
      )!;
      expect(point.text, '读到《讲义.pdf》第 9 页');
      expect(point.page, 9);
    });

    test('过长的笔记摘要按字符截断并加省略号，不截坏表情', () {
      final long = '一二三四五六七八九十一二三四五六七八九十一二三四五';
      final point = resumePointOf(
        _task(
          materials: [
            StudyMaterial(
              id: 'n1',
              kind: MaterialKind.note,
              name: '长笔记',
              note: long,
            ),
          ],
        ),
      )!;
      expect(point.detail, '写到：${long.substring(0, 22)}…');

      final emoji = '${'a' * 21}😀尾巴';
      final emojiPoint = resumePointOf(
        _task(
          materials: [
            StudyMaterial(
              id: 'n1',
              kind: MaterialKind.note,
              name: '表情',
              note: emoji,
            ),
          ],
        ),
      )!;
      final detail = emojiPoint.detail!;
      expect(detail.contains('\uFFFD'), isFalse, reason: '不能把代理对切成半个字符');
      expect(detail.endsWith('…'), isTrue);
      expect(detail.runes.length, lessThanOrEqualTo(22 + 1 + 3));
    });

    test('笔记正文全为空白时不算有效笔记，继续往后找', () {
      final point = resumePointOf(
        _task(
          materials: const [
            StudyMaterial(
              id: 'n1',
              kind: MaterialKind.note,
              name: '空白',
              note: '  \n ',
            ),
          ],
          nextSteps: const ['复习第 4 页'],
        ),
      )!;
      expect(point.text, '下一步：复习第 4 页');
    });
  });
}
