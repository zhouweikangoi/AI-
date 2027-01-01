import 'dart:async';
import 'dart:io';

import 'package:material_ui/material_ui.dart';
import 'package:path/path.dart' as p;

import '../data/audio_recorder.dart';
import 'format.dart';
import 'icons.dart';

/// 录完的一段音频：临时文件 + 实际时长。
class RecordedAudio {
  const RecordedAudio({required this.file, required this.duration});

  final File file;
  final Duration duration;
}

/// 录音对话框：打开就开始录，按「停止」返回文件。
Future<RecordedAudio?> showRecordingDialog(
  BuildContext context, {
  required MaterialRecorder recorder,
}) {
  return showDialog<RecordedAudio>(
    context: context,
    barrierDismissible: false,
    builder: (_) => _RecordingDialog(recorder: recorder),
  );
}

class _RecordingDialog extends StatefulWidget {
  const _RecordingDialog({required this.recorder});

  final MaterialRecorder recorder;

  @override
  State<_RecordingDialog> createState() => _RecordingDialogState();
}

class _RecordingDialogState extends State<_RecordingDialog> {
  final _stopwatch = Stopwatch();
  Timer? _ticker;

  bool _starting = true;
  bool _stopping = false;
  String? _error;
  String? _path;

  /// 这次录音的临时目录；取消 / 按返回键 / 出错关闭时由对话框自己清掉，不留垃圾。
  Directory? _tempDir;

  /// 录音文件是否已经交给调用方（存成材料）；交出去以后临时目录归调用方清理。
  bool _handedOff = false;

  @override
  void initState() {
    super.initState();
    unawaited(_start());
  }

  @override
  void dispose() {
    _ticker?.cancel();
    _stopwatch.stop();
    unawaited(widget.recorder.dispose());
    if (!_handedOff) _removeTempDir();
    super.dispose();
  }

  void _removeTempDir() {
    final dir = _tempDir;
    _tempDir = null;
    if (dir == null) return;
    try {
      if (dir.existsSync()) dir.deleteSync(recursive: true);
    } catch (_) {
      // 删不掉就交给系统清理缓存，不影响主流程。
    }
  }

  Future<void> _start() async {
    try {
      final allowed = await widget.recorder.hasPermission();
      if (!mounted) return;
      if (!allowed) {
        setState(() {
          _starting = false;
          _error = '没有麦克风权限。到系统设置里允许录音后再试。';
        });
        return;
      }
      final dir = await Directory.systemTemp.createTemp('jixu-record-');
      _tempDir = dir;
      if (!mounted) {
        _removeTempDir();
        return;
      }
      final path = p.join(dir.path, 'recording.m4a');
      await widget.recorder.start(path);
      if (!mounted) {
        _removeTempDir();
        unawaited(widget.recorder.cancel());
        return;
      }
      _path = path;
      _stopwatch.start();
      _ticker = Timer.periodic(const Duration(milliseconds: 200), (_) {
        if (mounted) setState(() {});
      });
      setState(() => _starting = false);
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _starting = false;
        _error = '这个设备暂时录不了音，检查一下麦克风。';
      });
    }
  }

  Future<void> _stop() async {
    if (_stopping || _starting) return;
    setState(() => _stopping = true);
    _ticker?.cancel();
    _stopwatch.stop();
    try {
      final path = await widget.recorder.stop() ?? _path;
      if (path == null) {
        if (mounted) Navigator.of(context).pop();
        return;
      }
      final file = File(path);
      if (!await file.exists() || await file.length() == 0) {
        if (!mounted) return;
        setState(() {
          _stopping = false;
          _error = '没有录到声音，检查一下麦克风。';
        });
        return;
      }
      if (!mounted) return;
      _handedOff = true;
      Navigator.of(context)
          .pop(RecordedAudio(file: file, duration: _stopwatch.elapsed));
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _stopping = false;
        _error = '录音没保存上，再试一次。';
      });
    }
  }

  Future<void> _cancel() async {
    _ticker?.cancel();
    _stopwatch.stop();
    try {
      await widget.recorder.cancel();
    } catch (_) {
      // 取消失败也不该卡住对话框。
    }
    if (mounted) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final elapsed = _stopwatch.elapsed;
    final error = _error;
    return AlertDialog(
      title: const Text('录音'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (_starting)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 16),
              child: CircularProgressIndicator(),
            )
          else if (error != null)
            Text(error, style: theme.textTheme.bodyMedium)
          else ...[
            Container(
              width: 76,
              height: 76,
              decoration: BoxDecoration(
                color: theme.colorScheme.errorContainer.withValues(alpha: 0.5),
                shape: BoxShape.circle,
                border: Border.all(
                  color: theme.colorScheme.error.withValues(alpha: 0.35),
                ),
              ),
              child: JixuIcon(
                JixuGlyph.mic,
                size: 34,
                color: theme.colorScheme.error,
                strokeWidth: 2.0,
              ),
            ),
            const SizedBox(height: 12),
            Text(
              formatClock(elapsed.inMilliseconds / 1000),
              key: const Key('record-elapsed'),
              style: theme.textTheme.headlineMedium?.copyWith(
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: 4),
            Text(
              '正在录音，说完点「停止」。',
              style: theme.textTheme.bodySmall?.copyWith(
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
          ],
        ],
      ),
      actions: [
        TextButton(
          key: const Key('record-cancel'),
          onPressed: _stopping ? null : _cancel,
          child: Text(error == null ? '取消' : '关闭'),
        ),
        if (error == null)
          FilledButton(
            key: const Key('record-stop'),
            onPressed: _starting || _stopping ? null : _stop,
            child: Text(_stopping ? '保存中…' : '停止'),
          ),
      ],
    );
  }
}
