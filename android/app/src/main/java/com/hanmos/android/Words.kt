package com.hanmos.android

import java.util.Locale
import kotlin.math.roundToInt

/** The largest file the PC takes, in bytes, and how many at once. The same as in src/shared and src/main/link.ts. */
const val LARGEST = 2_000_000_000L
const val MOST = 20

/** Like sizeText in src/shared/names.ts, so both screens say the same. */
fun sizeText(bytes: Long): String {
    if (bytes < 1000) return "$bytes bytes"
    val units = listOf("KB", "MB", "GB")
    var size = bytes.toDouble()
    var unit = -1
    while (size >= 999.5 && unit < units.size - 1) {
        size /= 1000
        unit++
    }
    return (if (size < 9.95) String.format(Locale.ROOT, "%.1f", size) else size.roundToInt().toString()) + " " + units[unit]
}

fun shortName(name: String): String = if (name.length > 40) "${name.take(26)}…${name.takeLast(12)}" else name

/** "beach.jpg" is "beach" and ".jpg". A very long ending is no ending. */
fun splitName(name: String): Pair<String, String> {
    val dot = name.lastIndexOf('.')
    return if (dot <= 0 || name.length - dot > 12) name to "" else name.substring(0, dot) to name.substring(dot)
}
