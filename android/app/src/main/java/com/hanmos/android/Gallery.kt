package com.hanmos.android

import android.content.ContentResolver
import android.content.ContentUris
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.util.Size
import java.io.ByteArrayOutputStream
import java.io.InputStream
import kotlin.math.max
import org.json.JSONArray
import org.json.JSONObject

/** One photo or video, as the gallery of this phone knows it. */
class Photo(val id: Long, val name: String, val size: Long, val at: Long, val version: Long, val video: Boolean, val length: Long, val folder: String) {
    val isScreenshot get() = folder.contains("screenshot", ignoreCase = true) || name.startsWith("screenshot", ignoreCase = true)
}

/** The newest first, and among those from the same moment the one that came last. */
val newestFirst: Comparator<Photo> = compareByDescending<Photo> { it.at }.thenByDescending { it.id }

/** Some of them: the [most] that come after the one with this [id], taken [at] that time. */
fun pageOf(all: List<Photo>, kind: String, most: Int, at: Long?, id: Long?): JSONObject {
    val those = when (kind) {
        "videos" -> all.filter { it.video }
        "screenshots" -> all.filter { it.isScreenshot }
        else -> all
    }
    // By where it would be and not by looking for it: it may have been deleted since.
    val from = if (at == null || id == null) 0 else those.indexOfFirst { it.at < at || it.at == at && it.id < id }.let { if (it < 0) those.size else it }
    val page = those.subList(from, minOf(from + most.coerceIn(1, 500), those.size))
    val photos = JSONArray()
    for (one in page) photos.put(
        JSONObject().put("id", one.id.toString()).put("name", one.name).put("size", one.size).put("when", one.at).put("version", one.version).put("video", one.video).put("length", one.length)
    )
    return JSONObject().put("photos", photos).put("more", from + page.size < those.size)
}

/** The photos and videos on this phone, for the PC. It reads and never writes. */
class Gallery(private val from: ContentResolver) {
    private var all: List<Photo>? = null

    /** Something has changed, or nobody is looking just now. */
    @Synchronized
    fun forget() { all = null }

    @Synchronized
    private fun all(): List<Photo> = all ?: read().also { all = it }

    fun page(kind: String, most: Int, at: Long?, id: Long?): JSONObject = pageOf(all(), kind, most, at, id)

    /** Only what is in the list. There is no other way to ask for anything on this phone. */
    fun find(id: Long): Photo? = all().find { it.id == id }

    private fun read(): List<Photo> {
        val photos = ArrayList<Photo>()
        val columns = listOf("_id", "_display_name", "_size", "datetaken", "date_added", "date_modified", "bucket_display_name")
        for (video in listOf(false, true)) {
            val where = if (video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
            try {
                from.query(where, (if (video) columns + "duration" else columns).toTypedArray(), null, null, null)?.use { row ->
                    while (row.moveToNext()) {
                        val added = row.getLong(4) * 1000
                        val taken = row.getLong(3)
                        photos += Photo(
                            row.getLong(0), row.getString(1).orEmpty(), row.getLong(2), if (taken > 0) taken else added,
                            row.getLong(5), video, if (video) row.getLong(7) else 0, row.getString(6).orEmpty()
                        )
                    }
                }
            } catch (_: SecurityException) {
                // Allowed the one and not the other.
            }
        }
        return photos.sortedWith(newestFirst)
    }

    private fun uri(of: Photo): Uri = ContentUris.withAppendedId(if (of.video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI, of.id)

    fun open(one: Photo): InputStream? = from.openInputStream(uri(one))

    /** For the overview. */
    fun thumb(one: Photo): ByteArray? = jpeg(80) { small(one, 360) }

    /** For the whole window. Of a video, its first picture. Every kind of photo becomes one that a PC can show. */
    fun view(one: Photo): ByteArray? = jpeg(86) {
        if (one.video) small(one, 1280)
        else ImageDecoder.decodeBitmap(ImageDecoder.createSource(from, uri(one))) { decoder, about, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            val large = max(about.size.width, about.size.height)
            if (large > 2000) decoder.setTargetSize(max(1, about.size.width * 2000 / large), max(1, about.size.height * 2000 / large))
        }
    }

    @Suppress("DEPRECATION")
    private fun small(one: Photo, side: Int): Bitmap? = when {
        Build.VERSION.SDK_INT >= 29 -> from.loadThumbnail(uri(one), Size(side, side), null)
        one.video -> MediaStore.Video.Thumbnails.getThumbnail(from, one.id, MediaStore.Video.Thumbnails.MINI_KIND, null)
        else -> MediaStore.Images.Thumbnails.getThumbnail(from, one.id, MediaStore.Images.Thumbnails.MINI_KIND, null)
    }

    private fun jpeg(quality: Int, make: () -> Bitmap?): ByteArray? = try {
        make()?.let { picture -> ByteArrayOutputStream().also { picture.compress(Bitmap.CompressFormat.JPEG, quality, it) }.toByteArray() }
    } catch (_: Exception) {
        // Damaged, or a kind this phone cannot read either.
        null
    }
}
