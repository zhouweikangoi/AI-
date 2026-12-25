import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:material_ui/material_ui.dart';

import '../domain/task.dart';
import 'format.dart';

/// 标注可用的颜色；第一项是默认的琥珀色。
const annotationColors = <String>['#fcd34d', '#f87171', '#60a5fa', '#34d399'];

/// 标注模式的当前状态。
///
/// 用 ValueListenable 传进页面覆盖层，是因为 PdfViewer 不会因为回调变了
/// 重建页面覆盖层；只有这个对象变了，覆盖层才会自己刷新。
class AnnotationSettings {
  const AnnotationSettings({
    this.editing = false,
    this.tool = AnnotationKind.ink,
    this.color = '#fcd34d',
    this.stylusOnly = false,
  });

  final bool editing;
  final AnnotationKind tool;
  final String color;
  final bool stylusOnly;

  AnnotationSettings copyWith({
    bool? editing,
    AnnotationKind? tool,
    String? color,
    bool? stylusOnly,
  }) => AnnotationSettings(
    editing: editing ?? this.editing,
    tool: tool ?? this.tool,
    color: color ?? this.color,
    stylusOnly: stylusOnly ?? this.stylusOnly,
  );
}

/// 新画好的一笔：坐标已经归一化到这一页（0..1）。
typedef AnnotationCommit = void Function(
  int page,
  AnnotationKind kind,
  String color,
  List<RectD> rects,
  List<OffsetD> points,
);

/// 叠在 PDF 页面或图片上的一层：显示已有标注，标注模式下直接在上面写。
///
/// 平板默认只认手写笔，手指留给翻页和缩放；笔的指针会立刻在手势竞技场里
/// 取胜，所以写字时页面不会被滚动手势带走。
class AnnotationSurface extends StatefulWidget {
  const AnnotationSurface({
    super.key,
    required this.annotations,
    required this.page,
    required this.settings,
    required this.onCommit,
  });

  /// 整份材料的标注（含各页），内部只看 [page] 这一页。
  final ValueListenable<List<Annotation>> annotations;

  final int page;
  final ValueListenable<AnnotationSettings> settings;
  final AnnotationCommit onCommit;

  @override
  State<AnnotationSurface> createState() => _AnnotationSurfaceState();
}

class _AnnotationSurfaceState extends State<AnnotationSurface> {
  /// 画笔移动时只让这一层重绘，不重建页面。
  final _repaint = ValueNotifier<int>(0);

  Offset? _start;
  Offset? _cursor;
  final List<OffsetD> _stroke = [];
  Size _size = Size.zero;

  @override
  void initState() {
    super.initState();
    widget.settings.addListener(_onSettingsChanged);
  }

