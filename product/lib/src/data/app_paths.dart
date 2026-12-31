import 'dart:io';

import 'package:path_provider/path_provider.dart';

/// 应用私有目录：数据库和材料文件都放这里。
///
/// Windows 用 %LOCALAPPDATA% 而不是漫游目录：SQLite 的 -wal/-shm 跟漫游走会在多机
/// 同步时打架，几十 MB 的讲义也不该被漫游配置同步到别的机器。
Future<Directory> appDataDirectory() async {
  if (Platform.isWindows) {
    final local = Platform.environment['LOCALAPPDATA'];
    if (local != null && local.isNotEmpty) {
      final dir = Directory(
        '$local${Platform.pathSeparator}com.jixu'
        '${Platform.pathSeparator}jixu_app',
      );
      await dir.create(recursive: true);
      return dir;
    }
  }
  return getApplicationSupportDirectory();
}
