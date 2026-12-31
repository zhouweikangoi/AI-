import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/domain/task.dart';
import 'package:jixu_app/src/ui/new_task_dialog.dart';
import 'package:material_ui/material_ui.dart';

class _Host {
  Task? result;
  bool closed = false;
}

Future<_Host> _open(
  WidgetTester tester, {
  required Size size,
  List<String> courses = const [],
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final host = _Host();
  await tester.pumpWidget(
    MaterialApp(
      locale: const Locale('zh', 'CN'),
      supportedLocales: const [Locale('zh', 'CN'), Locale('en')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      home: Scaffold(
        body: Builder(
          builder: (context) => TextButton(
            onPressed: () async {
              final result = await showNewTaskDialog(context, courses: courses);
              host.result = result;
              host.closed = true;
            },
            child: const Text('新建'),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('新建'));
  await tester.pumpAndSettle();
  return host;
}

void main() {
  testWidgets('宽屏用弹窗，标题为空时创建按钮不可点，取消返回空', (tester) async {
    final host = await _open(tester, size: const Size(1280, 900));

    expect(find.byType(AlertDialog), findsOneWidget);
    expect(find.text('新建任务'), findsOneWidget);
    final create = find.widgetWithText(FilledButton, '创建');
    expect(tester.widget<FilledButton>(create).onPressed, isNull);

    await tester.enterText(find.byKey(const Key('new-task-title')), '   ');
    await tester.pump();
    expect(tester.widget<FilledButton>(create).onPressed, isNull);

    await tester.tap(find.widgetWithText(TextButton, '取消'));
    await tester.pumpAndSettle();
    expect(host.closed, isTrue);
    expect(host.result, isNull);
  });

  testWidgets('手机竖屏整页新建，避免软键盘挡住按钮', (tester) async {
    final host = await _open(tester, size: const Size(400, 800));

    expect(find.byType(AlertDialog), findsNothing);
    expect(find.byType(AppBar), findsOneWidget);
    expect(find.widgetWithText(AppBar, '新建任务'), findsOneWidget);

    await tester.enterText(find.byKey(const Key('new-task-title')), '第三章 决策树');
    await tester.pump();
    await tester.tap(find.widgetWithText(FilledButton, '创建'));
    await tester.pumpAndSettle();

    expect(host.closed, isTrue);
    expect(host.result?.title, '第三章 决策树');
    expect(host.result?.course, isNull);
    expect(host.result?.dueAt, isNull);
  });

  testWidgets('宽屏：点课程建议填入课程，回车提交也能创建', (tester) async {
    final host = await _open(
      tester,
      size: const Size(1280, 900),
      courses: const ['机器学习', '数据结构'],
    );

    await tester.enterText(find.byKey(const Key('new-task-title')), '复习第三章');
    await tester.tap(find.widgetWithText(ActionChip, '数据结构'));
    await tester.pump();
    expect(
      tester
          .widget<TextField>(find.widgetWithText(TextField, '课程（可选）'))
          .controller!
          .text,
      '数据结构',
    );

    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    expect(host.closed, isTrue);
    expect(host.result?.title, '复习第三章');
    expect(host.result?.course, '数据结构');
  });

  testWidgets('选择截止日期后显示日期，也能清除；创建时写进任务', (tester) async {
    final host = await _open(tester, size: const Size(1280, 900));
    final now = DateTime.now();
    final targetDay = now.day == 15 ? 16 : 15;
    final expected = DateTime(now.year, now.month, targetDay);

    await tester.enterText(find.byKey(const Key('new-task-title')), '带截止日的任务');
    await tester.tap(find.text('设置截止日期'));
    await tester.pumpAndSettle();
    expect(find.text('选择截止日期'), findsOneWidget);

    // 选一个不等于今天的日期，再确认。
    await tester.tap(find.text('$targetDay').last);
    await tester.pump();
    await tester.tap(find.text('确定'));
    await tester.pumpAndSettle();

    expect(find.text('${expected.month}月${expected.day}日'), findsOneWidget);
    expect(find.byTooltip('清除截止日期'), findsOneWidget);

    await tester.tap(find.byTooltip('清除截止日期'));
    await tester.pump();
    expect(find.text('设置截止日期'), findsOneWidget);

    await tester.tap(find.text('设置截止日期'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('$targetDay').last);
    await tester.pump();
    await tester.tap(find.text('确定'));
    await tester.pumpAndSettle();

    await tester.tap(find.widgetWithText(FilledButton, '创建'));
    await tester.pumpAndSettle();
    expect(
      host.result?.dueAt,
      '${expected.year}-${expected.month.toString().padLeft(2, '0')}-${expected.day.toString().padLeft(2, '0')}',
    );
  });

  testWidgets('日期选择器点取消不改变截止日期', (tester) async {
    final host = await _open(tester, size: const Size(1280, 900));
    await tester.enterText(find.byKey(const Key('new-task-title')), '不设截止日');
    await tester.tap(find.text('设置截止日期'));
    await tester.pumpAndSettle();

    await tester.tap(find.widgetWithText(TextButton, '取消').last);
    await tester.pumpAndSettle();
    await tester.pumpAndSettle();

    expect(find.text('设置截止日期'), findsOneWidget);
    expect(find.byTooltip('清除截止日期'), findsNothing);
    expect(host.closed, isFalse);
  });
}