  @override
  void didUpdateWidget(covariant AnnotationSurface oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.settings != widget.settings) {
      oldWidget.settings.removeListener(_onSettingsChanged);
      widget.settings.addListener(_onSettingsChanged);
    }
  }

  @override
  void dispose() {
    widget.settings.removeListener(_onSettingsChanged);
    _repaint.dispose();
    super.dispose();
  }

  /// 退出标注模式时把没画完的一笔丢掉，别留在页面上。
  void _onSettingsChanged() {
    if (widget.settings.value.editing) return;
    if (_start == null && _stroke.isEmpty) return;
    setState(_clearDraft);
  }

  void _clearDraft() {
    _start = null;
    _cursor = null;
    _stroke.clear();
  }

  void _onDown(Offset local, Size size) {
    setState(() {
      _start = local;
      _cursor = local;
      _stroke
        ..clear()
        ..add(_normalize(local, size));
    });
  }

  void _onMove(Offset local, Size size) {
    if (_start == null) return;
    _cursor = local;
    if (widget.settings.value.tool == AnnotationKind.ink) {
      final point = _normalize(local, size);
      // 相邻两点太近就不记，省得线条里塞满重复点。
      final last = _stroke.isEmpty ? null : _stroke.last;
      if (last != null &&
          (last.x - point.x).abs() < 0.002 &&
          (last.y - point.y).abs() < 0.002) {
        return;
      }
      _stroke.add(point);
    }
    _repaint.value++;
  }

  void _onUp(Size size) {
    final start = _start;
    final end = _cursor;
    // 先留一份点，再清草稿，否则这一笔会被自己清空。
    final points = List<OffsetD>.from(_stroke);
    _clearDraft();
    if (start == null || end == null) return;

    final settings = widget.settings.value;
    if (settings.tool == AnnotationKind.highlight) {
      final rect = Rect.fromPoints(start, end);
      if (rect.width >= 6 && rect.height >= 6) {
        widget.onCommit(widget.page, AnnotationKind.highlight, settings.color, [
          _normalizeRect(rect, size),
        ], const []);
      }
      return;
    }

    if (points.isEmpty) return;
    widget.onCommit(
      widget.page,
      AnnotationKind.ink,
      settings.color,
      const [],
      points,
    );
    _repaint.value++;
  }

  static OffsetD _normalize(Offset point, Size size) => OffsetD(
    (point.dx / size.width).clamp(0.0, 1.0),
    (point.dy / size.height).clamp(0.0, 1.0),
  );

  static RectD _normalizeRect(Rect rect, Size size) {
    final left = (rect.left / size.width).clamp(0.0, 1.0);
    final top = (rect.top / size.height).clamp(0.0, 1.0);
    final right = (rect.right / size.width).clamp(0.0, 1.0);
    final bottom = (rect.bottom / size.height).clamp(0.0, 1.0);
    return RectD(left, top, right - left, bottom - top);
  }

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<AnnotationSettings>(
      valueListenable: widget.settings,
      builder: (context, settings, _) {
        return ValueListenableBuilder<List<Annotation>>(
          valueListenable: widget.annotations,
          builder: (context, all, _) {
            final onPage = all
                .where(
                  (annotation) =>
                      !annotation.deleted && annotation.page == widget.page,
                )
                .toList(growable: false);
            if (!settings.editing && onPage.isEmpty) {
              return const SizedBox.shrink();
            }

            final content = LayoutBuilder(
              builder: (context, constraints) {
                _size = constraints.biggest;
                return RepaintBoundary(
                  child: CustomPaint(
                    size: Size.infinite,
                    painter: AnnotationPainter(
                      annotations: onPage,
                      stroke: _stroke,
                      draftStart: _start,
                      draftEnd: _cursor,
                      tool: settings.tool,
                      color: settings.color,
                      repaint: _repaint,
                    ),
                  ),
                );
              },
            );
            if (!settings.editing) return IgnorePointer(child: content);

            return RawGestureDetector(
              key: const Key('annotation-surface'),
              behavior: HitTestBehavior.opaque,
              gestures: _gestures(),
              child: content,
            );
          },
        );
      },
    );
  }

  Map<Type, GestureRecognizerFactory> _gestures() => {
    _StrokeGestureRecognizer:
        GestureRecognizerFactoryWithHandlers<_StrokeGestureRecognizer>(
          _StrokeGestureRecognizer.new,
          (recognizer) {
            recognizer
              ..accepts = (kind) {
                if (widget.settings.value.stylusOnly) {
                  return kind == PointerDeviceKind.stylus ||
                      kind == PointerDeviceKind.invertedStylus;
                }
                return true;
              }
              ..onStart = (point) {
                if (_size.isEmpty) return;
                _onDown(point, _size);
              }
              ..onMove = (point) {
                if (_size.isEmpty) return;
                _onMove(point, _size);
              }
              ..onEnd = () {
                if (_size.isEmpty) return;
                _onUp(_size);
              }
              ..onCancel = () {
                if (!mounted) return;
                setState(_clearDraft);
              };
          },
        ),
  };
}

/// 按指针类型决定要不要画：平板模式只认手写笔，手指留给翻页和缩放。
///
/// 认下来的指针会立刻在竞技场里取胜，阅读器的滚动/缩放手势就抢不走它。
class _StrokeGestureRecognizer extends OneSequenceGestureRecognizer {
  bool Function(PointerDeviceKind kind)? accepts;
  ValueChanged<Offset>? onStart;
  ValueChanged<Offset>? onMove;
  VoidCallback? onEnd;
  VoidCallback? onCancel;

