import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../data/audio_player.dart';
import '../data/audio_recorder.dart';
import '../data/material_cleanup.dart';
import '../data/material_picker.dart';
import '../data/material_store.dart';
import '../state/task_providers.dart';

/// 材料文件仓库。测试里换成临时目录 + 假页数读取。
final materialStoreProvider = Provider<MaterialStore>((ref) => MaterialStore());

/// 系统文件选择器。测试里换成直接返回一个临时文件。
final materialFilePickerProvider =
    Provider<MaterialFilePicker>((ref) => pickMaterialFile);

/// 每个阅读器各持一个播放器，关页时释放。
final materialAudioPlayerProvider =
    Provider<MaterialAudioPlayerFactory>((ref) => AudioplayersMaterialPlayer.new);

/// 录音器。测试里换成假的，不申请麦克风权限。
final materialRecorderProvider =
    Provider<MaterialRecorderFactory>((ref) => RecordMaterialRecorder.new);

/// 回收没人再引用的材料副本。
final materialReleaserProvider = Provider<MaterialReleaser>(
  (ref) => MaterialReleaser(
    ref.watch(materialStoreProvider),
    ref.watch(taskRepositoryProvider),
  ),
);
