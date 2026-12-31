import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/ui/motion.dart';
import 'package:material_ui/material_ui.dart';

void main() {
  group('JixuMotion 动效预算', () {
    test('默认时长都在 300ms 以内且可读', () {
      expect(JixuMotion.quick.inMilliseconds, lessThanOrEqualTo(300));
      expect(JixuMotion.normal.inMilliseconds, lessThanOrEqualTo(300));
      expect(JixuMotion.entrance.inMilliseconds, lessThanOrEqualTo(300));
      expect(JixuMotion.quick, isNot(JixuMotion.normal));
    });

    testWidgets('没有 MediaQuery 时不当作减少动效；关闭动效时 of 返回零', (tester) async {
      late BuildContext bare;
      await tester.pumpWidget(
        Builder(
          builder: (context) {
            bare = context;
            return const SizedBox.shrink();
          },
        ),
      );
      expect(JixuMotion.reduced(bare), isFalse);
      expect(JixuMotion.of(bare, JixuMotion.quick), JixuMotion.quick);

      late BuildContext reduced;
      await tester.pumpWidget(
        MediaQuery(
          data: const MediaQueryData(disableAnimations: true),
          child: Builder(
            builder: (context) {
              reduced = context;
              return const SizedBox.shrink();
            },
          ),
        ),
      );
      expect(JixuMotion.reduced(reduced), isTrue);
      expect(JixuMotion.of(reduced, JixuMotion.normal), Duration.zero);
      expect(JixuMotion.of(reduced), Duration.zero);
    });
  });

  group('PressableScale 按压反馈', () {
    testWidgets('按下缩小、松开回弹，禁用时不响应', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: Center(
              child: PressableScale(
                key: Key('press'),
                child: SizedBox(width: 120, height: 48, child: Text('按钮')),
              ),
            ),
          ),
        ),
      );
      AnimatedScale scale() =>
          tester.widget<AnimatedScale>(find.byType(AnimatedScale));
      expect(scale().scale, 1);

      final gesture = await tester.startGesture(
        tester.getCenter(find.byKey(const Key('press'))),
      );
      await tester.pump();
      expect(scale().scale, 0.985);
      expect(scale().duration, JixuMotion.quick);

      await gesture.up();
      await tester.pump();
      expect(scale().scale, 1);
      await tester.pumpAndSettle();
    });

    testWidgets('enabled 为 false 时按下不缩小', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: Center(
              child: PressableScale(
                key: Key('press'),
                enabled: false,
                child: SizedBox(width: 120, height: 48, child: Text('禁用')),
              ),
            ),
          ),
        ),
      );

      final gesture = await tester.startGesture(
        tester.getCenter(find.byKey(const Key('press'))),
      );
      await tester.pump();
      expect(tester.widget<AnimatedScale>(find.byType(AnimatedScale)).scale, 1);
      await gesture.up();
      await tester.pumpAndSettle();
    });

    testWidgets('减少动态效果时按下不缩放，时长归零', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: MediaQuery(
            data: MediaQueryData(disableAnimations: true),
            child: Scaffold(
              body: Center(
                child: PressableScale(
                  key: Key('press'),
                  child: SizedBox(width: 120, height: 48, child: Text('按钮')),
                ),
              ),
            ),
          ),
        ),
      );

      final gesture = await tester.startGesture(
        tester.getCenter(find.byKey(const Key('press'))),
      );
      await tester.pump();
      final scale = tester.widget<AnimatedScale>(find.byType(AnimatedScale));
      expect(scale.scale, 1);
      expect(scale.duration, Duration.zero);
      await gesture.up();
      await tester.pumpAndSettle();
    });
  });

  group('FadeSlideIn 首次入场', () {
    testWidgets('从透明上移淡入到完全可见，父级重建不重播', (tester) async {
      Widget build(String label) => MaterialApp(
        home: Scaffold(
          body: FadeSlideIn(key: const Key('fade'), child: Text(label)),
        ),
      );

      await tester.pumpWidget(build('第一次'));
      final opacity = tester.widget<Opacity>(
        find.descendant(
          of: find.byKey(const Key('fade')),
          matching: find.byType(Opacity),
        ),
      );
      expect(opacity.opacity, 0);

      await tester.pump(JixuMotion.entrance);
      await tester.pumpAndSettle();
      final settled = tester.widget<Opacity>(
        find.descendant(
          of: find.byKey(const Key('fade')),
          matching: find.byType(Opacity),
        ),
      );
      expect(settled.opacity, 1);

      await tester.pumpWidget(build('重建'));
      final rebuilt = tester.widget<Opacity>(
        find.descendant(
          of: find.byKey(const Key('fade')),
          matching: find.byType(Opacity),
        ),
      );
      expect(rebuilt.opacity, 1, reason: '父级重建不该把入场动画重播一遍');
    });

    testWidgets('减少动态效果时直接呈现最终状态', (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: MediaQuery(
            data: MediaQueryData(disableAnimations: true),
            child: Scaffold(body: FadeSlideIn(child: Text('直接出现'))),
          ),
        ),
      );
      await tester.pump();
      final opacity = tester.widget<Opacity>(
        find.descendant(
          of: find.byType(FadeSlideIn),
          matching: find.byType(Opacity),
        ),
      );
      expect(opacity.opacity, 1);
      final transform = tester.widget<Transform>(
        find.descendant(
          of: find.byType(FadeSlideIn),
          matching: find.byType(Transform),
        ),
      );
      expect(transform.transform.getTranslation().y, 0);
    });
  });
}
