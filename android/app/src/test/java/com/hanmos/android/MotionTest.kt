package com.hanmos.android

import kotlin.math.abs
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MotionTest {
    private fun Spring.run(seconds: Float, frame: Float = 1 / 60f) = repeat((seconds / frame).toInt()) { step(frame) }

    @Test fun `a spring gets there and stays there`() {
        val spring = Spring(330f, 23f).apply { from(1500f, -4000f) }
        spring.run(1.5f)
        assertTrue(spring.rests(0.5f))
        assertEquals(0f, spring.at, 0.5f)
    }

    @Test fun `it goes on from the speed it was thrown with`() {
        val spring = Spring(330f, 23f).apply { from(0f, -900f) }
        spring.step(1 / 60f)
        assertTrue(spring.at < -10f)
    }

    @Test fun `a phone that stutters does not throw it off the table`() {
        val spring = Spring(700f, 24f).apply { from(1000f) }
        repeat(200) {
            spring.step(if (it % 3 == 0) 4f else 1 / 60f)
            assertTrue("${spring.at}", abs(spring.at) <= 1000f)
        }
        assertEquals(0f, spring.at, 1f)
    }

    @Test fun `the scraps are cleared away`() {
        val scraps = Scraps(Random(1))
        scraps.burst(200f, 300f, 100f, 70, 980f, intArrayOf(1, 2))
        assertFalse(scraps.none)
        repeat(60 * 3) { scraps.step(1 / 60f) }
        assertTrue(scraps.none)
    }

    @Test fun `ease begins and ends where it says`() {
        assertEquals(0f, ease(0.1f, 0.2f, 0.4f), 0f)
        assertEquals(0.5f, ease(0.3f, 0.2f, 0.4f), 0.001f)
        assertEquals(1f, ease(9f, 0.2f, 0.4f), 0f)
    }
}