  int? _pointer;

  @override
  void addAllowedPointer(PointerDownEvent event) {
    final accept = accepts;
    if (_pointer != null || accept == null || !accept(event.kind)) return;
    _pointer = event.pointer;
    startTrackingPointer(event.pointer, event.transform);
    resolve(GestureDisposition.accepted);
    onStart?.call(event.localPosition);
  }

  @override
  void handleEvent(PointerEvent event) {
    if (event.pointer != _pointer) return;
    if (event is PointerMoveEvent) {
      onMove?.call(event.localPosition);
      return;
    }
    if (event is PointerUpEvent) {
      stopTrackingPointer(event.pointer);
      _pointer = null;
      onEnd?.call();
      return;
    }
    if (event is PointerCancelEvent) {
      stopTrackingPointer(event.pointer);
      _pointer = null;
      onCancel?.call();
    }
  }

  @override
  void rejectGesture(int pointer) {
    if (pointer != _pointer) return;
    _pointer = null;
    onCancel?.call();
  }

  @override
  void didStopTrackingLastPointer(int pointer) {}

  @override
  String get debugDescription => 'annotation stroke';
}

/// 画标注：只读时画已有内容，标注时多画正在写的一笔。
class AnnotationPainter extends CustomPainter {
  AnnotationPainter({
    required this.annotations,
    required this.stroke,
    required this.draftStart,
    required this.draftEnd,
    required this.tool,
    required this.color,
    super.repaint,
  });

  final List<Annotation> annotations;
  final List<OffsetD> stroke;
  final Offset? draftStart;
  final Offset? draftEnd;
  final AnnotationKind tool;
  final String color;

  @override
  void paint(Canvas canvas, Size size) {
    for (final annotation in annotations) {
      paintAnnotation(canvas, size, annotation);
    }

    final start = draftStart;
    final end = draftEnd;
    if (tool == AnnotationKind.highlight && start != null && end != null) {
      final rect = Rect.fromPoints(start, end);
      canvas.drawRRect(
        RRect.fromRectAndRadius(rect, const Radius.circular(3)),
        Paint()..color = annotationColor(color).withValues(alpha: 0.35),
      );
    }
    if (tool == AnnotationKind.ink && stroke.length >= 2) {
      paintStroke(canvas, size, stroke, color);
    }
  }

  @override
  bool shouldRepaint(AnnotationPainter old) =>
      old.annotations != annotations ||
      old.stroke != stroke ||
      old.color != color ||
      old.tool != tool ||
      old.draftStart != draftStart ||
      old.draftEnd != draftEnd;
}

/// 把一条标注画到 [size] 大小的页面上。
void paintAnnotation(Canvas canvas, Size size, Annotation annotation) {
  final color = annotationColor(annotation.color);
  switch (annotation.kind) {
    case AnnotationKind.highlight:
      final paint = Paint()..color = color.withValues(alpha: 0.35);
      for (final rect in annotation.rects) {
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            Rect.fromLTWH(
              rect.x * size.width,
              rect.y * size.height,
              rect.w * size.width,
              rect.h * size.height,
            ),
            const Radius.circular(3),
          ),
          paint,
        );
      }
    case AnnotationKind.ink:
      paintStroke(canvas, size, annotation.points, annotation.color);
    case AnnotationKind.note:
      break;
  }
}

void paintStroke(Canvas canvas, Size size, List<OffsetD> points, String color) {
  if (points.isEmpty) return;
  final paint = Paint()
    ..color = annotationColor(color)
    ..style = PaintingStyle.stroke
    ..strokeWidth = 2.4
    ..strokeCap = StrokeCap.round
    ..strokeJoin = StrokeJoin.round;
  if (points.length == 1) {
    canvas.drawCircle(
      Offset(points.first.x * size.width, points.first.y * size.height),
      1.6,
      paint..style = PaintingStyle.fill,
    );
    return;
  }
  final path = Path()
    ..moveTo(points.first.x * size.width, points.first.y * size.height);
  for (final point in points.skip(1)) {
    path.lineTo(point.x * size.width, point.y * size.height);
  }
  canvas.drawPath(path, paint);
}
