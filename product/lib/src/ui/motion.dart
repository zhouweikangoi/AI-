import 'package:material_ui/material_ui.dart';

/// 全应用共用的动效预算：短、可中断、只解释状态变化。
///
/// 所有时长都从这里取；系统开着「减少动态效果」时归零，界面直接呈现结果。
abstract final class JixuMotion {
  /// 按压、颜色切换这类即时反馈。
  static const Duration quick = Duration(milliseconds: 120);

  /// 出现、展开、页面内的层级变化。
  static const Duration normal = Duration(milliseconds: 220);

  /// 一次性的入场，稍慢一点但仍不超过 300ms。
  static const Duration entrance = Duration(milliseconds: 280);

  static bool reduced(BuildContext context) =>
      MediaQuery.maybeOf(context)?.disableAnimations ?? false;

  static Duration of(BuildContext context, [Duration duration = normal]) =>
      reduced(context) ? Duration.zero : duration;
}

/// 按下时轻微缩小，松开回弹；只做视觉反馈，不改变点击区域和手势。
class PressableScale extends StatefulWidget {
  const PressableScale({
    super.key,
    required this.child,
    this.enabled = true,
    this.scale = 0.985,
  });

  final Widget child;
  final bool enabled;
  final double scale;

  @override
  State<PressableScale> createState() => _PressableScaleState();
}

class _PressableScaleState extends State<PressableScale> {
  bool _pressed = false;

  void _setPressed(bool value) {
    if (!widget.enabled || _pressed == value) return;
    setState(() => _pressed = value);
  }

  @override
  Widget build(BuildContext context) {
    return Listener(
      onPointerDown: (_) => _setPressed(true),
      onPointerUp: (_) => _setPressed(false),
      onPointerCancel: (_) => _setPressed(false),
      child: AnimatedScale(
        scale: _pressed && !JixuMotion.reduced(context) ? widget.scale : 1,
        duration: JixuMotion.of(context, JixuMotion.quick),
        curve: Curves.easeOutCubic,
        child: widget.child,
      ),
    );
  }
}

/// 首次出现：淡入并轻轻上移。只跑一次，不随父级重建重播。
class FadeSlideIn extends StatefulWidget {
  const FadeSlideIn({
    super.key,
    required this.child,
    this.offset = const Offset(0, 10),
    this.duration = JixuMotion.entrance,
  });

  final Widget child;

  /// 起始位移，只用到纵向分量，横向保持 0。
  final Offset offset;
  final Duration duration;

  @override
  State<FadeSlideIn> createState() => _FadeSlideInState();
}

class _FadeSlideInState extends State<FadeSlideIn>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: widget.duration,
  );
  late final Animation<double> _curve = CurvedAnimation(
    parent: _controller,
    curve: Curves.easeOutCubic,
  );
  bool _started = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    // 等拿到 MediaQuery 再决定跑不跑，避免给减少动效的用户播一遍。
    if (JixuMotion.reduced(context)) {
      _controller.value = 1;
    } else {
      _controller.forward();
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _curve,
      builder: (context, child) {
        final value = _curve.value;
        return Opacity(
          opacity: value,
          child: Transform.translate(
            offset: Offset(0, widget.offset.dy * (1 - value)),
            child: child,
          ),
        );
      },
      child: widget.child,
    );
  }
}
