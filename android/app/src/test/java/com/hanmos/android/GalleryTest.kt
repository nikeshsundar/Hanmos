package com.hanmos.android

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GalleryTest {
    /** Two of them in the same moment, as a phone does when it copies old ones over. */
    private val all = (1L..50L).map { Photo(it, if (it % 10 == 0L) "Screenshot_$it.png" else "$it.jpg", 1000 + it, it / 2 * 1000, 1, it % 5 == 1L, 0, if (it == 7L) "Screenshots" else "Camera") }.sortedWith(newestFirst)
    private fun ids(page: JSONObject) = page.getJSONArray("photos").let { those -> (0 until those.length()).map { those.getJSONObject(it).getString("id").toLong() } }

    /** As the PC does it: what comes after the last one it has. */
    private fun everything(kind: String, most: Int, from: List<Photo> = all): List<Long> {
        val got = mutableListOf<Long>()
        while (true) {
            val last = all.find { it.id == got.lastOrNull() }
            val page = pageOf(from, kind, most, last?.at, last?.id)
            got += ids(page)
            if (!page.getBoolean("more")) return got
        }
    }

    @Test fun `gives every one once, the newest first`() {
        for (most in listOf(1, 7, 50, 200)) assertEquals((50L downTo 1L).toList(), everything("all", most))
    }

    @Test fun `gives only what was asked for`() {
        assertEquals((50L downTo 1L).filter { it % 5 == 1L }, everything("videos", 3))
        assertEquals(listOf(50L, 40, 30, 20, 10, 7), everything("screenshots", 4))
    }

    @Test fun `goes on where it was when that one is gone`() {
        val page = pageOf(all.filter { it.id != 41L }, "all", 3, 20_000, 41)
        assertEquals(listOf(40L, 39, 38), ids(page))
        assertTrue(page.getBoolean("more"))
    }

    @Test fun `has an end, and nothing if there is nothing`() {
        assertEquals(emptyList<Long>(), ids(pageOf(all, "all", 10, 0, 1)))
        assertEquals(emptyList<Long>(), ids(pageOf(emptyList(), "all", 10, null, null)))
        assertFalse(pageOf(emptyList(), "all", 10, null, null).getBoolean("more"))
        assertEquals(1, ids(pageOf(all, "all", -5, null, null)).size)
    }
}
