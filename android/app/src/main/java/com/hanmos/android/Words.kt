package com.hanmos.android

import java.util.Locale
import kotlin.math.roundToInt

/** The largest file the PC takes, in bytes, and how many at once. The same as in src/shared and src/main/link.ts. */
const val LARGEST = 2_000_000_000L
const val MOST = 20
/** More than this goes over as a file. As in src/shared/words.ts, and so is everything about texts here. */
const val LONGEST_TEXT = 100_000
/** Copied longer ago than this, it is not why somebody opens Hanmos. */
const val FRESH_MS = 120_000L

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

private val LINK = Regex("""https?://\S+""", RegexOption.IGNORE_CASE)

/** A web address and nothing else. */
fun isLink(text: String): Boolean = LINK.matches(text.trim())

fun letters(count: Int): String = if (count == 1) "1 letter" else String.format(Locale.ENGLISH, "%,d letters", count)

/** Whether what was copied at [then] is what somebody opens Hanmos for. [last]: the one that was here before. */
fun isNews(then: Long, last: Long, now: Long): Boolean = then > 0 && then != last && now - then in -5_000..FRESH_MS

/** [text] in lines no wider than [room], and no more than about [most] of them. */
fun linesOf(text: String, room: Float, most: Int, wide: (String) -> Float): List<String> {
    val lines = mutableListOf<String>()
    for (part in text.split('\n')) {
        var line = ""
        for (word in WORD.findAll(part).map { it.value }) {
            if (wide(line + word) <= room) {
                line += word
                continue
            }
            if (line.isNotEmpty()) lines += line
            line = ""
            // A web address has no spaces to break it at.
            for (letter in word.trimStart().codePoints().toArray().map { String(Character.toChars(it)) }) {
                if (line.isNotEmpty() && wide(line + letter) > room) {
                    lines += line
                    line = ""
                }
                line += letter
            }
            if (lines.size >= most) return lines
        }
        lines += line
        if (lines.size >= most) return lines
    }
    return lines
}
private val WORD = Regex("""\s*\S+""")
