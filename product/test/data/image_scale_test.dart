import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter_test/flutter_test.dart';
import 'package:jixu_app/src/data/image_scale.dart';
import 'package:material_ui/material_ui.dart';

/// 96×48 的纯色 PNG。
const _landscapePng =
    'iVBORw0KGgoAAAANSUhEUgAAAGAAAAAwCAIAAABhdOiYAAAAVklEQVR42u3QQQkAAAgEsEty/aMYywb+hcESLNNyiAJBggQJEiRIkCAECRIkSJAgQYIQJEiQIEGCBAlCkCBBggQJEiRIEIIECRIkSJAgQQgSJEiQoB8W8ilJD23PgXMAAAAASUVORK5CYII=';

/// 48×96 的纯色 PNG（竖图）。
const _portraitPng =
    'iVBORw0KGgoAAAANSUhEUgAAADAAAABgCAIAAADU7mYnAAAAVUlEQVR42u3OQQ0AAAgEoEtiTiMayxbOBxsBSPW8EiEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISGhCwu39J1pXZNQ9QAAAABJRU5ErkJggg==';

/// 32×16 的小图，用来说明不会被放大。
const _tinyPng =
    'iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAIAAAD4YuoOAAAAHUlEQVR42mOQ2xJFU8QwasGoBaMWjFowasFQsAAAuJZYH6P0pOYAAAAASUVORK5CYII=';

Future<ui.Image> _resolveImage(ImageProvider provider) {
  final completer = Completer<ui.Image>();
  final stream = provider.resolve(const ImageConfiguration());
  late final ImageStreamListener listener;
  listener = ImageStreamListener(
    (info, _) {
      stream.removeListener(listener);
      if (!completer.isCompleted) completer.complete(info.image);
    },
    onError: (error, stackTrace) {
      stream.removeListener(listener);
      if (!completer.isCompleted) completer.completeError(error, stackTrace);
    },
  );
  stream.addListener(listener);
  return completer.future;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Directory temp;

  setUp(() async {
    temp = await Directory.systemTemp.createTemp('jixu-image-scale');
  });

  tearDown(() {
    try {
      temp.deleteSync(recursive: true);
    } on FileSystemException {
      // 清不掉不影响断言。
    }
  });

  Future<File> writePng(String name, String data) async {
    final file = File('${temp.path}/$name');
    await file.writeAsBytes(base64Decode(data));
    return file;
  }

  test('默认按最长边 4096 等比适配，不放大', () {
    expect(materialImageMaxDecodeSide, 4096);
    final provider = materialImageProvider(File('${temp.path}/x.jpg'));
    expect(provider, isA<ResizeImage>());
    final resize = provider as ResizeImage;
    expect(resize.imageProvider, isA<FileImage>());
    expect(resize.width, materialImageMaxDecodeSide);
    expect(resize.height, materialImageMaxDecodeSide);
    expect(resize.policy, ResizeImagePolicy.fit);
    expect(resize.allowUpscaling, isFalse);
  });

  test('横图解码时按最长边降采样，宽高比不变', () async {
    final file = await writePng('landscape.png', _landscapePng);
    final image = await _resolveImage(materialImageProvider(file, maxSide: 48));
    addTearDown(image.dispose);
    expect(image.width, 48);
    expect(image.height, 24);
  });

  test('竖图同样只限制最长边，不会被按宽度截成怪异比例', () async {
    final file = await writePng('portrait.png', _portraitPng);
    final image = await _resolveImage(materialImageProvider(file, maxSide: 48));
    addTearDown(image.dispose);
    expect(image.width, 24);
    expect(image.height, 48);
  });

  test('不超过上限的小图保持原分辨率', () async {
    final file = await writePng('tiny.png', _tinyPng);
    final image = await _resolveImage(
      materialImageProvider(file, maxSide: 4096),
    );
    addTearDown(image.dispose);
    expect(image.width, 32);
    expect(image.height, 16);
  });
}
