import 'package:material_ui/material_ui.dart';

/// 应用自有的图标语言：24 格、1.8 描边、圆头圆角。
///
/// 母题是「纸页 + 续学路径」：书页带折角，路径带一个起点圆点和箭头。
/// 不再直接使用 Material 图标，避免一眼看上去像通用表情包。
enum JixuGlyph {
  brand,
  continuePath,
  book,
  pdf,
  image,
  audio,
  note,
  stickyNote,
  flag,
  folder,
  checklist,
  pen,
  highlighter,
  plus,
  calendar,
  trash,
  close,
  chevronRight,
  mic,
  undo,
  check,
  play,
  pause,
  back10,
  forward10,
  transcript,
  upload,
  editNote,
  touch,
  inbox,
  error,
  info,
  stack,
  brokenPage,
  bookmark,
  eraser,
  pageJump,
  saving,
}

class JixuIcon extends StatelessWidget {
  const JixuIcon(
    this.glyph, {
    super.key,
    this.size = 24,
    this.color,
    this.strokeWidth = 1.8,
    this.accent,
  });

  final JixuGlyph glyph;
  final double size;

  /// 不传时跟随 IconTheme，按钮禁用/选中态会自动变淡或换色。
  final Color? color;
  final double strokeWidth;
  final Color? accent;

  @override
  Widget build(BuildContext context) {
    final effective =
        color ??
        IconTheme.of(context).color ??
        Theme.of(context).colorScheme.onSurface;
    return SizedBox(
      width: size,
      height: size,
      child: CustomPaint(
        painter: _JixuGlyphPainter(
          glyph: glyph,
          color: effective,
          strokeWidth: strokeWidth,
          accent: accent,
        ),
      ),
    );
  }
}

class _JixuGlyphPainter extends CustomPainter {
  const _JixuGlyphPainter({
    required this.glyph,
    required this.color,
    required this.strokeWidth,
    this.accent,
  });

  final JixuGlyph glyph;
  final Color color;
  final double strokeWidth;
  final Color? accent;

