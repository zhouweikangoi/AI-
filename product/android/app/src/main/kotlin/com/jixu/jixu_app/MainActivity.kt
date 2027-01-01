package com.jixu.jixu_app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.IOException
import java.util.UUID

class MainActivity : FlutterActivity() {
    private var pendingResult: MethodChannel.Result? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, CHANNEL)
            .setMethodCallHandler { call, result ->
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
        val fileName = resolveFileName(queryDisplayName(uri), mime)
        val dir = File(cacheDir, "picked/${UUID.randomUUID()}").apply { mkdirs() }
        val target = File(dir, fileName)
        try {
            val input = contentResolver.openInputStream(uri)
                ?: throw IOException("找不到这个文件")
            input.use { source ->
                target.outputStream().use { sink ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val read = source.read(buffer)
                        if (read < 0) break
                        sink.write(buffer, 0, read)
                    }
                    sink.flush()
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

    private fun queryDisplayName(uri: Uri): String? {
        return try {
            contentResolver
                .query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { cursor ->
                    if (!cursor.moveToFirst()) return@use null
                    val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (index < 0) null else cursor.getString(index)
                }
        } catch (_: Exception) {
            null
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
