package com.hanmos.android

import java.util.Locale
import kotlin.math.roundToInt

/** How many files the PC takes at once. The same as in src/main/link.ts. */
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
    // Of something that large, a tenth is still a lot.
    return (if (size < 9.95 || unit == 2 && size < 99.95) String.format(Locale.ROOT, "%.1f", size) else size.roundToInt().toString()) + " " + units[unit]
}

/** How far it is, and how long the rest will take. Like farText in src/shared/names.ts. */
fun farText(have: Long, of: Long, perSecond: Double): String {
    val far = "${sizeText(have)} of ${sizeText(of)}"
    return if (perSecond > 0) "$far, ${timeText((of - have) / perSecond)} left" else far
}

fun timeText(seconds: Double): String {
    val minutes = (seconds / 60).roundToInt()
    if (minutes < 1) return "less than a minute"
    if (minutes < 60) return "about $minutes minute${if (minutes == 1) "" else "s"}"
    val (hours, rest) = minutes / 60 to (minutes % 60 / 10.0).roundToInt() * 10
    if (rest == 60) return "about ${hours + 1} hours"
    return "about $hours hour${if (hours == 1) "" else "s"}${if (rest > 0) " $rest minutes" else ""}"
}

/** How fast it goes, as it was during the last half minute. Waiting counts too. */
class Pace {
    private val seen = ArrayDeque<Pair<Long, Long>>()

    /** In bytes each second. 0: it is too early to say. */
    @Synchronized
    fun at(have: Long, now: Long): Double {
        if (seen.isNotEmpty() && have < seen.last().second) seen.clear()
        if (seen.isEmpty() || now - seen.last().first >= 500) seen.addLast(now to have)
        while (seen.size > 2 && now - seen[1].first > 30_000) seen.removeFirst()
        val (began, had) = seen.first()
        return if (now - began < 3000) 0.0 else (have - had) * 1000.0 / (now - began)
    }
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