  @override
  void paint(Canvas canvas, Size size) {
    final scale = size.shortestSide / 24.0;
    canvas.save();
    canvas.scale(scale);

    final s = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = strokeWidth
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round
      ..isAntiAlias = true;
    final thin = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = strokeWidth * 0.78
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round
      ..isAntiAlias = true;
    final f = Paint()
      ..color = color
      ..style = PaintingStyle.fill
      ..isAntiAlias = true;
    final a = Paint()
      ..color = accent ?? color
      ..style = PaintingStyle.fill
      ..isAntiAlias = true;

    switch (glyph) {
      case JixuGlyph.brand:
        canvas.drawPath(_page(const Offset(5.0, 3.0), 13.6, 17.6), s);
        canvas.drawPath(_fold(const Offset(5.0, 3.0), 13.6), thin);
        canvas.drawPath(
          Path()
            ..moveTo(9.8, 8.9)
            ..lineTo(16.0, 12.0)
            ..lineTo(9.8, 15.1)
            ..close(),
          f,
        );
        canvas.drawCircle(const Offset(7.0, 17.4), 1.2, a);
      case JixuGlyph.continuePath:
        canvas.drawPath(
          Path()
            ..moveTo(3.8, 18.2)
            ..cubicTo(7.8, 18.2, 8.0, 12.6, 11.8, 10.8)
            ..cubicTo(14.0, 9.8, 16.2, 9.8, 18.8, 9.8),
          s,
        );
        canvas.drawPath(
          Path()
            ..moveTo(15.4, 6.4)
            ..lineTo(18.8, 9.8)
            ..lineTo(15.4, 13.2),
          s,
        );
        canvas.drawCircle(const Offset(3.8, 18.2), 1.5, a);
      case JixuGlyph.book:
        canvas.drawPath(
          Path()
            ..moveTo(3.6, 6.6)
            ..cubicTo(6.4, 5.2, 9.2, 5.3, 11.6, 6.9)
            ..lineTo(11.6, 19.2)
            ..cubicTo(9.2, 17.6, 6.4, 17.5, 3.6, 18.9)
            ..close(),
          s,
        );
        canvas.drawPath(
          Path()
            ..moveTo(20.4, 6.6)
            ..cubicTo(17.6, 5.2, 14.8, 5.3, 12.4, 6.9)
            ..lineTo(12.4, 19.2)
            ..cubicTo(14.8, 17.6, 17.6, 17.5, 20.4, 18.9)
            ..close(),
          s,
        );
        canvas.drawLine(
          const Offset(12.0, 7.2),
          const Offset(12.0, 18.9),
          thin,
        );
      case JixuGlyph.pdf:
        canvas.drawPath(_page(const Offset(5.0, 3.0), 13.6, 17.6), s);
        canvas.drawPath(_fold(const Offset(5.0, 3.0), 13.6), thin);
        canvas.drawLine(
          const Offset(8.0, 11.4),
          const Offset(15.6, 11.4),
          thin,
        );
        canvas.drawLine(
          const Offset(8.0, 14.4),
          const Offset(15.6, 14.4),
          thin,
        );
        canvas.drawLine(
          const Offset(8.0, 17.4),
          const Offset(13.2, 17.4),
          thin,
        );
      case JixuGlyph.image:
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(3.8, 4.6, 16.4, 14.8),
            const Radius.circular(3),
          ),
          s,
        );
        canvas.drawCircle(const Offset(8.8, 9.4), 1.5, thin);
        canvas.drawPath(
          Path()
            ..moveTo(5.4, 17.4)
            ..lineTo(9.8, 11.8)
            ..lineTo(12.8, 15.0)
            ..lineTo(15.4, 12.0)
            ..lineTo(18.6, 16.0),
          s,
        );
      case JixuGlyph.audio:
        final bars = <(double, double)>[
          (4.6, 5.0),
          (8.15, 10.0),
          (11.7, 16.0),
          (15.25, 9.0),
          (18.8, 5.0),
        ];
        final paint = Paint()
          ..color = color
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2.0
          ..strokeCap = StrokeCap.round
          ..isAntiAlias = true;
        for (final bar in bars) {
          canvas.drawLine(
            Offset(bar.$1, 12 - bar.$2 / 2),
            Offset(bar.$1, 12 + bar.$2 / 2),
            paint,
          );
        }
      case JixuGlyph.note:
        canvas.drawPath(_page(const Offset(4.6, 3.6), 14.8, 16.8), s);
        canvas.drawPath(_fold(const Offset(4.6, 3.6), 14.8), thin);
        canvas.drawLine(const Offset(7.6, 9.6), const Offset(16.4, 9.6), thin);
        canvas.drawLine(
          const Offset(7.6, 12.8),
          const Offset(16.4, 12.8),
          thin,
        );
        canvas.drawLine(
          const Offset(7.6, 16.0),
          const Offset(13.4, 16.0),
          thin,
        );
      case JixuGlyph.stickyNote:
        const left = 4.2;
        const top = 4.2;
        const side = 15.6;
        const fold = 5.0;
        canvas.drawPath(
          Path()
            ..moveTo(left + 2.4, top)
            ..lineTo(left + side - fold, top)
            ..lineTo(left + side, top + fold)
            ..lineTo(left + side, top + side - 2.4)
            ..quadraticBezierTo(
              left + side,
              top + side,
              left + side - 2.4,
              top + side,
            )
            ..lineTo(left + 2.4, top + side)
            ..quadraticBezierTo(left, top + side, left, top + side - 2.4)
            ..lineTo(left, top + 2.4)
            ..quadraticBezierTo(left, top, left + 2.4, top)
            ..close(),
          s,
        );
        canvas.drawPath(
          Path()
            ..moveTo(left + side - fold, top)
            ..lineTo(left + side - fold, top + fold)
            ..lineTo(left + side, top + fold),
          thin,
        );
        canvas.drawLine(const Offset(7.2, 9.2), const Offset(15.0, 9.2), thin);
        canvas.drawLine(
          const Offset(7.2, 12.4),
          const Offset(13.0, 12.4),
          thin,
        );
      case JixuGlyph.flag:
        canvas.drawLine(const Offset(6.2, 3.6), const Offset(6.2, 20.6), s);
        canvas.drawPath(
          Path()
            ..moveTo(6.2, 4.8)
            ..cubicTo(9.6, 3.2, 12.2, 6.4, 17.8, 4.8)
            ..lineTo(17.8, 11.8)
            ..cubicTo(12.2, 13.4, 9.6, 10.2, 6.2, 11.8)
            ..close(),
          s,
        );
      case JixuGlyph.folder:
        canvas.drawPath(
          Path()
            ..moveTo(3.8, 8.4)
            ..quadraticBezierTo(3.8, 6.2, 6.0, 6.2)
            ..lineTo(9.8, 6.2)
            ..lineTo(12.0, 8.6)
            ..lineTo(18.0, 8.6)
            ..quadraticBezierTo(20.2, 8.6, 20.2, 10.8)
            ..lineTo(20.2, 18.0)
            ..quadraticBezierTo(20.2, 20.2, 18.0, 20.2)
            ..lineTo(6.0, 20.2)
            ..quadraticBezierTo(3.8, 20.2, 3.8, 18.0)
            ..close(),
          s,
        );
      case JixuGlyph.checklist:
        canvas.drawLine(const Offset(9.2, 7.6), const Offset(20.2, 7.6), thin);
        canvas.drawLine(
          const Offset(9.2, 16.4),
          const Offset(20.2, 16.4),
          thin,
        );
        canvas.drawCircle(const Offset(4.8, 7.6), 1.7, thin);
        canvas.drawPath(
          Path()
            ..moveTo(3.0, 16.4)
            ..lineTo(4.7, 18.0)
            ..lineTo(6.9, 14.4),
          s,
        );
      case JixuGlyph.pen:
        canvas.drawPath(
          Path()
            ..moveTo(4.8, 19.2)
            ..lineTo(6.4, 13.6)
            ..lineTo(14.8, 5.2)
            ..quadraticBezierTo(16.4, 3.6, 18.0, 5.2)
            ..quadraticBezierTo(19.6, 6.8, 18.0, 8.4)
            ..lineTo(9.8, 16.8)
            ..close(),
          s,
        );
        canvas.drawLine(const Offset(6.4, 13.6), const Offset(9.8, 16.8), thin);
        canvas.drawCircle(const Offset(4.8, 19.2), 1.2, a);
      case JixuGlyph.highlighter:
        canvas.drawLine(
          const Offset(6.6, 17.4),
          const Offset(15.8, 8.2),
          Paint()
            ..color = color
            ..strokeWidth = strokeWidth * 2.6
            ..strokeCap = StrokeCap.round
            ..isAntiAlias = true,
        );
        canvas.drawLine(const Offset(4.2, 19.8), const Offset(6.6, 17.4), s);
        canvas.drawLine(
          const Offset(4.2, 21.6),
          const Offset(13.6, 21.6),
          Paint()
            ..color = accent ?? color.withValues(alpha: 0.55)
            ..strokeWidth = strokeWidth * 0.9
            ..strokeCap = StrokeCap.round
            ..isAntiAlias = true,
        );
      case JixuGlyph.plus:
        canvas.drawLine(const Offset(12, 5), const Offset(12, 19), s);
        canvas.drawLine(const Offset(5, 12), const Offset(19, 12), s);
      case JixuGlyph.calendar:
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(4.2, 6.0, 15.6, 13.8),
            const Radius.circular(2.4),
          ),
          s,
        );
        canvas.drawLine(const Offset(8.2, 3.4), const Offset(8.2, 7.2), s);
        canvas.drawLine(const Offset(15.8, 3.4), const Offset(15.8, 7.2), s);
        canvas.drawLine(
          const Offset(4.2, 10.2),
          const Offset(19.8, 10.2),
          thin,
        );
        canvas.drawCircle(const Offset(12.0, 15.0), 1.4, a);
      case JixuGlyph.trash:
        canvas.drawLine(const Offset(4.6, 7.2), const Offset(19.4, 7.2), s);
        canvas.drawPath(
          Path()
            ..moveTo(9.2, 7.0)
            ..lineTo(9.2, 5.6)
            ..quadraticBezierTo(9.2, 3.8, 11.0, 3.8)
            ..lineTo(13.0, 3.8)
            ..quadraticBezierTo(14.8, 3.8, 14.8, 5.6)
            ..lineTo(14.8, 7.0),
          s,
        );
        canvas.drawPath(
          Path()
            ..moveTo(6.4, 7.2)
            ..lineTo(7.4, 19.4)
            ..quadraticBezierTo(7.6, 21.2, 9.4, 21.2)
            ..lineTo(14.6, 21.2)
            ..quadraticBezierTo(16.4, 21.2, 16.6, 19.4)
            ..lineTo(17.6, 7.2),
          s,
        );
        canvas.drawLine(
          const Offset(10.4, 10.8),
          const Offset(10.4, 17.4),
          thin,
        );
        canvas.drawLine(
          const Offset(13.6, 10.8),
          const Offset(13.6, 17.4),
          thin,
        );
      case JixuGlyph.close:
        canvas.drawLine(const Offset(6.4, 6.4), const Offset(17.6, 17.6), s);
        canvas.drawLine(const Offset(17.6, 6.4), const Offset(6.4, 17.6), s);
      case JixuGlyph.chevronRight:
        canvas.drawPath(
          Path()
            ..moveTo(9.4, 5.2)
            ..lineTo(16.2, 12.0)
            ..lineTo(9.4, 18.8),
          s,
        );
      case JixuGlyph.mic:
        canvas.drawPath(
          Path()
            ..moveTo(9.2, 12.0)
            ..lineTo(9.2, 7.0)
            ..arcToPoint(
              const Offset(14.8, 7.0),
              radius: const Radius.circular(2.8),
              clockwise: true,
            )
            ..lineTo(14.8, 12.0)
            ..arcToPoint(
              const Offset(9.2, 12.0),
              radius: const Radius.circular(2.8),
              clockwise: true,
            )
            ..close(),
          s,
        );
        canvas.drawArc(
          const Rect.fromLTWH(5.6, 5.6, 12.8, 12.8),
          0,
          3.14159,
          false,
          s,
        );
        canvas.drawLine(const Offset(12.0, 18.2), const Offset(12.0, 21.0), s);
        canvas.drawLine(const Offset(8.6, 21.0), const Offset(15.4, 21.0), s);
      case JixuGlyph.undo:
        canvas.drawPath(
          Path()
            ..moveTo(19.0, 15.0)
            ..cubicTo(18.0, 9.0, 13.0, 6.0, 8.0, 8.0),
          s,
        );
        canvas.drawPath(
          Path()
            ..moveTo(11.4, 4.6)
            ..lineTo(7.6, 8.2)
            ..lineTo(11.6, 11.0),
          s,
        );
      case JixuGlyph.check:
        canvas.drawPath(
          Path()
            ..moveTo(5.2, 12.4)
            ..lineTo(10.2, 17.4)
            ..lineTo(18.8, 7.2),
          s,
        );
      case JixuGlyph.play:
        canvas.drawPath(
          Path()
            ..moveTo(8.2, 5.2)
            ..lineTo(19.0, 12.0)
            ..lineTo(8.2, 18.8)
            ..close(),
          f,
        );
      case JixuGlyph.pause:
        final paint = Paint()
          ..color = color
          ..strokeWidth = 3.0
          ..strokeCap = StrokeCap.round
          ..isAntiAlias = true;
        canvas.drawLine(const Offset(8.8, 5.2), const Offset(8.8, 18.8), paint);
        canvas.drawLine(
          const Offset(15.2, 5.2),
          const Offset(15.2, 18.8),
          paint,
        );
      case JixuGlyph.back10:
        canvas.drawPath(
          Path()
            ..moveTo(6.2, 6.8)
            ..lineTo(3.4, 12.0)
            ..lineTo(6.2, 17.2),
          s,
        );
        canvas.drawPath(
          Path()
            ..moveTo(10.2, 6.8)
            ..lineTo(7.4, 12.0)
            ..lineTo(10.2, 17.2),
          s,
        );
        _label10(canvas, const Offset(11.9, 12.0));
      case JixuGlyph.forward10:
        canvas.drawPath(
          Path()
            ..moveTo(17.8, 6.8)
            ..lineTo(20.6, 12.0)
            ..lineTo(17.8, 17.2),
          s,
        );
        canvas.drawPath(
          Path()
            ..moveTo(13.8, 6.8)
            ..lineTo(16.6, 12.0)
            ..lineTo(13.8, 17.2),
          s,
        );
        _label10(canvas, const Offset(3.0, 12.0));
      case JixuGlyph.transcript:
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(4.0, 5.4, 16.0, 13.2),
            const Radius.circular(2.6),
          ),
          s,
        );
        canvas.drawLine(
          const Offset(7.4, 10.0),
          const Offset(16.6, 10.0),
          thin,
        );
        canvas.drawLine(
          const Offset(7.4, 14.0),
          const Offset(13.6, 14.0),
          thin,
        );
      case JixuGlyph.upload:
        canvas.drawPath(
          Path()
            ..moveTo(4.2, 14.6)
            ..lineTo(4.2, 18.0)
            ..quadraticBezierTo(4.2, 20.2, 6.4, 20.2)
            ..lineTo(17.6, 20.2)
            ..quadraticBezierTo(19.8, 20.2, 19.8, 18.0)
            ..lineTo(19.8, 14.6),
          s,
        );
        canvas.drawLine(const Offset(12.0, 4.2), const Offset(12.0, 14.2), s);
        canvas.drawPath(
          Path()
            ..moveTo(8.6, 7.8)
            ..lineTo(12.0, 4.2)
            ..lineTo(15.4, 7.8),
          s,
        );
      case JixuGlyph.editNote:
        canvas.drawPath(_page(const Offset(3.8, 3.8), 12.8, 16.4), s);
        canvas.drawPath(_fold(const Offset(3.8, 3.8), 12.8), thin);
        canvas.drawLine(const Offset(6.6, 9.6), const Offset(13.8, 9.6), thin);
        canvas.drawLine(
          const Offset(6.6, 12.8),
          const Offset(11.8, 12.8),
          thin,
        );
        canvas.drawLine(const Offset(18.6, 15.4), const Offset(18.6, 20.6), s);
        canvas.drawLine(const Offset(16.0, 18.0), const Offset(21.2, 18.0), s);
      case JixuGlyph.touch:
        canvas.drawCircle(
          const Offset(12.0, 12.0),
          7.6,
          Paint()
            ..color = color.withValues(alpha: 0.35)
            ..style = PaintingStyle.stroke
            ..strokeWidth = strokeWidth
            ..isAntiAlias = true,
        );
        canvas.drawCircle(const Offset(12.0, 12.0), 2.4, a);
      case JixuGlyph.inbox:
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(4.0, 5.0, 16.0, 14.4),
            const Radius.circular(2.6),
          ),
          s,
        );
        canvas.drawPath(
          Path()
            ..moveTo(4.2, 13.2)
            ..lineTo(8.4, 13.2)
            ..lineTo(10.0, 16.0)
            ..lineTo(14.0, 16.0)
            ..lineTo(15.6, 13.2)
            ..lineTo(19.8, 13.2),
          s,
        );
      case JixuGlyph.error:
        canvas.drawCircle(const Offset(12.0, 12.0), 8.4, s);
        canvas.drawLine(const Offset(12.0, 7.2), const Offset(12.0, 13.6), s);
        canvas.drawCircle(const Offset(12.0, 17.0), 1.5, a);
      case JixuGlyph.info:
        canvas.drawCircle(const Offset(12.0, 12.0), 8.4, s);
        canvas.drawCircle(const Offset(12.0, 8.2), 1.2, a);
        canvas.drawLine(const Offset(12.0, 11.0), const Offset(12.0, 16.2), s);
      case JixuGlyph.stack:
        canvas.drawPath(
          _page(const Offset(0.6, 3.4), 14.0, 16.4),
          Paint()
            ..color = color.withValues(alpha: 0.22)
            ..style = PaintingStyle.stroke
            ..strokeWidth = strokeWidth
            ..strokeCap = StrokeCap.round
            ..strokeJoin = StrokeJoin.round
            ..isAntiAlias = true,
        );
        canvas.drawPath(
          _page(const Offset(2.2, 2.4), 14.0, 16.4),
          Paint()
            ..color = color.withValues(alpha: 0.4)
            ..style = PaintingStyle.stroke
            ..strokeWidth = strokeWidth
            ..strokeCap = StrokeCap.round
            ..strokeJoin = StrokeJoin.round
            ..isAntiAlias = true,
        );
        canvas.drawPath(_page(const Offset(4.0, 1.6), 14.4, 16.8), s);
        canvas.drawPath(_fold(const Offset(4.0, 1.6), 14.4), thin);
        canvas.drawPath(
          Path()
            ..moveTo(7.0, 14.2)
            ..cubicTo(9.8, 14.2, 10.4, 10.4, 13.0, 9.4)
            ..cubicTo(14.6, 8.8, 16.0, 8.9, 17.2, 8.9),
          s,
        );
        canvas.drawPath(
          Path()
            ..moveTo(14.6, 6.2)
            ..lineTo(17.4, 8.9)
            ..lineTo(14.6, 11.6),
          s,
        );
        canvas.drawCircle(const Offset(7.0, 14.2), 1.5, a);
      case JixuGlyph.brokenPage:
        canvas.drawPath(_page(const Offset(4.6, 3.0), 14.8, 17.6), s);
        canvas.drawPath(_fold(const Offset(4.6, 3.0), 14.8), thin);
        canvas.drawPath(
          Path()
            ..moveTo(11.8, 7.2)
            ..lineTo(9.8, 11.2)
            ..lineTo(13.4, 13.2)
            ..lineTo(11.4, 17.6),
          s,
        );
      case JixuGlyph.bookmark:
        canvas.drawPath(
          Path()
            ..moveTo(6.8, 4.4)
            ..lineTo(17.2, 4.4)
            ..quadraticBezierTo(18.6, 4.4, 18.6, 5.8)
            ..lineTo(18.6, 20.4)
            ..lineTo(12.0, 16.2)
            ..lineTo(5.4, 20.4)
            ..lineTo(5.4, 5.8)
            ..quadraticBezierTo(5.4, 4.4, 6.8, 4.4)
            ..close(),
          s,
        );
      case JixuGlyph.eraser:
        // 斜置的橡皮块 + 底部擦痕。
        canvas.drawPath(
          Path()
            ..moveTo(9.0, 4.8)
            ..lineTo(19.2, 15.0)
            ..lineTo(15.2, 19.0)
            ..lineTo(5.0, 8.8)
            ..close(),
          s,
        );
        canvas.drawLine(
          const Offset(4.2, 21.6),
          const Offset(13.4, 21.6),
          Paint()
            ..color = accent ?? color.withValues(alpha: 0.55)
            ..strokeWidth = strokeWidth * 0.9
            ..strokeCap = StrokeCap.round
            ..isAntiAlias = true,
        );
      case JixuGlyph.pageJump:
        // 页面 + 指向页内的箭头。
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(4.4, 4.0, 15.2, 16.0),
            const Radius.circular(2.4),
          ),
          s,
        );
        canvas.drawLine(const Offset(8.0, 12.0), const Offset(14.6, 12.0), s);
        canvas.drawPath(
          Path()
            ..moveTo(11.8, 9.2)
            ..lineTo(14.6, 12.0)
            ..lineTo(11.8, 14.8),
          s,
        );
      case JixuGlyph.saving:
        canvas.drawCircle(const Offset(6.4, 12.0), 1.25, a);
        canvas.drawCircle(
          const Offset(12.0, 10.4),
          1.25,
          Paint()..color = color.withValues(alpha: 0.55),
        );
        canvas.drawCircle(
          const Offset(17.6, 12.0),
          1.25,
          Paint()..color = color.withValues(alpha: 0.3),
        );
    }

    canvas.restore();
  }

  /// 一页纸：右上角切角，左下和右下圆角。
  Path _page(Offset o, double w, double h) {
    const cut = 3.6;
    const r = 2.4;
    return Path()
      ..moveTo(o.dx + r, o.dy)
      ..lineTo(o.dx + w - cut, o.dy)
      ..lineTo(o.dx + w, o.dy + cut)
      ..lineTo(o.dx + w, o.dy + h - r)
      ..quadraticBezierTo(o.dx + w, o.dy + h, o.dx + w - r, o.dy + h)
      ..lineTo(o.dx + r, o.dy + h)
      ..quadraticBezierTo(o.dx, o.dy + h, o.dx, o.dy + h - r)
      ..lineTo(o.dx, o.dy + r)
      ..quadraticBezierTo(o.dx, o.dy, o.dx + r, o.dy)
      ..close();
  }

  /// 折角的两条短线。
  Path _fold(Offset o, double w) {
    const cut = 3.6;
    return Path()
      ..moveTo(o.dx + w - cut, o.dy + 0.15)
      ..lineTo(o.dx + w - cut, o.dy + cut)
      ..lineTo(o.dx + w - 0.15, o.dy + cut);
  }

  /// 「10 秒」里的数字；在 24 格坐标里用 7.2 号字。
  void _label10(Canvas canvas, Offset leftCenter) {
    final painter = TextPainter(
      text: TextSpan(
        text: '10',
        style: TextStyle(
          color: color,
          fontSize: 7.2,
          fontWeight: FontWeight.w700,
          height: 1,
          letterSpacing: -0.2,
        ),
      ),
      textDirection: TextDirection.ltr,
    )..layout();
    painter.paint(
      canvas,
      Offset(leftCenter.dx, leftCenter.dy - painter.height / 2),
    );
  }

  @override
  bool shouldRepaint(_JixuGlyphPainter old) =>
      old.glyph != glyph ||
      old.color != color ||
      old.strokeWidth != strokeWidth ||
      old.accent != accent;
}
