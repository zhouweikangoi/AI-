import 'dart:async';

import 'package:audioplayers/audioplayers.dart';

/// 播放器抽成接口：测试里换成假的，不必真的出声。
abstract class MaterialAudioPlayer {
  Stream<Duration> get positionStream;

  Stream<Duration> get durationStream;

  Stream<bool> get playingStream;

  /// 播到结尾。界面据此把按钮切回「播放」。
  Stream<void> get completeStream;

  /// 装载文件并从 [startAt] 开始；文件不存在时抛异常，由界面提示。
  Future<void> load(String path, {Duration startAt = Duration.zero});

  Future<void> play();

  Future<void> pause();

  Future<void> seek(Duration position);

  Future<void> dispose();
}

typedef MaterialAudioPlayerFactory = MaterialAudioPlayer Function();

class AudioplayersMaterialPlayer implements MaterialAudioPlayer {
  AudioplayersMaterialPlayer() {
    unawaited(_player.setReleaseMode(ReleaseMode.stop));
  }

  final AudioPlayer _player = AudioPlayer();

  @override
  Stream<Duration> get positionStream => _player.onPositionChanged;

  @override
  Stream<Duration> get durationStream => _player.onDurationChanged;

  @override
  Stream<bool> get playingStream => _player.onPlayerStateChanged
      .map((state) => state == PlayerState.playing);

  @override
  Stream<void> get completeStream => _player.onPlayerComplete;

  @override
  Future<void> load(String path, {Duration startAt = Duration.zero}) async {
    await _player.setSource(DeviceFileSource(path));
    if (startAt > Duration.zero) await _player.seek(startAt);
  }

  @override
  Future<void> play() => _player.resume();

  @override
  Future<void> pause() => _player.pause();

  @override
  Future<void> seek(Duration position) => _player.seek(position);

  @override
  Future<void> dispose() => _player.dispose();
}
