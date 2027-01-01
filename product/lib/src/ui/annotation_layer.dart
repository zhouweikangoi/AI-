import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:material_ui/material_ui.dart';

import '../domain/task.dart';
import 'format.dart';

/// 标注可用的颜色；第一项是默认的琥珀色。
const annotationColors = <String>['#fcd34d', '#f87171', '#60a5fa', '#34d399'];

/// 标注模式的工具：手写笔、荧光笔、橡皮擦。
enum AnnotationTool { pen, highlighter, eraser }

/// 标注模式的当前状态。
///
/// 用 ValueListenable 传进页面覆盖层，是因为 PdfViewer 不会因为回调变了
/// 重建页面覆盖层；只有这个对象变了，覆盖层才会自己刷新。
class AnnotationSettings {
  const AnnotationSettings({
    this.editing = false,
    this.tool = AnnotationTool.pen,
    this.color = '#fcd34d',
    this.stylusOnly = false,
  });

  final bool editing;
  final AnnotationTool tool;
  final String color;
  final bool stylusOnly;

  AnnotationSettings copyWith({
    bool? editing,
    AnnotationTool? tool,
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

/// 橡皮擦扫过一批标注后上报：按标注 id 整条删除（笔画 / 高亮都适用）。
typedef AnnotationErase = void Function(int page, List<String> annotationIds);

/// 橡皮擦的命中半径（逻辑像素）：光标扫过这个范围就算擦到。
const eraserHitRadius = 12.0;

/// 判断一条标注是否被橡皮擦路径擦到。
///
/// ink 看笔画点是否落在橡皮半径内；highlight 看橡皮中心是否落在矩形（外扩
/// 半径的一半）里。坐标先乘回页面尺寸再按像素距离算，横竖页都准确。
bool annotationHitByEraser(
  Annotation annotation,
  Offset eraserPoint,
  Size size,
  double radius,
) {
  bool near(OffsetD point) {
    final dx = point.x * size.width - eraserPoint.dx;
    final dy = point.y * size.height - eraserPoint.dy;
    return dx * dx + dy * dy <= radius * radius;
  }

  switch (annotation.kind) {
    case AnnotationKind.ink:
      return annotation.points.any(near);
    case AnnotationKind.highlight:
      for (final rect in annotation.rects) {
        final hit = Rect.fromLTWH(
          rect.x * size.width - radius / 2,
          rect.y * size.height - radius / 2,
          rect.w * size.width + radius,
          rect.h * size.height + radius,
        );
        if (hit.contains(eraserPoint)) return true;
      }
      return false;
    case AnnotationKind.note:
      return false;
  }
}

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
    this.onErase,
  });

  /// 整份材料的标注（含各页），内部只看 [page] 这一页。
  final ValueListenable<List<Annotation>> annotations;

  final int page;
  final ValueListenable<AnnotationSettings> settings;
  final AnnotationCommit onCommit;
  final AnnotationErase? onErase;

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

