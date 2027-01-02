package com.hanmos.android

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.util.Size
import android.webkit.MimeTypeMap
import java.io.InputStream
import kotlin.math.max

/** One photo or file on its way, or a text that was copied. */
class Chosen private constructor(val uri: Uri?, val name: String, /** -1 if nobody knows. */ val size: Long, private val kind: String, private val text: String? = null) {
    /** Goes onto the PC's clipboard and nowhere else. */
    val isText get() = text != null && text.length <= LONGEST_TEXT

    /** Null if the app it came from has changed its mind. */
    fun open(from: ContentResolver): InputStream? = text?.byteInputStream() ?: try { from.openInputStream(uri!!) } catch (_: Exception) { null }

    /** What the PC calls it, once it has heard of it. What is there need not go up a second time. */
    @Volatile var id: String? = null

    /** A small version to show. Null for what is not a picture, or cannot be read as one. */
    fun picture(from: ContentResolver): Bitmap? = try {
        when {
            uri == null -> null
            kind.startsWith("image/") -> ImageDecoder.decodeBitmap(ImageDecoder.createSource(from, uri)) { decoder, about, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.setTargetSampleSize(max(1, max(about.size.width, about.size.height) / 1000))
            }
            kind.startsWith("video/") && Build.VERSION.SDK_INT >= 29 -> from.loadThumbnail(uri, Size(1000, 1000), null)
            else -> null
        }
    } catch (_: Exception) {
        null
    }

    companion object {
        fun from(text: String): Chosen {
            val name = if (text.length > LONGEST_TEXT) "Copied text.txt" else if (isLink(text)) "Link" else "Text"
            return Chosen(null, name, text.toByteArray().size.toLong(), "text/plain", text)
        }

        /** Null for anything that is not another app's to give: a path could lead into this app's own files. */
        fun from(uri: Uri, resolver: ContentResolver): Chosen? {
            if (uri.scheme != ContentResolver.SCHEME_CONTENT) return null
            var name = ""
            var size = -1L
            try {
                resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { row ->
                    if (row.moveToFirst()) {
                        row.getColumnIndex(OpenableColumns.DISPLAY_NAME).let { if (it >= 0) name = row.getString(it).orEmpty() }
                        row.getColumnIndex(OpenableColumns.SIZE).let { if (it >= 0 && !row.isNull(it)) size = row.getLong(it) }
                    }
                }
            } catch (_: Exception) {
                // Some apps share files and say nothing about them. They can still be read.
            }
            val kind = try { resolver.getType(uri) } catch (_: Exception) { null }.orEmpty()
            if (name.isBlank()) name = "file"
            // Without its ending Windows does not know what to open it with.
            if (splitName(name).second.isEmpty()) MimeTypeMap.getSingleton().getExtensionFromMimeType(kind)?.let { name += ".$it" }
            // Some say 0 when they mean that they do not know.
            return Chosen(uri, name, if (size > 0) size else -1, kind)
        }
    }
}
