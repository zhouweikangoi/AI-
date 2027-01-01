import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/domain/task.dart';

void main() {
  group('dueInfo 截止日期', () {
    final now = DateTime(2026, 12, 21, 15, 30);

    test('空值与非法格式返回 null', () {
      expect(dueInfo(null, now: now), isNull);
      expect(dueInfo('', now: now), isNull);
      expect(dueInfo('2026/12/21', now: now), isNull);
      expect(dueInfo('2026-02-30', now: now), isNull, reason: '不存在的日期不能被静默进位');
    });

    test('过期按天数显示', () {
      final info = dueInfo('2026-12-19', now: now)!;
      expect(info.text, '已过期 2 天');
      expect(info.short, '已过期');
      expect(info.tone, DueTone.over);
    });

    test('今天 / 明天 / 三天内 / 更远', () {
      expect(dueInfo('2026-12-21', now: now)!.text, '今天截止');
      expect(dueInfo('2026-12-21', now: now)!.tone, DueTone.today);
      expect(dueInfo('2026-12-22', now: now)!.text, '明天截止');
      expect(dueInfo('2026-12-23', now: now)!.text, '2 天后截止');
      expect(dueInfo('2026-12-23', now: now)!.tone, DueTone.soon);
      final later = dueInfo('2026-12-30', now: now)!;
      expect(later.text, '12 月 30 日截止');
      expect(later.short, '12/30');
      expect(later.tone, DueTone.later);
    });

    test('跨月与闰年边界', () {
      expect(dueInfo('2027-01-01', now: DateTime(2026, 12, 31))!.text, '明天截止');
      expect(dueInfo('2024-02-29', now: DateTime(2024, 2, 28))!.text, '明天截止');
      expect(dueInfo('2024-02-30', now: DateTime(2024, 2, 28)), isNull);
    });
  });

  group('Task 序列化', () {
    test('完整任务往返不丢字段', () {
      final now = DateTime.utc(2026, 12, 21, 8);
      final task = Task(
        id: 't1',
        title: '机器学习第三章',
        course: '机器学习',
        dueAt: '2026-12-23',
        description: '读完并整理结论',
        materials: [
          const StudyMaterial(
            id: 'm1',
            kind: MaterialKind.pdf,
            name: '讲义.pdf',
            page: 4,
            pageCount: 30,
            paragraph: 3,
            fingerprint: 'abc',
            filePath: 'files/m1.pdf',
            citation: Citation(authors: '周志华', title: '机器学习', year: '2024'),
          ),
        ],
        annotations: [
          Annotation(
            id: 'a1',
            materialId: 'm1',
            page: 4,
            paragraph: 3,
            kind: AnnotationKind.highlight,
            color: '#fcd34d',
            quote: '交叉熵',
            note: '考点',
            rects: const [RectD(0.1, 0.2, 0.3, 0.04)],
            createdAt: now,
            updatedAt: now,
          ),
        ],
        nextSteps: const ['复习第三章'],
        nextStepsDone: const ['复习第三章'],
        progress: Progress(
          note: '读到第 4 页',
          anchor: const Anchor(materialId: 'm1', page: 4, paragraph: 3),
          updatedAt: now,
          lastDevice: DeviceKind.phone,
        ),
        createdAt: now,
        updatedAt: now,
      );

      final restored = Task.fromJson(task.toJson());
      expect(restored.toJson(), task.toJson());
      expect(restored.progress.lastDevice, DeviceKind.phone);
      expect(restored.progress.anchor?.paragraph, 3);
      expect(restored.materials.single.pageCount, 30);
      expect(restored.materials.single.citation?.authors, '周志华');
      expect(restored.liveAnnotations.single.note, '考点');
    });

    test('旧版本缺失字段时按默认值容错', () {
      final task = Task.fromJson({'id': 'legacy', 'title': '旧任务'});
      expect(task.id, 'legacy');
      expect(task.title, '旧任务');
      expect(task.materials, isEmpty);
      expect(task.annotations, isEmpty);
      expect(task.description, '');
      expect(task.deleted, isFalse);
    });

    test('删除墓碑会被 liveAnnotations 过滤', () {
      final now = DateTime.utc(2026, 12, 21);
      final task = Task.create(id: 't', now: now).copyWith(
        annotations: [
          Annotation(
            id: 'live',
            materialId: 'm',
            page: 1,
            kind: AnnotationKind.note,
            color: '#000',
            createdAt: now,
            updatedAt: now,
          ),
          Annotation(
            id: 'gone',
            materialId: 'm',
            page: 1,
            kind: AnnotationKind.note,
            color: '#000',
            createdAt: now,
            updatedAt: now,
            deleted: true,
          ),
        ],
      );
      expect(task.liveAnnotations.map((a) => a.id), ['live']);
    });

    test('未知批注类型与缺失字段按默认值容错', () {
      final annotation = Annotation.fromJson({
        'id': 'a1',
        'materialId': 'm1',
        'page': 2,
        'kind': 'unknown',
        'createdAt': '2026-12-21T09:00:00.000Z',
        'updatedAt': '2026-12-21T09:00:00.000Z',
      });

      expect(annotation.kind, AnnotationKind.highlight);
      expect(annotation.color, '#fcd34d');
      expect(annotation.deleted, isFalse);
      expect(annotation.rects, isEmpty);
      expect(annotation.points, isEmpty);
    });

    test('copyWith 能清空课程与截止日期', () {
      final task = Task.create(
        id: 't',
        now: DateTime.utc(2026, 12, 21),
        title: '  复习  ',
        course: '机器学习',
        dueAt: '2026-12-23',
      );
      expect(task.title, '复习');
      final cleared = task.copyWith(clearCourse: true, clearDueAt: true);
      expect(cleared.course, isNull);
      expect(cleared.dueAt, isNull);
      expect(cleared.copyWith(course: '数据结构').course, '数据结构');
    });

    test('能按 id 找材料，断点可以清空', () {
      final now = DateTime.utc(2026, 12, 21);
      final task = Task.create(id: 't', now: now).copyWith(
        materials: const [
          StudyMaterial(
            id: 'm1',
            kind: MaterialKind.pdf,
            name: '讲义.pdf',
            page: 4,
            pageCount: 20,
          ),
        ],
        progress: Progress(
          note: '',
          anchor: const Anchor(materialId: 'm1', page: 4),
          updatedAt: now,
          lastDevice: DeviceKind.desktop,
        ),
      );

      expect(task.materialById('m1')?.pageCount, 20);
      expect(task.materialById('missing'), isNull);
      expect(task.progress.copyWith(clearAnchor: true).anchor, isNull);
    });

    test('记录阅读位置时材料页码与锚点一起更新', () {
      final now = DateTime.utc(2026, 12, 21);
      final later = now.add(const Duration(minutes: 5));
      final task = Task.create(id: 't', now: now).copyWith(
        materials: const [
          StudyMaterial(
            id: 'm1',
            kind: MaterialKind.pdf,
            name: '讲义.pdf',
            page: 1,
            pageCount: 20,
          ),
        ],
      );

      final read = task.withReadingPosition(
        materialId: 'm1',
        page: 7,
        now: later,
        device: DeviceKind.phone,
      );

      expect(read.materialById('m1')?.page, 7);
      expect(read.progress.anchor, const Anchor(materialId: 'm1', page: 7));
      expect(read.progress.lastDevice, DeviceKind.phone);
      expect(read.updatedAt, later);
      expect(
        identical(
          task.withReadingPosition(materialId: 'missing', page: 2, now: now),
          task,
        ),
        isTrue,
        reason: '材料已被移除时不应该留下指向空材料的锚点',
      );
    });

    test('两份材料各记各的页码，锚点指向最近读的那份', () {
      final now = DateTime.utc(2026, 12, 21, 9);
      final two = Task.create(id: 't', now: now).copyWith(
        materials: const [
          StudyMaterial(
            id: 'a',
            kind: MaterialKind.pdf,
            name: '讲义.pdf',
            page: 1,
            pageCount: 20,
          ),
          StudyMaterial(
            id: 'b',
            kind: MaterialKind.pdf,
            name: '习题.pdf',
            page: 1,
            pageCount: 8,
          ),
        ],
      );

      final afterB = two
          .withReadingPosition(materialId: 'a', page: 3, now: now)
          .withReadingPosition(materialId: 'b', page: 7, now: now);

      expect(afterB.materialById('a')?.page, 3, reason: '读另一份不该覆盖这份的页码');
      expect(afterB.materialById('b')?.page, 7);
      expect(afterB.progress.anchor, const Anchor(materialId: 'b', page: 7));
    });

    test('纯笔记正文能序列化，旧数据缺字段时为空串', () {
      const material = StudyMaterial(
        id: 'n1',
        kind: MaterialKind.note,
        name: '课堂笔记',
        note: '信息增益 = 熵 - 条件熵',
      );

      final restored = StudyMaterial.fromJson(material.toJson());
      expect(restored.note, '信息增益 = 熵 - 条件熵');
      expect(material.toJson()['note'], '信息增益 = 熵 - 条件熵');

      final legacy = StudyMaterial.fromJson({
        'id': 'n2',
        'kind': 'note',
        'name': '旧笔记',
      });
      expect(legacy.note, '');
      expect(legacy.transcript, isEmpty);
    });

    test('引用信息摘要只拼有内容的字段', () {
      const empty = Citation();
      expect(empty.isEmpty, isTrue);
      expect(empty.label, '');

      const citation = Citation(
        authors: '周志华',
        year: '2016',
        source: '清华大学出版社',
      );
      expect(citation.label, '周志华 · 2016 · 清华大学出版社');
      expect(citation.copyWith(year: '2024').label, '周志华 · 2024 · 清华大学出版社');
    });

    test('录音只记秒数，不覆盖页码；两者可以同时更新', () {
      final now = DateTime.utc(2026, 12, 21, 9);
      final task = Task.create(id: 't', now: now).copyWith(
        materials: const [
          StudyMaterial(
            id: 'm1',
            kind: MaterialKind.audio,
            name: '录音',
            timestamp: 3,
          ),
        ],
      );

      final heard = task.withReadingPosition(
        materialId: 'm1',
        timestamp: 42.5,
        now: now,
      );
      expect(heard.materialById('m1')?.timestamp, 42.5);
      expect(heard.materialById('m1')?.page, isNull);
      expect(
        heard.progress.anchor,
        const Anchor(materialId: 'm1', timestamp: 42.5),
      );

      final both = heard.withReadingPosition(
        materialId: 'm1',
        page: 2,
        now: now,
      );
      expect(both.materialById('m1')?.page, 2);
      expect(both.materialById('m1')?.timestamp, 42.5, reason: '只传页码时不能把秒数抹掉');
    });

    test('withMaterial 只替换同一份材料，并刷新更新时间', () {
      final now = DateTime.utc(2026, 12, 21, 9);
      final later = now.add(const Duration(minutes: 1));
      final task = Task.create(id: 't', now: now).copyWith(
        materials: const [
          StudyMaterial(id: 'a', kind: MaterialKind.note, name: 'A', note: '一'),
          StudyMaterial(id: 'b', kind: MaterialKind.note, name: 'B', note: '二'),
        ],
      );

      final next = task.withMaterial(
        task.materialById('a')!.copyWith(note: '改过'),
        now: later,
      );
      expect(next.materialById('a')?.note, '改过');
      expect(next.materialById('b')?.note, '二');
      expect(next.updatedAt, later);
      expect(
        identical(
          task.withMaterial(
            const StudyMaterial(id: 'x', kind: MaterialKind.note, name: 'X'),
            now: later,
          ),
          task,
        ),
        isTrue,
        reason: '材料不在这个任务里时不应凭空加进去',
      );
    });
  });

  group('序列化边界与容错', () {
    test('转写句、偏移点、矩形往返不丢字段，缺失字段按零值兜底', () {
      const segment = TranscriptSegment(
        id: 's1',
        start: 1.5,
        end: 4,
        text: '一句',
      );
      expect(
        TranscriptSegment.fromJson(segment.toJson()).toJson(),
        segment.toJson(),
      );
      final legacySegment = TranscriptSegment.fromJson({});
      expect(legacySegment.id, '');
      expect(legacySegment.start, 0);
      expect(legacySegment.end, 0);
      expect(legacySegment.text, '');

      const point = OffsetD(0.25, 0.75);
      expect(OffsetD.fromJson(point.toJson()).toJson(), point.toJson());
      expect(OffsetD.fromJson({}).x, 0);

      const rect = RectD(0.1, 0.2, 0.3, 0.4);
      expect(RectD.fromJson(rect.toJson()).toJson(), rect.toJson());
      expect(RectD.fromJson({}).w, 0);
    });

    test('未知材料类型回落到纯笔记，未知设备回落到电脑', () {
      final material = StudyMaterial.fromJson({
        'id': 'm',
        'kind': 'video',
        'name': '视频',
      });
      expect(material.kind, MaterialKind.note);

      final progress = Progress.fromJson({
        'lastDevice': 'watch',
        'updatedAt': '2026-12-21T09:00:00.000Z',
      });
      expect(progress.lastDevice, DeviceKind.desktop);
      expect(progress.anchor, isNull);
    });

    test('Progress.copyWith 可更新设备与时间，锚点保留', () {
      final at = DateTime.utc(2026, 12, 21, 9);
      final progress = Progress(
        note: 'n',
        anchor: const Anchor(materialId: 'm', page: 2),
        updatedAt: at,
        lastDevice: DeviceKind.desktop,
      );
      final next = progress.copyWith(
        updatedAt: at.add(const Duration(minutes: 1)),
        lastDevice: DeviceKind.tablet,
      );
      expect(next.note, 'n');
      expect(next.anchor, const Anchor(materialId: 'm', page: 2));
      expect(next.lastDevice, DeviceKind.tablet);
      expect(next.updatedAt, at.add(const Duration(minutes: 1)));
    });

    test('锚点相等性与 hashCode 覆盖全部字段', () {
      const a = Anchor(materialId: 'm', page: 2, paragraph: 3, timestamp: 4.5);
      const b = Anchor(materialId: 'm', page: 2, paragraph: 3, timestamp: 4.5);
      expect(a, b);
      expect(a.hashCode, b.hashCode);
      expect({a}.contains(b), isTrue);
      expect(Anchor.fromJson(a.toJson()).toJson(), a.toJson());
    });

    test('引用信息 copyWith 可补齐每个字段，摘要只拼作者/年份/出处', () {
      final filled = const Citation().copyWith(
        authors: 'A',
        title: 'T',
        year: '2020',
        source: 'S',
        doi: '10/x',
        url: 'https://x',
      );
      expect(filled.label, 'A · 2020 · S');
      expect(filled.toJson()['title'], 'T');
      expect(filled.toJson()['doi'], '10/x');
      expect(filled.toJson()['url'], 'https://x');
      expect(filled.isEmpty, isFalse);
    });

    test('材料转写与来源能序列化', () {
      const material = StudyMaterial(
        id: 'm',
        kind: MaterialKind.audio,
        name: '录音',
        source: 'record',
        transcript: [TranscriptSegment(id: 's', start: 0, end: 2, text: '你好')],
        duration: 2,
      );
      final json = material.toJson();
      expect(json['source'], 'record');
      final restored = StudyMaterial.fromJson(json);
      expect(restored.transcript.single.text, '你好');
      expect(restored.source, 'record');
    });
  });

  group('纸质页码对齐', () {
    test('未对齐（offset 0）时不做换算', () {
      expect(physicalPageOf(3, 0), isNull);
      expect(pdfPageFromPhysical(3, 0), isNull);
    });

    test('对齐后 PDF 页与纸质页互算', () {
      // PDF 第 12 页是纸质第 1 页 → offset = 11。
      expect(physicalPageOf(12, 11), 1);
      expect(physicalPageOf(13, 11), 2);
      expect(pdfPageFromPhysical(1, 11), 12);
      // 目录、封面落在正文之前：不显示纸质页码。
      expect(physicalPageOf(11, 11), isNull);
    });

    test('pageOffset 参与序列化，0 时不写进 JSON', () {
      final material = StudyMaterial(
        id: 'm1',
        kind: MaterialKind.pdf,
        name: '教材.pdf',
        pageOffset: 11,
      );
      expect(material.toJson()['pageOffset'], 11);
      expect(StudyMaterial.fromJson(material.toJson()).pageOffset, 11);

      const plain = StudyMaterial(
        id: 'm2',
        kind: MaterialKind.pdf,
        name: '讲义.pdf',
      );
      expect(plain.toJson().containsKey('pageOffset'), isFalse);
      expect(StudyMaterial.fromJson(plain.toJson()).pageOffset, 0);

      // copyWith 可以对齐也可以清掉。
      expect(plain.copyWith(pageOffset: 5).pageOffset, 5);
      expect(plain.copyWith(pageOffset: 5).copyWith(pageOffset: 0).pageOffset, 0);
    });
  });
}
