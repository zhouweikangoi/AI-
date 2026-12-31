import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/gestures.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/domain/task.dart';
import 'package:jixu_app/src/ui/annotation_layer.dart';
import 'package:material_ui/material_ui.dart';

Annotation _annotation({
  String id = 'a1',
  int page = 1,
  AnnotationKind kind = AnnotationKind.note,
  List<RectD> rects = const [],
  List<OffsetD> points = const [],
  bool deleted = false,
}) {
  final at = DateTime.utc(2026, 12, 21, 9);
  return Annotation(
    id: id,
    materialId: 'm1',
    page: page,
    kind: kind,
    color: '#fcd34d',
    note: kind == AnnotationKind.note ? '批注' : null,
    rects: rects,
    points: points,
    createdAt: at,
    updatedAt: at,
    deleted: deleted,
  );
}

Future<Uint8List> _paint(void Function(Canvas canvas, Size size) draw) async {
  final recorder = ui.PictureRecorder();
  final canvas = Canvas(recorder);
  draw(canvas, const Size(100, 100));
  final image = await recorder.endRecording().toImage(100, 100);
  final data = await image.toByteData(format: ui.ImageByteFormat.rawRgba);
  image.dispose();
  return data!.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes);
}

int _alphaAt(Uint8List bytes, int x, int y) => bytes[(y * 100 + x) * 4 + 3];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('AnnotationSettings', () {
    test('copyWith 只改指定字段', () {
      const base = AnnotationSettings();
      expect(base.editing, isFalse);
      expect(base.tool, AnnotationKind.ink);
      expect(base.color, annotationColors.first);
      expect(base.stylusOnly, isFalse);

      final next = base.copyWith(
        editing: true,
        tool: AnnotationKind.highlight,
        color: '#60a5fa',
        stylusOnly: true,
      );
      expect(next.editing, isTrue);
      expect(next.tool, AnnotationKind.highlight);
      expect(next.color, '#60a5fa');
      expect(next.stylusOnly, isTrue);

      final unchanged = next.copyWith();
      expect(unchanged.editing, next.editing);
      expect(unchanged.tool, next.tool);
      expect(unchanged.color, next.color);
      expect(unchanged.stylusOnly, next.stylusOnly);
    });

    test('默认颜色在可选色板里', () {
      expect(annotationColors, contains(const AnnotationSettings().color));
      expect(annotationColors, hasLength(4));
    });
  });

  group('AnnotationSurface 只读与编辑', () {
    testWidgets('只读且没有标注时不占位，也不吃手势', (tester) async {
      final annotations = ValueNotifier<List<Annotation>>(const []);
      final settings = ValueNotifier(const AnnotationSettings());
      var commits = 0;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(
              child: SizedBox(
                width: 400,
                height: 300,
                child: AnnotationSurface(
                  annotations: annotations,
                  page: 1,
                  settings: settings,
                  onCommit: (_, _, _, _, _) => commits++,
                ),
              ),
            ),
          ),
        ),
      );
      expect(find.byKey(const Key('annotation-surface')), findsNothing);
      expect(find.byType(CustomPaint), findsWidgets);
      await tester.tapAt(tester.getCenter(find.byType(Scaffold)));
      await tester.pump();
      expect(commits, 0);
      annotations.dispose();
      settings.dispose();
    });

    testWidgets('只读时画已有标注，但不接受新的手写', (tester) async {
      final annotations = ValueNotifier<List<Annotation>>([
        _annotation(
          kind: AnnotationKind.ink,
          points: const [OffsetD(0.1, 0.1), OffsetD(0.9, 0.9)],
        ),
        _annotation(
          id: 'a2',
          kind: AnnotationKind.highlight,
          rects: const [RectD(0.1, 0.2, 0.5, 0.1)],
        ),
        _annotation(
          id: 'a3',
          page: 2,
          kind: AnnotationKind.ink,
          points: const [OffsetD(0, 0)],
        ),
        _annotation(
          id: 'a4',
          kind: AnnotationKind.ink,
          deleted: true,
          points: const [OffsetD(0, 0)],
        ),
      ]);
      final settings = ValueNotifier(const AnnotationSettings());
      var commits = 0;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(
              child: SizedBox(
                width: 400,
                height: 300,
                child: AnnotationSurface(
                  annotations: annotations,
                  page: 1,
                  settings: settings,
                  onCommit: (_, _, _, _, _) => commits++,
                ),
              ),
            ),
          ),
        ),
      );
      expect(find.byKey(const Key('annotation-surface')), findsNothing);
      expect(
        find.descendant(
          of: find.byType(AnnotationSurface),
          matching: find.byType(IgnorePointer),
        ),
        findsOneWidget,
      );

      final gesture = await tester.startGesture(
        tester.getCenter(find.byType(AnnotationSurface)),
        kind: PointerDeviceKind.stylus,
      );
      await gesture.moveBy(const Offset(40, 20));
      await gesture.up();
      await tester.pump();
      expect(commits, 0);

      // 删除标记和别的页的标注不参与当前页绘制。
      final paint = tester.widget<CustomPaint>(
        find.byWidgetPredicate(
          (widget) =>
              widget is CustomPaint && widget.painter is AnnotationPainter,
        ),
      );
      final painter = paint.painter! as AnnotationPainter;
      expect(painter.annotations, hasLength(2));
      annotations.dispose();
      settings.dispose();
    });
  });

  group('AnnotationSurface 手写与高亮', () {
    Future<
      ({
        ValueNotifier<List<Annotation>> annotations,
        ValueNotifier<AnnotationSettings> settings,
        List<
          ({
            int page,
            AnnotationKind kind,
            String color,
            List<RectD> rects,
            List<OffsetD> points,
          })
        >
        commits,
      })
    >
    pumpSurface(
      WidgetTester tester, {
      AnnotationSettings initial = const AnnotationSettings(editing: true),
    }) async {
      final annotations = ValueNotifier<List<Annotation>>(const []);
      final settings = ValueNotifier(initial);
      final commits =
          <
            ({
              int page,
              AnnotationKind kind,
              String color,
              List<RectD> rects,
              List<OffsetD> points,
            })
          >[];
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(
              child: SizedBox(
                width: 400,
                height: 300,
                child: AnnotationSurface(
                  annotations: annotations,
                  page: 2,
                  settings: settings,
                  onCommit: (page, kind, color, rects, points) {
                    commits.add((
                      page: page,
                      kind: kind,
                      color: color,
                      rects: rects,
                      points: points,
                    ));
                  },
                ),
              ),
            ),
          ),
        ),
      );
      return (annotations: annotations, settings: settings, commits: commits);
    }

    testWidgets('手写：归一化坐标、过滤过密点、单点也落笔', (tester) async {
      final harness = await pumpSurface(tester);
      final rect = tester.getRect(find.byKey(const Key('annotation-surface')));

      final pen = await tester.startGesture(
        rect.topLeft + const Offset(200, 150),
        kind: PointerDeviceKind.stylus,
      );
      // 几乎没动的点被丢掉，真正移动后才追加。
      await pen.moveBy(const Offset(0.5, 0.5));
      await pen.moveBy(const Offset(100, 75));
      await pen.up();
      await tester.pump();

      expect(harness.commits, hasLength(1));
      final commit = harness.commits.single;
      expect(commit.page, 2);
      expect(commit.kind, AnnotationKind.ink);
      expect(commit.color, annotationColors.first);
      expect(commit.rects, isEmpty);
      expect(commit.points, hasLength(2));
      expect(commit.points.first.x, closeTo(0.5, 0.001));
      expect(commit.points.first.y, closeTo(0.5, 0.001));
      expect(commit.points.last.x, closeTo(0.75, 0.002));
      expect(commit.points.last.y, closeTo(0.75, 0.002));

      // 只点一下也算一笔，渲染时会画成圆点。
      final tap = await tester.startGesture(
        rect.topLeft + const Offset(10, 10),
        kind: PointerDeviceKind.stylus,
      );
      await tap.up();
      await tester.pump();
      expect(harness.commits, hasLength(2));
      expect(harness.commits.last.points, hasLength(1));

      // 拖出页面外的点被夹回 0..1。
      final outside = await tester.startGesture(
        rect.topLeft + const Offset(2, 2),
        kind: PointerDeviceKind.stylus,
      );
      await outside.moveBy(const Offset(-40, -40));
      await outside.up();
      await tester.pump();
      expect(harness.commits, hasLength(3));
      expect(harness.commits.last.points.last.x, 0);
      expect(harness.commits.last.points.last.y, 0);

      harness.annotations.dispose();
      harness.settings.dispose();
    });

    testWidgets('高亮：太小的框忽略，够大的框归一化后提交', (tester) async {
      final harness = await pumpSurface(
        tester,
        initial: const AnnotationSettings(
          editing: true,
          tool: AnnotationKind.highlight,
          color: '#60a5fa',
        ),
      );
      final rect = tester.getRect(find.byKey(const Key('annotation-surface')));

      await tester.dragFrom(
        rect.topLeft + const Offset(50, 50),
        const Offset(3, 3),
      );
      await tester.pump();
      expect(harness.commits, isEmpty, reason: '小于 6 像素的框不算高亮');

      await tester.dragFrom(
        rect.topLeft + const Offset(50, 50),
        const Offset(120, 60),
      );
      await tester.pump();
      expect(harness.commits, hasLength(1));
      final commit = harness.commits.single;
      expect(commit.kind, AnnotationKind.highlight);
      expect(commit.color, '#60a5fa');
      expect(commit.points, isEmpty);
      expect(commit.rects, hasLength(1));
      expect(commit.rects.single.x, closeTo(50 / 400, 0.001));
      expect(commit.rects.single.y, closeTo(50 / 300, 0.001));
      expect(commit.rects.single.w, closeTo(120 / 400, 0.001));
      expect(commit.rects.single.h, closeTo(60 / 300, 0.001));

      harness.annotations.dispose();
      harness.settings.dispose();
    });

    testWidgets('仅手写笔模式接受手写笔与反手笔，拒绝手指', (tester) async {
      final harness = await pumpSurface(
        tester,
        initial: const AnnotationSettings(editing: true, stylusOnly: true),
      );
      final rect = tester.getRect(find.byKey(const Key('annotation-surface')));

      await tester.dragFrom(
        rect.topLeft + const Offset(30, 30),
        const Offset(40, 20),
      );
      await tester.pump();
      expect(harness.commits, isEmpty);

      final pen = await tester.startGesture(
        rect.topLeft + const Offset(30, 30),
        kind: PointerDeviceKind.stylus,
      );
      await pen.moveBy(const Offset(40, 20));
      await pen.up();
      await tester.pump();
      expect(harness.commits, hasLength(1));

      final eraser = await tester.startGesture(
        rect.topLeft + const Offset(60, 60),
        kind: PointerDeviceKind.invertedStylus,
      );
      await eraser.moveBy(const Offset(30, 10));
      await eraser.up();
      await tester.pump();
      expect(harness.commits, hasLength(2));

      harness.annotations.dispose();
      harness.settings.dispose();
    });

    testWidgets('退出标注模式时丢掉没画完的草稿，取消手势也不落笔', (tester) async {
      final harness = await pumpSurface(tester);
      final rect = tester.getRect(find.byKey(const Key('annotation-surface')));

      final pen = await tester.startGesture(
        rect.topLeft + const Offset(30, 30),
        kind: PointerDeviceKind.stylus,
      );
      await pen.moveBy(const Offset(60, 30));
      harness.settings.value = harness.settings.value.copyWith(editing: false);
      await tester.pumpAndSettle();
      await pen.up();
      await tester.pump();
      expect(harness.commits, isEmpty);

      harness.settings.value = harness.settings.value.copyWith(editing: true);
      await tester.pumpAndSettle();
      final cancelled = await tester.startGesture(
        rect.topLeft + const Offset(30, 30),
        kind: PointerDeviceKind.stylus,
      );
      await cancelled.moveBy(const Offset(60, 30));
      await cancelled.cancel();
      await tester.pump();
      expect(harness.commits, isEmpty);

      harness.annotations.dispose();
      harness.settings.dispose();
    });

    testWidgets('切换 settings 通知对象后，旧监听被移除、新监听生效', (tester) async {
      final annotations = ValueNotifier<List<Annotation>>(const []);
      final first = ValueNotifier(const AnnotationSettings(editing: true));
      final second = ValueNotifier(const AnnotationSettings(editing: true));
      final commits = <List<OffsetD>>[];
      Widget build(ValueNotifier<AnnotationSettings> settings) => MaterialApp(
        home: Scaffold(
          body: Center(
            child: SizedBox(
              width: 400,
              height: 300,
              child: AnnotationSurface(
                annotations: annotations,
                page: 1,
                settings: settings,
                onCommit: (_, _, _, _, points) => commits.add(points),
              ),
            ),
          ),
        ),
      );

      await tester.pumpWidget(build(first));
      await tester.pumpWidget(build(second));
      final rect = tester.getRect(find.byKey(const Key('annotation-surface')));

      final pen = await tester.startGesture(
        rect.topLeft + const Offset(40, 40),
        kind: PointerDeviceKind.stylus,
      );
      await pen.moveBy(const Offset(50, 30));
      // 旧对象不再驱动界面，改它不该清掉草稿。
      first.value = first.value.copyWith(editing: false);
      await tester.pump();
      await pen.up();
      await tester.pump();
      expect(commits, hasLength(1));

      // 新对象生效：退出编辑会清掉草稿。
      final pen2 = await tester.startGesture(
        rect.topLeft + const Offset(40, 40),
        kind: PointerDeviceKind.stylus,
      );
      await pen2.moveBy(const Offset(50, 30));
      second.value = second.value.copyWith(editing: false);
      await tester.pumpAndSettle();
      await pen2.up();
      await tester.pump();
      expect(commits, hasLength(1));

      annotations.dispose();
      first.dispose();
      second.dispose();
    });
  });

  group('AnnotationPainter 绘制', () {
    test('手写空点不画、单点画圆点、多点连线；高亮画半透明块；文字批注不画', () async {
      expect(
        _alphaAt(
          await _paint(
            (canvas, size) => paintStroke(canvas, size, const [], '#fcd34d'),
          ),
          50,
          50,
        ),
        0,
      );

      final dot = await _paint(
        (canvas, size) =>
            paintStroke(canvas, size, const [OffsetD(0.5, 0.5)], '#fcd34d'),
      );
      expect(_alphaAt(dot, 50, 50), greaterThan(0));

      final line = await _paint(
        (canvas, size) => paintStroke(canvas, size, const [
          OffsetD(0.1, 0.2),
          OffsetD(0.9, 0.2),
        ], '#60a5fa'),
      );
      expect(_alphaAt(line, 50, 20), greaterThan(0));
      expect(_alphaAt(line, 50, 80), 0);

      final highlight = await _paint(
        (canvas, size) => paintAnnotation(
          canvas,
          size,
          _annotation(
            kind: AnnotationKind.highlight,
            rects: const [RectD(0.1, 0.1, 0.8, 0.2)],
          ),
        ),
      );
      expect(_alphaAt(highlight, 50, 20), greaterThan(0));
      expect(_alphaAt(highlight, 50, 80), 0);

      final ink = await _paint(
        (canvas, size) => paintAnnotation(
          canvas,
          size,
          _annotation(
            kind: AnnotationKind.ink,
            points: const [OffsetD(0.2, 0.5), OffsetD(0.8, 0.5)],
          ),
        ),
      );
      expect(_alphaAt(ink, 50, 50), greaterThan(0));

      final note = await _paint(
        (canvas, size) => paintAnnotation(canvas, size, _annotation()),
      );
      expect(_alphaAt(note, 50, 50), 0);
    });

    test('AnnotationPainter 会画草稿高亮与草稿手写', () async {
      final highlightDraft = await _paint(
        (canvas, size) => AnnotationPainter(
          annotations: const [],
          stroke: const [],
          draftStart: const Offset(10, 10),
          draftEnd: const Offset(60, 40),
          tool: AnnotationKind.highlight,
          color: '#fcd34d',
        ).paint(canvas, size),
      );
      expect(_alphaAt(highlightDraft, 30, 25), greaterThan(0));

      final inkDraft = await _paint(
        (canvas, size) => AnnotationPainter(
          annotations: const [],
          stroke: const [OffsetD(0.1, 0.5), OffsetD(0.9, 0.5)],
          draftStart: const Offset(10, 50),
          draftEnd: const Offset(90, 50),
          tool: AnnotationKind.ink,
          color: '#fcd34d',
        ).paint(canvas, size),
      );
      expect(_alphaAt(inkDraft, 50, 50), greaterThan(0));

      // 只有 1 个点的草稿不画线。
      final single = await _paint(
        (canvas, size) => AnnotationPainter(
          annotations: const [],
          stroke: const [OffsetD(0.5, 0.5)],
          draftStart: const Offset(50, 50),
          draftEnd: const Offset(50, 50),
          tool: AnnotationKind.ink,
          color: '#fcd34d',
        ).paint(canvas, size),
      );
      expect(_alphaAt(single, 50, 50), 0);
    });

    test('shouldRepaint 覆盖所有影响绘制的字段', () {
      final base = AnnotationPainter(
        annotations: const [],
        stroke: const [],
        draftStart: null,
        draftEnd: null,
        tool: AnnotationKind.ink,
        color: '#fcd34d',
      );
      expect(base.shouldRepaint(base), isFalse);

      AnnotationPainter variant({
        List<Annotation> annotations = const [],
        List<OffsetD> stroke = const [],
        Offset? draftStart,
        Offset? draftEnd,
        AnnotationKind tool = AnnotationKind.ink,
        String color = '#fcd34d',
      }) => AnnotationPainter(
        annotations: annotations,
        stroke: stroke,
        draftStart: draftStart,
        draftEnd: draftEnd,
        tool: tool,
        color: color,
      );

      expect(base.shouldRepaint(variant(annotations: [_annotation()])), isTrue);
      expect(
        base.shouldRepaint(variant(stroke: [const OffsetD(0.1, 0.1)])),
        isTrue,
      );
      expect(
        base.shouldRepaint(variant(draftStart: const Offset(1, 1))),
        isTrue,
      );
      expect(base.shouldRepaint(variant(draftEnd: const Offset(2, 2))), isTrue);
      expect(
        base.shouldRepaint(variant(tool: AnnotationKind.highlight)),
        isTrue,
      );
      expect(base.shouldRepaint(variant(color: '#60a5fa')), isTrue);
    });
  });
}
