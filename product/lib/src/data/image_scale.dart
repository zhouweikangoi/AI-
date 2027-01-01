import 'dart:io';

import 'package:material_ui/material_ui.dart';

/// 图片材料解码时的最长边上限。
///
/// 原图直接解码的代价是像素数 × 4 字节，再算上一份 GPU 纹理：1200 万像素
/// 约 48MB（×2），5000 万像素约 200MB（×2），1 亿像素能到 860MB 以上，
/// 在 4GB/8GB 的平板上很容易触发卡顿甚至被杀。4096 足够 2560 宽平板
/// 1× 显示清晰、放大到约 2× 仍保持原图解析力，再往上本来也超出屏幕。
const int materialImageMaxDecodeSide = 4096;

/// 阅读器打开图片材料时用的解码入口。
///
/// 小图保持原分辨率；超过 [maxSide] 的图在解码阶段就等比缩到最长边
/// 不超过 [maxSide]（`ResizeImagePolicy.fit` 按真实宽高比缩放，竖图/横图
/// 都只限制长边），避免先把整张位图解进内存再缩放。
ImageProvider materialImageProvider(
  File file, {
  int maxSide = materialImageMaxDecodeSide,
}) {
  return ResizeImage(
    FileImage(file),
    width: maxSide,
    height: maxSide,
    policy: ResizeImagePolicy.fit,
    allowUpscaling: false,
  );
}
