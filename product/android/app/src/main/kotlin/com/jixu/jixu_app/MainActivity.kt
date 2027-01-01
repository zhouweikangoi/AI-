package com.jixu.jixu_app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import android.provider.OpenableColumns
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.IOException
import java.util.UUID

class MainActivity : FlutterActivity() {
    private var pendingResult: MethodChannel.Result? = null
    private var channel: MethodChannel? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val methodChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, CHANNEL)
        channel = methodChannel
        methodChannel.setMethodCallHandler { call, result ->
            when (call.method) {
                "pick" -> pickFile(result)
                else -> result.notImplemented()
            }
        }
    }

    private fun pickFile(result: MethodChannel.Result) {
        if (pendingResult != null) {
            result.error("busy", "文件选择器还在打开中", null)
            return
        }
        pendingResult = result
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_MIME_TYPES, MIME_TYPES)
        }
        try {
            @Suppress("DEPRECATION")
            startActivityForResult(intent, PICK_REQUEST)
        } catch (error: Exception) {
            pendingResult = null
            result.error("pick_failed", error.message ?: "打不开文件选择器", null)
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != PICK_REQUEST) {
            super.onActivityResult(requestCode, resultCode, data)
            return
        }
        val result = pendingResult ?: return
        pendingResult = null
        val uri = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) {
            result.success(null)
            return
        }
        // 复制放到后台线程：大文件流式拷贝不阻塞主线程，也不会把整份文件读进内存。
        Thread {
            try {
                val picked = copyToCache(uri)
                runOnUiThread { result.success(picked) }
            } catch (error: Exception) {
                runOnUiThread {
                    result.error("pick_failed", error.message ?: "读取文件失败", null)
                }
            }
        }.start()
    }

    private fun copyToCache(uri: Uri): Map<String, String> {
        val mime = contentResolver.getType(uri)
        val meta = queryMeta(uri)
        val fileName = resolveFileName(meta.first, mime)
        val total = meta.second ?: assetFileLength(uri)
        val dir = File(cacheDir, "picked/${UUID.randomUUID()}").apply { mkdirs() }
        val target = File(dir, fileName)
        try {
            val input = contentResolver.openInputStream(uri)
                ?: throw IOException("找不到这个文件")
            input.use { source ->
                target.outputStream().use { sink ->
                    val buffer = ByteArray(64 * 1024)
                    var copied = 0L
                    var lastReportedAt = 0L
                    reportCopyProgress(fileName, copied, total)
                    while (true) {
                        val read = source.read(buffer)
                        if (read < 0) break
                        sink.write(buffer, 0, read)
                        copied += read
                        val now = SystemClock.uptimeMillis()
                        if (now - lastReportedAt >= 100) {
                            lastReportedAt = now
                            reportCopyProgress(fileName, copied, total)
                        }
                    }
                    sink.flush()
                    reportCopyProgress(fileName, copied, total)
                }
            }
            if (target.length() == 0L) throw IOException("文件是空的")
        } catch (error: Exception) {
            dir.deleteRecursively()
            throw error
        }
        return mapOf(
            "path" to target.absolutePath,
            "name" to fileName,
            "mime" to (mime ?: ""),
        )
    }

    /// 把「系统文件复制到应用缓存」的进度回报给 Dart 侧，大文件导入时界面能显示进度条。
    private fun reportCopyProgress(name: String, copied: Long, total: Long?) {
        val methodChannel = channel ?: return
        runOnUiThread {
            methodChannel.invokeMethod(
                "pickProgress",
                mapOf(
                    "done" to copied,
                    "total" to (total?.takeIf { it > 0 } ?: 0L),
                    "name" to name,
                ),
            )
        }
    }

    private fun assetFileLength(uri: Uri): Long? {
        return try {
            contentResolver.openAssetFileDescriptor(uri, "r")?.use { descriptor ->
                descriptor.length.takeIf { it > 0 }
            }
        } catch (_: Exception) {
            null
        }
    }

    /// 一次查询拿到显示名与大小；大小拿不到返回 null（界面显示不确定进度）。
    private fun queryMeta(uri: Uri): Pair<String?, Long?> {
        return try {
            contentResolver
                .query(
                    uri,
                    arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                    null,
                    null,
                    null,
                )
                ?.use { cursor ->
                    if (!cursor.moveToFirst()) return@use Pair(null, null)
                    val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                    val name = if (nameIndex >= 0 && !cursor.isNull(nameIndex)) {
                        cursor.getString(nameIndex)
                    } else {
                        null
                    }
                    val size = if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) {
                        cursor.getLong(sizeIndex)
                    } else {
                        null
                    }
                    Pair(name, size)
                }
                ?: Pair(null, null)
        } catch (_: Exception) {
            Pair(null, null)
        }
    }

    /// 清理 ContentProvider 给的文件名，扩展名不认识时按 MIME 补齐，保证 Dart 侧能判断材料类型。
    private fun resolveFileName(displayName: String?, mime: String?): String {
        var name = displayName?.trim().orEmpty()
        name = name.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\')
        name = name.replace("..", "_").trim()
        if (name.isEmpty() || name == ".") name = "file"
        val dot = name.lastIndexOf('.')
        val extension = if (dot > 0) name.substring(dot + 1).lowercase() else ""
        if (extension in ALLOWED_EXTENSIONS) return name
        val fromMime = extensionForMime(mime)
        if (fromMime != null) {
            val base = if (dot > 0) name.substring(0, dot) else name
            return base + fromMime
        }
        return name
    }

    private fun extensionForMime(mime: String?): String? = when (mime?.lowercase()) {
        "application/pdf" -> ".pdf"
        "image/png" -> ".png"
        "image/jpeg", "image/jpg" -> ".jpg"
        "image/webp" -> ".webp"
        "image/gif" -> ".gif"
        "image/bmp", "image/x-ms-bmp" -> ".bmp"
        "audio/mpeg", "audio/mp3" -> ".mp3"
        "audio/mp4", "audio/x-m4a", "audio/m4a" -> ".m4a"
        "audio/aac", "audio/x-aac" -> ".aac"
        "audio/wav", "audio/x-wav", "audio/wave" -> ".wav"
        "audio/ogg" -> ".ogg"
        "audio/opus" -> ".opus"
        "audio/flac", "audio/x-flac" -> ".flac"
        else -> null
    }

    companion object {
        private const val CHANNEL = "com.jixu.jixu_app/file_picker"
        private const val PICK_REQUEST = 0x4a49
        private val MIME_TYPES = arrayOf("application/pdf", "image/*", "audio/*")
        private val ALLOWED_EXTENSIONS = setOf(
            "pdf",
            "png", "jpg", "jpeg", "webp", "gif", "bmp",
            "mp3", "m4a", "aac", "wav", "ogg", "opus", "flac",
        )
    }
}
