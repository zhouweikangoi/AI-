import 'package:record/record.dart';

/// 录音抽成接口：测试里换成假的，不碰麦克风。
abstract class MaterialRecorder {
  /// 申请麦克风权限；用户拒绝时返回 false。
  Future<bool> hasPermission();

  Future<void> start(String path);

  /// 停止并返回文件路径；没录到东西时返回 null。
  Future<String?> stop();

  Future<void> cancel();

  Future<void> dispose();
}

typedef MaterialRecorderFactory = MaterialRecorder Function();

class RecordMaterialRecorder implements MaterialRecorder {
  RecordMaterialRecorder() : _recorder = AudioRecorder();

  final AudioRecorder _recorder;

  @override
  Future<bool> hasPermission() => _recorder.hasPermission();

  @override
  Future<void> start(String path) => _recorder.start(
        const RecordConfig(encoder: AudioEncoder.aacLc),
        path: path,
      );

  @override
  Future<String?> stop() => _recorder.stop();

  @override
  Future<void> cancel() => _recorder.cancel();

  @override
  Future<void> dispose() => _recorder.dispose();
}