  /// 橡皮擦扫到、还没松手的标注 id；画出来变淡，松手才真正提交删除。
  final Set<String> _erasingIds = <String>{};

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
    _erasingIds.clear();
  }

  void _onDown(Offset local, Size size) {
    setState(() {
      _start = local;
      _cursor = local;
      if (widget.settings.value.tool == AnnotationTool.pen) {
        _stroke
          ..clear()
          ..add(_normalize(local, size));
      }
    });
  }

  void _onMove(Offset local, Size size) {
    if (_start == null) return;
    _cursor = local;
    final tool = widget.settings.value.tool;
    if (tool == AnnotationTool.pen) {
      final point = _normalize(local, size);
      // 相邻两点太近就不记，省得线条里塞满重复点。
      final last = _stroke.isEmpty ? null : _stroke.last;
      if (last != null &&
          (last.x - point.x).abs() < 0.002 &&
          (last.y - point.y).abs() < 0.002) {
        return;
      }
      _stroke.add(point);
    } else if (tool == AnnotationTool.eraser) {
      _collectErased(local, size);
    }
    _repaint.value++;
  }

  /// 橡皮扫过的位置落在哪条标注上就先标记哪条；松手才统一提交。
  void _collectErased(Offset local, Size size) {
    final onPage = widget.annotations.value
        .where(
          (annotation) =>
              !annotation.deleted && annotation.page == widget.page,
        )
        .toList(growable: false);
    for (final annotation in onPage) {
      if (_erasingIds.contains(annotation.id)) continue;
      if (annotationHitByEraser(annotation, local, size, eraserHitRadius)) {
        _erasingIds.add(annotation.id);
      }
    }
  }

  void _onUp(Size size) {
    final start = _start;
    final end = _cursor;
    final tool = widget.settings.value.tool;
    if (tool == AnnotationTool.eraser) {
      final ids = _erasingIds.toList(growable: false);
      _clearDraft();
      if (ids.isNotEmpty) widget.onErase?.call(widget.page, ids);
      return;
    }

    // 先留一份点，再清草稿，否则这一笔会被自己清空。
    final points = List<OffsetD>.from(_stroke);
    _clearDraft();
    if (start == null || end == null) return;

    final settings = widget.settings.value;
    if (settings.tool == AnnotationTool.highlighter) {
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
                      erasingIds: _erasingIds,
                      eraserPos: settings.tool == AnnotationTool.eraser
                          ? _cursor
                          : null,
                      repaint: _repaint,
                    ),
                  ),
                );
              },
            );
            if (!settings.editing) return IgnorePointer(child: content);

            return RawGestureDetector(
              key: const Key('annotation-surface'),
              // translucent + painter.hitTest=false 的组合是关键：覆盖层不
              // 「认领」命中，同一个 Stack 里下面的翻页/缩放 InteractiveViewer
              // 就能同时收到指针；两边的手势识别器进同一个竞技场，落笔时
              // 我们立刻认下赢过滚动，不落笔时让给阅读器翻页缩放。
              behavior: HitTestBehavior.translucent,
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

/// 按指针类型决定要不要画：手写笔随时落笔，手指是否画画看「仅手写笔」开关。
///
/// 认下来的指针会立刻在竞技场里取胜，阅读器的滚动/缩放手势就抢不走它；
/// 不认的指针（比如仅手写笔模式下的手指）放行给阅读器翻页缩放。
class _StrokeGestureRecognizer extends OneSequenceGestureRecognizer {
  bool Function(PointerDeviceKind kind)? accepts;
  ValueChanged<Offset>? onStart;
  ValueChanged<Offset>? onMove;
  VoidCallback? onEnd;
  VoidCallback? onCancel;

  /// 已认下、正在画的一笔。手写笔立即认下；手指要等第一下移动再认，
  /// 给双指捏合/翻页留出机会。
  int? _pointer;

  /// 还没认下的手指指针。
  int? _pending;

  /// 待定手指的落点：认下时用它当笔画起点，比第一帧移动位置更准。
  Offset? _pendingStart;

  bool _isStylus(PointerDeviceKind kind) =>
      kind == PointerDeviceKind.stylus || kind == PointerDeviceKind.invertedStylus;

  @override
  void addAllowedPointer(PointerDownEvent event) {
    final accept = accepts;
    if (accept == null || !accept(event.kind)) return;
    if (_isStylus(event.kind)) {
      _dropPending();
      if (_pointer != null) {
        // 手指正画着、手写笔落下：把手指那笔当误触取消，改用笔。
        stopTrackingPointer(_pointer!);
        _pointer = null;
        onCancel?.call();
      }
      _pointer = event.pointer;
      startTrackingPointer(event.pointer, event.transform);
      resolve(GestureDisposition.accepted);
      onStart?.call(event.localPosition);
      return;
    }
    if (_pointer != null) {
      // 已经在用手指画，第二个触点多半是手掌：取消草稿，防留下一道歪线。
      stopTrackingPointer(_pointer!);
      _pointer = null;
      onCancel?.call();
      return;
    }
    if (_pending != null) {
      // 第二根手指落下：双指缩放/翻页，放弃绘画，两个触点都让给阅读器。
      _dropPending();
      return;
    }
    _pending = event.pointer;
    _pendingStart = event.localPosition;
    startTrackingPointer(event.pointer, event.transform);
  }

  void _dropPending() {
    final pending = _pending;
    if (pending == null) return;
    stopTrackingPointer(pending);
    _pending = null;
    _pendingStart = null;
  }

  @override
  void handleEvent(PointerEvent event) {
    if (event.pointer == _pending) {
      if (event is PointerMoveEvent) {
        // 手指真的在写：认下这支笔，阅读器的平移手势抢不过我们。
        _pointer = _pending;
        _pending = null;
        resolve(GestureDisposition.accepted);
        onStart?.call(_pendingStart ?? event.localPosition);
        _pendingStart = null;
        onMove?.call(event.localPosition);
        return;
      }
      if (event is PointerUpEvent || event is PointerCancelEvent) {
        // 点一下就抬手：交给阅读器处理（翻页区的点击），不留下墨点。
        _dropPending();
      }
      return;
    }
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
    if (pointer == _pending) {
      _pending = null;
      _pendingStart = null;
      return;
    }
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
    this.erasingIds = const {},
    this.eraserPos,
    super.repaint,
  });

  final List<Annotation> annotations;
  final List<OffsetD> stroke;
  final Offset? draftStart;
  final Offset? draftEnd;
  final AnnotationTool tool;
  final String color;

  /// 被橡皮扫到、还没松手的标注：先变淡提示，松手才真的消失。
  final Set<String> erasingIds;
  final Offset? eraserPos;

  @override
  void paint(Canvas canvas, Size size) {
    for (final annotation in annotations) {
      // 正在擦的先画淡一档，让“会删掉哪些”一目了然。
      paintAnnotation(
        canvas,
        size,
        annotation,
        alpha: erasingIds.contains(annotation.id) ? 0.25 : 1.0,
      );
    }

    final start = draftStart;
    final end = draftEnd;
    if (tool == AnnotationTool.highlighter && start != null && end != null) {
      final rect = Rect.fromPoints(start, end);
      canvas.drawRRect(
        RRect.fromRectAndRadius(rect, const Radius.circular(3)),
        Paint()..color = annotationColor(color).withValues(alpha: 0.35),
      );
    }
    if (tool == AnnotationTool.pen && stroke.length >= 2) {
      paintStroke(canvas, size, stroke, color);
    }
    final cursor = eraserPos;
    if (tool == AnnotationTool.eraser && cursor != null) {
      canvas.drawCircle(
        cursor,
        eraserHitRadius,
        Paint()
          ..color = annotationColor(color).withValues(alpha: 0.18)
          ..style = PaintingStyle.fill,
      );
      canvas.drawCircle(
        cursor,
        eraserHitRadius,
        Paint()
          ..color = annotationColor(color)
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1.4,
      );
    }
  }

  @override
  bool shouldRepaint(AnnotationPainter old) =>
      old.annotations != annotations ||
      old.stroke != stroke ||
      old.color != color ||
      old.tool != tool ||
      old.draftStart != draftStart ||
      old.draftEnd != draftEnd ||
      old.eraserPos != eraserPos ||
      !setEquals(old.erasingIds, erasingIds);

  /// 页面本身不是可点内容：命中测试返回 false，让点击/手势穿透到下面的
  /// 阅读器（翻页、缩放、选中文本都照常）；标注层的识别器靠 translucent
  /// 仍然进入手势竞技场，落笔时再赢过滚动缩放。
  @override
  bool hitTest(Offset position) => false;
}

/// 把一条标注画到 [size] 大小的页面上；[alpha] 用于橡皮擦的“将要删除”预览。
void paintAnnotation(
  Canvas canvas,
  Size size,
  Annotation annotation, {
  double alpha = 1.0,
}) {
  final base = annotationColor(annotation.color);
  final color =
      alpha >= 1 ? base : Color.lerp(base, Colors.transparent, 1 - alpha)!;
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
