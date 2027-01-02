package com.hanmos.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WordsTest {
    @Test fun `sizes read the same as on the PC`() {
        assertEquals("0 bytes", sizeText(0))
        assertEquals("48 KB", sizeText(48_000))
        assertEquals("1.0 MB", sizeText(999_900))
        assertEquals("2.4 MB", sizeText(2_400_000))
        assertEquals("2.0 GB", sizeText(2_000_000_000L))
    }

    @Test fun `an ending is short and at the end`() {
        assertEquals("a.b" to ".jpg", splitName("a.b.jpg"))
        assertEquals("notes" to "", splitName("notes"))
        assertEquals(".hidden" to "", splitName(".hidden"))
        assertEquals("one. two three four" to "", splitName("one. two three four"))
    }
}

class PcTest {
    private val key = "abcdefghijklmnopqrstuvwx"

    @Test fun `reads the code of a PC and nothing else`() {
        val key = "abcdefghijklmnopqrstuvwx"
        assertEquals("192.168.1.20" to 4747, Pc.placeIn(" http://192.168.1.20:4747/#$key\n"))
        for (other in listOf("", "https://example.com", "http://192.168.1.20:4747/", "http://example.com:4747/#$key", "https://192.168.1.20:4747/#$key", "http://192.168.1.20:4747/#short", "http://192.168.1.20:4747/#$key extra")) {
            assertNull(other, Pc.placeIn(other))
        }
    }

    @Test fun `knows its own network from another`() {
        fun ip(text: String) = text.split('.').map { it.toInt().toByte() }.toByteArray()
        assertTrue(sameNetwork(ip("192.168.1.7"), ip("192.168.1.20"), 24))
        assertFalse(sameNetwork(ip("192.168.2.7"), ip("192.168.1.20"), 24))
        assertTrue(sameNetwork(ip("10.0.200.1"), ip("10.0.129.9"), 17))
        assertFalse(sameNetwork(ip("10.0.200.1"), ip("10.0.127.9"), 17))
        // Mobile data has an address of its own and nobody else on it.
        assertFalse(sameNetwork(ip("10.1.2.3"), ip("10.1.2.4"), 32))
        assertFalse(sameNetwork(ByteArray(16), ip("10.1.2.4"), 24))
        assertFalse(sameNetwork(ip("10.1.2.3"), ip("10.1.2.4"), 0))
    }
}

class SwipeTest {
    private val room = 400f

    @Test fun `a flick up sends`() = assertTrue(isSwipeUp(10f, -60f, -1500f, room))
    @Test fun `so does pushing it up slowly`() = assertTrue(isSwipeUp(0f, -200f, -40f, room))
    @Test fun `a touch does not`() {
        assertFalse(isSwipeUp(0f, 0f, 0f, room))
        assertFalse(isSwipeUp(2f, -9f, -700f, room))
    }
    @Test fun `nor does letting go on the way`() = assertFalse(isSwipeUp(0f, -90f, -50f, room))
    @Test fun `nor changing one's mind`() = assertFalse(isSwipeUp(0f, -220f, 900f, room))
    @Test fun `nor down, nor sideways`() {
        assertFalse(isSwipeUp(0f, 200f, 1500f, room))
        assertFalse(isSwipeUp(300f, -80f, -900f, room))
    }
}

class CopiedTest {
    @Test fun `a link is a web address and nothing else`() {
        assertTrue(isLink(" https://example.com/a?b=c \n"))
        for (text in listOf("see https://example.com", "example.com", "file:///sdcard/a", "https://a.com https://b.com", "")) assertFalse(text, isLink(text))
    }

    @Test fun `is news once, and only for a while`() {
        assertTrue(isNews(then = 1_000_000, last = 0, now = 1_060_000))
        assertFalse(isNews(then = 1_000_000, last = 1_000_000, now = 1_060_000))
        assertFalse(isNews(then = 1_000_000, last = 0, now = 1_000_001 + FRESH_MS))
        // Some phones do not say when.
        assertFalse(isNews(then = 0, last = 0, now = 1_000))
    }

    @Test fun `is broken into lines between words, and inside of what is too long`() {
        fun lines(text: String, most: Int = 99) = linesOf(text, 10f, most) { it.codePointCount(0, it.length).toFloat() }
        assertEquals(listOf("one two", "three four"), lines("one two three four"))
        assertEquals(listOf("a", "", "b"), lines("a\n\nb"))
        assertEquals(listOf("see", "https://ex", "ample.com"), lines("see https://example.com"))
        assertEquals(listOf("👋".repeat(10), "👋"), lines("👋".repeat(11)))
        assertTrue(lines("word ".repeat(5000), most = 12).size < 20)
    }

    @Test fun `says how long it will take as the PC does`() {
        assertEquals("3.2 GB of 10.4 GB", farText(3_200_000_000, 10_400_000_000, 0.0))
        assertEquals("3.2 GB of 10.4 GB, about 4 minutes left", farText(3_200_000_000, 10_400_000_000, 30e6))
        assertEquals(
            listOf("less than a minute", "about 1 minute", "about 59 minutes", "about 1 hour", "about 1 hour 10 minutes", "about 2 hours", "about 2 hours 10 minutes"),
            listOf(20.0, 70.0, 59 * 60.0, 3600.0, 4000.0, 7100.0, 7800.0).map(::timeText)
        )
    }

    @Test fun `goes by the last half minute`() {
        val pace = Pace()
        for (second in 0..20L) pace.at(second * 20_000_000, second * 1000)
        assertEquals(20e6, pace.at(21 * 20_000_000L, 21_000), 1.0)
        var now = 0.0
        for (second in 22..80L) now = pace.at(21 * 20_000_000L + (second - 21) * 5_000_000, second * 1000)
        assertEquals(5e6, now, 1e5)
        assertEquals(0.0, pace.at(0, 81_000), 0.0)
    }
}
